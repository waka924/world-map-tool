/**
 * 図法ビューのベクタ重ね描き（経緯線・定義域の外周・スケールバー・海岸線・計測線）。
 *
 * 曲線は球面上の媒介変数表示 P(t) を順変換して画面に描く。画面上で直線とみなせるまで区間を
 * 二分割し（適応分割）、画面外の区間は捨て、裏側（地球儀）や対蹠点付近の不連続では線を切る。
 * 画面表示と PNG 書き出しの両方から使う（ctx は「論理 px」単位に変換済みで渡す）。
 */

import { DEG2RAD, RAD2DEG } from '../../lib/geo/constants';
import { polylineLength } from '../../lib/geo/distance';
import type { LatLon } from '../../lib/geo/coords';
import { maxPlaneRadius, screenToLatLonProj, type ProjectionFrame } from '../../lib/geo/projection';
import {
  formatLatTenths,
  formatLonTenths,
  labelDecimals,
  labelStride,
  limitLineCount,
  lonGridValues,
  gridValues,
  MIN_LINE_SPACING_PX,
  rangeFromSamples,
  resolveGridStep,
  type GridStepSetting,
  type ResolvedGridStep,
} from '../../lib/geo/grid';
import { activeOverlayTheme, drawNotice, haloText, setActiveOverlayTheme, type OverlayTheme } from './overlayTheme';
import { fmtKm } from '../../lib/format';
import type { Measurement } from '../../lib/model';
import type { Draft } from '../../store/appStore';
import type { BoundaryLayer } from './boundaryLayers';
import { coastVectors, type CoastLines } from './coastPaths';
import { drawCompareProjection, type CompareLayer } from './compareDraw';
import { AREA_COLOR, dot, gridNoticeText, label } from './overlayDraw';

interface Pt {
  x: number;
  y: number;
}

export interface Viewport {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface ProjOverlayState {
  frame: ProjectionFrame;
  /** 論理サイズ（画面なら CSS px） */
  w: number;
  h: number;
  /** 描画する範囲（論理 px）。省略時は全体 */
  clip?: Viewport;
  showGrid: boolean;
  gridStep: GridStepSetting;
  showScaleBar: boolean;
  /** 上に置いた実在の国・大陸（「地球と比べる」） */
  compare?: readonly CompareLayer[];
  radiusKm: number;
  measurements: readonly Measurement[];
  selectedMeasurementId: string | null;
  draft: Draft | null;
  draftColor: string;
  cursor: LatLon | null;
  hoverVertex: number | null;
  boundaries: readonly BoundaryLayer[];
  areaPolygon: readonly LatLon[] | null;
  /** 書き出し時は操作用の表示（下書き・ホバー・案内）を出さない */
  forExport?: boolean;
  /** 線・文字の配色 */
  theme?: OverlayTheme;
}

type Projector = (x: number, y: number, z: number) => Pt | null;

/** 世界座標の単位ベクトル → 画面（論理 px）。写らない点は null */
export function makeProjector(f: ProjectionFrame): Projector {
  const m = f.m;
  const { kind, zoom, cx, cy } = f;
  return (wx, wy, wz) => {
    const x = m[0] * wx + m[1] * wy + m[2] * wz;
    const y = m[3] * wx + m[4] * wy + m[5] * wz;
    const z = m[6] * wx + m[7] * wy + m[8] * wz;
    let X: number;
    let Y: number;
    if (kind === 'ortho') {
      if (z < 0) return null;
      X = x;
      Y = y;
    } else {
      const r = Math.hypot(x, y);
      if (r < 1e-15) {
        if (z < 0) return null;
        X = 0;
        Y = 0;
      } else {
        const c = Math.atan2(r, z);
        const rho = kind === 'laea' ? 2 * Math.sin(c / 2) : c;
        X = (x * rho) / r;
        Y = (y * rho) / r;
      }
    }
    return { x: cx + X * zoom, y: cy - Y * zoom };
  };
}

const MAX_DEPTH = 22;

/**
 * 媒介変数曲線 proj(t)（t0〜t1）を適応分割して path に加える。
 * onPoint には描いた点が渡される（ラベル位置の候補探しに使う）。
 */
function addCurve(path: Path2D, proj: (t: number) => Pt | null, t0: number, t1: number, n0: number, vp: Viewport): void {
  let pen = false;
  let lastX = NaN;
  let lastY = NaN;
  const emit = (a: Pt, b: Pt) => {
    if (!pen || a.x !== lastX || a.y !== lastY) path.moveTo(a.x, a.y);
    path.lineTo(b.x, b.y);
    pen = true;
    lastX = b.x;
    lastY = b.y;
  };
  const rec = (ta: number, pa: Pt | null, tb: number, pb: Pt | null, depth: number): void => {
    const tm = (ta + tb) / 2;
    const pm = proj(tm);
    if (!pa || !pb || !pm) {
      if ((!pa && !pb && !pm) || depth >= MAX_DEPTH) {
        pen = false;
        return;
      }
      rec(ta, pa, tm, pm, depth + 1);
      rec(tm, pm, tb, pb, depth + 1);
      return;
    }
    const chord = Math.hypot(pb.x - pa.x, pb.y - pa.y);
    const dev = Math.hypot(pm.x - (pa.x + pb.x) / 2, pm.y - (pa.y + pb.y) / 2);
    // 画面外の区間は捨てる（曲がり具合のぶんだけ余裕を持たせる）
    const pad = dev + chord * 0.25 + 2;
    const minX = Math.min(pa.x, pb.x, pm.x) - pad;
    const maxX = Math.max(pa.x, pb.x, pm.x) + pad;
    const minY = Math.min(pa.y, pb.y, pm.y) - pad;
    const maxY = Math.max(pa.y, pb.y, pm.y) + pad;
    if (maxX < vp.x0 || minX > vp.x1 || maxY < vp.y0 || minY > vp.y1) {
      pen = false;
      return;
    }
    if (dev <= 0.3 && chord <= 100) {
      emit(pa, pb);
      return;
    }
    if (depth >= MAX_DEPTH) {
      // 分割しきっても縮まらない＝不連続（対蹠点付近で外周の反対側へ飛ぶ）
      if (chord <= 2) emit(pa, pb);
      else pen = false;
      return;
    }
    rec(ta, pa, tm, pm, depth + 1);
    rec(tm, pm, tb, pb, depth + 1);
  };
  const dt = (t1 - t0) / n0;
  let prevT = t0;
  let prevP = proj(t0);
  for (let i = 1; i <= n0; i++) {
    const t = i === n0 ? t1 : t0 + dt * i;
    const p = proj(t);
    rec(prevT, prevP, t, p, 0);
    prevT = t;
    prevP = p;
  }
}

/** 単位ベクトル a, b を結ぶ大円弧を path に加える */
function addGreatCircle(
  path: Path2D,
  project: Projector,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  vp: Viewport,
): void {
  const d = ax * bx + ay * by + az * bz;
  const omega = Math.acos(Math.max(-1, Math.min(1, d)));
  const s = Math.sin(omega);
  const proj =
    s < 1e-12
      ? (t: number) => project(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t)
      : (t: number) => {
          const wa = Math.sin((1 - t) * omega) / s;
          const wb = Math.sin(t * omega) / s;
          return project(wa * ax + wb * bx, wa * ay + wb * by, wa * az + wb * bz);
        };
  addCurve(path, proj, 0, 1, Math.max(1, Math.ceil(omega / (5 * DEG2RAD))), vp);
}

function vecOf(p: LatLon): [number, number, number] {
  const lat = p.lat * DEG2RAD;
  const lon = p.lon * DEG2RAD;
  const c = Math.cos(lat);
  return [c * Math.cos(lon), c * Math.sin(lon), Math.sin(lat)];
}

/** 頂点列を大円で結んだ Path2D */
function geodesicPath(points: readonly LatLon[], project: Projector, vp: Viewport): Path2D {
  const path = new Path2D();
  for (let i = 1; i < points.length; i++) {
    const a = vecOf(points[i - 1]);
    const b = vecOf(points[i]);
    addGreatCircle(path, project, a[0], a[1], a[2], b[0], b[1], b[2], vp);
  }
  return path;
}

function strokeHalo(ctx: CanvasRenderingContext2D, path: Path2D, color: string, width: number, dash: number[] = []): void {
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.setLineDash(dash);
  ctx.strokeStyle = 'rgba(0,0,0,0.65)';
  ctx.lineWidth = width + 2.5;
  ctx.stroke(path);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke(path);
  ctx.setLineDash([]);
}

/** 1・2・5 × 10^n のきりのよい長さ（km） */
export function niceLength(maxKm: number): number {
  if (!(maxKm > 0)) return 0;
  const p = Math.pow(10, Math.floor(Math.log10(maxKm)));
  for (const k of [5, 2, 1]) if (k * p <= maxKm) return k * p;
  return p;
}

function fmtScaleKm(km: number): string {
  if (km >= 1) return `${km.toLocaleString('ja-JP')} km`;
  return `${(km * 1000).toLocaleString('ja-JP', { maximumFractionDigits: 3 })} m`;
}

export function drawProjectionOverlay(ctx: CanvasRenderingContext2D, s: ProjOverlayState): void {
  const f = s.frame;
  const vp = s.clip ?? { x0: 0, y0: 0, x1: s.w, y1: s.h };
  const project = makeProjector(f);
  setActiveOverlayTheme(s.theme);
  const theme = activeOverlayTheme();
  const toScreen = (p: LatLon) => {
    const v = vecOf(p);
    return project(v[0], v[1], v[2]);
  };

  // --- 定義域の外周（地球儀の縁・対蹠点の円） ---
  const rMax = maxPlaneRadius(f.kind) * f.zoom;
  ctx.save();
  ctx.beginPath();
  ctx.arc(f.cx, f.cy, rMax, 0, Math.PI * 2);
  ctx.lineWidth = 1;
  ctx.strokeStyle = f.kind === 'ortho' ? theme.domainEdgeOrtho : theme.domainEdge;
  ctx.stroke();
  ctx.restore();

  // --- 経緯線 ---
  const grid = s.showGrid ? drawGraticule(ctx, s, project, vp) : null;

  // --- 海岸線・湖岸線・国境 ---
  if (s.boundaries.length > 0) {
    const paths = s.boundaries.map((l) => coastPath(l.lines, project, vp));
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    s.boundaries.forEach((l, i) => {
      ctx.globalAlpha = l.alpha * 0.7;
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = l.width + 2;
      ctx.stroke(paths[i]);
    });
    s.boundaries.forEach((l, i) => {
      ctx.globalAlpha = l.alpha;
      ctx.strokeStyle = l.color;
      ctx.lineWidth = l.width;
      ctx.stroke(paths[i]);
    });
    ctx.restore();
  }

  // --- 計測範囲（多角形） ---
  if (s.areaPolygon && s.areaPolygon.length >= 3) {
    strokeHalo(ctx, geodesicPath([...s.areaPolygon, s.areaPolygon[0]], project, vp), AREA_COLOR, 2, [8, 5]);
    for (const p of s.areaPolygon) {
      const q = toScreen(p);
      if (q) dot(ctx, q.x, q.y, 3, AREA_COLOR, '#0b0f17');
    }
  }

  if (s.compare) drawCompareProjection(ctx, s.compare, s.frame, s.forExport);

  // --- 保存済み計測 ---
  const editingId = s.draft?.editingId ?? null;
  for (const m of s.measurements) {
    if (!m.visible || m.id === editingId || m.points.length < 2) continue;
    const selected = m.id === s.selectedMeasurementId;
    strokeHalo(ctx, geodesicPath(m.points, project, vp), m.color, selected ? 3.5 : 2);
    const r = selected ? 3.5 : 2.5;
    for (const p of m.points) {
      const q = toScreen(p);
      if (q) dot(ctx, q.x, q.y, r, m.color, '#0b0f17');
    }
    const last = toScreen(m.points[m.points.length - 1]);
    if (last) label(ctx, `${m.name}  ${fmtKm(polylineLength(m.points, s.radiusKm))} km`, last.x + 8, last.y - 8, m.color);
  }

  // --- 下書き ---
  const d = s.forExport ? null : s.draft;
  if (d && d.points.length > 0) {
    const color = s.draftColor;
    if (d.points.length >= 2) strokeHalo(ctx, geodesicPath(d.points, project, vp), color, 2.5);
    if (!d.finished && s.cursor) {
      strokeHalo(ctx, geodesicPath([d.points[d.points.length - 1], s.cursor], project, vp), color, 1.75, [6, 5]);
      if (d.tool === 'area' && d.points.length >= 2)
        strokeHalo(ctx, geodesicPath([s.cursor, d.points[0]], project, vp), color, 1.25, [3, 5]);
    } else if (d.tool === 'area' && d.points.length >= 3) {
      strokeHalo(ctx, geodesicPath([d.points[d.points.length - 1], d.points[0]], project, vp), color, 1.25, [3, 5]);
    }
    d.points.forEach((p, i) => {
      const q = toScreen(p);
      if (!q) return;
      const hover = i === s.hoverVertex;
      dot(ctx, q.x, q.y, hover ? 6.5 : 4.5, i === 0 ? color : '#ffffff', hover ? '#ffffff' : color);
    });
    if (d.points.length >= 2 && d.tool !== 'area') {
      const last = toScreen(d.points[d.points.length - 1]);
      if (last) label(ctx, `${fmtKm(polylineLength(d.points, s.radiusKm))} km`, last.x + 10, last.y + 18, color);
    }
  }

  // --- スケールバー（中心での縮尺。方位図法は中心で全方向の縮尺が 1） ---
  if (s.showScaleBar) drawScaleBar(ctx, s);

  // --- グリッドを間引いているときの案内 ---
  const notice = s.forExport ? null : gridNoticeText(grid);
  if (notice) drawNotice(ctx, notice, s.w, s.h, theme, s.showScaleBar ? { w: 200, h: 46 } : undefined);
}

/** 図法ビューで見えている緯度経度の範囲（画面の格子点の逆写像から見積もる） */
function visibleRangeProj(s: ProjOverlayState, project: Projector, vp: Viewport, marginDeg: number) {
  const N = 17;
  const samples: ({ lat: number; lon: number } | null)[] = [];
  for (let r = 0; r < N; r++) {
    const y = vp.y0 + ((vp.y1 - vp.y0) * r) / (N - 1);
    for (let c = 0; c < N; c++) {
      const x = vp.x0 + ((vp.x1 - vp.x0) * c) / (N - 1);
      samples.push(screenToLatLonProj(s.frame, x, y));
    }
  }
  const inVp = (q: Pt | null) => !!q && q.x >= vp.x0 && q.x <= vp.x1 && q.y >= vp.y0 && q.y <= vp.y1;
  return rangeFromSamples(samples, N, {
    northPoleVisible: inVp(project(0, 0, 1)),
    southPoleVisible: inVp(project(0, 0, -1)),
    marginDeg,
  });
}

function coastPath(c: CoastLines, project: Projector, vp: Viewport): Path2D {
  const v = coastVectors(c);
  const path = new Path2D();
  const nChains = c.offsets.length - 1;
  for (let k = 0; k < nChains; k++) {
    const from = c.offsets[k];
    const to = c.offsets[k + 1];
    let prev = project(v[from * 3], v[from * 3 + 1], v[from * 3 + 2]);
    let pen = false;
    for (let i = from + 1; i < to; i++) {
      const o = i * 3;
      const p = project(v[o], v[o + 1], v[o + 2]);
      if (prev && p) {
        const dx = p.x - prev.x;
        const dy = p.y - prev.y;
        if (dx * dx + dy * dy < 36) {
          // 十分短い区間はそのまま直線で（大半の区間はここ）
          const out =
            (prev.x < vp.x0 && p.x < vp.x0) ||
            (prev.x > vp.x1 && p.x > vp.x1) ||
            (prev.y < vp.y0 && p.y < vp.y0) ||
            (prev.y > vp.y1 && p.y > vp.y1);
          if (out) pen = false;
          else {
            if (!pen) path.moveTo(prev.x, prev.y);
            path.lineTo(p.x, p.y);
            pen = true;
          }
          prev = p;
          continue;
        }
      }
      // 長い区間・地平線をまたぐ区間は大円に沿って適応分割
      const a = o - 3;
      addGreatCircle(path, project, v[a], v[a + 1], v[a + 2], v[o], v[o + 1], v[o + 2], vp);
      pen = false;
      prev = p;
    }
  }
  return path;
}

function drawGraticule(ctx: CanvasRenderingContext2D, s: ProjOverlayState, project: Projector, vp: Viewport): ResolvedGridStep | null {
  const t = activeOverlayTheme();
  // 画面中心での 1° の長さ（px）で間隔を決める
  const pxPerDeg = s.frame.zoom * DEG2RAD;
  const g = resolveGridStep(s.gridStep, pxPerDeg);
  // 範囲と本数は画面全体で決める（書き出しを帯に分けて描いても線がずれないように）。帯は描くときの切り抜きだけに使う
  const full: Viewport = { x0: 0, y0: 0, x1: s.w, y1: s.h };
  const range = visibleRangeProj(s, project, full, g.stepTenths / 10);
  if (!range) return g;
  // 見えている範囲の線だけ。極付近で経線が集中するときは本数の上限まで粗くする
  const maxLines = Math.ceil((s.w + s.h) / MIN_LINE_SPACING_PX) + 4;
  const latStep = limitLineCount((range.latMax - range.latMin) * 10, g.stepTenths, maxLines);
  const lonStep = limitLineCount(Math.min(360, range.lonSpan) * 10, g.stepTenths, maxLines);
  const lats = gridValues(range.latMin, range.latMax, latStep, -900 + 1, 900 - 1);
  const lons = lonGridValues(range.lonStart, range.lonSpan, lonStep);

  const meridian = (lonDeg: number) => {
    const l = lonDeg * DEG2RAD;
    const cl = Math.cos(l);
    const sl = Math.sin(l);
    return (u: number) => {
      const c = Math.cos(u);
      return project(c * cl, c * sl, Math.sin(u));
    };
  };
  const parallel = (latDeg: number) => {
    const p = latDeg * DEG2RAD;
    const cp = Math.cos(p);
    const sp = Math.sin(p);
    return (u: number) => project(cp * Math.cos(u), cp * Math.sin(u), sp);
  };
  const paths = [new Path2D(), new Path2D(), new Path2D()];
  const level = (v: number, step: number) => (v === 0 ? 2 : step < 10 && v % 10 === 0 ? 1 : 0);
  const latA = range.latMin * DEG2RAD;
  const latB = range.latMax * DEG2RAD;
  const nLat = Math.max(8, Math.ceil((range.latMax - range.latMin) / 2));
  for (const v of lons) addCurve(paths[level(v, lonStep)], meridian(v / 10), latA, latB, nLat, vp);
  const lonA = range.lonStart * DEG2RAD;
  const lonB = (range.lonStart + Math.min(360, range.lonSpan)) * DEG2RAD;
  const nLon = Math.max(8, Math.ceil(Math.min(360, range.lonSpan) / 2));
  for (const v of lats) addCurve(paths[level(v, latStep)], parallel(v / 10), lonA, lonB, nLon, vp);
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = t.gridMinor;
  ctx.stroke(paths[0]);
  ctx.strokeStyle = t.gridMid;
  ctx.stroke(paths[1]);
  ctx.strokeStyle = t.gridMajor;
  ctx.stroke(paths[2]);

  // ラベル：画面中心に最も近い経線・緯線との交点に置く（重ならないよう間引く）
  const centerLL = (() => {
    const m = s.frame.m;
    const h = Math.hypot(m[6], m[7]);
    return {
      lat: Math.atan2(m[8], h) * RAD2DEG,
      lon: h < 1e-12 ? 0 : Math.atan2(m[7], m[6]) * RAD2DEG,
    };
  })();
  const decLat = labelDecimals(latStep);
  const decLon = labelDecimals(lonStep);
  const latStride = latStep * labelStride((latStep / 10) * pxPerDeg, 16);
  const lonStride = lonStep * labelStride((lonStep / 10) * pxPerDeg, decLon ? 56 : 44);
  const refLatT = Math.max(-900 + latStride, Math.min(900 - latStride, Math.round((centerLL.lat * 10) / latStride) * latStride));
  const refLonT = Math.round((centerLL.lon * 10) / lonStride) * lonStride;
  ctx.font = '10px ui-sans-serif, system-ui, sans-serif';
  ctx.textBaseline = 'bottom';
  const put = (text: string, latT: number, lonT: number) => {
    const v = vecOf({ lat: latT / 10, lon: lonT / 10 });
    const q = project(v[0], v[1], v[2]);
    if (!q || q.x < vp.x0 - 30 || q.x > vp.x1 || q.y < vp.y0 || q.y > vp.y1 + 12) return;
    haloText(ctx, text, q.x + 3, q.y - 2, t.gridLabel, t.gridLabelHalo);
  };
  for (const v of lons) if (v % lonStride === 0) put(formatLonTenths(v, decLon), refLatT, v);
  for (const v of lats) {
    if (v % latStride !== 0 || v === refLatT) continue; // 交点のラベルは経線側だけ
    put(formatLatTenths(v, decLat), v, refLonT);
  }
  ctx.restore();
  return g;
}

function drawScaleBar(ctx: CanvasRenderingContext2D, s: ProjOverlayState): void {
  const kmPerPx = s.radiusKm / s.frame.zoom;
  const len = niceLength(kmPerPx * 140);
  if (!(len > 0)) return;
  const px = len / kmPerPx;
  const x = 16;
  const y = s.h - 22;
  ctx.save();
  ctx.lineCap = 'butt';
  const t = activeOverlayTheme();
  ctx.strokeStyle = t.scaleHalo;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + px, y);
  ctx.moveTo(x, y - 5);
  ctx.lineTo(x, y + 3);
  ctx.moveTo(x + px, y - 5);
  ctx.lineTo(x + px, y + 3);
  ctx.stroke();
  ctx.strokeStyle = t.scaleFg;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
  ctx.textBaseline = 'bottom';
  const text = `${fmtScaleKm(len)}（中心での縮尺）`;
  ctx.lineWidth = 3;
  ctx.strokeStyle = t.scaleHalo;
  ctx.strokeText(text, x, y - 7);
  ctx.fillStyle = t.scaleFg;
  ctx.fillText(text, x, y - 7);
  ctx.restore();
}

/** 画面用：オーバーレイ canvas 全体を描き直す */
export function drawProjectionOverlayCanvas(
  canvas: HTMLCanvasElement,
  s: Omit<ProjOverlayState, 'clip' | 'forExport'> & { dpr: number },
): void {
  const w = Math.max(1, Math.round(s.w * s.dpr));
  const h = Math.max(1, Math.round(s.h * s.dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
  ctx.clearRect(0, 0, s.w, s.h);
  drawProjectionOverlay(ctx, s);
}
