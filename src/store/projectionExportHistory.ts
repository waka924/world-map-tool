import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { parseProjectionExportMeta, type ProjectionExportMeta } from '../lib/geo/projectionMeta';

/** 図法書き出しの履歴（復元用メタデータ）。マップに関係なく、このブラウザに直近 20 件を保存する */
export const PROJ_EXPORT_HISTORY_KEY = 'fictional-map-tool:proj-exports:v1';
export const MAX_PROJ_EXPORT_HISTORY = 20;

export interface ProjExportHistoryItem {
  id: string;
  meta: ProjectionExportMeta;
}

interface HistoryState {
  /** 新しい順 */
  items: ProjExportHistoryItem[];
  add(meta: ProjectionExportMeta): ProjExportHistoryItem;
  remove(id: string): void;
  clear(): void;
}

let seq = 0;
const newId = (meta: ProjectionExportMeta) => `${meta.createdAt}#${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const useProjExportHistory = create<HistoryState>()(
  persist(
    (set) => ({
      items: [],
      add: (meta) => {
        const item = { id: newId(meta), meta };
        set((s) => ({ items: [item, ...s.items].slice(0, MAX_PROJ_EXPORT_HISTORY) }));
        return item;
      },
      remove: (id) => set((s) => ({ items: s.items.filter((i) => i.id !== id) })),
      clear: () => set({ items: [] }),
    }),
    {
      name: PROJ_EXPORT_HISTORY_KEY,
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ items: s.items }),
      merge: (persisted, current) => {
        const raw = (persisted as { items?: unknown } | null)?.items;
        const items: ProjExportHistoryItem[] = [];
        if (Array.isArray(raw))
          for (const r of raw) {
            const id = (r as { id?: unknown })?.id;
            const parsed = parseProjectionExportMeta((r as { meta?: unknown })?.meta);
            if (typeof id === 'string' && 'meta' in parsed) items.push({ id, meta: parsed.meta });
          }
        return { ...current, items: items.slice(0, MAX_PROJ_EXPORT_HISTORY) };
      },
    },
  ),
);
