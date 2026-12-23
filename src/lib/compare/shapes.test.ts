import { geoArea } from 'd3-geo';
import { describe, expect, it } from 'vitest';
import raw from '../../../public/maps/earth/shapes.json?raw';
import { EARTH_MEAN_RADIUS_KM } from '../geo/constants';
import { vec3ToLatLon } from '../geo/coords';
import { greatCircleDistance } from '../geo/distance';
import { fitsPlanet, moveCenter, parseShapes, placeShape, sanitizePlaced, searchShapes, shapeContains, type PlacedShape } from './shapes';

const shapes = parseShapes(JSON.parse(raw));
const byId = (id: string) => shapes.find((s) => s.id === id)!;
const at = (lat: number, lon: number, bearing = 0): PlacedShape => ({ uid: 'u', shapeId: 'x', lat, lon, bearing, color: '#ffffff' });

/** 置いた輪郭の球面上の面積（km²。d3-geo による独立した計算） */
function areaOf(id: string, p: PlacedShape, radius: number): number {
  const coordinates = placeShape(byId(id), p, radius).map((rings) =>
    rings.map((r) => {
      const c = r.map((v) => {
        const q = vec3ToLatLon(v)!;
        return [q.lon, q.lat];
      });
      return [...c, c[0]];
    }),
  );
  return geoArea({ type: 'MultiPolygon', coordinates }) * radius * radius;
}

describe('実在の国・大陸の輪郭', () => {
  it('大陸・国・島がそろっていて、面積が実際の値に近い', () => {
    expect(shapes.length).toBeGreaterThan(200);
    for (const [id, km2] of [
      ['jpn', 377_975],
      ['africa', 30_300_000],
      ['aus', 7_692_024],
      ['grl', 2_166_086],
      ['hokkaido', 77_984],
    ] as const)
      expect(Math.abs(byId(id).areaKm2 / km2 - 1), id).toBeLessThan(0.03);
  });

  it('どの緯度・向きに置いても、惑星の半径が違っても、面積が変わらない', () => {
    for (const id of ['jpn', 'africa', 'rus', 'antarctica'])
      for (const p of [at(0, 0), at(75, 170, 40), at(-90, 0, -120)])
        for (const r of [EARTH_MEAN_RADIUS_KM, 4500, 12000]) {
          expect(Math.abs(areaOf(id, p, r) / byId(id).areaKm2 - 1), `${id} ${p.lat} R=${r}`).toBeLessThan(0.005);
        }
  });

  it('元の場所に置くと元の地点が内側に入る（東京・札幌は日本、ソウルは外）', () => {
    const src = (JSON.parse(raw).shapes as { id: string; lat: number; lon: number }[]).find((s) => s.id === 'jpn')!;
    const p = at(src.lat, src.lon);
    const has = (lat: number, lon: number) => shapeContains(byId('jpn'), p, EARTH_MEAN_RADIUS_KM, { lat, lon });
    expect([has(35.7, 139.5), has(43.0, 141.4), has(37.57, 127.0), has(-36, -42)]).toEqual([true, true, false, false]);
  });

  it('つかんだ地点が動かした先に来て、中心までの距離は変わらない', () => {
    const c = { lat: 10, lon: 170 };
    const from = { lat: 12, lon: 175 };
    const to = { lat: 40, lon: -160 };
    const m = moveCenter(c, from, to);
    expect(greatCircleDistance(m, to, 1)).toBeCloseTo(greatCircleDistance(c, from, 1), 9);
    const same = moveCenter(from, from, to);
    expect(same.lat).toBeCloseTo(40, 9);
    expect(same.lon).toBeCloseTo(-160, 9);
  });

  it('小さすぎる惑星には収まらないと判定する', () => {
    expect(fitsPlanet(byId('africa'), EARTH_MEAN_RADIUS_KM)).toBe(true);
    expect(fitsPlanet(byId('africa'), 1500)).toBe(false);
  });

  it('日本語・英語で探せる', () => {
    expect(searchShapes(shapes, '日本')[0].id).toBe('jpn');
    expect(searchShapes(shapes, 'afri')[0].id).toBe('africa');
    expect(searchShapes(shapes, '').length).toBe(shapes.length);
  });

  it('保存データの不正な値は捨てる・直す', () => {
    expect(sanitizePlaced('x')).toEqual([]);
    expect(sanitizePlaced([{ uid: 'a', shapeId: 'jpn', lat: 999, lon: 'x', bearing: 10, color: 'red' }, null, { uid: 1 }])).toEqual([
      { uid: 'a', shapeId: 'jpn', lat: 90, lon: 0, bearing: 10, color: '#F97316' },
    ]);
  });
});
