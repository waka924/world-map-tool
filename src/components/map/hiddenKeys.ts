/**
 * 「海・湖を透過表示」で透明にする色の集合。
 * レンダラーは Set の同一性で LUT の書き換え要否を判断するので、パレットと計測対象が変わったときだけ作り直す。
 */

import { keyToHex } from '../../lib/color';
import type { AppState } from '../../store/appStore';

let memo: { palette: unknown; target: unknown; set: ReadonlySet<number> } | null = null;

export function waterHiddenKeys(s: Pick<AppState, 'settings' | 'target' | 'palette'>): ReadonlySet<number> | null {
  if (!s.settings.transparentWater || !s.target) return null;
  if (!memo || memo.palette !== s.palette || memo.target !== s.target) {
    const set = new Set<number>();
    for (const c of s.target.stats.colors) {
      const r = s.palette[keyToHex(c.key)]?.role;
      if (r === 'sea' || r === 'lake') set.add(c.key);
    }
    memo = { palette: s.palette, target: s.target, set };
  }
  return memo.set;
}
