/**
 * 海岸線・湖岸線・国境の描画レイヤー（地図・図法ビュー・PNG 書き出しで共通）。
 */

import type { GroupMeasure } from '../../lib/coast/boundary';
import { CATEGORY_COLORS } from '../../lib/coast/categories';
import type { AppState, BoundaryRecord, BoundaryResult } from '../../store/appStore';
import type { CoastLines } from './coastPaths';

export interface BoundaryLayer {
  lines: CoastLines;
  color: string;
  /** 線の太さ（CSS px） */
  width: number;
  /** 0〜1。強調していない区間は薄く描く */
  alpha: number;
}

function groupMatches(g: GroupMeasure, h: AppState['coastView']['highlight']): boolean {
  if (!h) return true;
  if (h.by === 'cat') return g.cat === h.cat;
  if (h.cat && g.cat !== h.cat) return false;
  return h.by === 'nb' ? g.nb === h.value : g.reg === h.value;
}

function resultLayers(b: BoundaryResult | null, s: AppState, width: number, useHighlight: boolean): BoundaryLayer[] {
  if (!b || b.targetId !== s.target?.id || b.groups.length === 0) return [];
  const out: BoundaryLayer[] = [];
  // マウスを乗せている行の強調が、クリックで固定した強調より優先
  const h = useHighlight ? (s.boundaryHover ?? s.coastView.highlight) : null;
  for (const g of b.groups) {
    if (g.pointCount === 0) continue;
    const hit = groupMatches(g, h);
    // 非表示の種別でも、行を選んで強調している国境・相手は描く
    if (!s.coastView.show[g.cat] && !(h && h.by !== 'cat' && hit)) continue;
    out.push({
      lines: g,
      color: CATEGORY_COLORS[g.cat],
      width: h && hit ? width + 1.25 : width,
      alpha: h && !hit ? 0.3 : 1,
    });
  }
  // 強調した区間を最後に描いて上に出す
  if (h) out.sort((a, b2) => a.alpha - b2.alpha);
  return out;
}

const recordLinesCache = new WeakMap<object, CoastLines>();

function recordLayers(r: BoundaryRecord, s: AppState): BoundaryLayer[] {
  if (!r.visible || !r.lines) return [];
  const out: BoundaryLayer[] = [];
  for (const l of r.lines) {
    if (!s.coastView.show[l.cat]) continue;
    let lines = recordLinesCache.get(l);
    if (!lines) {
      const offsets = Uint32Array.from(l.offsets);
      lines = { latlon: Float64Array.from(l.latlon), offsets, closed: new Uint8Array(Math.max(0, offsets.length - 1)) };
      recordLinesCache.set(l, lines);
    }
    out.push({ lines, color: CATEGORY_COLORS[l.cat], width: 1.5, alpha: 0.85 });
  }
  return out;
}

/** いまの状態で描く境界レイヤー（保存済み → 選択中の水域 → 選択中の国 の順に重ねる） */
export function buildBoundaryLayers(s: AppState): BoundaryLayer[] {
  const out: BoundaryLayer[] = [];
  for (const r of s.boundaryRecords) out.push(...recordLayers(r, s));
  // 計測結果は海岸線タブを開いているときと、選択中の国の結果だけ表示する
  const coastTab = s.tab === 'coast';
  if (coastTab && s.selectedWaterId !== null) out.push(...resultLayers(s.waterBoundary, s, 2, false));
  const b = s.boundary;
  if (b && (coastTab || (b.subject.kind === 'color' && b.subject.key === s.selectedKey))) {
    out.push(...resultLayers(b, s, 2, coastTab));
  }
  return out;
}
