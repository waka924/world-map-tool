import { afterEach, describe, expect, it, vi } from 'vitest';
import { contentLength, fetchWithProgress, formatProgress, progressRatio, type FetchProgress } from './fetchProgress';

const MB = 1024 * 1024;

describe('ダウンロード進捗の表示', () => {
  it('MB と % を出す（総量が不明なら MB だけ）', () => {
    expect(formatProgress({ loaded: 1.5 * MB, total: 6 * MB })).toBe('1.5 / 6.0 MB（25%）');
    expect(formatProgress({ loaded: 30 * MB, total: 120 * MB })).toBe('30 / 120 MB（25%）');
    expect(formatProgress({ loaded: 2 * MB, total: null })).toBe('2.0 MB');
    expect(formatProgress({ loaded: 7 * MB, total: 6 * MB })).toBe('6.0 / 6.0 MB（100%）');
  });

  it('割合（総量が不明なら null）', () => {
    expect(progressRatio({ loaded: 50, total: 200 })).toBe(0.25);
    expect(progressRatio({ loaded: 50, total: null })).toBeNull();
    expect(progressRatio({ loaded: 300, total: 200 })).toBe(1);
  });

  it('Content-Length（圧縮転送中は使わない）', () => {
    expect(contentLength(new Headers({ 'content-length': '1234' }))).toBe(1234);
    expect(contentLength(new Headers({ 'content-length': '1234', 'content-encoding': 'gzip' }))).toBeNull();
    expect(contentLength(new Headers())).toBeNull();
  });
});

describe('ReadableStream での取得', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('チャンクごとに進捗を知らせ、最後に全体の Blob を返す', async () => {
    const chunks = [new Uint8Array(1000).fill(1), new Uint8Array(500).fill(2), new Uint8Array(250).fill(3)];
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const ch of chunks) c.enqueue(ch);
        c.close();
      },
    });
    vi.stubGlobal('fetch', async () => new Response(body, { headers: { 'content-length': '1750', 'content-type': 'image/png' } }));
    const seen: FetchProgress[] = [];
    const blob = await fetchWithProgress('https://x.example/a.png', (p) => seen.push(p));
    expect(blob.size).toBe(1750);
    expect(blob.type).toBe('image/png');
    expect(seen[0]).toEqual({ loaded: 0, total: 1750 });
    expect(seen[seen.length - 1]).toEqual({ loaded: 1750, total: 1750 });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect([bytes[0], bytes[1000], bytes[1749]]).toEqual([1, 2, 3]);
  });

  it('HTTP エラーは例外', async () => {
    vi.stubGlobal('fetch', async () => new Response('not found', { status: 404 }));
    await expect(fetchWithProgress('https://x.example/missing.png')).rejects.toThrow(/404/);
  });
});
