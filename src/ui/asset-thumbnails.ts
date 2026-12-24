import { useEffect, useState } from 'react';
import type { DocumentStore } from '../engine';

/**
 * v48 — the thumbnail pipeline behind the Assets panel.
 *
 * The v47 panel put each tile's FULL-resolution image on screen: the browser
 * decoded every 2–3 MB photo at natural size (a 4000×3000 shot is ~48 MB of
 * RGBA) to draw it inside a ~96-px tile. A few hundred entries meant
 * gigabytes of decoded image cache — GC churn, compositing stalls while the
 * panel scrolled, multi-second freezes around tab switches and alt-tab, and
 * a tax on every canvas gesture while the panel was mounted. That is the
 * "the whole app got slow after the big import" report.
 *
 * Tiles now render dedicated thumbnails: each source blob is decoded once,
 * downscaled on a canvas, and the small encoded image becomes the tile's
 * URL. Every asset is therefore decoded at thumbnail size at most once per
 * session, and the decoded footprint of a 500-entry panel is megabytes, not
 * gigabytes.
 *
 * Generation runs through a tiny sequential queue: the first paint of a
 * large panel must not fire hundreds of concurrent decodes (that would
 * re-create the mid-import stutter). Two in flight keep the queue draining
 * briskly while the main thread stays free for gestures. Until a thumbnail
 * is ready the tile shows a quiet placeholder — the panel itself never
 * blocks on decode work.
 */

/** Longest allowed edge of a generated thumbnail, in CSS pixels. */
const MAX_THUMB_EDGE = 128;
/** Bound on cached thumbnails; FIFO beyond this (owned URLs revoked). */
const MAX_CACHE_ENTRIES = 1024;
/** Thumbnail decodes in flight at once. */
const DECODE_CONCURRENCY = 2;

interface ThumbEntry {
  /** Ready object URL, or null when the source could not be thumbnailed. */
  url: string | null;
  /**
   * True when THIS module created the URL (a downscaled re-encode) and may
   * revoke it on eviction. False for URLs borrowed from the AssetStore
   * (SVG/small sources) — those live under the store's lifecycle.
   */
  owned: boolean;
}

interface GeneratedThumb {
  url: string | null;
  owned: boolean;
}

const cache = new Map<string, ThumbEntry>();
const pending = new Map<string, Promise<string | null>>();
const queue: Array<() => void> = [];
let activeJobs = 0;

/** True when the environment can generate thumbnails at all. */
function canGenerate(): boolean {
  return (
    typeof createImageBitmap === 'function' &&
    typeof document !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  );
}

/**
 * Decodes + downscales one asset. Returns the thumbnail URL (owned) or null
 * when the asset cannot be thumbnailed — callers then fall back to the
 * source URL or a placeholder. SVG and already-small sources borrow the
 * AssetStore's own object URL instead of paying a pointless re-encode.
 */
async function generate(store: DocumentStore, assetId: string): Promise<GeneratedThumb> {
  if (!canGenerate()) return { url: null, owned: false };
  // v51.6: ranged opens register deferred assets — the decoder below hands
  // the payload to createImageBitmap, which needs REAL bytes, so materialize
  // first (a no-op for every already-materialized source). The object URL is
  // resolved AFTER hydration so deferred sources do not borrow a null URL.
  const blob = await store.assetStore.materializedSource(assetId);
  if (blob === null) return { url: null, owned: false };
  const sourceUrl = store.assetStore.getObjectUrl(assetId);
  const borrowSource = (): GeneratedThumb => ({ url: sourceUrl, owned: false });
  const meta = store.assetStore.getMetadata(assetId);
  const mime = meta?.mime ?? blob.type;
  // SVG is vector and typically tiny; createImageBitmap(SVG) is unreliable
  // across engines. The browser rasterizes the source at display size
  // cheaply, so tiles just serve the original bytes.
  if (/svg/i.test(mime)) return borrowSource();

  const naturalW = meta?.width ?? 0;
  const naturalH = meta?.height ?? 0;
  const known = naturalW > 0 && naturalH > 0;
  // Small sources are already cheap to display: serve the original instead
  // of paying a decode + re-encode for zero quality gain.
  if ((!known || Math.max(naturalW, naturalH) <= MAX_THUMB_EDGE) && sourceUrl !== null) {
    return borrowSource();
  }

  let bitmap: ImageBitmap | null = null;
  try {
    // Resize-at-decode keeps the transient peak bounded even for 50 MP
    // sources; a hostile engine that rejects the options falls through to
    // the plain call.
    if (known) {
      const scale = MAX_THUMB_EDGE / Math.max(naturalW, naturalH);
      bitmap = await createImageBitmap(blob, {
        resizeWidth: Math.max(1, Math.round(naturalW * scale)),
        resizeHeight: Math.max(1, Math.round(naturalH * scale)),
        resizeQuality: 'medium',
      });
    } else {
      bitmap = await createImageBitmap(blob);
    }
  } catch {
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      return { url: null, owned: false };
    }
  }

  let canvas: HTMLCanvasElement | null = null;
  try {
    const scale = Math.min(1, MAX_THUMB_EDGE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return { url: null, owned: false };
    ctx.drawImage(bitmap, 0, 0, width, height);
    const encoded = await new Promise<Blob | null>((resolve) => {
      try {
        // Engines without WebP encoding fall back to PNG per spec.
        canvas!.toBlob(resolve, 'image/webp', 0.8);
      } catch {
        resolve(null);
      }
    });
    if (encoded === null) return { url: null, owned: false };
    return { url: URL.createObjectURL(encoded), owned: true };
  } catch {
    return { url: null, owned: false };
  } finally {
    if (canvas !== null) {
      try {
        canvas.width = 0;
        canvas.height = 0;
      } catch {
        /* ignore stub canvas */
      }
    }
    bitmap.close();
  }
}

function storeThumbnail(assetId: string, thumb: GeneratedThumb): void {
  cache.set(assetId, { url: thumb.url, owned: thumb.owned });
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next();
    if (oldest.done === true) break;
    const evicted = cache.get(oldest.value);
    cache.delete(oldest.value);
    if (evicted !== undefined && evicted.owned && evicted.url !== null) {
      try {
        URL.revokeObjectURL(evicted.url);
      } catch {
        /* best effort */
      }
    }
  }
}

function pump(): void {
  while (activeJobs < DECODE_CONCURRENCY && queue.length > 0) {
    const job = queue.shift();
    if (job === undefined) break;
    activeJobs += 1;
    void Promise.resolve()
      .then(job)
      .catch(() => null)
      .finally(() => {
        activeJobs -= 1;
        pump();
      });
  }
}

/**
 * Resolves once a thumbnail for `assetId` is in the cache (ready or failed).
 * Concurrent callers share one queue entry; completed assets resolve
 * immediately.
 */
export function ensureAssetThumbnail(
  store: DocumentStore,
  assetId: string,
): Promise<string | null> {
  const cached = cache.get(assetId);
  if (cached !== undefined) return Promise.resolve(cached.url);
  const inflight = pending.get(assetId);
  if (inflight !== undefined) return inflight;
  const promise = new Promise<string | null>((resolve) => {
    queue.push(() =>
      generate(store, assetId)
        .catch(() => ({ url: null, owned: false }) as GeneratedThumb)
        .then((thumb) => {
          storeThumbnail(assetId, thumb);
          resolve(thumb.url);
        }),
    );
    pump();
  }).then(() => {
    pending.delete(assetId);
    return cache.get(assetId)?.url ?? null;
  });
  pending.set(assetId, promise);
  return promise;
}

/**
 * Hook backing an asset tile: returns
 * - a thumbnail URL (ready),
 * - `null` (generation failed — tile falls back to the source URL), or
 * - `undefined` (still generating — tile shows the pending placeholder).
 */
export function useAssetThumbnail(
  store: DocumentStore,
  assetId: string,
): string | null | undefined {
  const [readyTick, setReadyTick] = useState(0);
  const cached = cache.get(assetId);
  useEffect(() => {
    if (cache.get(assetId) !== undefined) return;
    let cancelled = false;
    void ensureAssetThumbnail(store, assetId).then(() => {
      if (!cancelled) setReadyTick((tick) => tick + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [store, assetId, readyTick]);
  if (cached !== undefined) return cached.url;
  return undefined;
}

/** Test hook: clears the cache and any queued work between tests. */
export function resetAssetThumbnailsForTest(): void {
  queue.length = 0;
  activeJobs = 0;
  pending.clear();
  cache.clear();
}
