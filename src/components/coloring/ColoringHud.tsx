import type { ReactNode } from 'react';
import { contrastText, hexToKey } from '../../lib/color';
import { finishGroup } from '../../store/coloringActions';
import { colorOfSlot, slotCount, useColoringStore } from '../../store/coloringStore';
import { regionInfoOf } from './coloringInfo';

/** 地図の上部中央：いまのツールの使い方と、その場で要る操作だけ */
export function ColoringHud() {
  const s = useColoringStore();
  if (!s.seg) return null;
  let body: ReactNode;
  if (s.tool === 'exclude') body = 'クリックで「塗らない（海・湖）」⇔「塗る」を切り替え。斜線が塗らない区画です';
  else if (s.tool === 'group') {
    const n = [...s.edits.group.values()].filter((g) => g === s.activeGroup).length;
    body =
      s.activeGroup === null ? (
        '同じ行政区画にまとめたい区画（本土と飛び地・離島など）を順にクリック'
      ) : (
        <>
          <span>
            グループ {s.activeGroup}（{n} 区画）に追加中。もう一度クリックで外す
          </span>
          <button
            type="button"
            className="rounded-md bg-violet-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-violet-500"
            onClick={finishGroup}
          >
            このグループを確定
          </button>
        </>
      );
  } else if (s.tool === 'pin')
    body = (
      <>
        <span>固定する色を選んで区画をクリック（もう一度で解除）</span>
        <span className="flex gap-1" role="radiogroup" aria-label="固定する色">
          {Array.from({ length: slotCount(s) }, (_, i) => {
            const hex = colorOfSlot(s.prefs, i);
            return (
              <button
                key={i}
                type="button"
                role="radio"
                aria-checked={s.pinSlot === i}
                aria-label={`色 ${i + 1}（${hex}）`}
                onClick={() => useColoringStore.setState({ pinSlot: i })}
                style={{ background: hex, color: contrastText(hexToKey(hex) ?? 0) }}
                className={`h-7 w-7 rounded-md text-xs font-semibold ${
                  s.pinSlot === i ? 'outline-2 outline-offset-2 outline-sky-500' : 'opacity-80 hover:opacity-100'
                }`}
              >
                {i + 1}
              </button>
            );
          })}
        </span>
      </>
    );
  else {
    const info = regionInfoOf(s, s.selected);
    if (!info) body = '区画をクリックすると、隣の区画をオレンジの枠で示します';
    else if (info.excluded) body = `区画 ${info.region}：除外中（塗りません）`;
    else
      body = (
        <>
          <span>
            {info.group !== null ? `グループ ${info.group}（${info.members} 区画）` : `区画 ${info.region}`}
            ：隣接 <strong className="font-semibold text-slate-50">{info.neighbors}</strong> 区画
          </span>
          {info.hex && (
            <span className="flex items-center gap-1.5">
              <span className="h-4 w-4 rounded border border-black/20" style={{ background: info.hex }} />色 {info.slot + 1}
              {info.pinned && '（固定中）'}
            </span>
          )}
        </>
      );
  }
  return (
    <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center px-3">
      <div
        data-ui
        className="pointer-events-auto flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-slate-700 bg-slate-900/95 px-4 py-2 text-sm text-slate-200 shadow-lg"
      >
        {body}
      </div>
    </div>
  );
}
