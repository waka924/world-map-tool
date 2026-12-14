import { pixelRowAreaTable } from '../geo/area';
import { pixelCenterLatRad, pixelCenterLonRad } from '../geo/coords';
import type { ColorKey } from '../color';

/** 1 色ぶんの集計結果。面積・ベクトル和は単位球（R = 1）で保持し、表示時に R² を掛ける。 */
export interface ColorStat {
  key: ColorKey;
  /** ピクセル数 */
  count: number;
  /** 単位球上の面積（ステラジアン）。km² は areaUnit × R²。 */
  areaUnit: number;
  /** 面積重み付き単位ベクトル和 S = Σ A(y)·v(x,y)（単位球） */
  sx: number;
  sy: number;
  sz: number;
  /** ピクセル座標のバウンディングボックス（両端含む） */
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  /** α が 1〜254 のピクセル数（アンチエイリアス混入の検出用） */
  semiTransparent: number;
}

export interface ImageStats {
  width: number;
  height: number;
  /** 面積の大きい順 */
  colors: ColorStat[];
  /** α = 0 で集計から除外したピクセル数 */
  transparentCount: number;
  /** α が 1〜254 のピクセル数（集計には含める） */
  semiTransparentCount: number;
  /** 不透明（α > 0）ピクセルの面積合計（単位球） */
  opaqueAreaUnit: number;
}

/**
 * RGBA 配列の全出現色について、ピクセル数・球面面積・重心用ベクトル和を集計する。
 *
 * - α = 0 の透過ピクセルは除外する（SPEC 4.2）。
 * - ベタ塗り地図では同色が横に連続するため、行ごとに同色ランを検出し、
 *   ラン単位で A(y)·n と Σcosλ, Σsinλ（累積和で O(1)）を足し込む。
 */
export function computeColorStats(rgba: Uint8Array, width: number, height: number, onProgress?: (ratio: number) => void): ImageStats {
  if (rgba.length !== width * height * 4) {
    throw new Error(`RGBA 配列の長さが不正です (${rgba.length} ≠ ${width}×${height}×4)`);
  }
  // 4 バイト境界に揃っていれば Uint32 ビューで高速比較
  const src = rgba.byteOffset % 4 === 0 ? rgba : new Uint8Array(rgba);
  const px = new Uint32Array(src.buffer, src.byteOffset, width * height);
  const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

  const rowArea = pixelRowAreaTable(width, height, 1);
  // 経度方向の cos/sin の累積和（ラン内 Σcosλ, Σsinλ を O(1) で）
  const cosPrefix = new Float64Array(width + 1);
  const sinPrefix = new Float64Array(width + 1);
  for (let x = 0; x < width; x++) {
    const lon = pixelCenterLonRad(x, width);
    cosPrefix[x + 1] = cosPrefix[x] + Math.cos(lon);
    sinPrefix[x + 1] = sinPrefix[x] + Math.sin(lon);
  }

  const map = new Map<number, ColorStat>();
  let transparentCount = 0;
  let semiTransparentCount = 0;

  const progressEvery = Math.max(1, Math.floor(height / 50));

  for (let y = 0; y < height; y++) {
    const a = rowArea[y];
    const lat = pixelCenterLatRad(y, height);
    const cosLat = Math.cos(lat);
    const sinLat = Math.sin(lat);
    const rowOff = y * width;

    let x = 0;
    while (x < width) {
      const v = px[rowOff + x];
      let x1 = x + 1;
      while (x1 < width && px[rowOff + x1] === v) x1++;
      const n = x1 - x;

      const alpha = littleEndian ? v >>> 24 : v & 0xff;
      if (alpha === 0) {
        transparentCount += n;
      } else {
        const key = littleEndian ? ((v & 0xff) << 16) | (v & 0xff00) | ((v >>> 16) & 0xff) : v >>> 8;
        let s = map.get(key);
        if (!s) {
          s = {
            key,
            count: 0,
            areaUnit: 0,
            sx: 0,
            sy: 0,
            sz: 0,
            minX: x,
            maxX: x1 - 1,
            minY: y,
            maxY: y,
            semiTransparent: 0,
          };
          map.set(key, s);
        }
        s.count += n;
        s.areaUnit += a * n;
        const ac = a * cosLat;
        s.sx += ac * (cosPrefix[x1] - cosPrefix[x]);
        s.sy += ac * (sinPrefix[x1] - sinPrefix[x]);
        s.sz += a * sinLat * n;
        if (x < s.minX) s.minX = x;
        if (x1 - 1 > s.maxX) s.maxX = x1 - 1;
        if (y > s.maxY) s.maxY = y;
        if (alpha !== 255) {
          s.semiTransparent += n;
          semiTransparentCount += n;
        }
      }
      x = x1;
    }
    if (onProgress && (y + 1) % progressEvery === 0) onProgress((y + 1) / height);
  }

  const colors = [...map.values()].sort((p, q) => q.areaUnit - p.areaUnit || p.key - q.key);
  let opaqueAreaUnit = 0;
  for (const c of colors) opaqueAreaUnit += c.areaUnit;
  onProgress?.(1);
  return { width, height, colors, transparentCount, semiTransparentCount, opaqueAreaUnit };
}
