/**
 * 図法ビューの自動フィット用：指定色の領域が、中心ベクトル C から最大でどれだけ離れているか（中心角）。
 *
 * ピクセルの集合を「緯度 [φb, φt] × 経度 [λa, λb] の矩形」の和として厳密に扱う。
 * 1 行の同色の連続（ラン）ごとに、矩形上での C との内積の最小値を O(1) で求める:
 *   f(φ, λ) = cosφ · ρc · cos(λ − λc) + sinφ · Cz   （ρc = |C_xy|, λc = atan2(Cy, Cx)）
 *   cosφ ≥ 0 なので、まず λ について cos(λ − λc) の最小値 g（λc の反対側の経度を含めば −1、なければ端点）を取り、
 *   次に A cosφ + B sinφ（A = ρc·g, B = Cz）を φ 区間で最小化する（端点か、区間内の極小点）。
 */

import { rgbToKey } from '../color';
import { runAt, runEnd, type ColorRuns } from '../raster/runs';

function minCosOnInterval(a: number, b: number, center: number): number {
  // λ ∈ [a, b] での cos(λ − center) の最小値
  const TWO_PI = Math.PI * 2;
  const anti = center + Math.PI;
  // anti を a 以上の最小の同値な角に寄せ、b 以下なら区間内に反対側の経度がある
  const k = Math.ceil((a - anti) / TWO_PI);
  if (anti + k * TWO_PI <= b) return -1;
  return Math.min(Math.cos(a - center), Math.cos(b - center));
}

function minOnLatInterval(A: number, B: number, lo: number, hi: number): number {
  // φ ∈ [lo, hi] での A cosφ + B sinφ の最小値
  let m = Math.min(A * Math.cos(lo) + B * Math.sin(lo), A * Math.cos(hi) + B * Math.sin(hi));
  const amp = Math.hypot(A, B);
  if (amp > 0) {
    // 極小は φ* = atan2(B, A) + π（mod 2π）
    let s = Math.atan2(B, A) + Math.PI;
    while (s > Math.PI) s -= Math.PI * 2;
    if (s >= lo && s <= hi) m = Math.min(m, -amp);
  }
  return m;
}

/**
 * @param rgba 画像の y0 行目から rows 行ぶんの生 RGBA
 * @param center 中心の単位ベクトル
 * @returns 最大中心角（rad）。該当ピクセルがなければ null
 */
export function regionMaxAngle(
  rgba: Uint8Array,
  width: number,
  height: number,
  y0: number,
  rows: number,
  key: number,
  center: readonly [number, number, number],
): number | null {
  const [cx, cy, cz] = center;
  const rc = Math.hypot(cx, cy);
  const lc = Math.atan2(cy, cx);
  const dl = (2 * Math.PI) / width;
  let minDot = Infinity;
  let found = false;
  for (let r = 0; r < rows; r++) {
    const y = y0 + r;
    const top = Math.PI / 2 - (y / height) * Math.PI;
    const bottom = Math.PI / 2 - ((y + 1) / height) * Math.PI;
    const base = r * width * 4;
    let x = 0;
    while (x < width) {
      const i = base + x * 4;
      if (rgba[i + 3] === 0 || rgbToKey(rgba[i], rgba[i + 1], rgba[i + 2]) !== key) {
        x++;
        continue;
      }
      const start = x;
      while (x < width) {
        const j = base + x * 4;
        if (rgba[j + 3] === 0 || rgbToKey(rgba[j], rgba[j + 1], rgba[j + 2]) !== key) break;
        x++;
      }
      found = true;
      const la = -Math.PI + start * dl;
      const lb = -Math.PI + x * dl;
      const g = rc > 0 ? minCosOnInterval(la, lb, lc) : 0;
      const d = minOnLatInterval(rc * g, cz, bottom, top);
      if (d < minDot) minDot = d;
    }
  }
  if (!found) return null;
  return Math.acos(Math.max(-1, Math.min(1, minDot)));
}

/**
 * regionMaxAngle の色ラン版（RGBA を持たない常駐 Worker 用）。
 * 行 y0〜y1 のうち、経度区間 intervals（null なら行全体）に掛かる key のランだけを見る。
 * 同じ色の連続を 1 つの矩形として扱うのは RGBA 版と同じなので、結果も一致する。
 */
export function regionMaxAngleRuns(
  runs: ColorRuns,
  key: number,
  y0: number,
  y1: number,
  intervals: readonly (readonly [number, number])[] | null,
  center: readonly [number, number, number],
): number | null {
  const { width, height, rowStart, x: xs, key: keys } = runs;
  const [cx, cy, cz] = center;
  const rc = Math.hypot(cx, cy);
  const lc = Math.atan2(cy, cx);
  const dl = (2 * Math.PI) / width;
  let minDot = Infinity;
  let found = false;
  const visit = (r: number, y: number, top: number, bottom: number) => {
    if (keys[r] !== key) return;
    found = true;
    const la = -Math.PI + xs[r] * dl;
    const lb = -Math.PI + runEnd(runs, r, y) * dl;
    const g = rc > 0 ? minCosOnInterval(la, lb, lc) : 0;
    const d = minOnLatInterval(rc * g, cz, bottom, top);
    if (d < minDot) minDot = d;
  };
  for (let y = Math.max(0, y0); y <= Math.min(height - 1, y1); y++) {
    const top = Math.PI / 2 - (y / height) * Math.PI;
    const bottom = Math.PI / 2 - ((y + 1) / height) * Math.PI;
    const s = rowStart[y];
    const e = rowStart[y + 1];
    if (!intervals) {
      for (let r = s; r < e; r++) visit(r, y, top, bottom);
      continue;
    }
    let next = s;
    for (const [xa, xb] of intervals) {
      let r = Math.max(next, runAt(runs, xa, y));
      for (; r < e && xs[r] < xb; r++) visit(r, y, top, bottom);
      next = r;
    }
  }
  if (!found) return null;
  return Math.acos(Math.max(-1, Math.min(1, minDot)));
}
