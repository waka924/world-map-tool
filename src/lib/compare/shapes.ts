/**
 * 「地球と比べる」で架空世界の上に置く、実在の大陸・国・島の輪郭（純関数）。
 *
 * 輪郭は、それぞれの中心から見た正積方位図法（LAEA）の平面座標（km、東 x・北 y）で持つ（scripts/generate_earth_shapes.py）。
 * 平面の距離 ρ を中心角 c = 2·asin(ρ / 2R) に直して球面へ戻すので、惑星の半径 R が地球と違っても、
 * どの緯度に置いても、面積は実際の値のまま変わらない。
 */

import { DEG2RAD } from '../geo/constants';
import { cross, dot, latLonToVec3, normalize, vec3ToLatLon, type LatLon, type Vec3 } from '../geo/coords';

export type ShapeKind = 'continent' | 'country' | 'island';

export interface RealShape {
  id: string;
  name: string;
  en: string;
  kind: ShapeKind;
  areaKm2: number;
  /** 多角形ごとの輪（外周は時計回り、続けて穴）。x, y を交互に並べた km */
  polygons: Float64Array[][];
  /** 中心から最も遠い点までの平面距離（km） */
  maxRho: number;
}

/** 地図に置いた輪郭 */
export interface PlacedShape {
  uid: string;
  shapeId: string;
  lat: number;
  lon: number;
  /** 時計回りの回転（度）。0 なら実物の北が、その地点の北を向く */
  bearing: number;
  color: string;
}

export const SHAPE_COLORS = ['#F97316', '#22C55E', '#E11D48', '#A855F7', '#EAB308', '#06B6D4'] as const;
export const MAX_PLACED = 30;

const KINDS: readonly ShapeKind[] = ['continent', 'country', 'island'];

/** shapes.json を読む（座標は前の点との差・unitKm 単位の整数） */
export function parseShapes(data: unknown): RealShape[] {
  const d = data as { unitKm?: unknown; shapes?: unknown } | null;
  if (!d || typeof d.unitKm !== 'number' || !Array.isArray(d.shapes)) throw new Error('輪郭データの形式が正しくありません。');
  const unit = d.unitKm;
  return (d.shapes as Record<string, unknown>[]).map((s) => {
    if (typeof s.id !== 'string' || typeof s.name !== 'string' || !KINDS.includes(s.kind as ShapeKind) || !Array.isArray(s.polygons))
      throw new Error('輪郭データに読めない項目があります。');
    let maxRho = 0;
    const polygons = (s.polygons as number[][][]).map((rings) =>
      rings.map((r) => {
        const out = new Float64Array(r.length);
        let x = 0;
        let y = 0;
        for (let i = 0; i < r.length; i += 2) {
          x += r[i];
          y += r[i + 1];
          out[i] = x * unit;
          out[i + 1] = y * unit;
          maxRho = Math.max(maxRho, Math.hypot(out[i], out[i + 1]));
        }
        return out;
      }),
    );
    return { id: s.id, name: s.name, en: String(s.en ?? ''), kind: s.kind as ShapeKind, areaKm2: Number(s.areaKm2), polygons, maxRho };
  });
}

/** その半径の惑星に収まるか（球面全体の面積より小さく広がりが対蹠点に届かない） */
export function fitsPlanet(shape: Pick<RealShape, 'maxRho'>, radiusKm: number): boolean {
  return shape.maxRho < 2 * radiusKm * 0.999;
}

interface Basis {
  c: Vec3;
  /** 輪郭の x 軸（bearing = 0 なら東）と y 軸（北） */
  ex: Vec3;
  ey: Vec3;
}

function basisOf(p: Pick<PlacedShape, 'lat' | 'lon' | 'bearing'>): Basis {
  const la = p.lat * DEG2RAD;
  const lo = p.lon * DEG2RAD;
  const b = p.bearing * DEG2RAD;
  const c = latLonToVec3(p);
  const e: Vec3 = [-Math.sin(lo), Math.cos(lo), 0];
  const n: Vec3 = [-Math.sin(la) * Math.cos(lo), -Math.sin(la) * Math.sin(lo), Math.cos(la)];
  const mix = (s: number, t: number): Vec3 => [e[0] * s + n[0] * t, e[1] * s + n[1] * t, e[2] * s + n[2] * t];
  return { c, ex: mix(Math.cos(b), -Math.sin(b)), ey: mix(Math.sin(b), Math.cos(b)) };
}

/** 置いた輪郭の頂点を球面上の単位ベクトルにする（多角形 → 輪 → 点） */
export function placeShape(shape: RealShape, p: Pick<PlacedShape, 'lat' | 'lon' | 'bearing'>, radiusKm: number): Vec3[][][] {
  const { c, ex, ey } = basisOf(p);
  return shape.polygons.map((rings) =>
    rings.map((r) => {
      const out: Vec3[] = [];
      for (let i = 0; i < r.length; i += 2) {
        // ρ = 2R·sin(c/2) → sin c / ρ = cos(c/2) / R、cos c = 1 − ρ²/2R²
        const q = (r[i] * r[i] + r[i + 1] * r[i + 1]) / (4 * radiusKm * radiusKm);
        const k = Math.sqrt(Math.max(0, 1 - q)) / radiusKm;
        const w = 1 - 2 * q;
        const x = r[i] * k;
        const y = r[i + 1] * k;
        out.push([c[0] * w + ex[0] * x + ey[0] * y, c[1] * w + ex[1] * x + ey[1] * y, c[2] * w + ex[2] * x + ey[2] * y]);
      }
      return out;
    }),
  );
}

/** 地点 at が置いた輪郭の内側か（平面座標に戻して偶奇判定） */
export function shapeContains(shape: RealShape, p: PlacedShape, radiusKm: number, at: LatLon): boolean {
  const { c, ex, ey } = basisOf(p);
  const v = latLonToVec3(at);
  const z = dot(v, c);
  if (z <= -1 + 1e-12) return false;
  const k = radiusKm * Math.sqrt(2 / (1 + z));
  const x = dot(v, ex) * k;
  const y = dot(v, ey) * k;
  if (Math.hypot(x, y) > shape.maxRho) return false;
  let inside = false;
  for (const rings of shape.polygons)
    for (const r of rings)
      for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
        if (r[i + 1] > y !== r[j + 1] > y && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) inside = !inside;
      }
  return inside;
}

/** つかんだ地点 from が to に来るように、中心を球面上で同じだけ動かす（輪郭の向きは変えない） */
export function moveCenter(center: LatLon, from: LatLon, to: LatLon): LatLon {
  const a = latLonToVec3(from);
  const b = latLonToVec3(to);
  const v = latLonToVec3(center);
  const ax = cross(a, b);
  const s = Math.hypot(ax[0], ax[1], ax[2]);
  if (s < 1e-12) return center;
  const u = normalize(ax);
  const cs = dot(a, b);
  const uv = cross(u, v);
  const d = dot(u, v) * (1 - cs);
  return vec3ToLatLon([v[0] * cs + uv[0] * s + u[0] * d, v[1] * cs + uv[1] * s + u[1] * d, v[2] * cs + uv[2] * s + u[2] * d]) ?? center;
}

/** 日本語名・英語名の部分一致で探す（空なら大陸 → 国 → 島の順ですべて） */
export function searchShapes(list: readonly RealShape[], query: string): RealShape[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...list];
  const rank = (s: RealShape) => (s.name.toLowerCase().startsWith(q) || s.en.toLowerCase().startsWith(q) ? 0 : 1);
  return list.filter((s) => s.name.toLowerCase().includes(q) || s.en.toLowerCase().includes(q)).sort((a, b) => rank(a) - rank(b));
}

const num = (v: unknown, lo: number, hi: number, d: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;

/** 保存データの検証（読めないものは捨てる） */
export function sanitizePlaced(v: unknown): PlacedShape[] {
  if (!Array.isArray(v)) return [];
  const out: PlacedShape[] = [];
  for (const x of v.slice(0, MAX_PLACED) as Record<string, unknown>[]) {
    if (!x || typeof x.uid !== 'string' || typeof x.shapeId !== 'string') continue;
    out.push({
      uid: x.uid,
      shapeId: x.shapeId,
      lat: num(x.lat, -90, 90, 0),
      lon: num(x.lon, -180, 180, 0),
      bearing: num(x.bearing, -180, 180, 0),
      color: typeof x.color === 'string' && /^#[0-9a-f]{6}$/i.test(x.color) ? x.color : SHAPE_COLORS[0],
    });
  }
  return out;
}
