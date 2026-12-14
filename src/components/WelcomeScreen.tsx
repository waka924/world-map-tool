import { listedPresets, type PresetEntry } from '../lib/preset/manifest';
import { resolvePresetAsset } from '../lib/preset/presetUrl';
import { pickImage } from '../store/actions';
import { openPreset } from '../store/presetActions';
import { usePresetStore } from '../store/presetStore';
import { useUiStore } from '../store/uiStore';

/**
 * 初期画面（地図を読み込む前）。
 * (1) 自分の地図を測る：ドロップ領域・形式の案内・プライバシーの説明
 * (2) 登録済みマップを開く：public/maps/manifest.json で "listed": true のプリセットだけを一覧（1 クリックで開く）。
 *     一覧に出すものがなければ (2) ごと出さない（共有リンク専用のマップは ?map=<id> からだけ開ける）。
 * ファイルのドロップは親（MapCanvas）が受け取る。
 */
export function WelcomeScreen() {
  const booting = usePresetStore((s) => s.booting);
  const setHelpOpen = useUiStore((s) => s.setHelpOpen);
  const status = usePresetStore((s) => s.manifestStatus);
  const maps = usePresetStore((s) => s.maps);
  const listed = listedPresets(maps);
  // 一覧の欄を出すのは、一覧に出すマップがあるとき（と一覧を読めなかったとき）だけ
  const showPresets = (status === 'ready' && listed.length > 0) || status === 'error';
  const helpLink = (
    <button
      type="button"
      onClick={() => setHelpOpen(true)}
      className="mt-4 self-start text-sm text-sky-400 underline-offset-2 hover:underline"
    >
      使い方を見る（？）
    </button>
  );
  if (booting) {
    return (
      <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-400" role="status">
        マップを準備しています…
      </div>
    );
  }
  return (
    <div className="absolute inset-0 overflow-y-auto" data-testid="welcome">
      <div className="flex min-h-full items-center justify-center p-4 sm:p-6">
        <div className={`flex w-full flex-col gap-4 lg:flex-row lg:items-stretch ${showPresets ? 'max-w-5xl' : 'max-w-2xl'}`}>
          <section
            aria-labelledby="welcome-own"
            className="flex flex-col rounded-xl border-2 border-dashed border-slate-600 bg-slate-900/70 p-5 sm:p-6 lg:flex-[3]"
          >
            {showPresets && <div className="mb-1 text-xs font-medium tracking-wide text-sky-400">1</div>}
            <h2 id="welcome-own" className="mb-2 text-lg font-semibold text-slate-100">
              自分の地図を測る
            </h2>
            <p className="mb-4 text-sm leading-relaxed text-slate-300">
              地図 PNG
              をこの画面にドロップするか、ファイルを選んでください。全出現色の球面面積を自動で集計し、海岸線・領海・EEZ・図法ビューも使えます。
            </p>
            <div>
              <button
                type="button"
                className="rounded-md bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500"
                onClick={() => void pickImage('target')}
              >
                ファイルを選択…
              </button>
            </div>
            <h3 className="mb-1.5 mt-5 text-sm font-semibold text-slate-200">対応している地図</h3>
            <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-slate-400">
              <li>
                <span className="text-slate-200">正距円筒図法</span>の世界全図（経度・緯度が縦横にそのまま並ぶ図）で、
                <span className="text-slate-200">横:縦 = 2:1</span>
              </li>
              <li>
                国・海などを 1 色ずつ塗り分けた<span className="text-slate-200">ベタ塗りの PNG</span>（
                <span className="text-slate-200">アンチエイリアスなし推奨</span>。境界のにじんだ中間色は別の色として数えられます）
              </li>
              <li>palette.json（色と名前の対応）・measurements.json（計測）もドロップで読み込めます</li>
              <li>数億ピクセルの高解像度 PNG にも対応（PC のブラウザ推奨）</li>
            </ul>
            <p className="mt-5 flex gap-2 rounded-lg bg-slate-800/70 p-3 text-sm leading-relaxed text-slate-300">
              <span aria-hidden="true">🔒</span>
              <span>
                画像はサーバーへ送信されず、お使いのブラウザ内のみで処理されます。
                <span className="text-slate-400">色の名前や計測はこのブラウザ（localStorage）にだけ保存されます。</span>
              </span>
            </p>
            {!showPresets && helpLink}
          </section>

          {showPresets && (
            <section
              aria-labelledby="welcome-presets"
              className="flex flex-col rounded-xl border border-slate-700 bg-slate-900/70 p-5 sm:p-6 lg:flex-[2]"
            >
              <div className="mb-1 text-xs font-medium tracking-wide text-sky-400">2</div>
              <h2 id="welcome-presets" className="mb-2 text-lg font-semibold text-slate-100">
                登録済みマップを開く
              </h2>
              <p className="mb-3 text-sm leading-relaxed text-slate-400">用意された地図をワンクリックで開いて試せます。</p>
              <PresetList maps={listed} />
              {helpLink}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

function PresetList({ maps }: { maps: PresetEntry[] }) {
  const status = usePresetStore((s) => s.manifestStatus);
  const error = usePresetStore((s) => s.manifestError);
  const base = usePresetStore((s) => s.manifestHref);
  if (status === 'idle' || status === 'loading') return <p className="text-sm text-slate-500">一覧を読み込み中…</p>;
  if (status === 'error') return <p className="text-sm text-slate-500">登録済みマップの一覧を読み込めませんでした（{error}）。</p>;
  if (maps.length === 0) return <p className="text-sm text-slate-500">登録済みのマップはありません。</p>;
  return (
    <ul className="flex flex-col gap-3">
      {maps.map((m) => (
        <li key={m.id}>
          <PresetCard entry={m} base={base} />
        </li>
      ))}
    </ul>
  );
}

function PresetCard({ entry, base }: { entry: PresetEntry; base: string | null }) {
  const loadingId = usePresetStore((s) => s.loadingId);
  const thumb = entry.thumbnailUrl && base ? resolvePresetAsset(entry.thumbnailUrl, base) : null;
  const loading = loadingId === entry.id;
  return (
    <button
      type="button"
      disabled={loadingId !== null}
      onClick={() => void openPreset(entry.id)}
      className="group flex w-full flex-col overflow-hidden rounded-lg border border-slate-700 bg-slate-800/60 text-left transition-colors hover:border-sky-500 hover:bg-slate-800 disabled:cursor-wait disabled:opacity-60"
      aria-label={`「${entry.title}」を開く`}
    >
      {thumb && (
        <img
          src={thumb}
          alt=""
          loading="lazy"
          className="aspect-[2/1] w-full border-b border-slate-700 bg-slate-950 object-cover [image-rendering:pixelated]"
        />
      )}
      <div className="flex flex-col gap-1 p-3">
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-medium text-slate-100">{entry.title}</span>
          <span className="shrink-0 text-xs text-sky-400 group-hover:underline">{loading ? '読み込み中…' : '開く →'}</span>
        </div>
        {entry.description && <p className="line-clamp-3 text-xs leading-relaxed text-slate-400">{entry.description}</p>}
        <PresetCredit entry={entry} />
      </div>
    </button>
  );
}

/** 作者・ライセンス（どちらもなければ何も出さない） */
export function PresetCredit({ entry, className = '' }: { entry: PresetEntry; className?: string }) {
  if (!entry.author && !entry.license) return null;
  return (
    <p className={`text-[11px] leading-relaxed text-slate-500 ${className}`}>
      {entry.author && <span>作者: {entry.author}</span>}
      {entry.author && entry.license && <span aria-hidden="true"> ・ </span>}
      {entry.license && <span>ライセンス: {entry.license}</span>}
    </p>
  );
}
