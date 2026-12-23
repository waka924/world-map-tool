import { useEffect, useState } from 'react';
import { EARTH_MEAN_RADIUS_KM } from '../lib/geo/constants';
import { exportMeasurements, exportPalette, pickAndImportMeasurements, pickAndImportPalette, pickImage } from '../store/actions';
import { useAppStore, type Mode, type ViewMode } from '../store/appStore';
import { copyPresetShareLink } from '../store/presetActions';
import { usePresetStore } from '../store/presetStore';
import { useUiStore } from '../store/uiStore';
import { AppModeSwitch } from './AppModeSwitch';
import { PresetBadge } from './PresetBadge';
import { GridStepSelect } from './GridStepSelect';
import { LayerPanel } from './panels/LayerPanel';
import { HighlightControls } from './selectionInfo';
import { MenuItem, MenuLabel, Popover } from './ui/Popover';

const MODES: { mode: Mode; label: string; key: string; title: string }[] = [
  {
    mode: 'select',
    label: '選択',
    key: 'V',
    title: '国・管区をクリックして選択・名前付け',
  },
  { mode: 'distance', label: '2点距離', key: 'D', title: '2 点間の大円距離' },
  {
    mode: 'polyline',
    label: 'ポリライン',
    key: 'P',
    title: '河川・海岸線・街道などの折れ線計測',
  },
];

const VIEWS: { view: ViewMode; label: string; title: string }[] = [
  {
    view: 'map',
    label: '2D 地図',
    title: '正距円筒図法の元画像をそのまま表示（G で切替）',
  },
  {
    view: 'projection',
    label: '図法ビュー',
    title: 'ランベルト正積方位・正距方位・3D 地球儀で表示（G で切替）',
  },
];

export function Toolbar() {
  const mode = useAppStore((s) => s.mode);
  const setMode = useAppStore((s) => s.setMode);
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const hasTarget = useAppStore((s) => s.target !== null);
  const overlayCount = useAppStore((s) => s.overlays.length);
  const viewMode = useAppStore((s) => s.viewMode);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const presetOpen = usePresetStore((s) => s.current !== null);
  const setHelpOpen = useUiStore((s) => s.setHelpOpen);

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-slate-800 bg-slate-900 px-3 min-[1560px]:gap-3">
      <div className="flex shrink-0 items-center gap-2 min-[1560px]:pr-2">
        <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className="h-6 w-6" />
        <AppModeSwitch compact />
      </div>

      <nav className="flex shrink-0 items-center rounded-lg bg-slate-800/80 p-0.5" aria-label="モード">
        {MODES.map((m) => {
          const active = mode === m.mode;
          return (
            <button
              key={m.mode}
              type="button"
              title={`${m.title}（${m.key}）`}
              onClick={() => setMode(m.mode)}
              className={`whitespace-nowrap rounded-md px-2 py-1 text-sm transition-colors min-[1560px]:px-3 ${
                active ? 'bg-sky-600 text-white shadow' : 'text-slate-300 hover:bg-slate-700 hover:text-slate-50'
              }`}
            >
              {m.label}
              <kbd className="ml-1.5 hidden text-[10px] opacity-60 min-[1560px]:inline">{m.key}</kbd>
            </button>
          );
        })}
      </nav>

      <nav className="flex shrink-0 items-center rounded-lg bg-slate-800/80 p-0.5" aria-label="表示">
        {VIEWS.map((v) => {
          const active = viewMode === v.view;
          return (
            <button
              key={v.view}
              type="button"
              title={v.title}
              onClick={() => setViewMode(v.view)}
              className={`whitespace-nowrap rounded-md px-2 py-1 text-sm transition-colors min-[1560px]:px-3 ${
                active ? 'bg-indigo-600 text-white shadow' : 'text-slate-300 hover:bg-slate-700 hover:text-slate-50'
              }`}
            >
              {v.label}
            </button>
          );
        })}
      </nav>

      <div className="h-6 w-px bg-slate-700" />

      <Popover
        label={
          <span>
            レイヤー
            {overlayCount > 0 ? ` (${overlayCount + (hasTarget ? 1 : 0)})` : ''}
          </span>
        }
      >
        {() => <LayerPanel />}
      </Popover>

      <Popover label="表示">
        {() => (
          <div className="w-64 p-2 text-sm text-slate-200">
            <label className="flex items-center justify-between gap-2 py-1">
              <span>経緯線グリッド</span>
              <input type="checkbox" checked={settings.showGrid} onChange={(e) => updateSettings({ showGrid: e.target.checked })} />
            </label>
            <label className="flex items-center justify-between gap-2 py-1">
              <span className="text-slate-400">間隔</span>
              <GridStepSelect value={settings.gridStep} onChange={(v) => updateSettings({ gridStep: v })} />
            </label>
            <div className="my-1 border-t border-slate-700" />
            <div className="py-1">
              <div className="mb-1">選択ハイライト（蛍光ペン）</div>
              <HighlightControls />
              <p className="mt-1 text-xs leading-relaxed text-slate-500">
                選択中の国・管区・水域を半透明の蛍光色で塗り、境界を蛍光色で縁取ります（点滅なし）。領土の色と重なって見にくいときは色を変えてください。
              </p>
            </div>
            <label className="flex items-center justify-between gap-2 py-1" title="選択中の対象は常に蛍光色で静止表示します。">
              <span>選択中の色以外を目立たなくする</span>
              <input type="checkbox" checked={settings.dimOthers} onChange={(e) => updateSettings({ dimOthers: e.target.checked })} />
            </label>
            <p className="text-xs leading-relaxed text-slate-500">
              ダークテーマでは暗く、ライトテーマでは薄くします（2D 地図・図法ビュー共通）。
            </p>
            <div className="my-1 border-t border-slate-700" />
            <label className="flex items-center justify-between gap-2 py-1" title="表示のみの設定です。面積計算には影響しません。">
              <span>ドットをくっきり表示</span>
              <input type="checkbox" checked={settings.pixelated} onChange={(e) => updateSettings({ pixelated: e.target.checked })} />
            </label>
            <p className="text-xs leading-relaxed text-slate-500">
              オフにすると縮小・拡大時になめらかに補間して表示します（色の判定・面積計算は常に生のピクセル値）。
            </p>
            <label className="flex items-center justify-between gap-2 py-1" title="表示のみの設定です。計測には影響しません。">
              <span>海・湖を透過表示</span>
              <input
                type="checkbox"
                checked={settings.transparentWater}
                onChange={(e) => updateSettings({ transparentWater: e.target.checked })}
              />
            </label>
            <p className="text-xs leading-relaxed text-slate-500">
              役割が「海」「湖」の色を透明にして、陸だけを表示します（図法ビュー・書き出しにも反映）。
            </p>
            <div className="my-1 border-t border-slate-700" />
            <p className="text-xs leading-relaxed text-slate-500">
              ホイール: ズーム / ドラッグ・Space＋ドラッグ・中ボタン: パン（図法ビューでは方位固定の移動、または自由回転）/ 図法ビューで
              Shift＋ドラッグ: 方位を回す / F: 全体表示・選択にフィット / G: 2D⇔図法 / N:
              北を上に。選択中は選択固定（クリックで切り替わりません）。解除は「解除 ×」ボタンで
            </p>
          </div>
        )}
      </Popover>

      <RadiusInput />

      <div className="ml-auto flex min-w-0 items-center gap-1">
        <PresetBadge />
        <ThemeToggle />
        <button
          type="button"
          onClick={() => setHelpOpen(true)}
          title="使い方（ヘルプ）"
          aria-label="使い方（ヘルプ）"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-slate-700 text-sm font-semibold text-slate-300 hover:bg-slate-800 hover:text-slate-50"
        >
          ？
        </button>
        <Popover label="ファイル" align="right">
          {(close) => (
            <>
              <MenuLabel>地図画像</MenuLabel>
              <MenuItem
                onClick={() => {
                  close();
                  void pickImage('target');
                }}
              >
                計測対象レイヤーを開く…
              </MenuItem>
              <MenuItem
                onClick={() => {
                  close();
                  void pickImage('overlay');
                }}
              >
                参照オーバーレイを追加…
              </MenuItem>
              {presetOpen && (
                <>
                  <MenuLabel>登録済みマップ</MenuLabel>
                  <MenuItem
                    onClick={() => {
                      close();
                      void copyPresetShareLink();
                    }}
                  >
                    このマップの共有リンクをコピー
                  </MenuItem>
                </>
              )}
              <MenuLabel>パレット（色と名前の対応）</MenuLabel>
              <MenuItem
                onClick={() => {
                  close();
                  void pickAndImportPalette();
                }}
              >
                palette.json を読み込む…
              </MenuItem>
              <MenuItem
                onClick={() => {
                  close();
                  exportPalette();
                }}
              >
                palette.json を書き出す
              </MenuItem>
              <MenuLabel>計測データ</MenuLabel>
              <MenuItem
                onClick={() => {
                  close();
                  void pickAndImportMeasurements();
                }}
              >
                measurements.json を読み込む…
              </MenuItem>
              <MenuItem
                onClick={() => {
                  close();
                  exportMeasurements();
                }}
              >
                measurements.json を書き出す
              </MenuItem>
            </>
          )}
        </Popover>
      </div>
    </header>
  );
}

function RadiusInput() {
  const radius = useAppStore((s) => s.settings.radiusKm);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const [text, setText] = useState(String(radius));
  useEffect(() => setText(String(radius)), [radius]);

  const commit = () => {
    const v = Number(text.replace(/,/g, ''));
    if (Number.isFinite(v) && v > 0) updateSettings({ radiusKm: v });
    else setText(String(radius));
  };
  const isDefault = radius === EARTH_MEAN_RADIUS_KM;

  return (
    <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm" title="惑星半径（面積・距離の計算に使用）">
      <span className="text-slate-400">半径</span>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            setText(String(radius));
            (e.target as HTMLInputElement).blur();
          }
        }}
        inputMode="decimal"
        className="w-24 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-right font-mono text-slate-100 outline-none focus:border-sky-500"
      />
      <span className="text-slate-400">km</span>
      <button
        type="button"
        disabled={isDefault}
        onClick={() => updateSettings({ radiusKm: EARTH_MEAN_RADIUS_KM })}
        className={`rounded px-1.5 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-50 disabled:opacity-30 ${isDefault ? 'hidden min-[1560px]:inline' : ''}`}
        title={`地球の平均半径 ${EARTH_MEAN_RADIUS_KM} km に戻す`}
      >
        リセット
      </button>
    </div>
  );
}

/** ライト／ダークの切り替え（設定はブラウザに保存される） */
export function ThemeToggle() {
  const theme = useAppStore((s) => s.settings.theme);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const next = theme === 'light' ? 'dark' : 'light';
  return (
    <button
      type="button"
      onClick={() => updateSettings({ theme: next })}
      title={theme === 'light' ? 'ダークモードに切り替え' : 'ライトモードに切り替え'}
      aria-label={theme === 'light' ? 'ダークモードに切り替え' : 'ライトモードに切り替え'}
      className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-700 px-2 py-1 text-sm text-slate-300 hover:bg-slate-800"
    >
      <span aria-hidden="true">{theme === 'light' ? '☀' : '☾'}</span>
      <span className="hidden min-[1560px]:inline">{theme === 'light' ? 'ライト' : 'ダーク'}</span>
    </button>
  );
}
