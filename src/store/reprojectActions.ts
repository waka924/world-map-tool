/**
 * 逆投影（外部ソフトで描き込んだ図法画像 → 正距円筒）の操作。
 * 画素の処理はすべて Worker（デコード・逆投影・帯ごとの PNG 圧縮）。UI スレッドは結果の PNG と、
 * プレビューの ImageBitmap（そのまま GPU へ）だけを受け取る。
 */

import { cropGuide } from '../lib/raster/cropGuide';
import { DEFAULT_MAX_ANGLE_DEG, type ReprojectOptions } from '../lib/raster/reproject';
import { metaSidecarName, parseProjectionExportMeta, type ProjectionExportMeta } from '../lib/geo/projectionMeta';
import { readPngSize } from '../lib/png/decode';
import { currentProjectionExportMeta, downloadBlob } from '../components/map/exporter';
import { layerRenderer } from '../components/map/layerUpload';
import { dropEditedInWorker, loadEditedInWorker, onAnalysisWorkerReset, reprojectInWorker } from '../workers/analysisClient';
import { useAppStore } from './appStore';
import { useProjExportHistory } from './projectionExportHistory';
import { activeReprojMeta, reprojOutputSize, useReprojectStore, type ReprojRange } from './reprojectStore';

/** プレビューの幅の上限（GPU のテクスチャ。高さは半分） */
export const PREVIEW_MAX_WIDTH = 4096;
/** 読み込める編集済み画像の画素数の上限（RGBA で約 1.2 GB） */
const MAX_EDITED_PIXELS = 300_000_000;

export function currentReprojMeta(): ProjectionExportMeta | null {
  return activeReprojMeta(useReprojectStore.getState(), useProjExportHistory.getState().items);
}

export function reprojOptionsOf(meta: ProjectionExportMeta): ReprojectOptions {
  const st = useReprojectStore.getState().settings;
  return {
    interp: st.interp,
    featherPx: st.featherPx,
    maxAngleDeg: st.maxAngleDeg ?? DEFAULT_MAX_ANGLE_DEG[meta.projection],
  };
}

// Worker が作り直されたら、読み込んだ画像は消えている
onAnalysisWorkerReset(() => {
  const s = useReprojectStore.getState();
  if (s.edited) s.patch({ edited: null, loading: false });
  setPreviewOff();
});

/** 編集済みの図法 PNG を読み込む（ドロップ・ファイル選択） */
export async function loadEditedPng(file: File): Promise<void> {
  const app = useAppStore.getState();
  const st = useReprojectStore.getState();
  try {
    const head = new Uint8Array(await file.slice(0, 33).arrayBuffer());
    const { width, height } = readPngSize(head);
    if (width * height > MAX_EDITED_PIXELS)
      throw new Error(
        `${width.toLocaleString()}×${height.toLocaleString()}px は大きすぎます（3 億画素まで）。縮小して書き出してください。`,
      );
    st.patch({ loading: true });
    app.setBusy({ label: `${file.name} を読み込み中…`, ratio: null });
    const r = await loadEditedInWorker(file);
    useReprojectStore.getState().patch({
      loading: false,
      edited: {
        name: file.name,
        width: r.width,
        height: r.height,
        info: r.info,
        transparentPixels: r.transparentPixels,
        partialPixels: r.partialPixels,
      },
      last: null,
    });
    schedulePreview(0);
  } catch (e) {
    useReprojectStore.getState().patch({ loading: false });
    app.toast('error', `編集済み PNG を読み込めませんでした: ${(e as Error).message}`);
  } finally {
    useAppStore.getState().setBusy(null);
  }
}

export function clearEditedPng(): void {
  useReprojectStore.getState().patch({ edited: null, last: null });
  setPreviewOff();
  void dropEditedInWorker().catch(() => undefined);
}

/** .proj.json を読み込む */
export async function loadMetaFile(file: File): Promise<void> {
  const app = useAppStore.getState();
  try {
    const r = parseProjectionExportMeta(JSON.parse(await file.text()));
    if ('error' in r) throw new Error(r.error);
    useReprojectStore.getState().patch({ metaSource: 'file', fileMeta: { name: file.name, meta: r.meta } });
    schedulePreview(0);
  } catch (e) {
    app.toast('error', `復元用メタデータを読み込めませんでした: ${(e as Error).message}`);
  }
}

/** 復元用メタデータを .proj.json としてダウンロード */
export function downloadMetaJson(meta: ProjectionExportMeta): void {
  const name = meta.fileName
    ? metaSidecarName(meta.fileName)
    : `projection_${meta.projection}_${meta.imageWidth}x${meta.imageHeight}.proj.json`;
  downloadBlob(new TextEncoder().encode(JSON.stringify(meta, null, 2)), name, 'application/json');
}

/** 手動入力の下書きを、いまの図法ビューと書き出しサイズから作る */
export function manualFromCurrentView(): boolean {
  const meta = currentProjectionExportMeta();
  if (!meta) {
    useAppStore.getState().toast('error', '図法ビューを表示してから押してください（いまの中心・回転・範囲と書き出しサイズを使います）。');
    return false;
  }
  useReprojectStore.getState().patch({ metaSource: 'manual', manual: meta });
  schedulePreview(0);
  return true;
}

// ---------------------------------------------------------------------------
// プレビュー（地図に重ねる一時オーバーレイ）
// ---------------------------------------------------------------------------

let previewSeq = 0;
let previewTimer: ReturnType<typeof setTimeout> | null = null;

function setPreviewOff(): void {
  previewSeq++;
  layerRenderer()?.setPreviewImage(null);
  const p = useReprojectStore.getState().preview;
  if (p.status !== 'idle') useReprojectStore.getState().setPreview({ status: 'idle', error: undefined });
}

export function setPreviewOn(on: boolean): void {
  useReprojectStore.getState().setPreview({ on });
  if (on) schedulePreview(0);
  else setPreviewOff();
}

/** 設定が変わったら少し待ってプレビューを作り直す（オンのときだけ） */
export function schedulePreview(delay = 250): void {
  if (previewTimer) clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    previewTimer = null;
    void refreshPreview();
  }, delay);
}

async function refreshPreview(): Promise<void> {
  const s = useReprojectStore.getState();
  if (!s.preview.on) return;
  const meta = currentReprojMeta();
  if (!s.edited || !meta) {
    setPreviewOff();
    return;
  }
  const renderer = layerRenderer();
  if (!renderer) {
    s.setPreview({ status: 'error', error: '地図の描画が初期化されていません。' });
    return;
  }
  const seq = ++previewSeq;
  const outW = Math.min(PREVIEW_MAX_WIDTH, meta.sourceWidth);
  const outH = Math.max(1, Math.round(outW / 2));
  s.setPreview({ status: 'busy', error: undefined });
  try {
    const r = await reprojectInWorker({ meta, outW, outH, options: reprojOptionsOf(meta), mode: 'preview' });
    if (seq !== previewSeq || !useReprojectStore.getState().preview.on) {
      r.bitmap?.close();
      return;
    }
    layerRenderer()?.setPreviewImage(r.bitmap ?? null);
    r.bitmap?.close();
    useReprojectStore.getState().setPreview({ status: 'ready', width: outW, height: outH, drawn: r.drawn });
  } catch (e) {
    if (seq === previewSeq) useReprojectStore.getState().setPreview({ status: 'error', error: (e as Error).message });
  }
}

// ---------------------------------------------------------------------------
// 書き出し
// ---------------------------------------------------------------------------

const RANGE_LABEL: Record<ReprojRange, string> = {
  patch: '該当範囲だけ',
  full: '全体サイズの透過レイヤー',
  composite: 'ベースマップに合成',
};

export function reprojFileName(
  editedName: string,
  range: ReprojRange,
  outW: number,
  outH: number,
  rect: { x: number; y: number; w: number; h: number },
): string {
  const base = editedName.replace(/\.png$/i, '').replace(/[\\/:*?"<>|\s]+/g, '-') || 'map';
  if (range === 'patch') return `${base}_equirect_x${rect.x}_y${rect.y}_${rect.w}x${rect.h}.png`;
  if (range === 'composite') return `${base}_equirect_composite_${outW}x${outH}.png`;
  return `${base}_equirect_${outW}x${outH}.png`;
}

/** 正距円筒に戻して PNG を書き出す */
export async function exportReprojected(): Promise<void> {
  const app = useAppStore.getState();
  const s = useReprojectStore.getState();
  const meta = currentReprojMeta();
  if (!s.edited) return app.toast('error', '編集済みの図法 PNG を読み込んでください。');
  if (!meta) return app.toast('error', '復元用メタデータを選んでください（書き出し履歴・.proj.json・手動入力）。');
  const range = s.settings.range;
  const baseLayerId = range === 'composite' ? (app.target?.id ?? null) : null;
  if (range === 'composite' && !baseLayerId) return app.toast('error', '合成するベースマップ（計測対象レイヤー）を開いてください。');
  const { w: outW, h: outH } = reprojOutputSize(meta, s.settings);
  const label = `正距円筒（${outW.toLocaleString()}×${outH.toLocaleString()}px・${RANGE_LABEL[range]}）に戻しています…`;
  app.setBusy({ label, ratio: 0 });
  try {
    const r = await reprojectInWorker({ meta, outW, outH, options: reprojOptionsOf(meta), mode: range, baseLayerId }, (stage, ratio) => {
      const pre = stage === 'reprojectScan' ? '範囲を調べています' : '逆投影して圧縮しています';
      useAppStore.getState().setBusy({ label: `${pre}（${outW.toLocaleString()}×${outH.toLocaleString()}px）…`, ratio });
    });
    if (!r.png) throw new Error('PNG を作れませんでした。');
    const filename = reprojFileName(s.edited.name, range, outW, outH, r.rect);
    downloadBlob(r.png, filename);
    useReprojectStore.getState().patch({ last: { filename, mode: range, outW, outH, rect: r.rect, drawn: r.drawn, ms: r.ms } });
    const g = cropGuide(outW, outH, r.rect);
    const extra = range === 'patch' ? `（${g.w.toLocaleString()}×${g.h.toLocaleString()}px。復元余白はパネルに表示）` : '';
    useAppStore
      .getState()
      .toast(
        'success',
        `${filename} を書き出しました${extra}（${(r.png.byteLength / 1024 / 1024).toFixed(1)} MB、${(r.ms / 1000).toFixed(1)} 秒）`,
      );
  } catch (e) {
    useAppStore.getState().toast('error', `逆投影に失敗しました: ${(e as Error).message}`);
  } finally {
    useAppStore.getState().setBusy(null);
  }
}

// 設定・メタデータの選択が変わったらプレビューを作り直す
useReprojectStore.subscribe((s, prev) => {
  if (!s.preview.on) return;
  if (
    s.metaSource !== prev.metaSource ||
    s.historyId !== prev.historyId ||
    s.fileMeta !== prev.fileMeta ||
    s.manual !== prev.manual ||
    s.settings.interp !== prev.settings.interp ||
    s.settings.featherPx !== prev.settings.featherPx ||
    s.settings.maxAngleDeg !== prev.settings.maxAngleDeg
  )
    schedulePreview();
});
useProjExportHistory.subscribe((s, prev) => {
  if (s.items !== prev.items && useReprojectStore.getState().metaSource === 'history') schedulePreview();
});
