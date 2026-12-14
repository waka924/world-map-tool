/**
 * 海岸線・湖岸線・国境の計測結果の CSV（Excel で開けるよう CRLF・必要な箇所だけ引用符）。
 */

import type { BoundaryCategory } from '../coast/boundary';
import { CATEGORY_LABELS } from '../coast/categories';

export interface BoundaryCsvRow {
  cat: BoundaryCategory;
  /** 相手（隣国・水域・国） */
  partner: string;
  /** 海域区分（なければ空） */
  region: string;
  lengthKm: number;
  /** ピクセル辺のままの長さ（任意） */
  rawKm?: number;
}

export interface BoundaryCsvMeta {
  subject: string;
  epsKm: number;
  radiusKm: number;
  /** 範囲指定の頂点数（全体なら 0） */
  polygonPoints: number;
}

function cell(s: string): string {
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function num(n: number, digits: number): string {
  return Number.isFinite(n) ? n.toFixed(digits) : '';
}

export function boundaryToCSV(meta: BoundaryCsvMeta, rows: readonly BoundaryCsvRow[]): string {
  const hasRaw = rows.some((r) => r.rawKm !== undefined);
  const head = ['対象', '種別', '相手', '海域区分', '長さ(km)', '割合(%)'];
  if (hasRaw) head.push('ピクセル辺のまま(km)');
  head.push('計測スケールε(km)', '惑星半径(km)', '範囲');
  const total = rows.reduce((s, r) => s + r.lengthKm, 0);
  const range = meta.polygonPoints > 0 ? `多角形（${meta.polygonPoints} 点）の内側` : '全体';
  const lines = [head.map(cell).join(',')];
  for (const r of rows) {
    const c = [
      meta.subject,
      CATEGORY_LABELS[r.cat],
      r.partner,
      r.region,
      num(r.lengthKm, 3),
      num(total > 0 ? (r.lengthKm / total) * 100 : 0, 2),
    ];
    if (hasRaw) c.push(r.rawKm !== undefined ? num(r.rawKm, 3) : '');
    c.push(String(meta.epsKm), String(meta.radiusKm), range);
    lines.push(c.map(cell).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}
