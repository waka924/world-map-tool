/**
 * 白地図の区画抽出・領域拡張（多点 BFS）・隣接の検出。すべて非再帰。
 *
 *  1. 線以外の画素を 4 近傍で連結成分に分ける（行ごとの区間 + Union-Find）→ 区画 1..K
 *  2. 全区画の縁から、線の画素の上へ同時に 1 px ずつ広げる（多点 BFS）。
 *     各画素に「いちばん近い区画 owner」と「そこまでの距離 dist」が残る。同じ距離なら番号の小さい区画のもの。
 *     → 線の下への塗り太らせは「dist ≤ n」を見るだけで、線の中心で必ず止まる
 *  3. 広げた先で違う区画どうしが 4 近傍で接した画素対の数を、区画の組ごとに数える
 *
 * 背景・海（除外する区画）も起点に含める。海岸線でも塗りが線の中心で止まり、除外の切り替えに再計算がいらない。
 */

import { dilateMask } from './lineMask';

export interface SegmentParams {
  /** 隙間閉じ：線を一時的に太らせる半径 px（0〜3） */
  closeGap: number;
  /** これより小さい閉領域（px）は区画にしない */
  minArea: number;
  /** 線の上へ広げる上限 px */
  maxReach?: number;
}

export const DEFAULT_MAX_REACH = 24;
/** 区画の数の上限（owner を 16bit で持つため） */
export const MAX_REGIONS = 65534;
/** どの区画からも届かなかった線の画素の dist */
export const UNREACHED = 255;

export interface Segmentation {
  width: number;
  height: number;
  /** 区画の数。番号は 1..count（左上から見つかった順） */
  count: number;
  /** 画素ごとの（いちばん近い）区画の番号。0 = なし */
  owner: Uint16Array<ArrayBuffer>;
  /** 0 = 区画の中（線以外）、1.. = 線の下へ入った距離、UNREACHED = 届かなかった線 */
  dist: Uint8Array<ArrayBuffer>;
  /** 以下は区画の番号が添字（長さ count + 1、0 番は未使用） */
  area: Float64Array<ArrayBuffer>;
  /** キャンバスの外周 4 辺に接しているか */
  touchesEdge: Uint8Array<ArrayBuffer>;
  /** 区画の内側の代表点（画素） */
  anchorX: Int32Array<ArrayBuffer>;
  anchorY: Int32Array<ArrayBuffer>;
  /** 接した画素対の数：[a, b, n] の並び（a < b） */
  contacts: Int32Array<ArrayBuffer>;
  /** 区画にしなかった極小の閉領域の数 */
  specks: number;
}

class Grow {
  data = new Int32Array(1024);
  length = 0;
  push(v: number): void {
    if (this.length === this.data.length) {
      const d = new Int32Array(this.data.length * 2);
      d.set(this.data);
      this.data = d;
    }
    this.data[this.length++] = v;
  }
}

interface Components {
  /** 画素ごとの成分の番号 1..count（0 = 対象外）。番号は最初に見つかった順 */
  label: Int32Array;
  count: number;
  /** 長さ count + 1 */
  area: Float64Array;
}

/** mask が 0 の画素の連結成分（4 近傍）。行ごとの区間を Union-Find でつなぐ */
export function labelComponents(mask: Uint8Array, W: number, H: number): Components {
  const start = new Grow();
  const end = new Grow();
  const parent = new Grow();
  const rowAt = new Int32Array(H + 1);
  const find = (i: number) => {
    const p = parent.data;
    while (p[i] !== i) {
      p[i] = p[p[i]];
      i = p[i];
    }
    return i;
  };
  for (let y = 0; y < H; y++) {
    rowAt[y] = start.length;
    const row = y * W;
    let up = y > 0 ? rowAt[y - 1] : 0;
    const upEnd = y > 0 ? rowAt[y] : 0;
    let x = 0;
    while (x < W) {
      while (x < W && mask[row + x]) x++;
      if (x >= W) break;
      const s = x;
      while (x < W && !mask[row + x]) x++;
      const id = start.length;
      start.push(s);
      end.push(x);
      parent.push(id);
      // 上の行で重なる区間とつなぐ
      while (up < upEnd && end.data[up] <= s) up++;
      for (let k = up; k < upEnd && start.data[k] < x; k++) {
        const a = find(k);
        const b = find(id);
        if (a < b) parent.data[b] = a;
        else if (b < a) parent.data[a] = b;
      }
    }
  }
  rowAt[H] = start.length;
  // 根に通し番号を振る（根は成分の中で最初の区間なので、番号は見つかった順になる）
  const id = new Int32Array(start.length);
  let count = 0;
  for (let i = 0; i < start.length; i++) {
    const r = find(i);
    id[i] = r === i ? ++count : id[r];
  }
  const label = new Int32Array(W * H);
  const area = new Float64Array(count + 1);
  for (let y = 0; y < H; y++)
    for (let k = rowAt[y]; k < rowAt[y + 1]; k++) {
      const s = start.data[k];
      const e = end.data[k];
      label.fill(id[k], y * W + s, y * W + e);
      area[id[k]] += e - s;
    }
  return { label, count, area };
}

/**
 * 多点 BFS：label > 0 の画素から、open(i) が真で label が 0 の画素へ 4 近傍で同時に広げる。
 * 同じ段で複数の区画が届いた画素は、番号の小さい区画のものにする（結果が走査順によらない）。
 */
function expand(
  label: Int32Array,
  dist: Int32Array | Uint8Array,
  W: number,
  H: number,
  open: (i: number) => boolean,
  maxReach: number,
): void {
  let frontier = new Grow();
  let next = new Grow();
  const N = W * H;
  const reach = (p: number, q: number, d: number, list: Grow) => {
    // q（段 d − 1）から p へ
    if (label[p] === 0) {
      if (!open(p)) return;
      label[p] = label[q];
      dist[p] = d;
      list.push(p);
    } else if (dist[p] === d && label[q] < label[p]) {
      label[p] = label[q];
    }
  };
  const spread = (q: number, d: number, list: Grow) => {
    const x = q % W;
    if (x > 0) reach(q - 1, q, d, list);
    if (x < W - 1) reach(q + 1, q, d, list);
    if (q >= W) reach(q - W, q, d, list);
    if (q < N - W) reach(q + W, q, d, list);
  };
  if (maxReach < 1) return;
  for (let q = 0; q < N; q++) if (label[q] !== 0 && dist[q] === 0) spread(q, 1, frontier);
  for (let d = 2; d <= maxReach && frontier.length > 0; d++) {
    next.length = 0;
    for (let k = 0; k < frontier.length; k++) spread(frontier.data[k], d, next);
    const t = frontier;
    frontier = next;
    next = t;
  }
}

/** 隙間閉じあり：太らせた線で分けた成分を種にして、もとの「線以外」の画素へ広げて戻す */
function labelWithGapClosing(mask: Uint8Array, W: number, H: number, r: number, minArea: number, base: Components): Components {
  const N = W * H;
  const seeds = labelComponents(dilateMask(mask, W, H, r), W, H);
  // 種ごとの「もとの成分」
  const parent = new Int32Array(seeds.count + 1);
  for (let i = 0; i < N; i++) if (seeds.label[i]) parent[seeds.label[i]] = base.label[i];
  // もとの成分ごとに、いちばん大きい種は必ず残す。それ以外の小さな種は、細いくびれが切れただけとみなして捨てる
  const largest = new Int32Array(base.count + 1);
  for (let s = 1; s <= seeds.count; s++) {
    const p = parent[s];
    if (!largest[p] || seeds.area[s] > seeds.area[largest[p]]) largest[p] = s;
  }
  const minSeed = Math.max(minArea, 4 * (2 * r + 1) ** 2);
  const newId = new Int32Array(seeds.count + 1);
  let count = 0;
  for (let s = 1; s <= seeds.count; s++) if (largest[parent[s]] === s || seeds.area[s] >= minSeed) newId[s] = ++count;
  // 太らせた線で完全に埋まった小さな区画は、もとの成分のまま 1 つの区画にする
  const whole = new Int32Array(base.count + 1);
  for (let c = 1; c <= base.count; c++) if (!largest[c]) whole[c] = ++count;

  const label = seeds.label;
  for (let i = 0; i < N; i++) label[i] = label[i] ? newId[label[i]] : whole[base.label[i]];
  expand(label, new Int32Array(N), W, H, (i) => mask[i] === 0, N);
  const area = new Float64Array(count + 1);
  for (let i = 0; i < N; i++) if (label[i]) area[label[i]]++;
  return { label, count, area };
}

/** 線画マスク（1 = 線）から、区画・領域拡張・隣接をまとめて求める */
export function segmentRegions(mask: Uint8Array, W: number, H: number, params: SegmentParams): Segmentation {
  const N = W * H;
  const minArea = Math.max(1, params.minArea);
  const maxReach = Math.min(UNREACHED - 1, Math.max(0, params.maxReach ?? DEFAULT_MAX_REACH));
  let comps = labelComponents(mask, W, H);
  if (params.closeGap > 0) comps = labelWithGapClosing(mask, W, H, Math.round(params.closeGap), minArea, comps);

  // 極小の閉領域を除いて、左上から見つかった順に番号を振り直す
  const label = comps.label;
  const remap = new Int32Array(comps.count + 1);
  let count = 0;
  let specks = 0;
  for (let i = 0; i < N; i++) {
    const c = label[i];
    if (!c) continue;
    if (remap[c] === 0) {
      if (comps.area[c] >= minArea) remap[c] = ++count;
      else {
        remap[c] = -1;
        specks++;
      }
    }
    label[i] = remap[c];
  }
  if (count > MAX_REGIONS)
    throw new Error(`区画が多すぎます（${count.toLocaleString()} 個）。「極小ゴミ領域の無視」を大きくするか、しきい値を見直してください。`);
  // 極小の閉領域（−1）は線と同じく BFS が通り抜ける
  const speckAt = new Grow();
  if (specks > 0)
    for (let i = 0; i < N; i++)
      if (label[i] < 0) {
        speckAt.push(i);
        label[i] = 0;
      }

  const level = new Uint8Array(N);
  expand(label, level, W, H, () => true, maxReach);

  const contacts = countContacts(label, W, H);
  if (speckAt.length > 0) fillSpecks(mask, label, level, speckAt, W, H);

  const owner = new Uint16Array(N);
  const dist = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    owner[i] = label[i];
    dist[i] = label[i] ? level[i] : UNREACHED;
  }
  return { width: W, height: H, count, owner, dist, ...regionInfo(owner, mask, W, H, count), contacts, specks };
}

/** 4 近傍で接した、持ち主の違う画素対を数える */
function countContacts(label: Int32Array, W: number, H: number): Int32Array<ArrayBuffer> {
  const pairs = new Map<number, number>();
  const add = (a: number, b: number) => {
    const key = a < b ? a * 65536 + b : b * 65536 + a;
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
  };
  for (let y = 0, i = 0; y < H; y++)
    for (let x = 0; x < W; x++, i++) {
      const a = label[i];
      if (!a) continue;
      if (x + 1 < W) {
        const b = label[i + 1];
        if (b && b !== a) add(a, b);
      }
      if (y + 1 < H) {
        const b = label[i + W];
        if (b && b !== a) add(a, b);
      }
    }
  const out = new Int32Array(pairs.size * 3);
  let o = 0;
  for (const [key, n] of [...pairs].sort((p, q) => p[0] - q[0])) {
    out[o++] = Math.floor(key / 65536);
    out[o++] = key % 65536;
    out[o++] = n;
  }
  return out;
}

/** 極小の閉領域（線の交点などのすき間）は、いちばん多く届いた区画の色でまるごと埋める（白い点を残さない） */
function fillSpecks(mask: Uint8Array, label: Int32Array, level: Uint8Array, at: Grow, W: number, H: number): void {
  const N = W * H;
  const isSpeck = new Uint8Array(N);
  for (let k = 0; k < at.length; k++) isSpeck[at.data[k]] = 1;
  const stack = new Grow();
  const member = new Grow();
  for (let k = 0; k < at.length; k++) {
    if (isSpeck[at.data[k]] !== 1) continue;
    stack.length = 0;
    member.length = 0;
    stack.push(at.data[k]);
    isSpeck[at.data[k]] = 2;
    const votes = new Map<number, number>();
    while (stack.length > 0) {
      const q = stack.data[--stack.length];
      member.push(q);
      if (label[q]) votes.set(label[q], (votes.get(label[q]) ?? 0) + 1);
      const x = q % W;
      for (const p of [x > 0 ? q - 1 : -1, x < W - 1 ? q + 1 : -1, q - W, q + W])
        if (p >= 0 && p < N && isSpeck[p] === 1 && mask[p] === 0) {
          isSpeck[p] = 2;
          stack.push(p);
        }
    }
    let best = 0;
    for (const [c, v] of votes) if (!best || v > votes.get(best)! || (v === votes.get(best)! && c < best)) best = c;
    if (!best) continue;
    for (let m = 0; m < member.length; m++) {
      label[member.data[m]] = best;
      level[member.data[m]] = 0;
    }
  }
}

/** 区画ごとの面積（線の下は含めない）・外周に接するか・内側の代表点 */
function regionInfo(owner: Uint16Array, mask: Uint8Array, W: number, H: number, count: number) {
  const area = new Float64Array(count + 1);
  const touchesEdge = new Uint8Array(count + 1);
  const N = W * H;
  for (let i = 0; i < N; i++) if (!mask[i]) area[owner[i]]++;
  area[0] = 0;
  for (let x = 0; x < W; x++) for (const i of [x, N - W + x]) if (!mask[i]) touchesEdge[owner[i]] = 1;
  for (let y = 0; y < H; y++) for (const i of [y * W, y * W + W - 1]) if (!mask[i]) touchesEdge[owner[i]] = 1;
  touchesEdge[0] = 0;
  // 代表点：面積がちょうど半分になる行の、いちばん長い区間の中点（凹んだ形でも必ず区画の中に入る）
  const anchorX = new Int32Array(count + 1).fill(-1);
  const anchorY = new Int32Array(count + 1).fill(-1);
  const seen = new Float64Array(count + 1);
  const longest = new Int32Array(count + 1);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    let x = 0;
    while (x < W) {
      const i = row + x;
      const c = mask[i] ? 0 : owner[i];
      const s = x;
      do x++;
      while (x < W && (mask[row + x] ? 0 : owner[row + x]) === c);
      if (!c) continue;
      const len = x - s;
      seen[c] += len;
      if (seen[c] * 2 < area[c]) continue;
      if (anchorY[c] === -1 || (anchorY[c] === y && len > longest[c])) {
        anchorY[c] = y;
        anchorX[c] = s + ((len - 1) >> 1);
        longest[c] = len;
      }
    }
  }
  return { area, touchesEdge, anchorX, anchorY };
}
