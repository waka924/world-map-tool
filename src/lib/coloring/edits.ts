/**
 * 手動の調整（除外・グループ・ピン留め）と、区画を抽出し直したときの引き継ぎ。
 * 区画の番号は抽出のたびに変わるので、各区画の内側の代表点が新しくどの区画に入ったかで対応づける。
 */

import type { Segmentation } from './segment';

export interface RegionEdits {
  /** 除外を自動の判定から変えた区画（区画 → 除外するか） */
  exclude: ReadonlyMap<number, boolean>;
  /** 区画 → グループの番号（1 から） */
  group: ReadonlyMap<number, number>;
  /** 区画 → 固定した色のスロット。グループでは代表のどれか 1 つに付いていれば全体に効く */
  pin: ReadonlyMap<number, number>;
}

export const NO_EDITS: RegionEdits = { exclude: new Map(), group: new Map(), pin: new Map() };

type Seg = Pick<Segmentation, 'width' | 'count' | 'owner' | 'dist' | 'touchesEdge' | 'anchorX' | 'anchorY'>;

/** 除外するか：手動の指定があればそれ、なければ「外周に接する区画」 */
export function isExcluded(seg: Pick<Segmentation, 'touchesEdge'>, edits: RegionEdits, region: number): boolean {
  return edits.exclude.get(region) ?? seg.touchesEdge[region] === 1;
}

/** 抽出し直したあとの区画へ、調整を移す */
export function remapEdits(edits: RegionEdits, from: Seg, to: Seg): RegionEdits {
  if (edits.exclude.size + edits.group.size + edits.pin.size === 0 || from.width !== to.width) return NO_EDITS;
  const map = (r: number): number => {
    const i = from.anchorY[r] * from.width + from.anchorX[r];
    return i >= 0 && to.dist[i] === 0 ? to.owner[i] : 0;
  };
  const move = <T>(m: ReadonlyMap<number, T>): Map<number, T> => {
    const out = new Map<number, T>();
    for (const [r, v] of m) {
      const t = map(r);
      if (t) out.set(t, v);
    }
    return out;
  };
  const group = move(edits.group);
  dropSingles(group);
  return { exclude: move(edits.exclude), group, pin: move(edits.pin) };
}

/** 1 つしか入っていないグループをなくす */
export function dropSingles(group: Map<number, number>): void {
  const size = new Map<number, number>();
  for (const g of group.values()) size.set(g, (size.get(g) ?? 0) + 1);
  for (const [r, g] of group) if (size.get(g) === 1) group.delete(r);
}
