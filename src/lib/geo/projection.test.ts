import { describe, expect, it } from 'vitest';
import { centralAngleRad } from './distance';
import { imageToLatLon, latLonToImage } from './coords';
import { DEG2RAD } from './constants';
import {
  applyDrag,
  decomposeRotation,
  dragRotate,
  fitFovDeg,
  grabDrag,
  interpolateProjection,
  latLonToScreenProj,
  LOCKED_LAT_LIMIT,
  lockedApplyDrag,
  lockedGrabDrag,
  maxPlaneRadius,
  normalizeDeg,
  planeRadiusForAngle,
  project,
  projectionFrame,
  rotateByScreenAngle,
  rotationMatrix,
  screenToLatLonProj,
  screenToWorldProj,
  unproject,
  type Mat3,
  type ProjectionKind,
  type ProjectionState,
} from './projection';

const KINDS: ProjectionKind[] = ['laea', 'aeqd', 'ortho'];

/** 再現可能な疑似乱数 */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 経度差を -180〜180 に正規化した差 */
function lonDiff(a: number, b: number): number {
  return ((((a - b) % 360) + 540) % 360) - 180;
}

/** 中心（φ0, λ0, γ）の候補。極・日付変更線・一般の位置を含む */
function centers(rand: () => number): [number, number, number][] {
  const list: [number, number, number][] = [
    [0, 0, 0],
    [90, 0, 0],
    [-90, 0, 0],
    [90, 123, 37],
    [-90, -45, -120],
    [0, 180, 0],
    [0, -180, 15],
    [35.68, 139.76, 0],
    [-33.9, 151.2, 90],
    [89.999, 179.999, -179],
    [-60, 180, 45],
  ];
  for (let i = 0; i < 40; i++) list.push([rand() * 180 - 90, rand() * 360 - 180, rand() * 360 - 180]);
  return list;
}

function matClose(a: Mat3, b: Mat3, tol: number) {
  for (let i = 0; i < 9; i++) expect(Math.abs(a[i] - b[i])).toBeLessThan(tol);
}

describe('回転行列', () => {
  it('正規直交で右手系（det = +1）', () => {
    const rand = rng(1);
    for (const [p, l, g] of centers(rand)) {
      const m = rotationMatrix(p, l, g);
      const col = (c: number) => [m[c * 3], m[c * 3 + 1], m[c * 3 + 2]];
      for (let a = 0; a < 3; a++) {
        for (let b = 0; b < 3; b++) {
          const d = col(a).reduce((s, v, i) => s + v * col(b)[i], 0);
          expect(Math.abs(d - (a === b ? 1 : 0))).toBeLessThan(1e-12);
        }
      }
      const [x, y, z] = [col(0), col(1), col(2)];
      const det = x[0] * (y[1] * z[2] - y[2] * z[1]) - x[1] * (y[0] * z[2] - y[2] * z[0]) + x[2] * (y[0] * z[1] - y[1] * z[0]);
      expect(det).toBeCloseTo(1, 12);
    }
  });

  it('分解して作り直すと同じ行列になる（極が中心でも）', () => {
    const rand = rng(2);
    for (const [p, l, g] of centers(rand)) {
      const m = rotationMatrix(p, l, g);
      const d = decomposeRotation(m);
      matClose(rotationMatrix(d.lat0, d.lon0, d.rot), m, 1e-9);
    }
  });

  it('ドラッグ回転後も正規直交のまま', () => {
    let m = rotationMatrix(10, 20, 30);
    const rand = rng(3);
    for (let i = 0; i < 200; i++) m = dragRotate(m, rand() - 0.5, rand() - 0.5);
    const d = decomposeRotation(m);
    matClose(rotationMatrix(d.lat0, d.lon0, d.rot), m, 1e-9);
  });
});

describe('SPEC 7-6 逆写像の往復（LAEA / AEQD / 正射）', () => {
  for (const kind of KINDS) {
    it(`${kind}: 緯度経度 → 平面 → 緯度経度 が任意の中心で一致する`, () => {
      const rand = rng(10 + kind.length);
      let checked = 0;
      for (const [p0, l0, g] of centers(rand)) {
        const m = rotationMatrix(p0, l0, g);
        for (let i = 0; i < 300; i++) {
          // 球面上で一様な点
          const lat = Math.asin(rand() * 2 - 1) / DEG2RAD;
          const lon = rand() * 360 - 180;
          const c = centralAngleRad(p0 * DEG2RAD, l0 * DEG2RAD, lat * DEG2RAD, lon * DEG2RAD);
          // 定義域外（対蹠点付近・地球儀の裏側）は除く
          if (kind === 'ortho' ? c > Math.PI / 2 - 1e-6 : c > Math.PI - 1e-3) continue;
          const q = project(kind, m, { lat, lon });
          expect(q).not.toBeNull();
          const back = unproject(kind, m, q!.x, q!.y)!;
          expect(Math.abs(back.lat - lat)).toBeLessThan(1e-9);
          // 極の上では経度が不定なので、3D ベクトルで比べる
          const err = centralAngleRad(back.lat * DEG2RAD, back.lon * DEG2RAD, lat * DEG2RAD, lon * DEG2RAD);
          expect(err).toBeLessThan(1e-10);
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(5000);
    });

    it(`${kind}: 平面 → 緯度経度 → 平面 が一致する`, () => {
      const rand = rng(20 + kind.length);
      const rmax = maxPlaneRadius(kind);
      for (const [p0, l0, g] of centers(rand)) {
        const m = rotationMatrix(p0, l0, g);
        for (let i = 0; i < 200; i++) {
          const r = Math.sqrt(rand()) * rmax * 0.999;
          const t = rand() * Math.PI * 2;
          const X = r * Math.cos(t);
          const Y = r * Math.sin(t);
          const ll = unproject(kind, m, X, Y)!;
          const q = project(kind, m, ll)!;
          // AEQD・LAEA は外周（対蹠点）に近いほど条件数が悪くなるので許容誤差を少し広げる
          const tol = kind === 'ortho' ? 1e-9 : 1e-7;
          expect(Math.hypot(q.x - X, q.y - Y)).toBeLessThan(tol);
        }
      }
    });

    it(`${kind}: 正距円筒の画素座標 → 図法 → 画素座標 が往復する`, () => {
      const W = 8192;
      const H = 4096;
      const rand = rng(30 + kind.length);
      for (const [p0, l0, g] of centers(rand)) {
        const m = rotationMatrix(p0, l0, g);
        for (let i = 0; i < 200; i++) {
          const u = rand() * W;
          const v = rand() * H;
          const ll = imageToLatLon(u, v, W, H);
          const c = centralAngleRad(p0 * DEG2RAD, l0 * DEG2RAD, ll.lat * DEG2RAD, ll.lon * DEG2RAD);
          if (kind === 'ortho' ? c > Math.PI / 2 - 1e-6 : c > Math.PI - 1e-3) continue;
          // 極のごく近くは経度（= u）が数値的に不定になるので除く
          if (Math.abs(ll.lat) > 89.9999) continue;
          const q = project(kind, m, ll)!;
          const back = latLonToImage(unproject(kind, m, q.x, q.y)!, W, H);
          expect(Math.abs(back.v - v)).toBeLessThan(1e-6);
          const du = Math.abs(back.u - u);
          expect(Math.min(du, W - du)).toBeLessThan(1e-6); // u = 0 と u = W は同じ経線
        }
      }
    });
  }
});

describe('方位図法の性質', () => {
  it('中心は原点に、中心の北は +Y、東は +X に写る（γ = 0）', () => {
    for (const kind of KINDS) {
      const m = rotationMatrix(40, -100, 0);
      const c = project(kind, m, { lat: 40, lon: -100 })!;
      expect(Math.hypot(c.x, c.y)).toBeLessThan(1e-12);
      const n = project(kind, m, { lat: 41, lon: -100 })!;
      expect(Math.abs(n.x)).toBeLessThan(1e-12);
      expect(n.y).toBeGreaterThan(0);
      const e = project(kind, m, { lat: 40, lon: -99 })!;
      expect(e.x).toBeGreaterThan(0);
    }
  });

  it('回転角 γ = 90° なら画面の上が東', () => {
    const m = rotationMatrix(0, 0, 90);
    const e = project('laea', m, { lat: 0, lon: 1 })!;
    expect(Math.abs(e.x)).toBeLessThan(1e-12);
    expect(e.y).toBeGreaterThan(0);
  });

  it('AEQD: 中心からの平面距離 = 中心角（距離が正確）', () => {
    const rand = rng(40);
    const m = rotationMatrix(-70, 160, 25);
    for (let i = 0; i < 500; i++) {
      const lat = Math.asin(rand() * 2 - 1) / DEG2RAD;
      const lon = rand() * 360 - 180;
      const c = centralAngleRad(-70 * DEG2RAD, 160 * DEG2RAD, lat * DEG2RAD, lon * DEG2RAD);
      if (c > Math.PI - 1e-6) continue;
      const q = project('aeqd', m, { lat, lon })!;
      expect(Math.hypot(q.x, q.y)).toBeCloseTo(c, 12);
      expect(planeRadiusForAngle('aeqd', c)).toBeCloseTo(c, 15);
    }
  });

  it('LAEA: 面積要素が保存される（ヤコビアン = 1）', () => {
    const rand = rng(41);
    const m = rotationMatrix(65, -20, 10);
    const h = 1e-5;
    for (let i = 0; i < 200; i++) {
      const r = Math.sqrt(rand()) * 1.9;
      const t = rand() * Math.PI * 2;
      const X = r * Math.cos(t);
      const Y = r * Math.sin(t);
      // 平面の微小正方形 h×h を球面へ戻したときの面積（球面三角形 2 つで近似）
      const toV = (x: number, y: number) => {
        const ll = unproject('laea', m, x, y)!;
        const la = ll.lat * DEG2RAD,
          lo = ll.lon * DEG2RAD;
        return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
      };
      const a = toV(X, Y),
        b = toV(X + h, Y),
        c = toV(X, Y + h);
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const cr = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
      expect(cr / (h * h)).toBeCloseTo(1, 4);
    }
  });

  it('地球儀（正射）: 裏側の点は写らない', () => {
    const m = rotationMatrix(0, 0, 0);
    expect(project('ortho', m, { lat: 0, lon: 120 })).toBeNull();
    expect(project('ortho', m, { lat: 0, lon: 80 })).not.toBeNull();
    expect(unproject('ortho', m, 0.8, 0.8)).toBeNull(); // 円の外
  });

  it('対蹠点は LAEA・AEQD でも 1 点に定まらない（null）', () => {
    const m = rotationMatrix(10, 20, 0);
    expect(project('laea', m, { lat: -10, lon: -160 })).toBeNull();
    expect(project('aeqd', m, { lat: -10, lon: -160 })).toBeNull();
  });

  it('日付変更線をまたいでも連続（中心 0°, 180°）', () => {
    for (const kind of KINDS) {
      const m = rotationMatrix(0, 180, 0);
      const w = project(kind, m, { lat: 0, lon: 179.9 })!;
      const e = project(kind, m, { lat: 0, lon: -179.9 })!;
      expect(w.x).toBeLessThan(0);
      expect(e.x).toBeGreaterThan(0);
      expect(Math.abs(e.x - w.x)).toBeCloseTo(0.2 * DEG2RAD, 6);
      expect(Math.abs(lonDiff(unproject(kind, m, 0, 0)!.lon, 180))).toBeLessThan(1e-9);
    }
  });

  it('極を中心にしても経線が放射状に正しく並ぶ', () => {
    const m = rotationMatrix(90, 0, 0);
    // 北極中心・γ=0：経度 0° の経線が画面の下（−Y）方向
    const q = project('aeqd', m, { lat: 80, lon: 0 })!;
    expect(Math.abs(q.x)).toBeLessThan(1e-12);
    expect(q.y).toBeLessThan(0);
    expect(Math.hypot(q.x, q.y)).toBeCloseTo(10 * DEG2RAD, 12);
  });
});

describe('画面座標との対応', () => {
  it('画面 ↔ 緯度経度 が往復し、表示範囲（fov）が画面の短辺に収まる', () => {
    for (const kind of KINDS) {
      const s = { kind, lat0: 72, lon0: -170, rot: 20, fov: 30 };
      const f = projectionFrame(s, 1000, 700);
      const p = screenToLatLonProj(f, 620, 410)!;
      const q = latLonToScreenProj(f, p)!;
      expect(Math.hypot(q.x - 620, q.y - 410)).toBeLessThan(1e-7);
      // 中心から fov の点は、画面中心から (短辺/2 − 余白) の距離に来る
      const edge = screenToLatLonProj(f, 500, 350 - (350 - 16))!;
      const c = centralAngleRad(72 * DEG2RAD, -170 * DEG2RAD, edge.lat * DEG2RAD, edge.lon * DEG2RAD);
      expect(c / DEG2RAD).toBeCloseTo(30, 6);
    }
  });

  it('ドラッグすると中心の地物がカーソルについてくる', () => {
    const s = { kind: 'ortho' as const, lat0: 0, lon0: 0, rot: 0, fov: 60 };
    const f = projectionFrame(s, 800, 800);
    const before = screenToLatLonProj(f, 400, 400)!;
    const next = applyDrag(s, f, 50, -30);
    const f2 = projectionFrame(next, 800, 800);
    const at = latLonToScreenProj(f2, before)!;
    expect(at.x).toBeCloseTo(450, 0);
    expect(at.y).toBeCloseTo(370, 0);
  });
});

describe('つかんで回す（ドラッグ・ホイール）', () => {
  it('つかんだ地点は画面のどこでも、極・日付変更線をまたいでもカーソルの下に残る', () => {
    const rand = rng(77);
    let checked = 0;
    for (const kind of KINDS) {
      for (const [p0, l0, g] of centers(rand)) {
        let s: ProjectionState = { kind, lat0: p0, lon0: l0, rot: g, fov: 20 + rand() * 60 };
        const W = 900,
          H = 600;
        let x = 100 + rand() * 700,
          y = 80 + rand() * 440;
        const anchor = screenToWorldProj(projectionFrame(s, W, H), x, y);
        if (!anchor) continue;
        const ll0 = screenToLatLonProj(projectionFrame(s, W, H), x, y)!;
        // 小刻みに 30 回動かす（実際のドラッグと同じく、毎回いまの視点から）
        for (let k = 0; k < 30; k++) {
          const nx = x + (rand() - 0.5) * 40,
            ny = y + (rand() - 0.5) * 40;
          const f = projectionFrame(s, W, H);
          // 地球儀では裏へ回り込む位置は除く（定義域内の目標だけ）
          if (!screenToLatLonProj(f, nx, ny)) continue;
          s = grabDrag(s, f, anchor, nx, ny);
          x = nx;
          y = ny;
        }
        const at = latLonToScreenProj(projectionFrame(s, W, H), ll0);
        expect(at).not.toBeNull();
        expect(Math.hypot(at!.x - x, at!.y - y)).toBeLessThan(1e-6);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(30);
  });

  it('北極をつかんで動かしても行列は正規直交のまま', () => {
    let s: ProjectionState = { kind: 'laea', lat0: 85, lon0: 179, rot: 0, fov: 30 };
    const f = projectionFrame(s, 800, 800);
    const pole = latLonToScreenProj(f, { lat: 90, lon: 0 })!;
    const anchor = screenToWorldProj(f, pole.x, pole.y)!;
    s = grabDrag(s, f, anchor, pole.x + 200, pole.y + 150);
    const f2 = projectionFrame(s, 800, 800);
    const at = latLonToScreenProj(f2, { lat: 90, lon: 0 })!;
    expect(at.x).toBeCloseTo(pole.x + 200, 6);
    expect(at.y).toBeCloseTo(pole.y + 150, 6);
    const d = decomposeRotation(f2.m);
    matClose(rotationMatrix(d.lat0, d.lon0, d.rot), f2.m, 1e-9);
  });
});

describe('視点の補間（アニメーション）', () => {
  it('t = 0 / 1 で両端と同じ回転になり、途中も正規直交', () => {
    const a = { kind: 'laea' as const, lat0: 80, lon0: 170, rot: 30, fov: 40 };
    const b = { kind: 'laea' as const, lat0: -70, lon0: -175, rot: -100, fov: 2 };
    const ma = rotationMatrix(a.lat0, a.lon0, a.rot);
    const mb = rotationMatrix(b.lat0, b.lon0, b.rot);
    const s0 = interpolateProjection(a, b, 0);
    const s1 = interpolateProjection(a, b, 1);
    matClose(rotationMatrix(s0.lat0, s0.lon0, s0.rot), ma, 1e-9);
    matClose(rotationMatrix(s1.lat0, s1.lon0, s1.rot), mb, 1e-9);
    expect(s0.fov).toBeCloseTo(40, 9);
    expect(s1.fov).toBeCloseTo(2, 9);
    const mid = interpolateProjection(a, b, 0.5);
    expect(mid.fov).toBeCloseTo(Math.sqrt(80), 9); // 対数補間
    expect(Number.isFinite(mid.lat0) && Number.isFinite(mid.lon0) && Number.isFinite(mid.rot)).toBe(true);
  });

  it('極を中心に通過しても値が乱れない', () => {
    const a = { kind: 'ortho' as const, lat0: 60, lon0: 0, rot: 0, fov: 60 };
    const b = { kind: 'ortho' as const, lat0: 60, lon0: 180, rot: 180, fov: 60 };
    for (let i = 0; i <= 20; i++) {
      const s = interpolateProjection(a, b, i / 20);
      expect(Number.isFinite(s.lat0) && Number.isFinite(s.lon0) && Number.isFinite(s.rot)).toBe(true);
    }
  });

  it('fitFovDeg は定義域で頭打ち', () => {
    expect(fitFovDeg('ortho', Math.PI)).toBe(90);
    expect(fitFovDeg('laea', 0.1)).toBeCloseTo(0.1 * (180 / Math.PI) * 1.06, 12);
    expect(fitFovDeg('aeqd', 0)).toBe(0.005);
  });
});

describe('方位固定のパン', () => {
  const W = 900,
    H = 700;
  const ROTS = [0, 37.5, -120, 179.9];

  it('つかんだ地点がカーソルについてきて、回転角 γ は完全に保たれる（全図法・複数の γ）', () => {
    const rand = rng(11);
    for (const kind of KINDS) {
      for (const rot of ROTS) {
        let s: ProjectionState = { kind, lat0: 25, lon0: 140, rot, fov: 40 };
        let f = projectionFrame(s, W, H);
        const sx = W / 2 + 60,
          sy = H / 2 - 40;
        const p = screenToWorldProj(f, sx, sy)!;
        expect(p).not.toBeNull();
        for (let k = 0; k < 25; k++) {
          const x = W / 2 + (rand() - 0.5) * 300;
          const y = H / 2 + (rand() - 0.5) * 300;
          s = lockedGrabDrag(s, f, p, x, y);
          f = projectionFrame(s, W, H);
          expect(s.rot).toBe(rot);
          expect(Math.abs(s.lat0)).toBeLessThanOrEqual(LOCKED_LAT_LIMIT);
          if (Math.abs(s.lat0) < LOCKED_LAT_LIMIT) {
            const q = latLonToScreenProj(f, {
              lat: (Math.atan2(p[2], Math.hypot(p[0], p[1])) * 180) / Math.PI,
              lon: (Math.atan2(p[1], p[0]) * 180) / Math.PI,
            })!;
            expect(Math.hypot(q.x - x, q.y - y)).toBeLessThan(1e-6);
          }
        }
      }
    }
  });

  it('極を越える移動は中心緯度 ±89.5° でクランプされ、γ は保たれる', () => {
    for (const rot of ROTS) {
      for (const sign of [1, -1]) {
        let s: ProjectionState = { kind: 'aeqd', lat0: sign * 60, lon0: -30, rot, fov: 60 };
        let f = projectionFrame(s, W, H);
        // 中心をつかんで、地図の「北（南）」が画面で向く方向と逆へ大きく引く → 中心は極を越えようとする
        const p = screenToWorldProj(f, W / 2, H / 2)!;
        const g = (rot * Math.PI) / 180;
        // 画面上で北が向く方向（x 右・y 下）
        const nx = -Math.sin(g),
          ny = -Math.cos(g);
        let maxAbsLat = 0;
        for (let k = 1; k <= 40; k++) {
          const d = -sign * k * 12; // 北（南）の逆向きへ
          s = lockedGrabDrag(s, f, p, W / 2 + nx * d, H / 2 + ny * d);
          f = projectionFrame(s, W, H);
          expect(s.rot).toBe(rot);
          maxAbsLat = Math.max(maxAbsLat, Math.abs(s.lat0));
          expect(Math.abs(s.lat0)).toBeLessThanOrEqual(LOCKED_LAT_LIMIT);
          expect(Number.isFinite(s.lon0)).toBe(true);
        }
        expect(maxAbsLat).toBe(LOCKED_LAT_LIMIT);
        expect(Math.sign(s.lat0)).toBe(sign);
      }
    }
  });

  it('極付近で横に動かしても中心緯度は範囲内のまま、γ は変わらない', () => {
    let s: ProjectionState = { kind: 'ortho', lat0: 89.4, lon0: 10, rot: 15, fov: 30 };
    let f = projectionFrame(s, W, H);
    const p = screenToWorldProj(f, W / 2 + 30, H / 2 + 30)!;
    for (let k = 0; k < 60; k++) {
      const a = (k / 60) * 2 * Math.PI;
      s = lockedGrabDrag(s, f, p, W / 2 + 200 * Math.cos(a), H / 2 + 200 * Math.sin(a));
      f = projectionFrame(s, W, H);
      expect(s.rot).toBe(15);
      expect(Math.abs(s.lat0)).toBeLessThanOrEqual(LOCKED_LAT_LIMIT);
    }
  });

  it('つかむ地点がないとき（地球儀の外）の近似パンも γ を保ち、極でクランプする', () => {
    for (const rot of ROTS) {
      let s: ProjectionState = { kind: 'ortho', lat0: 0, lon0: 0, rot, fov: 90 };
      const f = projectionFrame(s, W, H);
      const g = (rot * Math.PI) / 180;
      // 画面上で南が向く方向へドラッグ → 地図が南へ動き、中心は北へ
      for (let k = 0; k < 200; k++) {
        s = lockedApplyDrag(s, f, Math.sin(g) * 20, Math.cos(g) * 20);
        expect(s.rot).toBe(rot);
        expect(s.lat0).toBeLessThanOrEqual(LOCKED_LAT_LIMIT);
      }
      expect(s.lat0).toBe(LOCKED_LAT_LIMIT);
    }
    // 横方向（画面右）へのドラッグで、γ = 0 なら中心は西へ動く
    const s0: ProjectionState = { kind: 'aeqd', lat0: 0, lon0: 0, rot: 0, fov: 90 };
    const s1 = lockedApplyDrag(s0, projectionFrame(s0, W, H), 50, 0);
    expect(s1.lon0).toBeLessThan(0);
    expect(s1.lat0).toBeCloseTo(0, 12);
  });

  it('自由回転（従来のトラックボール）では γ が変わりうる', () => {
    const s: ProjectionState = { kind: 'ortho', lat0: 50, lon0: 0, rot: 0, fov: 60 };
    const f = projectionFrame(s, W, H);
    const p = screenToWorldProj(f, W / 2 + 150, H / 2)!;
    const t = grabDrag(s, f, p, W / 2 + 150, H / 2 - 200);
    expect(Math.abs(t.rot)).toBeGreaterThan(1);
  });

  it('角度の正規化と、画面中心まわりの回転', () => {
    expect(normalizeDeg(190)).toBe(-170);
    expect(normalizeDeg(-180)).toBe(180);
    expect(normalizeDeg(540)).toBe(180);
    expect(normalizeDeg(-30)).toBe(-30);
    // 真上から真右へ（時計回り 90°）回すと、北の針も時計回り 90° → 画面上の方位 γ は −90°
    expect(rotateByScreenAngle(0, 100, 100, 100, 50, 150, 100)).toBeCloseTo(-90, 12);
    expect(rotateByScreenAngle(170, 0, 0, 0, -1, -1, 0)).toBeCloseTo(-100, 12);
  });
});
