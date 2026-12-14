import { keyToHex } from '../lib/color';
import { HIGHLIGHT_PRESETS, MAX_HIGHLIGHT_OPACITY, MIN_HIGHLIGHT_OPACITY, presetName } from '../lib/highlight';
import { ROLE_SHORT } from '../lib/model';
import { autoLandKind, DEFAULT_CONTINENT_MIN_KM2, LAND_KIND_LABELS, type LandKind } from '../lib/land/landTable';
import { WATER_KIND_LABELS } from '../lib/water/waterTable';
import { useAppStore } from '../store/appStore';
import { roleOfKey, waterKindOf, waterNameOf } from '../store/boundaryActions';
import { useLandStore } from '../store/landStore';
import { clearSelectionNow } from '../store/selectionActions';

/** 選択中の対象（色・水塊・陸塊）の表示用の情報 */
export interface SelectionInfo {
  kind: 'color' | 'water' | 'land';
  name: string;
  named: boolean;
  /** 色見本 */
  swatch: string;
  /** 色コード（#RRGGBB）または水塊の番号（#n） */
  code: string;
  /** 役割・種別の短いラベル */
  badge: string;
}

export function useSelectionInfo(): SelectionInfo | null {
  const selectedKey = useAppStore((s) => s.selectedKey);
  const selectedWaterId = useAppStore((s) => s.selectedWaterId);
  const entry = useAppStore((s) => (s.selectedKey !== null ? s.palette[keyToHex(s.selectedKey)] : undefined));
  const body = useAppStore((s) =>
    s.selectedWaterId !== null && s.water?.status === 'ready' ? s.water.bodies[s.selectedWaterId] : undefined,
  );
  const waterMeta = useAppStore((s) => s.waterMeta);
  useAppStore((s) => s.palette);
  const selectedLandId = useAppStore((s) => s.selectedLandId);
  const selectedLandSeed = useAppStore((s) => s.selectedLandSeed);
  const landStats = useLandStore((s) => (s.result?.status === 'ready' ? s.result.stats : null));
  const landMeta = useLandStore((s) => (selectedLandSeed ? s.meta[selectedLandSeed] : undefined));
  const landSettings = useLandStore((s) => s.settings);
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const water = useAppStore((s) => s.water);
  if (selectedKey !== null) {
    const hex = keyToHex(selectedKey);
    const name = entry?.name ?? '';
    return {
      kind: 'color',
      name: name || '（名前未設定）',
      named: !!name,
      swatch: hex,
      code: hex,
      badge: ROLE_SHORT[roleOfKey(selectedKey)],
    };
  }
  if (selectedWaterId !== null) {
    if (!body)
      return {
        kind: 'water',
        name: `水域 #${selectedWaterId + 1}`,
        named: false,
        swatch: '#64748b',
        code: `#${selectedWaterId + 1}`,
        badge: '水域',
      };
    return {
      kind: 'water',
      name: waterNameOf(body, waterMeta),
      named: !!waterMeta[body.seedKey]?.name,
      swatch: keyToHex(body.colors[0] ?? 0),
      code: `#${body.id + 1}`,
      badge: WATER_KIND_LABELS[waterKindOf(body, waterMeta)],
    };
  }
  if (selectedLandId !== null) {
    const i = selectedLandId;
    const ok = landStats && i < landStats.count;
    // 種別：手動指定 → 自動判定（面積と接する水塊）
    let kind: LandKind = landMeta?.kind ?? 'island';
    if (!landMeta?.kind && ok) {
      const area = landStats.areaUnit[i] * radiusKm * radiusKm;
      let lakeOnly = landStats.waterStart[i + 1] > landStats.waterStart[i];
      for (let j = landStats.waterStart[i]; lakeOnly && j < landStats.waterStart[i + 1]; j++) {
        const b = water?.status === 'ready' ? water.bodies[landStats.waterIds[j]] : undefined;
        if (!b || waterKindOf(b, waterMeta) !== 'lake') lakeOnly = false;
      }
      kind = autoLandKind(area, lakeOnly, landSettings.continentMinKm2 || DEFAULT_CONTINENT_MIN_KM2);
    }
    const mainKey = ok && landStats.colorStart[i + 1] > landStats.colorStart[i] ? landStats.colorKey[landStats.colorStart[i]] : -1;
    return {
      kind: 'land',
      name: landMeta?.name || `${LAND_KIND_LABELS[kind]} #${i + 1}`,
      named: !!landMeta?.name,
      swatch: mainKey >= 0 ? keyToHex(mainKey) : '#64748b',
      code: `#${i + 1}`,
      badge: LAND_KIND_LABELS[kind],
    };
  }
  return null;
}

/** 「解除 ×」ボタン（選択の解除はこのボタンだけ） */
export function ClearSelectionButton({ className, strong }: { className?: string; strong?: boolean }) {
  return (
    <button
      type="button"
      onClick={() => clearSelectionNow()}
      data-testid="clear-selection"
      className={
        className ??
        (strong
          ? 'flex shrink-0 items-center gap-1 rounded-md bg-rose-600 px-2 py-0.5 text-xs font-semibold text-white shadow hover:bg-rose-500'
          : 'flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-slate-300 hover:bg-slate-700 hover:text-slate-50')
      }
      title="選択を解除する（選択中は、地図や一覧のクリックで選択が切り替わりません）"
      aria-label="選択を解除"
    >
      解除 <span aria-hidden="true">×</span>
    </button>
  );
}

/** 「選択固定中」の控えめなバッジ */
export function LockBadge() {
  return (
    <span
      className="shrink-0 rounded border border-slate-600/70 px-1 text-[10px] leading-4 text-slate-400"
      title="選択固定中：地図や一覧をクリック・ホバーしても選択は切り替わりません。ほかを選ぶには「解除 ×」を押してください。"
    >
      🔒 固定中
    </span>
  );
}

/** 選択ハイライト（蛍光ペン風）の色プリセットと不透明度 */
export function HighlightControls({ compact }: { compact?: boolean }) {
  const color = useAppStore((s) => s.settings.highlightColor);
  const opacity = useAppStore((s) => s.settings.highlightOpacity);
  const updateSettings = useAppStore((s) => s.updateSettings);
  return (
    <div className={compact ? 'space-y-1.5 p-2 text-xs' : 'space-y-1.5'} data-testid="highlight-controls">
      <div className="flex items-center gap-1.5" role="radiogroup" aria-label="ハイライトの色">
        {HIGHLIGHT_PRESETS.map((p) => {
          const on = p.hex === color.toUpperCase();
          return (
            <button
              key={p.hex}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={p.name}
              title={`${p.name} ${p.hex}`}
              onClick={() => updateSettings({ highlightColor: p.hex })}
              className={`h-5 w-5 rounded-full border-2 ${on ? 'border-slate-50 ring-2 ring-sky-500' : 'border-slate-600 hover:border-slate-300'}`}
              style={{ background: p.hex }}
            />
          );
        })}
        <span className="ml-1 text-[11px] text-slate-400">{presetName(color) ?? color}</span>
      </div>
      <label className="flex items-center gap-2 text-[11px] text-slate-400">
        <span className="shrink-0">塗りの濃さ</span>
        <input
          type="range"
          min={MIN_HIGHLIGHT_OPACITY}
          max={MAX_HIGHLIGHT_OPACITY}
          step={0.05}
          value={opacity}
          onChange={(e) => updateSettings({ highlightOpacity: Number(e.target.value) })}
          className="min-w-0 flex-1"
          aria-label="ハイライトの塗りの不透明度"
        />
        <span className="w-8 text-right font-mono">{Math.round(opacity * 100)}%</span>
      </label>
    </div>
  );
}
