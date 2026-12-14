/**
 * 1 パスの色インデックス化（SPEC 4.2 の集計＋表示用インデックス＋水塊・境界用のラン表現を同時に作る）。
 *
 * 画像を 1 度だけ走査して、次をまとめて求める:
 *   - indexMap: 透過（α = 0）を ID 0、不透明な色を出現順に 1..N。
 *     総 ID 数（N + 1）が 256 以下なら Uint8Array、65536 以下なら Uint16Array（超える場合だけ Uint32Array）。
 *   - ID ごとのピクセル数・厳密な球面面積（行ごとの A(y) 表）・面積重み付き単位ベクトル和（重心用）
 *   - ID ごとの外接範囲（minY / maxY / minX / maxX）と、日付変更線の折り返しを扱える経度占有ビットマスク
 *   - 色ラン表現（ColorRuns、キーは 0xRRGGBB）
 *
 * ループ内では文字列・オブジェクトを作らず、Map も引かない。色 → ID は 24bit 整数キーの
 * 開番地ハッシュ（Int32Array）で引き、同じ色が続く間（ベタ塗り地図ではほぼ常に）は引き直さない。
 * 集計の足し込み順・式は computeColorStats と同じなので、結果はビット単位で一致する。
 */

import type { ColorStat, ImageStats } from '../analysis/colorStats';
import { pixelRowAreaTable } from '../geo/area';
import { pixelCenterLatRad, pixelCenterLonRad } from '../geo/coords';
import type { ColorRuns } from './runs';

/** 経度占有ビットマスクの分割数（1 ビン = 360° / 128 ≈ 2.8°） */
export const LON_BINS = 128;
/** 1 色あたりのビットマスクの語数（Uint32） */
export const LON_WORDS = LON_BINS / 32;

export type IndexArray = Uint8Array<ArrayBuffer> | Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>;
export type IndexBits = 8 | 16 | 32;

/** 8bit の画素列（RGBA なら 4、RGB なら 3 チャンネル） */
export interface PixelSource {
  data: Uint8Array;
  channels: 3 | 4;
}

export interface IndexedImage {
  width: number;
  height: number;
  bits: IndexBits;
  /** 行優先・上端行からの ID（0 = 透過） */
  index: IndexArray;
  /** 不透明な色の数 N（ID は 1..N） */
  colorCount: number;
  /** ID → 0xRRGGBB（[0] は -1 = 透過）。長さ N + 1 */
  palette: Int32Array<ArrayBuffer>;
  /** 以下は ID ごと（長さ N + 1、[0] は未使用） */
  count: Float64Array<ArrayBuffer>;
  areaUnit: Float64Array<ArrayBuffer>;
  sx: Float64Array<ArrayBuffer>;
  sy: Float64Array<ArrayBuffer>;
  sz: Float64Array<ArrayBuffer>;
  minX: Int32Array<ArrayBuffer>;
  maxX: Int32Array<ArrayBuffer>;
  minY: Int32Array<ArrayBuffer>;
  maxY: Int32Array<ArrayBuffer>;
  semiTransparent: Float64Array<ArrayBuffer>;
  /** ID ごとの経度占有ビットマスク（ID id のビン b は lonMask[id·LON_WORDS + (b >> 5)] の bit (b & 31)） */
  lonMask: Uint32Array<ArrayBuffer>;
  transparentCount: number;
  semiTransparentCount: number;
  /** 色ラン表現（作らなかった・区間が多すぎたときは null） */
  runs: ColorRuns | null;
  runsError?: string;
}

export interface IndexOptions {
  /** ラン表現も作る（計測対象レイヤー） */
  runs?: boolean;
  /** ラン数の上限（超えたらラン表現だけ諦める） */
  maxRuns?: number;
  onProgress?: (ratio: number) => void;
}

export const DEFAULT_MAX_RUNS = 60_000_000;

/** 総 ID 数（N + 1）に対するインデックスのビット幅 */
export function indexBitsFor(totalIds: number): IndexBits {
  return totalIds <= 256 ? 8 : totalIds <= 65536 ? 16 : 32;
}

function allocIndex(bits: IndexBits, n: number): IndexArray {
  return bits === 8 ? new Uint8Array(n) : bits === 16 ? new Uint16Array(n) : new Uint32Array(n);
}

function grownF64(a: Float64Array<ArrayBuffer>, cap: number): Float64Array<ArrayBuffer> {
  const b = new Float64Array(cap);
  b.set(a);
  return b;
}
function grownI32(a: Int32Array<ArrayBuffer>, cap: number): Int32Array<ArrayBuffer> {
  const b = new Int32Array(cap);
  b.set(a);
  return b;
}
function grownU32(a: Uint32Array<ArrayBuffer>, cap: number): Uint32Array<ArrayBuffer> {
  const b = new Uint32Array(cap);
  b.set(a);
  return b;
}

/**
 * 画像を 1 パスでインデックス化する。
 * @param src RGBA 配列（Uint8Array）、または { data, channels: 3 | 4 }
 */
export function indexImage(src: Uint8Array | PixelSource, width: number, height: number, opt: IndexOptions = {}): IndexedImage {
  const source: PixelSource = src instanceof Uint8Array ? { data: src, channels: 4 } : src;
  const ch = source.channels;
  const W = width;
  const H = height;
  const total = W * H;
  if (source.data.length !== total * ch) {
    throw new Error(`画素配列の長さが不正です (${source.data.length} ≠ ${W}×${H}×${ch})`);
  }

  // --- 行・列の定数表 ---
  const rowArea = pixelRowAreaTable(W, H, 1);
  const cosPrefix = new Float64Array(W + 1);
  const sinPrefix = new Float64Array(W + 1);
  for (let x = 0; x < W; x++) {
    const lon = pixelCenterLonRad(x, W);
    cosPrefix[x + 1] = cosPrefix[x] + Math.cos(lon);
    sinPrefix[x + 1] = sinPrefix[x] + Math.sin(lon);
  }
  // ピクセル列 x の経度ビン
  const binOf = new Uint8Array(W);
  for (let x = 0; x < W; x++) binOf[x] = Math.min(LON_BINS - 1, Math.floor((x * LON_BINS) / W));

  // --- 色 → ID の開番地ハッシュ（キー = RGB + 1、0 は空き） ---
  let hBits = 10;
  let hCap = 1 << hBits;
  let hKeys = new Int32Array(hCap);
  let hIds = new Int32Array(hCap);

  // --- ID ごとの集計（伸長式） ---
  let cap = 256;
  let palette = new Int32Array(cap);
  let count = new Float64Array(cap);
  let area = new Float64Array(cap);
  let sx = new Float64Array(cap);
  let sy = new Float64Array(cap);
  let sz = new Float64Array(cap);
  let minX = new Int32Array(cap);
  let maxX = new Int32Array(cap);
  let minY = new Int32Array(cap);
  let maxY = new Int32Array(cap);
  let semi = new Float64Array(cap);
  let mask = new Uint32Array(cap * LON_WORDS);
  palette[0] = -1;
  let n = 0; // 不透明な色の数

  let bits: IndexBits = 8;
  let index: IndexArray = allocIndex(8, total);

  // --- ラン表現（伸長式） ---
  const wantRuns = opt.runs === true;
  const maxRuns = opt.maxRuns ?? DEFAULT_MAX_RUNS;
  let runsOk = wantRuns;
  let runsError: string | undefined;
  const rowStart = wantRuns ? new Uint32Array(H + 1) : new Uint32Array(0);
  let rCap = wantRuns ? Math.min(maxRuns, Math.max(1024, H * 16)) : 0;
  let rx = new Uint32Array(rCap);
  let rk = new Int32Array(rCap);
  let rn = 0;

  let transparentCount = 0;
  let semiTransparentCount = 0;

  const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  let px32: Uint32Array | null = null;
  if (ch === 4) {
    const d = source.data;
    const aligned = d.byteOffset % 4 === 0 ? d : new Uint8Array(d);
    px32 = new Uint32Array(aligned.buffer, aligned.byteOffset, total);
  }
  const data = source.data;

  const progressEvery = Math.max(1, Math.floor(H / 50));
  let lastKey = -2;
  let lastId = 0;

  for (let y = 0; y < H; y++) {
    const a = rowArea[y];
    const lat = pixelCenterLatRad(y, H);
    const cosLat = Math.cos(lat);
    const sinLat = Math.sin(lat);
    const rowOff = y * W;
    if (runsOk) rowStart[y] = rn;
    let prevRunKey = -2;

    let x = 0;
    while (x < W) {
      // --- 同じ画素値が続く区間 [x, x1) ---
      let x1 = x + 1;
      let key: number;
      let alpha: number;
      if (px32) {
        const v = px32[rowOff + x];
        while (x1 < W && px32[rowOff + x1] === v) x1++;
        alpha = littleEndian ? v >>> 24 : v & 0xff;
        key = alpha === 0 ? -1 : littleEndian ? ((v & 0xff) << 16) | (v & 0xff00) | ((v >>> 16) & 0xff) : v >>> 8;
      } else {
        let i = (rowOff + x) * 3;
        key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        alpha = 255;
        i += 3;
        while (x1 < W && ((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]) === key) {
          x1++;
          i += 3;
        }
      }
      const len = x1 - x;

      let id = 0;
      if (key < 0) {
        transparentCount += len;
      } else {
        if (key === lastKey) {
          id = lastId;
        } else {
          // ハッシュを引く（なければ新しい ID）
          const hk = key + 1;
          let slot = Math.imul(hk, 0x9e3779b1) >>> (32 - hBits);
          for (;;) {
            const k = hKeys[slot];
            if (k === hk) {
              id = hIds[slot];
              break;
            }
            if (k === 0) {
              id = ++n;
              hKeys[slot] = hk;
              hIds[slot] = id;
              if (id >= cap) {
                cap *= 2;
                palette = grownI32(palette, cap);
                count = grownF64(count, cap);
                area = grownF64(area, cap);
                sx = grownF64(sx, cap);
                sy = grownF64(sy, cap);
                sz = grownF64(sz, cap);
                minX = grownI32(minX, cap);
                maxX = grownI32(maxX, cap);
                minY = grownI32(minY, cap);
                maxY = grownI32(maxY, cap);
                semi = grownF64(semi, cap);
                mask = grownU32(mask, cap * LON_WORDS);
              }
              palette[id] = key;
              minX[id] = x;
              maxX[id] = x1 - 1;
              minY[id] = y;
              maxY[id] = y;
              // インデックスの型を広げる（ここまでに書いた分だけコピー）
              const need = indexBitsFor(id + 1);
              if (need !== bits) {
                const wider = allocIndex(need, total);
                wider.set(index.subarray(0, rowOff + x));
                index = wider;
                bits = need;
              }
              // 表が半分埋まったら倍にして入れ直す
              if (n * 2 > hCap) {
                const oldKeys = hKeys;
                const oldIds = hIds;
                hBits++;
                hCap = 1 << hBits;
                hKeys = new Int32Array(hCap);
                hIds = new Int32Array(hCap);
                for (let s = 0; s < oldKeys.length; s++) {
                  const ok = oldKeys[s];
                  if (ok === 0) continue;
                  let t = Math.imul(ok, 0x9e3779b1) >>> (32 - hBits);
                  while (hKeys[t] !== 0) t = (t + 1) & (hCap - 1);
                  hKeys[t] = ok;
                  hIds[t] = oldIds[s];
                }
              }
              break;
            }
            slot = (slot + 1) & (hCap - 1);
          }
          lastKey = key;
          lastId = id;
        }
        // --- 集計（computeColorStats と同じ式・順番） ---
        count[id] += len;
        area[id] += a * len;
        const ac = a * cosLat;
        sx[id] += ac * (cosPrefix[x1] - cosPrefix[x]);
        sy[id] += ac * (sinPrefix[x1] - sinPrefix[x]);
        sz[id] += a * sinLat * len;
        if (x < minX[id]) minX[id] = x;
        if (x1 - 1 > maxX[id]) maxX[id] = x1 - 1;
        if (y > maxY[id]) maxY[id] = y;
        if (alpha !== 255) {
          semi[id] += len;
          semiTransparentCount += len;
        }
        const b0 = binOf[x];
        const b1 = binOf[x1 - 1];
        const mo = id * LON_WORDS;
        for (let b = b0; b <= b1; b++) mask[mo + (b >> 5)] |= 1 << (b & 31);
      }
      if (id !== 0) index.fill(id, rowOff + x, rowOff + x1);

      // --- ラン表現（色が変わったところで区切る。半透明は RGB だけで判定） ---
      if (runsOk && key !== prevRunKey) {
        if (rn === rCap) {
          if (rn >= maxRuns) {
            runsOk = false;
            runsError = `色の区切りが多すぎます（${maxRuns.toLocaleString()} 区間超）。アンチエイリアスやグラデーションのある画像では水塊・境界の解析ができません。`;
          } else {
            rCap = Math.min(maxRuns, rCap * 2);
            rx = grownU32(rx, rCap);
            rk = grownI32(rk, rCap);
          }
        }
        if (runsOk) {
          rx[rn] = x;
          rk[rn] = key;
          rn++;
          prevRunKey = key;
        }
      }
      x = x1;
    }
    if (opt.onProgress && (y + 1) % progressEvery === 0) opt.onProgress((y + 1) / H);
  }
  opt.onProgress?.(1);

  let runs: ColorRuns | null = null;
  if (runsOk) {
    rowStart[H] = rn;
    runs = { width: W, height: H, rowStart, x: rx.slice(0, rn), key: rk.slice(0, rn) };
  }
  const m = n + 1;
  return {
    width: W,
    height: H,
    bits,
    index,
    colorCount: n,
    palette: palette.slice(0, m),
    count: count.slice(0, m),
    areaUnit: area.slice(0, m),
    sx: sx.slice(0, m),
    sy: sy.slice(0, m),
    sz: sz.slice(0, m),
    minX: minX.slice(0, m),
    maxX: maxX.slice(0, m),
    minY: minY.slice(0, m),
    maxY: maxY.slice(0, m),
    semiTransparent: semi.slice(0, m),
    lonMask: mask.slice(0, m * LON_WORDS),
    transparentCount,
    semiTransparentCount,
    runs,
    runsError: wantRuns && !runsOk ? runsError : undefined,
  };
}

/** インデックス化の結果を、従来の色集計（ImageStats、面積の大きい順）の形にする */
export function statsFromIndexed(img: IndexedImage): ImageStats {
  const colors: ColorStat[] = [];
  for (let id = 1; id <= img.colorCount; id++) {
    colors.push({
      key: img.palette[id],
      count: img.count[id],
      areaUnit: img.areaUnit[id],
      sx: img.sx[id],
      sy: img.sy[id],
      sz: img.sz[id],
      minX: img.minX[id],
      maxX: img.maxX[id],
      minY: img.minY[id],
      maxY: img.maxY[id],
      semiTransparent: img.semiTransparent[id],
    });
  }
  colors.sort((p, q) => q.areaUnit - p.areaUnit || p.key - q.key);
  let opaqueAreaUnit = 0;
  for (const c of colors) opaqueAreaUnit += c.areaUnit;
  return {
    width: img.width,
    height: img.height,
    colors,
    transparentCount: img.transparentCount,
    semiTransparentCount: img.semiTransparentCount,
    opaqueAreaUnit,
  };
}

// ---------------------------------------------------------------------------
// 経度占有ビットマスク → 走査する経度区間
// ---------------------------------------------------------------------------

/** 1 色ぶんのビットマスク（LON_WORDS 語）が空か */
export function lonMaskEmpty(mask: ArrayLike<number>, offset = 0): boolean {
  for (let w = 0; w < LON_WORDS; w++) if (mask[offset + w] !== 0) return false;
  return true;
}

/**
 * 経度占有ビットマスクから、走査すべき画素列の区間 [x0, x1)（0 ≤ x0 < x1 ≤ W、昇順・重なりなし）を求める。
 * 各区間は左右に margin px 広げ、日付変更線（x = 0 と x = W-1）をまたぐ区間は 2 つに分ける。
 */
export function lonIntervals(mask: ArrayLike<number>, offset: number, width: number, margin = 1): [number, number][] {
  const W = width;
  const raw: [number, number][] = [];
  let b = 0;
  while (b < LON_BINS) {
    if (!((mask[offset + (b >> 5)] >>> (b & 31)) & 1)) {
      b++;
      continue;
    }
    const s = b;
    while (b < LON_BINS && (mask[offset + (b >> 5)] >>> (b & 31)) & 1) b++;
    // ビン [s, b) が覆う画素列（binOf と同じ割り当て）
    const x0 = Math.ceil((s * W) / LON_BINS);
    const x1 = b >= LON_BINS ? W : Math.ceil((b * W) / LON_BINS);
    if (x1 > x0) raw.push([x0 - margin, x1 + margin]);
  }
  if (raw.length === 0) return [];
  // [0, W) に折り返してから、昇順に並べて重なりをまとめる
  const parts: [number, number][] = [];
  for (const [a0, a1] of raw) {
    if (a1 - a0 >= W) return [[0, W]];
    if (a0 < 0) {
      parts.push([a0 + W, W]);
      parts.push([0, a1]);
    } else if (a1 > W) {
      parts.push([a0, W]);
      parts.push([0, a1 - W]);
    } else parts.push([a0, a1]);
  }
  parts.sort((p, q) => p[0] - q[0]);
  const out: [number, number][] = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (last && p[0] <= last[1]) last[1] = Math.max(last[1], p[1]);
    else out.push([p[0], p[1]]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// パレット LUT（GPU で ID → 色・表示状態を引く表）
// ---------------------------------------------------------------------------

/** LUT の A チャンネルのビット */
export const LUT_OPAQUE = 1;
export const LUT_HIGHLIGHT = 2;
export const LUT_ISOLATE = 4;
export const LUT_HIDDEN = 8;
/** 海・湖の役割の色（領海・EEZ を重ねる画素） */
export const LUT_WATER = 16;

export interface LutLayout {
  /** テクスチャの幅（2^shift、通常 256） */
  width: number;
  height: number;
  /** ID → (id & (width-1), id >> shift) */
  shift: number;
}

/** entries 個（= N + 1）の ID を載せる LUT の大きさ。幅は 256、高さが上限を超えるときだけ幅を広げる */
export function lutLayout(entries: number, maxTexSize: number): LutLayout {
  let shift = 8;
  while (Math.ceil(entries / (1 << shift)) > maxTexSize && 1 << (shift + 1) <= maxTexSize) shift++;
  const width = 1 << shift;
  const height = Math.max(1, Math.ceil(entries / width));
  if (height > maxTexSize) throw new Error(`色数（${(entries - 1).toLocaleString()}）が多すぎて GPU のパレット表に載りません。`);
  return { width, height, shift };
}

/** ID → RGB の表から LUT（RGBA8、A = 表示フラグ）を作る。ID 0（透過）は不透明フラグなし */
export function buildPaletteLut(palette: ArrayLike<number>, layout: LutLayout): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(layout.width * layout.height * 4);
  for (let id = 1; id < palette.length; id++) {
    const c = palette[id];
    const o = id * 4;
    out[o] = (c >> 16) & 0xff;
    out[o + 1] = (c >> 8) & 0xff;
    out[o + 2] = c & 0xff;
    out[o + 3] = LUT_OPAQUE;
  }
  return out;
}

/** LUT 上の ID の位置（シェーダーの texelFetch(uPalette, ivec2(id & mask, id >> shift)) と同じ） */
export function lutTexel(layout: LutLayout, id: number): { x: number; y: number } {
  return { x: id & (layout.width - 1), y: id >>> layout.shift };
}
