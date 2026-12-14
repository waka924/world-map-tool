/**
 * localStorage の名前空間（作業場所）の分離。
 *
 * - 汎用モード（ローカル PNG）は 'local'：これまでと同じキーに保存する（既存データの移行は不要）。
 * - プリセットは 'preset:<id>'：キーの後ろに '@preset:<id>' を付けた別の場所に保存する。
 *   プリセットを開いて国名を変えたり計測を足したりしても、ローカル作業用のパレット・計測は上書きされない。
 * - shared を指定したストアは、その一部（テーマ・ハイライト色などの表示の好み）を名前空間に関係なく
 *   ローカルのキーに書き、どの名前空間で読んでもそこから取る（プリセットを開いてもテーマが変わらない）。
 *
 * zustand の persist（createJSONStorage）にそのまま渡せる StateStorage を作る。値は {"state": …, "version": n} の JSON。
 */

export const LOCAL_NS = 'local';

export const presetNs = (id: string): string => `preset:${id}`;

/** 名前空間ごとの実際のキー */
export function nsKey(baseKey: string, ns: string): string {
  return ns === LOCAL_NS ? baseKey : `${baseKey}@${ns}`;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** zustand の StateStorage と同じ形 */
export interface StateStorageLike {
  getItem(name: string): string | null;
  setItem(name: string, value: string): void;
  removeItem(name: string): void;
}

export type PlainState = Record<string, unknown>;

export interface SharedFields {
  /** 状態から、名前空間をまたいで共有する部分を取り出す（含まれていない項目は入れない） */
  pick(state: PlainState): PlainState;
  /** 状態に共有部分を重ねる */
  apply(state: PlainState, shared: PlainState): PlainState;
}

interface Stored {
  state: PlainState;
  version?: number;
}

function parse(raw: string | null): Stored | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    const state = o.state && typeof o.state === 'object' && !Array.isArray(o.state) ? (o.state as PlainState) : {};
    return { state, version: typeof o.version === 'number' ? o.version : undefined };
  } catch {
    return null;
  }
}

const stringify = (s: Stored) => JSON.stringify(s.version === undefined ? { state: s.state } : { state: s.state, version: s.version });

export interface NamespacedStorageOptions {
  shared?: SharedFields;
  /** true の間は書き込まない（名前空間を切り替える途中の一時的な状態を保存しない） */
  isPaused?: () => boolean;
}

/**
 * @param kv localStorage など（使えない環境では null を返す）
 * @param getNs いまの名前空間
 */
export function createNamespacedStorage(
  kv: () => KeyValueStore | null,
  getNs: () => string,
  opts: NamespacedStorageOptions = {},
): StateStorageLike {
  const { shared, isPaused } = opts;
  return {
    getItem(name) {
      const s = kv();
      if (!s) return null;
      const ns = getNs();
      if (ns === LOCAL_NS) return s.getItem(name);
      const own = s.getItem(nsKey(name, ns));
      if (!shared) return own;
      const base = parse(s.getItem(name));
      const mine = parse(own);
      if (!base && !mine) return null;
      const state = shared.apply(mine?.state ?? {}, shared.pick(base?.state ?? {}));
      return stringify({ state, version: mine?.version ?? base?.version });
    },
    setItem(name, value) {
      const s = kv();
      if (!s || isPaused?.()) return;
      const ns = getNs();
      if (ns === LOCAL_NS) {
        s.setItem(name, value);
        return;
      }
      s.setItem(nsKey(name, ns), value);
      if (!shared) return;
      // 表示の好みはローカルのキーにも書く（ローカル側のパレット・計測はそのまま）
      const mine = parse(value);
      if (!mine) return;
      const base = parse(s.getItem(name)) ?? { state: {}, version: mine.version };
      s.setItem(name, stringify({ state: shared.apply(base.state, shared.pick(mine.state)), version: base.version ?? mine.version }));
    },
    removeItem(name) {
      const s = kv();
      if (!s) return;
      s.removeItem(nsKey(name, getNs()));
    },
  };
}

/** 名前空間にそのストアの保存データがあるか */
export function hasNsData(kv: KeyValueStore | null, baseKey: string, ns: string): boolean {
  return !!kv && kv.getItem(nsKey(baseKey, ns)) !== null;
}

/** テスト用のメモリ上の KeyValueStore */
export function memoryStore(init: Record<string, string> = {}): KeyValueStore & { dump(): Record<string, string> } {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    dump: () => Object.fromEntries(m),
  };
}
