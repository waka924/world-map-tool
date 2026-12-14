import { boundaryToCSV } from './boundaryCsv';
import { parseWaters, serializeWaters } from './watersIO';
import { describe, expect, it } from 'vitest';
import { computeColorStats } from '../analysis/colorStats';
import { autoSeaCandidate, summarize } from '../analysis/summary';
import { EARTH_MEAN_RADIUS_KM as R } from '../geo/constants';
import type { Measurement, Palette } from '../model';
import { parseMeasurements, serializeMeasurements } from './measurementsIO';
import { parsePalette, serializePalette } from './paletteIO';
import { toCSV, toMarkdown, toTSV } from './tableExport';

function sampleStats() {
  // 4×2: 海(#0000FF) 4px / 国A(#FF0000) 2px / 国B(#00FF00) 1px / 透過 1px
  const px = [
    [0, 0, 255, 255],
    [0, 0, 255, 255],
    [255, 0, 0, 255],
    [255, 0, 0, 255],
    [0, 0, 255, 255],
    [0, 0, 255, 255],
    [0, 255, 0, 255],
    [0, 0, 0, 0],
  ];
  return computeColorStats(new Uint8Array(px.flat()), 4, 2);
}

describe('面積サマリー（除外設定と有効領土比）', () => {
  it('除外色は有効領土比の分母から外れ、残りの合計が 100%', () => {
    const palette: Palette = {
      '#0000FF': { name: '海', category: '', role: 'sea', note: '' },
      '#FF0000': { name: '国A, "本土"', category: '大陸', role: 'land', note: '改行\nあり' },
    };
    const s = summarize(sampleStats(), palette, R);
    expect(s.transparentCount).toBe(1);
    const sea = s.rows.find((r) => r.hex === '#0000FF')!;
    expect(sea.effectivePct).toBeNull();
    const sum = s.rows.filter((r) => !r.excluded).reduce((t, r) => t + r.effectivePct!, 0);
    expect(sum).toBeCloseTo(100, 10);
    expect(s.effectiveAreaKm2).toBeCloseTo(s.opaqueAreaKm2 - sea.areaKm2, 6);
    const worldSum = s.rows.reduce((t, r) => t + r.worldPct, 0);
    expect(worldSum).toBeCloseTo((s.opaqueAreaKm2 / s.worldAreaKm2) * 100, 10);
  });

  it('海・湖・その他除外はすべて有効領土から外れ、役割別に集計される', () => {
    const palette: Palette = {
      '#0000FF': { name: '海', category: '', role: 'sea', note: '' },
      '#00FF00': { name: '未所属地', category: '', role: 'excluded', note: '' },
    };
    const s = summarize(sampleStats(), palette, R);
    const area = (hex: string) => s.rows.find((r) => r.hex === hex)!.areaKm2;
    expect(s.seaAreaKm2).toBeCloseTo(area('#0000FF'), 6);
    expect(s.otherExcludedAreaKm2).toBeCloseTo(area('#00FF00'), 6);
    expect(s.lakeAreaKm2).toBe(0);
    expect(s.effectiveAreaKm2).toBeCloseTo(area('#FF0000'), 6);
    expect(s.rows.find((r) => r.hex === '#FF0000')!.effectivePct).toBeCloseTo(100, 10);
  });

  it('惑星半径を変えると面積は R² 倍、比率は不変', () => {
    const stats = sampleStats();
    const a = summarize(stats, {}, 1000);
    const b = summarize(stats, {}, 2000);
    expect(b.rows[0].areaKm2 / a.rows[0].areaKm2).toBeCloseTo(4, 12);
    expect(b.rows[0].worldPct).toBeCloseTo(a.rows[0].worldPct, 12);
  });
});

describe('集計テーブルの書き出し', () => {
  const palette: Palette = {
    '#0000FF': { name: '海', category: '', role: 'sea', note: '' },
    '#FF0000': { name: '国A, "本土"', category: '大陸', role: 'land', note: '改行\nあり' },
  };
  const rows = summarize(sampleStats(), palette, R).rows;

  it('CSV はカンマ・引用符・改行をエスケープする', () => {
    const csv = toCSV(rows, { includeExcluded: true });
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('色コード,名前,グループ,ピクセル数,面積(km²),世界比(%),有効領土比(%),役割,メモ');
    expect(csv).toContain('"国A, ""本土"""');
    expect(csv).toContain('"改行\nあり"');
  });

  it('除外色を出力しないオプション', () => {
    expect(toCSV(rows, { includeExcluded: false })).not.toContain('#0000FF');
    expect(toTSV(rows, { includeExcluded: true })).toContain('#0000FF');
  });

  it('TSV はセル内のタブ・改行を空白にする', () => {
    const tsv = toTSV(rows, { includeExcluded: true });
    // 末尾の空セル（タブ）を消さないよう trim() は使わない
    const lines = tsv.replace(/\n$/, '').split('\n');
    expect(lines).toHaveLength(rows.length + 1);
    for (const l of lines) expect(l.split('\t')).toHaveLength(9);
  });

  it('Markdown テーブル', () => {
    const md = toMarkdown(rows, { includeExcluded: true });
    const lines = md.trim().split('\n');
    expect(lines[1]).toMatch(/^\| --- \|/);
    expect(lines).toHaveLength(rows.length + 2);
    expect(md).toContain('`#FF0000`');
  });
});

describe('palette.json', () => {
  it('書き出し→読み込みで往復し、色コードは正規化される', () => {
    const palette: Palette = {
      '#ABCDEF': { name: 'ガーディラーン管区', category: '管区', role: 'land', note: 'メモ' },
      '#0000FF': { name: '海', category: '', role: 'sea', note: '' },
      '#111111': { name: '', category: '', role: 'land', note: '' }, // 空エントリは出力しない
    };
    const text = serializePalette(palette);
    const parsed = parsePalette(text);
    expect(parsed).toEqual({ '#ABCDEF': palette['#ABCDEF'], '#0000FF': palette['#0000FF'] });
    expect(parsePalette('{"abc": {"name": "x"}, "#zzzzzz": {}}')).toEqual({
      '#AABBCC': { name: 'x', category: '', role: 'land', note: '' },
    });
  });

  it('旧形式の isExcluded を role に読み替える（true → sea、false → land）', () => {
    const old = JSON.stringify({
      '#0000FF': { name: '海', category: '', isExcluded: true, note: '' },
      '#FF0000': { name: '国A', category: '', isExcluded: false, note: '' },
      '#123456': { name: '湖', role: 'lake', isExcluded: true },
    });
    const p = parsePalette(old);
    expect(p['#0000FF'].role).toBe('sea');
    expect(p['#FF0000'].role).toBe('land');
    // role があればそちらを優先
    expect(p['#123456'].role).toBe('lake');
    // 書き出しは role だけ
    expect(serializePalette(p)).not.toContain('isExcluded');
  });

  it('不正な JSON はエラー', () => {
    expect(() => parsePalette('not json')).toThrow();
    expect(() => parsePalette('[1,2]')).toThrow();
  });
});

describe('初回読み込み時の海の自動判定', () => {
  it('最大面積の色だけを候補にし、すでに役割が付いていれば何もしない', () => {
    // 透過なしの 4×2：海 5px / 国A 2px / 国B 1px
    const px = [
      0, 0, 255, 255, 0, 0, 255, 255, 255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 255, 0, 255, 0, 0, 255, 255,
    ];
    const stats = computeColorStats(new Uint8Array(px), 4, 2);
    expect(autoSeaCandidate(stats, {})).toBe(0x0000ff);
    // 他の色に海・湖・除外が付いていれば自動判定しない
    expect(autoSeaCandidate(stats, { '#00FF00': { name: '', category: '', role: 'lake', note: '' } })).toBeNull();
    // 最大の色がすでにパレットにあれば（ユーザーが領土と決めた可能性）変えない
    expect(autoSeaCandidate(stats, { '#0000FF': { name: '大陸', category: '', role: 'land', note: '' } })).toBeNull();
  });

  it('透過の多い画像（透過管区マップ）では自動判定しない', () => {
    const px = new Uint8Array(4 * 2 * 4); // 全部透過
    px.set([255, 0, 0, 255], 0);
    px.set([0, 255, 0, 255], 4);
    expect(autoSeaCandidate(computeColorStats(px, 4, 2), {})).toBeNull();
  });
});

describe('measurements.json（GeoJSON 互換）', () => {
  const m: Measurement = {
    id: 'm1',
    name: 'ナーム川',
    kind: 'river',
    color: '#38BDF8',
    visible: true,
    points: [
      { lat: 10, lon: 170 },
      { lat: 12, lon: -175 },
      { lat: 15, lon: -170 },
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  };

  it('書き出し→読み込みで往復する', () => {
    const text = serializeMeasurements([m], R);
    const fc = JSON.parse(text);
    expect(fc.type).toBe('FeatureCollection');
    expect(fc.features[0].geometry.coordinates[0]).toEqual([170, 10]);
    expect(fc.features[0].properties.lengthKm).toBeGreaterThan(0);
    expect(parseMeasurements(text)).toEqual([m]);
  });

  it('MultiLineString や不正な座標を扱える', () => {
    const text = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'MultiLineString',
            coordinates: [
              [
                [0, 0],
                [10, 10],
              ],
              [
                [20, 0],
                [30, 5],
              ],
            ],
          },
          properties: { name: '航路', kind: 'route' },
        },
        {
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [0, 100],
              [1, 1],
            ],
          },
          properties: {},
        },
      ],
    });
    const out = parseMeasurements(text);
    expect(out).toHaveLength(2);
    expect(out[0].points[1]).toEqual({ lat: 10, lon: 10 });
    expect(out[0].kind).toBe('route');
  });
});

describe('海岸線の CSV・海域／水域の JSON', () => {
  it('CSV：引用符・改行のエスケープ、割合、ε・範囲の列', () => {
    const csv = boundaryToCSV({ subject: '国A, "本土"', epsKm: 10, radiusKm: 6371, polygonPoints: 4 }, [
      { cat: 'coast', partner: '外洋', region: '西海', lengthKm: 300, rawKm: 350 },
      { cat: 'border', partner: '国B', region: '', lengthKm: 100 },
    ]);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('対象,種別,相手,海域区分,長さ(km),割合(%),ピクセル辺のまま(km),計測スケールε(km),惑星半径(km),範囲');
    expect(lines[1]).toBe('"国A, ""本土""",海岸線,外洋,西海,300.000,75.00,350.000,10,6371,多角形（4 点）の内側');
    expect(lines[2]).toBe('"国A, ""本土""",国境,国B,,100.000,25.00,,10,6371,多角形（4 点）の内側');
  });

  it('waters.json：往復で一致し、不正なキーは捨てる', () => {
    const text = serializeWaters({ '#ff0000': { name: '西海', note: '' } }, { '1024x512:260,200': { name: '鏡湖', kind: 'lake' } });
    const back = parseWaters(text);
    expect(back.regions).toEqual({ '#FF0000': { name: '西海', note: '' } });
    expect(back.waterBodies).toEqual({ '1024x512:260,200': { name: '鏡湖', kind: 'lake' } });
    const dirty = parseWaters(
      JSON.stringify({
        format: 'fictional-map-tool/waters',
        regions: { nothex: { name: 'x' } },
        waterBodies: { bad: { name: 'y' }, '2x1:0,0': { name: 'z', kind: 'river' } },
      }),
    );
    expect(dirty.regions).toEqual({});
    expect(dirty.waterBodies).toEqual({ '2x1:0,0': { name: 'z' } });
    expect(() => parseWaters('{"format":"other"}')).toThrow();
  });
});
