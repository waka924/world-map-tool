/**
 * 「地球と比べる」：いま開いている地図（架空世界）の上に、地球全体や実在の国・大陸を重ねる。
 * 地図の画像・面積の集計・計測には触れない（表示と書き出しに重ねるだけ）。
 */

import { ensureBaseImage } from '../components/map/displayTextures';
import { fitsPlanet, MAX_PLACED, parseShapes, SHAPE_COLORS, type PlacedShape } from '../lib/compare/shapes';
import { newId } from '../lib/model';
import { resolveDisplayVariants } from '../lib/preset/displayVariants';
import { findPreset } from '../lib/preset/manifest';
import { manifestUrl, resolvePresetAsset } from '../lib/preset/presetUrl';
import { imageToLatLon } from '../lib/geo/coords';
import { useAppStore, useCursorStore } from './appStore';
import { useCompareStore, type EarthOverlayMode } from './compareStore';
import { usePresetStore } from './presetStore';

const get = useCompareStore.getState;
const set = useCompareStore.setState;
const toast = (kind: 'error' | 'info', text: string) => useAppStore.getState().toast(kind, text);

// --- 地球全体 ---------------------------------------------------------------

const VARIANT_OF: Record<Exclude<EarthOverlayMode, 'off'>, string> = {
  land: 'binary',
  satellite: 'satellite',
  satellite_labeled: 'satellite_labeled',
};

/** 地球全体の重ね方を選ぶ（画像は初めて選んだときに取得し、2 回目以降はすぐ切り替わる） */
export async function setEarthOverlay(mode: EarthOverlayMode): Promise<void> {
  if (mode === 'off') {
    set({ earthMode: 'off', earthShown: null, earthLoading: false });
    return;
  }
  const { maps, manifestHref } = usePresetStore.getState();
  const entry = findPreset({ maps }, 'earth');
  const v = entry && manifestHref ? resolveDisplayVariants(entry, manifestHref)?.variants.find((x) => x.id === VARIANT_OF[mode]) : null;
  if (!v) {
    toast('error', '地球の画像の一覧を読み込めていないため、重ねられません。ページを再読み込みしてください。');
    return;
  }
  set({ earthMode: mode, earthLoading: true });
  try {
    await ensureBaseImage(v.url);
    if (get().earthMode === mode) set({ earthShown: { mode, key: v.url }, earthLoading: false });
  } catch (e) {
    if (get().earthMode !== mode) return;
    set({ earthMode: get().earthShown?.mode ?? 'off', earthLoading: false });
    toast('error', `地球を重ねられませんでした: ${(e as Error).message}`);
  }
}

/** 画面と書き出しで使う、地球の重ね描き（なければ null） */
export function earthOverlayParam(): { key: string; land: boolean; opacity: number } | null {
  const s = get();
  return s.earthShown ? { key: s.earthShown.key, land: s.earthShown.mode === 'land', opacity: s.earthOpacity } : null;
}

// --- 実在の国・大陸 ----------------------------------------------------------

let loading: Promise<void> | null = null;

/** 輪郭データを取得する（1 回だけ。失敗したら次の呼び出しで再試行する） */
export function ensureShapes(): Promise<void> {
  if (get().shapes) return Promise.resolve();
  loading ??= (async () => {
    set({ shapesError: null });
    try {
      const res = await fetch(resolvePresetAsset('earth/shapes.json', manifestUrl(import.meta.env.BASE_URL, location.href)));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      set({ shapes: new Map(parseShapes(await res.json()).map((s) => [s.id, s])) });
    } catch (e) {
      set({ shapesError: (e as Error).message });
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** いま見えている範囲の中心（輪郭を置く場所） */
function viewCenter(): { lat: number; lon: number } {
  const s = useAppStore.getState();
  if (s.viewMode === 'projection') return { lat: s.projection.lat0, lon: s.projection.lon0 };
  const v = useCursorStore.getState().view2d;
  const w = s.target ?? s.overlays[0];
  if (!v || !w) return { lat: 0, lon: 0 };
  const u = Math.min(w.width, Math.max(0, (v.cssW / 2 - v.ox) / v.scale));
  const t = Math.min(w.height, Math.max(0, (v.cssH / 2 - v.oy) / v.scale));
  return imageToLatLon(u, t, w.width, w.height);
}

/** 実在の国・大陸を、いま見えている範囲の中心に置く */
export function addShape(shapeId: string): void {
  const s = get();
  const shape = s.shapes?.get(shapeId);
  if (!shape) return;
  if (s.placed.length >= MAX_PLACED) {
    toast('error', `置けるのは ${MAX_PLACED} 個までです。`);
    return;
  }
  if (!fitsPlanet(shape, useAppStore.getState().settings.radiusKm)) {
    toast('error', `「${shape.name}」は、この惑星の大きさには収まりません（惑星半径が小さすぎます）。`);
    return;
  }
  // まだ使っていない色を優先する
  const color = SHAPE_COLORS.find((c) => !s.placed.some((p) => p.color === c)) ?? SHAPE_COLORS[s.placed.length % SHAPE_COLORS.length];
  const p: PlacedShape = { uid: newId(), shapeId, ...viewCenter(), bearing: 0, color };
  set({ placed: [...s.placed, p], selectedUid: p.uid });
}

export function updateShape(uid: string, patch: Partial<Omit<PlacedShape, 'uid' | 'shapeId'>>): void {
  set((s) => ({ placed: s.placed.map((p) => (p.uid === uid ? { ...p, ...patch } : p)) }));
}

export function removeShape(uid: string): void {
  set((s) => ({ placed: s.placed.filter((p) => p.uid !== uid), selectedUid: s.selectedUid === uid ? null : s.selectedUid }));
}

export function clearShapes(): void {
  set({ placed: [], selectedUid: null });
}
