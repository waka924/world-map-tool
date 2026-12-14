/** 見出しとセル（文字列）から CSV / TSV / Markdown の表を作る（汎用） */

import type { TableFormat } from './tableExport';

export type { TableFormat };

const csvCell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const tsvCell = (s: string) => s.replace(/[\t\r\n]+/g, ' ');
const mdCell = (s: string) => s.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');

/**
 * @param numeric 列ごとに右寄せにするか（Markdown の揃え指定だけに使う）
 */
export function formatTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  format: TableFormat,
  numeric: readonly boolean[] = [],
): string {
  switch (format) {
    case 'csv':
      return [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
    case 'tsv':
      return [headers, ...rows].map((r) => r.map(tsvCell).join('\t')).join('\n') + '\n';
    case 'markdown': {
      const head = `| ${headers.map(mdCell).join(' | ')} |`;
      const align = `| ${headers.map((_, i) => (numeric[i] ? '---:' : '---')).join(' | ')} |`;
      const body = rows.map((r) => `| ${r.map(mdCell).join(' | ')} |`);
      return [head, align, ...body].join('\n') + '\n';
    }
  }
}
