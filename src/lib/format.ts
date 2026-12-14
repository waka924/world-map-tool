const intFmt = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 0 });

export function fmtInt(n: number): string {
  return intFmt.format(n);
}

/** 面積 km²（桁区切り。小さい値ほど小数を多く） */
export function fmtKm2(n: number): string {
  const digits = n >= 1000 ? 0 : n >= 10 ? 1 : 2;
  return n.toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 距離 km */
export function fmtKm(n: number): string {
  const digits = n >= 100 ? 1 : 2;
  return n.toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 百分率（値は % 単位） */
export function fmtPct(p: number): string {
  if (p === 0) return '0';
  if (p < 0.001) return '<0.001';
  if (p < 1) return p.toFixed(3);
  return p.toFixed(2);
}
