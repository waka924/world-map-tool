import { describe, expect, it } from 'vitest';
import { labelWaterBodies, waterSeedKey } from '../coast/water';
import { pixelRowAreaTable } from '../geo/area';
import type { ColorRole } from '../model';
import { buildColorRuns } from '../raster/runs';
import { compareWaterToRealWorld } from '../realWorld';
import { buildWaterMask, circularSpan, maskHas } from './waterMask';
import { buildWaterRows, filterWaterRows, setWaterMetaEntry, waterKind, waterName, waterTable, type WaterMeta } from './waterTable';

const LAND = 0x228b22;
const SEA = 0x1e90ff;
const LAKE = 0x40e0d0;
const W = 40;
const H = 20;
const R = 6371;

/**
 * 外洋：上下の帯（0〜3 行・16〜19 行）と x = 20 の縦の水路でつながる 1 つの海。
 * 湖 K：x 5〜8・y 7〜10（16 px）。内水面：海の色だが陸に囲まれた x 12〜14・y 8〜9（6 px）。
 * 日付変更線をまたぐ湖：x 38, 39, 0, 1・y 6〜7（8 px）。
 */
function makeMap() {
  const key = new Int32Array(W * H).fill(LAND);
  const set = (x0: number, x1: number, y0: number, y1: number, k: number) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) key[y * W + x] = k;
  };
  set(0, W - 1, 0, 3, SEA);
  set(0, W - 1, 16, 19, SEA);
  set(20, 20, 0, 19, SEA);
  set(5, 8, 7, 10, LAKE);
  set(12, 14, 8, 9, SEA);
  set(38, 39, 6, 7, LAKE);
  set(0, 1, 6, 7, LAKE);
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    rgba[i * 4] = (key[i] >> 16) & 255;
    rgba[i * 4 + 1] = (key[i] >> 8) & 255;
    rgba[i * 4 + 2] = key[i] & 255;
    rgba[i * 4 + 3] = 255;
  }
  const runs = buildColorRuns(rgba, W, H);
  const roleOf = (k: number): ColorRole => (k === SEA ? 'sea' : k === LAKE ? 'lake' : 'land');
  const labels = labelWaterBodies(runs, roleOf);
  const bodies = labels.bodies.map((b) => ({ ...b, seedKey: waterSeedKey(W, H, b) }));
  return { key, runs, labels, bodies };
}

describe('水域（連結成分）ごとの面積集計', () => {
  const { key, bodies } = makeMap();
  const rowArea = pixelRowAreaTable(W, H, 1);

  it('連結成分ごとの面積は、その水塊の画素の球面面積の和に一致する（日付変更線をまたぐ湖も 1 つ）', () => {
    expect(bodies).toHaveLength(4);
    const { rows, totals } = buildWaterRows(bodies, {}, R);
    // 面積の大きい順
    for (let i = 1; i < rows.length; i++) expect(rows[i - 1].areaKm2).toBeGreaterThanOrEqual(rows[i].areaKm2);
    expect(rows.map((r) => r.pixelCount).sort((a, b) => a - b)).toEqual([6, 8, 16, (4 + 4) * W + 12]);

    let waterKm2 = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (key[y * W + x] !== LAND) waterKm2 += rowArea[y] * R * R;
    expect(totals.areaKm2).toBeCloseTo(waterKm2, 6);
    expect(rows.reduce((s, r) => s + r.areaKm2, 0)).toBeCloseTo(waterKm2, 6);
    expect(rows.reduce((s, r) => s + r.waterPct, 0)).toBeCloseTo(100, 9);
    expect(totals.worldAreaKm2).toBeCloseTo(4 * Math.PI * R * R, 3);
    expect(rows[0].worldPct).toBeCloseTo((rows[0].areaKm2 / totals.worldAreaKm2) * 100, 9);

    // 日付変更線をまたぐ湖（8 px）は 2 つに割れない
    const wrap = rows.find((r) => r.pixelCount === 8)!;
    let wrapKm2 = 0;
    for (const y of [6, 7]) wrapKm2 += 4 * rowArea[y] * R * R;
    expect(wrap.areaKm2).toBeCloseTo(wrapKm2, 6);
  });

  it('種別：最大の海の水塊が外洋、陸に囲まれた海の色は湖・内水面', () => {
    const { rows, totals } = buildWaterRows(bodies, {}, R);
    expect(rows[0].kind).toBe('sea');
    expect(rows[0].name).toBe('外洋');
    expect(rows.slice(1).every((r) => r.kind === 'lake')).toBe(true);
    expect(totals.seaKm2 + totals.lakeKm2).toBeCloseTo(totals.areaKm2, 6);
  });

  it('面積の下限・検索・種別でフィルタし、選択中の水塊は条件に合わなくても残す', () => {
    const { rows } = buildWaterRows(bodies, {}, R);
    const lakeK = rows.find((r) => r.pixelCount === 16)!;
    const min = lakeK.areaKm2 - 1;
    const big = filterWaterRows(rows, { minKm2: min });
    expect(big.every((r) => r.areaKm2 >= min)).toBe(true);
    expect(big.some((r) => r.pixelCount === 6)).toBe(false);
    expect(filterWaterRows(rows, { minKm2: 1e12 })).toHaveLength(0);
    expect(filterWaterRows(rows, { minKm2: 1e12, keepId: lakeK.id }).map((r) => r.id)).toEqual([lakeK.id]);
    expect(filterWaterRows(rows, { kind: 'sea' })).toHaveLength(1);
    expect(filterWaterRows(rows, { query: '外洋' })).toHaveLength(1);
    expect(filterWaterRows(rows, { query: `#${lakeK.id + 1}` }).some((r) => r.id === lakeK.id)).toBe(true);
  });

  it('水塊名は waterMeta で各タブと同期する（名前を付ける・消す・種別を変える）', () => {
    const lakeBody = bodies.find((b) => b.pixelCount === 16)!;
    let meta: WaterMeta = {};
    meta = setWaterMetaEntry(meta, lakeBody.seedKey, { name: 'ミラ湖' });
    // 面積タブの一覧と、海岸線・領海タブが使う名前（waterName）が同じ
    const { rows } = buildWaterRows(bodies, meta, R);
    const row = rows.find((r) => r.id === lakeBody.id)!;
    expect(row.name).toBe('ミラ湖');
    expect(row.named).toBe(true);
    expect(waterName(lakeBody, meta)).toBe('ミラ湖');
    // 種別の切り替えも共有
    meta = setWaterMetaEntry(meta, lakeBody.seedKey, { kind: 'sea' });
    expect(waterKind(lakeBody, meta)).toBe('sea');
    expect(buildWaterRows(bodies, meta, R).rows.find((r) => r.id === lakeBody.id)!.kind).toBe('sea');
    // 名前を消して種別も既定に戻すとエントリーごと消える
    meta = setWaterMetaEntry(meta, lakeBody.seedKey, { name: '', kind: undefined });
    expect(meta[lakeBody.seedKey]).toBeUndefined();
    expect(waterName(lakeBody, meta)).toMatch(/^水域 #\d+$/);
  });

  it('実在の海・湖・国とのサイズ比較', () => {
    const med = compareWaterToRealWorld(2_500_000);
    expect(med.waters.map((c) => c.name)).toContain('地中海');
    expect(med.biwa).not.toBeNull();
    expect(med.biwa!.ratio).toBeCloseTo(2_500_000 / 669, 6);
    expect(med.countries.length).toBeGreaterThan(0);
    expect(med.japan.ratio).toBeCloseTo(2_500_000 / 377_975, 6);
    const caspian = compareWaterToRealWorld(371_000);
    expect(caspian.waters.map((c) => c.name)).toContain('カスピ海');
    // 琵琶湖とほぼ同じなら、近い水域に琵琶湖が入り、別枠の琵琶湖比較は出さない
    const biwa = compareWaterToRealWorld(670);
    expect(biwa.waters.map((c) => c.name)).toContain('琵琶湖');
    expect(biwa.biwa).toBeNull();
    expect(compareWaterToRealWorld(0).waters).toHaveLength(0);
  });

  it('CSV / TSV / Markdown に書き出せる', () => {
    let meta: WaterMeta = {};
    const lakeBody = bodies.find((b) => b.pixelCount === 16)!;
    meta = setWaterMetaEntry(meta, lakeBody.seedKey, { name: '湖, "北"' });
    const { rows } = buildWaterRows(bodies, meta, R);
    const csv = waterTable(rows, 'csv').trim().split('\r\n');
    expect(csv[0]).toBe('番号,名前,種別,面積(km²),ピクセル数,世界比(%),全水域比(%)');
    expect(csv).toHaveLength(rows.length + 1);
    expect(csv.some((l) => l.includes('"湖, ""北"""'))).toBe(true);
    const tsv = waterTable(rows, 'tsv').trim().split('\n');
    expect(tsv[0].split('\t')).toHaveLength(7);
    const md = waterTable(rows, 'markdown').trim().split('\n');
    expect(md[1]).toBe('| --- | --- | --- | ---: | ---: | ---: | ---: |');
    expect(md).toHaveLength(rows.length + 2);
  });
});

describe('水塊のマスク（選択ハイライト用）', () => {
  const { runs, labels, bodies } = makeMap();

  it('日付変更線をまたぐ湖は巡回した外接矩形で、その水塊の画素だけが立つ', () => {
    const b = bodies.find((x) => x.pixelCount === 8)!;
    const m = buildWaterMask(runs, labels.runComp, b.id, b.minY, b.maxY);
    expect({ x0: m.x0, w: m.w, y0: m.y0, h: m.h, byteW: m.byteW, px: m.pixelCount }).toEqual({
      x0: 38,
      w: 4,
      y0: 6,
      h: 2,
      byteW: 1,
      px: 8,
    });
    for (const [x, y] of [
      [38, 6],
      [39, 7],
      [0, 6],
      [1, 7],
    ])
      expect(maskHas(m, x, y, W)).toBe(true);
    for (const [x, y] of [
      [2, 6],
      [37, 7],
      [0, 5],
      [20, 6],
    ])
      expect(maskHas(m, x, y, W)).toBe(false);
  });

  it('同じ色のほかの水塊（陸に囲まれた海）は外洋のマスクに入らない', () => {
    const sea = bodies[0];
    const m = buildWaterMask(runs, labels.runComp, sea.id, sea.minY, sea.maxY);
    expect(m.w).toBe(W);
    expect(m.pixelCount).toBe(sea.pixelCount);
    expect(maskHas(m, 20, 10, W)).toBe(true);
    expect(maskHas(m, 13, 8, W)).toBe(false); // 内水面（海の色）
    expect(maskHas(m, 6, 8, W)).toBe(false); // 湖
    let n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (maskHas(m, x, y, W)) n++;
    expect(n).toBe(sea.pixelCount);
  });

  it('巡回区間：空いている最長の区間を外す', () => {
    // 占有 2, 3, 7：最長の空き 4〜6 を外し、7 から右へ巡回して 7, 0, 1, 2, 3
    expect(circularSpan([0, 0, 1, 1, 0, 0, 0, 1])).toEqual({ x0: 7, w: 5 });
    expect(circularSpan([1, 1, 1, 1])).toEqual({ x0: 0, w: 4 });
    expect(circularSpan([0, 0, 0])).toEqual({ x0: 0, w: 0 });
    expect(circularSpan([0, 1, 0, 0])).toEqual({ x0: 1, w: 1 });
  });
});
