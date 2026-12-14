import { DEG2RAD } from './constants';
import { cross, dot, latLonRadToVec3, latLonToVec3, norm, type LatLon, type Vec3 } from './coords';

/** 2 つの単位ベクトル間の中心角（ラジアン）。atan2(|v1×v2|, v1·v2) 形式で全域で数値安定。 */
export function centralAngleVec(a: Vec3, b: Vec3): number {
  return Math.atan2(norm(cross(a, b)), dot(a, b));
}

/** 2 点（ラジアン）間の中心角 Δσ（SPEC 4.4） */
export function centralAngleRad(lat1: number, lon1: number, lat2: number, lon2: number): number {
  return centralAngleVec(latLonRadToVec3(lat1, lon1), latLonRadToVec3(lat2, lon2));
}

/** 2 点（度）間の大円距離 d = R·Δσ */
export function greatCircleDistance(a: LatLon, b: LatLon, radius: number): number {
  return radius * centralAngleRad(a.lat * DEG2RAD, a.lon * DEG2RAD, b.lat * DEG2RAD, b.lon * DEG2RAD);
}

/** 折れ線（各区間を大円で結ぶ）の総延長 */
export function polylineLength(points: readonly LatLon[], radius: number): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += greatCircleDistance(points[i - 1], points[i], radius);
  }
  return total;
}

/** 折れ線の各区間の距離 */
export function segmentLengths(points: readonly LatLon[], radius: number): number[] {
  const out: number[] = [];
  for (let i = 1; i < points.length; i++) {
    out.push(greatCircleDistance(points[i - 1], points[i], radius));
  }
  return out;
}

/** 単位ベクトル列の大円区間の総延長（輪郭計測などで使用） */
export function vecPathLength(path: readonly Vec3[], radius: number): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += centralAngleVec(path[i - 1], path[i]);
  return total * radius;
}

export { latLonToVec3 };
