import { useEffect, useLayoutEffect } from 'react';
import { ColoringApp } from './components/coloring/ColoringApp';
import { HelpDialog } from './components/HelpDialog';
import { MapCanvas } from './components/map/MapCanvas';
import { SidePanel } from './components/panels/SidePanel';
import { StatusBar } from './components/StatusBar';
import { Toolbar } from './components/Toolbar';
import { Dialogs } from './components/ui/Dialogs';
import { Toasts } from './components/ui/Toasts';
import { useAppModeStore } from './store/appModeStore';
import { useAppStore } from './store/appStore';
import { bootPresets } from './store/presetActions';

export default function App() {
  const theme = useAppStore((s) => s.settings.theme);
  const coloring = useAppModeStore((s) => s.mode === 'coloring');
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  // 登録済みマップの一覧を読み、URL に ?map=<id> があればそのマップを開く（StrictMode の 2 回呼び出しでも 1 回だけ）
  useEffect(() => {
    void bootPresets();
  }, []);
  return (
    <div className="text-slate-200">
      {/* 球面計測の画面。塗り分けモードの間も、読み込んだ地図や計測の途中を失わないように、隠すだけで残しておく */}
      <div
        className="flex h-screen flex-col overflow-hidden bg-slate-950"
        inert={coloring}
        style={coloring ? { visibility: 'hidden' } : undefined}
      >
        <Toolbar />
        <div className="flex min-h-0 flex-1">
          <main className="relative min-w-0 flex-1">
            <MapCanvas />
          </main>
          <SidePanel />
        </div>
        <StatusBar />
        <Dialogs />
      </div>
      {coloring && <ColoringApp />}
      <HelpDialog />
      <Toasts />
    </div>
  );
}
