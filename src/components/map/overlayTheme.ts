/**
 * 地図に重ねて描く線・文字（グリッド・ラベル・スケールバー・案内表示）の配色。
 * 画面はアプリのテーマに、書き出しは書き出しの背景に合わせて選ぶ。
 */

import type { ThemeMode } from '../../store/appStore';

export interface OverlayTheme {
  mode: ThemeMode;
  gridMinor: string;
  /** 1° 未満の間隔のときの整数度の線 */
  gridMid: string;
  /** 赤道・本初子午線 */
  gridMajor: string;
  gridLabel: string;
  gridLabelHalo: string;
  /** 計測ラベルの箱 */
  labelBg: string;
  labelText: string;
  scaleFg: string;
  scaleHalo: string;
  /** 図法の定義域の外周（地球儀の縁など） */
  domainEdge: string;
  domainEdgeOrtho: string;
  noticeBg: string;
  noticeText: string;
  noticeBorder: string;
}

export const OVERLAY_THEMES: Record<ThemeMode, OverlayTheme> = {
  dark: {
    mode: 'dark',
    gridMinor: 'rgba(255,255,255,0.2)',
    gridMid: 'rgba(255,255,255,0.32)',
    gridMajor: 'rgba(255,255,255,0.5)',
    gridLabel: 'rgba(226,232,240,0.92)',
    gridLabelHalo: 'rgba(2,6,23,0.7)',
    labelBg: 'rgba(11,15,23,0.85)',
    labelText: '#f1f5f9',
    scaleFg: '#f8fafc',
    scaleHalo: 'rgba(0,0,0,0.72)',
    domainEdge: 'rgba(255,255,255,0.18)',
    domainEdgeOrtho: 'rgba(148,197,255,0.55)',
    noticeBg: 'rgba(15,23,42,0.85)',
    noticeText: '#e2e8f0',
    noticeBorder: 'rgba(148,163,184,0.5)',
  },
  light: {
    mode: 'light',
    gridMinor: 'rgba(15,23,42,0.24)',
    gridMid: 'rgba(15,23,42,0.38)',
    gridMajor: 'rgba(15,23,42,0.58)',
    gridLabel: '#1e293b',
    gridLabelHalo: 'rgba(255,255,255,0.9)',
    labelBg: 'rgba(255,255,255,0.94)',
    labelText: '#0f172a',
    scaleFg: '#0f172a',
    scaleHalo: 'rgba(255,255,255,0.9)',
    domainEdge: 'rgba(15,23,42,0.35)',
    domainEdgeOrtho: 'rgba(30,64,175,0.55)',
    noticeBg: 'rgba(255,255,255,0.94)',
    noticeText: '#334155',
    noticeBorder: '#cbd5e1',
  },
};

let active: OverlayTheme = OVERLAY_THEMES.light;

/** 描画の最初に呼ぶ（描画は同期なので、呼び出しの間だけ有効になる） */
export function setActiveOverlayTheme(t: OverlayTheme | undefined): void {
  active = t ?? OVERLAY_THEMES.light;
}

export function activeOverlayTheme(): OverlayTheme {
  return active;
}

/** 文字に縁取りを付けて描く */
export function haloText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, fill: string, halo: string): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3;
  ctx.strokeStyle = halo;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
  ctx.restore();
}

/**
 * 地図の右下に出す小さな案内（グリッドを間引いているときなど）。
 * reserve: 左下に避けたい領域（スケールバーなど）。横に並べられないときはその上に出す。
 */
export function drawNotice(
  ctx: CanvasRenderingContext2D,
  text: string,
  w: number,
  h: number,
  t: OverlayTheme,
  reserve: { w: number; h: number } = { w: 0, h: 0 },
): void {
  ctx.save();
  ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
  const tw = ctx.measureText(text).width;
  const bw = tw + 16;
  const bh = 20;
  const x = Math.round(Math.max(4, w - bw - 10));
  let y = Math.round(h - bh - 10);
  if (x < reserve.w) y -= reserve.h;
  ctx.fillStyle = t.noticeBg;
  ctx.strokeStyle = t.noticeBorder;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x + 0.5, y + 0.5, bw, bh, 10);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = t.noticeText;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 8, y + bh / 2 + 1);
  ctx.restore();
}
