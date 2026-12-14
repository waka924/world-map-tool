/**
 * 球面多角形（頂点を大円で結んだ多角形）の内外判定。
 *
 * 多角形の重心方向を中心にした心射図法（gnomonic）では大円が直線になるので、
 * その平面で普通の点在判定（交差数）をすれば大円の辺に対して厳密になる。
 * 心射図法は中心から 90° 未満しか写せないため、半球より小さい多角形だけを扱う。
 */

import { latLonToVec3, type LatLon, type Vec3 } from './coords';

export type SphericalPolygonTest = (p: Vec3) => boolean;

/** 頂点が中心からこの角度を超える多角形は扱わない（心射図法の限界の手前） */
const MAX_CENTER_ANGLE_DEG = 85;

export interface PolygonBuildResult {
  test: SphericalPolygonTest | null;
  error?: string;
}

export function buildSphericalPolygon(points: readonly LatLon[]): PolygonBuildResult {
  if (points.length < 3) return { test: null, error: '範囲は 3 点以上で指定してください。' };
  const vs = points.map(latLonToVec3);
  let cx = 0,
    cy = 0,
    cz = 0;
  for (const v of vs) {
    cx += v[0];
    cy += v[1];
    cz += v[2];
  }
  const n = Math.hypot(cx, cy, cz);
  if (n < 1e-9) return { test: null, error: '範囲の中心が定まりません（地球を一周するような多角形です）。' };
  const c: Vec3 = [cx / n, cy / n, cz / n];
  const minCos = Math.cos((MAX_CENTER_ANGLE_DEG * Math.PI) / 180);
  for (const v of vs) {
    if (v[0] * c[0] + v[1] * c[1] + v[2] * c[2] <= minCos) {
      return { test: null, error: '範囲が広すぎます（半球より小さい多角形にしてください）。' };
    }
  }
  // 心射図法の平面の基底（東・北）
  let e: Vec3 = [-c[1], c[0], 0];
  let en = Math.hypot(e[0], e[1]);
  if (en < 1e-9) {
    e = [1, 0, 0];
    en = 1;
  }
  e = [e[0] / en, e[1] / en, 0];
  const nn: Vec3 = [c[1] * e[2] - c[2] * e[1], c[2] * e[0] - c[0] * e[2], c[0] * e[1] - c[1] * e[0]];
  const proj = (v: Vec3): [number, number] | null => {
    const d = v[0] * c[0] + v[1] * c[1] + v[2] * c[2];
    if (d <= 1e-9) return null;
    return [(v[0] * e[0] + v[1] * e[1] + v[2] * e[2]) / d, (v[0] * nn[0] + v[1] * nn[1] + v[2] * nn[2]) / d];
  };
  const poly = vs.map((v) => proj(v)!);
  const m = poly.length;
  const test: SphericalPolygonTest = (p) => {
    const q = proj(p);
    if (!q) return false;
    const [px, py] = q;
    let inside = false;
    for (let i = 0, j = m - 1; i < m; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  return { test };
}
