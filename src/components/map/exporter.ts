/**
 * 図法ビューの高解像度 PNG 書き出し。
 *
 * 1. WebGL でオフスクリーン描画（帯ごと）→ 非プリマルチプライ RGBA
 * 2. グリッド・海岸線・計測線・スケールバーを Canvas2D に描いて JS でアルファ合成（色を変えないため）
 * 3. fast-png で Worker 内エンコード → ダウンロード
 *
 * 線の太さ・文字の大きさは「画面で見ている見た目」と同じ比率になるよう、
 * 書き出しサイズ ÷ 画面の地図サイズ で拡大して描く。
 */

import { buildBoundaryLayers } from './boundaryLayers';
import { timestamp } from '../../lib/browser';
import { keyToHex } from '../../lib/color';
import { projectionFrame, type ProjectionFrame } from '../../lib/geo/projection';
import { useAppStore, type ExportBackground, type ThemeMode } from '../../store/appStore';
import { OVERLAY_THEMES } from './overlayTheme';
import { encodePngInWorker } from '../../workers/analysisClient';
import type { MapRenderer, RenderLayer } from './glRenderer';
import { drawProjectionOverlay } from './projectionOverlay';
import { waterHiddenKeys } from './hiddenKeys';
import { maritimeOverlay } from '../../store/maritimeActions';
import { highlightStyleOf, selectionMaskRef } from '../../store/selectionActions';

interface Registered {
  renderer: MapRenderer;
  /** 画面の地図領域のサイズ（CSS px） */
  screen: () => { w: number; h: number };
}

let registered: Registered | null = null;

export function registerExportRenderer(r: Registered | null): void {
  registered = r;
}

export function maxExportSize(): number {
  return registered?.renderer.maxExportSize ?? 8192;
}

/** 書き出しの重ね描きの配色：背景が白ならライト、暗色ならダーク、透明なら画面のテーマ */
export function exportThemeMode(background: ExportBackground, appTheme: ThemeMode): ThemeMode {
  if (background === 'white') return 'light';
  if (background === 'dark') return 'dark';
  return appTheme;
}

export function downloadBlob(data: Uint8Array, filename: string, type = 'image/png'): void {
  const blob = new Blob([data as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function bgColor(b: 'transparent' | 'dark' | 'white'): [number, number, number, number] | null {
  if (b === 'dark') return [0.043, 0.059, 0.09, 1];
  if (b === 'white') return [1, 1, 1, 1];
  return null;
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));

/** 現在の図法ビューを書き出す */
export async function exportProjectionPng(): Promise<void> {
  const st = useAppStore.getState();
  if (!registered) {
    st.toast('error', '地図の描画が初期化されていません（WebGL2 が使えない環境の可能性があります）。');
    return;
  }
  const { renderer } = registered;
  const target = st.target;
  const world = target ?? st.overlays[0];
  if (!world) {
    st.toast('error', '書き出す地図がありません。');
    return;
  }
  const { width, height, background, includeOverlay, emphasize } = st.exportOptions;
  const max = renderer.maxExportSize;
  if (!(width >= 16 && height >= 16 && width <= max && height <= max)) {
    st.toast('error', `書き出しサイズは 16〜${max.toLocaleString()}px の範囲で指定してください。`);
    return;
  }
  const isolateKey = st.projOptions.isolate && st.selectedKey !== null && target ? st.selectedKey : null;
  const layers: RenderLayer[] = [];
  for (const o of st.overlays) if (o.visible && o.placement === 'below') layers.push({ id: o.id, opacity: o.opacity, isTarget: false });
  if (target) layers.push({ id: target.id, opacity: 1, isTarget: true });
  for (const o of st.overlays) if (o.visible && o.placement === 'above') layers.push({ id: o.id, opacity: o.opacity, isTarget: false });

  // 画面の見た目を書き出しサイズへ拡大する倍率
  const scr = registered.screen();
  const k = Math.min(16, Math.max(0.5, Math.min(width, height) / Math.max(1, Math.min(scr.w, scr.h))));
  const lw = width / k;
  const lh = height / k;
  const f = projectionFrame(st.projection, lw, lh);
  const themeMode = exportThemeMode(background, st.settings.theme);

  st.setBusy({
    label: `図法ビューを ${width}×${height}px で描画中…`,
    ratio: null,
  });
  try {
    await nextFrame();
    const rgba = renderer.renderProjectionToPixels(
      {
        width,
        height,
        projection: {
          kind: f.kind,
          m: f.m,
          zoom: f.zoom * k,
          cx: f.cx * k,
          cy: f.cy * k,
        },
        layers,
        // 強調：選択中の対象は蛍光ペン風（画面と同じ色）、ほかは背景に合わせて暗く／薄く。水塊はその水塊だけ
        highlightKey: emphasize && target ? st.selectedKey : null,
        selection: emphasize && target ? selectionMaskRef(st) : null,
        highlightStyle: highlightStyleOf(st.settings),
        dim:
          emphasize && target && (st.selectedKey !== null || selectionMaskRef(st) !== null)
            ? themeMode === 'light'
              ? 'lighten'
              : 'darken'
            : 'none',
        devPx: k,
        isolateKey,
        hiddenKeys: waterHiddenKeys(st),
        smooth: !st.settings.pixelated,
        background: bgColor(background),
        // 領海・EEZ を表示中なら合成する（画面と同じ見た目）
        maritime: maritimeOverlay(themeMode),
      },
      world.width,
      world.height,
    );
    if (includeOverlay) {
      st.setBusy({ label: 'グリッド・計測線を合成中…', ratio: null });
      await nextFrame();
      compositeOverlay(rgba, width, height, k, f, lw, lh, themeMode);
    }
    st.setBusy({ label: 'PNG にエンコード中…', ratio: null });
    const { png } = await encodePngInWorker(rgba, width, height);
    const name = (target?.name ?? world.name).replace(/\.png$/i, '');
    const sel = st.selectedKey !== null ? st.palette[keyToHex(st.selectedKey)]?.name : '';
    const parts = [name, st.projection.kind, sel || '', `${width}x${height}`, timestamp()].filter(Boolean);
    const filename = `${parts.join('_').replace(/[\\/:*?"<>|\s]+/g, '-')}.png`;
    downloadBlob(png, filename);
    useAppStore.getState().toast('success', `${filename} を書き出しました（${(png.byteLength / 1024 / 1024).toFixed(1)} MB）`);
  } catch (e) {
    useAppStore.getState().toast('error', `書き出しに失敗しました: ${(e as Error).message}`);
  } finally {
    useAppStore.getState().setBusy(null);
  }
}

/** ベクタの重ね描きを帯ごとに描いて、rgba（非プリマルチプライ）の上にアルファ合成する */
function compositeOverlay(
  rgba: Uint8Array,
  width: number,
  height: number,
  k: number,
  f: ProjectionFrame,
  lw: number,
  lh: number,
  themeMode: ThemeMode,
): void {
  const st = useAppStore.getState();
  const boundaries = buildBoundaryLayers(st);
  const areaPolygon = st.tab === 'coast' ? st.areaFilter : null;
  const bandH = Math.max(1, Math.min(height, Math.floor((8 * 1024 * 1024) / width)));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = bandH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  for (let y0 = 0; y0 < height; y0 += bandH) {
    const rows = Math.min(bandH, height - y0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, bandH);
    ctx.setTransform(k, 0, 0, k, 0, -y0);
    drawProjectionOverlay(ctx, {
      frame: f,
      w: lw,
      h: lh,
      clip: { x0: 0, y0: y0 / k, x1: lw, y1: (y0 + rows) / k },
      showGrid: st.settings.showGrid,
      gridStep: st.settings.gridStep,
      showScaleBar: st.projOptions.showScaleBar,
      radiusKm: st.settings.radiusKm,
      measurements: st.measurements,
      selectedMeasurementId: null,
      draft: null,
      draftColor: '#22D3EE',
      cursor: null,
      hoverVertex: null,
      boundaries,
      areaPolygon,
      forExport: true,
      theme: OVERLAY_THEMES[themeMode],
    });
    alphaOver(rgba, ctx.getImageData(0, 0, width, rows).data, y0 * width * 4);
  }
}

/** rgba（非プリマルチプライ）の base バイト目から、ov を上にアルファ合成する */
export function alphaOver(rgba: Uint8Array, ov: Uint8ClampedArray, base: number): void {
  {
    for (let i = 0; i < ov.length; i += 4) {
      const oa = ov[i + 3];
      if (oa === 0) continue;
      const j = base + i;
      if (oa === 255) {
        rgba[j] = ov[i];
        rgba[j + 1] = ov[i + 1];
        rgba[j + 2] = ov[i + 2];
        rgba[j + 3] = 255;
        continue;
      }
      const a1 = oa / 255;
      const a0 = (rgba[j + 3] / 255) * (1 - a1);
      const A = a1 + a0;
      rgba[j] = Math.round((ov[i] * a1 + rgba[j] * a0) / A);
      rgba[j + 1] = Math.round((ov[i + 1] * a1 + rgba[j + 1] * a0) / A);
      rgba[j + 2] = Math.round((ov[i + 2] * a1 + rgba[j + 2] * a0) / A);
      rgba[j + 3] = Math.round(A * 255);
    }
  }
}
