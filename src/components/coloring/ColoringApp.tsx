import { useState, type DragEvent } from 'react';
import { useAppStore } from '../../store/appStore';
import { openColoringPng } from '../../store/coloringActions';
import { ColoringCanvas } from './ColoringCanvas';
import { ColoringPanel } from './ColoringPanel';
import { ColoringStatusBar } from './ColoringStatusBar';
import { ColoringToolbar } from './ColoringToolbar';

/** 白地図塗り分けモードの画面（球面計測の画面とは状態も Worker も別） */
export function ColoringApp() {
  const [over, setOver] = useState(false);
  const isFile = (e: DragEvent) => e.dataTransfer.types.includes('Files');
  return (
    <div
      className="fixed inset-0 flex flex-col overflow-hidden bg-slate-950 text-slate-200"
      data-testid="coloring-app"
      onDragOver={(e) => {
        if (!isFile(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!isFile(e)) return;
        e.preventDefault();
        setOver(false);
        const file = [...e.dataTransfer.files].find((f) => f.type === 'image/png' || /\.png$/i.test(f.name));
        if (file) void openColoringPng(file);
        else useAppStore.getState().toast('error', 'PNG ファイルをドロップしてください。');
      }}
    >
      <ColoringToolbar />
      <div className="flex min-h-0 flex-1">
        <main className="relative min-w-0 flex-1">
          <ColoringCanvas />
          {over && (
            <div className="pointer-events-none absolute inset-3 flex items-center justify-center rounded-xl border-2 border-dashed border-sky-500 bg-sky-500/10 text-lg font-medium text-sky-200">
              ドロップして白地図を開く
            </div>
          )}
        </main>
        <ColoringPanel />
      </div>
      <ColoringStatusBar />
    </div>
  );
}
