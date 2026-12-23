/**
 * 作業場所（ローカル／プリセット）の切り替え。
 *
 * 保存先（localStorage の名前空間）を差し替え、マップごとの状態を既定値に戻してから、各ストアを新しい保存先から読み直す。
 * 切り替えの途中は書き込みを止める（前の作業の値を新しい保存先に書かない／新しい保存先の値で前の保存先を上書きしない）。
 */

import { DEFAULT_LAND_SETTINGS } from '../lib/land/landTable';
import { DEFAULT_MARITIME_SETTINGS } from '../lib/maritime/settings';
import { withMapParam } from '../lib/preset/presetUrl';
import { LOCAL_NS, nsKey } from '../lib/workspace/nsStorage';
import { EARTH_MEAN_RADIUS_KM } from '../lib/geo/constants';
import { APP_STORE_KEY, DEFAULT_COAST_EPS_KM, DEFAULT_PROJECTION, useAppStore } from './appStore';
import { removeRegionMap } from './boundaryActions';
import { COMPARE_STORE_KEY, EMPTY_COMPARE, useCompareStore } from './compareStore';
import { LAND_STORE_KEY, useLandStore } from './landStore';
import { MARITIME_STORE_KEY, useMaritimeStore } from './maritimeStore';
import { usePresetStore } from './presetStore';
import { getWorkspaceNs, safeLocalStorage, setWorkspaceNs, setWorkspacePaused } from './workspaceNs';

/** 名前空間ごとに保存するストアのキー（uiStore は画面の配置なので全体で共通） */
export const NAMESPACED_KEYS = [APP_STORE_KEY, LAND_STORE_KEY, MARITIME_STORE_KEY, COMPARE_STORE_KEY] as const;

/** マップごとの保存項目を既定値に戻す（保存がない名前空間に切り替えたとき、前の作業の値が残らないように） */
export function resetPerMapState(): void {
  useAppStore.setState((s) => ({
    palette: {},
    measurements: [],
    selectedMeasurementId: null,
    draft: null,
    coastEpsKm: DEFAULT_COAST_EPS_KM,
    waterMeta: {},
    regionPalette: {},
    boundaryRecords: [],
    projection: DEFAULT_PROJECTION,
    settings: { ...s.settings, radiusKm: EARTH_MEAN_RADIUS_KM },
  }));
  useLandStore.setState({ settings: DEFAULT_LAND_SETTINGS, meta: {} });
  useMaritimeStore.setState({ settings: DEFAULT_MARITIME_SETTINGS, bodies: {} });
  useCompareStore.setState(EMPTY_COMPARE);
}

async function rehydrateAll(): Promise<void> {
  await useAppStore.persist.rehydrate();
  await useLandStore.persist.rehydrate();
  await useMaritimeStore.persist.rehydrate();
  await useCompareStore.persist.rehydrate();
}

/** 保存先を ns に切り替え、各ストアをその保存先から読み直す */
export async function switchWorkspace(ns: string): Promise<void> {
  setWorkspacePaused(true);
  try {
    setWorkspaceNs(ns);
    resetPerMapState();
    await rehydrateAll();
  } finally {
    setWorkspacePaused(false);
  }
}

/** 名前空間の保存データを消してマップごとの状態を既定値に戻す（プリセットの初期設定に戻すとき） */
export function clearWorkspaceData(ns: string): void {
  const kv = safeLocalStorage();
  setWorkspacePaused(true);
  try {
    if (kv && ns !== LOCAL_NS) for (const k of NAMESPACED_KEYS) kv.removeItem(nsKey(k, ns));
    resetPerMapState();
  } finally {
    setWorkspacePaused(false);
  }
}

/** アドレスバーの ?map= を書き換える（履歴は増やさない） */
export function replaceMapParam(id: string | null): void {
  if (typeof history === 'undefined') return;
  const next = withMapParam(location.href, id);
  if (next !== location.href) history.replaceState(history.state, '', next);
}

/**
 * プリセットを閉じてローカル作業に戻る（利用者が自分の PNG を読み込んだとき）。
 * ローカルのパレット・計測を読み直し、URL から ?map を外す。プリセットの海域区分マップは外す。
 */
export async function leavePresetForLocal(): Promise<void> {
  const wasPreset = usePresetStore.getState().current !== null;
  if (getWorkspaceNs() !== LOCAL_NS) await switchWorkspace(LOCAL_NS);
  else setWorkspacePaused(false);
  if (wasPreset) {
    usePresetStore.setState({ current: null });
    if (useAppStore.getState().regionMap) await removeRegionMap();
  }
  replaceMapParam(null);
}
