/**
 * 大陸・島（陸塊）のラベリングの起動と、選択の追従。
 *
 * - ラベリングは Worker が行い、水塊の判定（役割の版）と「未所属地を含めるか」ごとに 1 組だけ保持する
 *   （領海・EEZ の小島判定と共有）。UI スレッドは陸塊ごとの集計（型付き配列）だけを受け取る。
 * - 役割（海⇄領土・除外）を変えると水塊の判定がやり直しになり、陸塊も自動で判定し直す。
 *   選択中の陸塊は目印（seedKey）で選び直し、なくなっていたら解除する。
 */

import { landSeedKey, type LandMassStats } from '../lib/land/landLabels';
import { labelLandInWorker, landAtInWorker, onAnalysisWorkerReset } from '../workers/analysisClient';
import { useAppStore } from './appStore';
import { ensureWater } from './boundaryActions';
import { useLandStore } from './landStore';
import { ensureTargetInWorker } from './workerLayers';

let landSeq = 0;
let landPromise: Promise<boolean> | null = null;

/** 現在の対象画像・役割・設定に合った陸塊の結果（なければ null） */
export function readyLand(): LandMassStats | null {
  const { target, water } = useAppStore.getState();
  const r = useLandStore.getState().result;
  if (!target || !water || !r || r.status !== 'ready' || !r.stats) return null;
  if (r.targetId !== target.id || r.waterVersion !== water.version) return null;
  if (r.includeExcluded !== useLandStore.getState().settings.includeExcluded) return null;
  return r.stats;
}

/** 陸塊のラベリングが最新でなければやり直す。成功したら true */
export async function ensureLand(): Promise<boolean> {
  const target = useAppStore.getState().target;
  if (!target) return false;
  if (!(await ensureWater())) {
    const err = useAppStore.getState().water?.error ?? '水塊を判定できませんでした。';
    useLandStore.getState().setResult({
      targetId: target.id,
      waterVersion: -1,
      includeExcluded: useLandStore.getState().settings.includeExcluded,
      version: ++landSeq,
      status: 'error',
      error: err,
      stats: null,
    });
    return false;
  }
  const water = useAppStore.getState().water;
  if (!water || water.targetId !== target.id) return false;
  const includeExcluded = useLandStore.getState().settings.includeExcluded;
  const cur = useLandStore.getState().result;
  if (cur && cur.targetId === target.id && cur.waterVersion === water.version && cur.includeExcluded === includeExcluded) {
    if (cur.status === 'ready') return true;
    if (cur.status === 'labeling' && landPromise) return landPromise;
    if (cur.status === 'error') return false;
  }
  const version = ++landSeq;
  useLandStore
    .getState()
    .setResult({ targetId: target.id, waterVersion: water.version, includeExcluded, version, status: 'labeling', stats: null });
  const p = (async () => {
    try {
      await ensureTargetInWorker(target.id);
      const res = await labelLandInWorker(target.id, water.version, includeExcluded);
      const now = useLandStore.getState().result;
      if (now?.version !== version) return false;
      useLandStore.getState().setResult({ ...now, status: 'ready', stats: res.stats, ms: res.ms });
      return true;
    } catch (e) {
      const now = useLandStore.getState().result;
      if (now?.version === version) useLandStore.getState().setResult({ ...now, status: 'error', error: (e as Error).message });
      return false;
    }
  })();
  landPromise = p;
  return p;
}

/** 陸塊 id の目印 */
export function landSeedKeyOfId(stats: LandMassStats, id: number): string | null {
  const t = useAppStore.getState().target;
  if (!t || id < 0 || id >= stats.count) return null;
  return landSeedKey(t.width, t.height, stats.seedX[id], stats.seedY[id]);
}

/** 目印から陸塊の番号を探す（なければ -1） */
export function landIdOfSeed(stats: LandMassStats, seedKey: string): number {
  const t = useAppStore.getState().target;
  if (!t) return -1;
  const prefix = `${t.width}x${t.height}:`;
  if (!seedKey.startsWith(prefix)) return -1;
  const [xs, ys] = seedKey.slice(prefix.length).split(',');
  const x = Number(xs);
  const y = Number(ys);
  for (let i = 0; i < stats.count; i++) if (stats.seedX[i] === x && stats.seedY[i] === y) return i;
  return -1;
}

/** 地図のピクセル (x, y) の陸塊番号（陸でなければ null） */
export async function landIdAt(x: number, y: number): Promise<number | null> {
  if (!(await ensureLand())) return null;
  const target = useAppStore.getState().target;
  const r = useLandStore.getState().result;
  if (!target || !r || r.status !== 'ready') return null;
  try {
    const res = await landAtInWorker(target.id, r.waterVersion, r.includeExcluded, x, y);
    return res.id >= 0 ? res.id : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 状態の追従
// ---------------------------------------------------------------------------

let relabelTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleEnsureLand(delay = 120): void {
  if (relabelTimer) clearTimeout(relabelTimer);
  relabelTimer = setTimeout(() => {
    relabelTimer = null;
    void ensureLand();
  }, delay);
}

/** 大陸・島タブを見ているか、陸塊を選んでいるか（ラベリングを最新に保つ必要があるとき） */
function landActive(): boolean {
  const s = useAppStore.getState();
  return !!s.target && ((s.tab === 'area' && s.areaView === 'land') || s.selectedLandId !== null);
}

useAppStore.subscribe((s, prev) => {
  if (s.target !== prev.target) {
    landSeq++;
    useLandStore.getState().setResult(null);
    return;
  }
  // 役割を変えたら（水塊の判定がやり直しになり）陸塊も判定し直す
  if ((s.palette !== prev.palette || s.water !== prev.water) && landActive()) scheduleEnsureLand();
  if (s.tab === 'area' && s.areaView === 'land' && (prev.tab !== 'area' || prev.areaView !== 'land')) scheduleEnsureLand(0);
});

useLandStore.subscribe((s, prev) => {
  if (s.settings.includeExcluded !== prev.settings.includeExcluded && landActive()) scheduleEnsureLand(0);
  // ラベリングし直して番号が変わったら、目印で同じ陸塊を選び直す（なくなっていたら解除）
  if (s.result !== prev.result && s.result?.status === 'ready' && s.result.stats) {
    const app = useAppStore.getState();
    if (app.selectedLandSeed !== null && app.selectedLandId !== null) {
      const id = landIdOfSeed(s.result.stats, app.selectedLandSeed);
      if (id < 0) app.clearSelection();
      else if (id !== app.selectedLandId) app.selectLandId(id);
    }
  }
});

onAnalysisWorkerReset(() => {
  // Worker 側のラベリングは失われた（水塊の判定も消えて版が変わるので、次の ensureLand で作り直す）
  landSeq++;
  useLandStore.getState().setResult(null);
  if (landActive()) scheduleEnsureLand(0);
});
