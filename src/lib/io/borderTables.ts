/**
 * 国別国境長リスト・世界全ペア国境長の CSV / Markdown。
 */

export interface BorderListRow {
  hex: string;
  /** 名前（未命名なら空） */
  name: string;
  lengthKm: number;
  /** 陸境シェア（%） */
  sharePct: number;
  segmentCount: number;
  rawKm?: number;
}

export interface BorderListMeta {
  subject: string;
  epsKm: number;
  radiusKm: number;
  polygonPoints: number;
}

export interface WorldBorderRow {
  aHex: string;
  aName: string;
  bHex: string;
  bName: string;
  lengthKm: number;
  rawKm: number;
  segmentCount: number;
}

function csvCell(s: string): string {
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function mdCell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function rangeText(points: number): string {
  return points > 0 ? `多角形（${points} 点）の内側` : '全体';
}

export function borderListToCSV(meta: BorderListMeta, rows: readonly BorderListRow[]): string {
  const head = [
    '対象',
    '隣接国',
    '色コード',
    '国境長(km)',
    '陸境シェア(%)',
    '区間数',
    'ピクセル辺のまま(km)',
    '計測スケールε(km)',
    '惑星半径(km)',
    '範囲',
  ];
  const lines = [head.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push(
      [
        meta.subject,
        r.name || r.hex,
        r.hex,
        r.lengthKm.toFixed(3),
        r.sharePct.toFixed(2),
        String(r.segmentCount),
        r.rawKm !== undefined ? r.rawKm.toFixed(3) : '',
        String(meta.epsKm),
        String(meta.radiusKm),
        rangeText(meta.polygonPoints),
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

export function borderListToMarkdown(meta: BorderListMeta, rows: readonly BorderListRow[]): string {
  const total = rows.reduce((s, r) => s + r.lengthKm, 0);
  const lines = [
    `**${mdCell(meta.subject)}** の国別国境長（ε = ${meta.epsKm} km、${rangeText(meta.polygonPoints)}）`,
    '',
    '| 隣接国 | 色コード | 国境長 (km) | 陸境シェア (%) | 区間数 |',
    '|---|---|--:|--:|--:|',
  ];
  for (const r of rows) {
    lines.push(`| ${mdCell(r.name || r.hex)} | ${r.hex} | ${r.lengthKm.toFixed(1)} | ${r.sharePct.toFixed(1)} | ${r.segmentCount} |`);
  }
  lines.push(`| **陸境合計（${rows.length} か国）** |  | **${total.toFixed(1)}** | **100.0** |  |`);
  return lines.join('\n') + '\n';
}

export function worldBordersToCSV(meta: { epsKm: number; radiusKm: number }, rows: readonly WorldBorderRow[]): string {
  const head = [
    '国A',
    '国A色コード',
    '国B',
    '国B色コード',
    '国境長(km)',
    '区間数',
    'ピクセル辺のまま(km)',
    '計測スケールε(km)',
    '惑星半径(km)',
  ];
  const lines = [head.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.aName || r.aHex,
        r.aHex,
        r.bName || r.bHex,
        r.bHex,
        r.lengthKm.toFixed(3),
        String(r.segmentCount),
        r.rawKm.toFixed(3),
        String(meta.epsKm),
        String(meta.radiusKm),
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}
