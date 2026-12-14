import { describe, expect, it } from 'vitest';
import {
  formatLatTenths,
  formatLonTenths,
  gridValues,
  labelDecimals,
  labelStride,
  limitLineCount,
  lonGridValues,
  MIN_LINE_SPACING_PX,
  rangeFromSamples,
  resolveGridStep,
  visibleRange2D,
} from './grid';

describe('0.1° グリッドのラベル（浮動小数点誤差なし）', () => {
  it('0.1° 間隔の線位置は整数で、ラベルは小数第 1 位まで', () => {
    const vals = gridValues(50.05, 50.45, 1, -900, 900);
    expect(vals).toEqual([501, 502, 503, 504]);
    const dec = labelDecimals(1);
    expect(vals.map((v) => formatLatTenths(v, dec))).toEqual(['50.1°N', '50.2°N', '50.3°N', '50.4°N']);
    expect(formatLonTenths(1354, true)).toBe('135.4°E');
    expect(formatLonTenths(-1354, true)).toBe('135.4°W');
    expect(formatLatTenths(-3, true)).toBe('0.3°S');
  });

  it('浮動小数点で足し上げると誤差が出る範囲でも、ラベルに余計な桁が出ない', () => {
    // 0.1 を足し続けると 50.10000000000001 などになる範囲
    const vals = gridValues(-90, 90, 1, -900, 900);
    expect(vals.length).toBe(1801);
    for (const v of vals) {
      const lat = formatLatTenths(v, true);
      expect(lat).toMatch(/^(\d{1,2}\.\d°[NS]|0\.0°)$/);
    }
    const lons = lonGridValues(-180, 360, 1);
    expect(lons.length).toBe(3600);
    for (const v of lons) expect(formatLonTenths(v, true)).toMatch(/^(\d{1,3}\.\d°[EW]|0\.0°|180\.0°)$/);
  });

  it('1° 以上の間隔では整数で表示し、0° と 180° は方位記号なし', () => {
    expect(labelDecimals(10)).toBe(false);
    expect(formatLatTenths(500, false)).toBe('50°N');
    expect(formatLonTenths(0, false)).toBe('0°');
    expect(formatLonTenths(1800, false)).toBe('180°');
    expect(formatLonTenths(-1800, false)).toBe('180°');
    expect(formatLatTenths(0, true)).toBe('0.0°');
  });
});

describe('ビューポート範囲の制限', () => {
  it('2D 地図：見えている範囲の線だけを作る', () => {
    // 20000×10000 の地図を 1000% で拡大し、画面 800×500 に (経度 0 付近) を表示
    const view = { scale: 10, ox: -10000 * 10 + 400, oy: -5000 * 10 + 250 };
    const r = visibleRange2D(view, 800, 500, 20000, 10000);
    expect(r.lonSpan).toBeCloseTo((800 / 10) * (360 / 20000), 9);
    const lats = gridValues(r.latMin, r.latMax, 1, -900, 900);
    const lons = lonGridValues(r.lonStart, r.lonSpan, 1);
    // 全球 0.1° なら 1801 + 3600 本だが、見えている分（経度 1.44°・緯度 0.9°）だけ
    expect(lons.length).toBe(15); // -0.7°〜0.7°
    expect(lats.length).toBe(9);
    for (const v of lons) expect(Math.abs(v)).toBeLessThanOrEqual(8);
    for (const v of lats) expect(Math.abs(v)).toBeLessThanOrEqual(5);
  });

  it('日付変更線をまたぐ範囲の経線は (-180, 180] に正規化され、重複しない', () => {
    const lons = lonGridValues(179.75, 0.5, 1);
    expect(lons).toEqual([1798, 1799, 1800, -1799, -1798]);
    expect(lons.map((v) => formatLonTenths(v, true))).toEqual(['179.8°E', '179.9°E', '180.0°', '179.9°W', '179.8°W']);
  });

  it('図法ビューの標本点から範囲を見積もる（極が見えれば全経度）', () => {
    const cols = 3;
    const samples = [
      { lat: 10, lon: 170 },
      { lat: 10, lon: 180 },
      { lat: 10, lon: -170 },
      { lat: 0, lon: 170 },
      { lat: 0, lon: 180 },
      { lat: 0, lon: -170 },
    ];
    const r = rangeFromSamples(samples, cols, { northPoleVisible: false, southPoleVisible: false, marginDeg: 0 })!;
    // 経度は 170°E〜170°W（20°）＋ 標本間隔 10° の余裕
    expect(r.lonSpan).toBeCloseTo(40, 9);
    expect(r.lonStart).toBeCloseTo(160, 9);
    expect(r.latMin).toBeCloseTo(-10, 9);
    expect(r.latMax).toBeCloseTo(20, 9);
    const polar = rangeFromSamples(samples, cols, { northPoleVisible: true, southPoleVisible: false, marginDeg: 0 })!;
    expect(polar.lonSpan).toBe(360);
    expect(polar.latMax).toBe(90);
  });
});

describe('密度ガード（隣接線 12px 未満は間引く）', () => {
  it('手動 0.1° で引きすぎたら、0.1° の倍数の段へ間引き、ズームすると戻る', () => {
    // 1° = 20px → 0.1° = 2px（詰まりすぎ）
    const a = resolveGridStep(0.1, 20);
    expect(a.thinned).toBe(true);
    expect(a.requestedTenths).toBe(1);
    expect(a.stepTenths % 1).toBe(0);
    expect((a.stepTenths / 10) * 20).toBeGreaterThanOrEqual(MIN_LINE_SPACING_PX);
    expect(a.stepTenths).toBe(10); // 0.2° = 4px, 0.5° = 10px は不足、1° = 20px
    // 1° = 200px → 0.1° = 20px なら間引かない
    expect(resolveGridStep(0.1, 200)).toEqual({ stepTenths: 1, requestedTenths: 1, thinned: false });
  });

  it('間引き後の線は常に指定間隔の線の一部（0.2° → 1°、15° → 30°）', () => {
    const b = resolveGridStep(0.2, 15); // 0.2° = 3px, 1° = 15px
    expect(b.stepTenths).toBe(10);
    expect(b.stepTenths % 2).toBe(0);
    const c = resolveGridStep(15, 0.5); // 15° = 7.5px → 30° = 15px
    expect(c.stepTenths).toBe(300);
  });

  it('自動モードはズームに応じて 30° から 0.1° まで段階的に細かくなる', () => {
    const steps = [0.5, 2, 5, 12, 40, 120, 300, 600, 1000].map((p) => resolveGridStep('auto', p).stepTenths);
    expect(steps[0]).toBe(300);
    expect(steps[steps.length - 1]).toBe(1);
    for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeLessThanOrEqual(steps[i - 1]);
    expect(resolveGridStep('auto', 1).thinned).toBe(false);
  });

  it('極付近で経線が集中するときは本数の上限まで粗くする', () => {
    // 全周 3600 本（0.1°）を 200 本以内に
    const step = limitLineCount(3600, 1, 200);
    expect(3600 / step + 1).toBeLessThanOrEqual(200);
    expect(step % 1).toBe(0);
    expect(limitLineCount(50, 1, 200)).toBe(1);
  });

  it('ラベルは重ならない間隔おきに付ける', () => {
    expect(labelStride(60, 48)).toBe(1);
    expect(labelStride(12, 48)).toBe(5);
    expect(labelStride(30, 48)).toBe(2);
  });
});
