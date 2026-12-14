/**
 * 選択（国・管区の色、水塊、陸塊）の操作と、水塊・陸塊ハイライト用マスクの管理。
 *
 * - 選択ロック：何かを選択している間は、地図・一覧のクリックで選択を切り替えない（lib/selection.ts）。
 *   切り替えようとしたときは「選択固定中」と控えめに知らせる。解除は「解除 ×」（clearSelectionNow）だけ。
 * - 水塊・陸塊を選んだら、Worker にそれだけのビットマスク（外接矩形、1 bit / 画素）を作ってもらい、
 *   R8UI のタイルとして GPU に載せる。シェーダーはそのマスクで、同じ色のほかの海・ほかの島ではなく
 *   その水塊・その大陸／島だけを塗る（マスクは選択中の 1 つだけ）。
 */

import { create } from 'zustand';
import { hexToUnitRgb } from '../lib/highlight';
import { highlightColorKey, type SelectOutcome } from '../lib/selection';
import type { HighlightStyle, SelectionMaskRef } from '../components/map/glRenderer';
import { ensureLayerUploaded, layerRenderer, pinLayer, unpinLayer } from '../components/map/layerUpload';
import { dropWaterMaskInWorker, landMaskInWorker, onAnalysisWorkerReset, waterMaskInWorker } from '../workers/analysisClient';
import { useAppStore, type AppState, type Settings } from './appStore';
import { cancelWaterMeasure, ensureWater, measureWaterBody, waterIdAt } from './boundaryActions';
import { landIdAt, landSeedKeyOfId, readyLand } from './landActions';
import { useLandStore } from './landStore';
import { ensureTargetInWorker } from './workerLayers';

// ---------------------------------------------------------------------------
// 選択ロックつきの選択
// ---------------------------------------------------------------------------

let lastLockedToast = 0;

/** 選択固定中に別の対象を選ぼうとしたとき（連続しないよう間引く） */
export function notifySelectionLocked(): void {
  const now = Date.now();
  if (now - lastLockedToast < 2500) return;
  lastLockedToast = now;
  useAppStore.getState().toast('info', '選択固定中です。ほかを選ぶには、先に「解除 ×」を押してください。');
}

/** 色（国・管区）を選ぶ。ほかを選択中なら切り替えずに知らせる */
export function requestSelectColor(key: number, opts?: { focus?: boolean }): SelectOutcome {
  const outcome = useAppStore.getState().selectColor(key, opts);
  if (outcome === 'blocked') notifySelectionLocked();
  return outcome;
}

/** 水塊を選ぶ。ほかを選択中なら切り替えずに知らせる。海岸線タブなら湖岸線も計測する */
export function requestSelectWater(id: number): SelectOutcome {
  const st = useAppStore.getState();
  const body = st.water?.status === 'ready' ? st.water.bodies.find((b) => b.id === id) : undefined;
  if (!body) return 'blocked';
  const outcome = st.trySelectWater(id, body.seedKey);
  if (outcome === 'blocked') notifySelectionLocked();
  else if (outcome === 'selected' && useAppStore.getState().tab === 'coast') void measureWaterBody(id);
  return outcome;
}

/** 陸塊（大陸・島）を選ぶ。ほかを選択中なら切り替えずに知らせる */
export function requestSelectLand(id: number): SelectOutcome {
  const stats = readyLand();
  const seedKey = stats ? landSeedKeyOfId(stats, id) : null;
  if (!seedKey) return 'blocked';
  const outcome = useAppStore.getState().trySelectLand(id, seedKey);
  if (outcome === 'blocked') notifySelectionLocked();
  return outcome;
}

/** 地図のピクセル (x, y) の陸塊を選ぶ（選択ロックに従う） */
export async function pickLandAt(x: number, y: number): Promise<SelectOutcome | null> {
  const id = await landIdAt(x, y);
  if (id === null) return null;
  return requestSelectLand(id);
}

/** 地図のピクセル (x, y) の水塊を選ぶ（選択ロックに従う） */
export async function pickWaterAt(x: number, y: number): Promise<SelectOutcome | null> {
  const id = await waterIdAt(x, y);
  if (id === null) return null;
  return requestSelectWater(id);
}

/** 「解除 ×」：選択を解除する（唯一の解除操作） */
export function clearSelectionNow(): void {
  const st = useAppStore.getState();
  if (st.waterBoundary) cancelWaterMeasure();
  st.clearSelection();
}

// ---------------------------------------------------------------------------
// 地図の描画に渡す値
// ---------------------------------------------------------------------------

export function highlightStyleOf(settings: Pick<Settings, 'highlightColor' | 'highlightOpacity'>): HighlightStyle {
  return { color: hexToUnitRgb(settings.highlightColor), fill: settings.highlightOpacity };
}

/** LUT のフラグでハイライトする色（水塊を選択中なら null。何も選んでいなければホバー中の行） */
export function mapHighlightKey(s: AppState): number | null {
  return s.target ? highlightColorKey(s) : null;
}

// ---------------------------------------------------------------------------
// 水塊・陸塊のマスク
// ---------------------------------------------------------------------------

export interface WaterMaskInfo extends SelectionMaskRef {
  /** 水塊のマスクか陸塊のマスクか */
  kind: 'water' | 'land';
  targetId: string;
  /** 水塊なら水塊の判定の版、陸塊なら陸塊の結果の版 */
  waterVersion: number;
  bodyId: number;
  byteW: number;
  pixelCount: number;
  /** GPU に載せ終えたか */
  ready: boolean;
}

interface MaskState {
  mask: WaterMaskInfo | null;
  setMask(m: WaterMaskInfo | null): void;
}

/** 選択中の水塊・陸塊のマスク（地図はこれが変わったら描き直す） */
export const useSelectionMaskStore = create<MaskState>()((set) => ({
  mask: null,
  setMask: (mask) => set({ mask }),
}));

/** いまの選択に対応するマスクの条件（色の選択・未選択なら null） */
function wantedMask(s: AppState): { kind: 'water' | 'land'; bodyId: number; version: number } | null {
  if (s.selectedKey !== null || !s.target) return null;
  if (s.selectedWaterId !== null) {
    const w = s.water;
    if (!w || w.status !== 'ready' || w.targetId !== s.target.id) return null;
    return { kind: 'water', bodyId: s.selectedWaterId, version: w.version };
  }
  if (s.selectedLandId !== null) {
    const r = useLandStore.getState().result;
    if (!r || r.status !== 'ready' || r.targetId !== s.target.id || !readyLand()) return null;
    return { kind: 'land', bodyId: s.selectedLandId, version: r.version };
  }
  return null;
}

/** 描画に渡すマスク（水塊・陸塊を選択中で、GPU に載せ終えたものだけ） */
export function selectionMaskRef(s: AppState = useAppStore.getState()): SelectionMaskRef | null {
  const m = useSelectionMaskStore.getState().mask;
  if (!m || !m.ready) return null;
  const want = wantedMask(s);
  if (!want || m.kind !== want.kind || m.bodyId !== want.bodyId || m.waterVersion !== want.version || m.targetId !== s.target?.id)
    return null;
  return m;
}

/** 選択中の水塊・陸塊の外接矩形（元画像 px。x は x0 から右へ巡回）。色の選択・未選択なら null */
export function selectionPixelBox(s: AppState = useAppStore.getState()): { x0: number; w: number; y0: number; h: number } | null {
  const t = s.target;
  if (!t || s.selectedKey !== null) return null;
  if (s.selectedLandId !== null) {
    const stats = readyLand();
    const i = s.selectedLandId;
    if (!stats || i >= stats.count) return null;
    return { x0: stats.bx0[i], w: stats.bw[i], y0: stats.minY[i], h: stats.maxY[i] - stats.minY[i] + 1 };
  }
  if (s.selectedWaterId !== null) {
    const m = useSelectionMaskStore.getState().mask;
    if (m && m.kind === 'water' && m.bodyId === s.selectedWaterId && m.w > 0) return { x0: m.x0, w: m.w, y0: m.y0, h: m.h };
    const b = s.water?.status === 'ready' ? s.water.bodies[s.selectedWaterId] : undefined;
    if (!b) return null;
    return { x0: 0, w: t.width, y0: b.minY, h: b.maxY - b.minY + 1 };
  }
  return null;
}

let maskSeq = 0;
let maskReq = 0;

function dropMask(): void {
  const m = useSelectionMaskStore.getState().mask;
  maskReq++;
  if (!m) return;
  unpinLayer(m.layerId);
  layerRenderer()?.remove(m.layerId);
  useSelectionMaskStore.getState().setMask(null);
  void dropWaterMaskInWorker().catch(() => undefined);
}

async function buildMask(): Promise<void> {
  const st = useAppStore.getState();
  const target = st.target;
  const want = wantedMask(st);
  if (!want || !target) return;
  const cur = useSelectionMaskStore.getState().mask;
  if (cur && cur.kind === want.kind && cur.bodyId === want.bodyId && cur.targetId === target.id && cur.waterVersion === want.version)
    return;
  dropMask();
  const req = ++maskReq;
  const layerId = `${want.kind}mask:${target.id}:${++maskSeq}`;
  try {
    await ensureTargetInWorker(target.id);
    let r;
    if (want.kind === 'water') r = await waterMaskInWorker(target.id, want.version, want.bodyId, layerId);
    else {
      const lr = useLandStore.getState().result!;
      r = await landMaskInWorker(target.id, lr.waterVersion, lr.includeExcluded, want.bodyId, layerId);
    }
    if (req !== maskReq) return;
    const info: WaterMaskInfo = {
      kind: want.kind,
      layerId,
      targetId: target.id,
      waterVersion: want.version,
      bodyId: want.bodyId,
      x0: r.x0,
      y0: r.y0,
      w: r.w,
      h: r.h,
      byteW: r.byteW,
      pixelCount: r.pixelCount,
      ready: false,
    };
    useSelectionMaskStore.getState().setMask(info);
    if (r.w <= 0 || r.h <= 0) return;
    pinLayer(layerId);
    const up = await ensureLayerUploaded(layerId, { width: r.byteW, height: r.h, bits: 8, palette: Int32Array.of(-1) });
    if (req !== maskReq || !up) return;
    useSelectionMaskStore.getState().setMask({ ...info, ready: true });
  } catch (e) {
    if (req !== maskReq) return;
    unpinLayer(layerId);
    layerRenderer()?.remove(layerId);
    useSelectionMaskStore.getState().setMask(null);
    const msg = (e as Error).message;
    // 水塊・陸塊の判定が古くなった（役割の変更など）ときは、ラベリングし直したあとで作り直す
    if (!msg.includes('古くなっています'))
      useAppStore.getState().toast('error', `${want.kind === 'water' ? '水域' : '大陸・島'}のハイライトを作れませんでした: ${msg}`);
  }
}

let maskTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleMask(): void {
  if (maskTimer) clearTimeout(maskTimer);
  maskTimer = setTimeout(() => {
    maskTimer = null;
    void buildMask();
  }, 0);
}

let relabelTimer: ReturnType<typeof setTimeout> | null = null;

useAppStore.subscribe((s, prev) => {
  if (s.target !== prev.target) {
    dropMask();
    return;
  }
  // ラベリングし直して番号が変わったら、目印（seedKey）で同じ水塊を選び直す（なくなっていたら解除）
  if (s.water !== prev.water && s.water?.status === 'ready' && s.selectedWaterSeed !== null && s.selectedKey === null) {
    const body = s.water.bodies.find((b) => b.seedKey === s.selectedWaterSeed);
    if (!body) {
      s.clearSelection();
      return;
    }
    if (body.id !== s.selectedWaterId) {
      s.selectWater(body.id);
      return;
    }
  }
  // 役割を変えたら水塊の判定をやり直す（選択中の水塊があるときだけ）
  if (s.palette !== prev.palette && s.selectedWaterId !== null) {
    if (relabelTimer) clearTimeout(relabelTimer);
    relabelTimer = setTimeout(() => {
      relabelTimer = null;
      void ensureWater();
    }, 120);
  }
  if ((s.selectedWaterId === null && s.selectedLandId === null) || s.selectedKey !== null) {
    if (useSelectionMaskStore.getState().mask) dropMask();
    return;
  }
  if (s.selectedWaterId !== prev.selectedWaterId || s.selectedLandId !== prev.selectedLandId || s.water !== prev.water) scheduleMask();
});

// 陸塊を判定し直したら（番号の追従のあとで）マスクを作り直す
useLandStore.subscribe((s, prev) => {
  if (s.result !== prev.result && useAppStore.getState().selectedLandId !== null) scheduleMask();
});

onAnalysisWorkerReset(() => {
  // Worker 側のマスクは失われた（GPU 側は残っていても作り直す）
  const m = useSelectionMaskStore.getState().mask;
  if (m) {
    unpinLayer(m.layerId);
    layerRenderer()?.remove(m.layerId);
    useSelectionMaskStore.getState().setMask(null);
  }
});
