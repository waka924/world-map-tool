import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyHover,
  applySelect,
  decideSelect,
  highlightColorKey,
  highlightTarget,
  isSelectionLocked,
  NO_SELECTION,
  selectionTarget,
  type SelectionSlice,
} from './selection';
import { DEFAULT_HIGHLIGHT_COLOR, hexToUnitRgb, HIGHLIGHT_PRESETS, sanitizeHighlightColor, sanitizeHighlightOpacity } from './highlight';

const RED = 0xff0000;
const BLUE = 0x0000ff;

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

describe('選択ロック（純関数）', () => {
  const selectedRed: SelectionSlice = { ...NO_SELECTION, selectedKey: RED };

  it('何も選んでいなければ選択でき、選択中はロックされる', () => {
    expect(isSelectionLocked(NO_SELECTION)).toBe(false);
    const r = applySelect(NO_SELECTION, { kind: 'color', key: RED });
    expect(r.outcome).toBe('selected');
    expect(r.next).toEqual({
      selectedKey: RED,
      selectedWaterId: null,
      selectedWaterSeed: null,
      selectedLandId: null,
      selectedLandSeed: null,
      hoverRowKey: null,
    });
    expect(isSelectionLocked(r.next!)).toBe(true);
  });

  it('選択中は別の国のクリックで切り替わらず、同じ国の再クリックでも解除されない', () => {
    expect(decideSelect(selectedRed, { kind: 'color', key: BLUE })).toBe('blocked');
    expect(applySelect(selectedRed, { kind: 'color', key: BLUE }).next).toBeNull();
    expect(decideSelect(selectedRed, { kind: 'color', key: RED })).toBe('same');
    expect(applySelect(selectedRed, { kind: 'color', key: RED }).next).toBeNull();
    // 水塊のクリックでも切り替わらない
    expect(decideSelect(selectedRed, { kind: 'water', id: 3, seedKey: 's3' })).toBe('blocked');
  });

  it('選択中は一覧のホバーでハイライト対象が変わらない（ホバーも記録しない）', () => {
    const hovered = applyHover(selectedRed, BLUE);
    expect(hovered.hoverRowKey).toBeNull();
    expect(highlightTarget(hovered)).toEqual({ kind: 'color', key: RED });
    expect(highlightColorKey(hovered)).toBe(RED);
    // ホバーが残っていても選択が優先
    expect(highlightColorKey({ ...selectedRed, hoverRowKey: BLUE })).toBe(RED);
  });

  it('何も選んでいないときだけホバーで地図をハイライトする', () => {
    const h = applyHover(NO_SELECTION, BLUE);
    expect(h.hoverRowKey).toBe(BLUE);
    expect(highlightColorKey(h)).toBe(BLUE);
    expect(selectionTarget(h)).toBeNull();
  });

  it('水塊を選択中は色のハイライトを出さず、同じ水塊は same（番号が変わっても目印で判定）', () => {
    const w: SelectionSlice = { ...NO_SELECTION, selectedWaterId: 2, selectedWaterSeed: 'seedA' };
    expect(highlightTarget(w)).toEqual({ kind: 'water', id: 2 });
    expect(highlightColorKey(w)).toBeNull();
    expect(decideSelect(w, { kind: 'water', id: 5, seedKey: 'seedA' })).toBe('same');
    expect(decideSelect(w, { kind: 'water', id: 5, seedKey: 'seedB' })).toBe('blocked');
    expect(decideSelect(w, { kind: 'color', key: RED })).toBe('blocked');
  });
});

describe('選択ロック（ストア）', () => {
  let useAppStore: typeof import('../store/appStore').useAppStore;

  beforeAll(async () => {
    vi.stubGlobal('localStorage', memoryStorage());
    ({ useAppStore } = await import('../store/appStore'));
  });

  beforeEach(() => {
    useAppStore.getState().clearSelection();
  });

  it('別国クリック・同国再クリック・リストホバーでは選択もハイライトも変わらず、解除でだけ null になる', () => {
    const st = () => useAppStore.getState();
    expect(st().selectColor(RED)).toBe('selected');
    expect(st().selectedKey).toBe(RED);

    // 別の国（地図・一覧のクリック）
    expect(st().selectColor(BLUE, { focus: true })).toBe('blocked');
    expect(st().selectedKey).toBe(RED);
    // 同じ国の再クリック（解除されない）
    expect(st().selectColor(RED, { focus: true })).toBe('same');
    expect(st().selectedKey).toBe(RED);
    // 一覧のホバー
    st().setHoverRow(BLUE);
    expect(st().hoverRowKey).toBeNull();
    expect(highlightColorKey(st())).toBe(RED);
    // 水塊のクリック
    expect(st().trySelectWater(0, 'seed0')).toBe('blocked');
    expect(st().selectedWaterId).toBeNull();
    expect(st().selectedKey).toBe(RED);

    // 明示的な解除だけで null になる
    st().clearSelection();
    expect(st().selectedKey).toBeNull();
    expect(st().selectedWaterId).toBeNull();
    expect(highlightColorKey(st())).toBeNull();

    // 解除後は選べる
    expect(st().selectColor(BLUE)).toBe('selected');
    expect(st().selectedKey).toBe(BLUE);
  });

  it('水塊の選択も同じくロックされ、解除でだけ外れる', () => {
    const st = () => useAppStore.getState();
    expect(st().trySelectWater(4, 'seed4')).toBe('selected');
    expect(st().selectedWaterId).toBe(4);
    expect(st().selectedKey).toBeNull();
    expect(st().selectColor(RED)).toBe('blocked');
    expect(st().trySelectWater(1, 'seed1')).toBe('blocked');
    expect(st().trySelectWater(4, 'seed4')).toBe('same');
    st().setHoverRow(RED);
    expect(highlightTarget(st())).toEqual({ kind: 'water', id: 4 });
    st().clearSelection();
    expect(selectionTarget(st())).toBeNull();
  });

  it('ハイライトの色・不透明度は設定に入り、保存されたおかしな値は既定に戻す', () => {
    const st = useAppStore.getState();
    expect(st.settings.highlightColor).toBe(DEFAULT_HIGHLIGHT_COLOR);
    st.updateSettings({ highlightColor: '#FFEE00', highlightOpacity: 0.6 });
    const saved = JSON.parse(localStorage.getItem('fictional-map-tool:v1')!);
    expect(saved.state.settings.highlightColor).toBe('#FFEE00');
    expect(saved.state.settings.highlightOpacity).toBe(0.6);
    expect(sanitizeHighlightColor('red')).toBe(DEFAULT_HIGHLIGHT_COLOR);
    expect(sanitizeHighlightColor('#00f0ff')).toBe('#00F0FF');
    expect(sanitizeHighlightOpacity(5)).toBeLessThanOrEqual(0.85);
    expect(sanitizeHighlightOpacity('x')).toBeCloseTo(0.45);
    expect(HIGHLIGHT_PRESETS.map((p) => p.hex)).toEqual(expect.arrayContaining(['#FF2E93', '#FFEE00', '#00F0FF', '#39FF14']));
    expect(hexToUnitRgb('#FF2E93')).toEqual([1, 46 / 255, 147 / 255]);
  });
});
