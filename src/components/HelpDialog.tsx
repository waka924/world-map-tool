import { useEffect, type ReactNode } from 'react';
import { useUiStore } from '../store/uiStore';
import { Modal } from './ui/Dialogs';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-4">
      <h3 className="mb-1.5 text-sm font-semibold text-slate-100">{title}</h3>
      <div className="space-y-1.5 text-sm leading-relaxed text-slate-300">{children}</div>
    </section>
  );
}

const Kbd = ({ children }: { children: ReactNode }) => (
  <kbd className="rounded border border-slate-600 bg-slate-800 px-1 py-px font-mono text-[11px] text-slate-200">{children}</kbd>
);

/** 使い方（ツールバーの「？」・初期画面の「使い方を見る」） */
export function HelpDialog() {
  const open = useUiStore((s) => s.helpOpen);
  const setOpen = useUiStore((s) => s.setHelpOpen);
  // Esc で閉じる（開いた直後はフォーカスがツールバーのボタンにあるので、ウィンドウで受ける）
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);
  if (!open) return null;
  const close = () => setOpen(false);
  return (
    <Modal title="使い方" onClose={close} wide>
      <Section title="はじめに">
        <p>
          正距円筒図法（横:縦 = 2:1）のベタ塗り PNG をドロップするか、「ファイル →
          計測対象レイヤーを開く」で読み込みます。登録済みマップ（初期画面の一覧）を開いて試すこともできます。
        </p>
        <p>
          読み込むと全出現色の<strong className="font-medium text-slate-100">球面面積</strong>
          を自動で集計します。右側の「面積・パレット」タブで色ごとに名前・分類・役割（陸・海・湖・未所属地）を付けてください。
        </p>
      </Section>
      <Section title="地図の操作">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            ホイール: ズーム ／ ドラッグ・<Kbd>Space</Kbd>＋ドラッグ・中ボタン: 移動 ／ <Kbd>F</Kbd>: 全体表示・選択にフィット
          </li>
          <li>
            モード: <Kbd>V</Kbd> 選択 ／ <Kbd>D</Kbd> 2 点距離 ／ <Kbd>P</Kbd> ポリライン（河川・海岸線・街道などの折れ線計測）
          </li>
        </ul>
      </Section>
      <Section title="選択ロックと解除">
        <p>
          国・管区・水域をクリックすると選択され、蛍光色で強調されます。選択中は
          <strong className="font-medium text-slate-100">選択が固定（ロック）</strong>
          され、地図をクリック・ドラッグしても切り替わりません。別の対象を選ぶときや解除するときは、地図の上部中央の「解除
          ×」ボタンを押してください。
        </p>
      </Section>
      <Section title="面積・大陸と島・水域">
        <p>「面積・パレット」タブで、色ごと・陸塊（大陸／島）ごと・水域（海／湖）ごとの面積を表で確認し、CSV などで書き出せます。</p>
      </Section>
      <Section title="海岸線・領海・EEZ">
        <p>
          先に海・湖の色に役割を付けてから、「海岸線・湖岸線」タブで海岸線の長さ（簡略化の幅を指定）と国境の長さを、「領海・EEZ」タブで領海（12
          海里）・接続水域・EEZ（200 海里）の範囲と面積を計算します。
        </p>
      </Section>
      <Section title="図法ビュー">
        <p>
          ツールバーの「図法ビュー」（<Kbd>G</Kbd> で切替）で、ランベルト正積方位図法・正距方位図法・正射図法（地球儀）で表示します。
          <Kbd>Shift</Kbd>＋ドラッグで方位を回し、<Kbd>N</Kbd> で北を上に戻します。高緯度の国も形と面積の歪みなく確認できます。
        </p>
      </Section>
      <Section title="1:1 切り出し（等倍切り出し）">
        <p>
          「図法・書き出し」タブの「等倍切り出し」で、元画像の一部をピクセル等倍のまま PNG
          で切り出せます（選択中の国や陸塊の範囲にも合わせられます）。図法ビューの画像も書き出せます。
        </p>
      </Section>
      <Section title="データの保存">
        <p>
          色の名前・計測・設定はこのブラウザ（localStorage）に自動で保存されます。画像そのものは保存されないので、次回は同じ PNG
          を読み込み直してください。 別のブラウザ・PC へ移すときは「ファイル」メニューから palette.json・measurements.json
          を書き出して読み込みます。
        </p>
        <p>登録済みマップで変えた内容は、マップごとの別の保存先に記録されます（自分の地図のデータとは混ざりません）。</p>
      </Section>
      <Section title="推奨環境">
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-100">
          高解像度 PNG（数千万〜数億ピクセル）は <strong className="font-medium">PC のブラウザ推奨</strong>
          です（最新の Chrome・Edge・Firefox・Safari、メモリ 8 GB
          以上が目安）。スマートフォン・タブレットではメモリ不足で読み込めないことがあります。
        </p>
        <p>表示には WebGL2 が必要です。画像はサーバーへ送信されず、すべてお使いのブラウザ内で処理されます。</p>
      </Section>
      <div className="flex justify-end">
        <button type="button" className="rounded-md bg-slate-700 px-3 py-1.5 text-sm text-slate-100 hover:bg-slate-600" onClick={close}>
          閉じる
        </button>
      </div>
    </Modal>
  );
}
