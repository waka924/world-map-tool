/**
 * 対象色の境界輪郭（ピクセル辺）を抽出して、連結した頂点列（チェーン）にする（SPEC 4.6 手順 1）。
 *
 * - 頂点はピクセルの角 (i, j)（0 ≤ i ≤ W, 0 ≤ j ≤ H）。経度方向は i = W と i = 0 が同じ経線（左右端で巡回）。
 * - j = 0（北極）・j = H（南極）の頂点はそれぞれ 1 点に縮退するので、同じ頂点として連結する。
 *   極の外側には隣接ピクセルがないため、極の辺は境界にしない。
 * - 各辺は「対象色を右手に見る」向き（画像座標で時計回り）に張る。
 *   閉じた輪郭は閉じたチェーン、海岸線モードで陸の国境にぶつかる部分は開いたチェーンになる。
 */

import { rgbToKey } from '../color';

export const LABEL_OTHER = 0;
export const LABEL_TARGET = 1;
export const LABEL_SEA = 2;

export type BoundaryMode = 'coast' | 'perimeter';

export interface BoundaryChains {
  /** 頂点座標 (i, j) を全チェーン分つなげた配列 */
  coords: Int32Array;
  /** チェーン k の頂点は offsets[k] 〜 offsets[k+1]-1（頂点インデックス） */
  offsets: Uint32Array;
  /** 1 なら閉じた輪郭（先頭と末尾の頂点が同じ） */
  closed: Uint8Array;
  /** 境界辺（= 1 ピクセル辺）の総数 */
  edgeCount: number;
}

/**
 * 生 RGBA（画像の y0 行目から rows 行ぶん）をラベルに変換する。
 * α = 0 は「その他」（海扱いしない）。excluded は「海・背景として除外」に指定された色。
 */
export function labelBand(rgba: Uint8Array, width: number, rows: number, targetKey: number, excluded: ReadonlySet<number>): Uint8Array {
  const n = width * rows;
  if (rgba.length < n * 4) throw new Error('画像データが行数に足りません');
  const out = new Uint8Array(n);
  const u32 = rgba.byteOffset % 4 === 0 ? new Uint32Array(rgba.buffer, rgba.byteOffset, n) : null;
  let prevWord = -1;
  let prevLabel = LABEL_OTHER;
  for (let p = 0; p < n; p++) {
    // 同じ色が続く間は判定を使い回す（ベタ塗り地図は連続が長い）
    const word = u32 ? u32[p] : -2;
    if (u32 && word === prevWord) {
      out[p] = prevLabel;
      continue;
    }
    const i = p * 4;
    let label = LABEL_OTHER;
    if (rgba[i + 3] !== 0) {
      const key = rgbToKey(rgba[i], rgba[i + 1], rgba[i + 2]);
      label = key === targetKey ? LABEL_TARGET : excluded.has(key) ? LABEL_SEA : LABEL_OTHER;
    }
    out[p] = label;
    prevWord = word;
    prevLabel = label;
  }
  return out;
}

const NORTH = -1;
const SOUTH = -2;

/**
 * ラベル（画像の y0 行目から rows 行ぶん）から境界チェーンを作る。
 * 対象色のピクセルは y0 + 1 〜 y0 + rows - 2 行目（または画像の上端・下端）に収まっている前提
 * （呼び出し側で外接矩形の上下に 1 行ずつ余白を付けて渡す）。
 */
export function traceBoundary(
  labels: Uint8Array,
  width: number,
  height: number,
  y0: number,
  rows: number,
  mode: BoundaryMode,
): BoundaryChains {
  const W = width;
  const H = height;
  const lab = (x: number, y: number): number => {
    const r = y - y0;
    if (r < 0 || r >= rows) return LABEL_OTHER;
    return labels[r * W + x];
  };
  const isBoundary = (n: number) => (mode === 'perimeter' ? n !== LABEL_TARGET : n === LABEL_SEA);

  // --- 1. 境界辺を数えてから格納（2 パス） ---
  const forEachEdge = (emit: (i0: number, j0: number, i1: number, j1: number, dir: number) => void) => {
    for (let r = 0; r < rows; r++) {
      const y = y0 + r;
      const base = r * W;
      for (let x = 0; x < W; x++) {
        if (labels[base + x] !== LABEL_TARGET) continue;
        const xl = x === 0 ? W - 1 : x - 1;
        const xr = x === W - 1 ? 0 : x + 1;
        if (y > 0 && isBoundary(lab(x, y - 1))) emit(x, y, x + 1, y, 0); // 上辺: 右向き
        if (isBoundary(labels[base + xr])) emit(x + 1, y, x + 1, y + 1, 1); // 右辺: 下向き
        if (y < H - 1 && isBoundary(lab(x, y + 1))) emit(x + 1, y + 1, x, y + 1, 2); // 下辺: 左向き
        if (isBoundary(labels[base + xl])) emit(x, y + 1, x, y, 3); // 左辺: 上向き
      }
    }
  };
  let E = 0;
  forEachEdge(() => E++);
  const ei0 = new Int32Array(E),
    ej0 = new Int32Array(E),
    ei1 = new Int32Array(E),
    ej1 = new Int32Array(E);
  const edir = new Uint8Array(E);
  {
    let e = 0;
    forEachEdge((i0, j0, i1, j1, dir) => {
      ei0[e] = i0;
      ej0[e] = j0;
      ei1[e] = i1;
      ej1[e] = j1;
      edir[e] = dir;
      e++;
    });
  }
  return chainsFromEdges({ i0: ei0, j0: ej0, i1: ei1, j1: ej1, dir: edir }, W, H);
}

/** ピクセル辺の集合（各辺は対象を右手に見る向き。dir: 0 右, 1 下, 2 左, 3 上） */
export interface EdgeList {
  i0: Int32Array;
  j0: Int32Array;
  i1: Int32Array;
  j1: Int32Array;
  dir: Uint8Array;
}

/**
 * ピクセル辺をつないでチェーンにする。
 * 開いたチェーンは「出る辺が入る辺より多い」頂点から始め、残りはすべて閉じた輪郭。
 * 分岐点では 右折 → 直進 → 左折 → U ターン の順に選ぶ（対象の領域に沿って回る）。
 */
export function chainsFromEdges(edges: EdgeList, width: number, height: number): BoundaryChains {
  const W = width;
  const H = height;
  const { i0: ei0, j0: ej0, i1: ei1, j1: ej1, dir: edir } = edges;
  const E = ei0.length;
  const vkey = (i: number, j: number) => (j === 0 ? NORTH : j === H ? SOUTH : j * W + (i % W));

  // --- 2. 始点ごとの出辺リスト（連結リスト） ---
  const head = new Map<number, number>();
  const nextOut = new Int32Array(E).fill(-1);
  const inDeg = new Map<number, number>();
  for (let e = 0; e < E; e++) {
    const s = vkey(ei0[e], ej0[e]);
    const h = head.get(s);
    nextOut[e] = h === undefined ? -1 : h;
    head.set(s, e);
    const t = vkey(ei1[e], ej1[e]);
    inDeg.set(t, (inDeg.get(t) ?? 0) + 1);
  }
  const used = new Uint8Array(E);

  /** 頂点 v から出る未使用の辺を、直前の向き d に対して 右折 → 直進 → 左折 → U ターン の順で選ぶ */
  const pickNext = (v: number, d: number): number => {
    let best = -1;
    let bestRank = 9;
    for (let e = head.get(v) ?? -1; e !== -1; e = nextOut[e]) {
      if (used[e]) continue;
      const rank = d < 0 ? 0 : (edir[e] - d + 4) % 4 === 1 ? 0 : edir[e] === d ? 1 : (edir[e] - d + 4) % 4 === 3 ? 2 : 3;
      if (rank < bestRank) {
        best = e;
        bestRank = rank;
        if (rank === 0) break;
      }
    }
    return best;
  };

  const coords: number[] = [];
  const offsets: number[] = [0];
  const closed: number[] = [];

  const walk = (first: number, closable: boolean) => {
    const startKey = vkey(ei0[first], ej0[first]);
    coords.push(ei0[first], ej0[first]);
    let e = first;
    let isClosed = false;
    for (;;) {
      used[e] = 1;
      coords.push(ei1[e], ej1[e]);
      const v = vkey(ei1[e], ej1[e]);
      if (closable && v === startKey) {
        isClosed = true;
        break;
      }
      const n = pickNext(v, edir[e]);
      if (n < 0) break;
      e = n;
    }
    offsets.push(coords.length / 2);
    closed.push(isClosed ? 1 : 0);
  };

  // --- 3. 開いたチェーン（出次数 > 入次数 の頂点から） ---
  for (const [v, h] of head) {
    let out = 0;
    for (let e = h; e !== -1; e = nextOut[e]) out++;
    let extra = out - (inDeg.get(v) ?? 0);
    while (extra > 0) {
      const e = pickNext(v, -1);
      if (e < 0) break;
      walk(e, false);
      extra--;
    }
  }
  // --- 4. 残りはすべて閉じた輪郭 ---
  for (let e = 0; e < E; e++) if (!used[e]) walk(e, true);

  return {
    coords: Int32Array.from(coords),
    offsets: Uint32Array.from(offsets),
    closed: Uint8Array.from(closed),
    edgeCount: E,
  };
}
