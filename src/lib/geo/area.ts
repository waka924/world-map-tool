import { DEG2RAD, HALF_PI, TWO_PI } from './constants';

/**
 * y 行目のピクセル上端の緯度 φ_top(y)（ラジアン）。
 * y = H を渡すと最下端（-π/2）になる。
 */
export function rowTopLatRad(y: number, height: number): number {
  return HALF_PI - (y / height) * Math.PI;
}

/**
 * y 行目の 1 ピクセルが占める球面面積 A(y)（SPEC 4.2）。
 *
 * 緯度帯の面積を上端・下端の sin の差で積分値として厳密に求める
 * （中心緯度の cosφ による近似は使わない）。
 *
 *   A(y) = R² · (2π / W) · (sin φ_top(y) − sin φ_bottom(y))
 */
export function pixelRowArea(y: number, width: number, height: number, radius = 1): number {
  const top = rowTopLatRad(y, height);
  const bottom = rowTopLatRad(y + 1, height);
  return radius * radius * (TWO_PI / width) * (Math.sin(top) - Math.sin(bottom));
}

/** 全行の A(y) を並べた表（radius 既定 1 = 単位球、ステラジアン）。 */
export function pixelRowAreaTable(width: number, height: number, radius = 1): Float64Array {
  const table = new Float64Array(height);
  for (let y = 0; y < height; y++) table[y] = pixelRowArea(y, width, height, radius);
  return table;
}

/** 球の表面積 4πR² */
export function sphereSurfaceArea(radius: number): number {
  return 4 * Math.PI * radius * radius;
}

/** 緯度帯 [south, north]（度）の理論面積 2πR²(sin north − sin south) */
export function latitudeBandArea(southDeg: number, northDeg: number, radius: number): number {
  return TWO_PI * radius * radius * (Math.sin(northDeg * DEG2RAD) - Math.sin(southDeg * DEG2RAD));
}

/**
 * 行範囲 [y0, y1) の全ピクセル（各行 W ピクセル）の面積合計。
 * Neumaier 補正付き総和で丸め誤差の蓄積を抑える。
 */
export function sumRowsArea(y0: number, y1: number, width: number, height: number, radius: number): number {
  let sum = 0;
  let comp = 0;
  for (let y = y0; y < y1; y++) {
    const term = pixelRowArea(y, width, height, radius) * width;
    const t = sum + term;
    if (Math.abs(sum) >= Math.abs(term)) comp += sum - t + term;
    else comp += term - t + sum;
    sum = t;
  }
  return sum + comp;
}
