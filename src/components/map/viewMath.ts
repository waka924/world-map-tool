import { imageToLatLon, latLonToImage, type LatLon } from '../../lib/geo/coords';
import type { View } from './glRenderer';

export const MAX_SCALE = 64;

export function screenToWorld(view: View, sx: number, sy: number): { u: number; v: number } {
  return { u: (sx - view.ox) / view.scale, v: (sy - view.oy) / view.scale };
}

export function worldToScreen(view: View, u: number, v: number): { x: number; y: number } {
  return { x: view.ox + u * view.scale, y: view.oy + v * view.scale };
}

export function screenToLatLon(view: View, sx: number, sy: number, w: number, h: number): LatLon {
  const { u, v } = screenToWorld(view, sx, sy);
  return imageToLatLon(u, v, w, h);
}

export function latLonToScreen(view: View, p: LatLon, w: number, h: number): { x: number; y: number } {
  const { u, v } = latLonToImage(p, w, h);
  return worldToScreen(view, u, v);
}

/** 地図全体が収まる倍率 */
export function fitScale(cssW: number, cssH: number, w: number, h: number, margin = 24): number {
  return Math.max(1e-6, Math.min((cssW - margin * 2) / w, (cssH - margin * 2) / h));
}

/** 画像座標の矩形が画面に収まるビュー */
export function fitBox(
  cssW: number,
  cssH: number,
  box: { minU: number; minV: number; maxU: number; maxV: number },
  margin = 48,
  maxScale = MAX_SCALE,
): View {
  const bw = Math.max(1, box.maxU - box.minU);
  const bh = Math.max(1, box.maxV - box.minV);
  const scale = Math.min(maxScale, Math.max(1e-6, Math.min((cssW - margin * 2) / bw, (cssH - margin * 2) / bh)));
  const cu = (box.minU + box.maxU) / 2;
  const cv = (box.minV + box.maxV) / 2;
  return { scale, ox: cssW / 2 - cu * scale, oy: cssH / 2 - cv * scale };
}

/** パンしすぎて地図が画面外へ消えないよう制限 */
export function clampView(view: View, cssW: number, cssH: number, w: number, h: number, keep = 60): View {
  const mapW = w * view.scale;
  const mapH = h * view.scale;
  const ox = Math.min(cssW - keep, Math.max(keep - mapW, view.ox));
  const oy = Math.min(cssH - keep, Math.max(keep - mapH, view.oy));
  return { scale: view.scale, ox, oy };
}
