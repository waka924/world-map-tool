import { describe, expect, it } from 'vitest';
import { EARTH_MEAN_RADIUS_KM } from '../geo/constants';
import { parsePalette } from '../io/paletteIO';
import { parseMeasurements } from '../io/measurementsIO';
import { hasDisplaySwitch, resolveDisplayVariants } from './displayVariants';
import {
  findPreset,
  isSafeAssetPath,
  listedPresets,
  parseManifest,
  parsePresetEntry,
  presetMeasureUrl,
  presetRadiusKm,
  type PresetEntry,
} from './manifest';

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

describe('測定用データ（裏）と表示用テクスチャ（表）の分離', () => {
  const earth = {
    id: 'earth',
    title: 'Earth',
    measureUrl: 'earth/earth_binary.png',
    displayVariants: [
      { id: 'binary', label: '二値', title: '二値画像', url: 'earth/earth_binary.png' },
      { id: 'satellite', label: '衛星', title: '衛星写真', url: 'earth/earth_satellite.webp' },
      { id: 'satellite_labeled', label: '衛星+国境', title: '衛星＋国境・ラベル', url: 'earth/earth_satellite_labeled.webp' },
    ],
    defaultVariant: 'binary',
    attribution: [{ text: 'NASA Visible Earth (Blue Marble)', url: 'https://visibleearth.nasa.gov/' }, { text: 'Natural Earth' }],
  };

  it('measureUrl だけでも読め、mapUrl に同じ値が入る（従来の処理はそのまま動く）', () => {
    const warnings: string[] = [];
    const e = parsePresetEntry(earth, (w) => warnings.push(w))!;
    expect(warnings).toEqual([]);
    expect(e.mapUrl).toBe('earth/earth_binary.png');
    expect(e.measureUrl).toBe('earth/earth_binary.png');
    expect(presetMeasureUrl(e)).toBe('earth/earth_binary.png');
    expect(e.displayVariants!.map((v) => [v.id, v.label, v.title])).toEqual([
      ['binary', '二値', '二値画像'],
      ['satellite', '衛星', '衛星写真'],
      ['satellite_labeled', '衛星+国境', '衛星＋国境・ラベル'],
    ]);
    expect(e.defaultVariant).toBe('binary');
    expect(e.attribution).toEqual([
      { text: 'NASA Visible Earth (Blue Marble)', url: 'https://visibleearth.nasa.gov/' },
      { text: 'Natural Earth' },
    ]);
    expect(hasDisplaySwitch(e)).toBe(true);
  });

  it('既存の架空世界プリセット（任意項目なし）には何も足さない', () => {
    const e = parsePresetEntry(ok)!;
    expect(e).toEqual({ id: 'sample', title: 'サンプル', mapUrl: 'sample/map.png' });
    expect(presetMeasureUrl(e)).toBe('sample/map.png');
    expect(hasDisplaySwitch(e)).toBe(false);
    expect(resolveDisplayVariants(e, 'https://x.example/maps/manifest.json')).toBeNull();
  });

  it('{ id: { label, url } } の形でも書いた順に読む', () => {
    const e = parsePresetEntry({
      ...ok,
      displayVariants: { a: { label: 'A', url: 'a.png' }, b: { label: 'B', title: 'ビー', url: 'b.webp' } },
      defaultVariant: 'b',
    })!;
    expect(e.displayVariants).toEqual([
      { id: 'a', label: 'A', title: 'A', url: 'a.png' },
      { id: 'b', label: 'B', title: 'ビー', url: 'b.webp' },
    ]);
    expect(e.defaultVariant).toBe('b');
  });

  it('不正な候補・出典は 1 件ずつ捨てて警告し、ほかは使う', () => {
    const warnings: string[] = [];
    const e = parsePresetEntry(
      {
        ...ok,
        measureUrl: 'javascript:x',
        displayVariants: [
          { id: 'ok', label: 'OK', url: 'ok.webp' },
          { id: 'ok', label: '重複', url: 'dup.webp' },
          { id: 'bad id', label: 'x', url: 'x.webp' },
          { id: 'nourl', label: 'x' },
          { id: 'evil', label: 'x', url: 'data:image/png;base64,xx' },
          'str',
        ],
        defaultVariant: 'missing',
        attribution: [{ text: 'A', url: 'javascript:alert(1)' }, { url: 'https://x' }, 'B'],
      },
      (w) => warnings.push(w),
    )!;
    expect(e.mapUrl).toBe('sample/map.png'); // measureUrl が不正なら mapUrl を使う
    expect(e.measureUrl).toBeUndefined();
    expect(e.displayVariants!.map((v) => v.id)).toEqual(['ok']);
    expect(e.defaultVariant).toBeUndefined();
    expect(e.attribution).toEqual([{ text: 'A' }, { text: 'B' }]);
    expect(hasDisplaySwitch(e)).toBe(false); // 1 つだけなら切替は出さない
    // measureUrl・候補 5 件・defaultVariant・出典の url・出典の text
    expect(warnings).toHaveLength(9);
  });

  it('measureUrl と mapUrl が違えば measureUrl を使って警告', () => {
    const warnings: string[] = [];
    const e = parsePresetEntry({ ...ok, measureUrl: 'm.png' }, (w) => warnings.push(w))!;
    expect(e.mapUrl).toBe('m.png');
    expect(warnings).toHaveLength(1);
  });

  it('候補の URL は manifest.json（BASE_URL 基準）から解決し、測定用 PNG と同じものは追加取得しない', () => {
    const e = parsePresetEntry(earth)! as PresetEntry;
    // GitHub Pages のサブパス配信
    const r = resolveDisplayVariants(e, 'https://user.github.io/world-map-tool/maps/manifest.json')!;
    expect(r.defaultId).toBe('binary');
    expect(r.variants.map((v) => [v.id, v.kind, v.url])).toEqual([
      ['binary', 'measure', 'https://user.github.io/world-map-tool/maps/earth/earth_binary.png'],
      ['satellite', 'image', 'https://user.github.io/world-map-tool/maps/earth/earth_satellite.webp'],
      ['satellite_labeled', 'image', 'https://user.github.io/world-map-tool/maps/earth/earth_satellite_labeled.webp'],
    ]);
    // 既定がなければ先頭
    const r2 = resolveDisplayVariants({ ...e, defaultVariant: undefined }, 'http://localhost:5173/maps/manifest.json')!;
    expect(r2.defaultId).toBe('binary');
    expect(r2.variants[1].url).toBe('http://localhost:5173/maps/earth/earth_satellite.webp');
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

  it('現実の地球（earth）が 3 つの表示と出典つきで登録されている', () => {
    const earth = findPreset(manifest, 'earth')!;
    expect(earth).not.toBeNull();
    expect(earth.listed).toBe(true);
    expect(presetMeasureUrl(earth)).toBe('earth/earth_binary.png');
    expect(earth.displayVariants!.map((v) => v.id)).toEqual(['binary', 'satellite', 'satellite_labeled']);
    expect(earth.displayVariants!.map((v) => v.label)).toEqual(['二値', '衛星', '衛星+国境']);
    expect(earth.defaultVariant).toBe('binary');
    expect(earth.attribution!.map((a) => a.text).join(' / ')).toBe('NASA Visible Earth (Blue Marble) / Natural Earth');
    const r = resolveDisplayVariants(earth, 'https://x.example/maps/manifest.json')!;
    expect(r.variants.map((v) => v.kind)).toEqual(['measure', 'image', 'image']);
    // 二値画像のパレット：海 1 色・陸 1 色
    const palette = parsePalette(raws[`${PREFIX}earth/palette.json`]);
    expect(
      Object.values(palette)
        .map((p) => p.role)
        .sort(),
    ).toEqual(['land', 'sea']);
    expect(palette['#2E6E9E']?.role).toBe('sea');
  });

  it('参照しているファイルがすべて public/maps/ にある', () => {
    for (const e of manifest.maps) {
      const variants = (e.displayVariants ?? []).map((v) => v.url);
      for (const p of [e.mapUrl, e.thumbnailUrl, e.paletteUrl, e.measurementsUrl, e.seaZonesUrl, ...variants]) {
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
