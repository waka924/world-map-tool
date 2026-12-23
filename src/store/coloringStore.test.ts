import { describe, expect, it } from 'vitest';
import { appModeFromSearch, withAppMode } from './appModeStore';
import { activeKind, colorOfSlot, DEFAULT_LINE_PARAMS, DEFAULT_PREFS, sanitizePrefs } from './coloringStore';

describe('アプリのモード（?tool=）', () => {
  it('既定は球面計測。?tool=coloring のときだけ塗り分けを開く', () => {
    expect(appModeFromSearch('')).toBe('sphere');
    expect(appModeFromSearch('?map=sample')).toBe('sphere');
    expect(appModeFromSearch('?tool=other')).toBe('sphere');
    expect(appModeFromSearch('?map=sample&tool=coloring')).toBe('coloring');
  });

  it('切り替えても、ほかのパラメータとハッシュを残す', () => {
    const on = withAppMode('https://example.com/app/?map=sample#x', 'coloring');
    expect(on).toBe('https://example.com/app/?map=sample&tool=coloring#x');
    expect(withAppMode(on, 'sphere')).toBe('https://example.com/app/?map=sample#x');
    expect(withAppMode('https://example.com/app/', 'sphere')).toBe('https://example.com/app/');
  });
});

describe('塗り分けの設定', () => {
  it('壊れた保存値は既定に戻し、正しい値は残す', () => {
    expect(sanitizePrefs(undefined)).toEqual(DEFAULT_PREFS);
    expect(
      sanitizePrefs({ target: 9, themeId: 'x', spread: 99, fillOpacity: 'a', exportMode: 'zip', custom: { pastel: { 0: 'red' } } }),
    ).toEqual({
      ...DEFAULT_PREFS,
      spread: 3,
    });
    const ok = {
      ...DEFAULT_PREFS,
      target: 5,
      themeId: 'okabe',
      custom: { okabe: { 1: '#ABCDEF' } },
      spread: 2,
      exportMode: 'unique' as const,
    };
    expect(sanitizePrefs(JSON.parse(JSON.stringify(ok)))).toEqual(ok);
    expect(colorOfSlot(ok, 1)).toBe('#ABCDEF');
    expect(colorOfSlot(ok, 0)).toBe('#E69F00');
  });

  it('白地図の種類は、手動の指定が自動の判定より優先', () => {
    const image = { autoKind: 'luma' } as never;
    expect(activeKind({ image, lines: DEFAULT_LINE_PARAMS })).toBe('luma');
    expect(activeKind({ image, lines: { ...DEFAULT_LINE_PARAMS, kind: 'alpha' } })).toBe('alpha');
  });
});
