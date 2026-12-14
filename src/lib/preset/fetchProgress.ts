/** ダウンロードの進捗つき取得（ReadableStream が使えればチャンクごとに進捗を知らせる） */

export interface FetchProgress {
  loaded: number;
  /** Content-Length（不明なら null） */
  total: number | null;
}

const MB = 1024 * 1024;

/** 「12.3 / 45.6 MB（27%）」／総量が不明なら「12.3 MB」 */
export function formatProgress(p: FetchProgress): string {
  const mb = (n: number) => (n / MB).toFixed(n >= 10 * MB ? 0 : 1);
  if (p.total && p.total > 0) {
    const pct = Math.min(100, Math.floor((p.loaded / p.total) * 100));
    return `${mb(Math.min(p.loaded, p.total))} / ${mb(p.total)} MB（${pct}%）`;
  }
  return `${mb(p.loaded)} MB`;
}

/** 進捗の割合（0〜1。総量が不明なら null） */
export function progressRatio(p: FetchProgress): number | null {
  return p.total && p.total > 0 ? Math.min(1, p.loaded / p.total) : null;
}

/** Content-Length を読む（圧縮転送中は展開後の大きさと違うので null） */
export function contentLength(headers: Pick<Headers, 'get'>): number | null {
  if (headers.get('content-encoding')) return null;
  const v = Number(headers.get('content-length'));
  return Number.isFinite(v) && v > 0 ? v : null;
}

export async function fetchWithProgress(url: string, onProgress?: (p: FetchProgress) => void, signal?: AbortSignal): Promise<Blob> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`取得できませんでした（HTTP ${res.status}）: ${url}`);
  const total = contentLength(res.headers);
  const type = res.headers.get('content-type') ?? '';
  if (!res.body || typeof res.body.getReader !== 'function') {
    const b = await res.blob();
    onProgress?.({ loaded: b.size, total: b.size });
    return b;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  let last = 0;
  onProgress?.({ loaded: 0, total });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value as Uint8Array<ArrayBuffer>);
    loaded += value.byteLength;
    // 進捗の通知は 1 フレームに 1 回程度で十分
    const now = performance.now();
    if (now - last > 50) {
      last = now;
      onProgress?.({ loaded, total });
    }
  }
  onProgress?.({ loaded, total: total ?? loaded });
  return new Blob(chunks, { type });
}

export async function fetchText(url: string, signal?: AbortSignal): Promise<string> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`取得できませんでした（HTTP ${res.status}）: ${url}`);
  return res.text();
}
