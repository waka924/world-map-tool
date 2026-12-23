import { useMemo, type ReactNode } from 'react';
import { contrastText, hexToKey } from '../../lib/color';
import { PALETTE_THEMES, slotColor } from '../../lib/coloring/palettes';
import {
  dissolveGroup,
  exportColoring,
  fallbackNote,
  openColoringSample,
  pickColoringPng,
  rerollColoring,
  resetColoringEdits,
  resetThemeColors,
  setColorTarget,
  setLineParams,
  setSlotColor,
} from '../../store/coloringActions';
import { activeKind, colorOfSlot, slotCount, TARGETS, useColoringStore, type ColoringLineParams } from '../../store/coloringStore';
import type { ColoringExportMode } from '../../workers/coloringProtocol';

const btn =
  'rounded-md border border-slate-600 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-40 disabled:hover:bg-transparent';

/** 右側のパネル：読み込み → 線と区画 → 配色 → 手動調整の一覧 → 書き出し */
export function ColoringPanel() {
  const image = useColoringStore((s) => s.image);
  return (
    <aside className="flex w-[clamp(360px,28vw,440px)] shrink-0 flex-col overflow-y-auto border-l border-slate-800 bg-slate-900 text-sm text-slate-200">
      <Section title="白地図">
        {image && (
          <div>
            <div className="truncate font-medium text-slate-100" title={image.name}>
              {image.name}
            </div>
            <div className="text-xs text-slate-400">
              {image.width.toLocaleString()} × {image.height.toLocaleString()} px
            </div>
          </div>
        )}
        <div className="flex gap-2">
          <button type="button" className={btn} onClick={() => void pickColoringPng()}>
            {image ? '別の PNG を開く…' : '白地図 PNG を開く…'}
          </button>
          <button type="button" className={btn} onClick={() => void openColoringSample()}>
            サンプル
          </button>
        </div>
      </Section>
      {image && (
        <>
          <LineSection />
          <ColorSection />
          <EditSection />
          <ExportSection />
        </>
      )}
    </aside>
  );
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-3 border-b border-slate-800 px-4 py-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-semibold text-slate-100">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** スライダー＋数値入力 */
function NumberField({
  label,
  hint,
  value,
  min,
  max,
  inputMax = max,
  unit,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  /** 数値入力だけで入れられる上限（スライダーより大きくできる） */
  inputMax?: number;
  unit?: string;
  onChange: (v: number) => void;
}) {
  const set = (v: number) => {
    if (Number.isFinite(v)) onChange(Math.min(inputMax, Math.max(min, Math.round(v))));
  };
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span>{label}</span>
        <span className="flex items-center gap-1 text-xs text-slate-400">
          <input
            type="number"
            aria-label={`${label}（数値）`}
            value={value}
            min={min}
            max={inputMax}
            onChange={(e) => e.target.value !== '' && set(e.target.valueAsNumber)}
            className="w-16 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-right font-mono text-slate-100 outline-none focus:border-sky-500"
          />
          {unit}
        </span>
      </div>
      <input
        type="range"
        aria-label={label}
        className="mt-1 w-full"
        min={min}
        max={max}
        value={Math.min(max, value)}
        onChange={(e) => set(e.target.valueAsNumber)}
      />
      {hint && <p className="text-xs leading-relaxed text-slate-500">{hint}</p>}
    </div>
  );
}

const KINDS: { kind: ColoringLineParams['kind']; label: string }[] = [
  { kind: 'auto', label: '自動' },
  { kind: 'alpha', label: '透過背景＋線画' },
  { kind: 'luma', label: '白背景＋濃色線画' },
];

function LineSection() {
  const lines = useColoringStore((s) => s.lines);
  const image = useColoringStore((s) => s.image)!;
  const seg = useColoringStore((s) => s.seg);
  const result = useColoringStore((s) => s.result);
  const kind = activeKind({ image, lines });
  const paintable = result ? result.slots.reduce((n, s) => n + (s >= 0 ? 1 : 0), 0) : 0;
  return (
    <Section title="線と区画">
      <div>
        <div className="mb-1">白地図の種類</div>
        <div className="flex rounded-lg bg-slate-800/80 p-0.5" role="radiogroup" aria-label="白地図の種類">
          {KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              role="radio"
              aria-checked={lines.kind === k.kind}
              onClick={() => setLineParams({ kind: k.kind })}
              className={`flex-1 whitespace-nowrap rounded-md px-1.5 py-1 text-xs ${
                lines.kind === k.kind ? 'bg-sky-600 text-white shadow' : 'text-slate-300 hover:bg-slate-700'
              }`}
            >
              {k.label}
            </button>
          ))}
        </div>
        {lines.kind === 'auto' && (
          <p className="mt-1 text-xs text-slate-500">
            「{kind === 'alpha' ? '透過背景＋線画' : '白背景＋濃色線画'}」と判定しました（
            {image.hasAlpha ? '透明な画素あり' : '透明な画素なし'}）。
          </p>
        )}
      </div>
      <NumberField
        label="線検出しきい値"
        value={lines.threshold[kind]}
        min={kind === 'alpha' ? 1 : 0}
        max={kind === 'alpha' ? 255 : 254}
        onChange={(v) => setLineParams({ threshold: { ...lines.threshold, [kind]: v } })}
        hint={
          kind === 'alpha'
            ? '不透明度がこの値以上の画素を線とみなします。小さくすると、薄い線も拾います。'
            : '明るさがこの値以下の画素を線とみなします。大きくすると、薄い線も拾います。'
        }
      />
      <NumberField
        label="隙間閉じ"
        value={lines.closeGap}
        min={0}
        max={3}
        unit="px"
        onChange={(v) => setLineParams({ closeGap: v })}
        hint="線の途切れで区画がつながってしまうときに上げます（途切れの幅の半分以上が目安）。"
      />
      <NumberField
        label="極小ゴミ領域の無視"
        value={lines.minArea}
        min={0}
        max={300}
        inputMax={100000}
        unit="px"
        onChange={(v) => setLineParams({ minArea: v })}
        hint="これより小さな閉じた領域は区画にせず、隣の色で塗ります。"
      />
      <details className="text-xs text-slate-400">
        <summary className="cursor-pointer select-none hover:text-slate-200">隣の判定</summary>
        <div className="mt-2 text-sm text-slate-200">
          <NumberField
            label="隣とみなす境界の長さ"
            value={lines.minSharedBorderPx}
            min={1}
            max={30}
            inputMax={1000}
            unit="px"
            onChange={(v) => setLineParams({ minSharedBorderPx: v })}
            hint="共有する境界がこれより短い組は、隣とみなしません。角の 1 点だけで接する区画を同じ色にできます。"
          />
        </div>
      </details>
      {seg && result && (
        <p className="rounded-md bg-slate-800/70 px-3 py-2 text-xs leading-relaxed text-slate-300">
          塗る区画 <b className="text-slate-100">{paintable.toLocaleString()}</b>・除外 {(seg.data.count - paintable).toLocaleString()}
          ・隣接 {result.edges.toLocaleString()} 組{seg.data.specks > 0 && `・無視した極小領域 ${seg.data.specks.toLocaleString()}`}
          {paintable === 0 && (
            <span className="mt-1 block text-amber-300">
              塗る区画が見つかりません。線が途切れて外側とつながっていないか、「隙間閉じ」や「線検出しきい値」を調整してください。
            </span>
          )}
        </p>
      )}
    </Section>
  );
}

function ColorSection() {
  const s = useColoringStore();
  const { prefs, result, seg, busy } = s;
  const n = slotCount(s);
  const custom = prefs.custom[prefs.themeId];
  // 色ごとの面積の割合
  const share = useMemo(() => {
    const load = new Float64Array(n);
    let total = 0;
    if (seg && result)
      for (let r = 1; r <= seg.data.count; r++)
        if (result.slots[r] >= 0) {
          load[result.slots[r]] += seg.data.area[r];
          total += seg.data.area[r];
        }
    return Array.from(load, (v) => (total > 0 ? v / total : 0));
  }, [seg, result, n]);
  return (
    <Section title="配色">
      <div className="flex items-center justify-between gap-2">
        <span>色の数</span>
        <div className="flex rounded-lg bg-slate-800/80 p-0.5" role="radiogroup" aria-label="色の数">
          {TARGETS.map((t) => (
            <button
              key={t}
              type="button"
              role="radio"
              aria-checked={prefs.target === t}
              disabled={!!busy}
              onClick={() => setColorTarget(t)}
              className={`rounded-md px-3 py-1 text-sm ${prefs.target === t ? 'bg-sky-600 text-white shadow' : 'text-slate-300 hover:bg-slate-700'}`}
            >
              {t} 色
            </button>
          ))}
        </div>
      </div>
      {result?.fallback && result.used > prefs.target && (
        <p className="rounded-md border border-slate-700 px-3 py-2 text-xs text-slate-300">{fallbackNote(result.used)}</p>
      )}
      {result && result.pinConflicts.length > 0 && (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-100">
          隣り合う区画が同じ色に固定されています（{result.pinConflicts.length} 組）。「色ピン留め」でどちらかの固定を変えてください。
        </p>
      )}
      <button
        type="button"
        disabled={!result || !!busy}
        onClick={() => void rerollColoring()}
        title="隣が違う色になる、別の組み合わせにします（R）"
        className="w-full rounded-md bg-slate-700 px-3 py-2 text-sm font-medium text-slate-100 hover:bg-slate-600 disabled:opacity-40"
      >
        別パターンを試す
      </button>
      <div>
        <div className="mb-1">テーマ</div>
        <div className="space-y-1" role="radiogroup" aria-label="配色テーマ">
          {PALETTE_THEMES.map((t) => {
            const active = t.id === prefs.themeId;
            return (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => prefs.themeId !== t.id && s.setPrefs({ themeId: t.id })}
                className={`flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left ${
                  active ? 'border-sky-500 bg-sky-500/10' : 'border-slate-700 hover:bg-slate-800'
                }`}
              >
                <span className="truncate">{t.name}</span>
                <span className="flex shrink-0 overflow-hidden rounded border border-black/10">
                  {Array.from({ length: Math.max(6, n) }, (_, i) => (
                    <span key={i} className="h-4 w-4" style={{ background: slotColor(t, prefs.custom[t.id], i) }} />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div>
        <div className="mb-1 flex items-baseline justify-between">
          <span>目安色</span>
          {custom && (
            <button type="button" className="text-xs text-sky-400 hover:underline" onClick={resetThemeColors}>
              テーマの色に戻す
            </button>
          )}
        </div>
        <div className="grid grid-cols-3 gap-2">
          {Array.from({ length: n }, (_, i) => {
            const hex = colorOfSlot(prefs, i);
            return (
              <label
                key={i}
                title="クリックして色を変える"
                className="relative flex h-14 cursor-pointer flex-col justify-between rounded-md border border-black/15 px-2 py-1 text-xs focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-sky-500"
                style={{ background: hex, color: contrastText(hexToKey(hex) ?? 0) }}
              >
                <span className="flex justify-between font-semibold">
                  <span>色 {i + 1}</span>
                  <span className="font-normal tabular-nums" title="塗る面積に占める割合">
                    {(share[i] * 100).toFixed(0)}%
                  </span>
                </span>
                <span className="font-mono text-[11px]">{hex}</span>
                <input
                  type="color"
                  aria-label={`色 ${i + 1}`}
                  value={hex.toLowerCase()}
                  onChange={(e) => setSlotColor(i, e.target.value)}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
              </label>
            );
          })}
        </div>
      </div>
    </Section>
  );
}

function EditSection() {
  const edits = useColoringStore((s) => s.edits);
  const activeGroup = useColoringStore((s) => s.activeGroup);
  const groups = new Map<number, number>();
  for (const g of edits.group.values()) groups.set(g, (groups.get(g) ?? 0) + 1);
  const any = edits.exclude.size + edits.group.size + edits.pin.size > 0;
  return (
    <Section
      title="手動の調整"
      aside={
        any && (
          <button type="button" className="text-xs text-sky-400 hover:underline" onClick={resetColoringEdits}>
            すべて取り消す
          </button>
        )
      }
    >
      {!any ? (
        <p className="text-xs leading-relaxed text-slate-500">
          上のツールバーの「除外」「グループ化」「色ピン留め」で、地図の区画を直接クリックして調整できます。外周に接する区画は、はじめから除外しています。
        </p>
      ) : (
        <ul className="space-y-1.5 text-xs text-slate-300">
          {edits.exclude.size > 0 && <li>塗る／塗らないを変えた区画：{edits.exclude.size}</li>}
          {edits.pin.size > 0 && <li>色を固定した区画：{edits.pin.size}</li>}
          {[...groups].map(([g, n]) => (
            <li key={g} className="flex items-center justify-between gap-2 rounded-md bg-slate-800/70 px-2.5 py-1.5">
              <span>
                グループ {g}（{n} 区画）{g === activeGroup && <span className="text-violet-300">・編集中</span>}
              </span>
              <button type="button" className="text-sky-400 hover:underline" onClick={() => dissolveGroup(g)}>
                解除
              </button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

const EXPORTS: { mode: ColoringExportMode; label: string; note: string }[] = [
  { mode: 'fill', label: '塗りレイヤーのみ（透過PNG）', note: '線画レイヤーの真下に、そのまま重ねて使えます。' },
  { mode: 'composite', label: '線画＋塗り合成PNG', note: '線画を重ねた 1 枚の画像です。' },
  {
    mode: 'unique',
    label: '境界線なし・区画別ユニーク色PNG',
    note: '区画（グループ）ごとに、すべて違う色のベタ塗りです。線の部分は近い区画の色で埋まります。',
  },
];

function ExportSection() {
  const prefs = useColoringStore((s) => s.prefs);
  const setPrefs = useColoringStore((s) => s.setPrefs);
  const image = useColoringStore((s) => s.image)!;
  const ready = useColoringStore((s) => s.result !== null && s.busy === null);
  return (
    <Section title="書き出し">
      <div className="space-y-2" role="radiogroup" aria-label="書き出す内容">
        {EXPORTS.map((x) => (
          <label key={x.mode} className="flex cursor-pointer gap-2">
            <input
              type="radio"
              name="coloring-export"
              className="mt-1 accent-sky-500"
              checked={prefs.exportMode === x.mode}
              onChange={() => setPrefs({ exportMode: x.mode })}
            />
            <span>
              {x.label}
              <span className="block text-xs leading-relaxed text-slate-500">{x.note}</span>
            </span>
          </label>
        ))}
      </div>
      {prefs.exportMode !== 'unique' && (
        <NumberField
          label="線の内側に太らせる"
          value={prefs.spread}
          min={0}
          max={3}
          unit="px"
          onChange={(v) => setPrefs({ spread: v })}
          hint="塗りを線の下へ少し入れて、白フチを防ぎます。線の中心で止まり、隣の区画にははみ出しません（画面の表示にも反映）。"
        />
      )}
      {prefs.exportMode === 'composite' && (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={prefs.compositeWhite} onChange={(e) => setPrefs({ compositeWhite: e.target.checked })} />
          背景を白で塗る
        </label>
      )}
      <button
        type="button"
        disabled={!ready}
        onClick={() => void exportColoring()}
        className="w-full rounded-md bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-40"
      >
        PNG を書き出す（{image.width.toLocaleString()} × {image.height.toLocaleString()} px）
      </button>
    </Section>
  );
}
