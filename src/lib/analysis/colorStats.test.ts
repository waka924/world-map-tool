import { describe, expect, it } from 'vitest';
import { centroidFromVectorSum } from '../geo/centroid';
import { EARTH_MEAN_RADIUS_KM as R } from '../geo/constants';
import { latitudeBandArea, pixelRowArea, sphereSurfaceArea } from '../geo/area';
import { pixelCenterLatRad, pixelCenterLonRad } from '../geo/coords';
import { computeColorStats } from './colorStats';

const relErr = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);

function fill(width: number, height: number, color: (x: number, y: number) => [number, number, number, number]) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = color(x, y);
      const o = (y * width + x) * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = a;
    }
  }
  return rgba;
}

describe('色ごとの面積集計（画像経由で SPEC 7-1 / 7-2 / 7-4 を確認）', () => {
  it('全面不透明なら全色の面積合計が 4πR²', () => {
    const w = 400;
    const h = 200;
    const rgba = fill(w, h, (x, y) => [(x * 7) & 0xff, (y * 13) & 0xff, (x + y) & 3, 255]);
    const stats = computeColorStats(rgba, w, h);
    expect(relErr(stats.opaqueAreaUnit * R * R, sphereSurfaceArea(R))).toBeLessThan(1e-10);
    expect(stats.colors.reduce((s, c) => s + c.count, 0)).toBe(w * h);
  });

  it('北緯30°〜60°を塗った色の面積が 2πR²(sin60° − sin30°)', () => {
    const w = 360;
    const h = 180;
    const rgba = fill(w, h, (_x, y) => (y >= 30 && y < 60 ? [200, 10, 10, 255] : [0, 0, 255, 255]));
    const stats = computeColorStats(rgba, w, h);
    const band = stats.colors.find((c) => c.key === 0xc80a0a)!;
    expect(band.count).toBe(360 * 30);
    expect(relErr(band.areaUnit * R * R, latitudeBandArea(30, 60, R))).toBeLessThan(1e-10);
  });

  it('日付変更線をまたぐ領域の重心は ±180° 付近', () => {
    const w = 360;
    const h = 180;
    const rgba = fill(w, h, (x, y) => (y >= 60 && y < 100 && (x >= 350 || x < 10) ? [10, 200, 10, 255] : [0, 0, 0, 0]));
    const stats = computeColorStats(rgba, w, h);
    expect(stats.colors).toHaveLength(1);
    const c = stats.colors[0];
    const centroid = centroidFromVectorSum({ x: c.sx, y: c.sy, z: c.sz })!;
    expect(Math.abs(centroid.lon)).toBeGreaterThan(179.999);
    expect(centroid.lat).toBeCloseTo(10, 0);
    // バウンディングボックスは両端にまたがる
    expect(c.minX).toBe(0);
    expect(c.maxX).toBe(359);
    expect(stats.transparentCount).toBe(w * h - c.count);
  });

  it('ラン方式の集計がピクセル単位の素朴な集計と一致', () => {
    const w = 97;
    const h = 61;
    // 擬似乱数で 5 色＋透過をランダムなランで配置
    let seed = 12345;
    const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const colors: [number, number, number, number][] = [
      [255, 0, 0, 255],
      [0, 255, 0, 255],
      [0, 0, 255, 255],
      [9, 9, 9, 128],
      [9, 9, 9, 255],
      [1, 1, 1, 0],
    ];
    const rgba = new Uint8Array(w * h * 4);
    let current = colors[0];
    for (let i = 0; i < w * h; i++) {
      if (rand() < 0.15) current = colors[Math.floor(rand() * colors.length)];
      rgba.set(current, i * 4);
    }
    const stats = computeColorStats(rgba, w, h);

    const naive = new Map<number, { count: number; area: number; sx: number; sy: number; sz: number }>();
    let transparent = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        if (rgba[o + 3] === 0) {
          transparent++;
          continue;
        }
        const key = (rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2];
        const a = pixelRowArea(y, w, h, 1);
        const lat = pixelCenterLatRad(y, h);
        const lon = pixelCenterLonRad(x, w);
        const s = naive.get(key) ?? { count: 0, area: 0, sx: 0, sy: 0, sz: 0 };
        s.count++;
        s.area += a;
        s.sx += a * Math.cos(lat) * Math.cos(lon);
        s.sy += a * Math.cos(lat) * Math.sin(lon);
        s.sz += a * Math.sin(lat);
        naive.set(key, s);
      }
    }
    expect(stats.transparentCount).toBe(transparent);
    expect(stats.colors.length).toBe(naive.size);
    for (const c of stats.colors) {
      const n = naive.get(c.key)!;
      expect(c.count).toBe(n.count);
      expect(c.areaUnit).toBeCloseTo(n.area, 12);
      expect(c.sx).toBeCloseTo(n.sx, 12);
      expect(c.sy).toBeCloseTo(n.sy, 12);
      expect(c.sz).toBeCloseTo(n.sz, 12);
    }
    // 同じ RGB で α が異なる（半透明と不透明）ピクセルは同じ色として合算される
    expect(stats.colors.filter((c) => c.key === 0x090909)).toHaveLength(1);
  });

  it('RGBA の長さが不正ならエラー', () => {
    expect(() => computeColorStats(new Uint8Array(10), 2, 2)).toThrow();
  });
});
