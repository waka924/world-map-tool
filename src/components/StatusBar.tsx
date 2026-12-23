import { keyToHex } from '../lib/color';
import { formatLatLon } from '../lib/geo/format';
import { PROJECTION_SHORT_LABELS } from '../lib/geo/projection';
import { ROLE_LABELS } from '../lib/model';
import { useAppStore, useCursorStore } from '../store/appStore';
import { usePresetStore } from '../store/presetStore';
import { PresetAttribution } from './PresetAttribution';

export function StatusBar() {
  const cursor = useCursorStore((s) => s.cursor);
  const zoom = useCursorStore((s) => s.zoom);
  const palette = useAppStore((s) => s.palette);
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const target = useAppStore((s) => s.target);
  const mode = useAppStore((s) => s.mode);
  const viewMode = useAppStore((s) => s.viewMode);
  const kind = useAppStore((s) => s.projection.kind);
  // 登録済みマップの出典（現実の地球なら NASA Visible Earth / Natural Earth）
  const attribution = usePresetStore((s) => s.current?.attribution);

  const hex = cursor?.key != null ? keyToHex(cursor.key) : null;
  const entry = hex ? palette[hex] : undefined;
  // 1 画像ピクセルあたりの赤道上の距離（目安）
  const kmPerPx = target ? (2 * Math.PI * radiusKm) / target.width : null;

  return (
    <footer className="flex h-7 shrink-0 items-center gap-5 overflow-hidden whitespace-nowrap border-t border-slate-800 bg-slate-900 px-3 font-mono text-[11px] text-slate-400">
      <span className="w-44 text-slate-200">{cursor ? formatLatLon(cursor) : '—'}</span>
      <span className="w-28">{cursor && cursor.x !== null ? `x ${cursor.x}, y ${cursor.y}` : 'x —, y —'}</span>
      <span className="flex min-w-28 flex-1 items-center gap-2 overflow-hidden">
        {hex ? (
          <>
            <span className="h-3 w-3 shrink-0 rounded-sm border border-white/30" style={{ background: hex }} />
            <span className="text-slate-200">{hex}</span>
            <span className="truncate font-sans text-slate-100">
              {entry?.name || <span className="text-slate-500">（名前未設定）</span>}
            </span>
            {entry?.category && <span className="truncate font-sans text-slate-400">［{entry.category}］</span>}
            {entry && entry.role !== 'land' && (
              <span
                className={`font-sans ${entry.role === 'sea' ? 'text-cyan-400' : entry.role === 'lake' ? 'text-emerald-400' : 'text-slate-500'}`}
              >
                {ROLE_LABELS[entry.role]}
              </span>
            )}
          </>
        ) : cursor && cursor.x !== null && cursor.alpha === 0 ? (
          <span className="font-sans text-slate-500">透過（α=0）</span>
        ) : null}
      </span>
      <span className="hidden font-sans lg:inline">
        {viewMode === 'projection' ? `${PROJECTION_SHORT_LABELS[kind]}・` : ''}
        {mode === 'select' ? '選択' : mode === 'distance' ? '2点距離' : mode === 'area' ? '範囲指定' : 'ポリライン'}
      </span>
      <span title={viewMode === 'projection' ? '投影中心での 画面ピクセル / 画像ピクセル' : '画面ピクセル / 画像ピクセル'}>
        倍率 {(zoom * 100).toFixed(zoom < 1 ? 1 : 0)}%{viewMode === 'projection' ? '（中心）' : ''}
      </span>
      {kmPerPx !== null && <span title="赤道上で 1 ピクセルあたりの距離">1px≈{kmPerPx.toFixed(2)}km（赤道）</span>}
      <span title="惑星半径">R={radiusKm.toLocaleString('ja-JP', { maximumFractionDigits: 6 })} km</span>
      {target && (
        <PresetAttribution items={attribution} className="min-w-24 max-w-[24rem] shrink truncate font-sans text-[10px] text-slate-500" />
      )}
    </footer>
  );
}
