/**
 * 画像の「色ラン」表現（行ごとに同じ色が続く区間を 1 つにまとめたもの）。
 *
 * ベタ塗り地図は横に同じ色が長く続くので、画素数ではなくラン数に比例した手間で
 * 水塊のラベリングや境界の抽出ができる。2 万 × 1 万 px の画像でも Worker に 1 度送るだけで済む。
 *
 * - ラン r は行 y の [x[r], 次のランの x（行末なら width）) を占める。
 * - key は 0xRRGGBB。α = 0（透過）は -1。半透明は RGB だけで判定する（色集計と同じ）。
 */

export interface ColorRuns {
  width: number;
  height: number;
  /** 行 y のランは rowStart[y] 〜 rowStart[y+1]-1（長さ height + 1） */
  rowStart: Uint32Array;
  /** ランの開始 x */
  x: Uint32Array;
  /** ランの色（0xRRGGBB、透過は -1） */
  key: Int32Array;
}

export class TooManyRunsError extends Error {}

/** 1 行の中で、ピクセル x を含むランの番号（二分探索） */
export function runAt(runs: ColorRuns, x: number, y: number): number {
  let lo = runs.rowStart[y];
  let hi = runs.rowStart[y + 1] - 1;
  const xs = runs.x;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** ラン r の終端 x（この x は含まない）。y はラン r の行 */
export function runEnd(runs: ColorRuns, r: number, y: number): number {
  return r + 1 < runs.rowStart[y + 1] ? runs.x[r + 1] : runs.width;
}

/** ピクセルの色（0xRRGGBB、透過は -1） */
export function keyAt(runs: ColorRuns, x: number, y: number): number {
  return runs.key[runAt(runs, x, y)];
}

/** ラン配列を少しずつ組み立てる（行を順番に渡す） */
export class RunsBuilder {
  readonly width: number;
  readonly height: number;
  private rowStart: Uint32Array;
  private xs: Uint32Array;
  private keys: Int32Array;
  private n = 0;
  private y = 0;
  private readonly maxRuns: number;

  constructor(width: number, height: number, maxRuns = 60_000_000) {
    this.width = width;
    this.height = height;
    this.maxRuns = maxRuns;
    this.rowStart = new Uint32Array(height + 1);
    const cap = Math.min(maxRuns, Math.max(1024, height * 16));
    this.xs = new Uint32Array(cap);
    this.keys = new Int32Array(cap);
  }

  private push(x: number, key: number): void {
    if (this.n === this.xs.length) {
      if (this.n >= this.maxRuns) {
        throw new TooManyRunsError(
          `色の区切りが多すぎます（${this.maxRuns.toLocaleString()} 区間超）。アンチエイリアスやグラデーションのある画像では水塊・境界の解析ができません。`,
        );
      }
      const cap = Math.min(this.maxRuns, this.xs.length * 2);
      const xs = new Uint32Array(cap);
      xs.set(this.xs);
      const keys = new Int32Array(cap);
      keys.set(this.keys);
      this.xs = xs;
      this.keys = keys;
    }
    this.xs[this.n] = x;
    this.keys[this.n] = key;
    this.n++;
  }

  /** rgba の rows 行ぶん（画像の現在の行から）を追加する */
  addRows(rgba: Uint8Array, rows: number): void {
    const W = this.width;
    if (rgba.length < W * rows * 4) throw new Error('画像データが行数に足りません');
    for (let r = 0; r < rows; r++) {
      if (this.y >= this.height) throw new Error('画像の行数を超えています');
      this.rowStart[this.y] = this.n;
      const base = r * W * 4;
      let prev = -2;
      for (let x = 0; x < W; x++) {
        const i = base + x * 4;
        const key = rgba[i + 3] === 0 ? -1 : (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2];
        if (key !== prev) {
          this.push(x, key);
          prev = key;
        }
      }
      this.y++;
    }
  }

  finish(): ColorRuns {
    if (this.y !== this.height) throw new Error(`行数が足りません（${this.y} / ${this.height}）`);
    this.rowStart[this.height] = this.n;
    return {
      width: this.width,
      height: this.height,
      rowStart: this.rowStart,
      x: this.xs.slice(0, this.n),
      key: this.keys.slice(0, this.n),
    };
  }
}

/** RGBA 画像全体からラン表現を作る */
export function buildColorRuns(rgba: Uint8Array, width: number, height: number, maxRuns?: number): ColorRuns {
  const b = new RunsBuilder(width, height, maxRuns);
  b.addRows(rgba, height);
  return b.finish();
}

/** 色ごとのピクセル数（ラン表現から） */
export function countRunColors(runs: ColorRuns): Map<number, number> {
  const out = new Map<number, number>();
  for (let y = 0; y < runs.height; y++) {
    for (let r = runs.rowStart[y]; r < runs.rowStart[y + 1]; r++) {
      const k = runs.key[r];
      out.set(k, (out.get(k) ?? 0) + runEnd(runs, r, y) - runs.x[r]);
    }
  }
  return out;
}
