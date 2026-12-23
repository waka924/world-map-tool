/**
 * 表示用テクスチャ（表）の切り替え。
 *
 * 測定（面積・連結成分・領海/EEZ・クリック判定）は常に測定用 PNG（裏）から作ったデータを使い、ここでは画面と
 * 図法書き出しに描く色の出どころだけを変える。選択・計測線・領海の重ね描き・視点・図法のストアには触れないので、
 * 切り替えても何もリセットされない。
 *
 * - 測定用 PNG と同じ候補（二値）は追加のダウンロードなしで即時。
 * - 画像の候補（衛星写真など）は、初めて選ばれたときに取得して GPU に載せる（それまでは前の表示のまま）。
 *   取得済み・転送済みの候補は 2 回目以降すぐに切り替わる。
 */

import { ensureBaseImage, isBaseImageUploading, type BaseImageLoader } from '../components/map/displayTextures';
import { layerRenderer } from '../components/map/layerUpload';
import { resolveDisplayVariants } from '../lib/preset/displayVariants';
import type { PresetEntry } from '../lib/preset/manifest';
import { useAppStore } from './appStore';
import { useCompareStore } from './compareStore';
import {
  displayBaseKey,
  EMPTY_DISPLAY_VARIANTS,
  useDisplayVariantStore,
  variantsActive,
  type DisplayVariantState,
  type VariantStatus,
} from './displayVariantStore';

const get = () => useDisplayVariantStore.getState();
const set = (patch: Partial<DisplayVariantState>) => useDisplayVariantStore.setState(patch);
const setStatus = (id: string, st: VariantStatus) => set({ status: { ...get().status, [id]: st } });

/** 候補を外す（候補のないマップを開いたとき） */
export function clearDisplayVariants(): void {
  set({ ...EMPTY_DISPLAY_VARIANTS });
}

/**
 * プリセットを開いたあとに呼ぶ：候補を解決し、既定の候補を表示する。
 * 既定が画像の候補なら、読み込みが終わるまでは測定データの色で描く。
 */
export function initDisplayVariants(
  entry: PresetEntry,
  manifestHref: string,
  targetId: string,
  loader: BaseImageLoader = ensureBaseImage,
): void {
  const r = resolveDisplayVariants(entry, manifestHref);
  if (!r) {
    clearDisplayVariants();
    return;
  }
  const status: Record<string, VariantStatus> = {};
  for (const v of r.variants) status[v.id] = { state: v.kind === 'measure' ? 'ready' : 'idle', ratio: null };
  const measure = r.variants.find((v) => v.kind === 'measure')?.id ?? null;
  const first = r.variants.find((v) => v.id === r.defaultId)!;
  const shown = first.kind === 'measure' ? first.id : measure;
  set({ targetId, presetId: entry.id, variants: r.variants, selected: shown, shown, status });
  if (first.kind === 'image') void selectDisplayVariant(first.id, loader);
}

/** 候補を選ぶ。画像の候補は取得・転送が終わってから画面が切り替わる */
export async function selectDisplayVariant(id: string, loader: BaseImageLoader = ensureBaseImage): Promise<void> {
  const st = get();
  const v = st.variants.find((x) => x.id === id);
  if (!v) return;
  if (st.selected === id && st.shown === id) return;
  set({ selected: id });
  if (v.kind === 'measure') {
    set({ shown: id });
    return;
  }
  const targetId = st.targetId;
  const first = st.status[id]?.state !== 'ready';
  if (first) setStatus(id, { state: 'loading', ratio: null });
  try {
    await loader(v.url, (ratio) => {
      if (get().targetId === targetId && get().status[id]?.state === 'loading') setStatus(id, { state: 'loading', ratio });
    });
    const now = get();
    if (now.targetId !== targetId) return; // 待っている間に別の地図を開いた
    setStatus(id, { state: 'ready', ratio: 1 });
    if (now.selected === id) set({ shown: id });
  } catch (e) {
    const now = get();
    if (now.targetId !== targetId) return;
    const msg = (e as Error).message;
    setStatus(id, { state: 'error', ratio: null, error: msg });
    if (now.selected === id) set({ selected: now.shown });
    useAppStore.getState().toast('error', `「${v.title}」を表示できませんでした: ${msg}`);
  }
}

/** 一度だけ載せ直しに失敗した key（同じエラーを毎フレーム繰り返さない） */
const reloadFailed = new Set<string>();

/**
 * 地図の描画ごとに呼ぶ（MapCanvas のテクスチャ同期から）。
 * - いまの計測対象に関係のない表示用テクスチャを GPU から捨てる（別の地図を読み込んだときなど）。
 * - 画面に出す候補が GPU になければ（コンテキストの復帰・描画の作り直し）、取得済みの画像から載せ直す。
 */
export function syncDisplayTextures(targetId: string | null, onReady: () => void): void {
  const r = layerRenderer();
  if (!r || r.isLost) return;
  const s = get();
  const active = variantsActive(s, targetId);
  const keep = new Set<string>();
  if (active) {
    for (const v of s.variants) {
      if (v.kind === 'image' && (s.status[v.id]?.state === 'ready' || v.id === s.selected)) keep.add(v.url);
    }
  }
  // 「地球と比べる」で重ねている地球の画像。失われていたら載せ直す
  const { earthShown, earthLoading } = useCompareStore.getState();
  if (earthShown) {
    keep.add(earthShown.key);
    if (!r.hasBaseImage(earthShown.key) && !isBaseImageUploading(earthShown.key) && !reloadFailed.has(earthShown.key)) {
      const key = earthShown.key;
      ensureBaseImage(key).then(onReady, () => reloadFailed.add(key));
    }
  }
  if (!earthLoading) for (const k of r.baseImageKeys()) if (!keep.has(k) && !isBaseImageUploading(k)) r.removeBaseImage(k);
  const key = displayBaseKey(s, targetId);
  if (!key || r.hasBaseImage(key) || isBaseImageUploading(key) || reloadFailed.has(key)) return;
  ensureBaseImage(key).then(onReady, (e: unknown) => {
    reloadFailed.add(key);
    // 測定データの色に戻す
    const now = get();
    const measure = now.variants.find((v) => v.kind === 'measure')?.id ?? null;
    if (displayBaseKey(now, targetId) === key) set({ shown: measure, selected: measure });
    useAppStore.getState().toast('error', `表示用の画像を載せ直せませんでした: ${(e as Error).message}`);
  });
}
