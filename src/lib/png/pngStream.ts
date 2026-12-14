/**
 * 行のまとまり（帯）ごとに圧縮していく RGBA 8bit の PNG エンコーダ。
 *
 * 2 万 × 1 万 px のような大きな画像でも、全体の RGBA（800 MB）を持たずに書き出すためのもの。
 * 圧縮は標準の CompressionStream('deflate')（zlib 形式 = PNG の IDAT と同じ）を使う。
 * 行のフィルタは Sub（左の画素との差）。保持するのは圧縮済みのバイト列と、いま書いている帯だけ。
 */

const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

let crcTable: Uint32Array | null = null;
function crc32(parts: Uint8Array[]): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const p of parts) for (let i = 0; i < p.length; i++) c = crcTable[(c ^ p[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  const t = new Uint8Array(4);
  for (let i = 0; i < 4; i++) t[i] = type.charCodeAt(i);
  out.set(t, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32([t, data]));
  return out;
}

export class PngStreamEncoder {
  readonly width: number;
  readonly height: number;
  private rows = 0;
  private readonly writer: WritableStreamDefaultWriter<BufferSource>;
  private readonly chunks: Uint8Array[] = [];
  private readonly reading: Promise<void>;

  constructor(width: number, height: number) {
    if (!(width >= 1 && height >= 1)) throw new Error('PNG の大きさが不正です。');
    this.width = width;
    this.height = height;
    const cs = new CompressionStream('deflate');
    this.writer = cs.writable.getWriter();
    const reader = cs.readable.getReader();
    // 圧縮結果は並行して読み出す（読まないと書き込みが詰まる）
    this.reading = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        this.chunks.push(value);
      }
    })();
  }

  /** rgba（rows 行ぶん、1 画素 4 バイト）を書く。上の行から順に渡す */
  async addRows(rgba: Uint8Array | Uint8ClampedArray, rows: number): Promise<void> {
    if (rows <= 0) return;
    if (this.rows + rows > this.height) throw new Error('PNG の行数を超えて書き込もうとしました。');
    const stride = this.width * 4;
    const need = rows * (stride + 1);
    // 圧縮側が読み終えるまで使い回せないので、帯ごとに作る（書き終えた帯は GC に任せる）
    const f = new Uint8Array(need);
    for (let r = 0; r < rows; r++) {
      const src = r * stride;
      const dst = r * (stride + 1);
      f[dst] = 1; // Sub
      for (let i = 0; i < 4 && i < stride; i++) f[dst + 1 + i] = rgba[src + i];
      for (let i = 4; i < stride; i++) f[dst + 1 + i] = (rgba[src + i] - rgba[src + i - 4]) & 255;
    }
    this.rows += rows;
    await this.writer.write(f);
  }

  /** 書き終えて PNG のバイト列を返す */
  async finish(): Promise<Uint8Array<ArrayBuffer>> {
    if (this.rows !== this.height) throw new Error(`PNG の行が足りません（${this.rows} / ${this.height}）。`);
    await this.writer.close();
    await this.reading;
    const ihdr = new Uint8Array(13);
    const v = new DataView(ihdr.buffer);
    v.setUint32(0, this.width);
    v.setUint32(4, this.height);
    ihdr[8] = 8; // ビット深度
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    // 小さな圧縮片はまとめて IDAT にする（最大 4 MiB / チャンク）
    const idats: Uint8Array[] = [];
    let pend: Uint8Array[] = [];
    let pendLen = 0;
    const flush = () => {
      if (pendLen === 0) return;
      const data = new Uint8Array(pendLen);
      let o = 0;
      for (const p of pend) {
        data.set(p, o);
        o += p.length;
      }
      idats.push(chunk('IDAT', data));
      pend = [];
      pendLen = 0;
    };
    for (const c of this.chunks) {
      if (pendLen + c.length > 4 * 1024 * 1024) flush();
      pend.push(c);
      pendLen += c.length;
    }
    flush();
    this.chunks.length = 0;
    const parts = [SIGNATURE, chunk('IHDR', ihdr), ...idats, chunk('IEND', new Uint8Array(0))];
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}
