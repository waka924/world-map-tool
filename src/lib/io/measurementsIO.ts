import { normalizeHex } from '../color';
import { polylineLength } from '../geo/distance';
import type { LatLon } from '../geo/coords';
import { MEASURE_KIND_COLORS, newId, type MeasureKind, type Measurement } from '../model';

/**
 * measurements.json は GeoJSON 互換の FeatureCollection（LineString、座標は [経度, 緯度]）。
 * 各区間は大円で結ぶものとして扱う。
 */
export function serializeMeasurements(measurements: readonly Measurement[], radiusKm: number): string {
  const fc = {
    type: 'FeatureCollection',
    properties: { radiusKm, interpolation: 'great-circle' },
    features: measurements.map((m) => ({
      type: 'Feature',
      id: m.id,
      geometry: { type: 'LineString', coordinates: m.points.map((p) => [p.lon, p.lat]) },
      properties: {
        name: m.name,
        kind: m.kind,
        color: m.color,
        visible: m.visible,
        lengthKm: Number(polylineLength(m.points, radiusKm).toFixed(3)),
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
      },
    })),
  };
  return JSON.stringify(fc, null, 2) + '\n';
}

const KINDS: readonly MeasureKind[] = ['river', 'coast', 'route'];

function toPoints(coords: unknown): LatLon[] | null {
  if (!Array.isArray(coords)) return null;
  const pts: LatLon[] = [];
  for (const c of coords) {
    if (!Array.isArray(c) || c.length < 2) return null;
    const lon = Number(c[0]);
    const lat = Number(c[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    pts.push({ lat, lon });
  }
  return pts.length >= 2 ? pts : null;
}

/** GeoJSON FeatureCollection / Feature / Measurement 配列を読み込む */
export function parseMeasurements(text: string): Measurement[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('JSON として読み込めませんでした。');
  }
  const now = new Date().toISOString();
  const out: Measurement[] = [];

  const pushFrom = (points: LatLon[], props: Record<string, unknown>, id: unknown, suffix = '') => {
    const kind = KINDS.includes(props.kind as MeasureKind) ? (props.kind as MeasureKind) : 'route';
    out.push({
      id: (typeof id === 'string' || typeof id === 'number' ? String(id) : newId()) + suffix,
      name: typeof props.name === 'string' ? props.name : `計測 ${out.length + 1}`,
      kind,
      color: (typeof props.color === 'string' && normalizeHex(props.color)) || MEASURE_KIND_COLORS[kind],
      visible: props.visible !== false,
      points,
      createdAt: typeof props.createdAt === 'string' ? props.createdAt : now,
      updatedAt: typeof props.updatedAt === 'string' ? props.updatedAt : now,
    });
  };

  const handleFeature = (f: Record<string, unknown>) => {
    const g = f.geometry as Record<string, unknown> | null;
    const props = (f.properties as Record<string, unknown>) ?? {};
    if (!g) return;
    if (g.type === 'LineString') {
      const pts = toPoints(g.coordinates);
      if (pts) pushFrom(pts, props, f.id);
    } else if (g.type === 'MultiLineString' && Array.isArray(g.coordinates)) {
      g.coordinates.forEach((line, i) => {
        const pts = toPoints(line);
        if (pts) pushFrom(pts, props, f.id, `-${i + 1}`);
      });
    }
  };

  if (Array.isArray(data)) {
    // 独自形式（Measurement[]）
    for (const m of data as Record<string, unknown>[]) {
      if (!m || !Array.isArray(m.points)) continue;
      const pts = toPoints((m.points as LatLon[]).map((p) => [p.lon, p.lat]));
      if (pts) pushFrom(pts, m, m.id);
    }
  } else if (data && typeof data === 'object') {
    const d = data as Record<string, unknown>;
    if (d.type === 'FeatureCollection' && Array.isArray(d.features)) {
      for (const f of d.features) if (f && typeof f === 'object') handleFeature(f as Record<string, unknown>);
    } else if (d.type === 'Feature') {
      handleFeature(d);
    } else {
      throw new Error('GeoJSON（FeatureCollection / Feature）として読み込めませんでした。');
    }
  }
  return out;
}
