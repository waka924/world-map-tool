import { useMemo } from 'react';
import { fmtKm2 } from '../../lib/format';
import { compareToRealWorld, formatRatio } from '../../lib/realWorld';

/** 実世界サイズ比較（「日本の約 1.42 倍」） */
export function RealWorldCompare({ areaKm2 }: { areaKm2: number }) {
  const { japan, nearest } = useMemo(() => compareToRealWorld(areaKm2, 3), [areaKm2]);
  if (!(areaKm2 > 0)) return null;
  return (
    <div className="rounded bg-slate-900/70 p-2 text-[11px]">
      <div className="mb-1 text-[10px] text-slate-500">実世界サイズ比較（面積）</div>
      <div className="text-sm font-semibold text-emerald-300">{formatRatio(japan)}</div>
      <ul className="mt-1 space-y-0.5 text-slate-300">
        {nearest.map((c) => (
          <li key={c.name} className="flex justify-between gap-2">
            <span>{formatRatio(c)}</span>
            <span className="shrink-0 font-mono text-slate-500">{fmtKm2(c.areaKm2)} km²</span>
          </li>
        ))}
      </ul>
      <p className="mt-1 text-[10px] text-slate-500">実在国の面積は内水面を含む概数です（目安）。惑星半径の設定が面積に反映されます。</p>
    </div>
  );
}
