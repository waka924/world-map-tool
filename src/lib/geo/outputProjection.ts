/**
 * 描画・書き出しの「視点」を 1 か所で決める（画面と書き出しで同じ関数を使う）。
 *
 * - 図法（LAEA / AEQD / 3D 地球儀）は projectionFrame（中心・回転・範囲）をそのまま出力サイズへ拡大したもの。
 *   画面は出力 = 画面サイズ（倍率 1）でこの関数を通るので、書き出しと必ず同じ図法・中心・回転・範囲になる。
 * - 正距円筒は 2D 地図の表示（画像 px → 画面 px の拡大・平行移動）を出力サイズへ拡大したもの。
 * - 原寸（元画像の地上縮尺）は、図法の中心での 1 出力 px が元画像の 1 px（πR/H km）と同じ長さになる倍率。
 *
 * どの出力も「論理座標（画面の CSS px 相当）」と「出力 px」の 2 つを持つ。
 * 線の太さ・文字は論理座標で描いて k 倍し、画面で見ている見た目の比率を保つ。
 */

import { imageToLatLon, latLonToImage, type LatLon } from './coords';
import {
  latLonToScreenProj,
  projectionFrame,
  screenToLatLonProj,
  type ProjectionFrame,
  type ProjectionKind,
  type ProjectionState,
} from './projection';

/** 書き出しの図法（正距円筒 = 元画像そのままの図法） */
export type OutputProjection = 'equirect' | ProjectionKind;

/** 書き出す図法の選び方：いまの表示に合わせる / 常に正距円筒 */
export type ExportProjectionTarget = 'current' | 'equirect';

export const OUTPUT_PROJECTIONS: readonly OutputProjection[] = ['equirect', 'laea', 'aeqd', 'ortho'];

/** ボタンやメッセージに出す短い名前 */
export const OUTPUT_PROJECTION_NAMES: Record<OutputProjection, string> = {
  equirect: '正距円筒',
  laea: 'LAEA',
  aeqd: 'AEQD',
  ortho: '3D地球儀',
};

/** ファイル名に付ける図法の印 */
export const OUTPUT_PROJECTION_SUFFIX: Record<OutputProjection, string> = {
  equirect: 'equirect',
  laea: 'laea',
  aeqd: 'aeqd',
  ortho: 'ortho',
};

/** いまの表示と選択から、書き出す図法を決める（2D 地図の表示中の「現在の表示」は正距円筒） */
export function resolveOutputProjection(
  viewMode: 'map' | 'projection',
  kind: ProjectionKind,
  target: ExportProjectionTarget,
): OutputProjection {
  if (target === 'equirect' || viewMode !== 'projection') return 'equirect';
  return kind;
}

export interface Size {
  w: number;
  h: number;
}

/** 2D（正距円筒）の表示：画像 px → 座標（scale 倍して ox, oy だけずらす） */
export interface EquirectView {
  scale: number;
  ox: number;
  oy: number;
}

interface SpecBase {
  /** 出力サイズ（px） */
  width: number;
  height: number;
  /** 論理座標 1 単位 = 出力の k px（線の太さ・文字の大きさの倍率） */
  k: number;
  /** 論理座標でのサイズ（= 出力サイズ / k） */
  logicalW: number;
  logicalH: number;
}

export interface ProjectionViewSpec extends SpecBase {
  output: ProjectionKind;
  /** 出力 px 基準の枠（GPU に渡す） */
  frame: ProjectionFrame;
  /** 論理座標基準の枠（重ね描きに渡す） */
  logical: ProjectionFrame;
}

export interface EquirectViewSpec extends SpecBase {
  output: 'equirect';
  /** 出力 px 基準の表示（GPU に渡す） */
  view: EquirectView;
  /** 論理座標基準の表示（重ね描きに渡す） */
  logical: EquirectView;
}

export type ViewSpec = ProjectionViewSpec | EquirectViewSpec;

/** 書き出しサイズ ÷ 画面の地図サイズ（線の太さの倍率）。極端な値は抑える */
export function lineScale(out: Size, ref: Size): number {
  return Math.min(16, Math.max(0.5, Math.min(out.w, out.h) / Math.max(1, Math.min(ref.w, ref.h))));
}

const scaleFrame = (f: ProjectionFrame, k: number): ProjectionFrame => ({ ...f, zoom: f.zoom * k, cx: f.cx * k, cy: f.cy * k });

/**
 * 図法の視点（画面・書き出し共通）。出力サイズ out に、画面サイズ ref で見ている図・範囲を描く。
 * 範囲（fov）は出力の短辺の半分に収める中心角なので、縦横比が違っても中心・回転・範囲は変わらない。
 * 画面の描画は out = ref（k = 1）で呼ぶ。
 */
export function projectionViewSpec(s: ProjectionState, out: Size, ref: Size = out): ProjectionViewSpec {
  const k = out.w === ref.w && out.h === ref.h ? 1 : lineScale(out, ref);
  const logicalW = out.w / k;
  const logicalH = out.h / k;
  const logical = projectionFrame(s, logicalW, logicalH);
  return { output: s.kind, width: out.w, height: out.h, k, logicalW, logicalH, frame: scaleFrame(logical, k), logical };
}

/** 元画像の地上縮尺：1 px あたりの km（正距円筒の縦方向 πR/H） */
export function nativeKmPerPx(radiusKm: number, imageHeight: number): number {
  return (Math.PI * radiusKm) / imageHeight;
}

/**
 * 図法の原寸書き出し：画面の範囲（ref で見ている中心・回転・範囲）を、中心での縮尺が元画像と同じ
 * πR/H km/px になる大きさで描く。方位図法はどれも中心で縮尺 1 なので、平面 1 単位（= R km）が H/π px。
 * 出力サイズはこの倍率で画面を拡大した大きさ（四捨五入）。
 */
export function nativeProjectionSpec(s: ProjectionState, imageHeight: number, ref: Size): ProjectionViewSpec {
  const screen = projectionFrame(s, ref.w, ref.h);
  const zoom = imageHeight / Math.PI;
  const ratio = zoom / screen.zoom;
  const width = Math.max(1, Math.round(ref.w * ratio));
  const height = Math.max(1, Math.round(ref.h * ratio));
  const frame: ProjectionFrame = { kind: s.kind, m: screen.m, zoom, cx: width / 2, cy: height / 2 };
  const k = lineScale({ w: width, h: height }, ref);
  return { output: s.kind, width, height, k, logicalW: width / k, logicalH: height / k, frame, logical: scaleFrame(frame, 1 / k) };
}

/**
 * 2D 地図（正距円筒）の視点：画面 ref に表示している view を、中心をそろえて出力サイズ out に描く。
 * 拡大率は図法と同じく短辺の比（lineScale）。画面の描画は out = ref で呼ぶ。
 */
export function equirectViewSpec(view: EquirectView, out: Size, ref: Size = out): EquirectViewSpec {
  const k = out.w === ref.w && out.h === ref.h ? 1 : lineScale(out, ref);
  const logicalW = out.w / k;
  const logicalH = out.h / k;
  const logical = { scale: view.scale, ox: view.ox + (logicalW - ref.w) / 2, oy: view.oy + (logicalH - ref.h) / 2 };
  return {
    output: 'equirect',
    width: out.w,
    height: out.h,
    k,
    logicalW,
    logicalH,
    view: { scale: logical.scale * k, ox: logical.ox * k, oy: logical.oy * k },
    logical,
  };
}

/** 正距円筒の世界全体を出力サイズに収める（縦横比が 2:1 でなければ上下か左右に余白） */
export function equirectWholeSpec(worldW: number, worldH: number, out: Size, ref: Size): EquirectViewSpec {
  const k = lineScale(out, ref);
  const logicalW = out.w / k;
  const logicalH = out.h / k;
  const scale = Math.min(logicalW / worldW, logicalH / worldH);
  const logical = { scale, ox: (logicalW - worldW * scale) / 2, oy: (logicalH - worldH * scale) / 2 };
  return {
    output: 'equirect',
    width: out.w,
    height: out.h,
    k,
    logicalW,
    logicalH,
    view: { scale: scale * k, ox: logical.ox * k, oy: logical.oy * k },
    logical,
  };
}

/**
 * 出力 px の点 → 緯度経度（地図の外なら null）。GPU が画素ごとに引く写像の CPU 版。
 * worldW, worldH は正距円筒の世界の大きさ（計測対象の画像 px）。
 */
export function outputToLatLon(spec: ViewSpec, x: number, y: number, worldW: number, worldH: number): LatLon | null {
  if (spec.output !== 'equirect') return screenToLatLonProj(spec.frame, x, y);
  const u = (x - spec.view.ox) / spec.view.scale;
  const v = (y - spec.view.oy) / spec.view.scale;
  if (u < 0 || v < 0 || u >= worldW || v >= worldH) return null;
  return imageToLatLon(u, v, worldW, worldH);
}

/** 緯度経度 → 出力 px（図法で見えない側なら null） */
export function latLonToOutput(spec: ViewSpec, p: LatLon, worldW: number, worldH: number): { x: number; y: number } | null {
  if (spec.output !== 'equirect') return latLonToScreenProj(spec.frame, p);
  const { u, v } = latLonToImage(p, worldW, worldH);
  return { x: spec.view.ox + u * spec.view.scale, y: spec.view.oy + v * spec.view.scale };
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, '-');

/**
 * 書き出しファイル名：{元の名前}_{図法}[_{種類}][_{選択}]_{幅}x{高さ}[_{日時}].png
 * 図法の印（_equirect / _laea / _aeqd / _ortho）は必ず元の名前の直後に付ける。
 */
export function exportFileName(o: {
  baseName: string;
  output: OutputProjection;
  variant?: string;
  selection?: string;
  width: number;
  height: number;
  stamp?: string;
}): string {
  const base = o.baseName.replace(/\.png$/i, '') || 'map';
  const parts = [base, OUTPUT_PROJECTION_SUFFIX[o.output], o.variant, o.selection, `${o.width}x${o.height}`, o.stamp].filter(
    (v): v is string => !!v,
  );
  return `${safe(parts.join('_'))}.png`;
}
