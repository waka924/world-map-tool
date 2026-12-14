import { describe, expect, it } from 'vitest';
import { pixelOfTile, planTileGrid, sliceTile, tileOfPixel, tileRect } from './tileGrid';

describe('TEXTURE_2D_ARRAY のタイル座標変換', () => {
  it('20000×10000 は 4096px タイル 5×3 = 15 層、右端・下端は部分タイル', () => {
    const g = planTileGrid(20000, 10000, 16384, 2048);
    expect(g).toMatchObject({ tileW: 4096, tileH: 4096, tilesX: 5, tilesY: 3, layers: 15 });
    expect(tileRect(g, 4)).toEqual({ x0: 16384, y0: 0, w: 20000 - 16384, h: 4096 });
    expect(tileRect(g, 14)).toEqual({ x0: 16384, y0: 8192, w: 3616, h: 10000 - 8192 });
  });

  it('MAX_TEXTURE_SIZE が小さい GPU ではタイルもそれ以下になる', () => {
    const g = planTileGrid(20000, 10000, 2048, 256);
    expect(g.tileW).toBe(2048);
    expect(g.layers).toBe(10 * 5);
  });

  it('層数が足りなければタイルを最大まで大きくし、それでも無理ならエラー', () => {
    const g = planTileGrid(20000, 10000, 8192, 8);
    expect(g.tileW).toBe(8192);
    expect(g.layers).toBe(3 * 2);
    expect(() => planTileGrid(20000, 10000, 4096, 8)).toThrow();
  });

  it('小さい画像は 1 層で、タイルは画像の大きさ', () => {
    const g = planTileGrid(1024, 512, 16384, 256);
    expect(g).toMatchObject({ tileW: 1024, tileH: 512, tilesX: 1, tilesY: 1, layers: 1 });
  });

  const g = planTileGrid(20000, 10000, 16384, 2048);
  it('四隅', () => {
    expect(tileOfPixel(g, 0, 0)).toMatchObject({ layer: 0, lx: 0, ly: 0 });
    expect(tileOfPixel(g, 19999, 0)).toMatchObject({ layer: 4, lx: 3615, ly: 0 });
    expect(tileOfPixel(g, 0, 9999)).toMatchObject({ layer: 10, lx: 0, ly: 1807 });
    expect(tileOfPixel(g, 19999, 9999)).toMatchObject({ layer: 14, lx: 3615, ly: 1807 });
  });

  it('タイル境界の前後', () => {
    expect(tileOfPixel(g, 4095, 4095)).toMatchObject({ layer: 0, lx: 4095, ly: 4095 });
    expect(tileOfPixel(g, 4096, 4095)).toMatchObject({ layer: 1, lx: 0, ly: 4095 });
    expect(tileOfPixel(g, 4095, 4096)).toMatchObject({ layer: 5, lx: 4095, ly: 0 });
    expect(tileOfPixel(g, 4096, 4096)).toMatchObject({ layer: 6, lx: 0, ly: 0 });
    expect(tileOfPixel(g, 16383, 8191)).toMatchObject({ layer: 8, lx: 4095, ly: 4095 });
    expect(tileOfPixel(g, 16384, 8192)).toMatchObject({ layer: 14, lx: 0, ly: 0 });
  });

  it('経度方向の巡回（px = -1 → 右端、px = W → 左端）と緯度方向のクランプ', () => {
    expect(tileOfPixel(g, -1, 5000)).toEqual(tileOfPixel(g, 19999, 5000));
    expect(tileOfPixel(g, 20000, 5000)).toEqual(tileOfPixel(g, 0, 5000));
    expect(tileOfPixel(g, -20001, 7)).toEqual(tileOfPixel(g, 19999, 7));
    expect(tileOfPixel(g, 40000 + 4096, 7)).toEqual(tileOfPixel(g, 4096, 7));
    expect(tileOfPixel(g, 10, -5)).toMatchObject({ py: 0, layer: 0, ly: 0 });
    expect(tileOfPixel(g, 10, 10000)).toMatchObject({ py: 9999, layer: 10, ly: 1807 });
  });

  it('全画素が往復で元に戻る（部分タイルを含む小さい格子で総当たり）', () => {
    const s = planTileGrid(37, 23, 8, 256);
    expect(s).toMatchObject({ tileW: 8, tileH: 8, tilesX: 5, tilesY: 3 });
    const seen = new Set<string>();
    for (let y = 0; y < 23; y++) {
      for (let x = 0; x < 37; x++) {
        const a = tileOfPixel(s, x, y);
        const r = tileRect(s, a.layer);
        expect(a.lx).toBeLessThan(r.w);
        expect(a.ly).toBeLessThan(r.h);
        expect(pixelOfTile(s, a.layer, a.lx, a.ly)).toEqual({ px: x, py: y });
        seen.add(`${a.layer}:${a.lx}:${a.ly}`);
      }
    }
    expect(seen.size).toBe(37 * 23);
  });

  it('タイルの切り出しが元配列の該当部分と一致する', () => {
    const s = planTileGrid(37, 23, 8, 256);
    const index = new Uint16Array(37 * 23);
    for (let i = 0; i < index.length; i++) index[i] = (i * 7919) & 0xffff;
    for (let layer = 0; layer < s.layers; layer++) {
      const t = sliceTile(index, s, layer);
      const r = tileRect(s, layer);
      expect(t).toBeInstanceOf(Uint16Array);
      expect(t.length).toBe(r.w * r.h);
      for (let ly = 0; ly < r.h; ly++) for (let lx = 0; lx < r.w; lx++) expect(t[ly * r.w + lx]).toBe(index[(r.y0 + ly) * 37 + r.x0 + lx]);
    }
  });
});
