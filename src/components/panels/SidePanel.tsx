import { useAppStore, type PanelTab } from '../../store/appStore';
import { AreaPanel } from './AreaPanel';
import { CoastPanel } from './CoastPanel';
import { MaritimePanel } from './MaritimePanel';
import { MeasurementPanel } from './MeasurementPanel';
import { ProjectionPanel } from './ProjectionPanel';
import { SelectionBar } from './SelectionBar';

/** 見出しは幅に余裕があれば正式名、狭ければ短い名前（正式名はツールチップ） */
const TABS: { id: PanelTab; label: string; short: string }[] = [
  { id: 'area', label: '面積・パレット', short: '面積' },
  { id: 'coast', label: '海岸線・湖岸線', short: '海岸線' },
  { id: 'maritime', label: '領海・EEZ', short: '領海・EEZ' },
  { id: 'measure', label: '計測リスト', short: '計測' },
  { id: 'projection', label: '図法・書き出し', short: '図法・出力' },
];

export function SidePanel() {
  const tab = useAppStore((s) => s.tab);
  const setTab = useAppStore((s) => s.setTab);
  const measureCount = useAppStore((s) => s.measurements.length + s.boundaryRecords.length);
  return (
    <aside className="@container flex w-[clamp(360px,30vw,520px)] shrink-0 flex-col border-l border-slate-800 bg-slate-900">
      <div role="tablist" className="flex shrink-0 border-b border-slate-800">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            aria-label={t.label}
            title={t.label}
            onClick={() => setTab(t.id)}
            className={`min-w-0 flex-1 whitespace-nowrap border-b-2 px-0.5 py-2.5 text-xs font-medium transition-colors ${
              tab === t.id ? 'border-sky-500 text-slate-50' : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <span className="@min-[500px]:hidden">{t.short}</span>
            <span className="hidden @min-[500px]:inline">{t.label}</span>
            {t.id === 'measure' && measureCount > 0 && <span className="ml-1 text-slate-500">({measureCount})</span>}
          </button>
        ))}
      </div>
      <SelectionBar />
      <div className="min-h-0 flex-1">
        {tab === 'area' && <AreaPanel />}
        {tab === 'coast' && <CoastPanel />}
        {tab === 'maritime' && <MaritimePanel />}
        {tab === 'measure' && <MeasurementPanel />}
        {tab === 'projection' && <ProjectionPanel />}
      </div>
    </aside>
  );
}
