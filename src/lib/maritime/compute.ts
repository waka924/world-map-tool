/**
 * 領海・接続水域・EEZ の球面計算（Worker で実行する純粋関数）。
 *
 * 1. シード抽出（常に元解像度のラン表現から）: ON の水塊に 4 近傍で接する「領土」の画素。
 *    1〜2px の小島も落とさない。excluded・透過はシードにしない。
 * 2. 陸塊の連結成分（非再帰の Union-Find、±180° で巡回）で小島（岩）を判定し、EEZ のシードから外す。
 * 3. 最近傍シードの伝播（バケットキュー、8 近傍、非再帰）。距離は大円距離そのもの：
 *    セルとシードの単位ベクトルの差の 2 乗（弦長² = 2 − 2cosΔσ）で比較し、
 *    sin/cos は行・列ごとに前計算してループ内では三角関数を使わない。
 *    通れるのは ON の水塊のセルだけ（地峡を越えて別の海や OFF の湖へ漏れない）。経度方向は ±180° で巡回。
 *    パス 1: 全シード（岩を含む）で領海を確定 → パス 2: EEZ を許すシードだけで、領海以外を最近傍国に割り当て。
 *    等距離の境界は自然に中間線になる。
 * 4. 結果は Uint16（上位 2bit = 区分、下位 14bit = 所属国）だけを残し、作業配列はバンドごとに使い回して捨てる。
 *    計算グリッドは標準モードで 1/2（20000×10000 → 10000×5000）、高精細は等倍。どちらも緯度バンドに分けて
 *    「最大距離＋2 行」ののりしろを付けて計算し、作業領域のピークを抑える。
 * 5. 面積は元解像度の ON の水面画素ごとに結果セルを引き、厳密な A(y) で集計する（区分 + 公海 = ON の水塊の面積）。
 */

import { pixelRowAreaTable } from '../geo/area';
import { labelLandMasses, type LandComponentsLike } from '../land/landLabels';
import type { ColorRuns } from '../raster/runs';
import {
  chord2OfAngle,
  DEFAULT_BAND_CELLS,
  marginRows,
  MAX_BAND_CELLS,
  MAX_OWNER_ID,
  OWNER_MASK,
  planBands,
  WORK_BYTES_PER_CELL,
  ZONE_CONTIGUOUS,
  ZONE_EEZ,
  ZONE_SHIFT,
  ZONE_TERRITORIAL,
  type BandPlan,
} from './zones';

/** 色の種別 */
export const KEY_NONE = 0;
export const KEY_LAND = 1;
export const KEY_WATER = 2;
export const KEY_EXCLUDED = 3;

/** 水塊ごとのモード */
export const MODE_OFF = 0;
export const MODE_STANDARD = 1;
/** 全面中間線分割（距離無制限で水塊全体を等距離分割） */
export const MODE_MEDIAN = 2;

export interface MaritimeInput {
  runs: ColorRuns;
  /** ラン → 水塊番号（水でなければ -1）。lib/coast/water.ts の runComp */
  runComp: Int32Array;
  /** 水塊の行範囲（元画像の行） */
  bodies: readonly { minY: number; maxY: number }[];
  /** 水塊番号 → MODE_* */
  bodyMode: Uint8Array;
  /** 色 → KEY_* */
  classOf: (key: number) => number;
  /** 領土の色 → 所属国 ID（1〜16383）。0 ならシードにしない */
  ownerOf: (key: number) => number;
  /** 陸塊のラベリング結果（小島の判定に使う）。省略時はここで計算する（Worker では大陸・島タブと共有した結果を渡す） */
  land?: LandComponentsLike | null;
}

export interface MaritimeParams {
  radiusKm: number;
  territorialKm: number;
  /** null = 接続水域を計算しない */
  contiguousKm: number | null;
  /** null = EEZ を計算しない（全面中間線の水塊は分割する） */
  eezKm: number | null;
  /** 小島（岩）の除外。この面積（単位球）未満、またはこの画素数未満の陸塊は EEZ のシードにしない */
  rockMinAreaUnit?: number | null;
  rockMinPixels?: number | null;
  /** 計算グリッドの縮小率（1 = 等倍） */
  scale: number;
  /** 1 バンドの作業セル数の上限 */
  bandCells?: number;
}

export type MaritimeStage = 'seeds' | 'zones' | 'area';
export type MaritimeProgress = (stage: MaritimeStage, ratio: number | null) => void;

export interface MaritimeOutput {
  gridW: number;
  gridH: number;
  scale: number;
  /** 上位 2bit = 区分、下位 14bit = 所属国 ID */
  data: Uint16Array;
  seedCount: number;
  /** EEZ を持たない（岩の）シードの数 */
  rockSeedCount: number;
  /** EEZ を持たない陸塊（ON の水塊に接するもの）の数 */
  rockIslands: number;
  /** 所属国 ID（昇順） */
  owners: Int32Array;
  /** 所属国ごとの [領海, 接続水域, EEZ] の面積（単位球、owners と同じ順） */
  ownerAreas: Float64Array;
  /** どの国にも属さない ON の水面（公海）の面積（単位球） */
  highSeasArea: number;
  /** ON の水塊の総面積（単位球） */
  totalArea: number;
  bands: number;
  /** 作業領域のピーク（バイト。シード配列を含む） */
  peakWorkBytes: number;
}

// ---------------------------------------------------------------------------
// 伸長する型付き配列
// ---------------------------------------------------------------------------

class GrowU32 {
  a: Uint32Array;
  n = 0;
  constructor(cap = 1024) {
    this.a = new Uint32Array(cap);
  }
  push(v: number): void {
    if (this.n === this.a.length) {
      const b = new Uint32Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }
  done(): Uint32Array {
    return this.a.slice(0, this.n);
  }
}

class GrowU8 {
  a: Uint8Array;
  n = 0;
  constructor(cap = 1024) {
    this.a = new Uint8Array(cap);
  }
  push(v: number): void {
    if (this.n === this.a.length) {
      const b = new Uint8Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }
  done(): Uint8Array {
    return this.a.slice(0, this.n);
  }
}

class GrowU16 {
  a: Uint16Array;
  n = 0;
  constructor(cap = 1024) {
    this.a = new Uint16Array(cap);
  }
  push(v: number): void {
    if (this.n === this.a.length) {
      const b = new Uint16Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }
  done(): Uint16Array {
    return this.a.slice(0, this.n);
  }
}

/** 幅 1 の距離バケット（循環 K 個）。押し込む位置は [cur, cur + K) に丸める（ラベル修正法なので順序の近似は結果を変えない） */
class BucketQueue {
  private static K = 8;
  private lists: Int32Array[] = [];
  private lens = new Int32Array(BucketQueue.K);
  private cur = 0;
  size = 0;
  constructor() {
    for (let i = 0; i < BucketQueue.K; i++) this.lists.push(new Int32Array(4096));
  }
  reset(): void {
    this.lens.fill(0);
    this.cur = 0;
    this.size = 0;
  }
  push(cell: number, key: number): void {
    const K = BucketQueue.K;
    if (key < this.cur) key = this.cur;
    else if (key >= this.cur + K) key = this.cur + K - 1;
    const i = key & (K - 1);
    let list = this.lists[i];
    const n = this.lens[i];
    if (n === list.length) {
      const b = new Int32Array(list.length * 2);
      b.set(list);
      this.lists[i] = list = b;
    }
    list[n] = cell;
    this.lens[i] = n + 1;
    this.size++;
  }
  pop(): number {
    if (this.size === 0) return -1;
    const K = BucketQueue.K;
    for (;;) {
      const i = this.cur & (K - 1);
      const n = this.lens[i];
      if (n > 0) {
        this.lens[i] = n - 1;
        this.size--;
        return this.lists[i][n - 1];
      }
      this.cur++;
    }
  }
  bytes(): number {
    let s = 0;
    for (const l of this.lists) s += l.byteLength;
    return s;
  }
}

// ---------------------------------------------------------------------------
// 陸塊の連結成分（小島の判定）
// ---------------------------------------------------------------------------

/**
 * 領土・その他除外の画素の 4 連結成分（大陸・島のラベリング lib/land/landLabels.ts と同じ処理）。
 * Worker では面積タブの「大陸・島」と共有したラベリング結果を MaritimeInput.land で渡すので、ここは単体で使うとき用。
 */
export function landComponents(runs: ColorRuns, classOf: (key: number) => number): LandComponentsLike {
  const l = labelLandMasses(runs, (k) => {
    const c = classOf(k);
    return c === KEY_LAND || c === KEY_EXCLUDED;
  });
  return { comp: l.runComp, areaUnit: l.areaUnit, pixels: l.pixels };
}

// ---------------------------------------------------------------------------
// シード抽出
// ---------------------------------------------------------------------------

export interface MaritimeSeeds {
  /** 画素番号 y·W + x（行順・行内は x 順） */
  pix: Uint32Array;
  owner: Uint16Array;
  /** 1 = EEZ のシードにしてよい */
  eez: Uint8Array;
  /** 行 y のシードは rowStart[y] 〜 rowStart[y+1]-1 */
  rowStart: Uint32Array;
  rockSeeds: number;
  rockIslands: number;
}

/** ON の水塊に 4 近傍で接する領土の画素を、元解像度のまま全部拾う */
export function extractSeeds(
  input: MaritimeInput,
  rock: { minAreaUnit: number; minPixels: number } | null,
  onRow?: (y: number) => void,
): MaritimeSeeds {
  const { runs, runComp, bodyMode } = input;
  const { width: W, height: H, rowStart: rs, x: xs, key: keys } = runs;
  const isOn = (r: number) => {
    const b = runComp[r];
    return b >= 0 && bodyMode[b] !== MODE_OFF;
  };
  const land = rock ? (input.land ?? landComponents(runs, input.classOf)) : null;
  const rockComps = new Set<number>();
  const ownerCache = new Map<number, number>();
  const ownerOfKey = (k: number) => {
    let o = ownerCache.get(k);
    if (o === undefined) {
      o = input.classOf(k) === KEY_LAND ? input.ownerOf(k) : 0;
      if (o > MAX_OWNER_ID) throw new Error(`領土の色が多すぎます（色 ID ${o} が上限 ${MAX_OWNER_ID} を超えています）。`);
      ownerCache.set(k, o);
    }
    return o;
  };

  const pix = new GrowU32(4096);
  const own = new GrowU16(4096);
  const eez = new GrowU8(4096);
  const rowStart = new Uint32Array(H + 1);
  const stamp = new Int32Array(W).fill(-1);
  const list: number[] = [];
  let rockSeeds = 0;

  for (let y = 0; y < H; y++) {
    rowStart[y] = pix.n;
    if (onRow && (y & 255) === 0) onRow(y);
    const a0 = rs[y];
    const a1 = rs[y + 1];
    const hasUp = y > 0;
    const hasDown = y + 1 < H;
    let pu = hasUp ? rs[y - 1] : 0;
    const puEnd = hasUp ? rs[y] : 0;
    let pd = hasDown ? rs[y + 1] : 0;
    const pdEnd = hasDown ? rs[y + 2] : 0;
    for (let r = a0; r < a1; r++) {
      const x0 = xs[r];
      const x1 = r + 1 < a1 ? xs[r + 1] : W;
      while (pu < puEnd && (pu + 1 < puEnd ? xs[pu + 1] : W) <= x0) pu++;
      while (pd < pdEnd && (pd + 1 < pdEnd ? xs[pd + 1] : W) <= x0) pd++;
      if (runComp[r] >= 0) continue; // 水そのもの
      // ON の水に接しているか（安い判定を先に）
      const lr = r > a0 ? r - 1 : a1 - 1;
      const rr = r + 1 < a1 ? r + 1 : a0;
      const left = lr !== r && isOn(lr);
      const right = rr !== r && isOn(rr);
      let vert = false;
      for (let q = pu; !vert && q < puEnd && xs[q] < x1; q++) if (isOn(q)) vert = true;
      for (let q = pd; !vert && q < pdEnd && xs[q] < x1; q++) if (isOn(q)) vert = true;
      if (!left && !right && !vert) continue;
      const o = ownerOfKey(keys[r]);
      if (o <= 0) continue;
      let allowEez = 1;
      if (land && rock) {
        const c = land.comp[r];
        if (c >= 0 && (land.areaUnit[c] < rock.minAreaUnit || land.pixels[c] < rock.minPixels)) {
          allowEez = 0;
          rockComps.add(c);
        }
      }
      list.length = 0;
      const mark = (x: number) => {
        if (stamp[x] !== y) {
          stamp[x] = y;
          list.push(x);
        }
      };
      if (left) mark(x0);
      if (right) mark(x1 - 1);
      if (vert) {
        for (let q = pu; q < puEnd && xs[q] < x1; q++) {
          if (!isOn(q)) continue;
          const e = Math.min(x1, q + 1 < puEnd ? xs[q + 1] : W);
          for (let x = Math.max(x0, xs[q]); x < e; x++) mark(x);
        }
        for (let q = pd; q < pdEnd && xs[q] < x1; q++) {
          if (!isOn(q)) continue;
          const e = Math.min(x1, q + 1 < pdEnd ? xs[q + 1] : W);
          for (let x = Math.max(x0, xs[q]); x < e; x++) mark(x);
        }
      }
      if (list.length > 1) list.sort((a, b) => a - b);
      const base = y * W;
      for (const x of list) {
        pix.push(base + x);
        own.push(o);
        eez.push(allowEez);
      }
      if (!allowEez) rockSeeds += list.length;
    }
  }
  rowStart[H] = pix.n;
  return {
    pix: pix.done(),
    owner: own.done(),
    eez: eez.done(),
    rowStart,
    rockSeeds,
    rockIslands: rockComps.size,
  };
}

// ---------------------------------------------------------------------------
// 本体
// ---------------------------------------------------------------------------

/** 全面中間線の水塊が触れるバンドは、その水塊の行範囲全体まで作業領域を広げる（隣のバンドと同じになれば統合） */
function extendBands(
  plan: BandPlan[],
  gridH: number,
  scale: number,
  bodies: readonly { minY: number; maxY: number }[],
  bodyMode: Uint8Array,
): BandPlan[] {
  const med: [number, number][] = [];
  for (let b = 0; b < bodies.length; b++) {
    if (bodyMode[b] !== MODE_MEDIAN) continue;
    med.push([Math.max(0, Math.floor(bodies[b].minY / scale) - 1), Math.min(gridH, Math.floor(bodies[b].maxY / scale) + 2)]);
  }
  if (med.length === 0) return plan;
  const ext = plan.map((p) => {
    let { ry0, ry1 } = p;
    for (let changed = true; changed;) {
      changed = false;
      for (const [m0, m1] of med) {
        if (m1 <= ry0 || m0 >= ry1) continue;
        if (m0 < ry0) {
          ry0 = m0;
          changed = true;
        }
        if (m1 > ry1) {
          ry1 = m1;
          changed = true;
        }
      }
    }
    return { ...p, ry0, ry1 };
  });
  const out: BandPlan[] = [];
  for (const p of ext) {
    const last = out[out.length - 1];
    // 作業領域が前のバンドに含まれるならまとめる（同じ大きな水塊を何度も解かない）
    if (last && p.ry0 >= last.ry0 && p.ry1 <= last.ry1) last.cy1 = p.cy1;
    else if (last && last.ry0 >= p.ry0 && last.ry1 <= p.ry1) {
      last.cy1 = p.cy1;
      last.ry0 = p.ry0;
      last.ry1 = p.ry1;
    } else out.push({ ...p });
  }
  return out;
}

export function computeMaritime(input: MaritimeInput, params: MaritimeParams, onProgress?: MaritimeProgress): MaritimeOutput {
  const { runs, runComp, bodyMode } = input;
  const W = runs.width;
  const H = runs.height;
  const rs = runs.rowStart;
  const xs = runs.x;
  const s = Math.max(1, Math.floor(params.scale));
  const GW = Math.ceil(W / s);
  const GH = Math.ceil(H / s);
  const R = params.radiusKm;
  if (!(R > 0)) throw new Error('惑星半径が正しくありません。');

  const tTerr = chord2OfAngle(params.territorialKm / R);
  const tCont = params.contiguousKm !== null ? chord2OfAngle(params.contiguousKm / R) : -1;
  const tEez = params.eezKm !== null ? chord2OfAngle(params.eezKm / R) : -1;
  /** パス 2（EEZ）の通常セルの上限。接続水域も EEZ も切ってあれば 0（全面中間線の水塊だけ計算） */
  const outerLimit = Math.max(tCont, tEez, 0);
  const hasMedian = bodyMode.some((m) => m === MODE_MEDIAN);

  // --- シード ---
  onProgress?.('seeds', 0);
  const useRock = (params.rockMinAreaUnit ?? 0) > 0 || (params.rockMinPixels ?? 0) > 0;
  const seeds = extractSeeds(
    input,
    useRock ? { minAreaUnit: params.rockMinAreaUnit ?? 0, minPixels: params.rockMinPixels ?? 0 } : null,
    (y) => onProgress?.('seeds', y / H),
  );
  const nSeeds = seeds.pix.length;

  // 元解像度の画素中心の sin/cos（シードのベクトル）と、計算グリッドのセル中心の sin/cos
  const rowCos = new Float64Array(H);
  const rowSin = new Float64Array(H);
  for (let y = 0; y < H; y++) {
    const phi = Math.PI / 2 - ((y + 0.5) / H) * Math.PI;
    rowCos[y] = Math.cos(phi);
    rowSin[y] = Math.sin(phi);
  }
  const colCos = new Float64Array(W);
  const colSin = new Float64Array(W);
  for (let x = 0; x < W; x++) {
    const lam = -Math.PI + ((x + 0.5) / W) * 2 * Math.PI;
    colCos[x] = Math.cos(lam);
    colSin[x] = Math.sin(lam);
  }
  let gRowCos = rowCos;
  let gRowSin = rowSin;
  let gColCos = colCos;
  let gColSin = colSin;
  if (s > 1) {
    gRowCos = new Float64Array(GH);
    gRowSin = new Float64Array(GH);
    for (let gy = 0; gy < GH; gy++) {
      const c = (gy * s + Math.min(H, gy * s + s)) / 2;
      const phi = Math.PI / 2 - (c / H) * Math.PI;
      gRowCos[gy] = Math.cos(phi);
      gRowSin[gy] = Math.sin(phi);
    }
    gColCos = new Float64Array(GW);
    gColSin = new Float64Array(GW);
    for (let gx = 0; gx < GW; gx++) {
      const c = (gx * s + Math.min(W, gx * s + s)) / 2;
      const lam = -Math.PI + (c / W) * 2 * Math.PI;
      gColCos[gx] = Math.cos(lam);
      gColSin[gx] = Math.sin(lam);
    }
  }
  /** バケット幅（弦長）= セル 1 つぶんの角度 */
  const delta = Math.max(Math.PI / GH, (2 * Math.PI) / GW);
  const invDelta = 1 / delta;

  // --- バンド ---
  const maxAngle = Math.max(params.territorialKm, params.contiguousKm ?? 0, params.eezKm ?? 0) / R;
  const margin = marginRows(GH, maxAngle);
  let plan = planBands(GW, GH, margin, params.bandCells ?? DEFAULT_BAND_CELLS);
  if (hasMedian) plan = extendBands(plan, GH, s, input.bodies, bodyMode);
  let maxCells = 0;
  for (const p of plan) maxCells = Math.max(maxCells, (p.ry1 - p.ry0) * GW);
  if (maxCells > MAX_BAND_CELLS) {
    throw new Error(
      `全面中間線分割の水塊が大きく、作業領域（約 ${Math.round((maxCells * WORK_BYTES_PER_CELL) / 1048576)} MB）が上限を超えます。` +
        '計算解像度を「標準」にするか、その水塊を「標準（距離指定）」にしてください。',
    );
  }

  const data = new Uint16Array(GW * GH);
  const mode = new Uint8Array(maxCells);
  const near = new Int32Array(maxCells);
  const dist = new Float32Array(maxCells);
  const queue = new BucketQueue();
  const IN_QUEUE = 0x80;

  const isOnWaterPixel = (x: number, y: number): boolean => {
    // 行 y の x を含むラン（二分探索）
    let lo = rs[y];
    let hi = rs[y + 1] - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (xs[mid] <= x) lo = mid;
      else hi = mid - 1;
    }
    const b = runComp[lo];
    return b >= 0 && bodyMode[b] !== MODE_OFF;
  };

  const totalWork = plan.reduce((a, p) => a + (p.ry1 - p.ry0), 0);
  let workDone = 0;

  for (const band of plan) {
    const { ry0, ry1, cy0, cy1 } = band;
    const rows = ry1 - ry0;
    const N = rows * GW;
    // --- 通れるセル（ON の水塊の画素を 1 つでも含むセル。全面中間線が優先） ---
    mode.fill(0, 0, N);
    let passable = 0;
    const py0 = ry0 * s;
    const py1 = Math.min(H, ry1 * s);
    for (let y = py0; y < py1; y++) {
      const base = (Math.floor(y / s) - ry0) * GW;
      const a1 = rs[y + 1];
      for (let r = rs[y]; r < a1; r++) {
        const b = runComp[r];
        if (b < 0) continue;
        const m = bodyMode[b];
        if (m === MODE_OFF) continue;
        const x0 = xs[r];
        const x1 = r + 1 < a1 ? xs[r + 1] : W;
        const g1 = Math.floor((x1 - 1) / s);
        for (let gx = Math.floor(x0 / s); gx <= g1; gx++) {
          const i = base + gx;
          if (mode[i] === 0) passable++;
          if (mode[i] < m) mode[i] = m;
        }
      }
    }
    if (passable === 0) {
      workDone += rows;
      continue;
    }

    // このバンドに関わるシード（水の隣接画素が作業領域に入るもの）
    const sy0 = Math.max(0, py0 - 1);
    const sy1 = Math.min(H, py1 + 1);
    const sFrom = seeds.rowStart[sy0];
    const sTo = seeds.rowStart[sy1];
    let rockInBand = false;
    for (let i = sFrom; i < sTo && !rockInBand; i++) if (!seeds.eez[i]) rockInBand = true;

    const passes: { all: boolean; std: number; med: number }[] = rockInBand
      ? [
          { all: true, std: tTerr, med: tTerr },
          { all: false, std: outerLimit, med: Infinity },
        ]
      : [{ all: true, std: Math.max(tTerr, outerLimit), med: Infinity }];

    let passIndex = 0;
    for (const pass of passes) {
      near.fill(-1, 0, N);
      dist.fill(Infinity, 0, N);
      for (let i = 0; i < N; i++) mode[i] &= 0x7f;
      queue.reset();
      const stdLimit = pass.std;
      const medLimit = pass.med;

      // --- 初期化：シードの 4 近傍の ON の水の画素 → そのセル ---
      const offer = (sIdx: number, px: number, py: number) => {
        if (py < py0 || py >= py1) return;
        if (!isOnWaterPixel(px, py)) return;
        const gx = Math.floor(px / s);
        const gy = Math.floor(py / s);
        const n = (gy - ry0) * GW + gx;
        const m = mode[n] & 0x7f;
        if (m === 0) return;
        const sp = seeds.pix[sIdx];
        const sy = Math.floor(sp / W);
        const sx = sp - sy * W;
        const ex = gRowCos[gy] * gColCos[gx] - rowCos[sy] * colCos[sx];
        const ey = gRowCos[gy] * gColSin[gx] - rowCos[sy] * colSin[sx];
        const ez = gRowSin[gy] - rowSin[sy];
        const d = Math.fround(ex * ex + ey * ey + ez * ez);
        if (d > (m === MODE_MEDIAN ? medLimit : stdLimit)) return;
        const dn = dist[n];
        if (d < dn || (d === dn && sIdx < near[n])) {
          dist[n] = d;
          near[n] = sIdx;
          if ((mode[n] & IN_QUEUE) === 0) {
            mode[n] |= IN_QUEUE;
            queue.push(n, Math.floor(Math.sqrt(d) * invDelta));
          }
        }
      };
      for (let i = sFrom; i < sTo; i++) {
        if (!pass.all && !seeds.eez[i]) continue;
        const sp = seeds.pix[i];
        const py = Math.floor(sp / W);
        const px = sp - py * W;
        offer(i, px > 0 ? px - 1 : W - 1, py);
        offer(i, px + 1 < W ? px + 1 : 0, py);
        if (py > 0) offer(i, px, py - 1);
        if (py + 1 < H) offer(i, px, py + 1);
      }

      // --- 伝播 ---
      let pops = 0;
      const expect = passable * 1.3;
      for (let c = queue.pop(); c >= 0; c = queue.pop()) {
        mode[c] &= 0x7f;
        if ((++pops & 0xffff) === 0 && onProgress) {
          const local = Math.min(0.99, pops / expect);
          onProgress('zones', (workDone + rows * ((passIndex + local) / passes.length)) / totalWork);
        }
        const sIdx = near[c];
        const sp = seeds.pix[sIdx];
        const sy = Math.floor(sp / W);
        const sx = sp - sy * W;
        const vx = rowCos[sy] * colCos[sx];
        const vy = rowCos[sy] * colSin[sx];
        const vz = rowSin[sy];
        const cy = Math.floor(c / GW);
        const cx = c - cy * GW;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= rows) continue;
          const gy = ry0 + ny;
          const cphi = gRowCos[gy];
          const ez = gRowSin[gy] - vz;
          const ez2 = ez * ez;
          const base = ny * GW;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            let nx = cx + dx;
            if (nx < 0) nx += GW;
            else if (nx >= GW) nx -= GW;
            const n = base + nx;
            const mm = mode[n];
            const m = mm & 0x7f;
            if (m === 0) continue;
            const ex = cphi * gColCos[nx] - vx;
            const ey = cphi * gColSin[nx] - vy;
            const d = Math.fround(ex * ex + ey * ey + ez2);
            if (d > (m === MODE_MEDIAN ? medLimit : stdLimit)) continue;
            const dn = dist[n];
            if (d < dn || (d === dn && sIdx < near[n])) {
              dist[n] = d;
              near[n] = sIdx;
              if ((mm & IN_QUEUE) === 0) {
                mode[n] = mm | IN_QUEUE;
                queue.push(n, Math.floor(Math.sqrt(d) * invDelta));
              }
            }
          }
        }
      }

      // --- コアの行に書き込む ---
      for (let gy = cy0; gy < cy1; gy++) {
        const lb = (gy - ry0) * GW;
        const ob = gy * GW;
        for (let gx = 0; gx < GW; gx++) {
          const sIdx = near[lb + gx];
          if (sIdx < 0) continue;
          const d = dist[lb + gx];
          const owner = seeds.owner[sIdx];
          if (rockInBand && passIndex === 0) {
            data[ob + gx] = (ZONE_TERRITORIAL << ZONE_SHIFT) | owner;
            continue;
          }
          if (rockInBand && data[ob + gx] >>> ZONE_SHIFT === ZONE_TERRITORIAL) continue;
          let zone: number;
          if (d <= tTerr) zone = ZONE_TERRITORIAL;
          else if (tCont >= 0 && d <= tCont) zone = ZONE_CONTIGUOUS;
          else zone = ZONE_EEZ;
          data[ob + gx] = (zone << ZONE_SHIFT) | owner;
        }
      }
      passIndex++;
    }
    workDone += rows;
    onProgress?.('zones', workDone / totalWork);
  }

  // --- 面積（元解像度の ON の水面画素ごと） ---
  onProgress?.('area', 0);
  const rowArea = pixelRowAreaTable(W, H, 1);
  const acc = new Float64Array((MAX_OWNER_ID + 1) * 4);
  const cnt = new Float64Array((MAX_OWNER_ID + 1) * 4);
  const touched = new Int32Array((MAX_OWNER_ID + 1) * 4);
  for (let y = 0; y < H; y++) {
    if ((y & 255) === 0) onProgress?.('area', y / H);
    const base = Math.floor(y / s) * GW;
    const a1 = rs[y + 1];
    let nt = 0;
    for (let r = rs[y]; r < a1; r++) {
      const b = runComp[r];
      if (b < 0 || bodyMode[b] === MODE_OFF) continue;
      const x0 = xs[r];
      const x1 = r + 1 < a1 ? xs[r + 1] : W;
      if (s === 1) {
        for (let x = x0; x < x1; x++) {
          const v = data[base + x];
          const k = (v & OWNER_MASK) * 4 + (v >>> ZONE_SHIFT);
          if (cnt[k] === 0) touched[nt++] = k;
          cnt[k]++;
        }
      } else {
        const g1 = Math.floor((x1 - 1) / s);
        for (let gx = Math.floor(x0 / s); gx <= g1; gx++) {
          const n = Math.min(x1, gx * s + s) - Math.max(x0, gx * s);
          const v = data[base + gx];
          const k = (v & OWNER_MASK) * 4 + (v >>> ZONE_SHIFT);
          if (cnt[k] === 0) touched[nt++] = k;
          cnt[k] += n;
        }
      }
    }
    const ra = rowArea[y];
    for (let i = 0; i < nt; i++) {
      const k = touched[i];
      acc[k] += cnt[k] * ra;
      cnt[k] = 0;
    }
  }
  const ownerList: number[] = [];
  let total = 0;
  for (let o = 0; o <= MAX_OWNER_ID; o++) {
    const a = acc[o * 4] + acc[o * 4 + 1] + acc[o * 4 + 2] + acc[o * 4 + 3];
    total += a;
    if (o > 0 && acc[o * 4 + 1] + acc[o * 4 + 2] + acc[o * 4 + 3] > 0) ownerList.push(o);
  }
  const owners = Int32Array.from(ownerList);
  const ownerAreas = new Float64Array(owners.length * 3);
  owners.forEach((o, i) => {
    ownerAreas[i * 3] = acc[o * 4 + ZONE_TERRITORIAL];
    ownerAreas[i * 3 + 1] = acc[o * 4 + ZONE_CONTIGUOUS];
    ownerAreas[i * 3 + 2] = acc[o * 4 + ZONE_EEZ];
  });
  onProgress?.('area', 1);

  const seedBytes = nSeeds * 7 + (H + 1) * 4;
  return {
    gridW: GW,
    gridH: GH,
    scale: s,
    data,
    seedCount: nSeeds,
    rockSeedCount: seeds.rockSeeds,
    rockIslands: seeds.rockIslands,
    owners,
    ownerAreas,
    highSeasArea: acc[0],
    totalArea: total,
    bands: plan.length,
    peakWorkBytes: maxCells * WORK_BYTES_PER_CELL + seedBytes + queue.bytes(),
  };
}

// ---------------------------------------------------------------------------
// 水塊ごとの沿岸国数
// ---------------------------------------------------------------------------

/** 水塊ごとに、4 近傍で接する領土の所属国の数 */
export function coastalOwnerCounts(
  runs: ColorRuns,
  runComp: Int32Array,
  nBodies: number,
  classOf: (key: number) => number,
  ownerOf: (key: number) => number,
): Int32Array {
  const { width: W, height: H, rowStart: rs, x: xs, key: keys } = runs;
  const ownerCache = new Map<number, number>();
  const ownerAt = (r: number) => {
    const k = keys[r];
    let o = ownerCache.get(k);
    if (o === undefined) {
      o = classOf(k) === KEY_LAND ? ownerOf(k) : 0;
      ownerCache.set(k, o);
    }
    return o;
  };
  const pairs = new Set<number>();
  const add = (b: number, r: number) => {
    if (runComp[r] >= 0) return;
    const o = ownerAt(r);
    if (o > 0) pairs.add(b * 65536 + o);
  };
  /** 行 yy の [x0, x1) に重なるランを調べる（x0 を含むランから二分探索） */
  const scanRow = (b: number, yy: number, x0: number, x1: number) => {
    const q1 = rs[yy + 1];
    let lo = rs[yy];
    let hi = q1 - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (xs[mid] <= x0) lo = mid;
      else hi = mid - 1;
    }
    for (let q = lo; q < q1 && xs[q] < x1; q++) add(b, q);
  };
  for (let y = 0; y < H; y++) {
    const a0 = rs[y];
    const a1 = rs[y + 1];
    for (let r = a0; r < a1; r++) {
      const b = runComp[r];
      if (b < 0) continue;
      if (a1 - a0 > 1) {
        add(b, r > a0 ? r - 1 : a1 - 1);
        add(b, r + 1 < a1 ? r + 1 : a0);
      }
      const x0 = xs[r];
      const x1 = r + 1 < a1 ? xs[r + 1] : W;
      if (y > 0) scanRow(b, y - 1, x0, x1);
      if (y + 1 < H) scanRow(b, y + 1, x0, x1);
    }
  }
  const out = new Int32Array(nBodies);
  for (const p of pairs) out[Math.floor(p / 65536)]++;
  return out;
}
