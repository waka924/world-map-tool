import { useState } from 'react';
import { presetRadiusKm } from '../lib/preset/manifest';
import { copyPresetShareLink, resetPresetToDefaults } from '../store/presetActions';
import { usePresetStore } from '../store/presetStore';
import { Modal } from './ui/Dialogs';
import { MenuItem, Popover } from './ui/Popover';
import { PresetAttribution } from './PresetAttribution';
import { PresetCredit } from './WelcomeScreen';

/**
 * ヘッダーの「いま開いている登録済みマップ」表示（プリセットを開いているときだけ）。
 * マップの説明・作者・ライセンス、共有リンクのコピー、初期設定に戻す。
 */
export function PresetBadge() {
  const current = usePresetStore((s) => s.current);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  if (!current) return null;
  return (
    <>
      <Popover
        align="right"
        title="登録済みマップの情報・共有リンク"
        label={
          <span className="flex max-w-36 items-center gap-1.5 min-[1400px]:max-w-64">
            <span aria-hidden="true" className="text-sky-400">
              ◆
            </span>
            <span className="truncate">{current.title}</span>
          </span>
        }
      >
        {(close) => (
          <div className="w-80 p-2 text-sm">
            <div className="px-1 text-xs text-slate-500">登録済みマップ</div>
            <div className="px-1 font-semibold text-slate-100">{current.title}</div>
            {current.description && <p className="mt-1 px-1 text-xs leading-relaxed text-slate-400">{current.description}</p>}
            <PresetCredit entry={current} className="mt-1 px-1" />
            {current.attribution && (
              <p className="mt-0.5 px-1 text-[11px] leading-relaxed text-slate-500">
                <PresetAttribution items={current.attribution} />
              </p>
            )}
            <p className="mt-1 px-1 text-[11px] text-slate-500">惑星半径（初期設定）: {presetRadiusKm(current).toLocaleString()} km</p>
            <p className="my-2 rounded bg-slate-800/70 px-2 py-1.5 text-[11px] leading-relaxed text-slate-400">
              このマップで変えた国名・計測・設定は、このブラウザ内の
              <strong className="font-medium text-slate-300">このマップ専用の保存先</strong>
              に記録されます。自分の地図（ローカル作業）のデータとは別です。
            </p>
            <MenuItem
              onClick={() => {
                close();
                void copyPresetShareLink();
              }}
            >
              このマップの共有リンクをコピー
            </MenuItem>
            <MenuItem
              onClick={() => {
                close();
                setConfirmReset(true);
              }}
            >
              プリセットの初期設定に戻す…
            </MenuItem>
          </div>
        )}
      </Popover>
      {confirmReset && (
        <Modal title="プリセットの初期設定に戻しますか？" onClose={() => setConfirmReset(false)}>
          <p className="mb-2 text-sm leading-relaxed text-slate-300">
            「{current.title}
            」でこのブラウザに保存した国名・役割・計測・陸塊名・領海の設定などを消し、マップに同梱の初期設定（palette.json・measurements.json）に戻します。
          </p>
          <p className="mb-4 text-sm leading-relaxed text-slate-400">
            元に戻せません。必要ならファイルメニューから palette.json・measurements.json
            を書き出しておいてください。自分の地図（ローカル作業）のデータは消えません。
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              autoFocus
              className="rounded-md bg-slate-700 px-3 py-1.5 text-sm text-slate-100 hover:bg-slate-600"
              onClick={() => setConfirmReset(false)}
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={resetting}
              className="rounded-md bg-rose-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-rose-500 disabled:opacity-60"
              onClick={() => {
                setResetting(true);
                void resetPresetToDefaults().finally(() => {
                  setResetting(false);
                  setConfirmReset(false);
                });
              }}
            >
              初期設定に戻す
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
