import { describe, expect, it } from 'vitest';
import { regionMaxAngle, regionMaxAngleRuns } from '../analysis/extent';
import type { ColorRole } from '../model';
import { indexImage, LON_WORDS, lonIntervals } from '../raster/indexer';
import type { ColorRuns } from '../raster/runs';
import {
  buildGroupChains,
  categoryTotals,
  extractClassifiedEdges,
  measureClassifiedEdges,
  simplifyGroupChains,
  type ClassifiedEdges,
  type ClassifyContext,
} from './boundary';
import { chainsFromEdges } from './contour';
import { sphericalDouglasPeucker } from './simplify';
import { labelWaterBodies } from './water';

const SEA = 0x2b5d8c;
const LAKE = 0x55aaff;
const A = 0xe06c4c;
const B = 0xc9b03f;
const C = 0x4caf50;

/** 矩形の塗り（x は画像幅で折り返す） */
type Rect = [number, number, number, number, number]; // x0, x1, y0, y1, color

function paint(W: number, H: number, bg: number, rects: Rect[]): Uint8Array {
  const rgba = new Uint8Array(W * H * 4);
  const set = (x: number, y: number, c: number) => {
    const o = (y * W + (((x % W) + W) % W)) * 4;
    rgba[o] = c >> 16;
    rgba[o + 1] = (c >> 8) & 0xff;
    rgba[o + 2] = c & 0xff;
    rgba[o + 3] = 255;
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) set(x, y, bg);
  for (const [x0, x1, y0, y1, c] of rects) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) set(x, y, c);
  return rgba;
}

/** 日付変更線をまたぐ国 A（飛び地 2 つ・湖つき）、隣国 B（日付変更線近くの島つき）、極に接する C */
function testMap() {
  const W = 720;
  const H = 360;
  const rgba = paint(W, H, SEA, [
    [690, 760, 100, 200, A], // 690〜719 と 0〜39（日付変更線をまたぐ）
    [40, 90, 100, 200, B],
    [300, 320, 50, 70, A], // 海の中の飛び地
    [60, 70, 140, 150, A], // B に囲まれた飛び地
    [700, 710, 250, 260, B], // 日付変更線近くの B の島
    [715, 725, 140, 150, LAKE], // 日付変更線をまたぐ湖（A の中）
    [200, 500, 0, 20, C], // 北極に接する国
  ]);
  const roles = new Map<number, ColorRole>([
    [SEA, 'sea'],
    [LAKE, 'lake'],
  ]);
  const img = indexImage(rgba, W, H, { runs: true });
  const runs = img.runs!;
  const roleOf = (k: number): ColorRole => roles.get(k) ?? 'land';
  const water = labelWaterBodies(runs, roleOf);
  const ctx: ClassifyContext = { runs, roleOf, water, kindOf: (b) => water.bodies[b].defaultKind, regions: null };
  return { W, H, rgba, img, runs, water, ctx };
}

function expectSameEdges(a: ClassifiedEdges, b: ClassifiedEdges) {
  expect(b.count).toBe(a.count);
  for (const k of ['i0', 'j0', 'i1', 'j1', 'dir', 'cat', 'nb', 'reg'] as const) expect(b[k]).toEqual(a[k]);
}

describe('占有範囲（BBox）だけの走査', () => {
  const m = testMap();
  const eps = 0.002;

  for (const [name, key] of [
    ['日付変更線をまたぎ飛び地のある国 A', A],
    ['日付変更線近くに島のある国 B', B],
    ['北極に接する国 C', C],
  ] as const) {
    it(`${name}: 辺の集合と海岸線長・国境長が全走査と完全一致`, () => {
      const id = m.img.palette.indexOf(key);
      const subject = { kind: 'color' as const, key, minY: m.img.minY[id], maxY: m.img.maxY[id] };
      const iv = lonIntervals(m.img.lonMask, id * LON_WORDS, m.W);
      // 走査範囲が実際に絞り込まれている
      expect(iv.reduce((s, [a, b]) => s + b - a, 0)).toBeLessThan(m.W);
      const full = extractClassifiedEdges(m.ctx, subject, null);
      const bbox = extractClassifiedEdges(m.ctx, subject, iv);
      expectSameEdges(full, bbox);
      const tf = categoryTotals(measureClassifiedEdges(full, { epsRad: eps }));
      const tb = categoryTotals(measureClassifiedEdges(bbox, { epsRad: eps }));
      expect(tb).toEqual(tf);
      expect(tf.coast.lengthRad).toBeGreaterThan(0);
      if (key !== C) expect(tf.border.lengthRad).toBeGreaterThan(0);
    });
  }

  it('A は海岸線・湖岸線・国境（B との境と、B の中の飛び地）をすべて持つ', () => {
    const id = m.img.palette.indexOf(A);
    const iv = lonIntervals(m.img.lonMask, id * LON_WORDS, m.W);
    const e = extractClassifiedEdges(m.ctx, { kind: 'color', key: A, minY: m.img.minY[id], maxY: m.img.maxY[id] }, iv);
    const t = categoryTotals(measureClassifiedEdges(e, { epsRad: eps }));
    expect(t.coast.edgeCount).toBeGreaterThan(0);
    expect(t.lake.edgeCount).toBe(40); // 10×10 の湖の外周
    // B との境：x = 40 の縦 100 辺 ＋ 飛び地の外周 40 辺
    expect(t.border.edgeCount).toBe(140);
  });

  it('水塊（外洋・日付変更線をまたぐ湖）も占有範囲だけの走査で同じ結果', () => {
    for (const body of m.water.bodies) {
      const iv = lonIntervals(body.lonMask, 0, m.W);
      const full = extractClassifiedEdges(m.ctx, { kind: 'water', id: body.id }, null);
      const bbox = extractClassifiedEdges(m.ctx, { kind: 'water', id: body.id }, iv);
      expectSameEdges(full, bbox);
      expect(categoryTotals(measureClassifiedEdges(bbox, { epsRad: eps }))).toEqual(
        categoryTotals(measureClassifiedEdges(full, { epsRad: eps })),
      );
    }
    const lake = m.water.bodies.find((b) => b.role === 'lake')!;
    expect(lonIntervals(lake.lonMask, 0, m.W).length).toBe(2); // 日付変更線の両側
  });

  it('図法フィットの範囲計算（ラン版）が RGBA 版と一致する', () => {
    for (const key of [A, B, C]) {
      const id = m.img.palette.indexOf(key);
      const iv = lonIntervals(m.img.lonMask, id * LON_WORDS, m.W);
      for (const center of [
        [1, 0, 0],
        [0, 0, 1],
        [-0.6, 0.8, 0],
      ] as [number, number, number][]) {
        const ref = regionMaxAngle(m.rgba, m.W, m.H, 0, m.H, key, center);
        expect(regionMaxAngleRuns(m.runs, key, m.img.minY[id], m.img.maxY[id], iv, center)).toBe(ref);
        expect(regionMaxAngleRuns(m.runs, key, 0, m.H - 1, null, center)).toBe(ref);
      }
    }
  });

  it('生チェーンのキャッシュ：ε を変えても平滑化だけのやり直しで、毎回作り直した結果と一致', () => {
    const id = m.img.palette.indexOf(A);
    const e = extractClassifiedEdges(m.ctx, { kind: 'color', key: A, minY: m.img.minY[id], maxY: m.img.maxY[id] });
    const raw = buildGroupChains(e, null);
    for (const r of raw) {
      const coords = r.border ? r.border.coords : r.chains!.coords;
      expect(coords).toBeInstanceOf(Int32Array);
    }
    for (const epsRad of [0, 0.0005, 0.002, 0.01]) {
      expect(simplifyGroupChains(raw, e.width, e.height, epsRad)).toEqual(measureClassifiedEdges(e, { epsRad }));
    }
  });
});

// ---------------------------------------------------------------------------
// 長い成分・長いチェーン
// ---------------------------------------------------------------------------

/** N×N の陸に、幅 1px・壁 1px の四角い渦巻き状の水路（海）を掘る */
function spiralMap(N: number): { W: number; H: number; rgba: Uint8Array; cells: number } {
  const W = N;
  const H = N;
  const land = new Uint8Array(W * H).fill(1);
  let x = 1;
  let y = 1;
  land[y * W + x] = 0;
  let cells = 1;
  const dirs = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ];
  let L = N - 3;
  const lens = [L, L, L];
  for (L -= 2; L > 0; L -= 2) lens.push(L, L);
  lens.forEach((len, k) => {
    const [dx, dy] = dirs[k % 4];
    for (let s = 0; s < len; s++) {
      x += dx;
      y += dy;
      land[y * W + x] = 0;
      cells++;
    }
  });
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const c = land[i] ? A : SEA;
    rgba[i * 4] = c >> 16;
    rgba[i * 4 + 1] = (c >> 8) & 0xff;
    rgba[i * 4 + 2] = c & 0xff;
    rgba[i * 4 + 3] = 255;
  }
  return { W, H, rgba, cells };
}

/** 幅 1px の水路が行ごとに折り返すジグザグ（蛇行） */
function zigzagMap(W: number, H: number): { rgba: Uint8Array; cells: number } {
  const rgba = new Uint8Array(W * H * 4);
  let cells = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let water = false;
      if (y >= 1 && y < H - 1 && x >= 1 && x < W - 1) {
        if (y % 2 === 1) water = true;
        else {
          const k = y / 2; // 偶数行は壁。右端・左端で交互に 1 か所だけ抜く
          water = y < H - 2 && (k % 2 === 1 ? x === W - 2 : x === 1);
        }
      }
      if (water) cells++;
      const c = water ? SEA : A;
      const o = (y * W + x) * 4;
      rgba[o] = c >> 16;
      rgba[o + 1] = (c >> 8) & 0xff;
      rgba[o + 2] = c & 0xff;
      rgba[o + 3] = 255;
    }
  }
  return { rgba, cells };
}

describe('長大な成分・チェーンでもスタックオーバーフローしない（非再帰）', () => {
  const roleOf = (k: number): ColorRole => (k === SEA ? 'sea' : 'land');

  it('渦巻き状の水路（1px 幅、約 12 万画素）が 1 つの水塊になり、その岸を抽出・平滑化できる', () => {
    const { W, H, rgba, cells } = spiralMap(501);
    const img = indexImage(rgba, W, H, { runs: true });
    const runs = img.runs as ColorRuns;
    const water = labelWaterBodies(runs, roleOf);
    expect(water.bodies).toHaveLength(1);
    expect(water.bodies[0].pixelCount).toBe(cells);
    const ctx: ClassifyContext = { runs, roleOf, water, kindOf: () => 'sea', regions: null };
    const e = extractClassifiedEdges(ctx, { kind: 'water', id: 0 }, lonIntervals(water.bodies[0].lonMask, 0, W));
    // 水路の外周（1 本の閉じた輪郭）
    const chains = chainsFromEdges(e, W, H);
    expect(chains.offsets.length - 1).toBe(1);
    expect(chains.closed[0]).toBe(1);
    expect(e.count).toBe(2 * cells + 2);
    const t = categoryTotals(measureClassifiedEdges(e, { epsRad: 1e-9 }));
    expect(t.coast.edgeCount).toBe(e.count);
    expect(t.coast.lengthRad).toBeGreaterThan(0);
  });

  it('行ごとに折り返すジグザグの水路も 1 つの水塊', () => {
    const W = 2000;
    const H = 301;
    const { rgba, cells } = zigzagMap(W, H);
    const img = indexImage(rgba, W, H, { runs: true });
    const water = labelWaterBodies(img.runs!, roleOf);
    expect(water.bodies).toHaveLength(1);
    expect(water.bodies[0].pixelCount).toBe(cells);
  });

  it('200 万頂点のジグザグを球面 Douglas-Peucker で平滑化できる', () => {
    const n = 2_000_000;
    const v = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const lon = i * 1e-6;
      const lat = (i % 2 ? 1 : -1) * 1e-5;
      v[i * 3] = Math.cos(lat) * Math.cos(lon);
      v[i * 3 + 1] = Math.cos(lat) * Math.sin(lon);
      v[i * 3 + 2] = Math.sin(lat);
    }
    expect(sphericalDouglasPeucker(v, 1e-6).length).toBe(n); // 振れ幅 > ε なので全点残る
    expect(sphericalDouglasPeucker(v, 1e-4).length).toBe(2); // 振れ幅 < ε なので両端だけ
  });

  it('分割が毎回片側に偏る（深さが頂点数に比例する）チェーンでも完了する', () => {
    // 振れ幅が少しずつ減るジグザグ：弦から最も遠いのは常に区間の 2 番目の点 → 分割の深さ ≈ 頂点数
    const n = 15_000;
    const v = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const lon = i * 1e-4;
      const lat = (i % 2 ? 1 : -1) * 1e-3 * Math.pow(0.9999, i);
      v[i * 3] = Math.cos(lat) * Math.cos(lon);
      v[i * 3 + 1] = Math.cos(lat) * Math.sin(lon);
      v[i * 3 + 2] = Math.sin(lat);
    }
    expect(sphericalDouglasPeucker(v, 1e-7).length).toBe(n);
  });
});
