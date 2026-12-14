/**
 * 水塊（連結した水域）のラベリング。
 *
 * - 役割が sea の画素どうし、lake の画素どうしを 4 近傍で連結する（色が違っても役割が同じならつながる）。
 *   経度方向は左右端で折り返す（日付変更線をまたぐ水塊も 1 つ）。
 * - 色ラン単位の Union-Find なので、手間は画素数ではなくラン数に比例する。
 * - 既定の分類：sea の水塊のうち面積最大のものを外洋（海）、それ以外の sea の水塊は
 *   陸に囲まれた内水面（湖候補）。lake の水塊は湖。ユーザーが水塊ごとに切り替えられる。
 */

import { pixelRowAreaTable } from '../geo/area';
import { pixelCenterLatRad, pixelCenterLonRad } from '../geo/coords';
import type { ColorRole } from '../model';
import { LON_BINS, LON_WORDS } from '../raster/indexer';
import { runEnd, runAt, type ColorRuns } from '../raster/runs';

export type WaterKind = 'sea' | 'lake';

export interface WaterBody {
  /** 面積の大きい順の番号（0 が最大） */
  id: number;
  /** 水塊を作っている画素の役割 */
  role: WaterKind;
  /** 既定の分類（外洋 = sea、内水面 = lake） */
  defaultKind: WaterKind;
  pixelCount: number;
  /** 単位球上の面積（sr） */
  areaUnit: number;
  /** 面積重み付き単位ベクトル和（重心用） */
  sx: number;
  sy: number;
  sz: number;
  minY: number;
  maxY: number;
  /** ラスター順で最初の画素（水塊の名前・分類を覚えておくための目印） */
  seedX: number;
  seedY: number;
  /** 含まれる色（多い順、最大 8 色） */
  colors: number[];
  /** 経度占有ビットマスク（LON_WORDS 語。境界抽出で走査する経度区間を決める） */
  lonMask: number[];
}

export interface WaterLabels {
  /** ランごとの水塊番号（水でなければ -1） */
  runComp: Int32Array;
  bodies: WaterBody[];
}

const CLS_NONE = 0;
const CLS_SEA = 1;
const CLS_LAKE = 2;

/** 役割の関数から水塊をラベリングする */
export function labelWaterBodies(runs: ColorRuns, roleOf: (key: number) => ColorRole): WaterLabels {
  const { width: W, height: H, rowStart, x: xs, key: keys } = runs;
  const N = xs.length;
  const roleCache = new Map<number, number>();
  const cls = new Uint8Array(N);
  for (let r = 0; r < N; r++) {
    const k = keys[r];
    if (k < 0) continue;
    let c = roleCache.get(k);
    if (c === undefined) {
      const role = roleOf(k);
      c = role === 'sea' ? CLS_SEA : role === 'lake' ? CLS_LAKE : CLS_NONE;
      roleCache.set(k, c);
    }
    cls[r] = c;
  }

  // --- Union-Find（経路圧縮・ランクなしでも十分速い） ---
  const parent = new Int32Array(N);
  for (let r = 0; r < N; r++) parent[r] = r;
  const find = (a: number): number => {
    let r = a;
    while (parent[r] !== r) r = parent[r];
    while (parent[a] !== r) {
      const n = parent[a];
      parent[a] = r;
      a = n;
    }
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      if (ra < rb) parent[rb] = ra;
      else parent[ra] = rb;
    }
  };

  for (let y = 0; y < H; y++) {
    const s = rowStart[y];
    const e = rowStart[y + 1];
    // 同じ行で隣り合うラン（色が違っても同じ役割ならつながる）
    for (let r = s; r + 1 < e; r++) if (cls[r] !== CLS_NONE && cls[r] === cls[r + 1]) union(r, r + 1);
    // 左右端の折り返し（x = W-1 と x = 0）
    if (e - 1 > s && cls[s] !== CLS_NONE && cls[s] === cls[e - 1]) union(s, e - 1);
    // 下の行と重なるラン
    if (y + 1 < H) {
      let i = s;
      let j = rowStart[y + 1];
      const ej = rowStart[y + 2];
      while (i < e && j < ej) {
        if (cls[i] !== CLS_NONE && cls[i] === cls[j]) union(i, j);
        const ei = runEnd(runs, i, y);
        const ejx = runEnd(runs, j, y + 1);
        if (ei <= ejx) i++;
        if (ejx <= ei) j++;
      }
    }
  }

  // --- 水塊ごとの集計（ラスター順に見るので、最初に出会った画素が目印になる） ---
  const rowArea = pixelRowAreaTable(W, H, 1);
  const cosPrefix = new Float64Array(W + 1);
  const sinPrefix = new Float64Array(W + 1);
  for (let x = 0; x < W; x++) {
    const lon = pixelCenterLonRad(x, W);
    cosPrefix[x + 1] = cosPrefix[x] + Math.cos(lon);
    sinPrefix[x + 1] = sinPrefix[x] + Math.sin(lon);
  }
  interface Acc extends Omit<WaterBody, 'id' | 'defaultKind' | 'colors' | 'lonMask'> {
    colorCount: Map<number, number>;
    mask: Uint32Array;
  }
  const binOf = (x: number) => Math.min(LON_BINS - 1, Math.floor((x * LON_BINS) / W));
  const accByRoot = new Map<number, Acc>();
  const rootOfRun = new Int32Array(N).fill(-1);
  for (let y = 0; y < H; y++) {
    const a = rowArea[y];
    const lat = pixelCenterLatRad(y, H);
    const cl = Math.cos(lat);
    const sl = Math.sin(lat);
    for (let r = rowStart[y]; r < rowStart[y + 1]; r++) {
      if (cls[r] === CLS_NONE) continue;
      const root = find(r);
      rootOfRun[r] = root;
      const x0 = xs[r];
      const x1 = runEnd(runs, r, y);
      const n = x1 - x0;
      let acc = accByRoot.get(root);
      if (!acc) {
        acc = {
          role: cls[r] === CLS_SEA ? 'sea' : 'lake',
          pixelCount: 0,
          areaUnit: 0,
          sx: 0,
          sy: 0,
          sz: 0,
          minY: y,
          maxY: y,
          seedX: x0,
          seedY: y,
          colorCount: new Map(),
          mask: new Uint32Array(LON_WORDS),
        };
        accByRoot.set(root, acc);
      }
      acc.pixelCount += n;
      acc.areaUnit += a * n;
      acc.sx += a * cl * (cosPrefix[x1] - cosPrefix[x0]);
      acc.sy += a * cl * (sinPrefix[x1] - sinPrefix[x0]);
      acc.sz += a * sl * n;
      acc.maxY = y;
      acc.colorCount.set(keys[r], (acc.colorCount.get(keys[r]) ?? 0) + n);
      const b1 = binOf(x1 - 1);
      for (let b = binOf(x0); b <= b1; b++) acc.mask[b >> 5] |= 1 << (b & 31);
    }
  }

  const roots = [...accByRoot.keys()].sort((p, q) => {
    const a = accByRoot.get(p)!;
    const b = accByRoot.get(q)!;
    return b.areaUnit - a.areaUnit || a.seedY - b.seedY || a.seedX - b.seedX;
  });
  const idOfRoot = new Map<number, number>();
  let largestSea = -1;
  const bodies: WaterBody[] = roots.map((root, id) => {
    idOfRoot.set(root, id);
    const { colorCount, mask, ...acc } = accByRoot.get(root)!;
    if (acc.role === 'sea' && largestSea < 0) largestSea = id;
    const colors = [...colorCount.entries()]
      .sort((p, q) => q[1] - p[1])
      .slice(0, 8)
      .map(([k]) => k);
    return { ...acc, id, defaultKind: 'lake', colors, lonMask: Array.from(mask) };
  });
  for (const b of bodies) b.defaultKind = b.role === 'sea' && b.id === largestSea ? 'sea' : 'lake';

  const runComp = new Int32Array(N).fill(-1);
  for (let r = 0; r < N; r++) if (rootOfRun[r] >= 0) runComp[r] = idOfRoot.get(rootOfRun[r])!;
  return { runComp, bodies };
}

/** 水塊の目印（画像サイズと最初の画素）。名前・分類の保存キーにする */
export function waterSeedKey(width: number, height: number, b: Pick<WaterBody, 'seedX' | 'seedY'>): string {
  return `${width}x${height}:${b.seedX},${b.seedY}`;
}

/** ピクセル (x, y) の水塊番号（水でなければ -1） */
export function waterAt(runs: ColorRuns, labels: WaterLabels, x: number, y: number): number {
  if (y < 0 || y >= runs.height) return -1;
  const xx = ((x % runs.width) + runs.width) % runs.width;
  return labels.runComp[runAt(runs, xx, y)];
}
