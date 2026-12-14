/**
 * 陸塊（大陸・島）の連結成分ラベリング（Worker で実行する純粋関数）。
 *
 * - 対象は「陸」と判定された色の画素（既定は役割 land。未所属地 excluded を含めることもできる）。
 *   色（国・管区）が違っても陸どうしなら連結する（国境をまたいで 1 つの大陸・島になる）。
 * - 画素ごとのラベル配列は作らない。既存の色ラン表現の上で、ランごとの陸塊番号（Int32Array、4 B / ラン）だけを持つ。
 * - 連結は非再帰の Union-Find（経路半減）。つなぐのは
 *     同じ行で隣り合う陸ラン / 上下の行で重なるラン / 行の両端（x = 0 と x = W−1、経度 ±180° の巡回）/
 *     極点（北極行 y = 0 の陸どうし、南極行 y = H−1 の陸どうし。極は 1 点なので同じ陸塊）
 * - 陸塊ごとに、厳密な球面面積（行ごとの A(y)）・画素数・面積重み付きの単位ベクトル和（球面重心）・
 *   巡回を考えた外接矩形・構成色（国・管区）の内訳・接する水塊を集計する。
 * - 内訳と接する水塊は CSR（開始位置の配列＋値の配列）で返す（陸塊が数十万あっても型付き配列だけで済む）。
 * - 番号は面積の大きい順（0 が最大）。同じ面積なら北・西から。
 *
 * 領海・EEZ の「小島（岩）除外」もこの結果（runComp・areaUnit・pixels）を使う（Worker 内で 1 度だけ計算して共有）。
 */

import { pixelRowAreaTable } from '../geo/area';
import { pixelCenterLatRad, pixelCenterLonRad } from '../geo/coords';
import type { ColorRuns } from '../raster/runs';
import { circularSpan } from '../water/waterMask';

export interface LandMassStats {
  count: number;
  /** 単位球上の面積（sr） */
  areaUnit: Float64Array;
  pixels: Float64Array;
  /** 面積重み付きの単位ベクトル和（球面重心用） */
  sx: Float64Array;
  sy: Float64Array;
  sz: Float64Array;
  minY: Int32Array;
  maxY: Int32Array;
  /** 外接矩形の左端（0〜W-1。右へ巡回して bw 画素） */
  bx0: Int32Array;
  bw: Int32Array;
  /** ラスター順で最初の画素（名前・メモを覚えておくための目印） */
  seedX: Int32Array;
  seedY: Int32Array;
  /** 陸塊 i の構成色は colorStart[i] 〜 colorStart[i+1]-1（面積の大きい順） */
  colorStart: Uint32Array;
  colorKey: Int32Array;
  colorArea: Float64Array;
  colorPixels: Float64Array;
  /** 陸塊 i が 4 近傍で接する水塊の番号は waterStart[i] 〜 waterStart[i+1]-1（昇順） */
  waterStart: Uint32Array;
  waterIds: Int32Array;
}

export interface LandLabels extends LandMassStats {
  /** ランごとの陸塊番号（陸でなければ -1） */
  runComp: Int32Array;
}

/** EEZ の小島判定が使う最小限の形 */
export interface LandComponentsLike {
  comp: Int32Array;
  areaUnit: Float64Array;
  pixels: Float64Array;
}

/**
 * 陸塊をラベリングする。
 * @param isLandKey 色（0xRRGGBB、透過は -1）が陸か
 * @param waterComp ランごとの水塊番号（lib/coast/water.ts の runComp）。null なら接する水塊を数えない
 */
export function labelLandMasses(runs: ColorRuns, isLandKey: (key: number) => boolean, waterComp: Int32Array | null = null): LandLabels {
  const { width: W, height: H, rowStart: rs, x: xs, key: keys } = runs;
  const N = keys.length;

  // --- 陸のラン（parent = 自分、陸でなければ -1） ---
  const parent = new Int32Array(N);
  const landCache = new Map<number, boolean>();
  for (let r = 0; r < N; r++) {
    const k = keys[r];
    let l = landCache.get(k);
    if (l === undefined) {
      l = k >= 0 && isLandKey(k);
      landCache.set(k, l);
    }
    parent[r] = l ? r : -1;
  }
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  // 根は常に成分内で最小のラン番号（あとで成分番号を上書きしても、後続のランの参照先が壊れない）
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      if (ra < rb) parent[rb] = ra;
      else parent[ra] = rb;
    }
  };
  // 巡回・極点でつないだランの印（外接矩形を列の占有から求め直す成分を見分ける）
  const wrapRuns: number[] = [];

  for (let y = 0; y < H; y++) {
    const a0 = rs[y];
    const a1 = rs[y + 1];
    for (let r = a0 + 1; r < a1; r++) if (parent[r] >= 0 && parent[r - 1] >= 0) union(r, r - 1);
    // ±180° の巡回（行の最初と最後のラン）
    if (a1 - a0 > 1 && parent[a0] >= 0 && parent[a1 - 1] >= 0) {
      union(a0, a1 - 1);
      wrapRuns.push(a0);
    }
    // 極点：北極行・南極行の陸はすべて同じ点（極）に接する
    if (y === 0 || y === H - 1) {
      let first = -1;
      for (let r = a0; r < a1; r++) {
        if (parent[r] < 0) continue;
        if (first < 0) first = r;
        else {
          union(first, r);
          wrapRuns.push(first);
        }
      }
    }
    if (y + 1 >= H) continue;
    // 下の行との重なり（2 本のポインタで走査）
    let q = rs[y + 1];
    const q1 = rs[y + 2];
    for (let r = a0; r < a1; r++) {
      const x0 = xs[r];
      const x1 = r + 1 < a1 ? xs[r + 1] : W;
      while (q < q1 && (q + 1 < q1 ? xs[q + 1] : W) <= x0) q++;
      if (parent[r] < 0) continue;
      for (let k = q; k < q1 && xs[k] < x1; k++) if (parent[k] >= 0) union(r, k);
    }
  }

  // --- 成分番号（ラスター順）を振る。parent を成分番号で上書きする ---
  for (let r = 0; r < N; r++) if (parent[r] >= 0) parent[r] = find(r);
  // 根は成分内で最小のラン番号なので、前から順に上書きしても、後続のランは「根の位置にある成分番号」を引ける
  let n = 0;
  for (let r = 0; r < N; r++) {
    const root = parent[r];
    if (root < 0) continue;
    parent[r] = root === r ? n++ : parent[root];
  }
  const comp = parent; // 以後はランごとの成分番号（仮、ラスター順）

  const needOcc = new Uint8Array(n);
  for (const r of wrapRuns) needOcc[comp[r]] = 1;

  // --- 集計 ---
  const rowArea = pixelRowAreaTable(W, H, 1);
  const cosPrefix = new Float64Array(W + 1);
  const sinPrefix = new Float64Array(W + 1);
  for (let x = 0; x < W; x++) {
    const lon = pixelCenterLonRad(x, W);
    cosPrefix[x + 1] = cosPrefix[x] + Math.cos(lon);
    sinPrefix[x + 1] = sinPrefix[x] + Math.sin(lon);
  }
  const areaUnit = new Float64Array(n);
  const pixels = new Float64Array(n);
  const sx = new Float64Array(n);
  const sy = new Float64Array(n);
  const sz = new Float64Array(n);
  const minY = new Int32Array(n).fill(-1);
  const maxY = new Int32Array(n);
  const minX = new Int32Array(n).fill(W);
  const maxX = new Int32Array(n).fill(-1);
  const seedX = new Int32Array(n);
  const seedY = new Int32Array(n);
  // 構成色：最初に出会った色は配列で、2 色目以降だけ Map で数える（1 色だけの小島が大量でも軽い）
  const c0Key = new Int32Array(n);
  const c0Area = new Float64Array(n);
  const c0Px = new Float64Array(n);
  const STRIDE = 1 << 18; // 色の番号の上限（色は高々 65,536 種）
  const extraIdx = new Map<number, number>(); // 色 → 小さな番号
  const extraKeys: number[] = [];
  const extra = new Map<number, [number, number]>(); // 成分 × 色番号 → [面積, 画素]
  let extraColors = 0;

  for (let y = 0; y < H; y++) {
    const a = rowArea[y];
    const lat = pixelCenterLatRad(y, H);
    const cl = Math.cos(lat);
    const sl = Math.sin(lat);
    const a1 = rs[y + 1];
    for (let r = rs[y]; r < a1; r++) {
      const c = comp[r];
      if (c < 0) continue;
      const x0 = xs[r];
      const x1 = r + 1 < a1 ? xs[r + 1] : W;
      const len = x1 - x0;
      const ar = a * len;
      if (minY[c] < 0) {
        minY[c] = y;
        seedX[c] = x0;
        seedY[c] = y;
        c0Key[c] = keys[r];
      }
      maxY[c] = y;
      if (x0 < minX[c]) minX[c] = x0;
      if (x1 - 1 > maxX[c]) maxX[c] = x1 - 1;
      areaUnit[c] += ar;
      pixels[c] += len;
      sx[c] += a * cl * (cosPrefix[x1] - cosPrefix[x0]);
      sy[c] += a * cl * (sinPrefix[x1] - sinPrefix[x0]);
      sz[c] += ar * sl;
      const k = keys[r];
      if (k === c0Key[c]) {
        c0Area[c] += ar;
        c0Px[c] += len;
      } else {
        let ci = extraIdx.get(k);
        if (ci === undefined) {
          ci = extraKeys.length;
          extraIdx.set(k, ci);
          extraKeys.push(k);
        }
        const mk = c * STRIDE + ci;
        const e = extra.get(mk);
        if (e) {
          e[0] += ar;
          e[1] += len;
        } else {
          extra.set(mk, [ar, len]);
          extraColors++;
        }
      }
    }
  }

  // --- 外接矩形（巡回・極点でつながった成分だけ列の占有から求める） ---
  const bx0 = new Int32Array(n);
  const bw = new Int32Array(n);
  const occOf = new Map<number, Uint8Array>();
  for (let c = 0; c < n; c++) {
    if (needOcc[c]) occOf.set(c, new Uint8Array(W));
    else {
      bx0[c] = minX[c];
      bw[c] = maxX[c] - minX[c] + 1;
    }
  }
  if (occOf.size > 0) {
    for (let y = 0; y < H; y++) {
      const a1 = rs[y + 1];
      for (let r = rs[y]; r < a1; r++) {
        const c = comp[r];
        if (c < 0 || !needOcc[c]) continue;
        occOf.get(c)!.fill(1, xs[r], r + 1 < a1 ? xs[r + 1] : W);
      }
    }
    for (const [c, occ] of occOf) {
      const s = circularSpan(occ);
      bx0[c] = s.x0;
      bw[c] = s.w;
    }
  }

  // --- 接する水塊（4 近傍。左右は巡回） ---
  const waterPairs = new Set<number>();
  let nBodies = 0;
  if (waterComp) {
    for (let r = 0; r < N; r++) if (waterComp[r] + 1 > nBodies) nBodies = waterComp[r] + 1;
    const addW = (c: number, q: number) => {
      const b = waterComp[q];
      if (b >= 0) waterPairs.add(c * nBodies + b);
    };
    for (let y = 0; y < H; y++) {
      const a0 = rs[y];
      const a1 = rs[y + 1];
      let pu = y > 0 ? rs[y - 1] : 0;
      const puEnd = y > 0 ? rs[y] : 0;
      let pd = y + 1 < H ? rs[y + 1] : 0;
      const pdEnd = y + 1 < H ? rs[y + 2] : 0;
      for (let r = a0; r < a1; r++) {
        const x0 = xs[r];
        const x1 = r + 1 < a1 ? xs[r + 1] : W;
        while (pu < puEnd && (pu + 1 < puEnd ? xs[pu + 1] : W) <= x0) pu++;
        while (pd < pdEnd && (pd + 1 < pdEnd ? xs[pd + 1] : W) <= x0) pd++;
        const c = comp[r];
        if (c < 0) continue;
        const lr = r > a0 ? r - 1 : a1 - 1;
        const rr = r + 1 < a1 ? r + 1 : a0;
        if (lr !== r) addW(c, lr);
        if (rr !== r) addW(c, rr);
        for (let q = pu; q < puEnd && xs[q] < x1; q++) addW(c, q);
        for (let q = pd; q < pdEnd && xs[q] < x1; q++) addW(c, q);
      }
    }
  }

  // --- 面積の大きい順に番号を振り直す ---
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((p, q) => areaUnit[q] - areaUnit[p] || seedY[p] - seedY[q] || seedX[p] - seedX[q]);
  const idOf = new Int32Array(n);
  for (let i = 0; i < n; i++) idOf[order[i]] = i;
  for (let r = 0; r < N; r++) if (comp[r] >= 0) comp[r] = idOf[comp[r]];

  const perm = <T extends Float64Array | Int32Array>(src: T, Ctor: { new (len: number): T }): T => {
    const out = new Ctor(n);
    for (let i = 0; i < n; i++) out[i] = src[order[i]];
    return out;
  };

  // 構成色の CSR
  const extraByComp = new Map<number, [number, number, number][]>();
  for (const [mk, [ar, px]] of extra) {
    const c = Math.floor(mk / STRIDE);
    const ci = mk - c * STRIDE;
    let list = extraByComp.get(c);
    if (!list) {
      list = [];
      extraByComp.set(c, list);
    }
    list.push([extraKeys[ci], ar, px]);
  }
  const colorStart = new Uint32Array(n + 1);
  const total = n + extraColors;
  const colorKey = new Int32Array(total);
  const colorArea = new Float64Array(total);
  const colorPixels = new Float64Array(total);
  let p = 0;
  for (let i = 0; i < n; i++) {
    const c = order[i];
    colorStart[i] = p;
    const list: [number, number, number][] = [[c0Key[c], c0Area[c], c0Px[c]]];
    const ex = extraByComp.get(c);
    if (ex) list.push(...ex);
    if (list.length > 1) list.sort((u, v) => v[1] - u[1] || u[0] - v[0]);
    for (const [k, ar, px] of list) {
      colorKey[p] = k;
      colorArea[p] = ar;
      colorPixels[p] = px;
      p++;
    }
  }
  colorStart[n] = p;

  // 接する水塊の CSR
  const waterStart = new Uint32Array(n + 1);
  const waterIds = new Int32Array(waterPairs.size);
  if (waterPairs.size > 0) {
    const pairs = Array.from(waterPairs, (v) => {
      const c = Math.floor(v / nBodies);
      return [idOf[c], v - c * nBodies] as const;
    }).sort((u, v) => u[0] - v[0] || u[1] - v[1]);
    let j = 0;
    for (let i = 0; i < n; i++) {
      waterStart[i] = j;
      while (j < pairs.length && pairs[j][0] === i) {
        waterIds[j] = pairs[j][1];
        j++;
      }
    }
    waterStart[n] = j;
  }

  return {
    runComp: comp,
    count: n,
    areaUnit: perm(areaUnit, Float64Array),
    pixels: perm(pixels, Float64Array),
    sx: perm(sx, Float64Array),
    sy: perm(sy, Float64Array),
    sz: perm(sz, Float64Array),
    minY: perm(minY, Int32Array),
    maxY: perm(maxY, Int32Array),
    bx0: perm(bx0, Int32Array),
    bw: perm(bw, Int32Array),
    seedX: perm(seedX, Int32Array),
    seedY: perm(seedY, Int32Array),
    colorStart,
    colorKey,
    colorArea,
    colorPixels,
    waterStart,
    waterIds,
  };
}

/** ピクセル (x, y) の陸塊番号（陸でなければ -1）。x は巡回 */
export function landAt(runs: ColorRuns, runComp: Int32Array, x: number, y: number): number {
  if (y < 0 || y >= runs.height) return -1;
  const xx = ((x % runs.width) + runs.width) % runs.width;
  let lo = runs.rowStart[y];
  let hi = runs.rowStart[y + 1] - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (runs.x[mid] <= xx) lo = mid;
    else hi = mid - 1;
  }
  return runComp[lo];
}

/** 統計だけ（runComp を除く）を、Worker から送るために複製する */
export function landStatsCopy(l: LandMassStats): LandMassStats {
  return {
    count: l.count,
    areaUnit: l.areaUnit.slice(),
    pixels: l.pixels.slice(),
    sx: l.sx.slice(),
    sy: l.sy.slice(),
    sz: l.sz.slice(),
    minY: l.minY.slice(),
    maxY: l.maxY.slice(),
    bx0: l.bx0.slice(),
    bw: l.bw.slice(),
    seedX: l.seedX.slice(),
    seedY: l.seedY.slice(),
    colorStart: l.colorStart.slice(),
    colorKey: l.colorKey.slice(),
    colorArea: l.colorArea.slice(),
    colorPixels: l.colorPixels.slice(),
    waterStart: l.waterStart.slice(),
    waterIds: l.waterIds.slice(),
  };
}

export function landStatsTransfer(l: LandMassStats): Transferable[] {
  return [
    l.areaUnit,
    l.pixels,
    l.sx,
    l.sy,
    l.sz,
    l.minY,
    l.maxY,
    l.bx0,
    l.bw,
    l.seedX,
    l.seedY,
    l.colorStart,
    l.colorKey,
    l.colorArea,
    l.colorPixels,
    l.waterStart,
    l.waterIds,
  ].map((a) => a.buffer as ArrayBuffer);
}

/** 陸塊の目印（画像サイズと最初の画素）。名前・メモ・種別の保存キーにする */
export function landSeedKey(width: number, height: number, seedX: number, seedY: number): string {
  return `${width}x${height}:${seedX},${seedY}`;
}
