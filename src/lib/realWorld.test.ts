import { describe, expect, it } from 'vitest';
import { compareToRealWorld, formatRatio, JAPAN_AREA_KM2, REAL_COUNTRIES } from './realWorld';

describe('実世界サイズ比較', () => {
  it('SPEC の例の主要国がそろっている', () => {
    const names = REAL_COUNTRIES.map((c) => c.name);
    for (const n of [
      'ロシア',
      'カナダ',
      'アメリカ合衆国',
      'ブラジル',
      'オーストラリア',
      'インド',
      '日本',
      'フランス（本土）',
      'イギリス',
      'アイスランド',
    ]) {
      expect(names).toContain(n);
    }
  });

  it('日本の約 1.42 倍', () => {
    const { japan } = compareToRealWorld(JAPAN_AREA_KM2 * 1.42);
    expect(japan.ratio).toBeCloseTo(1.42, 10);
    expect(formatRatio(japan)).toBe('日本の約 1.42 倍');
  });

  it('面積が近い国を対数で近い順に選ぶ（日本は重複させない）', () => {
    const { nearest } = compareToRealWorld(380_000, 3);
    expect(nearest.map((c) => c.name)).not.toContain('日本');
    expect(nearest.map((c) => c.name)).toContain('ドイツ');
    expect(nearest.length).toBe(3);
  });

  it('小さい国は「〜分の 1」も添える', () => {
    const { japan } = compareToRealWorld(JAPAN_AREA_KM2 / 4);
    expect(formatRatio(japan)).toBe('日本の約 0.25 倍（約 4.0 分の 1）');
    expect(formatRatio({ name: 'カナダ', areaKm2: 1, ratio: 1.01 })).toBe('カナダとほぼ同じ（1.01 倍）');
  });
});
