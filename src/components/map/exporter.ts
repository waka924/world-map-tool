/**
 * PNG 書き出し（図法・正距円筒の両方）。
 *
 * 視点は lib/geo/outputProjection（画面の描画と同じ関数）、見た目は renderSpec（画面と同じ組み立て）で決め、
 * GPU の renderToPixels（画面と同じ drawPass・シェーダー）で帯ごとに描く。
 * 書き出す直前に画面の視点を確定させる（settleProjection）ので、アニメーション中・ドラッグ直後でも画面どおりになる。
 *
 * 1. WebGL でオフスクリーン描画（帯ごと）→ 非プリマルチプライ RGBA
 * 2. グリッド・海岸線・計測線・スケールバーを Canvas2D に描いて JS でアルファ合成（色を変えないため）
 * 3. fast-png で Worker 内エンコード → ダウンロード
 *
 * 線の太さ・文字の大きさは「画面で見ている見た目」と同じ比率になるよう、ViewSpec の k 倍で描く。
 */

import { timestamp } from '../../lib/browser';
import { keyToHex } from '../../lib/color';
import type { ProjectionState } from '../../lib/geo/projection';
import {
  equirectViewSpec,
  equirectWholeSpec,
  exportFileName,
  nativeKmPerPx,
  nativeProjectionSpec,
  OUTPUT_PROJECTION_NAMES,
  projectionViewSpec,
  resolveOutputProjection,
  type EquirectView,
  type OutputProjection,
  type ProjectionViewSpec,
  type ViewSpec,
} from '../../lib/geo/outputProjection';
import { buildProjectionExportMeta, metaSidecarName, type ProjectionExportMeta } from '../../lib/geo/projectionMeta';
import { useAppStore, type AppState, type ExportBackground, type ThemeMode } from '../../store/appStore';
import { displayBaseKey, useDisplayVariantStore } from '../../store/displayVariantStore';
import { fileNameOfUrl } from '../../lib/preset/presetUrl';
import { useProjExportHistory } from '../../store/projectionExportHistory';
import { computeMaritimeNow, ensureMaritimeGpuReady, exportMaritimeLayer, maritimeOverlay } from '../../store/maritimeActions';
import { useMaritimeStore } from '../../store/maritimeStore';
import { encodePngInWorker } from '../../workers/analysisClient';
import { OVERLAY_THEMES } from './overlayTheme';
import type { MapRenderer } from './glRenderer';
import { drawProjectionOverlay } from './projectionOverlay';
import { drawOverlay } from './overlayDraw';
import { exportLook, gpuView, overlayCommon } from './renderSpec';

interface Registered {
  renderer: MapRenderer;
  /** 画面の地図領域のサイズ（CSS px） */
  screen: () => { w: number; h: number };
  /** 画面に出ている図法の視点を確定させてストアに書き戻し、その値を返す */
  settleProjection: () => ProjectionState;
  /** 2D 地図のいまの表示（CSS px） */
  view2d: () => EquirectView;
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

function bgColor(b: ExportBackground): [number, number, number, number] | null {
  if (b === 'dark') return [0.043, 0.059, 0.09, 1];
  if (b === 'white') return [1, 1, 1, 1];
  return null;
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));

/** いまの設定で書き出す図法（UI の表示用。視点は確定させない） */
export function outputProjectionOf(s: Pick<AppState, 'viewMode' | 'projection' | 'exportOptions'>): OutputProjection {
  return resolveOutputProjection(s.viewMode, s.projection.kind, s.exportOptions.projectionTarget);
}

/** 書き出し直前：画面の視点を確定させ、書き出す図法と視点を返す */
function settle(): { st: AppState; proj: ProjectionState; out: OutputProjection } {
  const proj = registered ? registered.settleProjection() : useAppStore.getState().projection;
  const st = useAppStore.getState();
  return { st, proj, out: resolveOutputProjection(st.viewMode, proj.kind, st.exportOptions.projectionTarget) };
}

function worldOf(st: AppState) {
  return st.target ?? st.overlays[0] ?? null;
}

function baseName(st: AppState): string {
  return (worldOf(st)?.name ?? 'map').replace(/\.png$/i, '');
}

/** 地図を描いた書き出しのファイル名の元：表示用の画像（衛星写真など）で描いたなら、その画像の名前 */
function drawnBaseName(st: AppState): string {
  const base = displayBaseKey(useDisplayVariantStore.getState(), st.target?.id);
  return base ? fileNameOfUrl(base, 'map').replace(/\.[A-Za-z0-9]+$/, '') : baseName(st);
}

// ---------------------------------------------------------------------------
// 指定サイズで描き直す（高解像度）
// ---------------------------------------------------------------------------

/** 高解像度書き出しの視点：図法はいまの図法ビュー、正距円筒は 2D 地図の表示範囲（現在の表示）か世界全体 */
function highResSpec(st: AppState, out: OutputProjection, proj: ProjectionState, reg: Registered): ViewSpec {
  const world = worldOf(st)!;
  const size = { w: st.exportOptions.width, h: st.exportOptions.height };
  const scr = reg.screen();
  if (out !== 'equirect') return projectionViewSpec(proj, size, scr);
  if (st.viewMode === 'map' && st.exportOptions.projectionTarget === 'current') return equirectViewSpec(reg.view2d(), size, scr);
  return equirectWholeSpec(world.width, world.height, size, scr);
}

/** いまの表示（または選んだ図法）を、指定したサイズで描き直して書き出す */
export async function exportMapPng(): Promise<void> {
  const st0 = useAppStore.getState();
  if (!registered) {
    st0.toast('error', '地図の描画が初期化されていません（WebGL2 が使えない環境の可能性があります）。');
    return;
  }
  const reg = registered;
  const { st, proj, out } = settle();
  const world = worldOf(st);
  if (!world) {
    st.toast('error', '書き出す地図がありません。');
    return;
  }
  const { width, height, background, includeOverlay, emphasize } = st.exportOptions;
  const max = reg.renderer.maxExportSize;
  if (!(width >= 16 && height >= 16 && width <= max && height <= max)) {
    st.toast('error', `書き出しサイズは 16〜${max.toLocaleString()}px の範囲で指定してください。`);
    return;
  }
  const spec = highResSpec(st, out, proj, reg);
  const themeMode = exportThemeMode(background, st.settings.theme);
  const name = OUTPUT_PROJECTION_NAMES[out];
  st.setBusy({ label: `${name}で ${width}×${height}px に描画中…`, ratio: null });
  try {
    await nextFrame();
    const rgba = reg.renderer.renderToPixels(
      {
        width,
        height,
        ...gpuView(spec),
        ...exportLook(st, themeMode, emphasize),
        devPx: spec.k,
        background: bgColor(background),
      },
      world.width,
      world.height,
    );
    if (includeOverlay) {
      st.setBusy({ label: 'グリッド・計測線を合成中…', ratio: null });
      await nextFrame();
      compositeOverlay(st, rgba, spec, themeMode, world, {
        grid: st.settings.showGrid,
        scaleBar: st.projOptions.showScaleBar,
        lines: true,
      });
    }
    st.setBusy({ label: 'PNG にエンコード中…', ratio: null });
    const { png } = await encodePngInWorker(rgba, width, height);
    const sel = st.selectedKey !== null ? st.palette[keyToHex(st.selectedKey)]?.name : '';
    const filename = exportFileName({
      baseName: drawnBaseName(st),
      output: out,
      selection: sel || undefined,
      width,
      height,
      stamp: timestamp(),
    });
    downloadBlob(png, filename);
    const note = spec.output !== 'equirect' ? recordProjectionExport(st, spec, proj, filename, 'highres') : '';
    useAppStore
      .getState()
      .toast('success', `${name}で ${filename} を書き出しました（${(png.byteLength / 1024 / 1024).toFixed(1)} MB）${note}`);
  } catch (e) {
    useAppStore.getState().toast('error', `書き出しに失敗しました: ${(e as Error).message}`);
  } finally {
    useAppStore.getState().setBusy(null);
  }
}

// ---------------------------------------------------------------------------
// 原寸（元画像の地上縮尺）：図法ビューのとき
// ---------------------------------------------------------------------------

export interface NativeProjectionPreview {
  output: Exclude<OutputProjection, 'equirect'>;
  width: number;
  height: number;
  kmPerPx: number;
  max: number;
}

/** 図法の原寸書き出しの大きさ（UI の表示用）。図法で書き出さないときは null */
export function nativeProjectionPreview(s: AppState = useAppStore.getState()): NativeProjectionPreview | null {
  const out = outputProjectionOf(s);
  const world = worldOf(s);
  if (out === 'equirect' || !world || !registered) return null;
  const spec = nativeProjectionSpec(s.projection, world.height, registered.screen());
  return {
    output: out,
    width: spec.width,
    height: spec.height,
    kmPerPx: nativeKmPerPx(s.settings.radiusKm, world.height),
    max: registered.renderer.maxExportSize,
  };
}

/** いまの図法・中心・回転・範囲のまま、中心の縮尺が元画像と同じ πR/H km/px になる大きさで書き出す */
export async function exportNativeProjectionPng(): Promise<void> {
  const st0 = useAppStore.getState();
  if (!registered) {
    st0.toast('error', '地図の描画が初期化されていません（WebGL2 が使えない環境の可能性があります）。');
    return;
  }
  const reg = registered;
  const { st, proj, out } = settle();
  const world = worldOf(st);
  if (!world) {
    st.toast('error', '書き出す地図がありません。');
    return;
  }
  if (out === 'equirect') {
    st.toast('error', '図法ビューを表示してから書き出してください（正距円筒は「等倍切り出し」を使います）。');
    return;
  }
  const spec = nativeProjectionSpec(proj, world.height, reg.screen());
  const max = reg.renderer.maxExportSize;
  if (spec.width > max || spec.height > max) {
    st.toast(
      'error',
      `原寸では ${spec.width.toLocaleString()}×${spec.height.toLocaleString()}px になり、上限 ${max.toLocaleString()}px を超えます。範囲を狭めてください。`,
    );
    return;
  }
  const o = st.exportOptions;
  const themeMode = exportThemeMode(o.background, st.settings.theme);
  const name = OUTPUT_PROJECTION_NAMES[out];
  st.setBusy({ label: `${name}で原寸 ${spec.width}×${spec.height}px に描画中…`, ratio: null });
  try {
    await nextFrame();
    const rgba = reg.renderer.renderToPixels(
      {
        width: spec.width,
        height: spec.height,
        ...gpuView(spec),
        ...exportLook(st, themeMode, false),
        devPx: spec.k,
        background: bgColor(o.background),
      },
      world.width,
      world.height,
    );
    if (o.native.overlayGrid || o.native.overlayLines) {
      st.setBusy({ label: 'グリッド・計測線を合成中…', ratio: null });
      await nextFrame();
      compositeOverlay(st, rgba, spec, themeMode, world, {
        grid: o.native.overlayGrid,
        scaleBar: o.native.overlayGrid && st.projOptions.showScaleBar,
        lines: o.native.overlayLines,
      });
    }
    st.setBusy({ label: 'PNG にエンコード中…', ratio: null });
    const { png } = await encodePngInWorker(rgba, spec.width, spec.height);
    const filename = exportFileName({
      baseName: drawnBaseName(st),
      output: out,
      variant: 'native',
      width: spec.width,
      height: spec.height,
      stamp: timestamp(),
    });
    downloadBlob(png, filename);
    const note = recordProjectionExport(st, spec, proj, filename, 'native');
    useAppStore
      .getState()
      .toast('success', `${name}で原寸の ${filename} を書き出しました（${(png.byteLength / 1024 / 1024).toFixed(1)} MB）${note}`);
  } catch (e) {
    useAppStore.getState().toast('error', `書き出しに失敗しました: ${(e as Error).message}`);
  } finally {
    useAppStore.getState().setBusy(null);
  }
}

// ---------------------------------------------------------------------------
// 領海・EEZ の透過レイヤー
// ---------------------------------------------------------------------------

/** 領海・EEZ の透過レイヤー：正距円筒なら Worker で元画像（または計算解像度）の大きさ、図法なら同じ縮尺でいまの範囲 */
export async function exportMaritimePng(): Promise<void> {
  const { st, proj, out } = settle();
  if (out === 'equirect') {
    await exportMaritimeLayer();
    return;
  }
  const target = st.target;
  if (!registered || !target) {
    st.toast('error', '計測対象レイヤーを開いてください。');
    return;
  }
  const reg = registered;
  const name = OUTPUT_PROJECTION_NAMES[out];
  try {
    st.setBusy({ label: '領海・EEZ を準備中…', ratio: null });
    if (!(await computeMaritimeNow())) throw new Error(useMaritimeStore.getState().result?.error ?? '領海・EEZ を計算できませんでした。');
    if (!(await ensureMaritimeGpuReady())) throw new Error('領海・EEZ の計算結果を GPU に載せられませんでした。');
    const ms = useMaritimeStore.getState();
    const r = ms.result!;
    const refH = ms.settings.layerTarget === 'grid' && r.gridH ? r.gridH : target.height;
    const spec: ProjectionViewSpec = nativeProjectionSpec(proj, refH, reg.screen());
    const max = reg.renderer.maxExportSize;
    if (spec.width > max || spec.height > max) {
      throw new Error(
        `この縮尺では ${spec.width.toLocaleString()}×${spec.height.toLocaleString()}px になり、上限 ${max.toLocaleString()}px を超えます。範囲を狭めるか「計算解像度」を選んでください。`,
      );
    }
    const mar = maritimeOverlay('light', { force: true });
    if (!mar) throw new Error('領海・EEZ の計算結果がありません。');
    st.setBusy({ label: `${name}で領海・EEZ を ${spec.width}×${spec.height}px に描画中…`, ratio: null });
    await nextFrame();
    // 地図の色はすべて透明にして、領海・EEZ の塗りと線だけを描く
    const hidden = new Set<number>(Array.from(target.palette).slice(1));
    const rgba = reg.renderer.renderToPixels(
      {
        width: spec.width,
        height: spec.height,
        ...gpuView(spec),
        layers: [{ id: target.id, opacity: 1, isTarget: true }],
        highlightKey: null,
        selection: null,
        dim: 'none',
        isolateKey: null,
        hiddenKeys: hidden,
        smooth: false,
        devPx: 1,
        background: null,
        maritime: mar,
      },
      target.width,
      target.height,
    );
    st.setBusy({ label: 'PNG にエンコード中…', ratio: null });
    const { png } = await encodePngInWorker(rgba, spec.width, spec.height);
    const filename = exportFileName({ baseName: baseName(st), output: out, variant: 'maritime', width: spec.width, height: spec.height });
    downloadBlob(png, filename);
    const note = recordProjectionExport(st, spec, proj, filename, 'maritime');
    useAppStore.getState().toast('success', `${name}で透過レイヤー ${filename} を書き出しました${note}`);
  } catch (e) {
    useAppStore.getState().toast('error', (e as Error).message);
  } finally {
    useAppStore.getState().setBusy(null);
  }
}

// ---------------------------------------------------------------------------
// 復元用メタデータ（逆投影で正距円筒へ戻すため）
// ---------------------------------------------------------------------------

function metaOf(
  st: AppState,
  spec: ProjectionViewSpec,
  proj: ProjectionState,
  filename?: string,
  kind?: ProjectionExportMeta['exportKind'],
) {
  const world = worldOf(st)!;
  return buildProjectionExportMeta({
    state: proj,
    frame: spec.frame,
    width: spec.width,
    height: spec.height,
    sourceWidth: world.width,
    sourceHeight: world.height,
    fileName: filename,
    sourceName: world.name,
    exportKind: kind,
  });
}

/** 図法で書き出したあと：復元用メタデータを履歴に残し、指定があれば .proj.json もダウンロードする。トーストに足す文を返す */
function recordProjectionExport(
  st: AppState,
  spec: ProjectionViewSpec,
  proj: ProjectionState,
  filename: string,
  kind: ProjectionExportMeta['exportKind'],
): string {
  const meta = metaOf(st, spec, proj, filename, kind);
  useProjExportHistory.getState().add(meta);
  if (!st.exportOptions.saveProjMeta) return '。逆投影用の情報を履歴に保存しました';
  const json = new TextEncoder().encode(JSON.stringify(meta, null, 2));
  // 2 つ続けてのダウンロードをブラウザに止められにくいよう、少し間をあける
  setTimeout(() => downloadBlob(json, metaSidecarName(filename), 'application/json'), 400);
  return `。逆投影用の ${metaSidecarName(filename)} も保存します`;
}

/** いまの図法ビュー・書き出しサイズで「指定サイズで描き直す」を実行したときの復元用メタデータ（手動入力の下書き用） */
export function currentProjectionExportMeta(): ProjectionExportMeta | null {
  if (!registered) return null;
  const st0 = useAppStore.getState();
  if (st0.viewMode !== 'projection' || !worldOf(st0)) return null;
  const { st, proj } = settle();
  const spec = projectionViewSpec(proj, { w: st.exportOptions.width, h: st.exportOptions.height }, registered.screen());
  return metaOf(st, spec, proj);
}

// ---------------------------------------------------------------------------
// 重ね描きの合成
// ---------------------------------------------------------------------------

/** ベクタの重ね描きを帯ごとに描いて、rgba（非プリマルチプライ）の上にアルファ合成する（図法・正距円筒の両方） */
function compositeOverlay(
  st: AppState,
  rgba: Uint8Array,
  spec: ViewSpec,
  themeMode: ThemeMode,
  world: { width: number; height: number },
  show: { grid: boolean; scaleBar: boolean; lines: boolean },
): void {
  const common = overlayCommon(st);
  const lines = show.lines ? common : { ...common, measurements: [], boundaries: [], compare: [], areaPolygon: null };
  const { width, height, k } = spec;
  const bandH = Math.max(1, Math.min(height, Math.floor((8 * 1024 * 1024) / width)));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = bandH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  for (let y0 = 0; y0 < height; y0 += bandH) {
    const rows = Math.min(bandH, height - y0);
    if (spec.output === 'equirect') {
      const lv = spec.logical;
      drawOverlay(canvas, {
        ...lines,
        cssW: width / k,
        cssH: rows / k,
        dpr: k,
        view: { scale: lv.scale, ox: lv.ox, oy: lv.oy - y0 / k },
        worldW: world.width,
        worldH: world.height,
        showGrid: show.grid,
        selectedMeasurementId: null,
        draft: null,
        draftColor: '#22D3EE',
        cursor: null,
        hoverVertex: null,
        theme: OVERLAY_THEMES[themeMode],
        forExport: true,
        labelOrigin: { x: 0, y: -y0 / k },
      });
    } else {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, bandH);
      ctx.setTransform(k, 0, 0, k, 0, -y0);
      drawProjectionOverlay(ctx, {
        ...lines,
        frame: spec.logical,
        w: spec.logicalW,
        h: spec.logicalH,
        clip: { x0: 0, y0: y0 / k, x1: spec.logicalW, y1: (y0 + rows) / k },
        showGrid: show.grid,
        showScaleBar: show.scaleBar,
        selectedMeasurementId: null,
        draft: null,
        draftColor: '#22D3EE',
        cursor: null,
        hoverVertex: null,
        forExport: true,
        theme: OVERLAY_THEMES[themeMode],
      });
    }
    alphaOver(rgba, ctx.getImageData(0, 0, width, rows).data, y0 * width * 4);
  }
}

/** rgba（非プリマルチプライ）の base バイト目から、ov を上にアルファ合成する */
export function alphaOver(rgba: Uint8Array, ov: Uint8ClampedArray, base: number): void {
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
