/**
 * 解析 Worker が持っているレイヤー（インデックス・ラン表現）の管理。
 *
 * - 画素データは Worker にしかないので、UI スレッドは元の File（Blob ハンドルなので軽い）だけを覚えておき、
 *   Worker が落ちて作り直されたら File から読み直す（GPU のタイルはそのまま使える）。
 * - 解析の要求の前に ensureTargetInWorker() で「Worker が今の計測対象を持っている」ことを確かめる。
 */

import { dropLayerInWorker, loadLayerInWorker, onAnalysisWorkerReset } from '../workers/analysisClient';
import { useAppStore } from './appStore';

const layerFiles = new Map<string, { file: Blob; role: 'target' | 'overlay' }>();
/** Worker が持っている計測対象（読み込み済み）と、ラン表現を作れなかった理由 */
let workerTarget: { id: string; runsError?: string } | null = null;
let restoring: Promise<void> | null = null;
const restoredListeners = new Set<() => void>();

/** 読み込みが済んだレイヤーを登録する */
export function registerWorkerLayer(id: string, file: Blob, role: 'target' | 'overlay', runsError?: string): void {
  layerFiles.set(id, { file, role });
  if (role === 'target') {
    for (const [k, v] of layerFiles) if (v.role === 'target' && k !== id) layerFiles.delete(k);
    workerTarget = { id, runsError };
  }
}

/** Worker が計測対象を手放した（差し替えに失敗したときなど） */
export function forgetWorkerTarget(): void {
  workerTarget = null;
}

/** Worker が作り直され、レイヤーを読み直し終えたときに呼ばれる */
export function onWorkerLayersRestored(f: () => void): () => void {
  restoredListeners.add(f);
  return () => restoredListeners.delete(f);
}

/** Worker が今の計測対象を持っていることを確かめる（読み直し中なら待つ） */
export async function ensureTargetInWorker(imageId: string): Promise<void> {
  if (restoring) await restoring;
  if (!workerTarget && useAppStore.getState().target?.id === imageId) {
    // 差し替えの失敗などで Worker が手放していたら、覚えておいた File から読み直す
    await restoreWorkerLayers();
  }
  if (!workerTarget || workerTarget.id !== imageId)
    throw new Error('計測対象レイヤーの解析データがありません。画像を読み込み直してください。');
  if (workerTarget.runsError) throw new Error(workerTarget.runsError);
}

/** ストアにあるレイヤーを、覚えておいた File から Worker に読み直させる */
export function restoreWorkerLayers(): Promise<void> {
  if (restoring) return restoring;
  restoring = (async () => {
    const st = useAppStore.getState();
    const want: { id: string; role: 'target' | 'overlay' }[] = [];
    if (st.target) want.push({ id: st.target.id, role: 'target' });
    for (const o of st.overlays) want.push({ id: o.id, role: 'overlay' });
    workerTarget = null;
    for (const w of want) {
      const f = layerFiles.get(w.id);
      if (!f) continue;
      try {
        const res = await loadLayerInWorker(w.id, f.file, w.role);
        if (w.role === 'target') workerTarget = { id: w.id, runsError: res.runsError };
      } catch (e) {
        useAppStore.getState().toast('error', `レイヤーの解析データを読み直せませんでした: ${(e as Error).message}`);
      }
    }
  })().finally(() => {
    restoring = null;
    for (const f of restoredListeners) f();
  });
  return restoring;
}

onAnalysisWorkerReset(() => {
  workerTarget = null;
  void restoreWorkerLayers();
});

// ストアから外れたレイヤーは Worker でも手放す
useAppStore.subscribe((s, prev) => {
  if (s.overlays === prev.overlays && s.target === prev.target) return;
  const alive = new Set<string>();
  if (s.target) alive.add(s.target.id);
  for (const o of s.overlays) alive.add(o.id);
  const gone: string[] = [];
  if (prev.target && !alive.has(prev.target.id)) gone.push(prev.target.id);
  for (const o of prev.overlays) if (!alive.has(o.id)) gone.push(o.id);
  for (const id of gone) {
    const f = layerFiles.get(id);
    layerFiles.delete(id);
    if (workerTarget?.id === id) workerTarget = null;
    // 計測対象の差し替えは Worker が読み込み時に済ませている
    if (f?.role === 'overlay' || !s.target) void dropLayerInWorker(id).catch(() => undefined);
  }
});
