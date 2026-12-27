/**
 * Persistent offline cache for @imgly/background-removal model & ONNX runtime assets.
 *
 * By default, @imgly/background-removal fetches `resources.json`, model chunks, and
 * `ort-wasm-*.wasm/.mjs` from `staticimgly.com` on every fresh Worker/page load without
 * saving them into Cache Storage. This interceptor caches those assets permanently in
 * Cache Storage (`ecocore-smart-bg-v1`) so subsequent runs work 100% offline.
 */

export const SMART_BG_CACHE_NAME = 'ecocore-smart-bg-v1';

const ASSET_HOST_PATTERNS = [
  'staticimgly.com',
  'imgly/background-removal-data',
  '/models/isnet',
  '/onnxruntime-web/ort-wasm',
];

export function shouldCacheSmartBgUrl(rawUrl: string): boolean {
  if (rawUrl.length === 0) return false;
  const lower = rawUrl.toLowerCase();
  if (lower.startsWith('blob:') || lower.startsWith('data:')) return false;
  return ASSET_HOST_PATTERNS.some((pattern) => lower.includes(pattern));
}

function resolveRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (typeof URL !== 'undefined' && input instanceof URL) return input.toString();
  if (typeof Request !== 'undefined' && input instanceof Request) return input.url;
  return '';
}

interface CacheStorageLike {
  open(cacheName: string): Promise<{
    match(request: string | Request): Promise<Response | undefined>;
    put(request: string | Request, response: Response): Promise<void>;
    keys(): Promise<readonly Request[]>;
  }>;
}

function getCacheStorage(): CacheStorageLike | null {
  try {
    const scope = globalThis as { caches?: CacheStorageLike };
    if (scope.caches && typeof scope.caches.open === 'function') {
      return scope.caches;
    }
  } catch {
    // Cache Storage unavailable (e.g. restricted sandbox or Node).
  }
  return null;
}

/**
 * Checks whether the Smart Subject model resources are genuinely persisted in Cache Storage
 * (not just a localStorage boolean flag).
 */
export async function hasPersistedSmartBgAssets(
  cacheStorage: CacheStorageLike | null = getCacheStorage(),
): Promise<boolean> {
  if (cacheStorage === null) return false;
  try {
    const cache = await cacheStorage.open(SMART_BG_CACHE_NAME);
    const keys = await cache.keys();
    let hasManifest = false;
    let hasBinary = false;
    for (const req of keys) {
      const lower = req.url.toLowerCase();
      if (lower.includes('resources.json')) hasManifest = true;
      else if (shouldCacheSmartBgUrl(lower)) hasBinary = true;
      if (hasManifest && hasBinary) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Installs a cache-first `fetch` wrapper scoped strictly to Smart Subject model/WASM assets.
 * Returns a cleanup function that restores the original `fetch` implementation.
 */
export function installSmartBgOfflineFetchCache(
  target: { fetch?: typeof fetch } = globalThis,
  cacheStorage: CacheStorageLike | null = getCacheStorage(),
): () => void {
  const originalFetch = target.fetch;
  if (typeof originalFetch !== 'function' || cacheStorage === null) {
    return () => {};
  }

  const wrappedFetch: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = resolveRequestUrl(input);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (method !== 'GET' || !shouldCacheSmartBgUrl(url)) {
      return originalFetch.call(target, input, init);
    }

    let cache: Awaited<ReturnType<CacheStorageLike['open']>> | null = null;
    try {
      cache = await cacheStorage.open(SMART_BG_CACHE_NAME);
      const cached = await cache.match(url);
      if (cached !== undefined) {
        return cached;
      }
    } catch {
      cache = null;
    }

    const response = await originalFetch.call(target, input, init);
    if (cache !== null && response.ok && response.status === 200) {
      try {
        await cache.put(url, response.clone());
      } catch {
        // Ignore quota / opaque / eviction errors so inference still succeeds.
      }
    }
    return response;
  };

  target.fetch = wrappedFetch;
  return () => {
    if (target.fetch === wrappedFetch) {
      target.fetch = originalFetch;
    }
  };
}
