/**
 * 地図を描くパラメータを 1 か所で組み立てる（画面の描画とすべての PNG 書き出しで同じ関数を使う）。
 *
 * - 視点（図法・中心・回転・範囲／正距円筒の表示）は lib/geo/outputProjection の ViewSpec。
 * - 見た目（レイヤー構成・海の透過・切り抜き・ハイライト・領海 EEZ・補間・表示用テクスチャ）は mapLook。
 * - 重ね描き（グリッド・スケールバー・海岸線・計測線）は overlayCommon。
 *
 * 画面と書き出しで意図して違うのは、ハイライト（画面はホバーも含む／書き出しは「強調」を選んだときの選択だけ）と
 * 減光の条件、背景（画面は市松模様／書き出しは指定色）だけで、それも呼び出し側が明示的に渡す。
 */

import type { ThemeMode, AppState } from '../../store/appStore';
import { earthOverlayParam } from '../../store/compareActions';
import { displayBaseKey, useDisplayVariantStore } from '../../store/displayVariantStore';
import { maritimeOverlay } from '../../store/maritimeActions';
import { highlightStyleOf, mapHighlightKey, selectionMaskRef } from '../../store/selectionActions';
import type { ProjectionFrame } from '../../lib/geo/projection';
import type { ViewSpec } from '../../lib/geo/outputProjection';
import { buildBoundaryLayers } from './boundaryLayers';
import { compareLayers } from './compareDraw';
import type {
  DimMode,
  EarthOverlay,
  HighlightStyle,
  MaritimeOverlay,
  ProjectionView,
  RenderLayer,
  SelectionMaskRef,
  View,
} from './glRenderer';
import { waterHiddenKeys } from './hiddenKeys';

/** 描画するレイヤー（下に重ねる参照 → 計測対象 → 上に重ねる参照） */
export function renderLayers(s: Pick<AppState, 'overlays' | 'target'>): RenderLayer[] {
  const layers: RenderLayer[] = [];
  for (const o of s.overlays) if (o.visible && o.placement === 'below') layers.push({ id: o.id, opacity: o.opacity, isTarget: false });
  if (s.target) layers.push({ id: s.target.id, opacity: 1, isTarget: true });
  for (const o of s.overlays) if (o.visible && o.placement === 'above') layers.push({ id: o.id, opacity: o.opacity, isTarget: false });
  return layers;
}

export interface MapLook {
  layers: RenderLayer[];
  highlightKey: number | null;
  selection: SelectionMaskRef | null;
  dim: DimMode;
  isolateKey: number | null;
  hiddenKeys: ReadonlySet<number> | null;
  smooth: boolean;
  maritime: MaritimeOverlay | null;
  highlightStyle: HighlightStyle;
  /** 計測対象の色の代わりに描く表示用テクスチャ（衛星写真など）。測定データの色で描くなら null */
  base: string | null;
  /** 地図の上に重ねる地球全体（「地球と比べる」） */
  earth: EarthOverlay | null;
}

/** いま選ばれている表示用テクスチャ（画面と書き出しで同じ） */
const baseOf = (s: AppState): string | null => displayBaseKey(useDisplayVariantStore.getState(), s.target?.id);

const dimFor = (on: boolean, theme: ThemeMode): DimMode => (on ? (theme === 'light' ? 'lighten' : 'darken') : 'none');

/** 画面の見た目（ホバー中の行もハイライト。切り抜きは図法ビューだけ） */
export function screenLook(s: AppState, isProjection: boolean): MapLook {
  const theme = s.settings.theme;
  return {
    layers: renderLayers(s),
    highlightKey: mapHighlightKey(s),
    selection: s.target ? selectionMaskRef(s) : null,
    dim: dimFor(s.settings.dimOthers, theme),
    isolateKey: isProjection && s.projOptions.isolate && s.target ? s.selectedKey : null,
    hiddenKeys: waterHiddenKeys(s),
    smooth: !s.settings.pixelated,
    maritime: maritimeOverlay(theme),
    highlightStyle: highlightStyleOf(s.settings),
    base: baseOf(s),
    earth: earthOverlayParam(),
  };
}

/**
 * 書き出しの見た目。emphasize なら選択中の対象を画面と同じ蛍光色で示し、ほかを背景に合わせて暗く／薄くする。
 * 切り抜き（選択中の色だけ）は書き出しの設定どおり（図法でも正距円筒でも）。
 */
export function exportLook(s: AppState, theme: ThemeMode, emphasize: boolean): MapLook {
  const selection = emphasize && s.target ? selectionMaskRef(s) : null;
  const highlightKey = emphasize && s.target ? s.selectedKey : null;
  return {
    layers: renderLayers(s),
    highlightKey,
    selection,
    dim: dimFor(emphasize && !!s.target && (s.selectedKey !== null || selection !== null), theme),
    isolateKey: s.projOptions.isolate && s.selectedKey !== null && s.target ? s.selectedKey : null,
    hiddenKeys: waterHiddenKeys(s),
    smooth: !s.settings.pixelated,
    maritime: maritimeOverlay(theme),
    highlightStyle: highlightStyleOf(s.settings),
    base: baseOf(s),
    earth: earthOverlayParam(),
  };
}

/** 重ね描きの共通部分（画面と書き出しで同じ） */
export function overlayCommon(s: AppState) {
  return {
    gridStep: s.settings.gridStep,
    radiusKm: s.settings.radiusKm,
    measurements: s.measurements,
    boundaries: buildBoundaryLayers(s),
    compare: compareLayers(s.settings.radiusKm),
    areaPolygon: s.tab === 'coast' ? s.areaFilter : null,
  };
}

/** ViewSpec を GPU に渡す形にする（図法なら枠、正距円筒なら表示） */
export function gpuView(spec: ViewSpec): { projection: ProjectionView | null; view: View | undefined } {
  if (spec.output === 'equirect') return { projection: null, view: spec.view };
  const f: ProjectionFrame = spec.frame;
  return { projection: { kind: f.kind, m: f.m, zoom: f.zoom, cx: f.cx, cy: f.cy }, view: undefined };
}
