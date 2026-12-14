import type { ColorRow } from '../analysis/summary';
import { ROLE_LABELS } from '../model';

export type TableFormat = 'csv' | 'tsv' | 'markdown';

export interface ExportOptions {
  includeExcluded: boolean;
}

const HEADERS = ['色コード', '名前', 'グループ', 'ピクセル数', '面積(km²)', '世界比(%)', '有効領土比(%)', '役割', 'メモ'];

/** 書き出し用の生の値（スプレッドシートで数値として扱えるよう桁区切りなし） */
function rawCells(row: ColorRow): string[] {
  return [
    row.hex,
    row.name,
    row.category,
    String(row.count),
    row.areaKm2.toFixed(2),
    row.worldPct.toFixed(6),
    row.effectivePct === null ? '' : row.effectivePct.toFixed(6),
    ROLE_LABELS[row.role],
    row.note,
  ];
}

function pick(rows: readonly ColorRow[], opt: ExportOptions): readonly ColorRow[] {
  return opt.includeExcluded ? rows : rows.filter((r) => !r.excluded);
}

function csvCell(s: string): string {
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCSV(rows: readonly ColorRow[], opt: ExportOptions): string {
  const lines = [HEADERS, ...pick(rows, opt).map(rawCells)].map((cells) => cells.map(csvCell).join(','));
  return lines.join('\r\n') + '\r\n';
}

/** スプレッドシート貼り付け用 TSV（セル内のタブ・改行は空白に置換） */
export function toTSV(rows: readonly ColorRow[], opt: ExportOptions): string {
  const clean = (s: string) => s.replace(/[\t\r\n]+/g, ' ');
  const lines = [HEADERS, ...pick(rows, opt).map(rawCells)].map((cells) => cells.map(clean).join('\t'));
  return lines.join('\n') + '\n';
}

export function toMarkdown(rows: readonly ColorRow[], opt: ExportOptions): string {
  const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
  const fmt = (n: number, d: number) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const head = `| ${HEADERS.join(' | ')} |`;
  const align = '| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |';
  const body = pick(rows, opt).map(
    (r) =>
      `| \`${r.hex}\` | ${esc(r.name)} | ${esc(r.category)} | ${fmt(r.count, 0)} | ${fmt(r.areaKm2, 1)} | ${r.worldPct.toFixed(4)} | ${
        r.effectivePct === null ? '—' : r.effectivePct.toFixed(4)
      } | ${ROLE_LABELS[r.role]} | ${esc(r.note)} |`,
  );
  return [head, align, ...body].join('\n') + '\n';
}

export function formatTable(format: TableFormat, rows: readonly ColorRow[], opt: ExportOptions): string {
  switch (format) {
    case 'csv':
      return toCSV(rows, opt);
    case 'tsv':
      return toTSV(rows, opt);
    case 'markdown':
      return toMarkdown(rows, opt);
  }
}
