import { DEG2RAD, HALF_PI, RAD2DEG, TWO_PI } from './constants';

/** 緯度経度（度）。lat: 北が正、lon: 東が正、[-180, 180]。 */
export interface LatLon {
  lat: number;
  lon: number;
}

/** 3次元単位ベクトル (x, y, z)。x 軸は (0°, 0°)、z 軸は北極。 */
export type Vec3 = readonly [number, number, number];

// ---------------------------------------------------------------------------
// ピクセル / 連続画像座標 ⇔ 緯度経度（SPEC 4.1）
// ---------------------------------------------------------------------------

/** ピクセル列 x の中心経度 λ(x)（ラジアン） */
export function pixelCenterLonRad(x: number, width: number): number {
  return -Math.PI + ((x + 0.5) / width) * TWO_PI;
}

/** ピクセル行 y の中心緯度 φ(y)（ラジアン） */
export function pixelCenterLatRad(y: number, height: number): number {
  return HALF_PI - ((y + 0.5) / height) * Math.PI;
}

/** 連続座標 u ∈ [0, W] → 経度（ラジアン） */
export function uToLonRad(u: number, width: number): number {
  return -Math.PI + (u / width) * TWO_PI;
}

/** 連続座標 v ∈ [0, H] → 緯度（ラジアン） */
export function vToLatRad(v: number, height: number): number {
  return HALF_PI - (v / height) * Math.PI;
}

/** 経度（ラジアン）→ 連続座標 u */
export function lonRadToU(lon: number, width: number): number {
  return ((lon + Math.PI) / TWO_PI) * width;
}

/** 緯度（ラジアン）→ 連続座標 v */
export function latRadToV(lat: number, height: number): number {
  return ((HALF_PI - lat) / Math.PI) * height;
}

/** ピクセル (x, y) の中心の緯度経度（度） */
export function pixelToLatLon(x: number, y: number, width: number, height: number): LatLon {
  return {
    lat: pixelCenterLatRad(y, height) * RAD2DEG,
    lon: pixelCenterLonRad(x, width) * RAD2DEG,
  };
}

/** 連続画像座標 (u, v) → 緯度経度（度） */
export function imageToLatLon(u: number, v: number, width: number, height: number): LatLon {
  return {
    lat: vToLatRad(v, height) * RAD2DEG,
    lon: uToLonRad(u, width) * RAD2DEG,
  };
}

/** 緯度経度（度）→ 連続画像座標 (u, v) */
export function latLonToImage(p: LatLon, width: number, height: number): { u: number; v: number } {
  return {
    u: lonRadToU(p.lon * DEG2RAD, width),
    v: latRadToV(p.lat * DEG2RAD, height),
  };
}

/** 連続画像座標 → そこを含むピクセル。画像外なら null。 */
export function imageToPixel(u: number, v: number, width: number, height: number): { x: number; y: number } | null {
  const x = Math.floor(u);
  const y = Math.floor(v);
  if (x < 0 || y < 0 || x >= width || y >= height) return null;
  return { x, y };
}

// ---------------------------------------------------------------------------
// 緯度経度 ⇔ 3D 単位ベクトル
// ---------------------------------------------------------------------------

export function latLonRadToVec3(lat: number, lon: number): Vec3 {
  const c = Math.cos(lat);
  return [c * Math.cos(lon), c * Math.sin(lon), Math.sin(lat)];
}

export function latLonToVec3(p: LatLon): Vec3 {
  return latLonRadToVec3(p.lat * DEG2RAD, p.lon * DEG2RAD);
}

/** 3D ベクトル（正規化不要）→ 緯度経度（度）。ゼロベクトルは null。 */
export function vec3ToLatLon(v: Vec3): LatLon | null {
  const [x, y, z] = v;
  const n = Math.hypot(x, y, z);
  if (!(n > 0)) return null;
  const lat = Math.asin(Math.max(-1, Math.min(1, z / n))) * RAD2DEG;
  // 極ちょうどでは経度が不定なので 0 とする
  const lon = x === 0 && y === 0 ? 0 : Math.atan2(y, x) * RAD2DEG;
  return { lat, lon };
}

/** 経度（度）を [-180, 180) に正規化 */
export function normalizeLon(lon: number): number {
  const r = (((lon + 180) % 360) + 360) % 360;
  return r - 180;
}

// ---------------------------------------------------------------------------
// 小さなベクトル演算
// ---------------------------------------------------------------------------

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function norm(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

export function normalize(a: Vec3): Vec3 {
  const n = norm(a);
  return [a[0] / n, a[1] / n, a[2] / n];
}
