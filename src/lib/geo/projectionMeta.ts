/**
 * 図法書き出しの「復元用メタデータ」（ProjectionExportMeta）。
 *
 * 書き出した図法画像を、外部ソフトで描き込んだあとに正距円筒へ厳密に戻すための情報。
 * 投影平面（単位球）上で画像の四辺がどこにあたるか（planeBounds）を持つので、画面の縦横比や
 * 原寸スケールの位置ずれも含めて、画像の画素 ⇔ 平面座標が一意に決まる。
 *
 * 画素 (i, j) の中心 (i + 0.5, j + 0.5) ⇔ 平面 X = minX + (i + 0.5)·(maxX − minX)/W、Y = maxY − (j + 0.5)·(maxY − minY)/H。
 * GPU の書き出し（glRenderer の texelAtProj）と同じ対応。
 */

import { RAD2DEG } from './constants';
import { rotationMatrix, type Mat3, type ProjectionKind } from './projection';

export type MetaProjection = 'orthographic' | 'laea' | 'aeqd';

export interface PlaneBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export const PROJECTION_META_FORMAT = 'fictional-map-tool/projection-export';
export const PROJECTION_META_VERSION = 1;

export interface ProjectionExportMeta {
  format: typeof PROJECTION_META_FORMAT;
  version: number;
  /** 書き出した日時（ISO 8601） */
  createdAt: string;
  /** 一覧に出す名前（例: 北極 90.0°N, 0.0°E / 3D地球儀） */
  label: string;
  projection: MetaProjection;
  centerLatDeg: number;
  centerLonDeg: number;
  /** 画像の上が向く方位（北から時計回り、度） */
  rotationDeg: number;
  /** 画像の四辺の投影平面座標（単位球。Y は上向き） */
  planeBounds: PlaneBounds;
  /** 書き出した PNG の大きさ（px） */
  imageWidth: number;
  imageHeight: number;
  /** 元の正距円筒マップの大きさ（px） */
  sourceWidth: number;
  sourceHeight: number;
  /** 以下は任意（表示用） */
  fileName?: string;
  sourceName?: string;
  exportKind?: 'highres' | 'native' | 'maritime';
}

export const META_PROJECTION_OF: Record<ProjectionKind, MetaProjection> = { laea: 'laea', aeqd: 'aeqd', ortho: 'orthographic' };

export const META_PROJECTION_NAMES: Record<MetaProjection, string> = {
  orthographic: '3D地球儀',
  laea: 'LAEA',
  aeqd: 'AEQD',
};

export function kindOfMeta(p: MetaProjection): ProjectionKind {
  return p === 'orthographic' ? 'ortho' : p;
}

/** 書き出しの枠（出力 px 基準）から、画像の四辺の平面座標を求める */
export function planeBoundsOfFrame(f: { zoom: number; cx: number; cy: number }, width: number, height: number): PlaneBounds {
  return {
    minX: -f.cx / f.zoom,
    maxX: (width - f.cx) / f.zoom,
    minY: (f.cy - height) / f.zoom,
    maxY: f.cy / f.zoom,
  };
}

const fmtLat = (v: number) => `${Math.abs(v).toFixed(1)}°${v < 0 ? 'S' : 'N'}`;
const fmtLon = (v: number) => `${Math.abs(v).toFixed(1)}°${v < 0 ? 'W' : 'E'}`;

/** 一覧に出す名前（例: 北極 90.0°N, 0.0°E / 3D地球儀、高緯度 65.0°N, 120.0°E・回転 35.0° / LAEA） */
export function projectionMetaLabel(m: Pick<ProjectionExportMeta, 'projection' | 'centerLatDeg' | 'centerLonDeg' | 'rotationDeg'>): string {
  const pole = m.centerLatDeg >= 89.95 ? '北極 ' : m.centerLatDeg <= -89.95 ? '南極 ' : '';
  const rot = Math.abs(m.rotationDeg) >= 0.05 ? `・回転 ${m.rotationDeg.toFixed(1)}°` : '';
  return `${pole}${fmtLat(m.centerLatDeg)}, ${fmtLon(m.centerLonDeg)}${rot} / ${META_PROJECTION_NAMES[m.projection]}`;
}

/** 書き出しの視点と枠から復元用メタデータを作る */
export function buildProjectionExportMeta(o: {
  state: { kind: ProjectionKind; lat0: number; lon0: number; rot: number };
  frame: { zoom: number; cx: number; cy: number };
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  createdAt?: Date;
  fileName?: string;
  sourceName?: string;
  exportKind?: ProjectionExportMeta['exportKind'];
}): ProjectionExportMeta {
  const base = {
    projection: META_PROJECTION_OF[o.state.kind],
    centerLatDeg: o.state.lat0,
    centerLonDeg: o.state.lon0,
    rotationDeg: o.state.rot,
  };
  const meta: ProjectionExportMeta = {
    format: PROJECTION_META_FORMAT,
    version: PROJECTION_META_VERSION,
    createdAt: (o.createdAt ?? new Date()).toISOString(),
    label: projectionMetaLabel(base),
    ...base,
    planeBounds: planeBoundsOfFrame(o.frame, o.width, o.height),
    imageWidth: o.width,
    imageHeight: o.height,
    sourceWidth: o.sourceWidth,
    sourceHeight: o.sourceHeight,
  };
  if (o.fileName) meta.fileName = o.fileName;
  if (o.sourceName) meta.sourceName = o.sourceName;
  if (o.exportKind) meta.exportKind = o.exportKind;
  return meta;
}

/** メタデータの回転行列（書き出しと同じ） */
export function metaRotation(m: ProjectionExportMeta): Mat3 {
  return rotationMatrix(m.centerLatDeg, m.centerLonDeg, m.rotationDeg);
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isDim = (v: unknown): v is number => isNum(v) && Number.isInteger(v) && v >= 1 && v <= 1_000_000;

/** JSON（.proj.json や手動入力）を検証して ProjectionExportMeta にする */
export function parseProjectionExportMeta(raw: unknown): { meta: ProjectionExportMeta } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'JSON の中身がオブジェクトではありません。' };
  const r = raw as Record<string, unknown>;
  if (r.format !== undefined && r.format !== PROJECTION_META_FORMAT)
    return { error: 'このツールの復元用メタデータ（.proj.json）ではありません。' };
  const projRaw = r.projection === 'ortho' ? 'orthographic' : r.projection;
  if (projRaw !== 'orthographic' && projRaw !== 'laea' && projRaw !== 'aeqd')
    return { error: 'projection は orthographic / laea / aeqd のいずれかにしてください。' };
  for (const k of ['centerLatDeg', 'centerLonDeg', 'rotationDeg'] as const)
    if (!isNum(r[k])) return { error: `${k} が数値ではありません。` };
  if ((r.centerLatDeg as number) < -90 || (r.centerLatDeg as number) > 90) return { error: 'centerLatDeg は -90〜90 にしてください。' };
  const b = r.planeBounds as Record<string, unknown> | undefined;
  if (!b || typeof b !== 'object' || !['minX', 'maxX', 'minY', 'maxY'].every((k) => isNum(b[k])))
    return { error: 'planeBounds（minX, maxX, minY, maxY）が数値ではありません。' };
  if (!((b.minX as number) < (b.maxX as number) && (b.minY as number) < (b.maxY as number)))
    return { error: 'planeBounds は min < max にしてください。' };
  for (const k of ['imageWidth', 'imageHeight', 'sourceWidth', 'sourceHeight'] as const)
    if (!isDim(r[k])) return { error: `${k} は 1 以上の整数にしてください。` };
  const base = {
    projection: projRaw as MetaProjection,
    centerLatDeg: r.centerLatDeg as number,
    centerLonDeg: r.centerLonDeg as number,
    rotationDeg: r.rotationDeg as number,
  };
  const meta: ProjectionExportMeta = {
    format: PROJECTION_META_FORMAT,
    version: isNum(r.version) ? r.version : PROJECTION_META_VERSION,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(0).toISOString(),
    label: typeof r.label === 'string' && r.label.trim() ? r.label : projectionMetaLabel(base),
    ...base,
    planeBounds: { minX: b.minX as number, maxX: b.maxX as number, minY: b.minY as number, maxY: b.maxY as number },
    imageWidth: r.imageWidth as number,
    imageHeight: r.imageHeight as number,
    sourceWidth: r.sourceWidth as number,
    sourceHeight: r.sourceHeight as number,
  };
  if (typeof r.fileName === 'string') meta.fileName = r.fileName;
  if (typeof r.sourceName === 'string') meta.sourceName = r.sourceName;
  if (r.exportKind === 'highres' || r.exportKind === 'native' || r.exportKind === 'maritime') meta.exportKind = r.exportKind;
  return { meta };
}

/** 書き出した PNG のファイル名 → サイドカー JSON のファイル名（foo.png → foo.proj.json） */
export function metaSidecarName(pngName: string): string {
  return `${pngName.replace(/\.png$/i, '')}.proj.json`;
}

export interface EditedFit {
  /** 編集済み画像 px / 書き出し時の px（横・縦） */
  scaleX: number;
  scaleY: number;
  /** 縦横比が書き出し時と違う（1 px の丸めを超えてずれている） */
  aspectMismatch: boolean;
  /** 縦横比のずれ（相対値） */
  aspectError: number;
}

/** 編集済み画像の大きさが書き出し時とどう違うか（拡大して描き込んでも、縦横比が同じなら位置は合う） */
export function editedImageFit(meta: Pick<ProjectionExportMeta, 'imageWidth' | 'imageHeight'>, w: number, h: number): EditedFit {
  const scaleX = w / meta.imageWidth;
  const scaleY = h / meta.imageHeight;
  const aspectError = Math.abs(scaleX / scaleY - 1);
  // 拡大・縮小で丸めた 1 px のずれは許す
  const tol = Math.max(1 / meta.imageWidth, 1 / meta.imageHeight, 1 / w, 1 / h) * 1.01;
  return { scaleX, scaleY, aspectMismatch: aspectError > tol, aspectError };
}

/** 中心の 1 px が何度か（ヒント表示用） */
export function metaDegPerPx(m: ProjectionExportMeta): number {
  return ((m.planeBounds.maxX - m.planeBounds.minX) / m.imageWidth) * RAD2DEG;
}
