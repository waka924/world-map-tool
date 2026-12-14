import { describe, expect, it } from 'vitest';
import { planTiles, TILE_GUTTER } from './tiles';

/** 担当領域が画像を重なりも隙間もなく覆い、テクスチャが上限内に収まることを確かめる */
function checkPlan(width: number, height: number, limit: number) {
  const tiles = planTiles(width, height, limit);
  const xs = [...new Set(tiles.flatMap((t) => [t.x0, t.x1]))].sort((a, b) => a - b);
  const ys = [...new Set(tiles.flatMap((t) => [t.y0, t.y1]))].sort((a, b) => a - b);
  expect(xs[0]).toBe(0);
  expect(xs.at(-1)).toBe(width);
  expect(ys[0]).toBe(0);
  expect(ys.at(-1)).toBe(height);
  // 格子状に並び、各セルをちょうど 1 枚が担当する
  expect(tiles.length).toBe((xs.length - 1) * (ys.length - 1));
  let area = 0;
  for (const t of tiles) {
    expect(t.x1).toBeGreaterThan(t.x0);
    expect(t.y1).toBeGreaterThan(t.y0);
    area += (t.x1 - t.x0) * (t.y1 - t.y0);
    expect(t.tw).toBeLessThanOrEqual(limit);
    expect(t.th).toBeLessThanOrEqual(limit);
    // テクスチャ領域は担当領域を含み、画像の外にはみ出さない
    expect(t.tx).toBeLessThanOrEqual(t.x0);
    expect(t.ty).toBeLessThanOrEqual(t.y0);
    expect(t.tx + t.tw).toBeGreaterThanOrEqual(t.x1);
    expect(t.ty + t.th).toBeGreaterThanOrEqual(t.y1);
    expect(t.tx).toBeGreaterThanOrEqual(0);
    expect(t.ty).toBeGreaterThanOrEqual(0);
    expect(t.tx + t.tw).toBeLessThanOrEqual(width);
    expect(t.ty + t.th).toBeLessThanOrEqual(height);
  }
  expect(area).toBe(width * height);
  return tiles;
}

describe('planTiles（巨大画像のテクスチャ分割）', () => {
  it('上限に収まる画像は分割しない', () => {
    const tiles = checkPlan(8192, 4096, 8192);
    expect(tiles).toEqual([{ x0: 0, y0: 0, x1: 8192, y1: 4096, tx: 0, ty: 0, tw: 8192, th: 4096 }]);
  });

  it('20000×10000 を 8192 上限で 3×2 枚に分割する', () => {
    const tiles = checkPlan(20000, 10000, 8192);
    expect(tiles.length).toBe(6);
    // 内側の境界にはのりしろが付く
    const inner = tiles.find((t) => t.x0 > 0 && t.y0 > 0)!;
    expect(inner.x0 - inner.tx).toBe(TILE_GUTTER);
    expect(inner.y0 - inner.ty).toBe(TILE_GUTTER);
  });

  it('いろいろなサイズ・上限で重なりも隙間もない', () => {
    for (const [w, h, limit] of [
      [20000, 10000, 16384],
      [43200, 21600, 8192],
      [16385, 8193, 16384],
      [2000, 1000, 512],
      [1001, 500, 100],
      [8209, 4096, 8192],
    ]) {
      checkPlan(w, h, limit);
    }
  });
});
