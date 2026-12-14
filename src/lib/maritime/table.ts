/**
 * 国別の海域面積の集計表（km²）と、CSV / Markdown への書き出し。
 */

export interface MaritimeTableRow {
  owner: number;
  key: number;
  name: string;
  hex: string;
  land: number;
  territorial: number;
  contiguous: number;
  /** 領海を除く EEZ（接続水域を含む） */
  eezExcl: number;
  /** 領海を含む EEZ */
  eezIncl: number;
  /** 陸 + 領海 + 接続水域 + EEZ */
  total: number;
  /** 対象水塊内のシェア（%） */
  share: number;
}

export interface MaritimeTableInput {
  owners: ArrayLike<number>;
  /** 所属国ごとの [領海, 接続水域, EEZ]（単位球） */
  ownerAreas: ArrayLike<number>;
  totalArea: number;
  highSeasArea: number;
  radiusKm: number;
  /** 所属国 ID → 0xRRGGBB */
  keyOf: (owner: number) => number;
  nameOf: (key: number) => string;
  /** 色の陸地面積（単位球） */
  landOf: (key: number) => number;
}

const hexOf = (k: number) => '#' + (k >>> 0).toString(16).padStart(6, '0').toUpperCase();

export function buildMaritimeRows(t: MaritimeTableInput): MaritimeTableRow[] {
  const r2 = t.radiusKm * t.radiusKm;
  const rows: MaritimeTableRow[] = [];
  for (let i = 0; i < t.owners.length; i++) {
    const owner = t.owners[i];
    const key = t.keyOf(owner);
    const terr = t.ownerAreas[i * 3] * r2;
    const cont = t.ownerAreas[i * 3 + 1] * r2;
    const eez = t.ownerAreas[i * 3 + 2] * r2;
    const land = t.landOf(key) * r2;
    rows.push({
      owner,
      key,
      name: t.nameOf(key),
      hex: hexOf(key),
      land,
      territorial: terr,
      contiguous: cont,
      eezExcl: cont + eez,
      eezIncl: terr + cont + eez,
      total: land + terr + cont + eez,
      share: t.totalArea > 0 ? ((terr + cont + eez) / r2 / t.totalArea) * 100 : 0,
    });
  }
  return rows;
}

export type MaritimeSortKey = 'name' | 'land' | 'territorial' | 'contiguous' | 'eez' | 'total' | 'share';

export function sortMaritimeRows(rows: MaritimeTableRow[], key: MaritimeSortKey, desc: boolean, eezIncl: boolean): MaritimeTableRow[] {
  const val = (r: MaritimeTableRow): number | string => {
    switch (key) {
      case 'name':
        return r.name;
      case 'land':
        return r.land;
      case 'territorial':
        return r.territorial;
      case 'contiguous':
        return r.contiguous;
      case 'eez':
        return eezIncl ? r.eezIncl : r.eezExcl;
      case 'total':
        return r.total;
      case 'share':
        return r.share;
    }
  };
  const out = [...rows];
  out.sort((a, b) => {
    const va = val(a);
    const vb = val(b);
    const c = typeof va === 'string' ? va.localeCompare(vb as string, 'ja') : va - (vb as number);
    return desc ? -c : c;
  });
  return out;
}

export interface MaritimeTableOptions {
  contiguousOn: boolean;
  eezIncl: boolean;
  /** 公海の面積（km²）と割合（%） */
  highSeasKm2: number;
  highSeasPct: number;
  totalKm2: number;
}

function columns(o: MaritimeTableOptions): string[] {
  return [
    '国・地域',
    '色',
    '陸地 (km²)',
    '領海 (km²)',
    ...(o.contiguousOn ? ['接続水域 (km²)'] : []),
    o.eezIncl ? 'EEZ・領海含む (km²)' : 'EEZ・領海除く (km²)',
    '陸＋海域 合計 (km²)',
    '対象水塊内シェア (%)',
  ];
}

function cells(r: MaritimeTableRow, o: MaritimeTableOptions): string[] {
  const f = (n: number) => n.toFixed(1);
  return [
    r.name,
    r.hex,
    f(r.land),
    f(r.territorial),
    ...(o.contiguousOn ? [f(r.contiguous)] : []),
    f(o.eezIncl ? r.eezIncl : r.eezExcl),
    f(r.total),
    r.share.toFixed(3),
  ];
}

const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export function maritimeTableText(rows: MaritimeTableRow[], format: 'csv' | 'markdown', o: MaritimeTableOptions): string {
  const head = columns(o);
  const body = rows.map((r) => cells(r, o));
  const n = head.length;
  const summary = ['公海（どの国にも属さない対象水域）', '', '', '', ...(o.contiguousOn ? [''] : []), '', '', o.highSeasPct.toFixed(3)];
  summary[3] = o.highSeasKm2.toFixed(1);
  const total = ['対象水塊の合計', '', '', o.totalKm2.toFixed(1), ...(o.contiguousOn ? [''] : []), '', '', '100.000'];
  if (format === 'csv') {
    return [head, ...body, summary, total].map((r) => r.slice(0, n).map(csvCell).join(',')).join('\n') + '\n';
  }
  const esc = (s: string) => s.replace(/\|/g, '\\|');
  const line = (r: string[]) => '| ' + r.slice(0, n).map(esc).join(' | ') + ' |';
  const align = '| ' + head.map((_, i) => (i < 2 ? '---' : '---:')).join(' | ') + ' |';
  return [line(head), align, ...body.map(line), line(summary), line(total)].join('\n') + '\n';
}
