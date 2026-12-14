import { describe, expect, it } from 'vitest';
import { nativeProjectionSpec, projectionViewSpec } from './outputProjection';
import { screenToLatLonProj, unproject, type ProjectionState } from './projection';
import {
  buildProjectionExportMeta,
  editedImageFit,
  kindOfMeta,
  metaRotation,
  metaSidecarName,
  parseProjectionExportMeta,
  projectionMetaLabel,
  type ProjectionExportMeta,
} from './projectionMeta';

const SCREEN = { w: 640, h: 480 };

function metaFor(s: ProjectionState, native = false): { meta: ProjectionExportMeta; spec: ReturnType<typeof projectionViewSpec> } {
  const spec = native ? nativeProjectionSpec(s, 10000, SCREEN) : projectionViewSpec(s, { w: 2000, h: 900 }, SCREEN);
  const meta = buildProjectionExportMeta({
    state: s,
    frame: spec.frame,
    width: spec.width,
    height: spec.height,
    sourceWidth: 20000,
    sourceHeight: 10000,
    createdAt: new Date('2026-12-14T12:00:00Z'),
    fileName: 'world_ortho_2000x900.png',
    sourceName: 'world.png',
    exportKind: native ? 'native' : 'highres',
  });
  return { meta, spec };
}

describe('復元用メタデータ（ProjectionExportMeta）', () => {
  it('画像の画素の中心 ⇔ 平面座標が、書き出しの枠と厳密に一致する（縦横比・原寸の位置ずれ込み）', () => {
    for (const native of [false, true])
      for (const kind of ['ortho', 'laea', 'aeqd'] as const) {
        const s: ProjectionState = { kind, lat0: 65, lon0: 120, rot: 35, fov: 50 };
        const { meta, spec } = metaFor(s, native);
        const { minX, maxX, minY, maxY } = meta.planeBounds;
        for (const [i, j] of [
          [0, 0],
          [meta.imageWidth - 1, 0],
          [17, meta.imageHeight - 1],
          [Math.floor(meta.imageWidth / 2), Math.floor(meta.imageHeight / 3)],
        ]) {
          const X = minX + ((i + 0.5) * (maxX - minX)) / meta.imageWidth;
          const Y = maxY - ((j + 0.5) * (maxY - minY)) / meta.imageHeight;
          const a = unproject(kindOfMeta(meta.projection), metaRotation(meta), X, Y);
          const b = screenToLatLonProj(spec.frame, i + 0.5, j + 0.5);
          expect(a === null).toBe(b === null);
          if (a && b) {
            expect(a.lat).toBeCloseTo(b.lat, 9);
            expect(a.lon).toBeCloseTo(b.lon, 9);
          }
        }
        expect(meta.imageWidth).toBe(spec.width);
        expect(meta.imageHeight).toBe(spec.height);
      }
  });

  it('ラベルは「北極 90.0°N, 0.0°E / 3D地球儀」の形', () => {
    expect(projectionMetaLabel({ projection: 'orthographic', centerLatDeg: 90, centerLonDeg: 0, rotationDeg: 0 })).toBe(
      '北極 90.0°N, 0.0°E / 3D地球儀',
    );
    expect(projectionMetaLabel({ projection: 'laea', centerLatDeg: 65, centerLonDeg: 120, rotationDeg: 35 })).toBe(
      '65.0°N, 120.0°E・回転 35.0° / LAEA',
    );
    expect(projectionMetaLabel({ projection: 'aeqd', centerLatDeg: -90, centerLonDeg: -45.25, rotationDeg: 0 })).toBe(
      '南極 90.0°S, 45.3°W / AEQD',
    );
  });

  it('JSON（.proj.json）に保存して読み込むと同じ値に戻る', () => {
    const { meta } = metaFor({ kind: 'aeqd', lat0: 20, lon0: 180, rot: 0, fov: 70 });
    const back = parseProjectionExportMeta(JSON.parse(JSON.stringify(meta)));
    expect('meta' in back && back.meta).toEqual(meta);
    expect(meta.projection).toBe('aeqd');
    expect(meta.format).toBe('fictional-map-tool/projection-export');
  });

  it('不正な JSON は理由つきで断る', () => {
    const { meta } = metaFor({ kind: 'laea', lat0: 0, lon0: 0, rot: 0, fov: 60 });
    const bad = (patch: Record<string, unknown>) => {
      const r = parseProjectionExportMeta({ ...meta, ...patch });
      return 'error' in r ? r.error : '';
    };
    expect(bad({ projection: 'mercator' })).toMatch(/projection/);
    expect(bad({ centerLatDeg: 'x' })).toMatch(/centerLatDeg/);
    expect(bad({ centerLatDeg: 95 })).toMatch(/-90〜90/);
    expect(bad({ planeBounds: { minX: 1, maxX: 0, minY: 0, maxY: 1 } })).toMatch(/min < max/);
    expect(bad({ imageWidth: 0 })).toMatch(/imageWidth/);
    expect(bad({ format: 'other' })).toMatch(/復元用メタデータ/);
    expect('error' in parseProjectionExportMeta(null)).toBe(true);
    // 'ortho' は orthographic として受け付ける
    const r = parseProjectionExportMeta({ ...meta, projection: 'ortho' });
    expect('meta' in r && r.meta.projection).toBe('orthographic');
  });

  it('サイドカーのファイル名と、編集済み画像の大きさの確認', () => {
    expect(metaSidecarName('world_ortho_2000x900_20261214.png')).toBe('world_ortho_2000x900_20261214.proj.json');
    const m = { imageWidth: 1000, imageHeight: 500 };
    expect(editedImageFit(m, 2000, 1000)).toMatchObject({ scaleX: 2, scaleY: 2, aspectMismatch: false });
    expect(editedImageFit(m, 3001, 1500).aspectMismatch).toBe(false); // 1 px の丸めは許す
    expect(editedImageFit(m, 1000, 520).aspectMismatch).toBe(true);
  });
});
