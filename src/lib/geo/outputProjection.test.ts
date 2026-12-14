import { describe, expect, it } from 'vitest';
import { centralAngleRad } from './distance';
import { DEG2RAD } from './constants';
import type { LatLon } from './coords';
import {
  equirectViewSpec,
  equirectWholeSpec,
  exportFileName,
  latLonToOutput,
  nativeKmPerPx,
  nativeProjectionSpec,
  OUTPUT_PROJECTIONS,
  outputToLatLon,
  projectionViewSpec,
  resolveOutputProjection,
  type EquirectView,
  type OutputProjection,
  type Size,
  type ViewSpec,
} from './outputProjection';
import { latLonToImage } from './coords';
import { PROJECTION_MARGIN_PX, projectionFrame, type ProjectionState } from './projection';

const WORLD = { w: 720, h: 360 };
const CENTER = { lat0: 60, lon0: 20, rot: 0, fov: 80 };
const SCREEN: Size = { w: 640, h: 480 };

/** 正距円筒で「同じ中心・同じ範囲」：中心を画面中央に、中心から短辺の半分までを fov 度にする */
function equirectViewAt(c: { lat0: number; lon0: number; fov: number }, scr: Size): EquirectView {
  const half = Math.min(scr.w, scr.h) / 2 - PROJECTION_MARGIN_PX;
  const scale = half / ((c.fov / 180) * WORLD.h);
  const { u, v } = latLonToImage({ lat: c.lat0, lon: c.lon0 }, WORLD.w, WORLD.h);
  return { scale, ox: scr.w / 2 - u * scale, oy: scr.h / 2 - v * scale };
}

/** 4 図法それぞれの書き出しの視点（同じ中心・同じ範囲） */
function specsFor(out: Size, ref: Size = SCREEN): Record<OutputProjection, ViewSpec> {
  const s = (kind: ProjectionState['kind']): ProjectionState => ({ kind, ...CENTER });
  return {
    equirect: equirectViewSpec(equirectViewAt(CENTER, ref), out, ref),
    laea: projectionViewSpec(s('laea'), out, ref),
    aeqd: projectionViewSpec(s('aeqd'), out, ref),
    ortho: projectionViewSpec(s('ortho'), out, ref),
  };
}

/** CPU で描く参照画像：出力の各画素が指す元画像の画素（経度 10°×緯度 10° のマスの番号、地図の外は -1） */
function renderCpu(spec: ViewSpec): Int32Array {
  const img = new Int32Array(spec.width * spec.height);
  for (let y = 0; y < spec.height; y++)
    for (let x = 0; x < spec.width; x++) {
      const p = outputToLatLon(spec, x + 0.5, y + 0.5, WORLD.w, WORLD.h);
      img[y * spec.width + x] = p ? Math.floor((p.lon + 180) / 10) + 36 * Math.floor((90 - p.lat) / 10) : -1;
    }
  return img;
}

const diffRatio = (a: Int32Array, b: Int32Array) => {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n / a.length;
};

describe('書き出す図法の決定', () => {
  it('図法ビューでは「現在の図法」がその図法、2D 地図や「正距円筒全体」では正距円筒', () => {
    expect(resolveOutputProjection('projection', 'laea', 'current')).toBe('laea');
    expect(resolveOutputProjection('projection', 'aeqd', 'current')).toBe('aeqd');
    expect(resolveOutputProjection('projection', 'ortho', 'current')).toBe('ortho');
    expect(resolveOutputProjection('projection', 'ortho', 'equirect')).toBe('equirect');
    expect(resolveOutputProjection('map', 'laea', 'current')).toBe('equirect');
    expect(resolveOutputProjection('map', 'ortho', 'equirect')).toBe('equirect');
  });
});

describe('同じ中心・範囲でも図法ごとに結果が変わる', () => {
  const out = { w: 1280, h: 960 };
  const specs = specsFor(out);

  it('中心はどの図法でも出力の中央に来る', () => {
    for (const k of OUTPUT_PROJECTIONS) {
      const c = latLonToOutput(specs[k], { lat: CENTER.lat0, lon: CENTER.lon0 }, WORLD.w, WORLD.h)!;
      expect(c.x).toBeCloseTo(out.w / 2, 6);
      expect(c.y).toBeCloseTo(out.h / 2, 6);
    }
  });

  it('高緯度の点の出力座標が 4 図法すべてで異なる', () => {
    const p: LatLon = { lat: 82, lon: 110 };
    const pts = OUTPUT_PROJECTIONS.map((k) => latLonToOutput(specs[k], p, WORLD.w, WORLD.h)!);
    for (const q of pts) expect(q).not.toBeNull();
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++) {
        const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
        expect(d, `${OUTPUT_PROJECTIONS[i]} と ${OUTPUT_PROJECTIONS[j]}`).toBeGreaterThan(5);
      }
    // 往復で同じ地点に戻る（GPU と同じ写像の CPU 版が一貫している）
    OUTPUT_PROJECTIONS.forEach((k, i) => {
      const back = outputToLatLon(specs[k], pts[i].x, pts[i].y, WORLD.w, WORLD.h)!;
      expect(centralAngleRad(back.lat * DEG2RAD, back.lon * DEG2RAD, p.lat * DEG2RAD, p.lon * DEG2RAD)).toBeLessThan(1e-9);
    });
  });

  it('出力画素（CPU で描いた参照画像）が 4 図法すべてで異なる', () => {
    const small = specsFor({ w: 160, h: 120 });
    const imgs = OUTPUT_PROJECTIONS.map((k) => renderCpu(small[k]));
    for (let i = 0; i < imgs.length; i++)
      for (let j = i + 1; j < imgs.length; j++)
        expect(diffRatio(imgs[i], imgs[j]), `${OUTPUT_PROJECTIONS[i]} と ${OUTPUT_PROJECTIONS[j]}`).toBeGreaterThan(0.05);
  });

  it('図法の枠（GPU に渡す種類・拡大率）も図法ごとに違い、回転行列（中心・回転）は同じ', () => {
    const l = specs.laea;
    const a = specs.aeqd;
    const o = specs.ortho;
    if (l.output === 'equirect' || a.output === 'equirect' || o.output === 'equirect') throw new Error('図法の視点のはず');
    expect(new Set([l.frame.kind, a.frame.kind, o.frame.kind]).size).toBe(3);
    expect(new Set([l.frame.zoom, a.frame.zoom, o.frame.zoom]).size).toBe(3);
    expect(Array.from(l.frame.m)).toEqual(Array.from(a.frame.m));
    expect(Array.from(l.frame.m)).toEqual(Array.from(o.frame.m));
  });
});

describe('画面と書き出しで同じ視点', () => {
  const s: ProjectionState = { kind: 'aeqd', ...CENTER, rot: 25 };

  it('画面（出力 = 画面サイズ）の枠は projectionFrame と一致する', () => {
    const scr = projectionViewSpec(s, SCREEN);
    const f = projectionFrame(s, SCREEN.w, SCREEN.h);
    expect(scr.k).toBe(1);
    expect(scr.frame.zoom).toBe(f.zoom);
    expect([scr.frame.cx, scr.frame.cy]).toEqual([f.cx, f.cy]);
    expect(Array.from(scr.frame.m)).toEqual(Array.from(f.m));
  });

  it('同じ縦横比で 2 倍の書き出しは、画面の位置をちょうど 2 倍にしたもの（図法・中心・回転・範囲がそろう）', () => {
    const scr = projectionViewSpec(s, SCREEN);
    const exp = projectionViewSpec(s, { w: SCREEN.w * 2, h: SCREEN.h * 2 }, SCREEN);
    expect(exp.k).toBe(2);
    for (const p of [
      { lat: 70, lon: -30 },
      { lat: 40, lon: 60 },
      { lat: 88, lon: 170 },
    ]) {
      const a = latLonToOutput(scr, p, WORLD.w, WORLD.h)!;
      const b = latLonToOutput(exp, p, WORLD.w, WORLD.h)!;
      expect(b.x).toBeCloseTo(a.x * 2, 6);
      expect(b.y).toBeCloseTo(a.y * 2, 6);
    }
  });

  it('正距円筒も、画面と同じ表示を中心をそろえて拡大する', () => {
    const v = equirectViewAt(CENTER, SCREEN);
    const scr = equirectViewSpec(v, SCREEN);
    expect(scr.view).toEqual(v);
    const exp = equirectViewSpec(v, { w: SCREEN.w * 3, h: SCREEN.h * 3 }, SCREEN);
    const p = { lat: 10, lon: 40 };
    const a = latLonToOutput(scr, p, WORLD.w, WORLD.h)!;
    const b = latLonToOutput(exp, p, WORLD.w, WORLD.h)!;
    expect(b.x).toBeCloseTo(a.x * 3, 6);
    expect(b.y).toBeCloseTo(a.y * 3, 6);
  });

  it('正距円筒全体は世界全体を出力に収める', () => {
    const w = equirectWholeSpec(WORLD.w, WORLD.h, { w: 1000, h: 1000 }, SCREEN);
    const nw = latLonToOutput(w, { lat: 90, lon: -180 }, WORLD.w, WORLD.h)!;
    const se = latLonToOutput(w, { lat: -90, lon: 180 }, WORLD.w, WORLD.h)!;
    expect(nw.x).toBeCloseTo(0, 6);
    expect(se.x).toBeCloseTo(1000, 6);
    expect(nw.y).toBeCloseTo(250, 6);
    expect(se.y).toBeCloseTo(750, 6);
  });
});

describe('図法の原寸書き出し（元画像の地上縮尺）', () => {
  const R = 6371;
  const H = 10000;
  for (const kind of ['laea', 'aeqd', 'ortho'] as const) {
    it(`${kind}: 中心の 1px が πR/H km、中心・回転は画面と同じ`, () => {
      const s: ProjectionState = { kind, lat0: -35, lon0: 140, rot: 10, fov: 12 };
      const spec = nativeProjectionSpec(s, H, SCREEN);
      expect(spec.frame.zoom).toBeCloseTo(H / Math.PI, 9);
      const c = outputToLatLon(spec, spec.frame.cx, spec.frame.cy, WORLD.w, WORLD.h)!;
      expect(c.lat).toBeCloseTo(s.lat0, 6);
      expect(c.lon).toBeCloseTo(s.lon0, 6);
      const q = outputToLatLon(spec, spec.frame.cx + 1, spec.frame.cy, WORLD.w, WORLD.h)!;
      const km = centralAngleRad(c.lat * DEG2RAD, c.lon * DEG2RAD, q.lat * DEG2RAD, q.lon * DEG2RAD) * R;
      expect(km / nativeKmPerPx(R, H)).toBeCloseTo(1, 4);
      // 出力の大きさは画面の範囲をこの縮尺に拡大したもの（縦横比は画面と同じ）
      expect(spec.width / spec.height).toBeCloseTo(SCREEN.w / SCREEN.h, 2);
      expect(Array.from(spec.frame.m)).toEqual(Array.from(projectionFrame(s, SCREEN.w, SCREEN.h).m));
    });
  }

  it('同じ中心・範囲でも図法が違えば大きさ（範囲を覆う画素数）が変わる', () => {
    const sizes = (['laea', 'aeqd', 'ortho'] as const).map((kind) => nativeProjectionSpec({ kind, ...CENTER }, H, SCREEN).width);
    expect(new Set(sizes).size).toBe(3);
  });
});

describe('書き出しファイル名の図法の印', () => {
  it('_equirect / _laea / _aeqd / _ortho を元の名前の直後に付ける', () => {
    const names = OUTPUT_PROJECTIONS.map((output) =>
      exportFileName({ baseName: 'world.png', output, selection: 'アルカ王国', width: 2048, height: 1024, stamp: '20261214-1200' }),
    );
    expect(names).toEqual([
      'world_equirect_アルカ王国_2048x1024_20261214-1200.png',
      'world_laea_アルカ王国_2048x1024_20261214-1200.png',
      'world_aeqd_アルカ王国_2048x1024_20261214-1200.png',
      'world_ortho_アルカ王国_2048x1024_20261214-1200.png',
    ]);
  });

  it('原寸・透過レイヤーも図法の印の後に種類を付け、使えない文字は置き換える', () => {
    expect(exportFileName({ baseName: 'my map', output: 'ortho', variant: 'native', width: 10, height: 20 })).toBe(
      'my-map_ortho_native_10x20.png',
    );
    expect(exportFileName({ baseName: 'a', output: 'laea', variant: 'maritime', selection: 'x/y:z', width: 1, height: 2 })).toBe(
      'a_laea_maritime_x-y-z_1x2.png',
    );
    expect(exportFileName({ baseName: '', output: 'equirect', variant: 'maritime', width: 3, height: 4 })).toBe(
      'map_equirect_maritime_3x4.png',
    );
  });
});
