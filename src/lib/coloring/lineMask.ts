/**
 * 白地図 PNG（線画）→ 境界線マスク。
 *
 * 2 種類の白地図に対応する：
 *  - 'alpha'：透過背景＋線画。不透明度 α ≥ しきい値 の画素が線
 *  - 'luma' ：白背景＋濃色の線画。（白の上に重ねた）輝度 ≤ しきい値 の画素が線
 */

export type LineKind = 'alpha' | 'luma';

export interface Rgba {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

/**
 * 既定のしきい値。アンチエイリアスの薄い画素まで線に含めて、細い線でも途切れにくくする
 * （どちらも「線の濃さが約 3 割以上」にあたる）。
 */
export const DEFAULT_THRESHOLD: Record<LineKind, number> = { alpha: 80, luma: 175 };

/** 画素の輝度（0〜255）。半透明は白の上に重ねたものとして扱う */
export function lumaOverWhite(r: number, g: number, b: number, a: number): number {
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return a === 255 ? l : (l * a + 255 * (255 - a)) / 255;
}

export interface KindGuess {
  kind: LineKind;
  /** 透過画素（α < 255）があるか。なければ 'alpha' は選べない（全面が線になる） */
  hasAlpha: boolean;
}

/**
 * 白地図の種類を自動で選ぶ。透過画素があれば 'alpha'。
 * ただし「外側だけ透過で、内側は白で塗ってある」白地図は、不透明な画素の大半が明るいので 'luma' にする。
 */
export function guessLineKind(img: Rgba): KindGuess {
  const d = img.data;
  const n = img.width * img.height;
  let transparent = 0;
  let solid = 0;
  let bright = 0;
  for (let o = 0; o < n * 4; o += 4) {
    const a = d[o + 3];
    if (a < 255) transparent++;
    if (a >= 128) {
      solid++;
      if (lumaOverWhite(d[o], d[o + 1], d[o + 2], a) > 200) bright++;
    }
  }
  if (transparent === 0) return { kind: 'luma', hasAlpha: false };
  const whiteInside = bright > solid * 0.5 && solid > n * 0.2;
  return { kind: whiteInside ? 'luma' : 'alpha', hasAlpha: true };
}

/** 境界線マスク（1 = 線、0 = 線以外） */
export function buildLineMask(img: Rgba, kind: LineKind, threshold: number): Uint8Array {
  const d = img.data;
  const n = img.width * img.height;
  const out = new Uint8Array(n);
  if (kind === 'alpha') {
    // α = 0 は、しきい値が 0 でも線にしない
    const t = Math.max(1, threshold);
    for (let i = 0, o = 3; i < n; i++, o += 4) if (d[o] >= t) out[i] = 1;
    return out;
  }
  for (let i = 0, o = 0; i < n; i++, o += 4) if (lumaOverWhite(d[o], d[o + 1], d[o + 2], d[o + 3]) <= threshold) out[i] = 1;
  return out;
}

/** 線を半径 r px（正方形）だけ太らせる。手描きの線の途切れを一時的に閉じるため */
export function dilateMask(mask: Uint8Array, W: number, H: number, r: number): Uint8Array {
  if (r <= 0) return mask;
  const tmp = new Uint8Array(W * H);
  // 横方向 → 縦方向（それぞれ、直近の線の画素からの距離が r 以下なら 1）
  for (let y = 0; y < H; y++) {
    const row = y * W;
    let last = -Infinity;
    for (let x = 0; x < W; x++) {
      if (mask[row + x]) last = x;
      if (x - last <= r) tmp[row + x] = 1;
    }
    last = Infinity;
    for (let x = W - 1; x >= 0; x--) {
      if (mask[row + x]) last = x;
      if (last - x <= r) tmp[row + x] = 1;
    }
  }
  const out = new Uint8Array(W * H);
  const last = new Float64Array(W).fill(-Infinity);
  for (let y = 0; y < H; y++)
    for (let x = 0, i = y * W; x < W; x++, i++) {
      if (tmp[i]) last[x] = y;
      if (y - last[x] <= r) out[i] = 1;
    }
  last.fill(Infinity);
  for (let y = H - 1; y >= 0; y--)
    for (let x = 0, i = y * W; x < W; x++, i++) {
      if (tmp[i]) last[x] = y;
      if (last[x] - y <= r) out[i] = 1;
    }
  return out;
}
