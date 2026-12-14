import { pixelRowArea } from './area';
import { pixelCenterLatRad, pixelCenterLonRad, vec3ToLatLon, type LatLon } from './coords';

/** 面積重み付き 3D ベクトル和 S = Σ A(y)·v(x, y) */
export interface VectorSum {
  x: number;
  y: number;
  z: number;
}

/**
 * ベクトル和から球面重心（度）を求める（SPEC 4.3 手順 3）。
 * |S| が実質 0（対称に分布して重心が定まらない）の場合は null。
 */
export function centroidFromVectorSum(s: VectorSum, epsilon = 1e-15): LatLon | null {
  const n = Math.hypot(s.x, s.y, s.z);
  if (!(n > epsilon)) return null;
  return vec3ToLatLon([s.x / n, s.y / n, s.z / n]);
}

/**
 * ピクセル集合の球面重心（度）。
 * 各ピクセル中心の単位ベクトルを A(y) で重み付けして合算する（SPEC 4.3 手順 1–2）。
 * 大きな画像の集計は analysis/colorStats の行ラン方式を使う。こちらは小規模・検証用。
 */
export function pixelSetCentroid(pixels: Iterable<{ x: number; y: number }>, width: number, height: number): LatLon | null {
  const s: VectorSum = { x: 0, y: 0, z: 0 };
  for (const p of pixels) {
    const a = pixelRowArea(p.y, width, height, 1);
    const lat = pixelCenterLatRad(p.y, height);
    const lon = pixelCenterLonRad(p.x, width);
    const c = Math.cos(lat);
    s.x += a * c * Math.cos(lon);
    s.y += a * c * Math.sin(lon);
    s.z += a * Math.sin(lat);
  }
  return centroidFromVectorSum(s);
}
