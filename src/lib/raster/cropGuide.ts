/**
 * 元画像からの等倍（1:1）切り出しの範囲と、元の画像サイズ・位置・縦横比に戻すための余白の計算。
 *
 * 切り出し矩形は元画像の整数ピクセルで、横方向は経度なので巡回する（x + w > W なら日付変更線をまたぐ）。
 * 縦方向は巡回しない（上下の極で切る）。
 */

export interface CropRect {
  /** 左上（元画像 px）。0 ≤ x < W */
  x: number;
  /** 0 ≤ y < H */
  y: number;
  /** 1 ≤ w ≤ W。x + w > W なら日付変更線をまたいで左端へ続く */
  w: number;
  /** 1 ≤ h ≤ H - y */
  h: number;
}

const clampInt = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)));

/** 任意の矩形を元画像に収まる形へ直す（x は巡回、y・高さは切り詰め、幅は W まで） */
export function normalizeCrop(W: number, H: number, r: CropRect): CropRect {
  let w = clampInt(r.w, 1, W);
  let x = Math.round(r.x);
  x = ((x % W) + W) % W;
  if (w === W) x = 0;
  let y0 = Math.round(r.y);
  let y1 = y0 + Math.round(r.h);
  y0 = Math.max(0, Math.min(H - 1, y0));
  y1 = Math.max(y0 + 1, Math.min(H, y1));
  w = Math.max(1, w);
  return { x, y: y0, w, h: y1 - y0 };
}

/** 外接矩形（x + w > W で巡回してよい）に上下左右 margin px の余白を足す。横は巡回、縦は切り詰め */
export function cropWithMargin(W: number, H: number, b: CropRect, margin: number): CropRect {
  const m = Math.max(0, Math.round(margin));
  if (b.w + 2 * m >= W) {
    return normalizeCrop(W, H, { x: 0, y: b.y - m, w: W, h: b.h + 2 * m });
  }
  return normalizeCrop(W, H, {
    x: b.x - m,
    y: b.y - m,
    w: b.w + 2 * m,
    h: b.h + 2 * m,
  });
}

/**
 * 2D 地図で画面 cssW×cssH に見えている範囲を、元画像の整数ピクセル矩形にスナップする。
 * 2D 地図は巡回して描かないので、矩形は画像内に切り詰める。見えていなければ null。
 */
export function cropFromView(
  W: number,
  H: number,
  view: { scale: number; ox: number; oy: number },
  cssW: number,
  cssH: number,
  worldW: number = W,
  worldH: number = H,
): CropRect | null {
  if (!(view.scale > 0)) return null;
  // 画面 → 世界 → 画像 px
  const toPx = (sx: number) => ((sx - view.ox) / view.scale) * (W / worldW);
  const toPy = (sy: number) => ((sy - view.oy) / view.scale) * (H / worldH);
  const x0 = Math.max(0, Math.floor(toPx(0) + 1e-9));
  const x1 = Math.min(W, Math.ceil(toPx(cssW) - 1e-9));
  const y0 = Math.max(0, Math.floor(toPy(0) + 1e-9));
  const y1 = Math.min(H, Math.ceil(toPy(cssH) - 1e-9));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** 縦横比を元画像（W:H）に合わせるための最小の追加余白 */
export interface AspectPad {
  /** none: すでに同じ比率 / horizontal: 左右に足す / vertical: 上下に足す */
  kind: 'none' | 'horizontal' | 'vertical';
  /** 足す合計 px */
  total: number;
  /** 左（上）に足す px */
  before: number;
  /** 右（下）に足す px */
  after: number;
  /** 調整後のサイズ */
  newW: number;
  newH: number;
}

export interface CropGuide {
  W: number;
  H: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 日付変更線をまたぐか */
  wraps: boolean;
  /** またぐとき、右端から元画像の左端（x = 0〜）へ回り込む幅（px） */
  overflow: number;
  /** 四端の緯度経度（度）。東端は巡回後の値（またぐときは西端より小さい） */
  north: number;
  south: number;
  west: number;
  east: number;
  /** 元の画像サイズ・位置に戻すための追加余白（px）。またぐときは right が負（= −overflow） */
  restore: { top: number; bottom: number; left: number; right: number };
  aspect: AspectPad;
}

/** 縦横比 W:H に合わせる最小の追加余白（整数演算） */
export function aspectPad(W: number, H: number, w: number, h: number): AspectPad {
  // w/h と W/H を掛け算で比べる（誤差なし）
  const lhs = w * H;
  const rhs = h * W;
  if (lhs === rhs) return { kind: 'none', total: 0, before: 0, after: 0, newW: w, newH: h };
  if (lhs < rhs) {
    // 縦長 → 幅を ceil(h·W/H) に広げる
    const newW = Math.floor((h * W + H - 1) / H);
    const total = newW - w;
    const before = Math.floor(total / 2);
    return {
      kind: 'horizontal',
      total,
      before,
      after: total - before,
      newW,
      newH: h,
    };
  }
  // 横長 → 高さを ceil(w·H/W) に広げる
  const newH = Math.floor((w * H + W - 1) / W);
  const total = newH - h;
  const before = Math.floor(total / 2);
  return {
    kind: 'vertical',
    total,
    before,
    after: total - before,
    newW: w,
    newH,
  };
}

export function cropGuide(W: number, H: number, r: CropRect): CropGuide {
  const { x, y, w, h } = normalizeCrop(W, H, r);
  const wraps = x + w > W;
  const overflow = wraps ? x + w - W : 0;
  const north = 90 - (y / H) * 180;
  const south = 90 - ((y + h) / H) * 180;
  const west = -180 + (x / W) * 360;
  let east = -180 + ((x + w) / W) * 360;
  if (east > 180) east -= 360;
  return {
    W,
    H,
    x,
    y,
    w,
    h,
    wraps,
    overflow,
    north,
    south,
    west,
    east,
    restore: { top: y, bottom: H - y - h, left: x, right: W - x - w },
    aspect: aspectPad(W, H, w, h),
  };
}

const fmtLat = (v: number) => `${Math.abs(v).toFixed(4)}°${v >= 0 ? 'N' : 'S'}`;
const fmtLon = (v: number) => `${Math.abs(v).toFixed(4)}°${v >= 0 ? 'E' : 'W'}`;
const n = (v: number) => v.toLocaleString('ja-JP');

/** 画面表示・コピー用の説明文（日本語） */
export function cropGuideText(g: CropGuide): string {
  const lines: string[] = [];
  lines.push(`元画像サイズ: ${n(g.W)} × ${n(g.H)} px`);
  lines.push(`切り出しサイズ: ${n(g.w)} × ${n(g.h)} px`);
  lines.push(`左上座標: (${n(g.x)}, ${n(g.y)})`);
  lines.push(`北端 ${fmtLat(g.north)} / 南端 ${fmtLat(g.south)} / 西端 ${fmtLon(g.west)} / 東端 ${fmtLon(g.east)}`);
  lines.push('');
  lines.push('■ 元の画像サイズ・位置に戻す（キャンバスサイズ変更）');
  if (!g.wraps) {
    lines.push(
      `上: +${n(g.restore.top)} px / 下: +${n(g.restore.bottom)} px / 左: +${n(g.restore.left)} px / 右: +${n(g.restore.right)} px`,
    );
  } else {
    lines.push(
      `日付変更線をまたいでいます: 切り出しの左 ${n(g.W - g.x)} px が元画像の x = ${n(g.x)}〜${n(g.W - 1)}、右 ${n(g.overflow)} px が x = 0〜${n(g.overflow - 1)} です。`,
    );
    lines.push(`1. 上: +${n(g.restore.top)} px / 下: +${n(g.restore.bottom)} px`);
    lines.push(`2. 左: +${n(g.restore.left)} px（幅 ${n(g.x + g.w)} px になる）`);
    lines.push(`3. 右端の幅 ${n(g.overflow)} px の帯を切り取り、左端（x = 0）へ移動 → 幅 ${n(g.W)} px で元の位置に戻ります`);
  }
  lines.push('');
  lines.push(`■ 元の縦横比（${n(g.W)}:${n(g.H)}）に合わせる最小の追加余白`);
  const a = g.aspect;
  if (a.kind === 'none') lines.push('追加不要（すでに同じ比率です）');
  else {
    const side =
      a.before === a.after
        ? `片側 +${n(a.before)} px ずつ`
        : `${a.kind === 'horizontal' ? '左' : '上'} +${n(a.before)} px・${a.kind === 'horizontal' ? '右' : '下'} +${n(a.after)} px`;
    lines.push(`${a.kind === 'horizontal' ? '左右' : '上下'}に計 +${n(a.total)} px（${side}）→ ${n(a.newW)} × ${n(a.newH)} px`);
  }
  return lines.join('\n');
}

/** JSON 用のオブジェクト */
export function cropGuideJson(g: CropGuide, source?: string): Record<string, unknown> {
  return {
    ...(source ? { source } : {}),
    sourceSize: { width: g.W, height: g.H },
    crop: { x: g.x, y: g.y, width: g.w, height: g.h },
    edges: { north: g.north, south: g.south, west: g.west, east: g.east },
    wrapsAntimeridian: g.wraps,
    ...(g.wraps ? { wrapOverflowPx: g.overflow } : {}),
    restorePadding: g.restore,
    aspectPadding: {
      kind: g.aspect.kind,
      total: g.aspect.total,
      before: g.aspect.before,
      after: g.aspect.after,
      resultSize: { width: g.aspect.newW, height: g.aspect.newH },
    },
  };
}

/** 書き出すファイル名（等倍切り出しは常に正距円筒なので _equirect。座標を付けるなら _x{x}_y{y}_{w}x{h}） */
export function cropFileName(baseName: string, r: CropRect, withCoords: boolean): string {
  const base = `${baseName.replace(/\.png$/i, '') || 'map'}_equirect`;
  return withCoords ? `${base}_x${r.x}_y${r.y}_${r.w}x${r.h}.png` : `${base}_crop.png`;
}

/**
 * 占有している列（occupied[x] ≠ 0）をすべて覆う、巡回を許した最小の横区間 [x, x + w)。
 * 最大の空き（巡回込み）を除いた残りを返す。占有がなければ null、空きがなければ全幅。
 */
export function circularCover(occupied: ArrayLike<number>): { x: number; w: number } | null {
  const W = occupied.length;
  let first = -1;
  for (let i = 0; i < W; i++) {
    if (occupied[i]) {
      first = i;
      break;
    }
  }
  if (first < 0) return null;
  // first から一周して、最長の空き区間を探す
  let bestLen = 0;
  let bestEnd = first; // 空きの直後（占有の始まり）
  let run = 0;
  for (let k = 1; k <= W; k++) {
    const i = (first + k) % W;
    if (!occupied[i]) run++;
    else {
      if (run > bestLen) {
        bestLen = run;
        bestEnd = i;
      }
      run = 0;
    }
  }
  if (bestLen === 0) return { x: 0, w: W };
  return { x: bestEnd, w: W - bestLen };
}

/**
 * ラン表現から、色 key の外接矩形（日付変更線をまたいでよい最小の矩形）を求める。
 * y0〜y1 はその色が現れる行の範囲（集計済みの minY / maxY）。
 */
export function colorBoundsFromRuns(
  runs: {
    width: number;
    rowStart: Uint32Array;
    x: Uint32Array;
    key: Int32Array;
  },
  key: number,
  y0: number,
  y1: number,
): CropRect | null {
  const W = runs.width;
  const diff = new Int32Array(W + 1);
  let yMin = Infinity;
  let yMax = -Infinity;
  for (let y = Math.max(0, y0); y <= y1; y++) {
    const s = runs.rowStart[y];
    const e = runs.rowStart[y + 1];
    for (let t = s; t < e; t++) {
      if (runs.key[t] !== key) continue;
      const xe = t + 1 < e ? runs.x[t + 1] : W;
      diff[runs.x[t]]++;
      diff[xe]--;
      if (y < yMin) yMin = y;
      if (y > yMax) yMax = y;
    }
  }
  if (yMax < yMin) return null;
  const occ = new Uint8Array(W);
  let acc = 0;
  for (let x = 0; x < W; x++) {
    acc += diff[x];
    occ[x] = acc > 0 ? 1 : 0;
  }
  const c = circularCover(occ);
  if (!c) return null;
  return { x: c.x, y: yMin, w: c.w, h: yMax - yMin + 1 };
}
