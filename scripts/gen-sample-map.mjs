// サンプルプリセット（public/maps/sample/）の PNG・palette.json・measurements.json と、OGP 画像（public/og-image.png）を作り直す。
//   node scripts/gen-sample-map.mjs
// 地図の形は src/lib/sample/sampleMap.ts（テスト済みの純関数）で決まる。Node 22.18 以降（.ts をそのまま読める版）で実行する。
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { encode } from 'fast-png';
import { renderSampleRgba, SAMPLE_COLORS, SAMPLE_HEIGHT, SAMPLE_WIDTH } from '../src/lib/sample/sampleMap.ts';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(root, 'public', 'maps', 'sample');
mkdirSync(out, { recursive: true });

// 1. ベタ塗りの PNG（RGB、アンチエイリアスなし）
const rgba = renderSampleRgba(SAMPLE_WIDTH, SAMPLE_HEIGHT);
const rgb = new Uint8Array(SAMPLE_WIDTH * SAMPLE_HEIGHT * 3);
for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
  rgb[j] = rgba[i];
  rgb[j + 1] = rgba[i + 1];
  rgb[j + 2] = rgba[i + 2];
}
const png = encode({ width: SAMPLE_WIDTH, height: SAMPLE_HEIGHT, data: rgb, channels: 3, depth: 8 }, { zlib: { level: 9 } });
writeFileSync(path.join(out, 'sample-world.png'), png);

// 2. palette.json（色コード → 名前・役割）
const palette = {};
for (const c of [...SAMPLE_COLORS].sort((a, b) => a.hex.localeCompare(b.hex))) {
  palette[c.hex] = { name: c.name, category: c.role === 'land' ? '国' : '', role: c.role, note: c.note };
}
writeFileSync(path.join(out, 'palette.json'), JSON.stringify(palette, null, 2) + '\n');

// 3. measurements.json（計測の例：川と航路。GeoJSON の座標は [経度, 緯度]）
const line = (id, name, kind, coords) => ({
  type: 'Feature',
  id,
  geometry: { type: 'LineString', coordinates: coords },
  properties: { name, kind, visible: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
});
const measurements = {
  type: 'FeatureCollection',
  properties: { radiusKm: 6371.0088, interpolation: 'great-circle' },
  features: [
    line('sample-river', 'ミラ川（大鏡湖へ注ぐ）', 'river', [
      [-74, 47],
      [-69, 44.5],
      [-64, 42],
      [-60, 39.5],
      [-56, 37],
    ]),
    line('sample-route', '東方航路（ベルン → ハルモニア）', 'route', [
      [-12, 38],
      [10, 30],
      [40, 22],
      [70, 18],
      [88, 24],
    ]),
  ],
};
writeFileSync(path.join(out, 'measurements.json'), JSON.stringify(measurements, null, 2) + '\n');

// 4. OGP 画像（1200×630。サンプル世界を 1200×600 で描き、上下を海の色で埋める）
{
  const W = 1200;
  const H = 630;
  const MAP_H = 600;
  const top = (H - MAP_H) / 2;
  const src = renderSampleRgba(W, MAP_H);
  const ocean = SAMPLE_COLORS[0].hex;
  const [or, og, ob] = [1, 3, 5].map((i) => parseInt(ocean.slice(i, i + 2), 16));
  const og3 = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const j = (y * W + x) * 3;
      const sy = y - top;
      if (sy < 0 || sy >= MAP_H) {
        og3[j] = or;
        og3[j + 1] = og;
        og3[j + 2] = ob;
      } else {
        const i = (sy * W + x) * 4;
        og3[j] = src[i];
        og3[j + 1] = src[i + 1];
        og3[j + 2] = src[i + 2];
      }
    }
  }
  const ogPng = encode({ width: W, height: H, data: og3, channels: 3, depth: 8 }, { zlib: { level: 9 } });
  writeFileSync(path.join(root, 'public', 'og-image.png'), ogPng);
  console.log(`ok: public/og-image.png (${ogPng.byteLength.toLocaleString()} bytes)`);
}

console.log(`ok: ${path.relative(root, out)} (${png.byteLength.toLocaleString()} bytes PNG)`);
