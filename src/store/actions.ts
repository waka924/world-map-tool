import { downloadText, pickFiles, timestamp } from '../lib/browser';
import { parseMeasurements, serializeMeasurements } from '../lib/io/measurementsIO';
import { autoSeaCandidate } from '../lib/analysis/summary';
import { keyToHex } from '../lib/color';
import { parsePalette, serializePalette } from '../lib/io/paletteIO';
import { newId } from '../lib/model';
import { readPngSize } from '../lib/png/decode';
import { ensureLayerUploaded, gpuLimits, layerRenderer, pinLayer, unpinLayer, type UploadResult } from '../components/map/layerUpload';
import { FORMAT_NAME } from '../components/map/glRenderer';
import { hasLayerInWorker, loadLayerInWorker } from '../workers/analysisClient';
import { useAppStore, type ImageLayer } from './appStore';
import { forgetWorkerTarget, registerWorkerLayer, restoreWorkerLayers } from './workerLayers';
import { leavePresetForLocal } from './workspace';

/** 2:1 として許容する誤差（1px 程度のずれは警告しない） */
function isTwoToOne(width: number, height: number): boolean {
  return Math.abs(width - height * 2) <= 1;
}

/**
 * 画像ファイルを読み込む入口。
 * ヘッダだけ読んでアスペクト比を確認し、2:1 でなければ確認ダイアログを出す。
 */
export async function openImageFile(file: File, as: 'target' | 'overlay'): Promise<void> {
  const st = useAppStore.getState();
  try {
    const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
    const { width, height } = readPngSize(head);
    if (!isTwoToOne(width, height)) {
      st.setDialog({ kind: 'aspect', file, width, height, as });
      return;
    }
    await loadImageFile(file, as);
  } catch (e) {
    st.toast('error', `${file.name}: ${(e as Error).message}`);
  }
}

const fmtMs = (ms: number) => `${Math.round(ms).toLocaleString()}ms`;

/**
 * アスペクト比チェック済みの画像を読み込む。
 *
 * 1. 常駐 Worker へ File（ハンドル）を渡し、Worker 内で PNG デコード → 1 パスのインデックス化（＋計測対象は集計・ラン表現）。
 *    生 RGBA は Worker 内で走査後すぐに破棄され、UI スレッドには ID → 色の表と集計結果だけが返る。
 * 2. Worker からインデックスを 1 タイルずつ受け取り、GPU のテクスチャ配列へ流し込む。
 * 3. ストアへ登録し、コンソールに 1 行の診断サマリを出す。
 *
 * 利用者が自分の PNG を計測対象として読み込んだときは、登録済みマップ（プリセット）を閉じてローカル作業の保存先に戻る
 * （preset: true はプリセットを開く処理からの呼び出し）。
 */
export async function loadImageFile(file: File, as: 'target' | 'overlay', opts: { preset?: boolean } = {}): Promise<void> {
  const st = useAppStore.getState();
  const label = as === 'target' ? '計測対象レイヤー' : '参照オーバーレイ';
  const id = newId();
  const prevTargetId = as === 'target' ? (st.target?.id ?? null) : null;
  const t0 = performance.now();
  const busy = (text: string, ratio: number | null = null) => useAppStore.getState().setBusy({ label: text, ratio });
  busy(`${file.name} を読み込み中…`);
  pinLayer(id);
  try {
    const res = await loadLayerInWorker(id, file, as, (stage, ratio) => {
      if (stage === 'read') busy(`${file.name} を読み込み中…`);
      else if (stage === 'decode') busy(`PNGデコード中…（${file.name}）`);
      else if (stage === 'index') busy('ピクセル解析中…', ratio);
    });
    const t1 = performance.now();
    const layer: ImageLayer = {
      id,
      name: file.name,
      width: res.width,
      height: res.height,
      info: res.info,
      palette: res.palette,
      colorCount: res.colorCount,
      bits: res.bits,
    };

    // --- GPU へタイル転送 ---
    let upload: UploadResult | null = null;
    let gpuError: string | null = null;
    const r = layerRenderer();
    if (r) {
      try {
        const total = r.planGrid(res.width, res.height).layers;
        busy(`GPUタイル転送中 (0/${total})`, 0);
        upload = await ensureLayerUploaded(id, layer, (done, n) => busy(`GPUタイル転送中 (${done}/${n})`, done / n));
      } catch (e) {
        gpuError = (e as Error).message;
      }
    }
    const t2 = performance.now();

    registerWorkerLayer(id, file, as, res.runsError);
    if (as === 'target') {
      if (!res.stats) throw new Error('集計結果がありません。');
      // 読み込みに成功してから切り替える（失敗したらいまの作業はそのまま）
      if (!opts.preset) await leavePresetForLocal();
      const replaced = useAppStore.getState().target !== null;
      useAppStore.getState().setTarget({ ...layer, stats: res.stats });
      const s = res.stats;
      const msg = `${label}を${replaced ? '差し替えました' : '読み込みました'}（${res.width}×${res.height}px、${s.colors.length.toLocaleString()} 色）`;
      useAppStore.getState().toast('success', msg);
      // 初回の自動判定：役割が何も付いていなければ、最大面積の色だけを「海」にする
      const sea = autoSeaCandidate(s, useAppStore.getState().palette);
      if (sea !== null) {
        const hex = keyToHex(sea);
        useAppStore.getState().updatePaletteEntry(hex, { role: 'sea' });
        useAppStore.getState().toast('info', `最大面積の色 ${hex} を「海」に設定しました（面積・パレットタブで役割を変えられます）。`);
      }
      if (res.runsError) useAppStore.getState().toast('error', `海岸線・水域の解析データを作れませんでした: ${res.runsError}`);
      if (s.semiTransparentCount > 0) {
        useAppStore
          .getState()
          .toast('info', `半透明ピクセルが ${s.semiTransparentCount.toLocaleString()} 個あります（アンチエイリアスの可能性）。`);
      }
    } else {
      useAppStore.getState().addOverlay(layer);
      useAppStore.getState().toast('success', `${label}「${file.name}」を追加しました`);
    }
    if (gpuError) useAppStore.getState().toast('error', gpuError);

    // --- 診断サマリ（1 行） ---
    const lim = gpuLimits();
    const g = upload?.grid;
    const tiles = g ? `${g.tileW}×${g.tileH} × ${g.layers}層 (${g.tilesX}×${g.tilesY})` : 'GPU 未転送';
    console.info(
      `[地図読み込み] ${file.name}: ${res.width}×${res.height}px / ${res.colorCount.toLocaleString()}色 (${FORMAT_NAME[res.bits]}) / ` +
        `MAX_TEXTURE_SIZE ${lim?.maxTextureSize ?? '-'} / タイル ${tiles} / ` +
        `合計 ${fmtMs(t2 - t0)}（読込 ${fmtMs(res.timings.read)}・デコード ${fmtMs(res.timings.decode)}・解析 ${fmtMs(res.timings.index)}・GPU転送 ${fmtMs(t2 - t1)}）`,
    );
  } catch (e) {
    useAppStore.getState().toast('error', `${file.name}: ${(e as Error).message}`);
    // 計測対象の差し替えに失敗したとき、Worker が古い計測対象を手放していたら File から読み直す
    if (prevTargetId && !(await hasLayerInWorker(prevTargetId).catch(() => false))) {
      forgetWorkerTarget();
      void restoreWorkerLayers();
    }
  } finally {
    unpinLayer(id);
    useAppStore.getState().setBusy(null);
  }
}

/** ドロップされたファイルの振り分け */
export function handleDroppedFiles(files: File[]): void {
  const st = useAppStore.getState();
  const pngs = files.filter((f) => f.type === 'image/png' || /\.png$/i.test(f.name));
  const jsons = files.filter((f) => /\.(geo)?json$/i.test(f.name));
  if (pngs.length === 0 && jsons.length === 0) {
    st.toast('error', 'PNG または JSON ファイルをドロップしてください。');
    return;
  }
  for (const j of jsons) void importJsonFile(j);
  if (pngs.length === 0) return;
  if (!st.target) {
    void openImageFile(pngs[0], 'target').then(async () => {
      for (const f of pngs.slice(1)) await openImageFile(f, 'overlay');
    });
  } else if (pngs.length === 1) {
    st.setDialog({ kind: 'dropChoice', file: pngs[0] });
  } else {
    void (async () => {
      for (const f of pngs) await openImageFile(f, 'overlay');
    })();
  }
}

/** JSON ファイルの中身を見てパレットか計測かを判定して読み込む */
export async function importJsonFile(file: File): Promise<void> {
  const text = await file.text();
  try {
    const data = JSON.parse(text);
    const isGeo = Array.isArray(data) || (data && (data.type === 'FeatureCollection' || data.type === 'Feature'));
    if (isGeo) importMeasurementsText(text, file.name);
    else importPaletteText(text, file.name);
  } catch (e) {
    useAppStore.getState().toast('error', `${file.name}: ${(e as Error).message}`);
  }
}

export function importPaletteText(text: string, name = 'palette.json'): void {
  const st = useAppStore.getState();
  try {
    const p = parsePalette(text);
    const n = Object.keys(p).length;
    st.mergePalette(p);
    st.toast('success', `${name} から ${n} 色の設定を読み込みました（既存の同じ色は上書き）`);
  } catch (e) {
    st.toast('error', `${name}: ${(e as Error).message}`);
  }
}

export function importMeasurementsText(text: string, name = 'measurements.json'): void {
  const st = useAppStore.getState();
  try {
    const list = parseMeasurements(text);
    if (list.length === 0) {
      st.toast('error', `${name}: 読み込める計測（LineString）がありませんでした。`);
      return;
    }
    const { added, replaced } = st.importMeasurements(list);
    st.toast('success', `${name}: 計測を ${added} 件追加、${replaced} 件更新しました`);
  } catch (e) {
    st.toast('error', `${name}: ${(e as Error).message}`);
  }
}

export async function pickAndImportPalette(): Promise<void> {
  const [f] = await pickFiles('.json,application/json');
  if (f) importPaletteText(await f.text(), f.name);
}

export async function pickAndImportMeasurements(): Promise<void> {
  const [f] = await pickFiles('.json,.geojson,application/json,application/geo+json');
  if (f) importMeasurementsText(await f.text(), f.name);
}

export function exportPalette(): void {
  const { palette } = useAppStore.getState();
  downloadText(`palette-${timestamp()}.json`, serializePalette(palette), 'application/json');
}

export function exportMeasurements(): void {
  const { measurements, settings } = useAppStore.getState();
  downloadText(`measurements-${timestamp()}.json`, serializeMeasurements(measurements, settings.radiusKm), 'application/geo+json');
}

export async function pickImage(as: 'target' | 'overlay'): Promise<void> {
  const files = await pickFiles('.png,image/png', as === 'overlay');
  for (const f of files) await openImageFile(f, as);
}
