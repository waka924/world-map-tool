import { drawCompareEquirect, type CompareLayer } from './compareDraw';
import { polylineLength } from '../../lib/geo/distance';
import { geodesicPolylinePaths, interpolateGreatCircle, splitAtAntimeridian } from '../../lib/geo/geodesic';
import type { LatLon } from '../../lib/geo/coords';
import type { BoundaryLayer } from './boundaryLayers';
import { coastToEquirectPath } from './coastPaths';
import { fmtKm } from '../../lib/format';
import type { Measurement } from '../../lib/model';
import type { Draft } from '../../store/appStore';
import type { View } from './glRenderer';
import {
  formatLatTenths,
  formatLonTenths,
  formatStepTenths,
  gridValues,
  labelDecimals,
  labelStride,
  resolveGridStep,
  visibleRange2D,
  type GridStepSetting,
  type ResolvedGridStep,
} from '../../lib/geo/grid';
import { activeOverlayTheme, drawNotice, haloText, setActiveOverlayTheme, type OverlayTheme } from './overlayTheme';
import type { CropRect } from '../../lib/raster/cropGuide';

export interface OverlayState {
  cssW: number;
  cssH: number;
  dpr: number;
  view: View;
  worldW: number;
  worldH: number;
  showGrid: boolean;
  /** 上に置いた実在の国・大陸（「地球と比べる」） */
  compare?: readonly CompareLayer[];
  gridStep: GridStepSetting;
  measurements: readonly Measurement[];
  selectedMeasurementId: string | null;
  draft: Draft | null;
  draftColor: string;
  /** 下書きのラバーバンド用カーソル位置 */
  cursor: LatLon | null;
  hoverVertex: number | null;
  radiusKm: number;
  /** 海岸線・湖岸線・国境 */
  boundaries: readonly BoundaryLayer[];
  /** 海岸線・国境を測る範囲（球面多角形） */
  areaPolygon: readonly LatLon[] | null;
  /** 線・文字の配色 */
  theme?: OverlayTheme;
  /** 等倍切り出しの範囲（元画像 px）。2D 地図に破線で示す */
  cropRect?: CropRect | null;
  /** 書き出し用（案内表示を出さない） */
  forExport?: boolean;
  /** true なら canvas を消さずに重ねて描く（日付変更線をまたぐ書き出しの 2 回目） */
  keepContents?: boolean;
  /** グリッドのラベルを沿わせる上端・左端（canvas の CSS px。帯に分けて描くときは全体の上端を渡す） */
  labelOrigin?: { x: number; y: number };
  /** 緯度ラベルを描かない（日付変更線をまたぐ書き出しの 2 回目） */
  skipLatLabels?: boolean;
}

export const AREA_COLOR = '#FACC15';

// 頂点配列ごとに測地線パスをキャッシュ（配列は不変更新なので参照で判定できる）
const pathCache = new WeakMap<readonly LatLon[], LatLon[][]>();
function geodesicPaths(points: readonly LatLon[]): LatLon[][] {
  let p = pathCache.get(points);
  if (!p) {
    p = geodesicPolylinePaths(points);
    pathCache.set(points, p);
  }
  return p;
}

export function drawOverlay(canvas: HTMLCanvasElement, s: OverlayState): void {
  const w = Math.max(1, Math.round(s.cssW * s.dpr));
  const h = Math.max(1, Math.round(s.cssH * s.dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
  if (!s.keepContents) ctx.clearRect(0, 0, s.cssW, s.cssH);
  if (s.worldW <= 0) return;
  setActiveOverlayTheme(s.theme);

  const { view } = s;
  const kx = (s.worldW * view.scale) / 360;
  const ky = (s.worldH * view.scale) / 180;
  const toX = (lon: number) => view.ox + (lon + 180) * kx;
  const toY = (lat: number) => view.oy + (90 - lat) * ky;

  const grid = s.showGrid ? drawGrid(ctx, s, toX, toY) : null;

  // --- 海岸線・湖岸線・国境: 世界座標の Path2D をキャッシュし、変換行列で画面へ ---
  if (s.boundaries.length > 0) {
    ctx.save();
    ctx.setTransform(s.dpr * view.scale, 0, 0, s.dpr * view.scale, s.dpr * view.ox, s.dpr * view.oy);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const paths = s.boundaries.map((l) => coastToEquirectPath(l.lines, s.worldW, s.worldH));
    // 縁取りを先にまとめて描き、色線が縁取りに隠れないようにする
    s.boundaries.forEach((l, i) => {
      ctx.globalAlpha = l.alpha * 0.7;
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = (l.width + 2) / view.scale;
      ctx.stroke(paths[i]);
    });
    s.boundaries.forEach((l, i) => {
      ctx.globalAlpha = l.alpha;
      ctx.strokeStyle = l.color;
      ctx.lineWidth = l.width / view.scale;
      ctx.stroke(paths[i]);
    });
    ctx.restore();
  }

  if (s.compare)
    drawCompareEquirect(ctx, s.compare, { ox: view.ox, oy: view.oy, w: s.worldW * view.scale, h: s.worldH * view.scale }, s.forExport);

  const strokePaths = (paths: LatLon[][], color: string, width: number, dash: number[] = []) => {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.setLineDash(dash);
    for (const pass of [0, 1]) {
      ctx.beginPath();
      for (const path of paths) {
        path.forEach((p, i) => (i === 0 ? ctx.moveTo(toX(p.lon), toY(p.lat)) : ctx.lineTo(toX(p.lon), toY(p.lat))));
      }
      if (pass === 0) {
        ctx.strokeStyle = 'rgba(0,0,0,0.65)';
        ctx.lineWidth = width + 2.5;
      } else {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
  };

  // --- 計測範囲（多角形） ---
  if (s.areaPolygon && s.areaPolygon.length >= 3) {
    const ring = [...s.areaPolygon, s.areaPolygon[0]];
    strokePaths(geodesicPaths(ring), AREA_COLOR, 2, [8, 5]);
    for (const p of s.areaPolygon) dot(ctx, toX(p.lon), toY(p.lat), 3, AREA_COLOR, '#0b0f17');
  }

  // --- 保存済み計測 ---
  const editingId = s.draft?.editingId ?? null;
  for (const m of s.measurements) {
    if (!m.visible || m.id === editingId || m.points.length < 2) continue;
    const selected = m.id === s.selectedMeasurementId;
    strokePaths(geodesicPaths(m.points), m.color, selected ? 3.5 : 2);
    const r = selected ? 3.5 : 2.5;
    for (const p of m.points) dot(ctx, toX(p.lon), toY(p.lat), r, m.color, '#0b0f17');
    const last = m.points[m.points.length - 1];
    label(ctx, `${m.name}  ${fmtKm(polylineLength(m.points, s.radiusKm))} km`, toX(last.lon) + 8, toY(last.lat) - 8, m.color);
  }

  // --- 下書き（作図中の計測） ---
  const d = s.draft;
  if (d && d.points.length > 0) {
    const color = s.draftColor;
    if (d.points.length >= 2) strokePaths(geodesicPaths(d.points), color, 2.5);
    if (!d.finished && s.cursor) {
      const last = d.points[d.points.length - 1];
      const rubber = splitAtAntimeridian(interpolateGreatCircle(last, s.cursor));
      strokePaths(rubber, color, 1.75, [6, 5]);
      // 範囲指定はカーソルから始点へも線を引いて、閉じた多角形を見せる
      if (d.tool === 'area' && d.points.length >= 2) {
        strokePaths(splitAtAntimeridian(interpolateGreatCircle(s.cursor, d.points[0])), color, 1.25, [3, 5]);
      }
    } else if (d.tool === 'area' && d.points.length >= 3) {
      strokePaths(splitAtAntimeridian(interpolateGreatCircle(d.points[d.points.length - 1], d.points[0])), color, 1.25, [3, 5]);
    }
    d.points.forEach((p, i) => {
      const hover = i === s.hoverVertex;
      dot(ctx, toX(p.lon), toY(p.lat), hover ? 6.5 : 4.5, i === 0 ? color : '#ffffff', hover ? '#ffffff' : color);
    });
    if (d.points.length >= 2 && d.tool !== 'area') {
      const total = polylineLength(d.points, s.radiusKm);
      const last = d.points[d.points.length - 1];
      label(ctx, `${fmtKm(total)} km`, toX(last.lon) + 10, toY(last.lat) + 18, color);
    }
  }

  // --- 等倍切り出しの範囲（元画像 px = 世界座標） ---
  if (s.cropRect) drawCropRect(ctx, s, s.cropRect);

  // --- グリッドを間引いているときの案内 ---
  const notice = s.forExport ? null : gridNoticeText(grid);
  if (notice) drawNotice(ctx, notice, s.cssW, s.cssH, activeOverlayTheme());
}

function drawCropRect(ctx: CanvasRenderingContext2D, s: OverlayState, r: CropRect): void {
  const { view } = s;
  const parts: [number, number][] =
    r.x + r.w > s.worldW
      ? [
          [r.x, s.worldW],
          [0, r.x + r.w - s.worldW],
        ]
      : [[r.x, r.x + r.w]];
  ctx.save();
  for (const pass of [0, 1]) {
    ctx.beginPath();
    for (const [a, b] of parts) {
      const x0 = view.ox + a * view.scale;
      const x1 = view.ox + b * view.scale;
      const y0 = view.oy + r.y * view.scale;
      const y1 = view.oy + (r.y + r.h) * view.scale;
      ctx.rect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.max(1, Math.round(x1 - x0)), Math.max(1, Math.round(y1 - y0)));
    }
    if (pass === 0) {
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(15,23,42,0.75)';
      ctx.lineWidth = 3.5;
    } else {
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.75;
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawGrid(
  ctx: CanvasRenderingContext2D,
  s: OverlayState,
  toX: (lon: number) => number,
  toY: (lat: number) => number,
): ResolvedGridStep | null {
  const t = activeOverlayTheme();
  const pxPerDeg = Math.min((s.worldW * s.view.scale) / 360, (s.worldH * s.view.scale) / 180);
  const g = resolveGridStep(s.gridStep, pxPerDeg);
  // 画面に見えている範囲の線だけを作る（ラベルが端で欠けないよう、上下左右に少し余分に取る）
  const PAD = 24;
  const range = visibleRange2D(
    { ...s.view, ox: s.view.ox + PAD, oy: s.view.oy + PAD },
    s.cssW + 2 * PAD,
    s.cssH + 2 * PAD,
    s.worldW,
    s.worldH,
  );
  if (!(range.lonSpan > 0) || !(range.latMax > range.latMin)) return g;
  const step = g.stepTenths;
  const lons = gridValues(range.lonStart, range.lonStart + range.lonSpan, step, -1800, 1800);
  const lats = gridValues(range.latMin, range.latMax, step, -900, 900);
  const top = Math.max(toY(90), 0);
  const bottom = Math.min(toY(-90), s.cssH);
  const left = Math.max(toX(-180), 0);
  const right = Math.min(toX(180), s.cssW);
  const level = (v: number) => (v === 0 ? 2 : step < 10 && v % 10 === 0 ? 1 : 0);
  const styles = [t.gridMinor, t.gridMid, t.gridMajor];
  ctx.save();
  ctx.lineWidth = 1;
  for (const lv of [0, 1, 2]) {
    ctx.beginPath();
    let any = false;
    for (const v of lons) {
      if (level(v) !== lv) continue;
      const x = Math.round(toX(v / 10)) + 0.5;
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
      any = true;
    }
    for (const v of lats) {
      if (level(v) !== lv) continue;
      const y = Math.round(toY(v / 10)) + 0.5;
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      any = true;
    }
    if (any) {
      ctx.strokeStyle = styles[lv];
      ctx.stroke();
    }
  }
  // ラベル（画面内に見えている地図の上端・左端に沿わせる。重ならないよう間引く）
  const dec = labelDecimals(step);
  const spacing = (step / 10) * pxPerDeg;
  const lonStride = step * labelStride(spacing, dec ? 56 : 44);
  const latStride = step * labelStride(spacing, 16);
  ctx.font = '10px ui-sans-serif, system-ui, sans-serif';
  ctx.textBaseline = 'top';
  const labelY = Math.max(toY(90), s.labelOrigin?.y ?? 0) + 3;
  for (const v of lons) {
    if (v % lonStride !== 0) continue;
    haloText(ctx, formatLonTenths(v, dec), toX(v / 10) + 3, labelY, t.gridLabel, t.gridLabelHalo);
  }
  ctx.textBaseline = 'bottom';
  const labelX = Math.max(toX(-180), s.labelOrigin?.x ?? 0) + 3;
  for (const v of lats) {
    if (s.skipLatLabels || v % latStride !== 0) continue;
    haloText(ctx, formatLatTenths(v, dec), labelX, toY(v / 10) - 2, t.gridLabel, t.gridLabelHalo);
  }
  ctx.restore();
  return g;
}

/** グリッドを間引いているときの案内文 */
export function gridNoticeText(g: ResolvedGridStep | null): string | null {
  if (!g || !g.thinned || g.requestedTenths === null) return null;
  return `ズームインすると ${formatStepTenths(g.requestedTenths)} が表示されます（いまは ${formatStepTenths(g.stepTenths)}）`;
}

export function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string, stroke: string): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = stroke;
  ctx.stroke();
}

export function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
  ctx.save();
  ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
  const w = ctx.measureText(text).width;
  const padX = 5;
  const hgt = 18;
  const t = activeOverlayTheme();
  ctx.fillStyle = t.labelBg;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x, y - hgt / 2, w + padX * 2, hgt, 4);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = t.labelText;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + padX, y + 0.5);
  ctx.restore();
}
