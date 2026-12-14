/**
 * 地図の上に浮かぶパネル（図法ビューの操作パネル）の位置・折りたたみ（純関数）。
 *
 * 位置は地図の右上を基準にした距離（right, top）で持つ。地図の幅が変わっても右端寄りのまま保たれ、
 * はみ出しそうなときは地図の内側に収める（クランプ）。
 */

export interface PanelPos {
  /** 地図の右端からパネルの右端までの距離（CSS px） */
  right: number;
  /** 地図の上端からパネルの上端までの距離（CSS px） */
  top: number;
}

export interface Size {
  w: number;
  h: number;
}

export interface FloatingPanelState extends PanelPos {
  collapsed: boolean;
}

/** 地図の端との最小の余白 */
export const PANEL_MARGIN = 8;

/** 既定：右端寄りの上部（地図の中央を避ける）、展開 */
export const DEFAULT_FLOATING_PANEL: FloatingPanelState = { collapsed: false, right: 12, top: 12 };

/** パネルが地図の中に収まるよう位置を詰める。パネルが地図より大きいときは右上に寄せる */
export function clampPanelPos(pos: PanelPos, panel: Size, box: Size, margin = PANEL_MARGIN): PanelPos {
  const maxRight = Math.max(margin, box.w - panel.w - margin);
  const maxTop = Math.max(margin, box.h - panel.h - margin);
  const fin = (v: number, d: number) => (Number.isFinite(v) ? v : d);
  return {
    right: Math.min(maxRight, Math.max(margin, fin(pos.right, DEFAULT_FLOATING_PANEL.right))),
    top: Math.min(maxTop, Math.max(margin, fin(pos.top, DEFAULT_FLOATING_PANEL.top))),
  };
}

/** ドラッグ開始時の位置から、ポインタが (dx, dy) 動いたときの位置（クランプ込み） */
export function dragPanelPos(start: PanelPos, dx: number, dy: number, panel: Size, box: Size, margin = PANEL_MARGIN): PanelPos {
  return clampPanelPos({ right: start.right - dx, top: start.top + dy }, panel, box, margin);
}

/** 保存されていた値を読み、使えない値は既定に戻す */
export function sanitizeFloatingPanel(raw: unknown): FloatingPanelState {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof FloatingPanelState, unknown>>;
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 100_000 ? v : d);
  return {
    collapsed: r.collapsed === true,
    right: num(r.right, DEFAULT_FLOATING_PANEL.right),
    top: num(r.top, DEFAULT_FLOATING_PANEL.top),
  };
}
