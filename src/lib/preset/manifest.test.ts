import { describe, expect, it } from 'vitest';
import { EARTH_MEAN_RADIUS_KM } from '../geo/constants';
import { parsePalette } from '../io/paletteIO';
import { parseMeasurements } from '../io/measurementsIO';
import { findPreset, isSafeAssetPath, listedPresets, parseManifest, parsePresetEntry, presetRadiusKm } from './manifest';

const ok = { id: 'sample', title: 'サンプル', mapUrl: 'sample/map.png' };

describe('manifest.json の検証', () => {
  it('正しい項目はそのまま通り、任意項目も読む', () => {
    const m = parseManifest({
      version: 1,
      maps: [
        {
          ...ok,
          description: ' 説明 ',
          author: '作者',
          license: 'CC0',
          planetRadiusKm: 3389.5,
          thumbnailUrl: 'sample/thumb.png',
          paletteUrl: 'sample/palette.json',
          measurementsUrl: 'sample/measurements.json',
          seaZonesUrl: 'sample/zones.png',
          defaultView: { mode: 'projection', projection: 'ortho', lat: 30, lon: 135, fov: 60, zoom: 2 },
        },
      ],
    });
    expect(m.warnings).toEqual([]);
    expect(m.maps).toHaveLength(1);
    const e = m.maps[0];
    expect(e.description).toBe('説明');
    expect(e.planetRadiusKm).toBe(3389.5);
    expect(e.defaultView).toEqual({ mode: 'projection', projection: 'ortho', lat: 30, lon: 135, fov: 60, zoom: 2 });
    expect(presetRadiusKm(e)).toBe(3389.5);
    expect(findPreset(m, 'sample')).toBe(e);
    expect(findPreset(m, 'other')).toBeNull();
  });

  it('惑星半径を省略したら地球の平均半径', () => {
    const e = parsePresetEntry(ok)!;
    expect(e.planetRadiusKm).toBeUndefined();
    expect(presetRadiusKm(e)).toBe(EARTH_MEAN_RADIUS_KM);
  });

  it('maps の配列だけを置いた形も読める', () => {
    expect(parseManifest([ok]).maps).toHaveLength(1);
  });

  it('形そのものが違えば例外', () => {
    expect(() => parseManifest(null)).toThrow();
    expect(() => parseManifest({ maps: {} })).toThrow();
    expect(() => parseManifest('maps')).toThrow();
  });

  it('必須項目がない・ID が不正な項目は読み飛ばし、理由を残す（ほかの項目は使える）', () => {
    const m = parseManifest({
      maps: [
        ok,
        { title: 'id なし', mapUrl: 'a.png' },
        { id: 'no title', title: 'x', mapUrl: 'a.png' },
        { id: 'notitle', mapUrl: 'a.png' },
        { id: 'nomap', title: '画像なし' },
        { id: 'badmap', title: 'x', mapUrl: 'javascript:alert(1)' },
        'string',
        { ...ok, title: '重複' },
      ],
    });
    expect(m.maps.map((e) => e.id)).toEqual(['sample']);
    expect(m.maps[0].title).toBe('サンプル');
    expect(m.warnings).toHaveLength(7);
    expect(m.warnings.join('\n')).toMatch(/重複/);
  });

  it('任意項目の不正な値は無視して警告（項目自体は使う）', () => {
    const warnings: string[] = [];
    const e = parsePresetEntry(
      {
        ...ok,
        planetRadiusKm: -1,
        paletteUrl: 'data:application/json,{}',
        measurementsUrl: '//evil.example/m.json',
        defaultView: { mode: '3d', projection: 'mercator', lat: 120, lon: 200, fov: 0, zoom: 0.5 },
      },
      (w) => warnings.push(w),
    )!;
    expect(e).not.toBeNull();
    expect(e.planetRadiusKm).toBeUndefined();
    expect(e.paletteUrl).toBeUndefined();
    expect(e.measurementsUrl).toBeUndefined();
    // 経度 200° は -160° に直す。ほかの不正な値は捨てる
    expect(e.defaultView).toEqual({ lon: -160 });
    expect(warnings.length).toBe(8);
  });

  it('一覧に出すのは listed: true の項目だけ（省略・false は共有リンク専用）', () => {
    const m = parseManifest([
      { ...ok, id: 'a' },
      { ...ok, id: 'b', listed: true },
      { ...ok, id: 'c', listed: false },
      { ...ok, id: 'd', listed: 'yes' },
    ]);
    expect(m.maps.map((e) => e.id)).toEqual(['a', 'b', 'c', 'd']); // どれも ?map= では開ける
    expect(listedPresets(m.maps).map((e) => e.id)).toEqual(['b']);
    expect(m.maps.find((e) => e.id === 'a')!.listed).toBeUndefined();
    expect(m.warnings).toHaveLength(1);
    expect(m.warnings[0]).toContain('listed');
    expect(findPreset(m, 'a')).not.toBeNull();
  });

  it('取得してよいパス：相対パスと http(s) だけ', () => {
    for (const p of ['a.png', './a/b.png', '../x.json', '地図/世界.png', 'https://cdn.example.com/a.png', 'http://localhost:8080/a.png']) {
      expect(isSafeAssetPath(p), p).toBe(true);
    }
    for (const p of [
      '',
      '   ',
      'javascript:alert(1)',
      'data:image/png;base64,xx',
      'file:///c:/a.png',
      '//evil.example/a.png',
      'a\\b.png',
      'a\nb',
      1,
      null,
    ]) {
      expect(isSafeAssetPath(p), String(p)).toBe(false);
    }
  });
});

// 同梱のプリセット一覧（public/maps/）の検証：登録内容が正しく、参照しているファイルが実在する
const files = import.meta.glob('../../../public/maps/**/*', { query: '?url', import: 'default', eager: true });
const raws = import.meta.glob('../../../public/maps/**/*.json', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;
const PREFIX = '../../../public/maps/';

describe('同梱の public/maps/manifest.json', () => {
  const manifest = parseManifest(JSON.parse(raws[`${PREFIX}manifest.json`]));

  it('警告なしで読め、サンプルが登録されている', () => {
    expect(manifest.warnings).toEqual([]);
    const sample = findPreset(manifest, 'sample');
    expect(sample).not.toBeNull();
    expect(sample!.author).toBeTruthy();
    expect(sample!.license).toBeTruthy();
    expect(listedPresets(manifest.maps).map((e) => e.id)).toContain('sample');
  });

  it('参照しているファイルがすべて public/maps/ にある', () => {
    for (const e of manifest.maps) {
      for (const p of [e.mapUrl, e.thumbnailUrl, e.paletteUrl, e.measurementsUrl, e.seaZonesUrl]) {
        if (!p || /^https?:/.test(p)) continue;
        const path = new URL(p, 'https://x.example/maps/manifest.json').pathname.replace(/^\/maps\//, '');
        expect(Object.keys(files), `${e.id}: ${p}`).toContain(`${PREFIX}${decodeURIComponent(path)}`);
      }
    }
  });

  it('サンプルの palette.json・measurements.json がアプリの形式で読める', () => {
    const palette = parsePalette(raws[`${PREFIX}sample/palette.json`]);
    expect(Object.keys(palette).length).toBeGreaterThanOrEqual(15);
    expect(Object.values(palette).filter((e) => e.role === 'sea')).toHaveLength(1);
    expect(Object.values(palette).filter((e) => e.role === 'lake')).toHaveLength(1);
    const ms = parseMeasurements(raws[`${PREFIX}sample/measurements.json`]);
    expect(ms.length).toBeGreaterThanOrEqual(1);
  });
});
