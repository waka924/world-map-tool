/**
 * 隣り合う点が同じ色にならないグラフ彩色。すべて非再帰。
 *
 * - DSATUR（隣で使われている色の種類が多い点から順に塗る）＋ 手数の上限つきバックトラッキング
 * - 使える色が複数あるときは、その時点の累計面積がいちばん小さい色。ほぼ同じなら seed の乱数で決める
 * - 指定の色数で塗れない（または手数の上限まで探しても見つからない）ときは 1 色ずつ増やす。
 *   「最大次数 + 1」色あれば必ず塗れるので、必ず終わる
 */

export interface ColorProblem {
  /** 点ごとの隣の点 */
  adj: ArrayLike<number>[];
  /** 点ごとの面積 */
  area: ArrayLike<number>;
  /** 点ごとに固定する色（−1 = 固定しない） */
  pins?: ArrayLike<number>;
  /** 目標の色数 */
  target: number;
  seed: number;
  /** いまの配色。渡すと、ぶつからない所はそのまま残し、足りない所だけを塗る */
  keep?: ArrayLike<number>;
  /** 1 回の探索の手数の上限 */
  maxSteps?: number;
}

export interface ColorSolution {
  /** 点ごとの色（0 から） */
  colors: Int32Array<ArrayBuffer>;
  /** 使える色の数として解いた値（target 以上） */
  k: number;
  /** 実際に使った色の数 */
  used: number;
  /** target では塗れず、色を増やしたか */
  fallback: boolean;
  /** 同じ色に固定された隣どうしの組（利用者の指定どうしの矛盾。固定を優先してそのまま残す） */
  pinConflicts: [number, number][];
}

/** 再現できる乱数（mulberry32） */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ATTEMPTS = 6;
/** 行き詰まった点 1 つのために、まわりの配色を変えてみる回数 */
const SHAKES = 200;

export function colorGraph(p: ColorProblem): ColorSolution {
  const n = p.adj.length;
  const pins = Int32Array.from({ length: n }, (_, v) => p.pins?.[v] ?? -1);
  const pinConflicts: [number, number][] = [];
  let maxPin = -1;
  for (let v = 0; v < n; v++) {
    if (pins[v] < 0) continue;
    maxPin = Math.max(maxPin, pins[v]);
    for (let j = 0; j < p.adj[v].length; j++) {
      const u = p.adj[v][j];
      if (u > v && pins[u] === pins[v]) pinConflicts.push([v, u]);
    }
  }
  // 固定どうしの矛盾は解きようがないので、その辺だけ無いものとして残りを塗る
  const adj = pinConflicts.length === 0 ? p.adj : p.adj.map((a, v) => (pins[v] < 0 ? a : Array.from(a).filter((u) => pins[u] !== pins[v])));
  const comps = components(adj);
  const maxSteps = p.maxSteps ?? 20000;
  for (let k = Math.max(1, p.target, maxPin + 1); ; k++) {
    const s = new Solver(adj, p.area, pins, k, makeRng(Math.imul(p.seed | 0, 0x9e3779b1) ^ (k * 7919)));
    const ok = (p.keep && s.repair(p.keep)) || s.solveAll(comps, maxSteps);
    if (!ok) continue;
    return { colors: s.color, k, used: new Set(s.color).size, fallback: k > p.target, pinConflicts };
  }
}

/** 連結成分ごとの点の並び（大きい成分から） */
function components(adj: ArrayLike<number>[]): Int32Array[] {
  const seen = new Uint8Array(adj.length);
  const out: Int32Array[] = [];
  for (let s = 0; s < adj.length; s++) {
    if (seen[s]) continue;
    seen[s] = 1;
    const list = [s];
    for (let i = 0; i < list.length; i++) {
      const a = adj[list[i]];
      for (let j = 0; j < a.length; j++)
        if (!seen[a[j]]) {
          seen[a[j]] = 1;
          list.push(a[j]);
        }
    }
    out.push(Int32Array.from(list));
  }
  return out.sort((a, b) => b.length - a.length);
}

class Solver {
  readonly color: Int32Array<ArrayBuffer>;
  private readonly n: number;
  /** cnt[v * k + c] = v の隣で色 c の点の数 */
  private readonly cnt: Int32Array;
  /** 隣で使われている色の種類 */
  private readonly sat: Int32Array;
  /** 色ごとの累計面積 */
  private readonly load: Float64Array;
  /** 累計面積がこの幅の中なら「同じ」とみなして乱数で決める */
  private readonly tie: number;

  constructor(
    private readonly adj: ArrayLike<number>[],
    private readonly area: ArrayLike<number>,
    private readonly pins: Int32Array,
    private readonly k: number,
    private readonly rng: () => number,
  ) {
    this.n = adj.length;
    this.color = new Int32Array(this.n);
    this.cnt = new Int32Array(this.n * k);
    this.sat = new Int32Array(this.n);
    this.load = new Float64Array(k);
    let total = 0;
    for (let v = 0; v < this.n; v++) total += area[v];
    this.tie = Math.max(1e-9, (total / k) * 0.04);
    this.reset();
  }

  private reset(): void {
    this.color.fill(-1);
    this.cnt.fill(0);
    this.sat.fill(0);
    this.load.fill(0);
    for (let v = 0; v < this.n; v++) if (this.pins[v] >= 0) this.set(v, this.pins[v]);
  }

  private set(v: number, c: number): void {
    this.color[v] = c;
    this.load[c] += this.area[v];
    const a = this.adj[v];
    for (let j = 0; j < a.length; j++) if (this.cnt[a[j] * this.k + c]++ === 0) this.sat[a[j]]++;
  }

  private unset(v: number): void {
    const c = this.color[v];
    this.color[v] = -1;
    this.load[c] -= this.area[v];
    const a = this.adj[v];
    for (let j = 0; j < a.length; j++) if (--this.cnt[a[j] * this.k + c] === 0) this.sat[a[j]]--;
  }

  /** 次に塗る点：飽和度 → 隣の多さ → 乱数 */
  private pick(nodes: ArrayLike<number>, pri: Float64Array): number {
    let best = -1;
    for (let i = 0; i < nodes.length; i++) {
      const v = nodes[i];
      if (this.color[v] >= 0) continue;
      if (best < 0) best = v;
      else {
        const d = this.sat[v] - this.sat[best] || this.adj[v].length - this.adj[best].length || pri[v] - pri[best];
        if (d > 0) best = v;
      }
    }
    return best;
  }

  /** v に使える色を、累計面積の小さい順（ほぼ同じなら乱数順）に並べる */
  private options(v: number): number[] {
    const list: { c: number; key: number; r: number }[] = [];
    for (let c = 0; c < this.k; c++)
      if (this.cnt[v * this.k + c] === 0) list.push({ c, key: Math.round(this.load[c] / this.tie), r: this.rng() });
    list.sort((a, b) => a.key - b.key || a.r - b.r);
    return list.map((o) => o.c);
  }

  /** いまの配色をできるだけ残して塗り直す。塗り切れなければ false（配色は初期化する） */
  repair(keep: ArrayLike<number>): boolean {
    const rest: number[] = [];
    for (let v = 0; v < this.n; v++) {
      if (this.color[v] >= 0) continue;
      const c = keep[v] ?? -1;
      if (c >= 0 && c < this.k && this.cnt[v * this.k + c] === 0) this.set(v, c);
      else rest.push(v);
    }
    if (this.greedy(rest)) return true;
    this.reset();
    return false;
  }

  solveAll(comps: Int32Array[], maxSteps: number): boolean {
    this.reset();
    for (const nodes of comps) if (!this.solveComponent(nodes, maxSteps)) return false;
    this.balance();
    return true;
  }

  private solveComponent(nodes: Int32Array, maxSteps: number): boolean {
    const clear = () => {
      for (const v of nodes) if (this.color[v] >= 0 && this.pins[v] < 0) this.unset(v);
    };
    for (let a = 0; a < ATTEMPTS; a++) {
      const r = this.search(nodes, maxSteps);
      if (r === 'ok') return true;
      clear();
      if (r === 'impossible') return false;
      if (this.greedy(nodes)) return true;
      clear();
    }
    return false;
  }

  /** DSATUR ＋ バックトラッキング。'impossible' は「この色数では塗れない」ことが確かめられたとき */
  private search(nodes: Int32Array, maxSteps: number): 'ok' | 'impossible' | 'limit' {
    const pri = new Float64Array(this.n);
    let left = 0;
    const inUse = new Int32Array(this.k);
    for (const v of nodes) {
      pri[v] = this.rng();
      if (this.color[v] < 0) left++;
      else inUse[this.color[v]]++;
    }
    if (left === 0) return 'ok';
    const path: { v: number; opts: number[]; at: number }[] = [];
    const enter = () => {
      let v = this.pick(nodes, pri);
      // 最初の点は乱数で選ぶ（seed を変えたときに別の配色になるように）
      if (path.length === 0 && left === nodes.length) v = nodes[Math.floor(this.rng() * nodes.length)];
      // この成分でまだ使っていない色どうしは入れ替えても同じなので、1 つだけ試せばよい
      let fresh = false;
      const opts = this.options(v).filter((c) => inUse[c] > 0 || (!fresh && (fresh = true)));
      path.push({ v, opts, at: 0 });
    };
    enter();
    for (let steps = 0; ; steps++) {
      const top = path[path.length - 1];
      if (this.color[top.v] >= 0) {
        inUse[this.color[top.v]]--;
        this.unset(top.v);
      }
      if (top.at >= top.opts.length) {
        path.pop();
        if (path.length === 0) return 'impossible';
        continue;
      }
      if (steps >= maxSteps + nodes.length) return 'limit';
      const c = top.opts[top.at++];
      this.set(top.v, c);
      inUse[c]++;
      if (path.length === left) return 'ok';
      enter();
    }
  }

  /** DSATUR の順に塗り、行き詰まったらケンペ鎖の入れ替えで色を空ける（後戻りなし） */
  private greedy(nodes: ArrayLike<number>): boolean {
    const pri = new Float64Array(this.n);
    for (let i = 0; i < nodes.length; i++) pri[nodes[i]] = this.rng();
    for (;;) {
      const v = this.pick(nodes, pri);
      if (v < 0) return true;
      const opts = this.options(v);
      const c = opts.length > 0 ? opts[0] : this.free(v);
      if (c < 0) return false;
      this.set(v, c);
    }
  }

  /** v から始まる色 a・b だけのつながり（v の色は a か b） */
  private chain(starts: number[], a: number, b: number): number[] {
    const seen = new Set(starts);
    const list = [...starts];
    for (let i = 0; i < list.length; i++) {
      const adj = this.adj[list[i]];
      for (let j = 0; j < adj.length; j++) {
        const u = adj[j];
        if ((this.color[u] === a || this.color[u] === b) && !seen.has(u)) {
          seen.add(u);
          list.push(u);
        }
      }
    }
    return list;
  }

  private swap(nodes: number[], a: number, b: number): void {
    const next = nodes.map((u) => (this.color[u] === a ? b : a));
    for (const u of nodes) this.unset(u);
    nodes.forEach((u, i) => this.set(u, next[i]));
  }

  /**
   * v に使える色を 1 つ空ける。まわりのケンペ鎖をそのまま入れ替えて空かなければ、
   * 近くの鎖を乱数で入れ替えて配置を変えながら試す（平面グラフならたいてい数回で空く）。
   */
  private free(v: number): number {
    for (let t = 0; ; t++) {
      const c = this.freeByKempe(v);
      if (c >= 0 || t >= SHAKES) return c;
      let u = v;
      for (let hop = 0; hop < 1 + (t >> 4) && hop < 6; hop++) u = this.adj[u][Math.floor(this.rng() * this.adj[u].length)];
      const a = this.color[u];
      if (a < 0) continue;
      const b = (a + 1 + Math.floor(this.rng() * (this.k - 1))) % this.k;
      const ch = this.chain([u], a, b);
      if (b !== a && !ch.some((x) => this.pins[x] >= 0)) this.swap(ch, a, b);
      const opts = this.options(v);
      if (opts.length > 0) return opts[0];
    }
  }

  private freeByKempe(v: number): number {
    const around: number[][] = Array.from({ length: this.k }, () => []);
    const adj = this.adj[v];
    for (let j = 0; j < adj.length; j++) if (this.color[adj[j]] >= 0) around[this.color[adj[j]]].push(adj[j]);
    for (let a = 0; a < this.k; a++)
      for (let b = 0; b < this.k; b++) {
        if (a === b) continue;
        const ch = this.chain(around[a], a, b);
        if (ch.some((u) => this.pins[u] >= 0)) continue;
        const inChain = new Set(ch);
        if (around[b].some((u) => inChain.has(u))) continue;
        this.swap(ch, a, b);
        return a;
      }
    return -1;
  }

  /** 塗り終えたあと、色ごとの面積の差が縮む入れ替えだけを行う */
  private balance(): void {
    for (let pass = 0; pass < 8; pass++) {
      let moved = false;
      for (let v = 0; v < this.n; v++) {
        if (this.pins[v] >= 0) continue;
        const cur = this.color[v];
        let best = cur;
        for (let c = 0; c < this.k; c++)
          if (
            this.cnt[v * this.k + c] === 0 &&
            this.load[c] + this.area[v] < this.load[cur] &&
            (best === cur || this.load[c] < this.load[best])
          )
            best = c;
        if (best === cur) continue;
        this.unset(v);
        this.set(v, best);
        moved = true;
      }
      for (let a = 0; a < this.k; a++)
        for (let b = a + 1; b < this.k; b++) {
          const done = new Uint8Array(this.n);
          for (let v = 0; v < this.n; v++) {
            if (done[v] || (this.color[v] !== a && this.color[v] !== b)) continue;
            const ch = this.chain([v], a, b);
            let diff = 0;
            let pinned = false;
            for (const u of ch) {
              done[u] = 1;
              diff += this.color[u] === a ? this.area[u] : -this.area[u];
              if (this.pins[u] >= 0) pinned = true;
            }
            const gap = this.load[a] - this.load[b];
            if (pinned || diff * gap <= 0 || Math.abs(diff) >= Math.abs(gap)) continue;
            this.swap(ch, a, b);
            moved = true;
          }
        }
      if (!moved) break;
    }
  }
}

/** 同じ色の隣どうしの数（確認用） */
export function countConflicts(adj: ArrayLike<number>[], colors: ArrayLike<number>): number {
  let c = 0;
  for (let v = 0; v < adj.length; v++) for (let j = 0; j < adj[v].length; j++) if (adj[v][j] > v && colors[adj[v][j]] === colors[v]) c++;
  return c;
}
