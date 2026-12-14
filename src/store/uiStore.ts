import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { DEFAULT_FLOATING_PANEL, sanitizeFloatingPanel, type FloatingPanelState, type PanelPos } from '../lib/ui/floatingPanel';

export const UI_STORE_KEY = 'fictional-map-tool:ui:v1';

/** 画面の配置（図法ビューの操作パネルの折りたたみ・位置）。ブラウザに保存する */
interface UiState {
  projHud: FloatingPanelState;
  setProjHudCollapsed(collapsed: boolean): void;
  setProjHudPos(pos: PanelPos): void;
  resetProjHud(): void;
  /** ヘルプ（使い方）を開いているか（保存しない） */
  helpOpen: boolean;
  setHelpOpen(open: boolean): void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      projHud: DEFAULT_FLOATING_PANEL,
      setProjHudCollapsed: (collapsed) => set((s) => ({ projHud: { ...s.projHud, collapsed } })),
      setProjHudPos: (pos) => set((s) => ({ projHud: { ...s.projHud, right: pos.right, top: pos.top } })),
      resetProjHud: () => set({ projHud: DEFAULT_FLOATING_PANEL }),
      helpOpen: false,
      setHelpOpen: (helpOpen) => set({ helpOpen }),
    }),
    {
      name: UI_STORE_KEY,
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ projHud: s.projHud }),
      merge: (persisted, current) => ({
        ...current,
        projHud: sanitizeFloatingPanel((persisted as { projHud?: unknown } | null)?.projHud),
      }),
    },
  ),
);
