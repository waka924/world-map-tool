import { describe, expect, it } from 'vitest';
import { labelWaterBodies } from '../coast/water';
import { labelLandMasses } from '../land/landLabels';
import type { ColorRole } from '../model';
import { buildColorRuns } from '../raster/runs';
import { renderSampleIndex, renderSampleRgba, SAMPLE_COLORS, SAMPLE_HEIGHT, SAMPLE_WIDTH } from './sampleMap';

const W = SAMPLE_WIDTH;
const H = SAMPLE_HEIGHT;
const index = renderSampleIndex(W, H);
const runs = buildColorRuns(renderSampleRgba(W, H), W, H);
const keyOf = (hex: string) => parseInt(hex.slice(1), 16);
const roles = new Map<number, ColorRole>(SAMPLE_COLORS.map((c) => [keyOf(c.hex), c.role]));
const roleOf = (k: number): ColorRole => roles.get(k) ?? 'land';

describe('サンプル地図（プログラム生成）', () => {
  it('毎回同じ画像になり、すべての色が使われる（色はすべて別）', () => {
    expect(renderSampleIndex(W, H)).toEqual(index);
    const counts = new Array(SAMPLE_COLORS.length).fill(0);
    for (const v of index) counts[v]++;
    counts.forEach((n, i) => expect(n, SAMPLE_COLORS[i].name).toBeGreaterThan(20));
    expect(new Set(SAMPLE_COLORS.map((c) => c.hex)).size).toBe(SAMPLE_COLORS.length);
    // 海がいちばん広い
    expect(counts[0]).toBe(Math.max(...counts));
  });

  it('内陸湖は外洋とつながらない別の水塊（湖）になる', () => {
    const water = labelWaterBodies(runs, roleOf);
    const lakes = water.bodies.filter((b) => b.role === 'lake');
    const seas = water.bodies.filter((b) => b.role === 'sea');
    expect(lakes.length).toBeGreaterThanOrEqual(1);
    expect(seas.length).toBeGreaterThanOrEqual(1);
    // 湖は海の色を含まない
    for (const l of lakes) expect(l.colors).not.toContain(keyOf(SAMPLE_COLORS[0].hex));
  });

  it('大陸（国境をまたぐ）・日付変更線をまたぐ陸塊・南極点の陸塊・島・湖中島がある', () => {
    const water = labelWaterBodies(runs, roleOf);
    const land = labelLandMasses(runs, (k) => roleOf(k) === 'land', water.runComp);
    expect(land.count).toBeGreaterThanOrEqual(8);
    // 最大の陸塊は複数の国からなる
    expect(land.colorStart[1] - land.colorStart[0]).toBeGreaterThanOrEqual(3);
    // 日付変更線をまたぐ（外接矩形が右端から左端へ回り込む）
    let wraps = false;
    let pole = false;
    let lakeIsland = false;
    for (let i = 0; i < land.count; i++) {
      if (land.bx0[i] + land.bw[i] > W && land.bw[i] < W) wraps = true;
      if (land.maxY[i] === H - 1) pole = true;
      const ws = Array.from(land.waterIds.slice(land.waterStart[i], land.waterStart[i + 1]));
      if (ws.length > 0 && ws.every((b) => water.bodies[b].role === 'lake')) lakeIsland = true;
    }
    expect(wraps).toBe(true);
    expect(pole).toBe(true);
    expect(lakeIsland).toBe(true);
  });

  it('解像度を変えても同じ世界（縮小版の色はおおむね一致）', () => {
    const small = renderSampleIndex(W / 4, H / 4);
    let same = 0;
    for (let y = 0; y < H / 4; y++)
      for (let x = 0; x < W / 4; x++) if (small[y * (W / 4) + x] === index[(y * 4 + 2) * W + x * 4 + 2]) same++;
    expect(same / small.length).toBeGreaterThan(0.95);
  });
});
