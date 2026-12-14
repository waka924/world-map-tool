/**
 * 種別つきの境界抽出（海岸線・湖岸線・国境・その他）と、組み合わせごとの平滑化・計測。
 *
 * 1. 対象（領土の 1 色、または 1 つの水塊）のピクセル辺のうち、外側が対象でない辺をすべて拾い、
 *    外側の画素の役割から種別を決める。
 *      領土が対象: 外側が sea/lake の水塊 → その水塊の分類（海 = 海岸線 / 湖 = 湖岸線）、
 *                  外側が別の領土 → 国境、外側が「その他除外」・透過 → その他
 *      水塊が対象: 外側が領土 → 海岸線 / 湖岸線（水塊の分類）、それ以外 → その他
 * 2. 辺に「種別・相手（隣接国の色 / 水塊番号）・海域区分の色」を付けておき、
 *    同じ組み合わせの辺だけでチェーンを作って球面 Douglas-Peucker で平滑化する。
 *    どの内訳（隣接国別・水塊別・海域別）も組み合わせの和なので、合計が総延長と一致する。
 */

import type { LatLon } from '../geo/coords';
import { buildSphericalPolygon } from '../geo/polygon';
import type { ColorRole } from '../model';
import { runAt, runEnd, type ColorRuns } from '../raster/runs';
import { buildBorderPieces, colorAtFromRuns, measureBorderPieces, type BorderPieces } from './borders';
import { chainsFromEdges, type BoundaryChains } from './contour';
import { rawBoundaryAngle, simplifyBoundary } from './simplify';
import type { WaterKind, WaterLabels } from './water';

export type BoundaryCategory = 'coast' | 'lake' | 'border' | 'other';
export const BOUNDARY_CATEGORIES: readonly BoundaryCategory[] = ['coast', 'lake', 'border', 'other'];
const CAT_FROM_CODE: BoundaryCategory[] = ['coast', 'lake', 'border', 'other'];
const C_COAST = 0;
const C_LAKE = 1;
const C_BORDER = 2;
const C_OTHER = 3;

export type BoundarySubject = { kind: 'color'; key: number; minY: number; maxY: number } | { kind: 'water'; id: number };

/**
 * 走査範囲の絞り込み：対象の画素がある経度区間 [x0, x1)（昇順・重なりなし、lonIntervals の結果）。
 * null なら行全体を走査する（結果は同じ。テストで全走査と比べる）。
 */
export type ScanIntervals = readonly (readonly [number, number])[] | null;

export interface ClassifyContext {
  runs: ColorRuns;
  roleOf: (key: number) => ColorRole;
  /** 水塊のラベリング（なければ sea → 海岸線、lake → 湖岸線、相手は色） */
  water: WaterLabels | null;
  /** 水塊の分類（ユーザーの切り替えを反映したもの） */
  kindOf: (bodyId: number) => WaterKind;
  /** 海域区分マップ（任意）。水側の画素の色を辺に付ける */
  regions: ColorRuns | null;
}

export interface ClassifiedEdges {
  width: number;
  height: number;
  count: number;
  i0: Int32Array;
  j0: Int32Array;
  i1: Int32Array;
  j1: Int32Array;
  dir: Uint8Array;
  /** 種別（0 海岸線, 1 湖岸線, 2 国境, 3 その他） */
  cat: Uint8Array;
  /** 相手：国境・その他は外側の色（透過は -1）、海岸線・湖岸線は領土が対象なら水塊番号、水塊が対象なら領土の色 */
  nb: Int32Array;
  /** 海域区分マップの色（海岸線・湖岸線のみ。マップなし・透過は -1） */
  reg: Int32Array;
  /** 抽出元の色ラン表現（国境の結節点判定に使う。Worker 内でだけ保持） */
  runs?: ColorRuns;
}

class EdgeBuffer {
  n = 0;
  i0 = new Int32Array(1024);
  j0 = new Int32Array(1024);
  i1 = new Int32Array(1024);
  j1 = new Int32Array(1024);
  dir = new Uint8Array(1024);
  cat = new Uint8Array(1024);
  nb = new Int32Array(1024);
  reg = new Int32Array(1024);

  private grow() {
    const cap = this.i0.length * 2;
    const g = <T extends Int32Array | Uint8Array>(a: T): T => {
      const b = new (a.constructor as { new (n: number): T })(cap);
      b.set(a);
      return b;
    };
    this.i0 = g(this.i0);
    this.j0 = g(this.j0);
    this.i1 = g(this.i1);
    this.j1 = g(this.j1);
    this.dir = g(this.dir);
    this.cat = g(this.cat);
    this.nb = g(this.nb);
    this.reg = g(this.reg);
  }

  push(i0: number, j0: number, i1: number, j1: number, dir: number, cat: number, nb: number, reg: number) {
    if (this.n === this.i0.length) this.grow();
    const n = this.n++;
    this.i0[n] = i0;
    this.j0[n] = j0;
    this.i1[n] = i1;
    this.j1[n] = j1;
    this.dir[n] = dir;
    this.cat[n] = cat;
    this.nb[n] = nb;
    this.reg[n] = reg;
  }

  finish(width: number, height: number): ClassifiedEdges {
    const n = this.n;
    return {
      width,
      height,
      count: n,
      i0: this.i0.slice(0, n),
      j0: this.j0.slice(0, n),
      i1: this.i1.slice(0, n),
      j1: this.j1.slice(0, n),
      dir: this.dir.slice(0, n),
      cat: this.cat.slice(0, n),
      nb: this.nb.slice(0, n),
      reg: this.reg.slice(0, n),
    };
  }
}

/** 海域区分マップのその画素の色（サイズが違えば比率で対応させる） */
function makeRegionLookup(regions: ColorRuns | null, W: number, H: number): (x: number, y: number) => number {
  if (!regions) return () => -1;
  const sx = regions.width / W;
  const sy = regions.height / H;
  return (x, y) => {
    const xr = Math.min(regions.width - 1, Math.floor((x + 0.5) * sx));
    const yr = Math.min(regions.height - 1, Math.floor((y + 0.5) * sy));
    return regions.key[runAt(regions, xr, yr)];
  };
}

/**
 * 対象の境界辺を種別つきで抽出する。
 * intervals を渡すと、対象の行範囲のうちその経度区間に掛かるランだけを見る（占有範囲だけの走査）。
 */
export function extractClassifiedEdges(
  ctx: ClassifyContext,
  subject: BoundarySubject,
  intervals: ScanIntervals = null,
  onProgress?: (ratio: number) => void,
): ClassifiedEdges {
  const { runs, water } = ctx;
  const { width: W, height: H, rowStart, x: xs, key: keys } = runs;
  const regionAt = makeRegionLookup(ctx.regions, W, H);
  const roleCache = new Map<number, ColorRole>();
  const role = (k: number): ColorRole => {
    let r = roleCache.get(k);
    if (r === undefined) {
      r = ctx.roleOf(k);
      roleCache.set(k, r);
    }
    return r;
  };

  let isTarget: (r: number) => boolean;
  let y0: number;
  let y1: number;
  /** 水側がどちらの画素か（海域区分の色を取る位置） */
  let waterSideIsNeighbor: boolean;
  // 分類結果（呼び出しごとに確保しないよう外側の変数に書く）
  let oc = C_OTHER;
  let onb = -1;
  let classify: (r: number) => void;

  if (subject.kind === 'color') {
    const tk = subject.key;
    isTarget = (r) => keys[r] === tk;
    y0 = Math.max(0, subject.minY);
    y1 = Math.min(H - 1, subject.maxY);
    waterSideIsNeighbor = true;
    classify = (r) => {
      const k = keys[r];
      if (k < 0) {
        oc = C_OTHER;
        onb = -1;
        return;
      }
      const ro = role(k);
      if (ro === 'land') {
        oc = C_BORDER;
        onb = k;
      } else if (ro === 'sea' || ro === 'lake') {
        const body = water ? water.runComp[r] : -1;
        if (body >= 0) {
          oc = ctx.kindOf(body) === 'sea' ? C_COAST : C_LAKE;
          onb = body;
        } else {
          oc = ro === 'sea' ? C_COAST : C_LAKE;
          onb = -1;
        }
      } else {
        oc = C_OTHER;
        onb = k;
      }
    };
  } else {
    if (!water) throw new Error('水塊のラベリングがありません');
    const id = subject.id;
    const body = water.bodies[id];
    if (!body) throw new Error(`水塊 ${id} がありません`);
    const kind = ctx.kindOf(id);
    isTarget = (r) => water.runComp[r] === id;
    y0 = body.minY;
    y1 = body.maxY;
    waterSideIsNeighbor = false;
    classify = (r) => {
      const k = keys[r];
      if (k >= 0 && role(k) === 'land') {
        oc = kind === 'sea' ? C_COAST : C_LAKE;
        onb = k;
      } else {
        oc = C_OTHER;
        onb = k;
      }
    };
  }

  const buf = new EdgeBuffer();
  const emit = (i0: number, j0: number, i1: number, j1: number, dir: number, wx: number, wy: number) => {
    const reg = oc === C_COAST || oc === C_LAKE ? regionAt(wx, wy) : -1;
    buf.push(i0, j0, i1, j1, dir, oc, onb, reg);
  };

  /** 行 y（ラン s〜e-1）のラン t が対象なら、その外周の辺を拾う */
  const visit = (t: number, y: number, s: number, e: number) => {
    if (!isTarget(t)) return;
    const x0 = xs[t];
    const x1 = runEnd(runs, t, y);
    // 左辺（x0 の左隣。x0 = 0 なら行末へ折り返す）
    const left = x0 > 0 ? t - 1 : e - 1;
    if (left !== t && !isTarget(left)) {
      classify(left);
      const nx = x0 > 0 ? x0 - 1 : W - 1;
      emit(x0, y + 1, x0, y, 3, waterSideIsNeighbor ? nx : x0, y);
    }
    // 右辺
    const right = x1 < W ? t + 1 : s;
    if (right !== t && !isTarget(right)) {
      classify(right);
      const nx = x1 < W ? x1 : 0;
      emit(x1, y, x1, y + 1, 1, waterSideIsNeighbor ? nx : x1 - 1, y);
    }
    // 上辺・下辺（隣の行の重なるランを順に見る）
    for (let dy = -1; dy <= 1; dy += 2) {
      const ny = y + dy;
      if (ny < 0 || ny >= H) continue; // 極の外側には隣がない
      let q = runAt(runs, x0, ny);
      const qe = rowStart[ny + 1];
      while (q < qe && xs[q] < x1) {
        const a = Math.max(x0, xs[q]);
        const b = Math.min(x1, runEnd(runs, q, ny));
        if (!isTarget(q)) {
          classify(q);
          for (let x = a; x < b; x++) {
            if (dy < 0) emit(x, y, x + 1, y, 0, x, waterSideIsNeighbor ? ny : y);
            else emit(x + 1, y + 1, x, y + 1, 2, x, waterSideIsNeighbor ? ny : y);
          }
        }
        q++;
      }
    }
  };

  const progressEvery = Math.max(1, Math.floor((y1 - y0 + 1) / 50));
  for (let y = y0; y <= y1; y++) {
    if (onProgress && (y - y0) % progressEvery === 0) onProgress((y - y0) / (y1 - y0 + 1));
    const s = rowStart[y];
    const e = rowStart[y + 1];
    if (!intervals) {
      for (let t = s; t < e; t++) visit(t, y, s, e);
      continue;
    }
    // 占有範囲の区間に掛かるランだけ。区間は昇順なので、前の区間で見たランは見直さない
    let next = s;
    for (const [xa, xb] of intervals) {
      let t = Math.max(next, runAt(runs, xa, y));
      for (; t < e && xs[t] < xb; t++) visit(t, y, s, e);
      next = t;
    }
  }
  const out = buf.finish(W, H);
  out.runs = runs;
  return out;
}

export interface GroupMeasure {
  cat: BoundaryCategory;
  nb: number;
  reg: number;
  edgeCount: number;
  chainCount: number;
  closedCount: number;
  /** 区間数（国境はペア辺グラフの連結成分の数、それ以外はチェーン数） */
  segmentCount: number;
  /** ピクセル辺のままの長さ（単位球、rad） */
  rawLengthRad: number;
  /** 平滑化後の長さ（単位球、rad） */
  lengthRad: number;
  pointCount: number;
  /** 平滑化後の頂点 [lat, lon, …]（度） */
  latlon: Float64Array;
  offsets: Uint32Array;
  closed: Uint8Array;
}

export interface MeasureOptions {
  epsRad: number;
  /** 範囲指定（球面多角形）。中点が内側にある辺だけを使う */
  polygon?: readonly LatLon[] | null;
}

/** 辺の中点の単位ベクトル */
function edgeMidVec(e: ClassifiedEdges, k: number): [number, number, number] {
  let u = (e.i0[k] + e.i1[k]) / 2;
  // 経度 +180° と −180° は同じ辺なので、どちらの国から抽出しても同じ点にする
  if (u >= e.width) u -= e.width;
  const v = (e.j0[k] + e.j1[k]) / 2;
  const lon = -Math.PI + (u / e.width) * 2 * Math.PI;
  const lat = Math.PI / 2 - (v / e.height) * Math.PI;
  const c = Math.cos(lat);
  return [c * Math.cos(lon), c * Math.sin(lon), Math.sin(lat)];
}

/**
 * 組み合わせ（種別・相手・海域）ごとの、平滑化前のチェーン（ε によらない部分）。
 * 国境はペア辺グラフを結節点・ループ分割で切った区間、それ以外はピクセル辺をつないだチェーン。
 * 頂点は格子座標 [x0, y0, x1, y1, …]（Int32Array）で持ち、ε を変えたら平滑化と長さの合計だけをやり直す。
 */
export interface RawGroupChains {
  cat: number;
  nb: number;
  reg: number;
  edgeCount: number;
  chainCount: number;
  closedCount: number;
  segmentCount: number;
  /** 国境の区間（cat = 国境のとき） */
  border: BorderPieces | null;
  /** チェーン（国境以外） */
  chains: BoundaryChains | null;
  /** ピクセル辺のままの長さ（国境以外。国境は区間から測る） */
  rawLengthRad: number;
}

/** 組み合わせの数値キー（cat: 2bit、nb + 1・reg + 1: 25bit ずつ。2^53 未満なので正確） */
function groupKey(cat: number, nb: number, reg: number): number {
  return (cat * 33554432 + (nb + 1)) * 33554432 + (reg + 1);
}

/** 抽出した辺を組み合わせごとにチェーン化する（範囲指定はここで適用） */
export function buildGroupChains(
  e: ClassifiedEdges,
  polygon: readonly LatLon[] | null | undefined,
  onProgress?: (ratio: number) => void,
): RawGroupChains[] {
  let inside: ((k: number) => boolean) | null = null;
  if (polygon && polygon.length > 0) {
    const built = buildSphericalPolygon(polygon);
    if (!built.test) throw new Error(built.error ?? '範囲を解釈できませんでした。');
    const test = built.test;
    inside = (k) => test(edgeMidVec(e, k));
  }
  // 組み合わせごとに辺の番号を集める（出現順。文字列キーは作らない）
  const groupOf = new Map<number, number>();
  const gCat: number[] = [];
  const gNb: number[] = [];
  const gReg: number[] = [];
  const gCount: number[] = [];
  const edgeGroup = new Int32Array(e.count).fill(-1);
  for (let k = 0; k < e.count; k++) {
    if (inside && !inside(k)) continue;
    const gk = groupKey(e.cat[k], e.nb[k], e.reg[k]);
    let g = groupOf.get(gk);
    if (g === undefined) {
      g = gCat.length;
      groupOf.set(gk, g);
      gCat.push(e.cat[k]);
      gNb.push(e.nb[k]);
      gReg.push(e.reg[k]);
      gCount.push(0);
    }
    edgeGroup[k] = g;
    gCount[g]++;
  }
  // 組み合わせごとの辺の番号（CSR）
  const G = gCat.length;
  const gStart = new Int32Array(G + 1);
  for (let g = 0; g < G; g++) gStart[g + 1] = gStart[g] + gCount[g];
  const fill = gStart.slice(0, G);
  const members = new Int32Array(gStart[G]);
  for (let k = 0; k < e.count; k++) if (edgeGroup[k] >= 0) members[fill[edgeGroup[k]]++] = k;

  const out: RawGroupChains[] = [];
  const colorAt = e.runs ? colorAtFromRuns(e.runs) : null;
  for (let g = 0; g < G; g++) {
    onProgress?.(gStart[g] / Math.max(1, gStart[G]));
    const from = gStart[g];
    const m = gStart[g + 1] - from;
    const sub = {
      i0: new Int32Array(m),
      j0: new Int32Array(m),
      i1: new Int32Array(m),
      j1: new Int32Array(m),
      dir: new Uint8Array(m),
    };
    for (let a = 0; a < m; a++) {
      const k = members[from + a];
      sub.i0[a] = e.i0[k];
      sub.j0[a] = e.j0[k];
      sub.i1[a] = e.i1[k];
      sub.j1[a] = e.j1[k];
      sub.dir[a] = e.dir[k];
    }
    if (gCat[g] === C_BORDER) {
      // 国境は国のペアの辺集合だけで決まる手順で測る（L(A, B) = L(B, A)）
      const border = buildBorderPieces({ count: m, ...sub }, e.width, e.height, colorAt);
      out.push({
        cat: C_BORDER,
        nb: gNb[g],
        reg: gReg[g],
        edgeCount: border.edgeCount,
        chainCount: border.offsets.length - 1,
        closedCount: 0,
        segmentCount: border.segmentCount,
        border,
        chains: null,
        rawLengthRad: 0,
      });
      continue;
    }
    const chains: BoundaryChains = chainsFromEdges(sub, e.width, e.height);
    let closedCount = 0;
    for (const c of chains.closed) closedCount += c;
    out.push({
      cat: gCat[g],
      nb: gNb[g],
      reg: gReg[g],
      edgeCount: m,
      chainCount: chains.offsets.length - 1,
      closedCount,
      segmentCount: chains.offsets.length - 1,
      border: null,
      chains,
      rawLengthRad: rawBoundaryAngle(chains, e.width, e.height),
    });
  }
  return out;
}

/** 平滑化前のチェーンを ε で平滑化して長さを測る（ε を変えたときはここだけ） */
export function simplifyGroupChains(groups: readonly RawGroupChains[], width: number, height: number, epsRad: number): GroupMeasure[] {
  const out: GroupMeasure[] = [];
  for (const g of groups) {
    if (g.border) {
      const bm = measureBorderPieces(g.border, width, height, epsRad);
      out.push({
        cat: 'border',
        nb: g.nb,
        reg: g.reg,
        edgeCount: bm.edgeCount,
        chainCount: bm.pieceCount,
        closedCount: 0,
        segmentCount: bm.segmentCount,
        rawLengthRad: bm.rawLengthRad,
        lengthRad: bm.lengthRad,
        pointCount: bm.pointCount,
        latlon: bm.latlon,
        offsets: bm.offsets,
        closed: bm.closed,
      });
      continue;
    }
    const simp = simplifyBoundary(g.chains!, width, height, epsRad);
    out.push({
      cat: CAT_FROM_CODE[g.cat],
      nb: g.nb,
      reg: g.reg,
      edgeCount: g.edgeCount,
      chainCount: g.chainCount,
      closedCount: g.closedCount,
      segmentCount: g.segmentCount,
      rawLengthRad: g.rawLengthRad,
      lengthRad: simp.lengthRad,
      pointCount: simp.pointCount,
      latlon: simp.latlon,
      offsets: simp.offsets,
      closed: simp.closed,
    });
  }
  out.sort((a, b) => BOUNDARY_CATEGORIES.indexOf(a.cat) - BOUNDARY_CATEGORIES.indexOf(b.cat) || b.lengthRad - a.lengthRad);
  return out;
}

/** 組み合わせ（種別・相手・海域）ごとにチェーンを作り、平滑化して長さを測る */
export function measureClassifiedEdges(e: ClassifiedEdges, opt: MeasureOptions): GroupMeasure[] {
  return simplifyGroupChains(buildGroupChains(e, opt.polygon), e.width, e.height, opt.epsRad);
}

/** 種別ごとの合計（平滑化後・ピクセル辺のまま・辺の数） */
export function categoryTotals(groups: readonly Pick<GroupMeasure, 'cat' | 'lengthRad' | 'rawLengthRad' | 'edgeCount'>[]) {
  const t: Record<BoundaryCategory, { lengthRad: number; rawLengthRad: number; edgeCount: number }> = {
    coast: { lengthRad: 0, rawLengthRad: 0, edgeCount: 0 },
    lake: { lengthRad: 0, rawLengthRad: 0, edgeCount: 0 },
    border: { lengthRad: 0, rawLengthRad: 0, edgeCount: 0 },
    other: { lengthRad: 0, rawLengthRad: 0, edgeCount: 0 },
  };
  for (const g of groups) {
    t[g.cat].lengthRad += g.lengthRad;
    t[g.cat].rawLengthRad += g.rawLengthRad;
    t[g.cat].edgeCount += g.edgeCount;
  }
  return t;
}

export interface AggregatedRow {
  cat: BoundaryCategory;
  /** 相手（by = 'nb'）または海域区分の色（by = 'reg'） */
  value: number;
  lengthRad: number;
  rawLengthRad: number;
  edgeCount: number;
}

/**
 * 組み合わせ（種別・相手・海域）を、種別 × 相手 または 種別 × 海域 にまとめる。
 * 海域別（by = 'reg'）は海岸線・湖岸線だけを対象にする。
 */
export function aggregateGroups(
  groups: readonly Pick<GroupMeasure, 'cat' | 'nb' | 'reg' | 'lengthRad' | 'rawLengthRad' | 'edgeCount'>[],
  by: 'nb' | 'reg',
  include: (cat: BoundaryCategory) => boolean = () => true,
): AggregatedRow[] {
  const map = new Map<string, AggregatedRow>();
  for (const g of groups) {
    if (!include(g.cat)) continue;
    if (by === 'reg' && g.cat !== 'coast' && g.cat !== 'lake') continue;
    const value = by === 'nb' ? g.nb : g.reg;
    const id = `${g.cat}|${value}`;
    let r = map.get(id);
    if (!r) {
      r = { cat: g.cat, value, lengthRad: 0, rawLengthRad: 0, edgeCount: 0 };
      map.set(id, r);
    }
    r.lengthRad += g.lengthRad;
    r.rawLengthRad += g.rawLengthRad;
    r.edgeCount += g.edgeCount;
  }
  return [...map.values()].sort(
    (a, b) => BOUNDARY_CATEGORIES.indexOf(a.cat) - BOUNDARY_CATEGORIES.indexOf(b.cat) || b.lengthRad - a.lengthRad,
  );
}
