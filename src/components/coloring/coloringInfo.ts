import { isExcluded } from '../../lib/coloring/edits';
import { membersOf } from '../../store/coloringActions';
import { colorOfSlot, type ColoringState } from '../../store/coloringStore';

export interface RegionInfo {
  region: number;
  excluded: boolean;
  /** 色のスロット（−1 = なし） */
  slot: number;
  hex: string | null;
  neighbors: number;
  group: number | null;
  members: number;
  pinned: boolean;
  /** 画素数（グループなら合計） */
  area: number;
}

/** 区画 1 つの、ステータス表示用の情報 */
export function regionInfoOf(s: Pick<ColoringState, 'seg' | 'edits' | 'result' | 'prefs'>, region: number): RegionInfo | null {
  if (!s.seg || region <= 0 || region > s.seg.data.count) return null;
  const members = membersOf(s.edits, region);
  const slot = s.result?.slots[region] ?? -1;
  const node = s.result?.nodeOf[region] ?? -1;
  return {
    region,
    excluded: isExcluded(s.seg.data, s.edits, region),
    slot,
    hex: slot >= 0 ? colorOfSlot(s.prefs, slot) : null,
    neighbors: node >= 0 ? s.result!.adj[node].length : 0,
    group: s.edits.group.get(region) ?? null,
    members: members.length,
    pinned: s.edits.pin.has(region),
    area: members.reduce((a, r) => a + s.seg!.data.area[r], 0),
  };
}
