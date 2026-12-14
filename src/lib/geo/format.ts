import type { LatLon } from './coords';

/** 緯度を "35.68°N" 形式に */
export function formatLat(lat: number, digits = 2): string {
  const hemi = lat > 0 ? 'N' : lat < 0 ? 'S' : '';
  return `${Math.abs(lat).toFixed(digits)}°${hemi}`;
}

/** 経度を "139.76°E" 形式に */
export function formatLon(lon: number, digits = 2): string {
  const hemi = lon > 0 ? 'E' : lon < 0 ? 'W' : '';
  return `${Math.abs(lon).toFixed(digits)}°${hemi}`;
}

/** "35.68°N, 139.76°E" */
export function formatLatLon(p: LatLon, digits = 2): string {
  return `${formatLat(p.lat, digits)}, ${formatLon(p.lon, digits)}`;
}
