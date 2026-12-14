/**
 * 国境（領土どうしの境界）の対称な計測。
 *
 * どちらの国から計算しても同じ値になるよう、計算はすべて「国のペアの無向辺の集合」だけで決まる手順にする。
 *
 * 1. 辺を頂点キー（vy, vx の辞書順。経度方向は折り返すので vx は 0〜W-1 に正規化）で並べ直す。
 * 2. 固定結節点：周囲 4 ピクセルに 3 色以上が集まる頂点（三国国境・国境と海の接点など）、
 *    ペア辺グラフで次数が 2 でない頂点（端点・斜め接触の 4 次数点）、極（画像の上端・下端）。
 * 3. 結節点から結節点までの開いた区間は、両端頂点の辞書順で向きをそろえてから、
 *    両端を固定して球面 Douglas-Peucker を適用する。
 * 4. 結節点を含まない閉ループ（完全包囲の飛び地・内陸国）は、辞書順最小の頂点と、
 *    そこから球面距離が最大の頂点の 2 点で分割して、それぞれ 3. と同じく平滑化する。
 *
 * 入力の辺の順番・向きによらず、走査・分割・平滑化・合計の順番がすべて同じになるため、
 * 任意の 2 国 A, B と ε について L(A, B) と L(B, A) はビット単位で一致する。
 */

import { runAt, runEnd, type ColorRuns } from '../raster/runs';
import { pathAngle, sphericalDouglasPeucker } from './simplify';

/** 無向の単位辺の集合（向きは問わない。頂点 (i, j) は i: 0〜W, j: 0〜H） */
export interface UndirectedEdges {
  count: number;
  i0: ArrayLike<number>;
  j0: ArrayLike<number>;
  i1: ArrayLike<number>;
  j1: ArrayLike<number>;
}

/** 画素 (x, y) の色（透過は -1） */
export type ColorAt = (x: number, y: number) => number;

export interface BorderPairMeasure {
  edgeCount: number;
  /** 区間数（ペア辺グラフの連結成分の数。閉ループは 1） */
  segmentCount: number;
  /** 平滑化の単位（結節点・ループ分割で切った開いた区間）の数 */
  pieceCount: number;
  /** 平滑化後の長さ（単位球、rad） */
  lengthRad: number;
  /** ピクセル辺のままの長さ（単位球、rad） */
  rawLengthRad: number;
  /** 区間（連結成分）ごとの平滑化後の長さ（成分の最小頂点の辞書順） */
  segmentLengthsRad: number[];
  /** 平滑化後の頂点 [lat, lon, …]（度）。区間 k の頂点は offsets[k] 〜 offsets[k+1]-1 */
  latlon: Float64Array;
  offsets: Uint32Array;
  /** すべて開いた区間なので 0 */
  closed: Uint8Array;
  pointCount: number;
  /** 固定結節点の数（確認用） */
  nodeCount: number;
}

export function colorAtFromRuns(runs: ColorRuns): ColorAt {
  return (x, y) => {
    const r = runAt(runs, x, y);
    return runs.key[r];
  };
}

const EMPTY: BorderPairMeasure = {
  edgeCount: 0,
  segmentCount: 0,
  pieceCount: 0,
  lengthRad: 0,
  rawLengthRad: 0,
  segmentLengthsRad: [],
  latlon: new Float64Array(0),
  offsets: Uint32Array.of(0),
  closed: new Uint8Array(0),
  pointCount: 0,
  nodeCount: 0,
};

/**
 * 平滑化前の国境区間（結節点・ループ分割で切った開いた区間、向きは両端の辞書順）。
 * ε を変えたときはこれを使い回して平滑化と長さの合計だけをやり直す。
 */
export interface BorderPieces {
  edgeCount: number;
  nodeCount: number;
  /** 区間（連結成分）の数 */
  segmentCount: number;
  /** 区間の頂点（正規化済み格子座標 vx: 0〜W-1, vy）を [x0, y0, x1, y1, …] でつなげたもの */
  coords: Int32Array<ArrayBuffer>;
  /** 区間 k の頂点は offsets[k] 〜 offsets[k+1]-1（頂点インデックス） */
  offsets: Uint32Array<ArrayBuffer>;
  /** 区間 k が属する連結成分（成分の最小頂点の番号） */
  comp: Int32Array<ArrayBuffer>;
}

const EMPTY_PIECES = (): BorderPieces => ({
  edgeCount: 0,
  nodeCount: 0,
  segmentCount: 0,
  coords: new Int32Array(0),
  offsets: Uint32Array.of(0),
  comp: new Int32Array(0),
});

/**
 * 1 組の国の国境を計測する。
 * colorAt を渡さないと「周囲 4 ピクセルに 3 色以上」の結節点は判定しない（次数と極だけ）。
 */
export function measureBorderPair(
  edges: UndirectedEdges,
  width: number,
  height: number,
  epsRad: number,
  colorAt: ColorAt | null,
): BorderPairMeasure {
  return measureBorderPieces(buildBorderPieces(edges, width, height, colorAt), width, height, epsRad);
}

/** 国境の辺集合を、平滑化の単位（開いた区間）に切り分ける（ε によらない部分） */
export function buildBorderPieces(edges: UndirectedEdges, width: number, height: number, colorAt: ColorAt | null): BorderPieces {
  const W = width;
  const H = height;
  const n = edges.count;
  if (n === 0) return EMPTY_PIECES();

  // --- 1. 辺を正規化（頂点キー = vy·W + vx、vx は 0〜W-1）して辞書順に並べる ---
  const key = (i: number, j: number) => j * W + (i >= W ? i - W : i);
  const lo = new Float64Array(n);
  const hi = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const a = key(edges.i0[k], edges.j0[k]);
    const b = key(edges.i1[k], edges.j1[k]);
    lo[k] = a < b ? a : b;
    hi[k] = a < b ? b : a;
  }
  const order = new Uint32Array(n);
  for (let k = 0; k < n; k++) order[k] = k;
  order.sort((a, b) => lo[a] - lo[b] || hi[a] - hi[b]);
  const eLoBuf = new Float64Array(n);
  const eHiBuf = new Float64Array(n);
  let E = 0;
  for (let t = 0; t < n; t++) {
    const k = order[t];
    if (E > 0 && eLoBuf[E - 1] === lo[k] && eHiBuf[E - 1] === hi[k]) continue; // 重複辺
    eLoBuf[E] = lo[k];
    eHiBuf[E] = hi[k];
    E++;
  }
  const eLo = eLoBuf.subarray(0, E);
  const eHi = eHiBuf.subarray(0, E);

  // --- 2. 頂点（キーの昇順）と隣接リスト（辺の昇順） ---
  const all = new Float64Array(E * 2);
  for (let e = 0; e < E; e++) {
    all[e * 2] = eLo[e];
    all[e * 2 + 1] = eHi[e];
  }
  all.sort();
  let V = 0;
  const vkeys = new Float64Array(all.length);
  for (let t = 0; t < all.length; t++) if (t === 0 || all[t] !== all[t - 1]) vkeys[V++] = all[t];
  // 頂点番号は二分探索で引く（Map を使わない）
  const vindexOf = (k: number): number => {
    let a = 0;
    let b = V - 1;
    while (a < b) {
      const m = (a + b) >> 1;
      if (vkeys[m] < k) a = m + 1;
      else b = m;
    }
    return a;
  };
  const ea = new Int32Array(E);
  const eb = new Int32Array(E);
  const deg = new Int32Array(V);
  for (let e = 0; e < E; e++) {
    ea[e] = vindexOf(eLo[e]);
    eb[e] = vindexOf(eHi[e]);
    deg[ea[e]]++;
    deg[eb[e]]++;
  }
  const start = new Int32Array(V + 1);
  for (let v = 0; v < V; v++) start[v + 1] = start[v] + deg[v];
  const fill = start.slice(0, V);
  const adj = new Int32Array(E * 2);
  for (let e = 0; e < E; e++) {
    adj[fill[ea[e]]++] = e;
    adj[fill[eb[e]]++] = e;
  }

  // --- 3. 固定結節点 ---
  const fixed = new Uint8Array(V);
  const vx = new Int32Array(V);
  const vy = new Int32Array(V);
  let nodeCount = 0;
  const around = [0, 0, 0, 0];
  for (let v = 0; v < V; v++) {
    const y = Math.floor(vkeys[v] / W);
    const x = vkeys[v] - y * W;
    vx[v] = x;
    vy[v] = y;
    let f = deg[v] !== 2 || y === 0 || y === H;
    if (!f && colorAt) {
      const xl = x === 0 ? W - 1 : x - 1;
      let c = 0;
      for (let yy = y - 1; yy <= y; yy++) {
        if (yy < 0 || yy >= H) continue;
        around[c++] = colorAt(xl, yy);
        around[c++] = colorAt(x, yy);
      }
      let distinct = 0;
      for (let p = 0; p < c; p++) {
        let seen = false;
        for (let q = 0; q < p; q++) if (around[q] === around[p]) seen = true;
        if (!seen) distinct++;
      }
      f = distinct >= 3;
    }
    if (f) {
      fixed[v] = 1;
      nodeCount++;
    }
  }

  // 頂点の単位ベクトル（ループの分割点を決めるのに使う。式は measureBorderPieces と同じ）
  const vec = new Float64Array(V * 3);
  for (let v = 0; v < V; v++) {
    const lon = -Math.PI + (vx[v] / W) * 2 * Math.PI;
    const lat = Math.PI / 2 - (vy[v] / H) * Math.PI;
    const c = Math.cos(lat);
    vec[v * 3] = c * Math.cos(lon);
    vec[v * 3 + 1] = c * Math.sin(lon);
    vec[v * 3 + 2] = Math.sin(lat);
  }

  // --- 連結成分（区間数）。成分の番号は最小頂点の番号（= 辞書順最小） ---
  const parent = new Int32Array(V);
  for (let v = 0; v < V; v++) parent[v] = v;
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  for (let e = 0; e < E; e++) {
    const a = find(ea[e]);
    const b = find(eb[e]);
    if (a !== b) {
      if (a < b) parent[b] = a;
      else parent[a] = b;
    }
  }

  // --- 4. 区間の切り出し（頂点番号の列を Int32Array に積む） ---
  const visited = new Uint8Array(E);
  const other = (e: number, v: number) => (ea[e] === v ? eb[e] : ea[e]);
  let pv = new Int32Array(Math.max(16, E + 16)); // 区間の頂点番号（全区間をつなげる）
  let pvn = 0;
  const pieceStart: number[] = [0];
  let path = new Int32Array(Math.max(16, E + 2));

  const pushPiece = (from: number, to: number, reverse: boolean) => {
    const len = to - from + 1;
    if (pvn + len > pv.length) {
      const g = new Int32Array(Math.max(pv.length * 2, pvn + len));
      g.set(pv);
      pv = g;
    }
    if (reverse) for (let t = to; t >= from; t--) pv[pvn++] = path[t];
    else for (let t = from; t <= to; t++) pv[pvn++] = path[t];
    pieceStart.push(pvn);
  };
  /** 開いた区間 path[from..to] の向きをそろえて（両端の辞書順）加える */
  const addOriented = (from: number, to: number) => pushPiece(from, to, path[from] > path[to]);

  /** 頂点 v から辺 e に沿って、固定結節点か v に戻るまでたどる。path に書いて長さを返す */
  const walk = (v: number, e: number): number => {
    let len = 0;
    path[len++] = v;
    let cur = v;
    let edge = e;
    for (;;) {
      visited[edge] = 1;
      const nxt = other(edge, cur);
      if (len === path.length) {
        const g = new Int32Array(path.length * 2);
        g.set(path);
        path = g;
      }
      path[len++] = nxt;
      if (fixed[nxt] || nxt === v) break;
      const e1 = adj[start[nxt]];
      const e2 = adj[start[nxt] + 1];
      const ne = e1 === edge ? e2 : e1;
      if (visited[ne]) break;
      cur = nxt;
      edge = ne;
    }
    return len;
  };

  /** 始点 = 終点の経路を、始点から球面距離最大の頂点で 2 つに分ける */
  const splitClosed = (len: number) => {
    const s = path[0];
    let best = 1;
    let bestDot = Infinity;
    for (let t = 1; t < len - 1; t++) {
      const q = path[t];
      const d = vec[s * 3] * vec[q * 3] + vec[s * 3 + 1] * vec[q * 3 + 1] + vec[s * 3 + 2] * vec[q * 3 + 2];
      // 内積が小さいほど遠い。同じなら辞書順で小さい頂点
      if (d < bestDot || (d === bestDot && q < path[best])) {
        bestDot = d;
        best = t;
      }
    }
    addOriented(0, best);
    addOriented(best, len - 1);
  };

  const addPath = (len: number) => {
    if (len >= 3 && path[0] === path[len - 1]) splitClosed(len);
    else addOriented(0, len - 1);
  };

  for (let v = 0; v < V; v++) {
    if (!fixed[v]) continue;
    for (let t = start[v]; t < start[v + 1]; t++) {
      const e = adj[t];
      if (!visited[e]) addPath(walk(v, e));
    }
  }
  // 結節点を含まない閉ループ：昇順に見て最初に出会う頂点がそのループの辞書順最小頂点
  for (let v = 0; v < V; v++) {
    for (let t = start[v]; t < start[v + 1]; t++) {
      const e = adj[t];
      if (!visited[e]) addPath(walk(v, e));
    }
  }

  // --- 区間の頂点を格子座標のフラット配列にする ---
  const P = pieceStart.length - 1;
  const coords = new Int32Array(pvn * 2);
  for (let t = 0; t < pvn; t++) {
    coords[t * 2] = vx[pv[t]];
    coords[t * 2 + 1] = vy[pv[t]];
  }
  const comp = new Int32Array(P);
  const seenComp = new Set<number>();
  for (let k = 0; k < P; k++) {
    comp[k] = find(pv[pieceStart[k]]);
    seenComp.add(comp[k]);
  }
  return { edgeCount: E, nodeCount, segmentCount: seenComp.size, coords, offsets: Uint32Array.from(pieceStart), comp };
}

/** 切り分けた区間を、両端固定で平滑化して長さを測る（ε を変えたときはここだけやり直す） */
export function measureBorderPieces(p: BorderPieces, width: number, height: number, epsRad: number): BorderPairMeasure {
  const W = width;
  const H = height;
  const P = p.offsets.length - 1;
  if (p.edgeCount === 0) return { ...EMPTY, segmentLengthsRad: [], offsets: Uint32Array.of(0) };
  let lengthRad = 0;
  let rawLengthRad = 0;
  const segLen = new Map<number, number>();
  const parts: Float64Array[] = [];
  const offsets = [0];
  let total = 0;
  for (let k = 0; k < P; k++) {
    const from = p.offsets[k];
    const to = p.offsets[k + 1];
    const m = to - from;
    const pv = new Float64Array(m * 3);
    for (let t = 0; t < m; t++) {
      const lon = -Math.PI + (p.coords[(from + t) * 2] / W) * 2 * Math.PI;
      const lat = Math.PI / 2 - (p.coords[(from + t) * 2 + 1] / H) * Math.PI;
      const c = Math.cos(lat);
      pv[t * 3] = c * Math.cos(lon);
      pv[t * 3 + 1] = c * Math.sin(lon);
      pv[t * 3 + 2] = Math.sin(lat);
    }
    const idx = sphericalDouglasPeucker(pv, epsRad);
    const len = pathAngle(pv, idx);
    lengthRad += len;
    rawLengthRad += pathAngle(pv);
    const comp = p.comp[k];
    segLen.set(comp, (segLen.get(comp) ?? 0) + len);
    const ll = new Float64Array(idx.length * 2);
    for (let t = 0; t < idx.length; t++) {
      const q = from + idx[t];
      ll[t * 2] = 90 - (p.coords[q * 2 + 1] / H) * 180;
      ll[t * 2 + 1] = -180 + (p.coords[q * 2] / W) * 360;
    }
    parts.push(ll);
    total += idx.length;
    offsets.push(total);
  }
  const latlon = new Float64Array(total * 2);
  let o = 0;
  for (const part of parts) {
    latlon.set(part, o);
    o += part.length;
  }
  const comps = [...segLen.keys()].sort((a, b) => a - b);
  return {
    edgeCount: p.edgeCount,
    segmentCount: comps.length,
    pieceCount: P,
    lengthRad,
    rawLengthRad,
    segmentLengthsRad: comps.map((c) => segLen.get(c)!),
    latlon,
    offsets: Uint32Array.from(offsets),
    closed: new Uint8Array(P),
    pointCount: total,
    nodeCount: p.nodeCount,
  };
}

// ---------------------------------------------------------------------------
// 世界全ペア
// ---------------------------------------------------------------------------

export interface PairEdgeBucket {
  /** 色キー（a < b） */
  a: number;
  b: number;
  i0: number[];
  j0: number[];
  i1: number[];
  j1: number[];
}

/** ペアキー（a < b）。色キーは 24 bit なので 2^48 未満の整数になる */
export function pairKey(c1: number, c2: number): number {
  return c1 < c2 ? c1 * 16777216 + c2 : c2 * 16777216 + c1;
}

/** 画像全体を走査して、領土どうしの単位辺を国のペアごとに集める */
export function collectLandPairEdges(runs: ColorRuns, isLand: (key: number) => boolean): Map<number, PairEdgeBucket> {
  const { height: H, rowStart, x: xs, key: keys } = runs;
  const landCache = new Map<number, boolean>();
  const land = (k: number) => {
    if (k < 0) return false;
    let v = landCache.get(k);
    if (v === undefined) {
      v = isLand(k);
      landCache.set(k, v);
    }
    return v;
  };
  const buckets = new Map<number, PairEdgeBucket>();
  const push = (c1: number, c2: number, i0: number, j0: number, i1: number, j1: number) => {
    const pk = pairKey(c1, c2);
    let b = buckets.get(pk);
    if (!b) {
      b = { a: Math.min(c1, c2), b: Math.max(c1, c2), i0: [], j0: [], i1: [], j1: [] };
      buckets.set(pk, b);
    }
    b.i0.push(i0);
    b.j0.push(j0);
    b.i1.push(i1);
    b.j1.push(j1);
  };
  for (let y = 0; y < H; y++) {
    const s = rowStart[y];
    const e = rowStart[y + 1];
    // 同じ行で隣り合うラン：縦の辺
    for (let r = s; r + 1 < e; r++) {
      const c1 = keys[r];
      const c2 = keys[r + 1];
      if (c1 !== c2 && land(c1) && land(c2)) push(c1, c2, xs[r + 1], y, xs[r + 1], y + 1);
    }
    // 左右端の折り返し（x = 0 の縦の辺）
    if (e - 1 > s) {
      const c1 = keys[e - 1];
      const c2 = keys[s];
      if (c1 !== c2 && land(c1) && land(c2)) push(c1, c2, 0, y, 0, y + 1);
    }
    // 下の行との間：横の辺
    if (y + 1 < H) {
      let i = s;
      let j = rowStart[y + 1];
      const ej = rowStart[y + 2];
      while (i < e && j < ej) {
        const a = Math.max(xs[i], xs[j]);
        const ei = runEnd(runs, i, y);
        const ejx = runEnd(runs, j, y + 1);
        const b = Math.min(ei, ejx);
        const c1 = keys[i];
        const c2 = keys[j];
        if (c1 !== c2 && land(c1) && land(c2)) for (let x = a; x < b; x++) push(c1, c2, x, y + 1, x + 1, y + 1);
        if (ei <= ejx) i++;
        if (ejx <= ei) j++;
      }
    }
  }
  return buckets;
}

export interface BorderPairRow {
  a: number;
  b: number;
  lengthRad: number;
  rawLengthRad: number;
  segmentCount: number;
  edgeCount: number;
}

/** 全ペアの平滑化前の区間（ε を変えたときに使い回す） */
export interface AllBorderPieces {
  width: number;
  height: number;
  pairs: { a: number; b: number; pieces: BorderPieces }[];
}

export function buildAllBorderPieces(
  runs: ColorRuns,
  isLand: (key: number) => boolean,
  onProgress?: (ratio: number) => void,
): AllBorderPieces {
  const buckets = collectLandPairEdges(runs, isLand);
  const colorAt = colorAtFromRuns(runs);
  const pairs: AllBorderPieces['pairs'] = [];
  let done = 0;
  for (const b of buckets.values()) {
    onProgress?.(done++ / buckets.size);
    const pieces = buildBorderPieces({ count: b.i0.length, i0: b.i0, j0: b.j0, i1: b.i1, j1: b.j1 }, runs.width, runs.height, colorAt);
    pairs.push({ a: b.a, b: b.b, pieces });
  }
  return { width: runs.width, height: runs.height, pairs };
}

export function measureAllBorderPieces(all: AllBorderPieces, epsRad: number): BorderPairRow[] {
  const out: BorderPairRow[] = [];
  for (const p of all.pairs) {
    const m = measureBorderPieces(p.pieces, all.width, all.height, epsRad);
    out.push({
      a: p.a,
      b: p.b,
      lengthRad: m.lengthRad,
      rawLengthRad: m.rawLengthRad,
      segmentCount: m.segmentCount,
      edgeCount: m.edgeCount,
    });
  }
  out.sort((p, q) => q.lengthRad - p.lengthRad || p.a - q.a || p.b - q.b);
  return out;
}

/** 画像上のすべての隣接国ペアの国境長（重複なし、長い順） */
export function measureAllBorderPairs(runs: ColorRuns, isLand: (key: number) => boolean, epsRad: number): BorderPairRow[] {
  return measureAllBorderPieces(buildAllBorderPieces(runs, isLand), epsRad);
}
