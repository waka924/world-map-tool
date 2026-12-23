import { hexToKey } from '../../lib/color';
import { isExcluded } from '../../lib/coloring/edits';
import { membersOf } from '../../store/coloringActions';
import { colorOfSlot, slotCount, type ColoringState } from '../../store/coloringStore';
import { FLAG, LUT_WIDTH } from './coloringRenderer';

/** 区画ごとの表示色と強調（GPU に渡す表） */
export function buildColoringLut(
  s: Pick<ColoringState, 'seg' | 'edits' | 'result' | 'prefs' | 'tool' | 'selected' | 'activeGroup'>,
  hover: number,
): Uint8Array {
  const count = s.seg?.data.count ?? 0;
  const out = new Uint8Array(LUT_WIDTH * 4 * Math.ceil((count + 1) / LUT_WIDTH));
  if (!s.seg) return out;
  const colors = Array.from({ length: slotCount(s) }, (_, i) => hexToKey(colorOfSlot(s.prefs, i)) ?? 0);
  const slots = s.result?.slots;
  for (let r = 1; r <= count; r++) {
    const slot = slots?.[r] ?? -1;
    const o = r * 4;
    if (slot >= 0) {
      const c = colors[slot];
      out[o] = (c >> 16) & 255;
      out[o + 1] = (c >> 8) & 255;
      out[o + 2] = c & 255;
      out[o + 3] = FLAG.painted;
    } else if (s.tool === 'exclude' && isExcluded(s.seg.data, s.edits, r)) out[o + 3] = FLAG.hatched;
  }
  const mark = (regions: Iterable<number>, flag: number) => {
    for (const r of regions) if (r > 0 && r <= count) out[r * 4 + 3] |= flag;
  };
  if (hover) mark(membersOf(s.edits, hover), FLAG.hover);
  if (s.activeGroup !== null) mark([...s.edits.group].filter(([, g]) => g === s.activeGroup).map(([r]) => r), FLAG.group); // prettier-ignore
  if (s.selected && s.tool === 'inspect') {
    mark(membersOf(s.edits, s.selected), FLAG.selected);
    const node = s.result?.nodeOf[s.selected] ?? -1;
    if (s.result && node >= 0) {
      const around = new Set(s.result.adj[node]);
      for (let r = 1; r <= count; r++) if (around.has(s.result.nodeOf[r])) out[r * 4 + 3] |= FLAG.neighbor;
    }
  }
  return out;
}
