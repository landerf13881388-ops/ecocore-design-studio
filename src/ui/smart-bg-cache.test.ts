import { describe, expect, it, vi } from 'vitest';
import {
  hasPersistedSmartBgAssets,
  installSmartBgOfflineFetchCache,
  shouldCacheSmartBgUrl,
} from './smart-bg-cache';

function createMemoryCacheStorage() {
  const store = new Map<string, Response>();
  return {
    store,
    async open() {
      return {
        async match(request: string | Request) {
          const url = typeof request === 'string' ? request : request.url;
          const hit = store.get(url);
          return hit ? hit.clone() : undefined;
        },
        async put(request: string | Request, response: Response) {
          const url = typeof request === 'string' ? request : request.url;
          store.set(url, response.clone());
        },
        async keys() {
          return Array.from(store.keys()).map((url) => new Request(url));
        },
      };
    },
  };
}

describe('smart-bg offline cache', () => {
  it('matches only Smart Subject model and ONNX runtime URLs', () => {
    expect(
      shouldCacheSmartBgUrl('https://staticimgly.com/@imgly/background-removal-data/1.7.0/dist/resources.json'),
    ).toBe(true);
    expect(
      shouldCacheSmartBgUrl('https://cdn.example.com/onnxruntime-web/ort-wasm-simd-threaded.wasm'),
    ).toBe(true);
    expect(shouldCacheSmartBgUrl('https://example.com/api/ecobot/turn')).toBe(false);
    expect(shouldCacheSmartBgUrl('blob:http://localhost:3000/abc')).toBe(false);
  });

  it('persists downloaded model assets and serves them offline with zero network calls', async () => {
    const cacheStorage = createMemoryCacheStorage();
    const manifestUrl = 'https://staticimgly.com/@imgly/background-removal-data/1.7.0/dist/resources.json';
    const chunkUrl = 'https://staticimgly.com/@imgly/background-removal-data/1.7.0/dist/isnet-chunk-0';

    const onlineFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === manifestUrl) return new Response('{"/models/isnet_fp16":{}}', { status: 200 });
      return new Response('binary-chunk', { status: 200 });
    });

    const target: { fetch?: typeof fetch } = { fetch: onlineFetch as typeof fetch };
    const restoreOnline = installSmartBgOfflineFetchCache(target, cacheStorage);
    expect(await hasPersistedSmartBgAssets(cacheStorage)).toBe(false);

    const r1 = await target.fetch!(manifestUrl);
    const r2 = await target.fetch!(chunkUrl);
    expect(await r1.text()).toContain('isnet_fp16');
    expect(await r2.text()).toBe('binary-chunk');
    expect(onlineFetch).toHaveBeenCalledTimes(2);
    expect(await hasPersistedSmartBgAssets(cacheStorage)).toBe(true);
    restoreOnline();

    // Simulate going completely offline (network throws)
    const offlineFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const offlineTarget: { fetch?: typeof fetch } = { fetch: offlineFetch as typeof fetch };
    const restoreOffline = installSmartBgOfflineFetchCache(offlineTarget, cacheStorage);

    const c1 = await offlineTarget.fetch!(manifestUrl);
    const c2 = await offlineTarget.fetch!(chunkUrl);
    expect(await c1.text()).toContain('isnet_fp16');
    expect(await c2.text()).toBe('binary-chunk');
    expect(offlineFetch).not.toHaveBeenCalled();

    restoreOffline();
  });
});
