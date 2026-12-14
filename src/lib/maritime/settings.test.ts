import { describe, expect, it } from 'vitest';
import { serializeWaters } from '../io/watersIO';
import { DEFAULT_MARITIME_SETTINGS, parseMaritime, sanitizeMaritimeSettings, serializeMaritime } from './settings';
import { buildMaritimeRows, maritimeTableText, sortMaritimeRows } from './table';
import { chord2OfAngle, angleOfChord2, estimateMaritimeMemory, gridScaleFor, normalizeDistances, planBands } from './zones';

describe('領海・EEZ の設定と見積もり', () => {
  it('距離は 領海 ≤ 接続水域 ≤ EEZ に正規化し、壊れた値は既定に戻す', () => {
    const d = normalizeDistances({ territorialNm: 30, contiguousNm: 24, contiguousOn: true, eezNm: 10, eezOn: true });
    expect(d.contiguousNm).toBe(30);
    expect(d.eezNm).toBe(30);
    const s = sanitizeMaritimeSettings({ territorialNm: 'x', opacity: 5, rockUnit: 'bad', resolution: 'full' });
    expect(s.territorialNm).toBe(12);
    expect(s.opacity).toBe(1);
    expect(s.rockUnit).toBe('km2');
    expect(s.resolution).toBe('full');
  });

  it('設定 JSON と waters.json の埋め込みを往復できる', () => {
    const settings = { ...DEFAULT_MARITIME_SETTINGS, territorialNm: 3, rockOn: true, rockThreshold: 25 };
    const bodies = { '20000x10000:12,34': { on: true, mode: 'median' as const }, bad: { on: true, mode: 'standard' as const } };
    const a = parseMaritime(serializeMaritime(settings, bodies));
    expect(a.settings.territorialNm).toBe(3);
    expect(a.settings.rockThreshold).toBe(25);
    expect(a.bodies).toEqual({ '20000x10000:12,34': { on: true, mode: 'median' } });
    const b = parseMaritime(serializeWaters({}, {}, { settings, bodies }));
    expect(b.settings.rockOn).toBe(true);
    expect(() => parseMaritime('{"format":"other"}')).toThrow();
  });

  it('標準モードは 20000×10000 を 1/2（10000×5000）、高精細は等倍', () => {
    expect(gridScaleFor(20000, 10000, 'standard')).toBe(2);
    expect(gridScaleFor(8000, 4000, 'standard')).toBe(1);
    expect(gridScaleFor(20000, 10000, 'full')).toBe(1);
    const e = estimateMaritimeMemory(20000, 10000, 'standard', 6371, 370.4);
    expect([e.gridW, e.gridH]).toEqual([10000, 5000]);
    expect(e.resultMB).toBeCloseTo(95.4, 1);
    expect(e.workMB).toBeLessThan(200);
    const f = estimateMaritimeMemory(20000, 10000, 'full', 6371, 370.4);
    expect(f.bands).toBeGreaterThan(1);
    expect(f.workMB).toBeLessThan(200);
  });

  it('バンドは全行を重複なく覆い、のりしろを持つ', () => {
    const plan = planBands(1000, 500, 20, 1000 * 100);
    let next = 0;
    for (const b of plan) {
      expect(b.cy0).toBe(next);
      expect(b.ry0).toBe(Math.max(0, b.cy0 - 20));
      expect(b.ry1).toBe(Math.min(500, b.cy1 + 20));
      next = b.cy1;
    }
    expect(next).toBe(500);
    expect(angleOfChord2(chord2OfAngle(0.1))).toBeCloseTo(0.1, 12);
  });

  it('集計表：シェア・合計と CSV / Markdown', () => {
    const R = 6371;
    const rows = buildMaritimeRows({
      owners: [1, 2],
      ownerAreas: [0.001, 0.002, 0.01, 0.002, 0, 0.02],
      totalArea: 0.1,
      highSeasArea: 0.065,
      radiusKm: R,
      keyOf: (o) => (o === 1 ? 0xff0000 : 0x00ff00),
      nameOf: (k) => (k === 0xff0000 ? '赤国' : '緑, 国'),
      landOf: () => 0.01,
    });
    expect(rows[0].share).toBeCloseTo(13, 9);
    expect(rows[1].eezIncl).toBeCloseTo(0.022 * R * R, 3);
    expect(rows[1].eezExcl).toBeCloseTo(0.02 * R * R, 3);
    const sorted = sortMaritimeRows(rows, 'eez', true, false);
    expect(sorted[0].owner).toBe(2);
    const opt = { contiguousOn: true, eezIncl: false, highSeasKm2: 1, highSeasPct: 65, totalKm2: 2 };
    const csv = maritimeTableText(sorted, 'csv', opt);
    expect(csv.split('\n')[0]).toContain('接続水域');
    expect(csv).toContain('"緑, 国"');
    expect(csv).toContain('公海');
    const md = maritimeTableText(sorted, 'markdown', { ...opt, contiguousOn: false });
    expect(md.split('\n')[0]).not.toContain('接続水域');
    expect(md.split('\n')[1]).toMatch(/^\| --- \| --- \| ---: /);
  });
});
