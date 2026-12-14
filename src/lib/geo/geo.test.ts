import { describe, expect, it } from 'vitest';
import {
  EARTH_MEAN_RADIUS_KM as R,
  geodesicPolylinePaths,
  greatCircleDistance,
  imageToLatLon,
  interpolateGreatCircle,
  latitudeBandArea,
  latLonToImage,
  pixelRowArea,
  pixelSetCentroid,
  pixelToLatLon,
  polylineLength,
  sphereSurfaceArea,
  splitAtAntimeridian,
  sumRowsArea,
  formatLatLon,
} from './index';

const relErr = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);

describe('SPEC 7-1: 球面全面積テスト', () => {
  it.each([
    [360, 180],
    [4000, 2000],
    [8192, 4096],
    [1001, 500], // 割り切れない半端なサイズ
  ])('%i×%i の全ピクセル面積の総和が 4πR² と相対誤差 1e-10 以内で一致', (w, h) => {
    const total = sumRowsArea(0, h, w, h, R);
    expect(relErr(total, sphereSurfaceArea(R))).toBeLessThan(1e-10);
  });

  it('単純な逐次加算（補正なし）でも 1e-10 以内', () => {
    const w = 4000;
    const h = 2000;
    let sum = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sum += pixelRowArea(y, w, h, R);
    expect(relErr(sum, sphereSurfaceArea(R))).toBeLessThan(1e-10);
  });

  it('A(y) は中心緯度の cosφ 近似ではなく積分値（極付近で差が出る）', () => {
    const w = 360;
    const h = 180;
    const exact = pixelRowArea(0, w, h, 1);
    const latCenter = Math.PI / 2 - (0.5 / h) * Math.PI;
    const approx = ((2 * Math.PI) / w) * (Math.PI / h) * Math.cos(latCenter);
    expect(exact).not.toBeCloseTo(approx, 12);
    // 積分値の閉形式: (2π/W)(1 − cos(π/H))
    expect(relErr(exact, ((2 * Math.PI) / w) * (1 - Math.cos(Math.PI / h)))).toBeLessThan(1e-9);
  });

  it('南北対称', () => {
    const w = 400;
    const h = 200;
    for (let y = 0; y < h / 2; y++) {
      expect(relErr(pixelRowArea(y, w, h, R), pixelRowArea(h - 1 - y, w, h, R))).toBeLessThan(1e-12);
    }
  });
});

describe('SPEC 7-2: 緯度帯面積テスト', () => {
  it.each([
    [360, 180],
    [3600, 1800],
    [4320, 2160],
    [7200, 3600],
  ])('%i×%i で北緯30°〜60°帯のピクセル合計が 2πR²(sin60° − sin30°) と一致', (w, h) => {
    // 北緯60° は v = H·(90−60)/180、北緯30° は v = H·(90−30)/180（いずれも行境界）
    const y0 = (h * 30) / 180;
    const y1 = (h * 60) / 180;
    expect(Number.isInteger(y0) && Number.isInteger(y1)).toBe(true);
    const band = sumRowsArea(y0, y1, w, h, R);
    const theory = 2 * Math.PI * R * R * (Math.sin(Math.PI / 3) - Math.sin(Math.PI / 6));
    expect(relErr(band, theory)).toBeLessThan(1e-10);
    expect(relErr(band, latitudeBandArea(30, 60, R))).toBeLessThan(1e-10);
  });

  it('4000×2000（30°/60° が行境界に乗らない）では、帯に含まれる行の上端・下端緯度での理論値と一致', () => {
    const w = 4000;
    const h = 2000;
    const y0 = Math.ceil((h * 30) / 180); // 北緯60° 以南の最初の行
    const y1 = Math.floor((h * 60) / 180); // 北緯30° 以北の最後の行の次
    const north = 90 - (y0 / h) * 180;
    const south = 90 - (y1 / h) * 180;
    expect(north).toBeLessThanOrEqual(60);
    expect(south).toBeGreaterThanOrEqual(30);
    const band = sumRowsArea(y0, y1, w, h, R);
    expect(relErr(band, latitudeBandArea(south, north, R))).toBeLessThan(1e-10);
  });
});

describe('SPEC 7-3: 大円距離テスト', () => {
  it('赤道上の経度差 90° は (π/2)R', () => {
    const d = greatCircleDistance({ lat: 0, lon: 0 }, { lat: 0, lon: 90 }, R);
    expect(relErr(d, (Math.PI / 2) * R)).toBeLessThan(1e-12);
  });

  it('北極〜南極は πR', () => {
    const d = greatCircleDistance({ lat: 90, lon: 0 }, { lat: -90, lon: 0 }, R);
    expect(relErr(d, Math.PI * R)).toBeLessThan(1e-12);
  });

  it('経度 +179° と −179°（赤道上）は経度差 2° の距離', () => {
    const d = greatCircleDistance({ lat: 0, lon: 179 }, { lat: 0, lon: -179 }, R);
    const expected = 2 * (Math.PI / 180) * R;
    expect(relErr(d, expected)).toBeLessThan(1e-10);
  });

  it('同一点は 0、極めて近い 2 点でも精度を保つ', () => {
    expect(greatCircleDistance({ lat: 35, lon: 139 }, { lat: 35, lon: 139 }, R)).toBe(0);
    const d = greatCircleDistance({ lat: 0, lon: 0 }, { lat: 0, lon: 1e-7 }, R);
    expect(relErr(d, 1e-7 * (Math.PI / 180) * R)).toBeLessThan(1e-6);
  });

  it('対蹠点は πR', () => {
    const d = greatCircleDistance({ lat: 35, lon: 139 }, { lat: -35, lon: -41 }, R);
    expect(relErr(d, Math.PI * R)).toBeLessThan(1e-9);
  });

  it('折れ線の総延長は各区間の和', () => {
    const pts = [
      { lat: 0, lon: 0 },
      { lat: 0, lon: 90 },
      { lat: 90, lon: 0 },
    ];
    expect(relErr(polylineLength(pts, R), Math.PI * R)).toBeLessThan(1e-12);
  });
});

describe('SPEC 7-4: 球面重心テスト', () => {
  it('経度 +170°〜+180° と −180°〜−170° にまたがる領域の重心は ±180° 付近', () => {
    const w = 360;
    const h = 180;
    const pixels: { x: number; y: number }[] = [];
    // 緯度 +20°〜−20° の帯、x=350..359（+170°〜+180°）と x=0..9（−180°〜−170°）
    for (let y = 70; y < 110; y++) {
      for (let x = 350; x < 360; x++) pixels.push({ x, y });
      for (let x = 0; x < 10; x++) pixels.push({ x, y });
    }
    const c = pixelSetCentroid(pixels, w, h);
    expect(c).not.toBeNull();
    expect(Math.abs(c!.lon)).toBeGreaterThan(179.999);
    expect(Math.abs(c!.lat)).toBeLessThan(1e-9);
    // 単純平均だと 0° 付近になってしまうことの確認
    const naive = pixels.reduce((s, p) => s + pixelToLatLon(p.x, p.y, w, h).lon, 0) / pixels.length;
    expect(Math.abs(naive)).toBeLessThan(1);
  });

  it('極を囲む領域の重心は極', () => {
    const w = 360;
    const h = 180;
    const pixels: { x: number; y: number }[] = [];
    for (let y = 0; y < 10; y++) for (let x = 0; x < w; x++) pixels.push({ x, y });
    const c = pixelSetCentroid(pixels, w, h)!;
    expect(c.lat).toBeCloseTo(90, 9);
  });

  it('面積で重み付けされる（高緯度側の行は軽い）', () => {
    const w = 360;
    const h = 180;
    // 北緯 60–70°（y=20..29）と北緯 0–10°（y=80..89）を同じピクセル数で
    const pixels: { x: number; y: number }[] = [];
    for (let y = 20; y < 30; y++) for (let x = 0; x < 10; x++) pixels.push({ x, y });
    for (let y = 80; y < 90; y++) for (let x = 0; x < 10; x++) pixels.push({ x, y });
    const c = pixelSetCentroid(pixels, w, h)!;
    expect(c.lat).toBeLessThan(35); // ピクセル数の単純平均なら 35° 付近
  });
});

describe('座標変換', () => {
  it('ピクセル中心と連続座標の往復', () => {
    const w = 4000;
    const h = 2000;
    const p = pixelToLatLon(0, 0, w, h);
    expect(p.lon).toBeCloseTo(-180 + 0.045, 9);
    expect(p.lat).toBeCloseTo(90 - 0.045, 9);
    const q = imageToLatLon(w, h, w, h);
    expect(q).toEqual({ lat: -90, lon: 180 });
    const { u, v } = latLonToImage({ lat: 35.68, lon: 139.76 }, w, h);
    const back = imageToLatLon(u, v, w, h);
    expect(back.lat).toBeCloseTo(35.68, 10);
    expect(back.lon).toBeCloseTo(139.76, 10);
  });

  it('表示形式', () => {
    expect(formatLatLon({ lat: 35.6812, lon: 139.7671 })).toBe('35.68°N, 139.77°E');
    expect(formatLatLon({ lat: -12.5, lon: -45.25 })).toBe('12.50°S, 45.25°W');
  });
});

describe('測地線補間と日付変更線での分割', () => {
  it('補間点はすべて大円上（端点からの中心角の和が一定）', () => {
    const a = { lat: 10, lon: 20 };
    const b = { lat: 60, lon: 120 };
    const pts = interpolateGreatCircle(a, b, 64);
    expect(pts).toHaveLength(65);
    const total = greatCircleDistance(a, b, 1);
    for (const p of pts) {
      const s = greatCircleDistance(a, p, 1) + greatCircleDistance(p, b, 1);
      expect(s).toBeCloseTo(total, 10);
    }
  });

  it('分割数は 32〜128 に収まる', () => {
    expect(interpolateGreatCircle({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toHaveLength(33);
    expect(interpolateGreatCircle({ lat: 0, lon: 0 }, { lat: 0, lon: 170 })).toHaveLength(129);
  });

  it('±180° をまたぐ区間でパスを分割し、地図端に補間点を入れる', () => {
    const paths = splitAtAntimeridian([
      { lat: 0, lon: 178 },
      { lat: 10, lon: -178 },
    ]);
    expect(paths).toHaveLength(2);
    expect(paths[0].at(-1)).toEqual({ lat: 5, lon: 180 });
    expect(paths[1][0]).toEqual({ lat: 5, lon: -180 });
  });

  it('日付変更線をまたぐ測地線は横断線にならない', () => {
    const paths = geodesicPolylinePaths([
      { lat: 40, lon: 150 },
      { lat: 40, lon: -150 },
    ]);
    expect(paths.length).toBe(2);
    for (const path of paths) {
      for (let i = 1; i < path.length; i++) {
        expect(Math.abs(path[i].lon - path[i - 1].lon)).toBeLessThan(10);
      }
    }
  });

  it('対蹠点でも NaN にならない', () => {
    const pts = interpolateGreatCircle({ lat: 0, lon: 0 }, { lat: 0, lon: 180 }, 32);
    for (const p of pts) {
      expect(Number.isFinite(p.lat) && Number.isFinite(p.lon)).toBe(true);
    }
  });
});
