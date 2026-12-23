/** 架空世界の上に置いた実在の国・大陸の輪郭を描く（2D 地図・図法ビュー・書き出しで共通） */

import { geoAzimuthalEqualArea, geoAzimuthalEquidistant, geoEquirectangular, geoOrthographic, geoPath, type GeoProjection } from 'd3-geo';
import type { MultiPolygon, Position } from 'geojson';
import { fitsPlanet, placeShape, shapeContains, type PlacedShape, type RealShape } from '../../lib/compare/shapes';
import { RAD2DEG } from '../../lib/geo/constants';
import type { LatLon, Vec3 } from '../../lib/geo/coords';
import { latLonToScreenProj, worldToView, type ProjectionFrame } from '../../lib/geo/projection';
import { useCompareStore } from '../../store/compareStore';
import { label } from './overlayDraw';

export interface CompareLayer {
  shape: RealShape;
  placed: PlacedShape;
  radiusKm: number;
  selected: boolean;
}

/** いま描く輪郭（データが読み込めていて、惑星に収まるものだけ） */
export function compareLayers(radiusKm: number): CompareLayer[] {
  const { placed, shapes, selectedUid } = useCompareStore.getState();
  if (!shapes) return [];
  return placed.flatMap((p) => {
    const shape = shapes.get(p.shapeId);
    return shape && fitsPlanet(shape, radiusKm) ? [{ shape, placed: p, radiusKm, selected: p.uid === selectedUid }] : [];
  });
}

/** その地点にある、いちばん手前の輪郭 */
export function hitCompareShape(radiusKm: number, at: LatLon): PlacedShape | null {
  const list = compareLayers(radiusKm);
  for (let i = list.length - 1; i >= 0; i--) if (shapeContains(list[i].shape, list[i].placed, radiusKm, at)) return list[i].placed;
  return null;
}

// 置いた場所は不変更新なので、参照ごとに球面上の頂点を覚えておく（視点を動かすだけなら計算し直さない）
const cache = new WeakMap<PlacedShape, { radiusKm: number; polys: Vec3[][][] }>();
function vectors(l: CompareLayer): Vec3[][][] {
  const c = cache.get(l.placed);
  if (c && c.radiusKm === l.radiusKm) return c.polys;
  const polys = placeShape(l.shape, l.placed, l.radiusKm);
  cache.set(l.placed, { radiusKm: l.radiusKm, polys });
  return polys;
}

const PROJ = { laea: geoAzimuthalEqualArea, aeqd: geoAzimuthalEquidistant, ortho: geoOrthographic } as const;

function draw(
  ctx: CanvasRenderingContext2D,
  layers: readonly CompareLayer[],
  projection: GeoProjection,
  toLonLat: (v: Vec3) => Position,
  centerOnScreen: (p: PlacedShape) => { x: number; y: number } | null,
  forExport: boolean,
): void {
  const path = geoPath(projection, ctx);
  ctx.save();
  ctx.setLineDash([]);
  ctx.lineJoin = 'round';
  for (const l of layers) {
    const coordinates = vectors(l).map((rings) =>
      rings.map((r) => {
        const out = r.map(toLonLat);
        out.push(out[0]);
        return out;
      }),
    );
    const geo: MultiPolygon = { type: 'MultiPolygon', coordinates };
    const sel = l.selected && !forExport;
    ctx.beginPath();
    path(geo);
    ctx.globalAlpha = sel ? 0.5 : 0.4;
    ctx.fillStyle = l.placed.color;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.lineWidth = sel ? 4 : 3;
    ctx.strokeStyle = sel ? '#ffffff' : 'rgba(15,23,42,0.7)';
    ctx.stroke();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = l.placed.color;
    ctx.stroke();
  }
  ctx.restore();
  for (const l of layers) {
    const c = centerOnScreen(l.placed);
    if (c) label(ctx, `${l.shape.name}  ${l.shape.areaKm2.toLocaleString('ja-JP')} km²`, c.x + 6, c.y, l.placed.color);
  }
}

/** 2D 地図（正距円筒）。ox, oy は地図の左上、w, h は地図全体の表示の大きさ（論理 px） */
export function drawCompareEquirect(
  ctx: CanvasRenderingContext2D,
  layers: readonly CompareLayer[],
  r: { ox: number; oy: number; w: number; h: number },
  forExport = false,
): void {
  if (layers.length === 0) return;
  const projection = geoEquirectangular()
    .scale(r.w / (2 * Math.PI))
    .translate([r.ox + r.w / 2, r.oy + r.h / 2])
    .precision(0.3);
  draw(
    ctx,
    layers,
    projection,
    ([x, y, z]) => [Math.atan2(y, x) * RAD2DEG, Math.atan2(z, Math.hypot(x, y)) * RAD2DEG],
    (p) => ({ x: r.ox + ((p.lon + 180) / 360) * r.w, y: r.oy + ((90 - p.lat) / 180) * r.h }),
    forExport,
  );
}

/** 図法ビュー。視点座標（中心が +z）に回してから、中心 (0, 0) の方位図法で描く */
export function drawCompareProjection(
  ctx: CanvasRenderingContext2D,
  layers: readonly CompareLayer[],
  f: ProjectionFrame,
  forExport = false,
): void {
  if (layers.length === 0) return;
  const projection = PROJ[f.kind]()
    .clipAngle(f.kind === 'ortho' ? 90 : 179.9)
    .scale(f.zoom)
    .translate([f.cx, f.cy])
    .precision(0.3);
  draw(
    ctx,
    layers,
    projection,
    (v) => {
      const [x, y, z] = worldToView(f.m, v);
      return [Math.atan2(x, z) * RAD2DEG, Math.atan2(y, Math.hypot(x, z)) * RAD2DEG];
    },
    (p) => latLonToScreenProj(f, p),
    forExport,
  );
}
