import { RAD2DEG } from './constants';
import { latLonToVec3, vec3ToLatLon, type LatLon, type Vec3 } from './coords';
import { centralAngleVec } from './distance';

export const MIN_GEODESIC_SEGMENTS = 32;
export const MAX_GEODESIC_SEGMENTS = 128;

/** 中心角に応じた分割数（32〜128、SPEC 4.4） */
export function geodesicSegmentCount(angleRad: number): number {
  const deg = angleRad * RAD2DEG;
  return Math.min(MAX_GEODESIC_SEGMENTS, Math.max(MIN_GEODESIC_SEGMENTS, Math.ceil(deg)));
}

/**
 * 単位ベクトルの球面線形補間（SLERP）。
 * omega は a と b の中心角（呼び出し側で計算済みなら渡す）。
 */
export function slerp(a: Vec3, b: Vec3, t: number, omega = centralAngleVec(a, b)): Vec3 {
  const s = Math.sin(omega);
  if (s < 1e-12) {
    // ほぼ同一点：線形補間で十分
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }
  const wa = Math.sin((1 - t) * omega) / s;
  const wb = Math.sin(t * omega) / s;
  return [wa * a[0] + wb * b[0], wa * a[1] + wb * b[1], wa * a[2] + wb * b[2]];
}

/**
 * 2 点間の大円（測地線）を segments 分割した点列（両端を含む segments+1 点）。
 * 対蹠点（大円が一意に定まらない）の場合は北極経由の経線で結ぶ。
 */
export function interpolateGreatCircle(a: LatLon, b: LatLon, segments?: number): LatLon[] {
  const va = latLonToVec3(a);
  const vb = latLonToVec3(b);
  const omega = centralAngleVec(va, vb);
  const n = segments ?? geodesicSegmentCount(omega);
  if (Math.PI - omega < 1e-9) {
    // 対蹠点：a → 北極（または南極）→ b の経線
    const viaLat = a.lat >= 0 ? 90 : -90;
    const half = Math.max(1, Math.floor(n / 2));
    const first = interpolateGreatCircle(a, { lat: viaLat, lon: a.lon }, half);
    const second = interpolateGreatCircle({ lat: viaLat, lon: b.lon }, b, n - half);
    return [...first, ...second];
  }
  const out: LatLon[] = [];
  for (let i = 0; i <= n; i++) {
    if (i === 0) out.push({ lat: a.lat, lon: a.lon });
    else if (i === n) out.push({ lat: b.lat, lon: b.lon });
    else out.push(vec3ToLatLon(slerp(va, vb, i / n, omega)) ?? { lat: a.lat, lon: a.lon });
  }
  return out;
}

/**
 * 経度 ±180° をまたぐ箇所で点列を分割する。
 * またぎ区間には地図端（±180°）上の補間点を挿入し、地図の端まで線が届くようにする。
 * 隣接点の経度差が 180° を超える区間を「日付変更線またぎ」とみなす。
 */
export function splitAtAntimeridian(points: readonly LatLon[]): LatLon[][] {
  const paths: LatLon[][] = [];
  if (points.length === 0) return paths;
  let current: LatLon[] = [{ ...points[0] }];
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1];
    const q = points[i];
    const dLon = q.lon - p.lon;
    if (Math.abs(dLon) > 180) {
      // p 側の地図端
      const edge = p.lon >= 0 ? 180 : -180;
      const qLonUnwrapped = q.lon + (dLon < 0 ? 360 : -360);
      const span = qLonUnwrapped - p.lon;
      const t = span === 0 ? 0 : (edge - p.lon) / span;
      const lat = p.lat + (q.lat - p.lat) * t;
      current.push({ lat, lon: edge });
      paths.push(current);
      current = [{ lat, lon: -edge }];
    }
    current.push({ ...q });
  }
  paths.push(current);
  return paths;
}

/**
 * 頂点列（度）を大円で結んだ描画用パス群。
 * 各区間を SLERP で 32〜128 分割し、日付変更線で分割済みのパス配列を返す。
 */
export function geodesicPolylinePaths(vertices: readonly LatLon[]): LatLon[][] {
  if (vertices.length === 0) return [];
  if (vertices.length === 1) return [[{ ...vertices[0] }]];
  const dense: LatLon[] = [];
  for (let i = 1; i < vertices.length; i++) {
    const seg = interpolateGreatCircle(vertices[i - 1], vertices[i]);
    if (i > 1) seg.shift(); // 前区間の終点と重複する始点を除く
    dense.push(...seg);
  }
  return splitAtAntimeridian(dense);
}
