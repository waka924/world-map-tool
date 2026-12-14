/**
 * 図法ビューへの切り替え（球面重心へのセンタリング＋自動フィット）。
 * 画素走査は解析 Worker が持っているラン表現で行う（UI スレッドは色キーと重心だけを送る）。
 */

import type { ColorStat } from '../lib/analysis/colorStats';
import { statCentroid } from '../lib/analysis/summary';
import { DEG2RAD } from '../lib/geo/constants';
import { latLonToVec3, type LatLon } from '../lib/geo/coords';
import { centralAngleRad } from '../lib/geo/distance';
import { fitFovDeg, maxFovDeg } from '../lib/geo/projection';
import { computeExtent } from '../workers/analysisClient';
import { ensureTargetInWorker } from './workerLayers';
import { useAppStore, type TargetLayer } from './appStore';
import { readyLand } from './landActions';
import { requestSelectColor, selectionPixelBox } from './selectionActions';

// ---------------------------------------------------------------------------
// 図法ビュー
// ---------------------------------------------------------------------------

/** 色ごとの「重心から最も遠い点までの中心角」（rad）のキャッシュ */
const extentCache = new Map<string, number | null>();
let focusSeq = 0;

function findStat(target: TargetLayer, key: number): ColorStat | undefined {
  return target.stats.colors.find((c) => c.key === key);
}

/** 外接矩形（緯度経度）の角と辺の中点から見積もった最大中心角（Worker の結果が出るまでの仮の値） */
function bboxEstimate(stat: ColorStat, target: TargetLayer, c: LatLon): number {
  if (stat.minX === 0 && stat.maxX === target.width - 1) return Math.PI / 2;
  const north = 90 - (stat.minY / target.height) * 180;
  const south = 90 - ((stat.maxY + 1) / target.height) * 180;
  const west = -180 + (stat.minX / target.width) * 360;
  const east = -180 + ((stat.maxX + 1) / target.width) * 360;
  let max = 0;
  for (const lat of [north, (north + south) / 2, south]) {
    for (const lon of [west, (west + east) / 2, east]) {
      max = Math.max(max, centralAngleRad(c.lat * DEG2RAD, c.lon * DEG2RAD, lat * DEG2RAD, lon * DEG2RAD));
    }
  }
  return max;
}

/**
 * その色の領域の球面重心を中心に、北を上にして、領域全体が収まるように図法ビューを表示する。
 * 「正しい形で見る」ボタン・図法ビューでのクリックから呼ばれる。
 */
export async function showInProjection(key: number, opts: { focus?: boolean; switchView?: boolean } = {}): Promise<void> {
  const st = useAppStore.getState();
  const target = st.target;
  if (!target) return;
  const stat = findStat(target, key);
  if (!stat) return;
  // 選択固定中にほかの国・管区へは切り替えない（「形」ボタンなどからでも。解除は「解除 ×」）
  if (st.selectedKey !== key && requestSelectColor(key, { focus: opts.focus }) === 'blocked') return;
  if (opts.switchView !== false) st.setViewMode('projection');

  const c = statCentroid(stat);
  if (!c) {
    st.toast('info', '球面重心が定まらない（全球に対称な分布の）ため、中心は変えずに表示しています。');
    return;
  }
  const kind = st.projection.kind;
  const cacheKey = `${target.id}:${key}`;
  const cached = extentCache.get(cacheKey);
  const provisional = cached !== undefined ? cached : bboxEstimate(stat, target, c);
  st.setProjection(
    { lat0: c.lat, lon0: c.lon, rot: 0, fov: provisional === null ? maxFovDeg(kind) : fitFovDeg(kind, provisional) },
    { animate: true },
  );
  if (cached !== undefined) return;

  const seq = ++focusSeq;
  try {
    await ensureTargetInWorker(target.id);
    const v = latLonToVec3(c);
    const res = await computeExtent(target.id, key, [v[0], v[1], v[2]]);
    extentCache.set(cacheKey, res.maxAngle);
    const now = useAppStore.getState();
    if (seq !== focusSeq || now.target?.id !== target.id || res.maxAngle === null) return;
    const p = now.projection;
    // 途中でユーザーが視点を動かしていなければ、正確な範囲でフィットし直す
    if (Math.abs(p.lat0 - c.lat) < 1e-9 && Math.abs(p.lon0 - c.lon) < 1e-9) {
      now.setProjection({ fov: fitFovDeg(p.kind, res.maxAngle) }, { animate: true });
    }
  } catch (e) {
    useAppStore.getState().toast('error', `範囲の計算に失敗しました: ${(e as Error).message}`);
  }
}

/** 図法の種類を変えたとき、選択中の色があれば表示範囲を合わせ直す */
export function setProjectionKind(kind: 'laea' | 'aeqd' | 'ortho'): void {
  const st = useAppStore.getState();
  const fov = Math.min(st.projection.fov, maxFovDeg(kind));
  st.setProjection({ kind, fov });
  const key = st.selectedKey;
  const target = st.target;
  if (key !== null && target) {
    const ang = extentCache.get(`${target.id}:${key}`);
    const stat = findStat(target, key);
    const c = stat ? statCentroid(stat) : null;
    const p = useAppStore.getState().projection;
    if (ang != null && c && Math.abs(p.lat0 - c.lat) < 1e-9 && Math.abs(p.lon0 - c.lon) < 1e-9) {
      useAppStore.getState().setProjection({ fov: fitFovDeg(kind, ang) });
    }
  }
}

// 対象画像が変わったら範囲のキャッシュを捨てる
useAppStore.subscribe((s, prev) => {
  if (s.target !== prev.target) extentCache.clear();
});

// ---------------------------------------------------------------------------
// 水塊・陸塊（連結成分）へのフィット
// ---------------------------------------------------------------------------

/** 外接矩形（元画像 px。x は x0 から右へ巡回して w 画素） */
export interface PixelBox {
  x0: number;
  w: number;
  y0: number;
  h: number;
}

/** 2D 地図で外接矩形を表示する（日付変更線をまたぐときは、その緯度帯の全幅） */
export function fitPixelBox2d(box: PixelBox): void {
  const st = useAppStore.getState();
  const t = st.target;
  if (!t || box.w <= 0 || box.h <= 0) return;
  const wraps = box.x0 + box.w > t.width;
  st.setViewMode('map');
  st.requestView({
    kind: 'fitBox',
    minU: wraps ? 0 : box.x0,
    maxU: wraps ? t.width : box.x0 + box.w,
    minV: box.y0,
    maxV: box.y0 + box.h,
  });
}

/**
 * 球面重心（面積重み付きの単位ベクトル和）を中心に、外接矩形が収まるように図法ビューを表示する。
 * 中心から最も遠い点は外接矩形の周上にある（対蹠点を含まない限り）ので、周を細かくたどって最大中心角を求める。
 */
export function fitBodyInProjection(sum: [number, number, number], box: PixelBox, opts: { switchView?: boolean } = {}): void {
  const st = useAppStore.getState();
  const t = st.target;
  if (!t || box.w <= 0 || box.h <= 0) return;
  const len = Math.hypot(sum[0], sum[1], sum[2]);
  if (len < 1e-12) {
    st.toast('info', '球面重心が定まらない（全球に対称な分布の）ため、中心は変えずに表示しています。');
    if (opts.switchView !== false) st.setViewMode('projection');
    return;
  }
  const cx = sum[0] / len;
  const cy = sum[1] / len;
  const cz = sum[2] / len;
  const W = t.width;
  const H = t.height;
  let maxAng = 0;
  const visit = (x: number, y: number) => {
    const lat = (Math.PI / 2) * (1 - (2 * y) / H);
    const lon = Math.PI * ((2 * x) / W - 1);
    const d = Math.cos(lat) * Math.cos(lon) * cx + Math.cos(lat) * Math.sin(lon) * cy + Math.sin(lat) * cz;
    maxAng = Math.max(maxAng, Math.acos(Math.max(-1, Math.min(1, d))));
  };
  const N = 48;
  const x1 = box.x0 + box.w;
  const y1 = box.y0 + box.h;
  for (let i = 0; i <= N; i++) {
    const x = box.x0 + (box.w * i) / N;
    const y = box.y0 + (box.h * i) / N;
    visit(x, box.y0);
    visit(x, y1);
    visit(box.x0, y);
    visit(x1, y);
  }
  if (opts.switchView !== false) st.setViewMode('projection');
  st.setProjection(
    {
      lat0: Math.asin(Math.max(-1, Math.min(1, cz))) * (180 / Math.PI),
      lon0: Math.atan2(cy, cx) * (180 / Math.PI),
      rot: 0,
      fov: fitFovDeg(st.projection.kind, Math.max(maxAng * 1.08, 0.2 * DEG2RAD)),
    },
    { animate: true },
  );
}

/** 「選択にフィット」：選択中の国・管区／水塊／大陸・島の球面重心を中心に、全体が収まるように表示する */
export function fitSelectionInProjection(opts: { switchView?: boolean } = { switchView: false }): boolean {
  const st = useAppStore.getState();
  if (!st.target) return false;
  if (st.selectedKey !== null) {
    void showInProjection(st.selectedKey, opts);
    return true;
  }
  const box = selectionPixelBox(st);
  if (!box) return false;
  if (st.selectedLandId !== null) {
    const stats = readyLand();
    const i = st.selectedLandId;
    if (!stats || i >= stats.count) return false;
    fitBodyInProjection([stats.sx[i], stats.sy[i], stats.sz[i]], box, opts);
    return true;
  }
  if (st.selectedWaterId !== null) {
    const b = st.water?.status === 'ready' ? st.water.bodies[st.selectedWaterId] : undefined;
    if (!b) return false;
    fitBodyInProjection([b.sx, b.sy, b.sz], box, opts);
    return true;
  }
  return false;
}
