/**
 * 領海・EEZ の計算・GPU 転送・地図からの水塊選択・書き出し。
 *
 * - 計算は Worker（水塊ラベリングの結果と計測対象のラン表現を使う）。結果のグリッドは Worker が持ち、
 *   GPU へは既存のタイル転送（1 タイルずつ Transferable）で R16UI のテクスチャ配列に載せる。
 * - 再計算中も前の結果のテクスチャを表示し続け、新しいテクスチャを載せ終えてから差し替える（ちらつかない）。
 * - 自動再計算は「領海・EEZ タブを開いている」か「一度計算して表示中」のときだけ（画像を開いただけでは計算しない）。
 */

import { ensureLayerUploaded, layerRenderer, pinLayer, unpinLayer } from '../components/map/layerUpload';
import { exportFileName } from '../lib/geo/outputProjection';
import type { MaritimeOverlay } from '../components/map/glRenderer';
import { copyText, downloadText, pickFiles, timestamp } from '../lib/browser';
import { keyToHex } from '../lib/color';
import { MODE_MEDIAN, MODE_OFF, MODE_STANDARD, type MaritimeParams } from '../lib/maritime/compute';
import type { MaritimeStyle } from '../lib/maritime/layerImage';
import {
  defaultBodySetting,
  parseMaritime,
  serializeMaritime,
  type MaritimeBodySetting,
  type MaritimeSettings,
} from '../lib/maritime/settings';
import { buildMaritimeRows, maritimeTableText, sortMaritimeRows, type MaritimeSortKey, type MaritimeTableRow } from '../lib/maritime/table';
import { gridScaleFor, nmToKm } from '../lib/maritime/zones';
import {
  computeMaritimeInWorker,
  dropMaritimeInWorker,
  maritimeCoastsInWorker,
  maritimeLayerInWorker,
  onAnalysisWorkerReset,
  waterAtPixel,
} from '../workers/analysisClient';
import { useAppStore, type WaterBodyInfo } from './appStore';
import { ensureWater, waterNameOf } from './boundaryActions';
import { useLandStore } from './landStore';
import { useMaritimeStore, type MaritimeStage } from './maritimeStore';
import { ensureTargetInWorker } from './workerLayers';

// ---------------------------------------------------------------------------
// 水塊ごとの設定
// ---------------------------------------------------------------------------

export function bodySettingOf(b: WaterBodyInfo, bodies = useMaritimeStore.getState().bodies): MaritimeBodySetting {
  return bodies[b.seedKey] ?? defaultBodySetting(b.defaultKind);
}

export function setBodySetting(b: WaterBodyInfo, patch: Partial<MaritimeBodySetting>): void {
  useMaritimeStore.getState().setBody(b.seedKey, patch, defaultBodySetting(b.defaultKind));
}

function bodyModes(bodies: WaterBodyInfo[]): Uint8Array<ArrayBuffer> {
  const set = useMaritimeStore.getState().bodies;
  const out = new Uint8Array(bodies.length);
  for (const b of bodies) {
    const s = bodySettingOf(b, set);
    out[b.id] = !s.on ? MODE_OFF : s.mode === 'median' ? MODE_MEDIAN : MODE_STANDARD;
  }
  return out;
}

/** 面積 minKm2 以上の湖（閉じた水塊）をまとめて ON にする。ON にした数 */
export function bulkEnableLakes(minKm2: number): number {
  const { water, settings } = useAppStore.getState();
  if (!water || water.status !== 'ready') return 0;
  const r2 = settings.radiusKm * settings.radiusKm;
  const bodies = { ...useMaritimeStore.getState().bodies };
  let n = 0;
  for (const b of water.bodies) {
    if (b.defaultKind === 'sea') continue;
    if (b.areaUnit * r2 < minKm2) continue;
    const cur = bodies[b.seedKey] ?? defaultBodySetting(b.defaultKind);
    if (!cur.on) n++;
    bodies[b.seedKey] = { ...cur, on: true };
  }
  useMaritimeStore.getState().setBodies(bodies);
  return n;
}

// ---------------------------------------------------------------------------
// 計算
// ---------------------------------------------------------------------------

function paramsOf(s: MaritimeSettings, width: number, height: number, radiusKm: number): MaritimeParams {
  let rockMinAreaUnit: number | null = null;
  let rockMinPixels: number | null = null;
  if (s.rockOn && s.rockThreshold > 0) {
    if (s.rockUnit === 'px') rockMinPixels = s.rockThreshold;
    else rockMinAreaUnit = s.rockThreshold / (radiusKm * radiusKm);
  }
  return {
    radiusKm,
    territorialKm: nmToKm(s.territorialNm),
    contiguousKm: s.contiguousOn ? nmToKm(s.contiguousNm) : null,
    eezKm: s.eezOn ? nmToKm(s.eezNm) : null,
    rockMinAreaUnit,
    rockMinPixels,
    scale: gridScaleFor(width, height, s.resolution),
  };
}

/** 計算の入力の署名（変わったら再計算） */
export function maritimeInputSig(): string {
  const { target, water, settings } = useAppStore.getState();
  if (!target || !water || water.status !== 'ready') return '';
  const s = useMaritimeStore.getState().settings;
  const modes = Array.from(bodyModes(water.bodies)).join('');
  return [
    target.id,
    water.version,
    modes,
    s.territorialNm,
    s.contiguousOn ? s.contiguousNm : '-',
    s.eezOn ? s.eezNm : '-',
    // 小島の判定は大陸・島タブと同じ陸塊のラベリングを使う（未所属地を含めるかで陸塊が変わる）
    s.rockOn ? `${s.rockThreshold}${s.rockUnit}${useLandStore.getState().settings.includeExcluded ? '+x' : ''}` : '-',
    s.resolution,
    settings.radiusKm,
  ].join('|');
}

let seq = 0;
let running: Promise<boolean> | null = null;

function stageOf(st: string): MaritimeStage {
  return st === 'maritimeSeeds' ? 'seeds' : st === 'maritimeArea' ? 'area' : 'zones';
}

function removeGpuLayer(id: string | undefined): void {
  if (!id) return;
  unpinLayer(id);
  layerRenderer()?.remove(id);
}

/** 領海・EEZ を計算して GPU に載せる。force なら入力が同じでもやり直す */
export async function computeMaritimeNow(force = false): Promise<boolean> {
  const target = useAppStore.getState().target;
  if (!target) return false;
  if (!(await ensureWater())) {
    const err = useAppStore.getState().water?.error ?? '水塊を判定できませんでした。';
    useMaritimeStore
      .getState()
      .setResult({ status: 'error', stage: null, progress: null, error: err, inputSig: '', version: ++seq, targetId: target.id });
    return false;
  }
  const app = useAppStore.getState();
  const water = app.water!;
  const ms = useMaritimeStore.getState();
  const sig = maritimeInputSig();
  const cur = ms.result;
  if (!force && cur && cur.inputSig === sig) {
    if (cur.status === 'ready') return true;
    if (cur.status === 'computing' && running) return running;
  }
  const version = ++seq;
  const modes = bodyModes(water.bodies);
  const s = ms.settings;
  const params = paramsOf(s, target.width, target.height, app.settings.radiusKm);
  // 前の結果のテクスチャは表示し続ける（layerId を引き継ぐ）
  ms.setResult({
    ...(cur && cur.targetId === target.id ? cur : {}),
    status: 'computing',
    stage: 'seeds',
    progress: 0,
    error: undefined,
    inputSig: sig,
    version,
    targetId: target.id,
  });
  const p = (async () => {
    try {
      await ensureTargetInWorker(target.id);
      let last = -1;
      const res = await computeMaritimeInWorker(
        {
          imageId: target.id,
          waterVersion: water.version,
          version,
          bodyMode: modes,
          params,
          landIncludeExcluded: useLandStore.getState().settings.includeExcluded,
        },
        (st, ratio) => {
          if (version !== seq) return;
          const r = ratio === null ? null : Math.round(ratio * 100) / 100;
          if (r === last && st !== 'maritimeSeeds') return;
          last = r ?? -1;
          useMaritimeStore.getState().patchResult({ stage: stageOf(st), progress: r });
        },
      );
      if (version !== seq) return false;
      const stats = {
        gridW: res.gridW,
        gridH: res.gridH,
        scale: res.scale,
        owners: Array.from(res.owners),
        ownerAreas: Array.from(res.ownerAreas),
        highSeasArea: res.highSeasArea,
        totalArea: res.totalArea,
        seedCount: res.seedCount,
        rockSeedCount: res.rockSeedCount,
        rockIslands: res.rockIslands,
        bands: res.bands,
        peakWorkMB: res.peakWorkBytes / 1048576,
        ms: res.ms,
        radiusKm: params.radiusKm,
        contiguousOn: params.contiguousKm !== null,
      };
      useMaritimeStore.getState().patchResult({ ...stats, stage: 'gpu', progress: 0 });
      // GPU へ転送（地図がまだ無ければ、表示するときに MapCanvas が載せる）
      const old = useMaritimeStore.getState().result?.layerId;
      pinLayer(res.layerId);
      const up = await ensureLayerUploaded(
        res.layerId,
        { width: res.gridW, height: res.gridH, bits: 16, palette: Int32Array.of(-1) },
        (d, n) => {
          if (version === seq) useMaritimeStore.getState().patchResult({ progress: Math.round((d / n) * 100) / 100 });
        },
      );
      if (version !== seq) {
        removeGpuLayer(res.layerId);
        return false;
      }
      if (old && old !== res.layerId) removeGpuLayer(old);
      useMaritimeStore.getState().patchResult({ status: 'ready', stage: null, progress: null, layerId: res.layerId, gpuReady: !!up });
      return true;
    } catch (e) {
      if (version === seq)
        useMaritimeStore.getState().patchResult({ status: 'error', stage: null, progress: null, error: (e as Error).message });
      return false;
    }
  })();
  running = p;
  return p;
}

let timer: ReturnType<typeof setTimeout> | null = null;

/** 入力が変わっていたら少し待って再計算する */
export function scheduleMaritime(delay = 350): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    if (!maritimeActive()) return;
    void computeMaritimeNow();
  }, delay);
}

/** 自動で計算してよいか（タブを開いている、または計算済みで表示中） */
function maritimeActive(): boolean {
  const app = useAppStore.getState();
  if (!app.target) return false;
  const ms = useMaritimeStore.getState();
  return app.tab === 'maritime' || (ms.settings.visible && ms.result !== null);
}

/** 水塊ごとの沿岸国数を取り直す */
export async function refreshMaritimeCoasts(): Promise<void> {
  const app = useAppStore.getState();
  const target = app.target;
  if (!target || !(await ensureWater())) return;
  const water = useAppStore.getState().water!;
  const cur = useMaritimeStore.getState().coasts;
  if (cur && cur.waterVersion === water.version) return;
  try {
    await ensureTargetInWorker(target.id);
    const r = await maritimeCoastsInWorker(target.id, water.version);
    if (useAppStore.getState().water?.version === r.waterVersion)
      useMaritimeStore.getState().setCoasts({ waterVersion: r.waterVersion, counts: Array.from(r.counts) });
  } catch {
    /* 表示が欠けるだけ */
  }
}

/** 地図のピクセル (x, y) の水塊を ON/OFF する。水でなければ false */
export async function toggleMaritimeBodyAt(x: number, y: number): Promise<boolean> {
  const target = useAppStore.getState().target;
  if (!target || !(await ensureWater())) return false;
  const w = useAppStore.getState().water!;
  try {
    await ensureTargetInWorker(target.id);
    const r = await waterAtPixel(target.id, w.version, x, y);
    const b = w.bodies.find((v) => v.id === r.id);
    if (!b) return false;
    const on = !bodySettingOf(b).on;
    setBodySetting(b, { on });
    useAppStore.getState().toast('info', `${waterNameOf(b)} を${on ? '対象にしました' : '対象から外しました'}`);
    return true;
  } catch (e) {
    useAppStore.getState().toast('error', (e as Error).message);
    return false;
  }
}

// ---------------------------------------------------------------------------
// 表示（MapCanvas・書き出しが使う）
// ---------------------------------------------------------------------------

let paletteIdMemo: { palette: Int32Array; map: Map<number, number> } | null = null;
let waterMemo: { palette: unknown; target: unknown; set: ReadonlySet<number> } | null = null;

function paletteIdOf(palette: Int32Array, key: number): number | undefined {
  if (!paletteIdMemo || paletteIdMemo.palette !== palette) {
    const map = new Map<number, number>();
    for (let i = 1; i < palette.length; i++) map.set(palette[i], i);
    paletteIdMemo = { palette, map };
  }
  return paletteIdMemo.map.get(key);
}

function waterKeys(): ReadonlySet<number> {
  const { palette, target } = useAppStore.getState();
  if (!waterMemo || waterMemo.palette !== palette || waterMemo.target !== target) {
    const set = new Set<number>();
    if (target) {
      for (const c of target.stats.colors) {
        const r = palette[keyToHex(c.key)]?.role;
        if (r === 'sea' || r === 'lake') set.add(c.key);
      }
    }
    waterMemo = { palette, target, set };
  }
  return waterMemo.set;
}

/** 表示スタイル（画面・透過レイヤー共通） */
export function maritimeStyle(forTheme: 'light' | 'dark' = useAppStore.getState().settings.theme): MaritimeStyle {
  const app = useAppStore.getState();
  const s = useMaritimeStore.getState().settings;
  let onlyOwner: number | null = null;
  if (s.onlySelected && app.selectedKey !== null && app.target) onlyOwner = paletteIdOf(app.target.palette, app.selectedKey) ?? null;
  return {
    territorial: s.showTerritorial,
    contiguous: s.showContiguous,
    eez: s.showEez,
    median: s.showMedian,
    opacity: s.opacity,
    onlyOwner,
    medianColor: forTheme === 'dark' ? 0xf8fafc : 0x0f172a,
  };
}

/**
 * 地図に重ねる設定（表示しないなら null）。
 * force なら「地図に重ねる」の切り替えにかかわらず、計算済みの結果があれば返す（透過レイヤーの書き出し用）。
 */
export function maritimeOverlay(
  theme: 'light' | 'dark' = useAppStore.getState().settings.theme,
  opts: { force?: boolean } = {},
): MaritimeOverlay | null {
  const app = useAppStore.getState();
  const ms = useMaritimeStore.getState();
  const r = ms.result;
  if ((!ms.settings.visible && !opts.force) || !r || !r.layerId || !app.target || r.targetId !== app.target.id || !r.scale) return null;
  const st = maritimeStyle(theme);
  const c = st.medianColor;
  return {
    layerId: r.layerId,
    scale: r.scale,
    territorial: st.territorial,
    contiguous: st.contiguous,
    eez: st.eez,
    median: st.median,
    opacity: st.opacity,
    onlyOwner: st.onlyOwner,
    medianColor: [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255],
    waterKeys: waterKeys(),
  };
}

// ---------------------------------------------------------------------------
// 集計表
// ---------------------------------------------------------------------------

export function maritimeRows(): MaritimeTableRow[] {
  const app = useAppStore.getState();
  const r = useMaritimeStore.getState().result;
  if (!app.target || !r?.owners || !r.ownerAreas || r.totalArea === undefined) return [];
  const pal = app.target.palette;
  const land = new Map<number, number>();
  for (const c of app.target.stats.colors) land.set(c.key, c.areaUnit);
  return buildMaritimeRows({
    owners: r.owners,
    ownerAreas: r.ownerAreas,
    totalArea: r.totalArea,
    highSeasArea: r.highSeasArea ?? 0,
    radiusKm: app.settings.radiusKm,
    keyOf: (o) => pal[o] ?? 0,
    nameOf: (k) => app.palette[keyToHex(k)]?.name || keyToHex(k),
    landOf: (k) => land.get(k) ?? 0,
  });
}

export async function copyMaritimeTable(format: 'csv' | 'markdown', sortKey: MaritimeSortKey, desc: boolean): Promise<void> {
  const app = useAppStore.getState();
  const { settings, result } = useMaritimeStore.getState();
  const rows = sortMaritimeRows(maritimeRows(), sortKey, desc, settings.eezIncludesTerritorial);
  const r2 = app.settings.radiusKm ** 2;
  const total = (result?.totalArea ?? 0) * r2;
  const high = (result?.highSeasArea ?? 0) * r2;
  const text = maritimeTableText(rows, format, {
    contiguousOn: result?.contiguousOn ?? settings.contiguousOn,
    eezIncl: settings.eezIncludesTerritorial,
    highSeasKm2: high,
    highSeasPct: total > 0 ? (high / total) * 100 : 0,
    totalKm2: total,
  });
  try {
    await copyText(text);
    app.toast('success', `${format === 'csv' ? 'CSV' : 'Markdown'} をコピーしました（${rows.length} か国）`);
  } catch (e) {
    app.toast('error', (e as Error).message);
  }
}

// ---------------------------------------------------------------------------
// 書き出し・設定の保存
// ---------------------------------------------------------------------------

/** 透過レイヤー PNG を作る（ダウンロードはしない） */
export async function generateMaritimeLayerPng(): Promise<{ png: Uint8Array; width: number; height: number; kind: 'indexed' | 'rgba' }> {
  if (!(await computeMaritimeNow())) throw new Error(useMaritimeStore.getState().result?.error ?? '領海・EEZ を計算できませんでした。');
  const { result, settings } = useMaritimeStore.getState();
  if (!result) throw new Error('領海・EEZ の計算結果がありません。');
  const style = maritimeStyle('light');
  try {
    return await maritimeLayerInWorker(result.version, style, settings.layerTarget);
  } catch (e) {
    // Worker が作り直されて結果が消えていたら計算し直す
    if (!/計算結果がありません/.test((e as Error).message)) throw e;
    if (!(await computeMaritimeNow(true))) throw e;
    return maritimeLayerInWorker(useMaritimeStore.getState().result!.version, style, settings.layerTarget);
  }
}

function downloadPng(data: Uint8Array, filename: string): void {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: 'image/png' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** 正距円筒（元画像そのままの図法）の透過レイヤーを書き出す */
export async function exportMaritimeLayer(): Promise<void> {
  const app = useAppStore.getState();
  try {
    const r = await generateMaritimeLayerPng();
    const filename = exportFileName({
      baseName: app.target?.name ?? 'map',
      output: 'equirect',
      variant: 'maritime',
      width: r.width,
      height: r.height,
    });
    downloadPng(r.png, filename);
    app.toast('success', `正距円筒で透過レイヤー ${filename} を書き出しました（${r.kind === 'indexed' ? 'インデックスカラー' : 'RGBA'}）`);
  } catch (e) {
    app.toast('error', (e as Error).message);
  }
}

export function exportMaritimeSettings(): void {
  const { settings, bodies } = useMaritimeStore.getState();
  downloadText(`maritime_${timestamp()}.json`, serializeMaritime(settings, bodies), 'application/json');
}

export async function importMaritimeSettings(): Promise<void> {
  const files = await pickFiles('application/json,.json', false);
  const f = files[0];
  if (!f) return;
  try {
    const { settings, bodies } = parseMaritime(await f.text());
    useMaritimeStore.getState().replaceAll(settings, bodies);
    useAppStore.getState().toast('success', `領海・EEZ の設定を読み込みました（水塊 ${Object.keys(bodies).length} 件）`);
  } catch (e) {
    useAppStore.getState().toast('error', `${f.name}: ${(e as Error).message}`);
  }
}

// ---------------------------------------------------------------------------
// 状態の追従
// ---------------------------------------------------------------------------

function resetMaritime(): void {
  const ms = useMaritimeStore.getState();
  removeGpuLayer(ms.result?.layerId);
  seq++;
  ms.setResult(null);
  ms.setCoasts(null);
  ms.setPick(false);
  void dropMaritimeInWorker().catch(() => undefined);
}

onAnalysisWorkerReset(() => {
  // Worker の結果は消えたが、GPU のテクスチャと集計はそのまま使える。次の計算・書き出しでやり直す
  const ms = useMaritimeStore.getState();
  if (ms.result) ms.patchResult({ inputSig: '' });
  ms.setCoasts(null);
});

useMaritimeStore.subscribe((s, prev) => {
  if (s.settings !== prev.settings || s.bodies !== prev.bodies) {
    if (maritimeActive() && maritimeInputSig() !== (s.result?.inputSig ?? '')) scheduleMaritime();
  }
});

// 大陸・島タブで「未所属地も陸塊に含める」を切り替えたら、小島の判定が変わるので計算し直す
useLandStore.subscribe((s, prev) => {
  if (s.settings.includeExcluded !== prev.settings.includeExcluded && maritimeActive()) {
    if (maritimeInputSig() !== (useMaritimeStore.getState().result?.inputSig ?? '')) scheduleMaritime();
  }
});

useAppStore.subscribe((s, prev) => {
  if (s.target !== prev.target) {
    resetMaritime();
    return;
  }
  const opened = s.tab === 'maritime' && prev.tab !== 'maritime';
  if (opened) {
    void refreshMaritimeCoasts();
    scheduleMaritime(0);
    return;
  }
  if (s.tab !== 'maritime' && prev.tab === 'maritime') useMaritimeStore.getState().setPick(false);
  if (s.water !== prev.water || s.palette !== prev.palette || s.settings.radiusKm !== prev.settings.radiusKm) {
    if (s.tab === 'maritime' && s.water?.status === 'ready') void refreshMaritimeCoasts();
    // 役割が変わったときは水塊の判定からやり直す必要がある（computeMaritimeNow が ensureWater で確かめ、同じなら何もしない）
    if (maritimeActive()) scheduleMaritime();
  }
});

/** 計算済みのグリッドが GPU に載っているか確かめ、なければ載せて待つ（図法での書き出し用） */
export async function ensureMaritimeGpuReady(): Promise<boolean> {
  const r = useMaritimeStore.getState().result;
  const renderer = layerRenderer();
  if (!r?.layerId || !r.gridW || !r.gridH || !renderer) return false;
  if (renderer.isComplete(r.layerId)) return true;
  pinLayer(r.layerId);
  const up = await ensureLayerUploaded(r.layerId, { width: r.gridW, height: r.gridH, bits: 16, palette: Int32Array.of(-1) });
  return !!up && renderer.isComplete(r.layerId);
}

/** 地図が（作り直されて）まだ載せていなければ、計算済みのグリッドを GPU に載せる */
export function ensureMaritimeOnGpu(onDone: () => void): void {
  const r = useMaritimeStore.getState().result;
  const renderer = layerRenderer();
  if (!r?.layerId || !r.gridW || !r.gridH || !renderer || renderer.isComplete(r.layerId)) return;
  pinLayer(r.layerId);
  void ensureLayerUploaded(r.layerId, { width: r.gridW, height: r.gridH, bits: 16, palette: Int32Array.of(-1) })
    .then(() => onDone())
    .catch(() => undefined);
}
