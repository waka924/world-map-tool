/**
 * 元画像からの等倍切り出し（2D ネイティブ書き出し）。
 *
 * - 切り出しは Worker が保持する元解像度のインデックスから行い、拡縮・補間は一切しない（1 元ピクセル = 1 出力ピクセル）。
 * - 重ね描き（グリッド・海岸線など）を合成しないときは Worker が直接 PNG にする
 *   （現れた色が 256 以下ならインデックスカラー PNG、超えれば RGB/RGBA）。
 * - 合成するときは RGBA を受け取り、2D 地図の描画処理を「1 元ピクセル = 1 CSS px」で帯ごとに描いてアルファ合成する。
 */

import { cropFileName, cropFromView, cropWithMargin, normalizeCrop, type CropRect } from '../../lib/raster/cropGuide';
import { useAppStore, useCursorStore, type AppState, type ExportBackground } from '../../store/appStore';
import { colorBoundsInWorker, cropLayerInWorker, encodePngInWorker } from '../../workers/analysisClient';
import { selectionPixelBox } from '../../store/selectionActions';
import { buildBoundaryLayers } from './boundaryLayers';
import { alphaOver, downloadBlob, exportThemeMode } from './exporter';
import { waterHiddenKeys } from './hiddenKeys';
import { drawOverlay } from './overlayDraw';
import { OVERLAY_THEMES } from './overlayTheme';

/** 色の外接矩形のキャッシュ（対象レイヤー ID と色ごと） */
const boundsCache = new Map<string, CropRect | null>();

export async function selectionBounds(layerId: string, key: number): Promise<CropRect | null> {
  const ck = `${layerId}:${key}`;
  if (boundsCache.has(ck)) return boundsCache.get(ck)!;
  const { rect } = await colorBoundsInWorker(layerId, key);
  if (boundsCache.size > 256) boundsCache.clear();
  boundsCache.set(ck, rect);
  return rect;
}

export type NativeRectResult = { rect: CropRect; note?: string } | { rect: null; reason: string };

/** いまの設定から切り出し範囲を決める（選択範囲は Worker に外接矩形を問い合わせる） */
export async function resolveNativeCropRect(st: AppState = useAppStore.getState()): Promise<NativeRectResult> {
  const t = st.target;
  if (!t) return { rect: null, reason: '計測対象レイヤーを開いてください。' };
  const W = t.width;
  const H = t.height;
  const o = st.exportOptions.native;
  if (o.range === 'selection') {
    const margin = Math.max(0, Math.round(o.margin));
    if (st.selectedKey !== null) {
      const b = await selectionBounds(t.id, st.selectedKey);
      if (!b) return { rect: null, reason: '選択中の色が画像にありません。' };
      return { rect: cropWithMargin(W, H, b, margin) };
    }
    // 大陸・島（陸塊）や水塊を選んでいれば、その外接矩形（日付変更線をまたぐときは x + w > W）
    const box = selectionPixelBox(st);
    if (box && box.w > 0 && box.h > 0) {
      const note = st.selectedLandId !== null ? '選択中の大陸・島の外接矩形' : '選択中の水域の外接矩形';
      return { rect: cropWithMargin(W, H, { x: box.x0, y: box.y0, w: box.w, h: box.h }, margin), note };
    }
    if (st.selectedLandId !== null || st.selectedWaterId !== null)
      return { rect: null, reason: '選択中の大陸・島／水域の範囲を計算中です。少し待ってから開き直してください。' };
    return { rect: null, reason: '国・管区（色）、大陸・島、水域のいずれかを選択してください。' };
  }
  if (o.range === 'view') {
    const v = useCursorStore.getState().view2d;
    if (!v)
      return {
        rect: null,
        reason: '2D 地図を一度表示してください（その表示範囲を使います）。',
      };
    const r = cropFromView(W, H, v, v.cssW, v.cssH);
    if (!r) return { rect: null, reason: '2D 地図の表示範囲に画像がありません。' };
    return { rect: r };
  }
  return { rect: normalizeCrop(W, H, o.manual) };
}

function fillColor(b: ExportBackground): number | null {
  if (b === 'dark') return 0x0b0f17;
  if (b === 'white') return 0xffffff;
  return null;
}

/** Canvas の 1 辺の上限（主要ブラウザの共通値） */
const MAX_CANVAS_SIDE = 32767;

export interface NativeCropOutput {
  png: Uint8Array<ArrayBuffer>;
  filename: string;
  rect: CropRect;
  format: 'indexed' | 'rgb' | 'rgba';
  colors: number;
}

/** 等倍切り出しの PNG を作る（ダウンロードはしない） */
export async function generateNativeCropPng(rect: CropRect): Promise<NativeCropOutput> {
  const st = useAppStore.getState();
  const t = st.target;
  if (!t) throw new Error('計測対象レイヤーがありません。');
  const W = t.width;
  const H = t.height;
  const r = normalizeCrop(W, H, rect);
  const o = st.exportOptions.native;
  const { background } = st.exportOptions;
  const hidden = waterHiddenKeys(st);
  const isolateKey = st.projOptions.isolate && st.selectedKey !== null ? st.selectedKey : null;
  const withOverlay = o.overlayGrid || o.overlayLines;
  const base = {
    layerId: t.id,
    x: r.x,
    y: r.y,
    w: r.w,
    h: r.h,
    hiddenKeys: hidden ? [...hidden] : [],
    isolateKey,
    fill: fillColor(background),
  };
  const filename = cropFileName(t.name, r, o.appendCoords);

  if (!withOverlay) {
    const res = await cropLayerInWorker({ ...base, output: 'png' });
    return {
      png: res.png!,
      filename,
      rect: r,
      format: res.format,
      colors: res.colors,
    };
  }
  if (r.w > MAX_CANVAS_SIDE) throw new Error(`重ね描きを合成できる幅は ${MAX_CANVAS_SIDE.toLocaleString()}px までです。`);
  const res = await cropLayerInWorker({ ...base, output: 'rgba' });
  const rgba = res.rgba!;
  compositeNativeOverlay(st, rgba, r, W, H, exportThemeMode(background, st.settings.theme));
  const { png } = await encodePngInWorker(rgba, r.w, r.h);
  return { png, filename, rect: r, format: 'rgba', colors: res.colors };
}

/** 2D 地図の重ね描きを、元画像 px = CSS px の縮尺で帯ごとに描いて合成する */
function compositeNativeOverlay(st: AppState, rgba: Uint8Array, r: CropRect, W: number, H: number, themeMode: 'light' | 'dark'): void {
  const o = st.exportOptions.native;
  const wraps = r.x + r.w > W;
  const bandH = Math.max(1, Math.min(r.h, Math.floor((16 * 1024 * 1024) / r.w)));
  const canvas = document.createElement('canvas');
  canvas.width = r.w;
  canvas.height = bandH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const boundaries = o.overlayLines ? buildBoundaryLayers(st) : [];
  const areaPolygon = o.overlayLines && st.tab === 'coast' ? st.areaFilter : null;
  for (let y0 = 0; y0 < r.h; y0 += bandH) {
    const rows = Math.min(bandH, r.h - y0);
    const common = {
      cssW: r.w,
      cssH: rows,
      dpr: 1,
      worldW: W,
      worldH: H,
      showGrid: o.overlayGrid,
      gridStep: st.settings.gridStep,
      measurements: o.overlayLines ? st.measurements : [],
      selectedMeasurementId: null,
      draft: null,
      draftColor: '#22D3EE',
      cursor: null,
      hoverVertex: null,
      radiusKm: st.settings.radiusKm,
      boundaries,
      areaPolygon,
      theme: OVERLAY_THEMES[themeMode],
      forExport: true,
      labelOrigin: { x: 0, y: -y0 },
    };
    drawOverlay(canvas, {
      ...common,
      view: { scale: 1, ox: -r.x, oy: -(r.y + y0) },
    });
    // 日付変更線をまたぐ：元画像の左端（x = 0〜）を右側に続けて描く
    if (wraps)
      drawOverlay(canvas, {
        ...common,
        view: { scale: 1, ox: W - r.x, oy: -(r.y + y0) },
        keepContents: true,
        skipLatLabels: true,
      });
    alphaOver(rgba, ctx.getImageData(0, 0, r.w, rows).data, y0 * r.w * 4);
  }
}

/** 等倍切り出しを書き出す（ダウンロード） */
export async function exportNativeCrop(): Promise<void> {
  const st = useAppStore.getState();
  const res = await resolveNativeCropRect(st);
  if (!res.rect) {
    st.toast('error', res.reason);
    return;
  }
  const r = res.rect;
  st.setBusy({
    label: `元画像から ${r.w.toLocaleString()}×${r.h.toLocaleString()}px を等倍で切り出し中…`,
    ratio: null,
  });
  try {
    await new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 0)));
    const out = await generateNativeCropPng(r);
    downloadBlob(out.png, out.filename);
    const fmt = out.format === 'indexed' ? `インデックスカラー ${out.colors} 色` : out.format.toUpperCase();
    useAppStore
      .getState()
      .toast('success', `${out.filename} を書き出しました（${fmt}、${(out.png.byteLength / 1024 / 1024).toFixed(1)} MB）`);
  } catch (e) {
    useAppStore.getState().toast('error', `切り出しに失敗しました: ${(e as Error).message}`);
  } finally {
    useAppStore.getState().setBusy(null);
  }
}
