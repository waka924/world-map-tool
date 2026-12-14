/**
 * 緯度経度グリッド（経緯線）の間隔・線の位置・ラベル。
 *
 * 浮動小数点の誤差（50.10000000000001° など）を出さないよう、角度はすべて「0.1° 単位の整数」で扱う。
 * 線は表示範囲に入るものだけを作り、画面上の間隔が細かすぎるときは指定間隔の倍数へ一時的に間引く。
 */

/** 設定値（度）。'auto' はズームに合わせて自動 */
export type GridStepSetting = 'auto' | 30 | 15 | 10 | 5 | 1 | 0.5 | 0.2 | 0.1;

export const GRID_STEP_CHOICES: readonly GridStepSetting[] = ['auto', 30, 15, 10, 5, 1, 0.5, 0.2, 0.1];

/** 使う間隔（0.1° 単位）。細かい順 */
export const GRID_LADDER_TENTHS: readonly number[] = [1, 2, 5, 10, 50, 100, 150, 300];

/** 隣り合う線の画面上の最小間隔（px）。これより詰まるときは間引く */
export const MIN_LINE_SPACING_PX = 12;
/** 自動モードで目指す線の間隔（px） */
export const AUTO_TARGET_SPACING_PX = 56;

export function isGridStepSetting(v: unknown): v is GridStepSetting {
  return GRID_STEP_CHOICES.includes(v as GridStepSetting);
}

/** 度 → 0.1° 単位の整数 */
export function stepToTenths(stepDeg: number): number {
  return Math.round(stepDeg * 10);
}

/** 0.1° 単位 → 表示用の度の文字列（例: 5 → "0.5°", 300 → "30°"） */
export function formatStepTenths(t: number): string {
  return t % 10 === 0 ? `${t / 10}°` : `${Math.floor(t / 10)}.${t % 10}°`;
}

export interface ResolvedGridStep {
  /** 実際に描く間隔（0.1° 単位） */
  stepTenths: number;
  /** 指定された間隔（自動なら null） */
  requestedTenths: number | null;
  /** 画面上で詰まりすぎるため、指定より粗く間引いているか */
  thinned: boolean;
}

/**
 * 描く間隔を決める。
 * @param pxPerDeg 画面上で 1° が何 px か（2D 地図は全体で一定、図法ビューは画面中心での値）
 *
 * - 自動: 線の間隔が AUTO_TARGET_SPACING_PX 以上になる最も細かい段（30°〜0.1°）
 * - 手動: 指定どおり。ただし間隔が MIN_LINE_SPACING_PX 未満なら、指定間隔の倍数になっている段へ間引く
 *   （表示される線は常に指定間隔の線の一部）
 */
export function resolveGridStep(setting: GridStepSetting, pxPerDeg: number): ResolvedGridStep {
  const pxPerTenth = Number.isFinite(pxPerDeg) && pxPerDeg > 0 ? pxPerDeg / 10 : 0;
  const coarsest = GRID_LADDER_TENTHS[GRID_LADDER_TENTHS.length - 1];
  if (setting === 'auto') {
    for (const t of GRID_LADDER_TENTHS) {
      if (t * pxPerTenth >= AUTO_TARGET_SPACING_PX) return { stepTenths: t, requestedTenths: null, thinned: false };
    }
    return { stepTenths: coarsest, requestedTenths: null, thinned: false };
  }
  const req = stepToTenths(setting);
  if (req * pxPerTenth >= MIN_LINE_SPACING_PX) return { stepTenths: req, requestedTenths: req, thinned: false };
  for (const t of GRID_LADDER_TENTHS) {
    if (t > req && t % req === 0 && t * pxPerTenth >= MIN_LINE_SPACING_PX) {
      return { stepTenths: t, requestedTenths: req, thinned: true };
    }
  }
  // 最も粗い段でも詰まる（地図がごく小さい）ときは最も粗い段
  const fallback = coarsest % req === 0 ? coarsest : req;
  return {
    stepTenths: fallback,
    requestedTenths: req,
    thinned: fallback !== req,
  };
}

/** 本数の上限に収まるまで、間隔を指定間隔の倍数の段へ粗くする（極付近の経線の集中を防ぐ） */
export function limitLineCount(spanTenths: number, stepTenths: number, maxLines: number): number {
  let step = stepTenths;
  if (spanTenths / step + 1 <= maxLines) return step;
  for (const t of GRID_LADDER_TENTHS) {
    if (t > step && t % stepTenths === 0 && spanTenths / t + 1 <= maxLines) return t;
  }
  step = GRID_LADDER_TENTHS[GRID_LADDER_TENTHS.length - 1];
  return step % stepTenths === 0 ? step : stepTenths;
}

const EPS = 1e-7;

/**
 * [minDeg, maxDeg] に入る間隔 stepTenths の線の位置（0.1° 単位の整数、昇順）。
 * lo / hi（0.1° 単位）で外側を切る（緯度なら -900〜900）。
 */
export function gridValues(minDeg: number, maxDeg: number, stepTenths: number, lo: number, hi: number): number[] {
  if (!(stepTenths > 0) || !(maxDeg >= minDeg)) return [];
  const a = Math.max(Math.ceil((minDeg * 10) / stepTenths - EPS), Math.ceil(lo / stepTenths));
  const b = Math.min(Math.floor((maxDeg * 10) / stepTenths + EPS), Math.floor(hi / stepTenths));
  const out: number[] = [];
  for (let k = a; k <= b; k++) out.push(k * stepTenths);
  return out;
}

/** 経度（0.1° 単位）を (-1800, 1800] に正規化 */
export function normalizeLonTenths(t: number): number {
  let n = t % 3600;
  if (n <= -1800) n += 3600;
  else if (n > 1800) n -= 3600;
  return n;
}

/**
 * 経度 startDeg から東へ spanDeg の範囲（日付変更線をまたいでよい）に入る経線の位置（0.1° 単位、(-1800, 1800]、重複なし）。
 * spanDeg ≥ 360 なら全周。
 */
export function lonGridValues(startDeg: number, spanDeg: number, stepTenths: number): number[] {
  if (!(stepTenths > 0)) return [];
  if (spanDeg >= 360) return gridValues(-180, 180, stepTenths, -1800, 1800).filter((t) => t !== -1800);
  const raw = gridValues(startDeg, startDeg + spanDeg, stepTenths, -Infinity, Infinity);
  const seen = new Set<number>();
  const out: number[] = [];
  for (const t of raw) {
    const n = normalizeLonTenths(t);
    if (!seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

/** 0.1° 単位の絶対値を文字列に（decimals なら必ず小数第 1 位まで） */
function absTenths(t: number, decimals: boolean): string {
  const a = Math.abs(t);
  const i = Math.floor(a / 10);
  const f = a % 10;
  return decimals ? `${i}.${f}` : f === 0 ? `${i}` : `${i}.${f}`;
}

/** 緯度ラベル（例: 500 → "50°N"、501 → "50.1°N"）。decimals: 間隔が 1° 未満のとき true */
export function formatLatTenths(t: number, decimals: boolean): string {
  if (t === 0) return decimals ? '0.0°' : '0°';
  return `${absTenths(t, decimals)}°${t > 0 ? 'N' : 'S'}`;
}

/** 経度ラベル（例: 1354 → "135.4°E"、-1800 / 1800 → "180°"） */
export function formatLonTenths(t: number, decimals: boolean): string {
  const n = normalizeLonTenths(t);
  if (n === 0) return decimals ? '0.0°' : '0°';
  if (n === 1800) return decimals ? '180.0°' : '180°';
  return `${absTenths(n, decimals)}°${n > 0 ? 'E' : 'W'}`;
}

/** 間隔が 1° 未満なら小数第 1 位まで表示する */
export function labelDecimals(stepTenths: number): boolean {
  return stepTenths < 10;
}

/**
 * ラベルを何本おきに付けるか（ラベル同士が minGapPx 以上離れる最小の倍率）。
 * 返り値 k のとき、値が stepTenths·k の倍数の線にだけラベルを付ける。
 */
export function labelStride(spacingPx: number, minGapPx: number): number {
  if (!(spacingPx > 0)) return 1;
  for (const k of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 3600]) if (spacingPx * k >= minGapPx) return k;
  return 3600;
}

export interface LatLonRange {
  latMin: number;
  latMax: number;
  /** 西端の経度（度）。lonSpan ≥ 360 なら全周 */
  lonStart: number;
  lonSpan: number;
}

/**
 * 画面上の格子点の緯度経度（写らない点は null）から、表示範囲の緯度経度の範囲を見積もる（図法ビュー用）。
 * 経度は最大の空白を除いた円弧として求めるので、日付変更線をまたいでもよい。
 * margin は隣り合う標本点の差の最大値（標本の間を取りこぼさないため）に足す余裕（度）。
 */
export function rangeFromSamples(
  samples: readonly ({ lat: number; lon: number } | null)[],
  cols: number,
  opts: {
    northPoleVisible: boolean;
    southPoleVisible: boolean;
    marginDeg: number;
  },
): LatLonRange | null {
  const pts = samples.filter((p): p is { lat: number; lon: number } => p !== null);
  if (pts.length === 0) return null;
  let latMin = Infinity;
  let latMax = -Infinity;
  for (const p of pts) {
    if (p.lat < latMin) latMin = p.lat;
    if (p.lat > latMax) latMax = p.lat;
  }
  // 隣り合う標本の差の最大値（緯度・経度別）
  let dLat = 0;
  let dLon = 0;
  const rows = Math.floor(samples.length / cols);
  const diffLon = (a: number, b: number) => {
    let d = Math.abs(a - b) % 360;
    if (d > 180) d = 360 - d;
    return d;
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const p = samples[r * cols + c];
      if (!p) continue;
      const right = c + 1 < cols ? samples[r * cols + c + 1] : null;
      const down = r + 1 < rows ? samples[(r + 1) * cols + c] : null;
      for (const q of [right, down]) {
        if (!q) continue;
        dLat = Math.max(dLat, Math.abs(p.lat - q.lat));
        // 極の近くでは経度差が意味を持たないので、両方が高緯度の組は除く
        if (Math.abs(p.lat) < 89 && Math.abs(q.lat) < 89) dLon = Math.max(dLon, diffLon(p.lon, q.lon));
      }
    }
  }
  const mLat = dLat + opts.marginDeg;
  const mLon = dLon + opts.marginDeg;
  latMin = Math.max(-90, latMin - mLat);
  latMax = Math.min(90, latMax + mLat);
  if (opts.northPoleVisible) latMax = 90;
  if (opts.southPoleVisible) latMin = -90;
  if (opts.northPoleVisible || opts.southPoleVisible) return { latMin, latMax, lonStart: -180, lonSpan: 360 };

  // 経度：並べて最大の空白を探す
  const lons = pts.map((p) => p.lon).sort((a, b) => a - b);
  let gap = lons[0] + 360 - lons[lons.length - 1];
  let start = lons[0];
  for (let i = 1; i < lons.length; i++) {
    const g = lons[i] - lons[i - 1];
    if (g > gap) {
      gap = g;
      start = lons[i];
    }
  }
  const span = 360 - gap + 2 * mLon;
  if (span >= 360) return { latMin, latMax, lonStart: -180, lonSpan: 360 };
  return { latMin, latMax, lonStart: start - mLon, lonSpan: span };
}

/** 2D 地図（正距円筒）で画面 cssW×cssH に見えている緯度経度の範囲 */
export function visibleRange2D(
  view: { scale: number; ox: number; oy: number },
  cssW: number,
  cssH: number,
  worldW: number,
  worldH: number,
): LatLonRange {
  const kx = (worldW * view.scale) / 360;
  const ky = (worldH * view.scale) / 180;
  const lonA = Math.max(-180, -180 + (0 - view.ox) / kx);
  const lonB = Math.min(180, -180 + (cssW - view.ox) / kx);
  const latA = Math.min(90, 90 - (0 - view.oy) / ky);
  const latB = Math.max(-90, 90 - (cssH - view.oy) / ky);
  return {
    latMin: latB,
    latMax: latA,
    lonStart: lonA,
    lonSpan: Math.max(0, lonB - lonA),
  };
}
