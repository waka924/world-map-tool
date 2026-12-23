/**
 * 登録済みマップ（プリセット）：一覧の読み込み、?map=<id> の直開き、初期設定に戻す、共有リンク。
 *
 * - 静的ファイルは import.meta.env.BASE_URL を基準に解決する（GitHub Pages のサブパスでも 404 にならない）。
 * - プリセットごとに localStorage の保存先を分ける（ローカル作業のパレット・計測を上書きしない）。
 * - 初めて開いたとき（または「初期設定に戻す」）だけ、同梱の palette.json・measurements.json・惑星半径・初期表示を当てる。
 *   2 回目以降はその利用者が編集した内容（ブラウザに保存されたもの）で開く。
 * - 測定（面積・連結成分・領海/EEZ・クリック判定）は measureUrl（なければ mapUrl）の PNG から作る。
 *   displayVariants があれば、画面と図法書き出しに描く画像（表）だけを別に選べる（displayVariantActions）。
 */

import { copyText } from '../lib/browser';
import { parseMeasurements } from '../lib/io/measurementsIO';
import { parsePalette } from '../lib/io/paletteIO';
import { fetchText, fetchWithProgress, formatProgress, progressRatio } from '../lib/preset/fetchProgress';
import {
  findPreset,
  parseManifest,
  presetMeasureUrl,
  presetRadiusKm,
  type PresetDefaultView,
  type PresetEntry,
} from '../lib/preset/manifest';
import { choosePreset, fileNameOfUrl, manifestUrl, presetShareUrl, resolvePresetAsset } from '../lib/preset/presetUrl';
import { hasNsData, LOCAL_NS, presetNs } from '../lib/workspace/nsStorage';
import { loadImageFile } from './actions';
import { APP_STORE_KEY, useAppStore } from './appStore';
import { loadRegionMapFile, removeRegionMap } from './boundaryActions';
import { initDisplayVariants } from './displayVariantActions';
import { usePresetStore } from './presetStore';
import { clearWorkspaceData, replaceMapParam, switchWorkspace } from './workspace';
import { getWorkspaceNs, safeLocalStorage, setWorkspacePaused } from './workspaceNs';

const toast = (kind: 'success' | 'error' | 'info', text: string) => useAppStore.getState().toast(kind, text);

// ---------------------------------------------------------------------------
// 一覧（manifest.json）
// ---------------------------------------------------------------------------

let manifestPromise: Promise<void> | null = null;

/** public/maps/manifest.json を読み込む（1 回だけ。失敗しても初期画面は使える） */
export function loadManifest(): Promise<void> {
  manifestPromise ??= (async () => {
    const href = manifestUrl(import.meta.env.BASE_URL, location.href);
    usePresetStore.setState({ manifestStatus: 'loading', manifestHref: href, manifestError: null });
    try {
      const res = await fetch(href, { cache: 'no-cache' });
      if (!res.ok) throw new Error(res.status === 404 ? '一覧ファイルがありません' : `HTTP ${res.status}`);
      let data: unknown;
      try {
        data = await res.json();
      } catch {
        throw new Error('manifest.json を JSON として読めません');
      }
      const m = parseManifest(data);
      if (m.warnings.length > 0) console.warn(`[登録済みマップ] manifest.json の読み飛ばした項目:\n${m.warnings.join('\n')}`);
      usePresetStore.setState({ manifestStatus: 'ready', maps: m.maps });
    } catch (e) {
      usePresetStore.setState({ manifestStatus: 'error', manifestError: (e as Error).message, maps: [] });
    }
  })();
  return manifestPromise;
}

// ---------------------------------------------------------------------------
// 起動時の ?map=
// ---------------------------------------------------------------------------

let bootPromise: Promise<void> | null = null;

/** 起動時に 1 回：一覧を読み、?map=<id> があればそのプリセットを開く。不明な ID は通知して通常の初期画面へ */
export function bootPresets(): Promise<void> {
  bootPromise ??= (async () => {
    try {
      await bootInner();
    } finally {
      usePresetStore.setState({ booting: false });
    }
  })();
  return bootPromise;
}

async function bootInner(): Promise<void> {
  await loadManifest();
  const p = usePresetStore.getState();
  const choice = choosePreset(location.search, p.manifestStatus === 'ready' ? p : null, p.manifestError ?? undefined);
  if (choice.kind === 'open') {
    await openPreset(choice.entry.id);
    return;
  }
  if (choice.kind === 'fallback') {
    toast('error', choice.message);
    replaceMapParam(null);
  }
  // ローカル作業へ（?map= があった場合は起動時にプリセットの保存先を仮に選んでいるので戻す）
  if (getWorkspaceNs() !== LOCAL_NS) await switchWorkspace(LOCAL_NS);
  else setWorkspacePaused(false);
}

// ---------------------------------------------------------------------------
// プリセットを開く
// ---------------------------------------------------------------------------

interface PresetTexts {
  palette: string | null;
  measurements: string | null;
}

/** 同梱の palette.json・measurements.json を取得する（ないもの・失敗したものは null と警告） */
async function fetchPresetTexts(entry: PresetEntry, base: string): Promise<PresetTexts> {
  const get = async (path: string | undefined, label: string) => {
    if (!path) return null;
    try {
      return await fetchText(resolvePresetAsset(path, base));
    } catch (e) {
      toast('error', `「${entry.title}」の ${label} を取得できませんでした: ${(e as Error).message}`);
      return null;
    }
  };
  const [palette, measurements] = await Promise.all([
    get(entry.paletteUrl, 'palette.json'),
    get(entry.measurementsUrl, 'measurements.json'),
  ]);
  return { palette, measurements };
}

/** 初期設定（同梱のパレット・計測・惑星半径・図法の中心）を当てる。パレット・計測は空の状態に入れる */
function applyPresetDefaults(entry: PresetEntry, texts: PresetTexts): void {
  const st = useAppStore.getState();
  if (texts.palette) {
    try {
      st.mergePalette(parsePalette(texts.palette));
    } catch (e) {
      toast('error', `「${entry.title}」の palette.json: ${(e as Error).message}`);
    }
  }
  if (texts.measurements) {
    try {
      st.importMeasurements(parseMeasurements(texts.measurements));
    } catch (e) {
      toast('error', `「${entry.title}」の measurements.json: ${(e as Error).message}`);
    }
  }
  st.updateSettings({ radiusKm: presetRadiusKm(entry) });
  applyProjectionDefaults(entry.defaultView);
}

function applyProjectionDefaults(v: PresetDefaultView | undefined): void {
  if (!v) return;
  const st = useAppStore.getState();
  const patch: Partial<typeof st.projection> = {};
  if (v.projection) patch.kind = v.projection;
  if (v.lat !== undefined) patch.lat0 = v.lat;
  if (v.lon !== undefined) patch.lon0 = v.lon;
  if (v.fov !== undefined) patch.fov = v.fov;
  if (Object.keys(patch).length > 0) st.setProjection(patch);
}

/** 初期表示（2D／図法ビュー・2D の拡大） */
function applyInitialView(v: PresetDefaultView | undefined): void {
  const st = useAppStore.getState();
  st.setViewMode(v?.mode === 'projection' ? 'projection' : 'map');
  if (v?.mode !== 'projection' && v?.zoom && v.zoom > 1) {
    const halfLat = Math.min(90, 90 / v.zoom);
    const halfLon = Math.min(180, 180 / v.zoom);
    const lat = Math.max(-90 + halfLat, Math.min(90 - halfLat, v.lat ?? 0));
    const lon = Math.max(-180 + halfLon, Math.min(180 - halfLon, v.lon ?? 0));
    st.requestView({
      kind: 'fitLatLon',
      points: [
        { lat: lat - halfLat, lon: lon - halfLon },
        { lat: lat + halfLat, lon: lon + halfLon },
      ],
    });
  }
}

/**
 * プリセットを開く。
 * 1. 測定用 PNG をダウンロード（進捗を表示。失敗したらいまの作業はそのまま）
 * 2. 保存先をそのプリセットに切り替え、初めてなら同梱の初期設定を当てる
 * 3. 画像を読み込み、表示の候補・海域区分マップ・初期表示を当て、URL を ?map=<id> にする
 *    （衛星写真などの表示用の画像は、ここでは取得しない。既定の候補か、利用者が選んだときに取得する）
 */
export async function openPreset(id: string): Promise<void> {
  const ps = usePresetStore.getState();
  if (ps.loadingId) return;
  const entry = findPreset(ps, id);
  const base = ps.manifestHref;
  if (!entry || !base) {
    toast('error', `「${id}」というマップは登録されていません。`);
    return;
  }
  const prevNs = getWorkspaceNs();
  const prevCurrent = ps.current;
  const ns = presetNs(entry.id);
  const fresh = !hasNsData(safeLocalStorage(), APP_STORE_KEY, ns);
  const st = useAppStore.getState();
  usePresetStore.setState({ loadingId: entry.id });
  let switched = false;
  try {
    // 1. ダウンロード（同梱の JSON も並行して取る）
    const mapHref = resolvePresetAsset(presetMeasureUrl(entry), base);
    const label = `「${entry.title}」をダウンロード中…`;
    st.setBusy({ label, ratio: null });
    const textsP = fresh ? fetchPresetTexts(entry, base) : Promise.resolve<PresetTexts>({ palette: null, measurements: null });
    const blob = await fetchWithProgress(mapHref, (p) =>
      useAppStore.getState().setBusy({ label: `${label} ${formatProgress(p)}`, ratio: progressRatio(p) }),
    );
    const file = new File([blob], fileNameOfUrl(mapHref, `${entry.id}.png`), { type: blob.type || 'image/png' });
    const texts = await textsP;

    // 2. 保存先の切り替えと初期設定
    if (prevNs !== ns) await switchWorkspace(ns);
    else setWorkspacePaused(false);
    switched = true;
    if (useAppStore.getState().regionMap) await removeRegionMap();
    if (fresh) applyPresetDefaults(entry, texts);

    // 3. 画像の読み込み（失敗は loadImageFile が通知する）
    const before = useAppStore.getState().target?.id ?? null;
    await loadImageFile(file, 'target', { preset: true });
    const after = useAppStore.getState().target;
    if (!after || after.id === before) throw new Error('ベースマップを読み込めませんでした。');

    usePresetStore.setState({ current: entry });
    initDisplayVariants(entry, base, after.id);
    replaceMapParam(entry.id);
    applyInitialView(entry.defaultView);
    if (entry.seaZonesUrl) {
      try {
        const zHref = resolvePresetAsset(entry.seaZonesUrl, base);
        useAppStore.getState().setBusy({ label: `「${entry.title}」の海域区分マップをダウンロード中…`, ratio: null });
        const z = await fetchWithProgress(zHref);
        await loadRegionMapFile(new File([z], fileNameOfUrl(zHref, 'sea-zones.png'), { type: 'image/png' }));
      } catch (e) {
        toast('error', `「${entry.title}」の海域区分マップ: ${(e as Error).message}`);
      }
    }
    toast(
      'info',
      fresh
        ? `「${entry.title}」を開きました（変更はこのマップ専用の保存先に記録されます）`
        : `「${entry.title}」を前回の続きから開きました`,
    );
  } catch (e) {
    toast('error', `「${entry.title}」を開けませんでした: ${(e as Error).message}`);
    // 初めて開いたプリセットなら、途中まで当てた初期設定を残さない（次に開いたとき初期設定から始める）
    if (fresh && switched) clearWorkspaceData(ns);
    // 前の作業場所へ戻す（何も開いていなかったならローカル作業へ）
    const back = prevCurrent ? prevNs : LOCAL_NS;
    if (getWorkspaceNs() !== back) await switchWorkspace(back);
    else setWorkspacePaused(false);
    usePresetStore.setState({ current: prevCurrent });
    replaceMapParam(prevCurrent?.id ?? null);
  } finally {
    usePresetStore.setState({ loadingId: null });
    useAppStore.getState().setBusy(null);
  }
}

// ---------------------------------------------------------------------------
// 初期設定に戻す・共有リンク
// ---------------------------------------------------------------------------

/**
 * いま開いているプリセットを同梱の初期設定に戻す。
 * このプリセット用に保存したパレット・計測・陸塊名・領海設定などを消し、palette.json・measurements.json を読み直す
 * （ローカル作業の保存データには触れない）。
 */
export async function resetPresetToDefaults(): Promise<void> {
  const { current, manifestHref } = usePresetStore.getState();
  if (!current || !manifestHref) return;
  const texts = await fetchPresetTexts(current, manifestHref);
  clearWorkspaceData(presetNs(current.id));
  applyPresetDefaults(current, texts);
  applyInitialView(current.defaultView);
  toast('success', `「${current.title}」を初期設定に戻しました`);
}

/** いま開いているプリセットの直開きリンクをコピーする */
export async function copyPresetShareLink(): Promise<void> {
  const { current } = usePresetStore.getState();
  if (!current) return;
  const url = presetShareUrl(location.href, current.id);
  try {
    await copyText(url);
    toast('success', `共有リンクをコピーしました: ${url}`);
  } catch (e) {
    toast('error', `${(e as Error).message} ${url}`);
  }
}
