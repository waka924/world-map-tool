/**
 * 方位図法（LAEA / AEQD / 正射）の順変換・逆変換と、球面回転行列（SPEC 4.5）。
 *
 * 統一パイプライン:
 *   出力平面 (X, Y) ──逆変換──▶ 視点座標系の単位ベクトル p' ──M──▶ 世界座標の単位ベクトル p ──▶ (φ, λ)
 *   (φ, λ) ──▶ p ──Mᵀ──▶ p' ──順変換──▶ (X, Y)
 *
 * 視点座標系: X 右（東）, Y 上（北）, Z 手前（投影中心）。平面座標は単位球（R = 1）基準。
 * 世界座標系: v = (cosφ cosλ, cosφ sinλ, sinφ)（SPEC 4.3 と同じ）。
 * 緯度・経度は三角関数を通した 3D ベクトルで扱うので、極や日付変更線でも特別扱いが要らない。
 *
 * GLSL 側（components/map/glRenderer.ts）はこのファイルの式をそのまま移植している。
 */

import { DEG2RAD, RAD2DEG } from './constants';
import { cross, dot, type LatLon, type Vec3 } from './coords';

export type ProjectionKind = 'laea' | 'aeqd' | 'ortho';

export const PROJECTION_LABELS: Record<ProjectionKind, string> = {
  laea: 'ランベルト正積方位図法（LAEA）',
  aeqd: '正距方位図法（AEQD）',
  ortho: '3D 地球儀（正射図法）',
};

export const PROJECTION_SHORT_LABELS: Record<ProjectionKind, string> = {
  laea: '正積方位',
  aeqd: '正距方位',
  ortho: '地球儀',
};

/**
 * 3×3 回転行列（列優先: m[0..2] = 第 1 列, m[3..5] = 第 2 列, m[6..8] = 第 3 列）。
 * 視点座標 → 世界座標。列はそれぞれ「画面右」「画面上」「投影中心」の世界ベクトル。
 * WebGL の uniformMatrix3fv(…, false, m) にそのまま渡せる並び。
 */
export type Mat3 = Float64Array;

/** 平面上で投影が定義される最大半径（単位球）。LAEA: 2（対蹠点）, AEQD: π（対蹠点）, 正射: 1（地平線） */
export function maxPlaneRadius(kind: ProjectionKind): number {
  return kind === 'laea' ? 2 : kind === 'aeqd' ? Math.PI : 1;
}

/** 中心から見える最大の中心角（rad） */
export function maxViewAngle(kind: ProjectionKind): number {
  return kind === 'ortho' ? Math.PI / 2 : Math.PI;
}

/** 中心角 c（rad）の点が平面上で中心から離れる距離（単位球） */
export function planeRadiusForAngle(kind: ProjectionKind, c: number): number {
  const a = Math.min(Math.max(c, 0), maxViewAngle(kind));
  if (kind === 'laea') return 2 * Math.sin(a / 2);
  if (kind === 'aeqd') return a;
  return Math.sin(a);
}

// ---------------------------------------------------------------------------
// 回転行列
// ---------------------------------------------------------------------------

/**
 * 投影中心 (φ0, λ0) と回転角 γ から回転行列を作る。
 * γ: 画面の「上」が向く方位（北から時計回り、度）。γ = 0 で北が上。
 */
export function rotationMatrix(lat0Deg: number, lon0Deg: number, rotDeg: number): Mat3 {
  const p = lat0Deg * DEG2RAD;
  const l = lon0Deg * DEG2RAD;
  const g = rotDeg * DEG2RAD;
  const sp = Math.sin(p),
    cp = Math.cos(p);
  const sl = Math.sin(l),
    cl = Math.cos(l);
  const sg = Math.sin(g),
    cg = Math.cos(g);
  // 中心・東・北（中心での局所基底）
  const C = [cp * cl, cp * sl, sp];
  const E = [-sl, cl, 0];
  const N = [-sp * cl, -sp * sl, cp];
  const m = new Float64Array(9);
  for (let i = 0; i < 3; i++) {
    m[i] = E[i] * cg - N[i] * sg; // 画面右
    m[3 + i] = N[i] * cg + E[i] * sg; // 画面上
    m[6 + i] = C[i]; // 投影中心
  }
  return m;
}

/** 回転行列から (中心緯度, 中心経度, 回転角) を取り出す（度）。極が中心のときは回転角 0 になるよう経度を選ぶ */
export function decomposeRotation(m: Mat3): { lat0: number; lon0: number; rot: number } {
  const cx = m[6],
    cy = m[7],
    cz = m[8];
  const ux = m[3],
    uy = m[4],
    uz = m[5];
  const h = Math.hypot(cx, cy);
  const lat0 = Math.atan2(cz, h);
  let lon0: number;
  if (h < 1e-12) {
    // 極が中心：経度は不定なので、画面の上が「北」方向（γ = 0）になる経度を選ぶ
    lon0 = cz > 0 ? Math.atan2(-uy, -ux) : Math.atan2(uy, ux);
  } else {
    lon0 = Math.atan2(cy, cx);
  }
  const sp = Math.sin(lat0),
    cp = Math.cos(lat0);
  const sl = Math.sin(lon0),
    cl = Math.cos(lon0);
  const ue = ux * -sl + uy * cl;
  const un = ux * (-sp * cl) + uy * (-sp * sl) + uz * cp;
  const rot = Math.atan2(ue, un);
  return { lat0: lat0 * RAD2DEG, lon0: lon0 * RAD2DEG, rot: rot * RAD2DEG };
}

/** M · v（視点 → 世界） */
export function viewToWorld(m: Mat3, v: Vec3): Vec3 {
  return [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2], m[2] * v[0] + m[5] * v[1] + m[8] * v[2]];
}

/** Mᵀ · p（世界 → 視点） */
export function worldToView(m: Mat3, p: Vec3): Vec3 {
  return [m[0] * p[0] + m[1] * p[1] + m[2] * p[2], m[3] * p[0] + m[4] * p[1] + m[5] * p[2], m[6] * p[0] + m[7] * p[1] + m[8] * p[2]];
}

function mul(a: Mat3, b: ArrayLike<number>): Mat3 {
  const out = new Float64Array(9);
  for (let c = 0; c < 3; c++) {
    for (let r = 0; r < 3; r++) {
      out[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2];
    }
  }
  return out;
}

/** 軸 axis（単位ベクトル）まわりに角度 a（rad）回す回転行列（列優先） */
function axisAngle(axis: Vec3, a: number): Float64Array {
  const [x, y, z] = axis;
  const c = Math.cos(a),
    s = Math.sin(a),
    t = 1 - c;
  return new Float64Array([
    t * x * x + c,
    t * x * y + s * z,
    t * x * z - s * y,
    t * x * y - s * z,
    t * y * y + c,
    t * y * z + s * x,
    t * x * z + s * y,
    t * y * z - s * x,
    t * z * z + c,
  ]);
}

/**
 * 画面上のドラッグ量（平面座標、単位球。Y は上向き）だけ球を回し、
 * 中心付近の地物がカーソルについてくるようにした新しい回転行列を返す。
 */
export function dragRotate(m: Mat3, dX: number, dY: number): Mat3 {
  const d = Math.hypot(dX, dY);
  if (d < 1e-15) return m;
  // 視点座標系で Z（中心）を D 方向へ倒す回転 R。世界 → 視点が R·Mᵀ になるので M' = M·Rᵀ
  const axis: Vec3 = [-dY / d, dX / d, 0];
  return mul(m, axisAngle(axis, -d));
}

/** 視点ベクトル a を b に重ねる最小回転（列優先・右手系）。a, b は単位ベクトル */
function minimalRotation(a: Vec3, b: Vec3): Float64Array {
  const ax = cross(a, b);
  const s = Math.hypot(ax[0], ax[1], ax[2]);
  const c = dot(a, b);
  if (s < 1e-15) {
    if (c > 0) return new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    // 真反対: a に垂直な任意の軸で半回転
    const t: Vec3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const p = cross(a, t);
    const n = Math.hypot(p[0], p[1], p[2]);
    return axisAngle([p[0] / n, p[1] / n, p[2] / n], Math.PI);
  }
  return axisAngle([ax[0] / s, ax[1] / s, ax[2] / s], Math.atan2(s, c));
}

/**
 * 世界の点 P（ドラッグ開始時にカーソルの下にあった地点）が、平面座標 (X, Y) に来るよう球を回す。
 * v1 = 新しいカーソル位置の視点ベクトル、v0 = Mᵀ·P（いまの視点での P）として M' = M·R(v1→v0)。
 * M'·v1 = M·v0 = P なので、つかんだ地点はカーソルの下にぴったり残る。極・日付変更線でも同じ式。
 * カーソルが定義域の外（地球儀の外側など）にあるときは縁へ寄せる。
 */
export function grabRotate(m: Mat3, kind: ProjectionKind, p: Vec3, X: number, Y: number): Mat3 {
  const v1 = planeToViewClamped(kind, X, Y);
  const v0 = worldToView(m, p);
  return mul(m, minimalRotation(v1, v0));
}

// ---------------------------------------------------------------------------
// 方位図法（視点座標系）
// ---------------------------------------------------------------------------

/** planeToView と同じだが、定義域の外の点は縁のわずかに内側へ寄せる（null を返さない） */
export function planeToViewClamped(kind: ProjectionKind, X: number, Y: number): Vec3 {
  const v = planeToView(kind, X, Y);
  if (v) return v;
  const r = Math.hypot(X, Y);
  const k = (maxPlaneRadius(kind) * (kind === 'ortho' ? 1 : 0.999)) / r;
  return planeToView(kind, X * k, Y * k) ?? [0, 0, 1];
}

/** 平面 (X, Y) → 視点座標系の単位ベクトル。投影の定義域外なら null */
export function planeToView(kind: ProjectionKind, X: number, Y: number): Vec3 | null {
  const r2 = X * X + Y * Y;
  if (kind === 'laea') {
    // ρ = 2 sin(c/2)。外周（対蹠点）付近で桁落ちしないよう、c を求めてから sin・cos を取る
    const r = Math.sqrt(r2);
    if (r > 2) return null;
    if (r < 1e-12) return [X, Y, 1];
    const c = 2 * Math.asin(Math.min(1, r / 2));
    const k = Math.sin(c) / r;
    return [X * k, Y * k, Math.cos(c)];
  }
  if (kind === 'aeqd') {
    const r = Math.sqrt(r2);
    if (r > Math.PI) return null;
    const k = r < 1e-12 ? 1 : Math.sin(r) / r;
    return [X * k, Y * k, Math.cos(r)];
  }
  if (r2 > 1) return null;
  return [X, Y, Math.sqrt(1 - r2)];
}

/** 視点座標系の単位ベクトル → 平面 (X, Y)。写らない点（対蹠点・地球儀の裏側）は null */
export function viewToPlane(kind: ProjectionKind, v: Vec3): { x: number; y: number } | null {
  const [x, y, z] = v;
  if (kind === 'laea') {
    // k = √(2/(1+z)) と同値だが、1+z の桁落ちを避けて中心角から求める
    const r = Math.hypot(x, y);
    if (r < 1e-15) return z > 0 ? { x: 0, y: 0 } : null;
    const rho = 2 * Math.sin(Math.atan2(r, z) / 2);
    return { x: (x * rho) / r, y: (y * rho) / r };
  }
  if (kind === 'aeqd') {
    const r = Math.hypot(x, y);
    if (r < 1e-15) return z > 0 ? { x: 0, y: 0 } : null;
    const c = Math.atan2(r, z);
    return { x: (x * c) / r, y: (y * c) / r };
  }
  if (z < 0) return null;
  return { x, y };
}

// ---------------------------------------------------------------------------
// 緯度経度との相互変換
// ---------------------------------------------------------------------------

function toVec(p: LatLon): Vec3 {
  const lat = p.lat * DEG2RAD;
  const lon = p.lon * DEG2RAD;
  const c = Math.cos(lat);
  return [c * Math.cos(lon), c * Math.sin(lon), Math.sin(lat)];
}

function toLatLon(v: Vec3): LatLon {
  const h = Math.hypot(v[0], v[1]);
  // atan2 形式: 極付近でも asin より精度が落ちない
  return { lat: Math.atan2(v[2], h) * RAD2DEG, lon: h < 1e-15 ? 0 : Math.atan2(v[1], v[0]) * RAD2DEG };
}

/** 緯度経度（度）→ 平面 (X, Y)（単位球） */
export function project(kind: ProjectionKind, m: Mat3, p: LatLon): { x: number; y: number } | null {
  return viewToPlane(kind, worldToView(m, toVec(p)));
}

/** 平面 (X, Y)（単位球）→ 緯度経度（度） */
export function unproject(kind: ProjectionKind, m: Mat3, X: number, Y: number): LatLon | null {
  const v = planeToView(kind, X, Y);
  return v ? toLatLon(viewToWorld(m, v)) : null;
}

// ---------------------------------------------------------------------------
// 画面との対応
// ---------------------------------------------------------------------------

/** 図法ビューの状態（ストアに保存する値。画面サイズに依存しない） */
export interface ProjectionState {
  kind: ProjectionKind;
  /** 投影中心（度） */
  lat0: number;
  lon0: number;
  /** 回転角（度、画面上が向く方位。北から時計回り） */
  rot: number;
  /** 表示範囲：画面の短辺の半分に収める中心角（度） */
  fov: number;
}

/** 画面サイズを与えて決まる描画用の枠 */
export interface ProjectionFrame {
  kind: ProjectionKind;
  m: Mat3;
  /** CSS px / 平面単位（単位球） */
  zoom: number;
  /** 投影中心の画面位置（CSS px） */
  cx: number;
  cy: number;
}

export const PROJECTION_MARGIN_PX = 16;
export const MIN_FOV_DEG = 0.005;

export function maxFovDeg(kind: ProjectionKind): number {
  return maxViewAngle(kind) * RAD2DEG;
}

export function projectionFrame(s: ProjectionState, cssW: number, cssH: number): ProjectionFrame {
  const half = Math.max(1, Math.min(cssW, cssH) / 2 - PROJECTION_MARGIN_PX);
  const fov = Math.min(Math.max(s.fov, MIN_FOV_DEG), maxFovDeg(s.kind)) * DEG2RAD;
  return {
    kind: s.kind,
    m: rotationMatrix(s.lat0, s.lon0, s.rot),
    zoom: half / planeRadiusForAngle(s.kind, fov),
    cx: cssW / 2,
    cy: cssH / 2,
  };
}

export function screenToLatLonProj(f: ProjectionFrame, x: number, y: number): LatLon | null {
  return unproject(f.kind, f.m, (x - f.cx) / f.zoom, -(y - f.cy) / f.zoom);
}

export function latLonToScreenProj(f: ProjectionFrame, p: LatLon): { x: number; y: number } | null {
  const q = project(f.kind, f.m, p);
  return q ? { x: f.cx + q.x * f.zoom, y: f.cy - q.y * f.zoom } : null;
}

/** 画面上の点の世界ベクトル（定義域外なら null）。ドラッグでつかむ地点に使う */
export function screenToWorldProj(f: ProjectionFrame, x: number, y: number): Vec3 | null {
  const v = planeToView(f.kind, (x - f.cx) / f.zoom, -(y - f.cy) / f.zoom);
  return v ? viewToWorld(f.m, v) : null;
}

/** つかんだ地点 p（世界ベクトル）が画面の (x, y) に来るようにした新しい中心・回転角 */
export function grabDrag(s: ProjectionState, f: ProjectionFrame, p: Vec3, x: number, y: number): ProjectionState {
  const m = grabRotate(f.m, f.kind, p, (x - f.cx) / f.zoom, -(y - f.cy) / f.zoom);
  const d = decomposeRotation(m);
  return { ...s, lat0: d.lat0, lon0: d.lon0, rot: d.rot };
}

/** 画面上のドラッグ（CSS px）を反映した新しい中心・回転角（中心付近の近似。つかむ地点がないとき用） */
export function applyDrag(s: ProjectionState, f: ProjectionFrame, dxPx: number, dyPx: number): ProjectionState {
  const m = dragRotate(f.m, dxPx / f.zoom, -dyPx / f.zoom);
  const d = decomposeRotation(m);
  return { ...s, lat0: d.lat0, lon0: d.lon0, rot: d.rot };
}

// ---------------------------------------------------------------------------
// 方位固定のパン（回転角 γ を変えずに中心だけ動かす）
// ---------------------------------------------------------------------------

/** 方位固定のパンで中心緯度をこの範囲に収める（極でのジンバルロック防止、度） */
export const LOCKED_LAT_LIMIT = 89.5;

/** 角度（度）を (-180, 180] に正規化 */
export function normalizeDeg(d: number): number {
  const r = ((((d + 180) % 360) + 360) % 360) - 180;
  return r === -180 ? 180 : r;
}

function clampLockedLat(latDeg: number): number {
  return Math.max(-LOCKED_LAT_LIMIT, Math.min(LOCKED_LAT_LIMIT, latDeg));
}

/**
 * 方位固定のパン：回転角 γ（s.rot）を一切変えずに、世界の点 p（ドラッグ開始時にカーソルの下にあった地点）が
 * 画面の (x, y) に来る中心 (φ0, λ0) を求める。
 *
 * 画面位置の視点ベクトル v = (a, b, c) は、中心 C での局所基底（東 E・北 N）で
 *   M·v = c·C + (a cosγ + b sinγ)·E + (−a sinγ + b cosγ)·N
 * と書ける。これは「C から方位 β・中心角 δ の点」と同じ形（cos δ = c、β = atan2(e, n)）なので、
 * 球面の順問題 sin φP = sin φ0 cos δ + cos φ0 sin δ cos β を φ0 について解き、λ0 を決める。
 * 解が 2 つあるときはいまの中心緯度に近い方、届かないとき（極を越える移動）は最も近い位置にする。
 * 中心緯度は ±LOCKED_LAT_LIMIT にクランプする。
 */
export function lockedGrabDrag(s: ProjectionState, f: ProjectionFrame, p: Vec3, x: number, y: number): ProjectionState {
  const [a, b, c] = planeToViewClamped(f.kind, (x - f.cx) / f.zoom, -(y - f.cy) / f.zoom);
  const g = s.rot * DEG2RAD;
  const cg = Math.cos(g),
    sg = Math.sin(g);
  const e = a * cg + b * sg;
  const n = -a * sg + b * cg;
  const sinD = Math.hypot(e, n);
  const cosD = c;
  const cosB = sinD > 1e-15 ? n / sinD : 1;
  const sinB = sinD > 1e-15 ? e / sinD : 0;
  const plen = Math.hypot(p[0], p[1], p[2]);
  const sinLatP = Math.max(-1, Math.min(1, p[2] / plen));
  const lonP = Math.atan2(p[1], p[0]);

  // A sin φ0 + B cos φ0 = sin φP  →  R sin(φ0 + ψ) = sin φP
  const A = cosD;
  const B = sinD * cosB;
  const R = Math.hypot(A, B);
  const psi = Math.atan2(B, A);
  const cur = s.lat0 * DEG2RAD;
  let lat0: number;
  const q = sinLatP / R;
  if (R < 1e-15) {
    lat0 = cur;
  } else if (Math.abs(q) <= 1) {
    const t = Math.asin(q);
    let best = NaN;
    for (const cand of [t - psi, Math.PI - t - psi]) {
      // (-π, π] に正規化して、緯度として有効なものからいまの中心に近い方
      const v = Math.atan2(Math.sin(cand), Math.cos(cand));
      if (v < -Math.PI / 2 - 1e-12 || v > Math.PI / 2 + 1e-12) continue;
      if (Number.isNaN(best) || Math.abs(v - cur) < Math.abs(best - cur)) best = v;
    }
    lat0 = Number.isNaN(best) ? Math.sign(sinLatP) * (Math.PI / 2) - psi : best;
  } else {
    // 届かない：sin(φ0 + ψ) = ±1 に最も近づける
    lat0 = Math.sign(q) * (Math.PI / 2) - psi;
  }
  lat0 = clampLockedLat(Math.max(-90, Math.min(90, lat0 * RAD2DEG))) * DEG2RAD;
  const sp0 = Math.sin(lat0),
    cp0 = Math.cos(lat0);
  const dLon = Math.atan2(sinB * sinD * cp0, cosD - sp0 * sinLatP);
  return { ...s, lat0: lat0 * RAD2DEG, lon0: normalizeDeg((lonP - dLon) * RAD2DEG), rot: s.rot };
}

/**
 * 方位固定のパン（つかむ地点がないとき用の近似）：画面上のドラッグ方向を γ に合わせて東西・南北の移動に直し、
 * 地図がカーソルについてくる向きに中心を動かす。γ は変えない。
 */
export function lockedApplyDrag(s: ProjectionState, f: ProjectionFrame, dxPx: number, dyPx: number): ProjectionState {
  const dX = dxPx / f.zoom;
  const dY = -dyPx / f.zoom;
  const g = s.rot * DEG2RAD;
  const east = dX * Math.cos(g) + dY * Math.sin(g);
  const north = -dX * Math.sin(g) + dY * Math.cos(g);
  const lat0 = clampLockedLat(s.lat0 - north * RAD2DEG);
  const cp = Math.max(Math.cos(s.lat0 * DEG2RAD), Math.cos(LOCKED_LAT_LIMIT * DEG2RAD));
  return { ...s, lat0, lon0: normalizeDeg(s.lon0 - (east / cp) * RAD2DEG), rot: s.rot };
}

/** 画面中心まわりに、点 (x0, y0) から (x1, y1) への角度だけ方位 γ を回す（Shift＋ドラッグ・コンパスのリング） */
export function rotateByScreenAngle(rotDeg: number, cx: number, cy: number, x0: number, y0: number, x1: number, y1: number): number {
  const a0 = Math.atan2(x0 - cx, -(y0 - cy));
  const a1 = Math.atan2(x1 - cx, -(y1 - cy));
  // 地図が時計回りに回る（=北の針も時計回り）と、画面上が向く方位 γ は反時計回り（減る）
  return normalizeDeg(rotDeg - (a1 - a0) * RAD2DEG);
}

/** 領域の最大中心角（rad）が画面に収まる表示範囲（度）。地球儀では半球より広くはできない */
export function fitFovDeg(kind: ProjectionKind, maxAngleRad: number, margin = 1.06): number {
  const deg = maxAngleRad * RAD2DEG * margin;
  return Math.min(maxFovDeg(kind), Math.max(MIN_FOV_DEG, deg));
}

/** 画面の倍率（中心での 画面 px / 画像 px） */
export function projectionPixelZoom(f: ProjectionFrame, imageWidth: number): number {
  return (f.zoom * 2 * Math.PI) / imageWidth;
}

// ---------------------------------------------------------------------------
// 視点のなめらかな移動（四元数の球面線形補間。極をまたいでも回転が乱れない）
// ---------------------------------------------------------------------------

type Quat = [number, number, number, number]; // w, x, y, z

function matToQuat(m: Mat3): Quat {
  const m00 = m[0],
    m10 = m[1],
    m20 = m[2];
  const m01 = m[3],
    m11 = m[4],
    m21 = m[5];
  const m02 = m[6],
    m12 = m[7],
    m22 = m[8];
  const tr = m00 + m11 + m22;
  let q: Quat;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    q = [0.25 / s, (m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s];
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [(m21 - m12) / s, 0.25 * s, (m01 + m10) / s, (m02 + m20) / s];
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(m02 - m20) / s, (m01 + m10) / s, 0.25 * s, (m12 + m21) / s];
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(m10 - m01) / s, (m02 + m20) / s, (m12 + m21) / s, 0.25 * s];
  }
  const n = Math.hypot(...q);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

function quatToMat([w, x, y, z]: Quat): Mat3 {
  return new Float64Array([
    1 - 2 * (y * y + z * z),
    2 * (x * y + z * w),
    2 * (x * z - y * w),
    2 * (x * y - z * w),
    1 - 2 * (x * x + z * z),
    2 * (y * z + x * w),
    2 * (x * z + y * w),
    2 * (y * z - x * w),
    1 - 2 * (x * x + y * y),
  ]);
}

/** a → b の途中（t = 0〜1）の視点。中心・回転は四元数で、表示範囲は対数で補間する */
export function interpolateProjection(a: ProjectionState, b: ProjectionState, t: number): ProjectionState {
  const qa = matToQuat(rotationMatrix(a.lat0, a.lon0, a.rot));
  let qb = matToQuat(rotationMatrix(b.lat0, b.lon0, b.rot));
  let d = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3];
  if (d < 0) {
    qb = [-qb[0], -qb[1], -qb[2], -qb[3]];
    d = -d;
  }
  let q: Quat;
  if (d > 0.9995) {
    q = [0, 1, 2, 3].map((i) => qa[i] + (qb[i] - qa[i]) * t) as Quat;
  } else {
    const th = Math.acos(d);
    const s = Math.sin(th);
    const wa = Math.sin((1 - t) * th) / s;
    const wb = Math.sin(t * th) / s;
    q = [0, 1, 2, 3].map((i) => wa * qa[i] + wb * qb[i]) as Quat;
  }
  const n = Math.hypot(...q);
  const r = decomposeRotation(quatToMat([q[0] / n, q[1] / n, q[2] / n, q[3] / n]));
  const fov = Math.exp(Math.log(Math.max(a.fov, MIN_FOV_DEG)) * (1 - t) + Math.log(Math.max(b.fov, MIN_FOV_DEG)) * t);
  return { kind: b.kind, lat0: r.lat0, lon0: r.lon0, rot: r.rot, fov };
}
