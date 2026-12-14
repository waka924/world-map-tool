/**
 * 1 つの水塊だけを示すビットマスク（選択ハイライト用）。
 *
 * 水塊の外接矩形（経度方向は巡回：日付変更線をまたぐ水塊は、空いている経度の最も広い区間を外した残り）を
 * 1 画素 1 bit（横 8 画素で 1 バイト、下位ビットが左）で詰める。GPU には R8UI のタイルとして載せ、
 * シェーダーで「その画素がこの水塊か」を引く。2 万 × 1 万 px の外洋を選んでも 25 MB で済む。
 */

import { runEnd, type ColorRuns } from '../raster/runs';

export interface WaterMask {
  /** 外接矩形の左端（px、0〜W-1。右へ巡回して w 画素） */
  x0: number;
  y0: number;
  w: number;
  h: number;
  /** 1 行のバイト数（= ceil(w / 8)） */
  byteW: number;
  /** byteW × h バイト */
  data: Uint8Array<ArrayBuffer>;
  pixelCount: number;
}

/** 列の占有から、巡回する外接区間 [x0, x0 + w) を求める（空いている最長の区間を外す） */
export function circularSpan(occupied: ArrayLike<number>): { x0: number; w: number } {
  const W = occupied.length;
  let any = false;
  for (let x = 0; x < W; x++) if (occupied[x]) any = true;
  if (!any) return { x0: 0, w: 0 };
  // 最長の空き区間（巡回）
  let bestLen = 0;
  let bestEnd = 0; // 空き区間の次の列（= 外接区間の始まり）
  let run = 0;
  for (let i = 0; i < 2 * W; i++) {
    const x = i % W;
    if (!occupied[x]) {
      run++;
      if (run > bestLen && run <= W) {
        bestLen = run;
        bestEnd = (x + 1) % W;
      }
    } else run = 0;
  }
  if (bestLen === 0) return { x0: 0, w: W };
  return { x0: bestEnd, w: W - bestLen };
}

/**
 * runComp（ランごとの水塊番号）から水塊 bodyId のマスクを作る。
 * minY・maxY は水塊の行範囲（ラベリング結果）。
 */
export function buildWaterMask(runs: ColorRuns, runComp: Int32Array, bodyId: number, minY: number, maxY: number): WaterMask {
  const W = runs.width;
  const { rowStart, x: xs } = runs;
  // 列の占有（差分配列で、ラン数 + W の手間）
  const diff = new Int32Array(W + 1);
  let pixelCount = 0;
  for (let y = minY; y <= maxY; y++) {
    for (let r = rowStart[y]; r < rowStart[y + 1]; r++) {
      if (runComp[r] !== bodyId) continue;
      const a = xs[r];
      const b = runEnd(runs, r, y);
      diff[a]++;
      diff[b]--;
      pixelCount += b - a;
    }
  }
  const occ = new Uint8Array(W);
  let acc = 0;
  for (let x = 0; x < W; x++) {
    acc += diff[x];
    occ[x] = acc > 0 ? 1 : 0;
  }
  const { x0, w } = circularSpan(occ);
  const h = w > 0 ? maxY - minY + 1 : 0;
  const byteW = Math.max(1, Math.ceil(w / 8));
  const data = new Uint8Array(byteW * Math.max(1, h));
  if (w === 0) return { x0: 0, y0: minY, w: 0, h: 0, byteW, data, pixelCount: 0 };

  for (let y = minY; y <= maxY; y++) {
    const row = (y - minY) * byteW;
    for (let r = rowStart[y]; r < rowStart[y + 1]; r++) {
      if (runComp[r] !== bodyId) continue;
      const a = xs[r];
      const b = runEnd(runs, r, y);
      // ランは外接区間の始まりをまたがない（直前の列は空き）ので、巡回後も連続した区間になる
      const d0 = a >= x0 ? a - x0 : a - x0 + W;
      setBits(data, row, d0, d0 + (b - a));
    }
  }
  return { x0, y0: minY, w, h, byteW, data, pixelCount };
}

/** 行の先頭 row（バイト位置）から、ビット [d0, d1) を 1 にする */
function setBits(data: Uint8Array, row: number, d0: number, d1: number): void {
  if (d1 <= d0) return;
  let b0 = d0 >> 3;
  const b1 = (d1 - 1) >> 3;
  const lo = d0 & 7;
  const hi = ((d1 - 1) & 7) + 1;
  if (b0 === b1) {
    data[row + b0] |= ((0xff >> (8 - (hi - lo))) << lo) & 0xff;
    return;
  }
  data[row + b0] |= (0xff << lo) & 0xff;
  for (b0++; b0 < b1; b0++) data[row + b0] = 0xff;
  data[row + b1] |= 0xff >> (8 - hi);
}

/** マスクの画素 (x, y)（元画像の座標）が水塊か */
export function maskHas(m: WaterMask, x: number, y: number, imageWidth: number): boolean {
  const dy = y - m.y0;
  if (dy < 0 || dy >= m.h) return false;
  let dx = x - m.x0;
  if (dx < 0) dx += imageWidth;
  if (dx < 0 || dx >= m.w) return false;
  return ((m.data[dy * m.byteW + (dx >> 3)] >> (dx & 7)) & 1) === 1;
}
