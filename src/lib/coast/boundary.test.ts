import { describe, expect, it } from 'vitest';
import { buildSphericalPolygon } from '../geo/polygon';
import { latLonToVec3 } from '../geo/coords';
import type { ColorRole } from '../model';
import { buildColorRuns, countRunColors, keyAt, runAt, type ColorRuns } from '../raster/runs';
import { aggregateGroups, categoryTotals, extractClassifiedEdges, measureClassifiedEdges, type ClassifyContext } from './boundary';
import { labelWaterBodies, waterAt, type WaterKind } from './water';

// 文字で地図を描く： A, B = 領土 / ~ = 海 / o = 湖 / x = その他除外（未所属地）/ . = 透過
const COLORS: Record<string, number> = {
  A: 0xff0000,
  B: 0x00ff00,
  C: 0xffff00,
  '~': 0x0000ff,
  '-': 0x0000aa, // 別の色の海（同じ役割ならつながる）
  o: 0x00ffff,
  x: 0x888888,
  R: 0x111111,
  S: 0x222222,
};
const ROLES: Record<number, ColorRole> = {
  0x0000ff: 'sea',
  0x0000aa: 'sea',
  0x00ffff: 'lake',
  0x888888: 'excluded',
};
const roleOf = (k: number): ColorRole => ROLES[k] ?? 'land';

function image(rows: string[], scale = 1): ColorRuns {
  const H = rows.length * scale;
  const W = rows[0].length * scale;
  const rgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const ch = rows[Math.floor(y / scale)][Math.floor(x / scale)];
      if (ch === '.') continue;
      const k = COLORS[ch];
      const i = (y * W + x) * 4;
      rgba[i] = (k >> 16) & 255;
      rgba[i + 1] = (k >> 8) & 255;
      rgba[i + 2] = k & 255;
      rgba[i + 3] = 255;
    }
  }
  return buildColorRuns(rgba, W, H);
}

function context(runs: ColorRuns, over: Partial<ClassifyContext> = {}, kinds: Record<number, WaterKind> = {}): ClassifyContext {
  const water = labelWaterBodies(runs, roleOf);
  return {
    runs,
    roleOf,
    water,
    kindOf: (id) => kinds[id] ?? water.bodies[id].defaultKind,
    regions: null,
    ...over,
  };
}

/** 種別ごとの辺の数 */
function countByCat(e: ReturnType<typeof extractClassifiedEdges>) {
  const n = { coast: 0, lake: 0, border: 0, other: 0 };
  const names = ['coast', 'lake', 'border', 'other'] as const;
  for (let k = 0; k < e.count; k++) n[names[e.cat[k]]]++;
  return n;
}

const MAP1 = ['~~~~~~~~~~~~', '~AAAABBBB~~~', '~AAoABxxB~~~', '~AAAABBBB~~~', '~~~~~~~~~~~~', '~~~~~~~~~~~~'];

describe('色ラン表現', () => {
  it('行ごとの同色区間にまとめ、透過は -1', () => {
    const runs = image(['AA..B', '~~~~~']);
    expect(Array.from(runs.rowStart)).toEqual([0, 3, 4]);
    expect(Array.from(runs.x)).toEqual([0, 2, 4, 0]);
    expect(Array.from(runs.key)).toEqual([0xff0000, -1, 0x00ff00, 0x0000ff]);
    expect(runAt(runs, 3, 0)).toBe(1);
    expect(keyAt(runs, 4, 0)).toBe(0x00ff00);
    const counts = countRunColors(runs);
    expect(counts.get(0x0000ff)).toBe(5);
    expect(counts.get(-1)).toBe(2);
  });
});

describe('役割（role）別の境界抽出', () => {
  it('領土-海 = 海岸線、領土-湖 = 湖岸線、領土-領土 = 国境、その他除外は海岸線に混ざらない', () => {
    const runs = image(MAP1);
    const ctx = context(runs);
    const a = countByCat(extractClassifiedEdges(ctx, { kind: 'color', key: COLORS.A, minY: 1, maxY: 3 }));
    expect(a).toEqual({ coast: 11, lake: 4, border: 3, other: 0 });
    const b = countByCat(extractClassifiedEdges(ctx, { kind: 'color', key: COLORS.B, minY: 1, maxY: 3 }));
    // 未所属地（x）との 6 辺は「その他」。海岸線は海に面した 11 辺だけ
    expect(b).toEqual({ coast: 11, lake: 0, border: 3, other: 6 });
  });

  it('未所属地を「海」にしていた旧設定だと海岸線に混ざる（role 分離の効果の確認）', () => {
    const runs = image(MAP1);
    const asSea = (k: number): ColorRole => (k === COLORS.x ? 'sea' : roleOf(k));
    const water = labelWaterBodies(runs, asSea);
    const ctx: ClassifyContext = { runs, roleOf: asSea, water, kindOf: () => 'sea', regions: null };
    const b = countByCat(extractClassifiedEdges(ctx, { kind: 'color', key: COLORS.B, minY: 1, maxY: 3 }));
    expect(b.coast).toBe(17);
  });

  it('国境は隣接国ごとに分かれ、相手の色が付く', () => {
    const runs = image(['~~~~~~~', '~AABBC~', '~AABCC~', '~~~~~~~']);
    const ctx = context(runs);
    const e = extractClassifiedEdges(ctx, { kind: 'color', key: COLORS.B, minY: 1, maxY: 2 });
    const groups = measureClassifiedEdges(e, { epsRad: 1e-12 });
    const borders = groups.filter((g) => g.cat === 'border');
    const byNb = Object.fromEntries(borders.map((g) => [g.nb, g.edgeCount]));
    // B の (4,1) は右と下の 2 辺、(3,2) は右の 1 辺で C に接する
    expect(byNb).toEqual({ [COLORS.A]: 2, [COLORS.C]: 3 });
  });

  it('組み合わせごとの長さの合計が種別の合計と一致する', () => {
    const runs = image(MAP1, 4);
    const ctx = context(runs);
    const e = extractClassifiedEdges(ctx, { kind: 'color', key: COLORS.B, minY: 4, maxY: 15 });
    const groups = measureClassifiedEdges(e, { epsRad: 0.01 });
    const t = categoryTotals(groups);
    const sum = groups.reduce((s, g) => s + g.lengthRad, 0);
    expect(t.coast.lengthRad + t.lake.lengthRad + t.border.lengthRad + t.other.lengthRad).toBeCloseTo(sum, 12);
    expect(t.coast.edgeCount).toBe(11 * 4);
  });
});

describe('水塊の連結成分ラベリング', () => {
  const MAP2 = ['AAAAAAAAAAAAAAAA', '~~~AAAAAAAAAA-~~', '~~~AAAAAAAAAA~~~', 'AAAAAA~AAAAAAAAA', 'AAAAAAAAAAAAAAAA', 'AAAAAAAAAAAAAAAA'];

  it('日付変更線（左右端）をまたぐ海は 1 つの水塊になり、色が違っても役割が同じならつながる', () => {
    const runs = image(MAP2);
    const w = labelWaterBodies(runs, roleOf);
    expect(w.bodies).toHaveLength(2);
    const ocean = w.bodies[0];
    expect(ocean.pixelCount).toBe(12);
    expect(ocean.defaultKind).toBe('sea');
    expect(ocean.seedX).toBe(0);
    expect(ocean.seedY).toBe(1);
    expect(ocean.colors).toContain(0x0000aa);
    // 左端と右端の画素が同じ水塊
    expect(waterAt(runs, w, 0, 1)).toBe(waterAt(runs, w, 15, 2));
    expect(waterAt(runs, w, 13, 1)).toBe(0);
  });

  it('陸に囲まれた海色の水塊は内水面（湖候補）。分類を切り替えると海岸線になる', () => {
    const runs = image(MAP2);
    const w = labelWaterBodies(runs, roleOf);
    const pond = w.bodies[1];
    expect(pond.pixelCount).toBe(1);
    expect(pond.role).toBe('sea');
    expect(pond.defaultKind).toBe('lake');
    const subject = { kind: 'color' as const, key: COLORS.A, minY: 0, maxY: 5 };
    const before = countByCat(extractClassifiedEdges(context(runs), subject));
    expect(before.lake).toBe(4);
    const after = countByCat(extractClassifiedEdges(context(runs, {}, { 1: 'sea' }), subject));
    expect(after.lake).toBe(0);
    expect(after.coast).toBe(before.coast + 4);
  });

  it('左右端で折り返さないと 2 つに分かれてしまう配置（境界は 1 列の陸）', () => {
    const runs = image(['A~~A~~A', 'AAAAAAA']);
    const w = labelWaterBodies(runs, roleOf);
    expect(w.bodies.map((b) => b.pixelCount)).toEqual([2, 2]);
    const wrap = image(['~~AAA~~', 'AAAAAAA']);
    expect(labelWaterBodies(wrap, roleOf).bodies.map((b) => b.pixelCount)).toEqual([4]);
  });

  it('水塊を対象にすると湖岸線（総延長）と国ごとの内訳が出る', () => {
    const runs = image(MAP1);
    const ctx = context(runs);
    const lake = ctx.water!.bodies.find((b) => b.role === 'lake')!;
    const le = countByCat(extractClassifiedEdges(ctx, { kind: 'water', id: lake.id }));
    expect(le).toEqual({ coast: 0, lake: 4, border: 0, other: 0 });
    const ocean = ctx.water!.bodies[0];
    const groups = measureClassifiedEdges(extractClassifiedEdges(ctx, { kind: 'water', id: ocean.id }), { epsRad: 1e-12 });
    const byCountry = Object.fromEntries(groups.filter((g) => g.cat === 'coast').map((g) => [g.nb, g.edgeCount]));
    expect(byCountry).toEqual({ [COLORS.A]: 11, [COLORS.B]: 11 });
  });
});

describe('海域区分マップによる海域別集計', () => {
  // 左半分（x < 6）が海域 R、右半分が海域 S。陸の上は透過
  const REG = ['RRRRRRSSSSSS', 'R.....SSSSSS', 'R.....SSSSSS', 'R.....SSSSSS', 'RRRRRRSSSSSS', 'RRRRRRSSSSSS'];

  it('海岸線の各辺が接する海域の色ごとに集計され、合計は総延長と一致する', () => {
    const runs = image(MAP1);
    const ctx = context(runs, { regions: image(REG) });
    const e = extractClassifiedEdges(ctx, { kind: 'color', key: COLORS.B, minY: 1, maxY: 3 });
    const groups = measureClassifiedEdges(e, { epsRad: 1e-12 });
    const coast = groups.filter((g) => g.cat === 'coast');
    const byReg = Object.fromEntries(coast.map((g) => [g.reg, g.edgeCount]));
    expect(byReg).toEqual({ [COLORS.R]: 2, [COLORS.S]: 9 });
    const total = categoryTotals(groups).coast.lengthRad;
    expect(coast.reduce((s, g) => s + g.lengthRad, 0)).toBeCloseTo(total, 14);
    // 国境・その他には海域を付けない
    expect(groups.filter((g) => g.cat !== 'coast').every((g) => g.reg === -1)).toBe(true);
  });

  it('内訳表の集計：海域別は海岸線・湖岸線だけ、隣接相手別は種別ごと', () => {
    const runs = image(MAP1);
    const ctx = context(runs, { regions: image(REG) });
    const groups = measureClassifiedEdges(extractClassifiedEdges(ctx, { kind: 'color', key: COLORS.A, minY: 1, maxY: 3 }), {
      epsRad: 1e-12,
    });
    const byReg = aggregateGroups(groups, 'reg');
    expect(byReg.every((r) => r.cat === 'coast' || r.cat === 'lake')).toBe(true);
    // A は左半分（海域 R）にあり、湖（o）の上の海域区分は透過
    expect(byReg.map((r) => [r.cat, r.value, r.edgeCount])).toEqual([
      ['coast', COLORS.R, 11],
      ['lake', -1, 4],
    ]);
    const byNb = aggregateGroups(groups, 'nb', (c) => c !== 'lake');
    expect(byNb.map((r) => [r.cat, r.edgeCount])).toEqual([
      ['coast', 11],
      ['border', 3],
    ]);
    const total = byNb.reduce((s, r) => s + r.lengthRad, 0);
    const t = categoryTotals(groups);
    expect(total).toBeCloseTo(t.coast.lengthRad + t.border.lengthRad, 14);
  });

  it('海域区分マップの解像度が違っても比率で対応する', () => {
    const runs = image(MAP1);
    const ctx = context(runs, { regions: image(REG, 3) });
    const e = extractClassifiedEdges(ctx, { kind: 'color', key: COLORS.B, minY: 1, maxY: 3 });
    const byReg: Record<number, number> = {};
    for (let k = 0; k < e.count; k++) if (e.cat[k] === 0) byReg[e.reg[k]] = (byReg[e.reg[k]] ?? 0) + 1;
    expect(byReg).toEqual({ [COLORS.R]: 2, [COLORS.S]: 9 });
  });
});

describe('範囲指定（球面多角形）', () => {
  it('多角形の内外判定（日付変更線・極付近でも）', () => {
    const t1 = buildSphericalPolygon([
      { lat: 10, lon: 170 },
      { lat: 10, lon: -170 },
      { lat: -10, lon: -170 },
      { lat: -10, lon: 170 },
    ]).test!;
    expect(t1(latLonToVec3({ lat: 0, lon: 180 }))).toBe(true);
    expect(t1(latLonToVec3({ lat: 0, lon: 160 }))).toBe(false);
    const polar = buildSphericalPolygon([
      { lat: 80, lon: 0 },
      { lat: 80, lon: 120 },
      { lat: 80, lon: -120 },
    ]).test!;
    expect(polar(latLonToVec3({ lat: 89, lon: 45 }))).toBe(true);
    expect(polar(latLonToVec3({ lat: 70, lon: 45 }))).toBe(false);
    expect(
      buildSphericalPolygon([
        { lat: 0, lon: 0 },
        { lat: 1, lon: 1 },
      ]).test,
    ).toBeNull();
  });

  it('範囲内に中点がある辺だけを計測する', () => {
    // 1 px = 1°。国 A は x 100〜139（経度 −80°〜−40°）、y 60〜79（緯度 30°〜10°）
    const rows: string[] = [];
    for (let y = 0; y < 180; y++) {
      let r = '';
      for (let x = 0; x < 360; x++) r += x >= 100 && x < 140 && y >= 60 && y < 80 ? 'A' : '~';
      rows.push(r);
    }
    const runs = image(rows);
    const ctx = context(runs);
    const e = extractClassifiedEdges(ctx, { kind: 'color', key: COLORS.A, minY: 60, maxY: 79 });
    const polygon = [
      { lat: 40, lon: -90 },
      { lat: 40, lon: -60 },
      { lat: 0, lon: -60 },
      { lat: 0, lon: -90 },
    ];
    const all = measureClassifiedEdges(e, { epsRad: 1e-12 });
    const part = measureClassifiedEdges(e, { epsRad: 1e-12, polygon });
    expect(categoryTotals(all).coast.edgeCount).toBe(120);
    // 西の辺 20 + 上下の辺の西半分 20 + 20
    expect(categoryTotals(part).coast.edgeCount).toBe(60);
    expect(() => measureClassifiedEdges(e, { epsRad: 1e-12, polygon: polygon.slice(0, 2) })).toThrow();
  });
});
