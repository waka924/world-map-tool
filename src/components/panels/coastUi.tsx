/** 海岸線・湖岸線タブで使う小さな部品 */

export function Section({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="border-b border-slate-800 px-3 py-2.5 text-xs">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold tracking-wide text-slate-300">{title}</h3>
        {right}
      </div>
      {children}
    </section>
  );
}

export function Swatch({ color, line }: { color: string; line?: boolean }) {
  return line ? (
    <span className="inline-block h-[3px] w-4 shrink-0 rounded" style={{ background: color }} />
  ) : (
    <span className="inline-block h-3 w-3 shrink-0 rounded-sm border border-white/25" style={{ background: color }} />
  );
}
