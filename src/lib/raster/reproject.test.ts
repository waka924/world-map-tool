import { describe, expect, it } from 'vitest';
import { DEG2RAD } from '../geo/constants';
import { latLonToImage, latLonToVec3, type LatLon, type Vec3 } from '../geo/coords';
import { nativeProjectionSpec, outputToLatLon, type ProjectionViewSpec } from '../geo/outputProjection';
import { rotationMatrix, viewToWorld, type ProjectionKind, type ProjectionState } from '../geo/projection';
import { buildProjectionExportMeta, type ProjectionExportMeta } from '../geo/projectionMeta';
import { cropGuide } from './cropGuide';
import {
  baseMapRow,
  compositeOver,
  createReprojector,
  DEFAULT_MAX_ANGLE_DEG,
  reprojectedBounds,
  sampleBilinear,
  type RgbaImage,
  type ReprojectOptions,
} from './reproject';

const SW = 720;
const SH = 360;

const toVec = (p: LatLon): Vec3 => latLonToVec3(p);
const angleDeg = (a: Vec3, b: Vec3) => Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) / DEG2RAD;
const centerOf = (x: number, y: number, W: number, H: number): LatLon => ({
  lat: 90 - ((y + 0.5) / H) * 180,
  lon: ((x + 0.5) / W) * 360 - 180,
});

interface Landmark {
  p: LatLon;
  color: [number, number, number];
}

/** 元の正距円筒：10° のマスごとの地色に、ランドマーク（半径 2.5° の円）を塗ったもの */
function makeSource(landmarks: Landmark[]): RgbaImage {
  const data = new Uint8Array(SW * SH * 4);
  const lv = landmarks.map((l) => toVec(l.p));
  for (let y = 0; y < SH; y++)
    for (let x = 0; x < SW; x++) {
      const c = centerOf(x, y, SW, SH);
      const o = (y * SW + x) * 4;
      const cell = Math.floor((c.lon + 180) / 10) + 36 * Math.floor((90 - c.lat) / 10);
      data[o] = 40 + ((cell * 37) % 150);
      data[o + 1] = 40 + ((cell * 91) % 150);
      data[o + 2] = 60;
      data[o + 3] = 255;
      const v = toVec(c);
      lv.forEach((l, i) => {
        if (angleDeg(v, l) <= 2.5) data.set([...landmarks[i].color, 255], o);
      });
    }
  return { width: SW, height: SH, data };
}

/** GPU の書き出し（最近傍）と同じ写像を CPU で：出力の画素中心 → 緯度経度 → 元画像の画素 */
function forwardRender(src: RgbaImage, spec: ProjectionViewSpec): RgbaImage {
  const { width, height } = spec;
  const data = new Uint8Array(width * height * 4);
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const p = outputToLatLon(spec, i + 0.5, j + 0.5, src.width, src.height);
      if (!p) continue;
      const { u, v } = latLonToImage(p, src.width, src.height);
      const x = ((Math.floor(u) % src.width) + src.width) % src.width;
      const y = Math.min(src.height - 1, Math.max(0, Math.floor(v)));
      data.set(src.data.subarray((y * src.width + x) * 4, (y * src.width + x) * 4 + 4), (j * width + i) * 4);
    }
  return { width, height, data };
}

function reprojectAll(meta: ProjectionExportMeta, img: RgbaImage, W: number, H: number, opts: ReprojectOptions): Uint8Array {
  const rep = createReprojector(meta, img, W, H, opts);
  const out = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) rep.row(y, 0, W, out, y * W * 4);
  return out;
}

const CENTERS: { name: string; lat0: number; lon0: number; rot: number }[] = [
  { name: '北極中心（90°N, 0°E）', lat0: 90, lon0: 0, rot: 0 },
  { name: '高緯度の斜め中心（65°N, 120°E, 回転 35°）', lat0: 65, lon0: 120, rot: 35 },
  { name: '日付変更線中心（20°N, 180°E）', lat0: 20, lon0: 180, rot: 0 },
];
const KINDS: ProjectionKind[] = ['ortho', 'laea', 'aeqd'];

/** 中心から距離 d（度）・方位 b（度）の地点（画面の上 = 回転後の上を 0° とする） */
function landmarksFor(c: { lat0: number; lon0: number; rot: number }): Landmark[] {
  const m = rotationMatrix(c.lat0, c.lon0, c.rot);
  const pts: [number, number][] = [[0, 0]];
  for (const d of [25, 45]) for (const b of [30, 150, 270]) pts.push([d, b]);
  return pts.map(([d, b], k) => {
    const dr = d * DEG2RAD;
    const br = b * DEG2RAD;
    const w = viewToWorld(m, [Math.sin(dr) * Math.sin(br), Math.sin(dr) * Math.cos(br), Math.cos(dr)]);
    const lat = Math.atan2(w[2], Math.hypot(w[0], w[1])) / DEG2RAD;
    const lon = Math.atan2(w[1], w[0]) / DEG2RAD;
    return { p: { lat, lon }, color: [255, 20 * (k + 1), 200] as [number, number, number] };
  });
}

/** 色が c の画素の面積で重み付けした重心（単位ベクトル）と画素数 */
function colorCentroid(data: Uint8Array, W: number, H: number, c: [number, number, number]): { v: Vec3; n: number } {
  let sx = 0,
    sy = 0,
    sz = 0,
    n = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      if (data[o + 3] === 0 || data[o] !== c[0] || data[o + 1] !== c[1] || data[o + 2] !== c[2]) continue;
      const p = centerOf(x, y, W, H);
      const v = toVec(p);
      const w = Math.cos(p.lat * DEG2RAD);
      sx += v[0] * w;
      sy += v[1] * w;
      sz += v[2] * w;
      n++;
    }
  const len = Math.hypot(sx, sy, sz) || 1;
  return { v: [sx / len, sy / len, sz / len], n };
}

describe('順投影 ⇔ 逆投影の往復（3 図法 × 3 つの中心、最近傍）', () => {
  for (const c of CENTERS)
    for (const kind of KINDS) {
      it(`${kind}・${c.name}：ランドマークの位置と色が元に戻る`, () => {
        const landmarks = landmarksFor(c);
        const src = makeSource(landmarks);
        const state: ProjectionState = { kind, lat0: c.lat0, lon0: c.lon0, rot: c.rot, fov: 60 };
        // 原寸スケールの 2 倍（中心で元画像 1 px = 書き出し 2 px）で書き出す
        const spec = nativeProjectionSpec(state, SH * 2, { w: 300, h: 300 });
        const exported = forwardRender(src, spec);
        const meta = buildProjectionExportMeta({
          state,
          frame: spec.frame,
          width: spec.width,
          height: spec.height,
          sourceWidth: SW,
          sourceHeight: SH,
        });
        const back = reprojectAll(meta, exported, SW, SH, {
          interp: 'nearest',
          featherPx: 0,
          maxAngleDeg: DEFAULT_MAX_ANGLE_DEG[meta.projection],
        });

        for (const l of landmarks) {
          // 1) ランドマークの地点の画素が同じ色
          const { u, v } = latLonToImage(l.p, SW, SH);
          const o = (Math.floor(v) * SW + (Math.floor(u) % SW)) * 4;
          expect(Array.from(back.subarray(o, o + 4))).toEqual([...l.color, 255]);
          // 2) その色の画素の重心が元と同じ位置（元画像の 1 px = 0.5° より十分小さい）
          const a = colorCentroid(src.data as Uint8Array, SW, SH, l.color);
          const b = colorCentroid(back, SW, SH, l.color);
          expect(angleDeg(a.v, b.v)).toBeLessThan(0.1);
          expect(b.n / a.n).toBeGreaterThan(0.9);
          expect(b.n / a.n).toBeLessThan(1.1);
        }

        // 3) 中心から 45° 以内で、周り（地上の距離で元画像 2 px 以内）が同じ色の画素は、すべて元の色そのまま。
        //    色の境目では、高緯度ほど元画像の 1 px が地上で細くなり書き出しの 1 px に収まらないので除く
        const cv = toVec({ lat: c.lat0, lon: c.lon0 });
        let total = 0;
        let same = 0;
        const rgbAt = (x: number, y: number) => {
          const o = (y * SW + (((x % SW) + SW) % SW)) * 4;
          return (src.data[o] << 16) | (src.data[o + 1] << 8) | src.data[o + 2];
        };
        for (let y = 2; y < SH - 2; y++)
          for (let x = 0; x < SW; x++) {
            const p = centerOf(x, y, SW, SH);
            if (angleDeg(toVec(p), cv) > 45) continue;
            const k = rgbAt(x, y);
            const dx = Math.min(SW / 2, Math.ceil(2 / Math.max(0.01, Math.cos(p.lat * DEG2RAD))));
            let uniform = true;
            for (let yy = y - 2; yy <= y + 2 && uniform; yy++)
              for (let xx = x - dx; xx <= x + dx; xx++)
                if (rgbAt(xx, yy) !== k) {
                  uniform = false;
                  break;
                }
            if (!uniform) continue;
            total++;
            const o = (y * SW + x) * 4;
            if (back[o] === src.data[o] && back[o + 1] === src.data[o + 1] && back[o + 2] === src.data[o + 2] && back[o + 3] === 255)
              same++;
          }
        expect(total).toBeGreaterThan(1000);
        expect(same).toBe(total);
      });
    }

  it('編集ソフトで 2 倍に拡大して描き込んでも（縦横比が同じなら）結果は変わらない', () => {
    const c = CENTERS[1];
    const src = makeSource(landmarksFor(c));
    const state: ProjectionState = { kind: 'laea', lat0: c.lat0, lon0: c.lon0, rot: c.rot, fov: 60 };
    const spec = nativeProjectionSpec(state, SH * 2, { w: 300, h: 300 });
    const exported = forwardRender(src, spec);
    const up: RgbaImage = {
      width: exported.width * 2,
      height: exported.height * 2,
      data: new Uint8Array(exported.width * exported.height * 16),
    };
    for (let y = 0; y < up.height; y++)
      for (let x = 0; x < up.width; x++) {
        const s = ((y >> 1) * exported.width + (x >> 1)) * 4;
        up.data.set(exported.data.subarray(s, s + 4), (y * up.width + x) * 4);
      }
    const meta = buildProjectionExportMeta({
      state,
      frame: spec.frame,
      width: spec.width,
      height: spec.height,
      sourceWidth: SW,
      sourceHeight: SH,
    });
    const opts: ReprojectOptions = { interp: 'nearest', featherPx: 0, maxAngleDeg: 180 };
    expect(reprojectAll(meta, up, SW, SH, opts)).toEqual(reprojectAll(meta, exported, SW, SH, opts));
  });
});

/** 平面の正方形 [-s, s]² を size × size px で書き出した、という復元用メタデータ */
function squareMeta(
  projection: ProjectionExportMeta['projection'],
  lat0: number,
  lon0: number,
  s: number,
  size: number,
): ProjectionExportMeta {
  const kind: ProjectionKind = projection === 'orthographic' ? 'ortho' : projection;
  const zoom = size / (2 * s);
  return buildProjectionExportMeta({
    state: { kind, lat0, lon0, rot: 0 },
    frame: { zoom, cx: size / 2, cy: size / 2 },
    width: size,
    height: size,
    sourceWidth: 2000,
    sourceHeight: 1000,
  });
}

function solid(size: number, rgba: [number, number, number, number], inside?: (X: number, Y: number) => boolean, s = 1): RgbaImage {
  const data = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const X = ((i + 0.5) / size) * 2 * s - s;
      const Y = s - ((j + 0.5) / size) * 2 * s;
      if (!inside || inside(X, Y)) data.set(rgba, (j * size + i) * 4);
    }
  return { width: size, height: size, data };
}

describe('3D地球儀（正射）の裏側', () => {
  it('裏側（z′ ≤ 0）の緯度経度には、平面上で同じ位置にある表側の画素が回り込まない', () => {
    const meta = squareMeta('orthographic', 0, 0, 1, 128);
    // 画像全体（円の外の角まで）を不透明にしておく
    const img = solid(128, [255, 0, 0, 255]);
    for (const maxAngleDeg of [85, 90, 180]) {
      const W = 360;
      const H = 180;
      const out = reprojectAll(meta, img, W, H, { interp: 'nearest', featherPx: 0, maxAngleDeg });
      const cut = Math.min(maxAngleDeg, 90) * DEG2RAD;
      let wrong = 0;
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const p = centerOf(x, y, W, H);
          const z = Math.cos(p.lat * DEG2RAD) * Math.cos(p.lon * DEG2RAD); // 中心 (0°, 0°) からの z′
          const drawn = out[(y * W + x) * 4 + 3] > 0;
          if (drawn !== (z > Math.cos(cut) && z > 0)) wrong++;
        }
      expect(wrong).toBe(0);
      // 例：経度 135°（経度 45° と平面上で同じ X）は透明
      const x135 = Math.floor(((135 + 180) / 360) * W);
      expect(out[(90 * W + x135) * 4 + 3]).toBe(0);
    }
  });
});

describe('透過 PNG のバイリニア補間', () => {
  it('不透明と完全透明（黒）の境界で、色が黒ずまずに α だけが下がる', () => {
    // 左半分が不透明の赤、右半分が完全透明（RGB = 0）
    const img: RgbaImage = { width: 8, height: 8, data: new Uint8Array(8 * 8 * 4) };
    for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) img.data.set([255, 0, 0, 255], (y * 8 + x) * 4);
    const px = new Uint8Array(4);
    for (let u = 3.5; u <= 4.5; u += 0.05) {
      sampleBilinear(img, u, 4, px, 0);
      if (px[3] > 0) expect([px[0], px[1], px[2]]).toEqual([255, 0, 0]);
    }
    sampleBilinear(img, 4, 4, px, 0);
    expect(Array.from(px)).toEqual([255, 0, 0, 128]);
    sampleBilinear(img, 3.5, 4, px, 0);
    expect(Array.from(px)).toEqual([255, 0, 0, 255]);
    sampleBilinear(img, 4.5, 4, px, 0);
    expect(px[3]).toBe(0);
  });

  it('地形レイヤーのような透過 PNG を逆投影しても、縁に黒いフリンジが出ない', () => {
    const meta = squareMeta('laea', 40, 10, 0.2, 64);
    // 透明の地に、緑の円（地形）だけを描いた PNG
    const img = solid(64, [30, 200, 90, 255], (X, Y) => X * X + Y * Y < 0.15 * 0.15, 0.2);
    const W = 1440;
    const H = 720;
    const out = reprojectAll(meta, img, W, H, { interp: 'bilinear', featherPx: 0, maxAngleDeg: 180 });
    let edge = 0;
    for (let i = 0; i < W * H * 4; i += 4) {
      const a = out[i + 3];
      if (a === 0) continue;
      expect([out[i], out[i + 1], out[i + 2]]).toEqual([30, 200, 90]);
      if (a < 255) edge++;
    }
    expect(edge).toBeGreaterThan(50); // 半透明の縁が実際にある
  });

  it('最近傍では元の RGBA 以外の値が出ない', () => {
    const meta = squareMeta('aeqd', -30, -60, 0.3, 32);
    const img = solid(32, [12, 34, 56, 200], (X, Y) => X < Y, 0.3);
    const out = reprojectAll(meta, img, 720, 360, { interp: 'nearest', featherPx: 0, maxAngleDeg: 180 });
    const seen = new Set<string>();
    for (let i = 0; i < out.length; i += 4) seen.add(Array.from(out.subarray(i, i + 4)).join(','));
    expect([...seen].sort()).toEqual(['0,0,0,0', '12,34,56,200']);
  });

  it('縁のなじませ：内側は元の α のまま、有効範囲の縁に近いほど α が下がる', () => {
    const meta = squareMeta('laea', 0, 0, 0.3, 120);
    const img = solid(120, [200, 100, 50, 255]);
    const W = 1440;
    const H = 720;
    const hard = reprojectAll(meta, img, W, H, { interp: 'nearest', featherPx: 0, maxAngleDeg: 180 });
    const soft = reprojectAll(meta, img, W, H, { interp: 'nearest', featherPx: 12, maxAngleDeg: 180 });
    let lowered = 0;
    let raised = 0;
    for (let i = 0; i < W * H * 4; i += 4) {
      if (soft[i + 3] > hard[i + 3]) raised++;
      if (soft[i + 3] < hard[i + 3]) lowered++;
    }
    expect(raised).toBe(0);
    expect(lowered).toBeGreaterThan(0);
    // 中心（0°, 0°）は縁から遠いので不透明のまま
    const o = (Math.floor(H / 2) * W + Math.floor(W / 2)) * 4;
    expect(soft[o + 3]).toBe(255);
  });
});

describe('該当範囲だけの書き出し（パッチ）と復元余白', () => {
  it('北極周辺（北緯 60°〜90°）だけを逆投影すると、高さ + 上下の余白 = H、幅 + 左右の余白 = W', () => {
    // 北極中心の地球儀。平面の半径 0.5（= 中心角 30° = 北緯 60°）の円の内側だけを描いた透過 PNG
    const meta = squareMeta('orthographic', 90, 0, 0.5, 200);
    const img = solid(200, [80, 160, 240, 255], (X, Y) => X * X + Y * Y <= 0.25, 0.5);
    const W = 2000;
    const H = 1000;
    const rep = createReprojector(meta, img, W, H, { interp: 'nearest', featherPx: 0, maxAngleDeg: 85 });
    const r = reprojectedBounds(rep)!;
    expect(r).not.toBeNull();
    // 北緯 60° 以北は H の 1/6（≒ 167 行）、経度は全周。
    // 円の縁の画素（編集済み画像の 1 px ≒ 0.33°）を最近傍で拾う分、1〜2 行ずれることがある
    expect(r.y).toBe(0);
    expect(r.x).toBe(0);
    expect(r.w).toBe(W);
    expect(Math.abs(r.h - H / 6)).toBeLessThanOrEqual(2);
    const g = cropGuide(W, H, r);
    expect(g.wraps).toBe(false);
    expect(g.restore.top + g.h + g.restore.bottom).toBe(H);
    expect(g.restore.left + g.w + g.restore.right).toBe(W);
    expect(g.restore.top).toBe(0);
    expect(g.restore.bottom).toBe(H - r.h);
  });

  it('日付変更線をまたぐパッチも、回り込みを含めて元のサイズに戻せる', () => {
    const meta = squareMeta('laea', 20, 180, 0.1, 64);
    const img = solid(64, [250, 250, 0, 255]);
    const W = 2000;
    const H = 1000;
    const r = reprojectedBounds(createReprojector(meta, img, W, H, { interp: 'nearest', featherPx: 0, maxAngleDeg: 180 }))!;
    const g = cropGuide(W, H, r);
    expect(g.wraps).toBe(true);
    expect(g.w).toBeLessThan(W);
    expect(g.W - g.x + g.overflow).toBe(g.w);
    expect(g.restore.top + g.h + g.restore.bottom).toBe(H);
    // 右端の回り込み（right = −overflow）を左端へ移すと、幅は W
    expect(g.restore.left + g.w + g.restore.right).toBe(W);
  });
});

describe('ベースマップへの合成', () => {
  it('インデックスと色の表から 1 行を作り、上に重ねる（透過部分はベースマップのまま）', () => {
    const base = { width: 4, height: 2, index: Uint8Array.of(1, 1, 2, 0, 2, 2, 1, 1), palette: Int32Array.of(-1, 0x102030, 0xffeedd) };
    const row = new Uint8Array(8 * 4);
    baseMapRow(base, 8, 4, 0, row);
    expect(Array.from(row.subarray(0, 4))).toEqual([0x10, 0x20, 0x30, 255]);
    expect(Array.from(row.subarray(6 * 4, 6 * 4 + 4))).toEqual([0, 0, 0, 0]);
    const top = new Uint8Array(8 * 4);
    top.set([255, 0, 0, 255], 0);
    top.set([0, 0, 255, 128], 4);
    compositeOver(row, top, 8);
    expect(Array.from(row.subarray(0, 4))).toEqual([255, 0, 0, 255]);
    expect(row[7]).toBe(255);
    expect(row[6]).toBeGreaterThan(0x30);
    expect(Array.from(row.subarray(8, 12))).toEqual([0x10, 0x20, 0x30, 255]);
  });
});
