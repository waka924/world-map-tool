import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clampPanelPos, DEFAULT_FLOATING_PANEL, dragPanelPos, PANEL_MARGIN, sanitizeFloatingPanel } from './floatingPanel';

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

const panel = { w: 256, h: 240 };
const box = { w: 1000, h: 700 };

describe('図法パネルの位置クランプ', () => {
  it('地図の内側に収まる位置はそのまま', () => {
    expect(clampPanelPos({ right: 12, top: 12 }, panel, box)).toEqual({ right: 12, top: 12 });
    expect(clampPanelPos({ right: 300, top: 200 }, panel, box)).toEqual({ right: 300, top: 200 });
  });

  it('はみ出す位置は内側に詰める（左・下・右・上）', () => {
    // 左へはみ出す：right の上限は 地図幅 − パネル幅 − 余白
    expect(clampPanelPos({ right: 5000, top: 12 }, panel, box).right).toBe(box.w - panel.w - PANEL_MARGIN);
    // 下へはみ出す
    expect(clampPanelPos({ right: 12, top: 5000 }, panel, box).top).toBe(box.h - panel.h - PANEL_MARGIN);
    // 右・上へはみ出す（負の値）
    expect(clampPanelPos({ right: -40, top: -40 }, panel, box)).toEqual({ right: PANEL_MARGIN, top: PANEL_MARGIN });
  });

  it('地図がパネルより小さいときは右上に寄せる。有限でない値は既定位置', () => {
    expect(clampPanelPos({ right: 200, top: 200 }, panel, { w: 200, h: 100 })).toEqual({ right: PANEL_MARGIN, top: PANEL_MARGIN });
    expect(clampPanelPos({ right: NaN, top: Infinity }, panel, box)).toEqual({
      right: DEFAULT_FLOATING_PANEL.right,
      top: DEFAULT_FLOATING_PANEL.top,
    });
  });

  it('ドラッグ：右へ動かすと right が減り、下へ動かすと top が増える（クランプ込み）', () => {
    const start = { right: 100, top: 50 };
    expect(dragPanelPos(start, -200, 30, panel, box)).toEqual({ right: 300, top: 80 });
    expect(dragPanelPos(start, 500, -500, panel, box)).toEqual({ right: PANEL_MARGIN, top: PANEL_MARGIN });
    expect(dragPanelPos(start, -5000, 5000, panel, box)).toEqual({
      right: box.w - panel.w - PANEL_MARGIN,
      top: box.h - panel.h - PANEL_MARGIN,
    });
  });

  it('既定の位置は地図中央を避けた右上寄り・展開', () => {
    expect(DEFAULT_FLOATING_PANEL.collapsed).toBe(false);
    expect(DEFAULT_FLOATING_PANEL.right).toBeLessThan(40);
    expect(DEFAULT_FLOATING_PANEL.top).toBeLessThan(40);
  });
});

describe('図法パネルの折りたたみ状態の永続化', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('保存された値を読み込み、使えない値は既定に戻す', () => {
    expect(sanitizeFloatingPanel({ collapsed: true, right: 40, top: 70 })).toEqual({ collapsed: true, right: 40, top: 70 });
    expect(sanitizeFloatingPanel({ collapsed: 'yes', right: -1, top: 'x' })).toEqual(DEFAULT_FLOATING_PANEL);
    expect(sanitizeFloatingPanel(null)).toEqual(DEFAULT_FLOATING_PANEL);
    expect(sanitizeFloatingPanel({ right: Number.POSITIVE_INFINITY })).toEqual(DEFAULT_FLOATING_PANEL);
  });

  it('縮小／展開と位置を localStorage に保存し、読み込み直すと復元される', async () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    const a = await import('../../store/uiStore');
    expect(a.useUiStore.getState().projHud).toEqual(DEFAULT_FLOATING_PANEL);
    a.useUiStore.getState().setProjHudCollapsed(true);
    a.useUiStore.getState().setProjHudPos({ right: 120, top: 64 });
    const saved = JSON.parse(storage.getItem(a.UI_STORE_KEY)!);
    expect(saved.state.projHud).toEqual({ collapsed: true, right: 120, top: 64 });

    // ページを開き直したのと同じ（モジュールを読み直す）
    vi.resetModules();
    const b = await import('../../store/uiStore');
    expect(b.useUiStore.getState().projHud).toEqual({ collapsed: true, right: 120, top: 64 });
    b.useUiStore.getState().setProjHudCollapsed(false);
    expect(JSON.parse(storage.getItem(b.UI_STORE_KEY)!).state.projHud.collapsed).toBe(false);
  });

  it('壊れた保存内容は既定に戻して読み込む', async () => {
    const storage = memoryStorage();
    storage.setItem(
      'fictional-map-tool:ui:v1',
      JSON.stringify({ state: { projHud: { collapsed: 1, right: 'far', top: -5 } }, version: 1 }),
    );
    vi.stubGlobal('localStorage', storage);
    const { useUiStore } = await import('../../store/uiStore');
    expect(useUiStore.getState().projHud).toEqual(DEFAULT_FLOATING_PANEL);
  });
});
