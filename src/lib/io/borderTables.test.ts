import { describe, expect, it } from 'vitest';
import { borderListToCSV, borderListToMarkdown, worldBordersToCSV } from './borderTables';

const meta = { subject: 'アルカ', epsKm: 10, radiusKm: 6371, polygonPoints: 0 };
const rows = [
  { hex: '#00FF00', name: 'ベルン', lengthKm: 1234.5678, sharePct: 75, segmentCount: 2, rawKm: 1500 },
  { hex: '#FFFF00', name: '', lengthKm: 411.5, sharePct: 25, segmentCount: 1 },
];

describe('国別国境長リストの書き出し', () => {
  it('CSV：隣接国名（なければ HEX）・国境長・シェア・区間数', () => {
    const csv = borderListToCSV(meta, rows).split('\r\n');
    expect(csv[0]).toBe('対象,隣接国,色コード,国境長(km),陸境シェア(%),区間数,ピクセル辺のまま(km),計測スケールε(km),惑星半径(km),範囲');
    expect(csv[1]).toBe('アルカ,ベルン,#00FF00,1234.568,75.00,2,1500.000,10,6371,全体');
    expect(csv[2]).toBe('アルカ,#FFFF00,#FFFF00,411.500,25.00,1,,10,6371,全体');
  });

  it('Markdown 表：見出し・各行・陸境合計', () => {
    const md = borderListToMarkdown({ ...meta, subject: 'A|B', polygonPoints: 4 }, rows).split('\n');
    expect(md[0]).toContain('A\\|B');
    expect(md[0]).toContain('多角形（4 点）');
    expect(md[2]).toBe('| 隣接国 | 色コード | 国境長 (km) | 陸境シェア (%) | 区間数 |');
    expect(md[4]).toBe('| ベルン | #00FF00 | 1234.6 | 75.0 | 2 |');
    expect(md[6]).toBe('| **陸境合計（2 か国）** |  | **1646.1** | **100.0** |  |');
  });

  it('世界全ペア CSV', () => {
    const csv = worldBordersToCSV({ epsKm: 5, radiusKm: 6371 }, [
      { aHex: '#00FF00', aName: 'ベルン', bHex: '#FF0000', bName: '', lengthKm: 10, rawKm: 12, segmentCount: 1 },
    ]).split('\r\n');
    expect(csv[0]).toBe('国A,国A色コード,国B,国B色コード,国境長(km),区間数,ピクセル辺のまま(km),計測スケールε(km),惑星半径(km)');
    expect(csv[1]).toBe('ベルン,#00FF00,#FF0000,#FF0000,10.000,1,12.000,5,6371');
  });
});
