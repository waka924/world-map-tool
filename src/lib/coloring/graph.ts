/**
 * 区画の隣接グラフ。点 = 塗る区画（グループ化した区画はまとめて 1 点）、辺 = 境界線をはさんで接している組。
 */

/** 既定の「隣接とみなす最小の共有境界」。角の 1 点で接するだけの区画を隣とみなさない */
export const DEFAULT_MIN_SHARED = 3;

export interface GraphInput {
  /** 区画の数（番号は 1..count） */
  count: number;
  area: ArrayLike<number>;
  /** [a, b, 接した画素対の数] の並び */
  contacts: ArrayLike<number>;
  /** 区画ごとの除外（1 = 塗らない） */
  excluded: ArrayLike<number>;
  /** 区画ごとのグループの番号（0 = なし）。同じ番号は 1 つの行政区画として同じ色にする */
  group: ArrayLike<number>;
  minSharedBorderPx: number;
}

export interface RegionGraph {
  /** 区画 → 点の番号（−1 = 除外） */
  nodeOf: Int32Array<ArrayBuffer>;
  /** 点の数 */
  n: number;
  area: Float64Array<ArrayBuffer>;
  /** 点ごとの隣の点（昇順） */
  adj: Int32Array[];
  edges: number;
}

export function buildRegionGraph(input: GraphInput): RegionGraph {
  const { count, contacts, excluded, group } = input;
  const nodeOf = new Int32Array(count + 1).fill(-1);
  const areas: number[] = [];
  const nodeOfGroup = new Map<number, number>();
  for (let r = 1; r <= count; r++) {
    if (excluded[r]) continue;
    const g = group[r];
    let node = g ? nodeOfGroup.get(g) : undefined;
    if (node === undefined) {
      node = areas.length;
      areas.push(0);
      if (g) nodeOfGroup.set(g, node);
    }
    nodeOf[r] = node;
    areas[node] += input.area[r];
  }
  const sets = areas.map(() => new Set<number>());
  // しきい値は区画の組ごとに見る（グループの中の「角で接しただけ」を足し合わせて隣とみなさない）
  for (let i = 0; i < contacts.length; i += 3) {
    if (contacts[i + 2] < input.minSharedBorderPx) continue;
    const a = nodeOf[contacts[i]];
    const b = nodeOf[contacts[i + 1]];
    if (a < 0 || b < 0 || a === b) continue;
    sets[a].add(b);
    sets[b].add(a);
  }
  let edges = 0;
  const adj = sets.map((s) => {
    edges += s.size;
    return Int32Array.from(s).sort();
  });
  return { nodeOf, n: areas.length, area: Float64Array.from(areas), adj, edges: edges / 2 };
}
