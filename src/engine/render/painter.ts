import { invert, applyToPoint, multiply, rectExtents, transformRect, type Matrix } from '../math/matrix';
import type { Rect } from '../math/rect';
import type { CornerRadii, PathContour, PathPoint, Stroke } from '../scene/node';
import { lineCapToCanvas, sortedGradientStops, stopCss } from '../scene/paint';
import type { Vec2 } from '../math/vec2';
import { computeContoursLength, pathSegments, resolveTrimDashPattern } from '../scene/path';
import type { Camera, ViewportSize } from '../viewport/camera';
import { cameraMatrix, visibleWorldRect, worldToScreen } from '../viewport/camera';
import type { DrawCommand, ResolvedEffects, ResolvedFill, TextCommand } from './drawlist';
import { OUTSIDE_ARTBOARD_OPACITY, buildDrawList } from './drawlist';
import { measureGlyphs } from '../text/wrap';
import {
  buildCanvasFontSpec,
  decorationStrokeMetrics,
  defaultFontMetrics,
  isComplexCursiveScript,
  layoutText,
  lineHorizontalPlacement,
  measureCanvasFontMetrics,
  segmentGraphemes,
  type TextLayoutResult,
} from '../text/engine';
import type { NodeId } from '../scene/ids';
import type { VariableMap } from '../document/variables';
import type { NodeMap } from '../scene/scene';
import { worldMatrix } from '../scene/scene';
import { imageDrawPlan, type ImageDrawPlan, type MutableImageDrawPlan } from '../input/image';

interface CachedImage {
  /**
   * v52.17: the full-resolution element is a BUDGETED resource. `null` while
   * the entry is cold — never loaded, or LRU-evicted (see
   * IMAGE_CACHE_MAX_BYTES) — with the thumbnail and the natural dimensions
   * staying resident so overview painting survives eviction invisibly.
   */
  image: HTMLImageElement | null;
  status: 'loading' | 'ready' | 'error' | 'cold';
  readonly listeners: Set<() => void>;
  /**
   * v52.7: a small async decode of the same bitmap. Sampling a 2048px
   * texture at a few device pixels forces the rasterizer to build the
   * texture's full mip chain on that draw — on an integrated GPU 72 such
   * first samples land in one or two frames and were measured as the
   * remaining 58-92 ms wheel-zoom stalls (v52.6 report: builds 0,
   * evictions 0, stalls exactly when the sweep bottomed out at MIN_ZOOM).
   * Deep-minified draws composite from this ~174 KB thumb instead; its own
   * mip chain is trivial. Built off the main thread, ~1.6% of the decoded
   * bitmap's bytes, so every document can afford one per image.
   * v52.17: for cold entries the thumb decodes straight from the source
   * bytes (fetch → Blob → createImageBitmap(blob, resize)) — the full-res
   * texture never has to exist for overview-sized destinations.
   */
  thumb: ImageBitmap | null;
  thumbState: 'unneeded' | 'pending' | 'ready' | 'failed';
  /** Map key — the load queue needs the source URL after eviction. */
  readonly src: string;
  /** Natural pixel size: seeded from the command's asset metadata (v52.17) or the first onload. */
  naturalWidth: number;
  naturalHeight: number;
  /** v52.17: LRU clock for the full-res element; thumb-only serves never bump it. */
  lastFullUse: number;
  /** v52.17: sitting in imageLoadQueue awaiting a concurrency slot. */
  loadQueued: boolean;
  /**
   * v52.20: failure bookkeeping for the bounded load retry. A transient
   * decode failure (an 8K decode under memory pressure, a GPU driver hiccup,
   * an OOM shot-down) used to cache `status = 'error'` FOREVER — the image
   * painted its dark placeholder until the document was reloaded, which is
   * exactly the "after Save two images never came back" report. Errors now
   * retry after a cooldown (see IMAGE_LOAD_RETRY_COOLDOWN_MS), up to
   * IMAGE_LOAD_RETRY_LIMIT consecutive failures per entry.
   */
  errorCount: number;
  /** v52.20: performance.now() of the most recent load failure (0 = none). */
  lastErrorAt: number;
  /** v52.20: the single scheduled post-cooldown repaint, if any. */
  errorRetryTimer: number | null;
}

const imageCache = new Map<string, CachedImage>();

/**
 * v52.17: estimated decoded bytes of every READY full-res element. The
 * user's real project holds 84 photos at ~4.2MP (≈17 MB decoded each) — an
 * unbounded inventory measured ~1.4 GB before the 629-image import that
 * froze the whole 16GB machine. The cap keeps the sharpest-recently-used
 * set resident; colder entries fall back to their 174 KB thumbs and reload
 * on demand (a covering surface serves even colder — see peekScaledImage).
 */
const IMAGE_CACHE_MAX_BYTES = 512 * 1024 * 1024;
/** Running estimate of READY full-res decoded bytes. */
let imageCacheBytes = 0;
/** LRU clock for the full-res inventory. */
let imageCacheClock = 0;
/** v52.17 meter: full-res elements dropped by the byte budget. */
let totalImageCacheEvictions = 0;
/**
 * v52.17: full-resolution loads start behind a bounded window exactly like
 * thumb decodes. A zoom-in past thumb coverage over a hundred cold images
 * used to fire every load at once — on the shared-memory iGPU each load is
 * a full multi-MP JPEG decode whose texture upload contends with the
 * rasterizer, and the burst is what the freeze report caught. Live camera
 * gestures park the queue completely; the 600 ms single-slot resume window
 * mirrors the thumb queue (v52.15).
 */
const IMAGE_LOAD_CONCURRENCY = 6;
/** Concurrent full-res loads permitted during explicit export preloading. */
const EXPORT_IMAGE_LOAD_CONCURRENCY = 8;
/** v52.17: cold entries whose full-res load waits for a slot. */
const imageLoadQueue: CachedImage[] = [];
let imageLoadInFlight = 0;
/** Bumped whenever any image or thumb transitions readiness or error state. */
let imageStateEpoch = 0;
/** Wake-up timer that ramps queues back to full width after a gesture/resume window. */
let queueResumeTimer: number | null = null;
/**
 * v52.20: a FAILED full-res load is retried after this cooldown instead of
 * being cached as broken forever. One failed decode of a large image (OOM
 * under a decode burst, a GPU driver hiccup) used to pin the entry in
 * `status = 'error'` for the rest of the session — the node kept its frame
 * while its picture stayed a dark placeholder until the document was
 * reloaded. The retry is automatic: the failure schedules ONE repaint one
 * cooldown later, which re-evaluates the entry and restarts the load.
 */
const IMAGE_LOAD_RETRY_COOLDOWN_MS = 2000;
/**
 * v52.20: consecutive failures after which an entry really is considered
 * broken (a revoked blob URL, corrupt bytes) and stops retrying — bounded
 * churn instead of an eternal retry loop. A SUCCESS resets the counter.
 */
const IMAGE_LOAD_RETRY_LIMIT = 8;

/** Longest thumb edge; big enough that ≤64px destinations still oversample. */
const IMAGE_THUMB_MAX_EDGE = 256;
/** Draw from the thumb when the destination is under 1/N of the source width. */
const IMAGE_THUMB_MINIFICATION = 8;
/**
 * v52.8: when no sharp source is available (surface deferred, budget spent,
 * direct-draw floor), the thumb stands in for ANY destination under half the
 * source width. Above that the full-res composite is a near-1:1 blit — cheap
 * and sharp — while below it every direct draw scans the whole source raster
 * (the 106-410 ms wheel-zoom band on the v52.7 on-device reports). Soft for a
 * few frames at worst; the settle paint + refill loop restore sharp surfaces.
 */
const IMAGE_THUMB_SOFT_MINIFICATION = 2;

/**
 * v52.10: a progressive paint pass may take at most this many FIRST direct
 * samples of still-cold large textures while NO camera gesture is live. The
 * v52.9 pair (Extreme, both docs) finally isolated the surviving wheel-zoom
 * freeze to exactly these samples: the clean-doc report froze 3× ≥100 ms
 * (max 104.3 ms, LT 0) while the heavy-project report — same sweep, same 72
 * cold photos, but anchored over textures the user's session had already
 * warmed — stayed at 11.4 ms max. The ONLY code path that direct-draws a
 * cold texture during a live gesture was the v52.9 warm-up allowance itself
 * (4 per pass), i.e. the fix's own budget was the freeze: one first sample
 * of a 2048px texture (GPU upload + mip-chain build under 768 MB of decoded
 * neighbours) costs ~12-26 ms on the reported iGPU, and four of them landed
 * in single frames — 4 × 26 ≈ the 104 ms that shipped. During a live
 * gesture the budget is ZERO (thumb stands in; the settle paint sharpens);
 * outside one, a single sample per pass bounds the worst frame to one
 * dropped frame instead of a freeze while the refill loop warms the rest.
 */
const IMAGE_COLD_SAMPLE_PER_PASS = 1;
/**
 * v52.10: sources at or under this natural width are exempt from the cold
 * stand-down — their uploads are cheap and they never get a thumb (see
 * requestImageThumb), so standing them down would only blank small images.
 */
const IMAGE_COLD_SAMPLE_MIN_SOURCE = IMAGE_THUMB_MAX_EDGE * 2;

/**
 * v52.7: reusable draw plans for the image command. Each image's plan values
 * are consumed synchronously by the very draw that requested them (and by
 * `scaledImageFor`, which copies the crop by value into its cache entry), so
 * one preallocated pair serves every image of every pass without allocating.
 */
const drawPlanScratch: MutableImageDrawPlan = {
  sourceX: 0,
  sourceY: 0,
  sourceWidth: 0,
  sourceHeight: 0,
  destinationX: 0,
  destinationY: 0,
  destinationWidth: 0,
  destinationHeight: 0,
};
const shadowPlanScratch: MutableImageDrawPlan = {
  sourceX: 0,
  sourceY: 0,
  sourceWidth: 0,
  sourceHeight: 0,
  destinationX: 0,
  destinationY: 0,
  destinationWidth: 0,
  destinationHeight: 0,
};

function requestImageThumb(cached: CachedImage): void {
  if (cached.thumbState !== 'unneeded') return;
  const naturalWidth =
    cached.naturalWidth || cached.image?.naturalWidth || cached.image?.width || 0;
  // Small sources have no meaningful mip debt and their direct draws are
  // already cheap — a thumb would only add memory churn. v52.17: unknown
  // dimensions (legacy src nodes before the first decode) stay 'unneeded'
  // so the post-onload re-evaluation can decide with the real numbers.
  if (naturalWidth > 0 && naturalWidth <= IMAGE_THUMB_MAX_EDGE * 2) {
    cached.thumbState = 'failed';
    return;
  }
  const create = (globalThis as unknown as {
    createImageBitmap?: (
      source: ImageBitmapSource,
      options: { resizeWidth: number; resizeQuality: 'high' },
    ) => Promise<ImageBitmap>;
  }).createImageBitmap;
  if (typeof create !== 'function') {
    cached.thumbState = 'failed';
    return;
  }
  cached.thumbState = 'pending';
  pendingThumbCount += 1;
  // v52.10: queued, not fired. A project Open fires onload for every photo
  // within the same window, and N simultaneous createImageBitmap decodes
  // saturate the very GPU/driver the canvas rasterizer needs — the v52.9
  // load screenshot still measured 7 fps / 106.5 ms paints at 5% zoom with
  // every image placeholder'd, i.e. the paint itself was waiting on a GPU
  // busy decoding. Bounded concurrency keeps the rasterizer available;
  // thumbs land in order and images pop in progressively.
  thumbDecodeQueue.push(cached);
  pumpThumbDecodeQueue();
}

/** v52.10: thumb decodes waiting for a concurrency slot. */
const thumbDecodeQueue: CachedImage[] = [];
/** v52.10: thumb decodes currently in flight. */
let thumbDecodeInFlight = 0;
/**
 * v52.10: how many thumbs may decode at once (see requestImageThumb).
 * v52.13: 4 → 3. The first real-content diagnostics (the 84-photo Desktop
 * project) measured the open window at 5 fps / 182 ms frames / LT 50 per 10 s
 * with every paint waiting on a GPU that FOUR concurrent decodes kept
 * saturated — on a shared-memory iGPU each decode's full JPEG decode + GPU
 * resize contends with the rasterizer directly. Three concurrent decodes
 * keep the pipeline full while leaving the rasterizer air; the placeholder
 * rules below carry the visuals meanwhile, so the visible cost is only a
 * slightly later last thumbnail.
 */
const THUMB_DECODE_CONCURRENCY = 3;

/**
 * v52.11: a live zoom gesture PARKS the thumb queue — no new decode starts
 * until the gesture expires. The four on-device Extreme pairs (v52.9 run
 * 1636 vs 1637, v52.10 run 1748 vs 1749) finally pinned the surviving
 * wheel-zoom freeze: it fires ONLY on a cold cache and exactly while the
 * burst drains THROUGH the sweep — cold runs serve thumbs 0 → 72 mid-sweep
 * and take 3 × j100 at 104-109 ms, warm runs (thumbs already resident)
 * take zero j100 at 11-22 ms max. Each decode completion is a GPU resize
 * contending with the rasterizer plus a main-thread resolution + repaint
 * dispatch; dozens landing inside a sweep is the freeze. In-flight decodes
 * still finish; renderDocument (the settle paint) and decode completions
 * resume the pump once the gesture window has closed.
 */
function thumbDecodesSuspended(): boolean {
  return imageResampleGestureActive();
}

/**
 * v52.15: right after a gesture expires, the stage's settle timer fires its
 * repaint ~40 ms later (260 ms timer vs the 220 ms window) — the exact
 * moment the parked thumb queue wakes up. Restarting the full three-wide
 * burst right there re-collides decode completions with the settle raster:
 * the cold Extreme run 092013 took all four of its wheel-zoom j32 frames
 * (max 42.5 ms) with builds/evictions/long-tasks at zero and the queue
 * parked for the whole scenario — the only GPU work left to collide was the
 * ≤3 in-flight decodes completing into the sweep. For a short window after
 * expiry the pump therefore admits ONE decode at a time; the full pipeline
 * resumes once the window has passed. A session that never marked (deadline
 * 0) never throttles.
 */
const THUMB_RESUME_SINGLE_SLOT_MS = 600;

function clearQueueResumeTimer(): void {
  if (
    queueResumeTimer !== null &&
    typeof window !== 'undefined' &&
    typeof window.clearTimeout === 'function'
  ) {
    window.clearTimeout(queueResumeTimer);
  }
  queueResumeTimer = null;
}

function scheduleQueueResumeTimer(waitMs: number): void {
  if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') return;
  if (queueResumeTimer !== null) return;
  const delay = Math.max(16, Math.ceil(waitMs) + 16);
  queueResumeTimer = window.setTimeout(() => {
    queueResumeTimer = null;
    if (imageResampleGestureActive()) {
      scheduleQueueResumeTimer(gestureFastPathDeadline - nowMs());
      return;
    }
    pumpThumbDecodeQueue();
    pumpImageLoadQueue();
  }, delay);
}

function pumpThumbDecodeQueue(): void {
  if (thumbDecodeQueue.length === 0) return;
  if (thumbDecodesSuspended()) {
    scheduleQueueResumeTimer(gestureFastPathDeadline - nowMs());
    return;
  }
  // v52.15: single-slot resume window after a gesture (see the constant
  // above). gestureFastPathDeadline is 0 until the first mark and after the
  // test expiry hook, which reads as "long expired" — full width.
  const sinceGestureEnd =
    gestureFastPathDeadline > 0 ? nowMs() - gestureFastPathDeadline : Number.POSITIVE_INFINITY;
  const inResumeWindow = sinceGestureEnd < THUMB_RESUME_SINGLE_SLOT_MS;
  const concurrency = inResumeWindow ? 1 : THUMB_DECODE_CONCURRENCY;
  while (thumbDecodeInFlight < concurrency && thumbDecodeQueue.length > 0) {
    const next = thumbDecodeQueue.shift();
    if (next === undefined) return;
    thumbDecodeInFlight += 1;
    decodeThumb(next);
  }
  if (inResumeWindow && thumbDecodeQueue.length > 0) {
    scheduleQueueResumeTimer(THUMB_RESUME_SINGLE_SLOT_MS - sinceGestureEnd);
  }
}

function decodeThumb(cached: CachedImage): void {
  const create = (globalThis as unknown as {
    createImageBitmap?: (
      source: ImageBitmapSource,
      options: { resizeWidth: number; resizeQuality: 'high' },
    ) => Promise<ImageBitmap>;
  }).createImageBitmap;
  if (typeof create !== 'function') {
    thumbDecodeInFlight -= 1;
    cached.thumbState = 'failed';
    return;
  }
  const settle = (bitmap: ImageBitmap): void => {
    thumbDecodeInFlight -= 1;
    pendingThumbCount = Math.max(0, pendingThumbCount - 1);
    // v52.17: an orphaned entry (the cache was cleared / the document was
    // replaced mid-decode) must not keep a texture alive. The old
    // `status !== 'ready'` proxy would now discard every COLD thumb — the
    // whole point of the cold path — so the liveness check is identity.
    if (imageCache.get(cached.src) !== cached) {
      try {
        bitmap.close();
      } catch {
        // Stub bitmaps in tests may not implement close().
      }
      pumpThumbDecodeQueue();
      return;
    }
    cached.thumb = bitmap;
    cached.thumbState = 'ready';
    imageStateEpoch += 1;
    // Repaint so deep-zoomed-out frames switch to the thumb's cheap path.
    for (const listener of cached.listeners) listener();
    pumpThumbDecodeQueue();
  };
  const fail = (): void => {
    thumbDecodeInFlight -= 1;
    pendingThumbCount = Math.max(0, pendingThumbCount - 1);
    cached.thumbState = 'failed';
    imageStateEpoch += 1;
    // Repaint only when a cold low-zoom entry needs to fall back to
    // demandFullRes (outside live gestures so the gesture queue stays parked).
    if (
      cached.status === 'cold' &&
      imageCache.get(cached.src) === cached &&
      !imageResampleGestureActive()
    ) {
      for (const listener of cached.listeners) listener();
    }
    pumpThumbDecodeQueue();
  };
  // v52.17: a ready element hands its own bitmap to the resample (zero
  // extra decode — the load already paid for it). A COLD entry decodes the
  // 256px thumb straight from the source bytes instead: overview painting
  // never materialises the full-resolution texture at all.
  if (cached.image !== null && cached.status === 'ready') {
    create(cached.image, { resizeWidth: IMAGE_THUMB_MAX_EDGE, resizeQuality: 'high' })
      .then(settle)
      .catch(fail);
    return;
  }
  if (typeof fetch !== 'function') {
    fail();
    return;
  }
  fetch(cached.src)
    .then((response) => {
      if (!response.ok) throw new Error(`thumb source fetch failed: ${response.status}`);
      return response.blob();
    })
    .then((blob) => create(blob, { resizeWidth: IMAGE_THUMB_MAX_EDGE, resizeQuality: 'high' }))
    .then(settle)
    .catch(fail);
}

/** The ready thumb for an image source, or null while pending/unsupported. */
function cachedThumbnail(src: string): ImageBitmap | null {
  const cached = imageCache.get(src);
  return cached !== undefined && cached.thumbState === 'ready' ? cached.thumb : null;
}

/**
 * v52.8: true while a deep-minified draw's thumb is still decoding. The load
 * burst of a photo-heavy project lands here for every image at once — paying
 * the full-res minify scan per frame for each of them was the measured 162 ms
 * steady / 390 ms worst load frames (on-device screenshot, 5% zoom, 6 fps).
 * Those transient frames draw the placeholder instead.
 */
function imageThumbPending(src: string): boolean {
  const cached = imageCache.get(src);
  return cached !== undefined && cached.thumbState === 'pending';
}

/**
 * v52.9: thumbs whose async decode has started but not landed. A number above
 * the threshold below means "a decode burst is in flight" — a project Open
 * (every photo's onload fires within the same window) or a large import.
 */
let pendingThumbCount = 0;
/**
 * v52.9: while this many thumbs decode at once, the burst's frames must not
 * pay ANY first full-res sample — the open path paints before the fit effect
 * runs, so the camera can still sit near 1:1 and every landing photo would
 * otherwise take its upload + mip-chain stall in the same couple of frames
 * (the surviving 6 fps load screenshot on v52.8). Above the threshold those
 * draws are placeholders until the burst drains; a single pending thumb (one
 * image inserted into a quiet document) keeps the sharp direct draw.
 * v52.10: the counter covers queued + in-flight decodes, and the CanvasStage
 * repaint storm throttle keys off it (imageThumbBurstActive).
 */
const PENDING_THUMB_BURST_THRESHOLD = 4;
/**
 * v52.13: the progressive placeholder rule engages from the SECOND
 * concurrent pending thumb, not the fifth. The real-content diagnostics
 * pinned the open window's worst frames (301 ms) on the first paints, which
 * ran with 1-4 pending thumbs — under the old >4 rule every image landing
 * in that window paid a full-res first sample or a surface build (10-30 ms
 * each on the iGPU) BEFORE the burst counter crossed 4. From the second
 * pending thumb those draws are placeholders; the thumbs land progressively
 * and the refill path sharpens afterwards. A single pending thumb (one
 * image inserted into a quiet document) still keeps the sharp direct draw —
 * the v52.9 single-insert contract is intact.
 */
const PENDING_THUMB_EARLY_BURST = 2;

/**
 * v52.10: true while a thumb decode burst is in flight (an Open or a mass
 * import). The stage throttles its asset-landing repaints while this holds —
 * one shell re-render per window instead of one per rAF.
 */
export function imageThumbBurstActive(): boolean {
  return pendingThumbCount > PENDING_THUMB_BURST_THRESHOLD;
}

/**
 * v52.17: entry acquisition. Creates (or refreshes) the cache entry WITHOUT
 * touching the network — the natural dimensions arrive from the command's
 * asset metadata, the thumbnail decodes from the source bytes on demand,
 * and the full-resolution element only materialises when a pass actually
 * needs its pixels (see demandFullRes).
 */
function ensureImageEntry(
  src: string,
  natural: { readonly width: number; readonly height: number } | null,
  onChange?: () => void,
): CachedImage | null {
  if (src.length === 0 || typeof Image === 'undefined') return null;
  let cached = imageCache.get(src);
  if (cached === undefined) {
    cached = {
      image: null,
      status: 'cold',
      listeners: new Set(),
      thumb: null,
      thumbState: 'unneeded',
      src,
      naturalWidth: natural?.width ?? 0,
      naturalHeight: natural?.height ?? 0,
      lastFullUse: 0,
      loadQueued: false,
      errorCount: 0,
      lastErrorAt: 0,
      errorRetryTimer: null,
    };
    imageCache.set(src, cached);
  } else if (natural !== null) {
    if (cached.naturalWidth === 0 && natural.width > 0) cached.naturalWidth = natural.width;
    if (cached.naturalHeight === 0 && natural.height > 0) cached.naturalHeight = natural.height;
  }
  if (onChange !== undefined) cached.listeners.add(onChange);
  return cached;
}

/**
 * v52.17: starts (or queues) the full-resolution load for a cold entry.
 * Loads run behind IMAGE_LOAD_CONCURRENCY; a live camera gesture parks the
 * queue entirely (the thumb/surface carries the visuals meanwhile) and the
 * 600 ms single-slot resume window mirrors the thumb queue. The entry that
 * just loaded is the LRU-newest and never evicts itself.
 */
function demandFullRes(cached: CachedImage): HTMLImageElement | null {
  if (cached.status === 'ready') {
    imageCacheClock += 1;
    cached.lastFullUse = imageCacheClock;
    return cached.image;
  }
  if (cached.status === 'error') {
    // v52.20: a failed load retries after its cooldown (bounded); inside the
    // cooldown window, or past the retry limit, it stays a placeholder.
    if (!retryFailedImageLoad(cached)) return null;
  } else if (cached.status === 'loading') {
    return null;
  }
  if (cached.loadQueued) return null;
  const sinceGestureEnd =
    gestureFastPathDeadline > 0 ? nowMs() - gestureFastPathDeadline : Number.POSITIVE_INFINITY;
  const concurrency =
    sinceGestureEnd < THUMB_RESUME_SINGLE_SLOT_MS ? 1 : IMAGE_LOAD_CONCURRENCY;
  if (imageLoadInFlight < concurrency && !imageResampleGestureActive()) {
    startImageLoad(cached);
    // Test stubs (and tiny cached sources) can resolve onload synchronously.
    return cached.image;
  }
  cached.loadQueued = true;
  imageLoadQueue.push(cached);
  return null;
}

/**
 * v52.17: UNQUEUED demand — the legacy-src contract (dimensions unknown
 * until decode) and test stubs keep the old immediate-load behaviour: the
 * element loads right away regardless of gesture state, exactly like the
 * pre-v52.17 requestImage did. Bulk-imported (metadata-carrying) sources
 * never take this path.
 */
function demandFullResImmediate(cached: CachedImage): HTMLImageElement | null {
  if (cached.status === 'ready') {
    imageCacheClock += 1;
    cached.lastFullUse = imageCacheClock;
    return cached.image;
  }
  if (cached.status === 'error') {
    // v52.20: same bounded retry as the queued path (legacy-src contract).
    if (!retryFailedImageLoad(cached)) return null;
  } else if (cached.status !== 'cold') {
    return null;
  }
  startImageLoad(cached);
  return cached.image;
}

/**
 * v52.20: demotes a failed entry back to 'cold' when its retry cooldown has
 * elapsed and the retry limit is not exhausted. Returns whether the caller
 * may start (or queue) a fresh load.
 */
function retryFailedImageLoad(cached: CachedImage): boolean {
  if (cached.errorCount >= IMAGE_LOAD_RETRY_LIMIT) return false;
  const sinceError = nowMs() - cached.lastErrorAt;
  if (sinceError < imageLoadRetryCooldownMs()) return false;
  cached.status = 'cold';
  return true;
}

/**
 * v52.20: ONE repaint one cooldown after a load failure, so the retry fires
 * even while the user keeps the view perfectly still (a paint is what calls
 * demandFullRes — without this, a healed retry would wait for the next
 * interaction). Identity- and status-guarded: an entry replaced by
 * clearImageCache or already loading never repaints anything.
 */
function scheduleErrorRetryRepaint(cached: CachedImage): void {
  if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') return;
  if (cached.errorRetryTimer !== null) {
    window.clearTimeout(cached.errorRetryTimer);
    cached.errorRetryTimer = null;
  }
  cached.errorRetryTimer = window.setTimeout(() => {
    cached.errorRetryTimer = null;
    if (imageCache.get(cached.src) !== cached) return;
    if (cached.status !== 'error') return;
    for (const listener of cached.listeners) listener();
  }, imageLoadRetryCooldownMs());
}

function pumpImageLoadQueue(): void {
  if (imageLoadQueue.length === 0) return;
  if (imageResampleGestureActive()) {
    scheduleQueueResumeTimer(gestureFastPathDeadline - nowMs());
    return;
  }
  const sinceGestureEnd =
    gestureFastPathDeadline > 0 ? nowMs() - gestureFastPathDeadline : Number.POSITIVE_INFINITY;
  const inResumeWindow = sinceGestureEnd < THUMB_RESUME_SINGLE_SLOT_MS;
  const concurrency = inResumeWindow ? 1 : IMAGE_LOAD_CONCURRENCY;
  while (imageLoadInFlight < concurrency && imageLoadQueue.length > 0) {
    const next = imageLoadQueue.shift();
    if (next === undefined) return;
    next.loadQueued = false;
    if (next.status !== 'cold') continue;
    startImageLoad(next);
  }
  if (inResumeWindow && imageLoadQueue.length > 0) {
    scheduleQueueResumeTimer(THUMB_RESUME_SINGLE_SLOT_MS - sinceGestureEnd);
  }
}

function removeFromImageLoadQueue(cached: CachedImage): void {
  if (!cached.loadQueued) return;
  cached.loadQueued = false;
  const index = imageLoadQueue.indexOf(cached);
  if (index >= 0) imageLoadQueue.splice(index, 1);
}

/**
 * Forces full-resolution loading/decoding of the given image URLs for export
 * or preview rendering, bypassing camera gesture parking and the post-gesture
 * single-slot throttle. Never resolves while a requested image is merely
 * queued behind the interactive viewport loader.
 */
export async function ensureImageSourcesReady(
  sources: readonly string[],
  timeoutMs = 15000,
): Promise<{ readonly ready: number; readonly failed: number; readonly timedOut: number }> {
  if (typeof Image === 'undefined') return { ready: 0, failed: 0, timedOut: 0 };
  const unique = new Set<string>();
  for (const src of sources) {
    if (src.length > 0) unique.add(src);
  }
  if (unique.size === 0) return { ready: 0, failed: 0, timedOut: 0 };

  const entries: CachedImage[] = [];
  for (const src of unique) {
    const entry = ensureImageEntry(src, null);
    if (entry === null) continue;
    // Keep export targets newest in the LRU so they don't evict one another.
    imageCacheClock += 1;
    entry.lastFullUse = imageCacheClock;
    if (entry.status === 'error' && entry.errorCount < IMAGE_LOAD_RETRY_LIMIT) {
      entry.status = 'cold';
    }
    entries.push(entry);
  }

  const deadline = nowMs() + Math.max(0, timeoutMs);
  await new Promise<void>((resolve) => {
    let settled = false;
    let activeForExport = 0;
    const listeners = new Map<CachedImage, () => void>();
    let timer: number | null = null;

    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (timer !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(timer);
        timer = null;
      }
      for (const [entry, listener] of listeners) {
        entry.listeners.delete(listener);
      }
      listeners.clear();
      resolve();
    };

    const advance = (): void => {
      if (settled) return;
      let pending = 0;
      for (const entry of entries) {
        if (entry.status === 'ready') {
          imageCacheClock += 1;
          entry.lastFullUse = imageCacheClock;
          continue;
        }
        if (entry.status === 'error') continue;
        pending += 1;
        if (entry.status === 'cold' && activeForExport < EXPORT_IMAGE_LOAD_CONCURRENCY) {
          removeFromImageLoadQueue(entry);
          activeForExport += 1;
          startImageLoad(entry);
          // Test stubs may resolve onload synchronously inside startImageLoad.
          const afterStatus: CachedImage['status'] = (
            entry as { status: CachedImage['status'] }
          ).status;
          if (afterStatus === 'ready' || afterStatus === 'error') {
            activeForExport = Math.max(0, activeForExport - 1);
            pending -= 1;
          }
        }
      }
      if (pending === 0) finish();
    };

    for (const entry of entries) {
      if (entry.status === 'ready' || entry.status === 'error') continue;
      const onChange = (): void => {
        if (entry.status === 'ready' || entry.status === 'error') {
          activeForExport = Math.max(0, activeForExport - 1);
          entry.listeners.delete(onChange);
          listeners.delete(entry);
        }
        advance();
      };
      listeners.set(entry, onChange);
      entry.listeners.add(onChange);
    }

    advance();
    if (!settled && typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      timer = window.setTimeout(finish, Math.max(0, deadline - nowMs()));
    } else if (!settled) {
      // No timer environment available; resolve once current microtasks settle.
      void Promise.resolve().then(() => {
        if (!settled) advance();
      });
    }
  });

  // Ensure decoded bitmaps are ready before the caller draws to an export canvas.
  const decodeTasks: Promise<unknown>[] = [];
  let ready = 0;
  let failed = 0;
  let timedOut = 0;
  for (const entry of entries) {
    if (entry.status === 'ready' && entry.image !== null) {
      ready += 1;
      const decodable = entry.image as HTMLImageElement & { decode?: () => Promise<void> };
      if (typeof decodable.decode === 'function') {
        decodeTasks.push(decodable.decode().catch(() => undefined));
      }
    } else if (entry.status === 'error') {
      failed += 1;
    } else {
      timedOut += 1;
    }
  }
  if (decodeTasks.length > 0) await Promise.all(decodeTasks);
  return { ready, failed, timedOut };
}

function startImageLoad(cached: CachedImage): void {
  removeFromImageLoadQueue(cached);
  const image = new Image();
  cached.image = image;
  cached.status = 'loading';
  imageLoadInFlight += 1;
  image.onload = () => {
    imageLoadInFlight = Math.max(0, imageLoadInFlight - 1);
    // An orphaned load (the cache was cleared mid-flight) must not corrupt
    // the byte accounting of the fresh cache.
    if (imageCache.get(cached.src) !== cached) {
      pumpImageLoadQueue();
      return;
    }
    cached.naturalWidth = image.naturalWidth || image.width || cached.naturalWidth;
    cached.naturalHeight = image.naturalHeight || image.height || cached.naturalHeight;
    cached.status = 'ready';
    imageStateEpoch += 1;
    imageCacheBytes += cached.naturalWidth * cached.naturalHeight * 4;
    // v52.20: a success clears the failure bookkeeping — the next eviction
    // cycle starts from a clean retry budget. A thumb that failed during a
    // previous load window gets another chance now that the element exists
    // (decodeThumb prefers resampling the live element — zero extra decode).
    cached.errorCount = 0;
    cached.lastErrorAt = 0;
    if (cached.errorRetryTimer !== null) {
      window.clearTimeout(cached.errorRetryTimer);
      cached.errorRetryTimer = null;
    }
    if (cached.thumbState === 'failed' && cached.naturalWidth > IMAGE_THUMB_MAX_EDGE * 2) {
      cached.thumbState = 'unneeded';
    }
    requestImageThumb(cached);
    enforceImageCacheBudget(cached);
    for (const listener of cached.listeners) listener();
    pumpImageLoadQueue();
    pumpThumbDecodeQueue();
  };
  image.onerror = () => {
    imageLoadInFlight = Math.max(0, imageLoadInFlight - 1);
    if (imageCache.get(cached.src) !== cached) {
      pumpImageLoadQueue();
      return;
    }
    cached.status = 'error';
    cached.image = null;
    imageStateEpoch += 1;
    // v52.20: bounded self-healing instead of a permanent placeholder — see
    // IMAGE_LOAD_RETRY_COOLDOWN_MS.
    cached.errorCount += 1;
    cached.lastErrorAt = nowMs();
    scheduleErrorRetryRepaint(cached);
    for (const listener of cached.listeners) listener();
    pumpImageLoadQueue();
  };
  image.decoding = 'async';
  image.src = cached.src;
}

/**
 * v52.17: LRU byte budget for the decoded full-resolution inventory. Only
 * READY entries hold estimated bytes; eviction drops the element (and its
 * texture) while keeping the thumbnail, dimensions and listeners, so the
 * overview keeps painting from thumbs and a later zoom-in reloads through
 * the bounded queue. Entries served thumb-only never bump lastFullUse, so
 * an overview session ages its whole full-res inventory out gracefully.
 */
function enforceImageCacheBudget(justLoaded: CachedImage | null): void {
  const budget = imageCacheBudgetOverrideBytes ?? IMAGE_CACHE_MAX_BYTES;
  if (imageCacheBytes <= budget) return;
  const candidates: CachedImage[] = [];
  for (const entry of imageCache.values()) {
    if (entry.status === 'ready' && entry !== justLoaded) candidates.push(entry);
  }
  candidates.sort((left, right) => left.lastFullUse - right.lastFullUse);
  for (const entry of candidates) {
    if (imageCacheBytes <= budget) break;
    if (entry.image === null) continue;
    imageCacheBytes -= entry.naturalWidth * entry.naturalHeight * 4;
    entry.image = null;
    entry.status = 'cold';
    entry.loadQueued = false;
    totalImageCacheEvictions += 1;
  }
}

/** v52.17 test hook: overrides the full-res inventory byte budget (null restores). */
let imageCacheBudgetOverrideBytes: number | null = null;

export function setImageCacheBudgetForTests(bytes: number | null): void {
  imageCacheBudgetOverrideBytes = bytes;
  // A shrunk budget enforces immediately so eviction sequences stay
  // deterministic without waiting for the next onload.
  if (bytes !== null) enforceImageCacheBudget(null);
}

/**
 * v52.20 test hook: overrides the failed-load retry cooldown (null restores
 * the 2 s default). Suites set 0 so a retry can be asserted synchronously.
 */
let imageLoadRetryCooldownOverrideMs: number | null = null;

export function setImageLoadRetryCooldownForTests(ms: number | null): void {
  imageLoadRetryCooldownOverrideMs = ms;
}

function imageLoadRetryCooldownMs(): number {
  return imageLoadRetryCooldownOverrideMs ?? IMAGE_LOAD_RETRY_COOLDOWN_MS;
}

/** v52.17 test hook: the decoded full-res inventory the painter holds. */
export function imageCacheInventoryForTests(): {
  readonly entries: number;
  readonly ready: number;
  readonly bytes: number;
  readonly evictions: number;
} {
  let ready = 0;
  for (const entry of imageCache.values()) {
    if (entry.status === 'ready') ready += 1;
  }
  return {
    entries: imageCache.size,
    ready,
    bytes: imageCacheBytes,
    evictions: totalImageCacheEvictions,
  };
}

/**
 * Releases a temporary offscreen canvas's GPU/RAM backing store immediately
 * instead of waiting for Chromium/WebView2 lazy GC cycles.
 */
function disposeCanvasSurface(canvas: HTMLCanvasElement | null | undefined): void {
  if (canvas === null || canvas === undefined) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Ignore read-only stub canvases in unit tests.
  }
}

/**
 * Unregisters an asset-change callback from every cached image entry so
 * unmounted views or transient callers never leak closures across a session.
 */
export function unregisterImageAssetListener(listener: () => void): void {
  for (const cached of imageCache.values()) {
    cached.listeners.delete(listener);
  }
}

/**
 * Test hook for deterministic suites and browser probes. Production rendering
 * keeps the cache private, while a failed/loaded URL can be retried explicitly.
 */
export function clearImageCache(): void {
  for (const cached of imageCache.values()) {
    if (cached.errorRetryTimer !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
      window.clearTimeout(cached.errorRetryTimer);
      cached.errorRetryTimer = null;
    }
    cached.listeners.clear();
    if (cached.thumb !== null) {
      // ImageBitmap.close is widely available; guard anyway for stubs.
      try {
        cached.thumb.close();
      } catch {
        // Ignore: a stub bitmap without close() is garbage-collected.
      }
    }
  }
  imageCache.clear();
  // v52.17: the full-res inventory dies with the cache — queued loads are
  // dropped and in-flight onload handlers check the identity guard before
  // touching the fresh cache's accounting.
  imageCacheBytes = 0;
  imageCacheClock = 0;
  imageCacheBudgetOverrideBytes = null;
  imageLoadQueue.length = 0;
  imageLoadInFlight = 0;
  imageStateEpoch = 0;
  clearQueueResumeTimer();
  totalImageCacheEvictions = 0;
  for (const entry of scaledImageCache.values()) {
    disposeCanvasSurface(entry.canvas);
  }
  scaledImageCache.clear();
  scaledImageTotalBytes = 0;
  // v52.16: a replaced document orphans its artboard composites with the
  // rest of the painter caches (see EditorShell's Load-document clear).
  for (const entry of artboardCompositeCache.values()) {
    disposeCanvasSurface(entry.canvas);
  }
  artboardCompositeCache.clear();
  artboardCompositeTotalBytes = 0;
  artboardCompositeClock = 0;
  artboardCompositeBudget = 0;
  artboardCompositeSpentMs = 0;
  artboardCompositeTimeBudgetMs = ARTBOARD_COMPOSITE_TIME_BUDGET_MS;
  totalArtboardCompositeBuilds = 0;
  passCompositeStaleServed = 0;
  if (backdropSurface !== null) {
    disposeCanvasSurface(backdropSurface.canvas);
    backdropSurface = null;
  }
  wrapLineCacheEpoch += 1;
  renderPassDepth = 0;
  pendingThumbCount = 0;
  // v52.10: drop queued thumb decodes; the in-flight ones resolve against
  // detached entries (their pendingThumbCount decrements are floor-clamped).
  thumbDecodeQueue.length = 0;
  thumbDecodeInFlight = 0;
  surfaceBuildBudget = 0;
  surfaceBuildSpentMs = 0;
  surfaceBuildTimeBudgetMs = SURFACE_BUILD_TIME_BUDGET_MS;
  pendingSurfaceRefills = 0;
  gestureFastPathDeadline = 0;
  passSurfaceBuildMaxMs = 0;
  passStaleServed = 0;
  passDeferredSurfaces = 0;
  passDirectImageDraws = 0;
  passThumbServed = 0;
  passColdStanddowns = 0;
  passImagePlaceholders = 0;
  warmedDirectSources.clear();
  lastRenderDurationMs = 0;
  passSurfaceDemand = 0;
  lastPassSurfaceDemand = 0;
  totalSurfaceBuilds = 0;
  totalSurfaceBuildMs = 0;
  totalSurfaceBuildMaxMs = 0;
  totalSurfaceBuildsDuringGesture = 0;
  totalCacheEvictions = 0;
}

/**
 * Display-resolution resample of a decoded image.
 *
 * Dragging or zooming repaints the whole scene every frame. Drawing a 20-35MB
 * photo straight from its full-resolution bitmap saturates the rasterizer and
 * drops frames. Each image is instead resampled once into an offscreen surface
 * sized to what the screen actually shows (plus zoom headroom), and every
 * frame then composites from that small surface. The cache is keyed by the
 * image source (blob URLs are unique per decode) and evicted least-recently
 * used.
 */
interface ScaledImageSurface {
  readonly canvas: HTMLCanvasElement;
  /** Source-crop (natural image pixels) this surface covers. */
  readonly crop: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  /** Approximate RGBA bytes held by this surface. */
  readonly bytes: number;
  lastUsed: number;
}

const scaledImageCache = new Map<string, ScaledImageSurface>();

/**
 * Zoom-gesture fast path + progressive refill (v52.5).
 *
 * A zoom crossing a 64·2^k ladder rung used to rebuild every visible image's
 * surface with a high-quality resample in that frame (budget-capped at 8, the
 * rest drawn straight from full-resolution bitmaps). On photo-heavy documents
 * the on-device benchmark (v52.4, Extreme: 8×9 photos of 2048px) measured
 * exactly that frame as a ≥100 ms freeze: one high-quality resample of a
 * 2048px source costs ~10 ms on an integrated GPU, so 8 builds plus dozens
 * of full-res direct composites landed in a single wheel frame.
 *
 * The policy is now four rules:
 *  1. While a zoom gesture is live (the stage calls `markImageResampleGesture`
 *     on every ctrl/meta wheel event) a cached surface with a matching crop is
 *     stretched (momentarily soft) — never rebuilt mid-gesture.
 *  2. NO surface is built at all while the gesture is live — not even for an
 *     uncached image (v52.6). The v52.5 rule still allowed the pass's first
 *     build, and at the top of a zoom sweep that build is the most expensive
 *     one: a full-resolution 2048px surface, unlimited-time. The paint path
 *     now falls back to the direct draw it already owns and reports the
 *     deferral; the wheel-settle paint plus the refill loop build everything
 *     afterwards, inside the per-pass budget.
 *  3. After the gesture settles, builds are ALSO time-budgeted per pass; a
 *     budget-exhausted pass serves the stale (soft) surface instead of
 *     falling back to full-res direct draws, and the stage's refill loop
 *     repaints a few times until every surface is sharp again. Non-progressive
 *     callers (exports) opt out of rule 3's soft fallback so exported pixels
 *     stay sharp — they keep the old rebuild-or-direct contract.
 *  4. Progressive surfaces are fair-share sized (v52.6): each surface's target
 *     is capped at an even slice of the cache's byte budget divided by the
 *     number of images the cache is actually holding, so the WHOLE visible
 *     set fits without evicting itself. On the 72-photo Extreme document the
 *     uncapped want at high zoom was ~900 MB against a 320 MB budget: every
 *     insert evicted a visible entry, the next pass rebuilt it (rule-2's
 *     unlimited first build), evicted another — sustained multi-MB canvas
 *     alloc/free churn feeding the GPU driver and the garbage collector. The
 *     on-device v52.5 report measured exactly that as 3-4 discrete 50-139 ms
 *     long tasks while p95 stayed 8.8 ms. Exports keep the uncapped target.
 */
let gestureFastPathDeadline = 0;

/** Test hook: force the zoom-gesture window closed (settle-path assertions). */
export function expireImageResampleGestureForTests(): void {
  gestureFastPathDeadline = 0;
}

/** v52.6 telemetry: per-pass counters, reset by every renderDocument call. */
let passSurfaceBuildMaxMs = 0;
let passStaleServed = 0;
let passDeferredSurfaces = 0;
let passDirectImageDraws = 0;
/** v52.8 telemetry: images composited from their 256px thumb this pass. */
let passThumbServed = 0;
/** v52.10 telemetry: cold textures stood down on a thumb/placeholder this pass. */
let passColdStanddowns = 0;
/**
 * v52.19 telemetry: images painted as the dark checker PLACEHOLDER this pass
 * (no pixels yet — loading, evicted mid-reload, or thumb still decoding). The
 * drag-backdrop capture reads this to refuse freezing a mid-load frame: a
 * backdrop captured over placeholders would keep those images invisible for
 * the whole gesture while a per-frame full render pops them back in within a
 * beat — exactly the on-device "rest of the images vanish while dragging
 * one" report.
 */
let passImagePlaceholders = 0;
/** v52.10: cold first samples taken by this pass (metered; see IMAGE_COLD_SAMPLE_PER_PASS). */
let passColdSamples = 0;
/**
 * v52.9→v52.10: sources whose full-resolution texture has already been sampled
 * at least once by a direct composite. A warm texture is GPU-resident —
 * re-drawing it direct is the cheap sharp path. A cold one pays upload + mip
 * build on its first sample, and since v52.10 that sample is metered
 * (IMAGE_COLD_SAMPLE_PER_PASS; zero while a gesture is live).
 */
const warmedDirectSources = new Set<string>();
/** v52.9: wall-clock duration of the last renderDocument pass (Perf HUD). */
let lastRenderDurationMs = 0;
/** v52.6 fair-share input: surface requests served by the PREVIOUS pass. */
let passSurfaceDemand = 0;
let lastPassSurfaceDemand = 0;
/** v52.6 telemetry: cumulative counters — the on-device benchmark reports the per-scenario delta. */
let totalSurfaceBuilds = 0;
let totalSurfaceBuildMs = 0;
let totalSurfaceBuildMaxMs = 0;
let totalSurfaceBuildsDuringGesture = 0;
let totalCacheEvictions = 0;

export interface ImageSurfaceStats {
  /** Live cache occupancy at read time. */
  readonly cacheEntries: number;
  /** Approximate RGBA bytes held by cached surfaces at read time. */
  readonly cacheBytes: number;
  /** Cumulative (since clearImageCache) surface builds. */
  readonly totalBuilds: number;
  /** Cumulative wall-clock ms spent building surfaces. */
  readonly totalBuildMs: number;
  /** Slowest single build ever measured. */
  readonly totalBuildMaxMs: number;
  /** Cumulative builds that happened while the camera gesture window was live. */
  readonly totalBuildsDuringGesture: number;
  /** Cumulative LRU evictions. */
  readonly totalEvictions: number;
  /** Slowest build in the LAST paint pass. */
  readonly lastPassBuildMaxMs: number;
  /** Stale (soft) surfaces served in the last pass. */
  readonly lastPassStaleServed: number;
  /** Surfaces deferred (no build) in the last pass. */
  readonly lastPassDeferred: number;
  /** Images composited straight from their decoded bitmap in the last pass. */
  readonly lastPassDirectDraws: number;
  /** Images composited from their 256px thumb in the last pass (v52.8). */
  readonly lastPassThumbServed: number;
  /** Cold textures stood down on a thumb/placeholder in the last pass (v52.10). */
  readonly lastPassColdStanddowns: number;
  /** Images painted as the dark checker placeholder in the last pass (v52.19). */
  readonly lastPassImagePlaceholders: number;
  /** Distinct images that requested a surface in the last pass (the share divisor's input). */
  readonly lastPassDemand: number;
}

/**
 * v52.6: a snapshot of the image-surface subsystem's state. The benchmark
 * samples this before/after each scenario — "wheel-zoom built 0 surfaces,
 * evicted 0, drew 72 direct" is the shape of a healthy zoom sweep, and any
 * surviving freeze with those numbers points OUTSIDE the surface path.
 */
export function readImageSurfaceStats(): ImageSurfaceStats {
  return {
    cacheEntries: scaledImageCache.size,
    cacheBytes: scaledImageTotalBytes,
    totalBuilds: totalSurfaceBuilds,
    totalBuildMs: totalSurfaceBuildMs,
    totalBuildMaxMs: totalSurfaceBuildMaxMs,
    totalBuildsDuringGesture: totalSurfaceBuildsDuringGesture,
    totalEvictions: totalCacheEvictions,
    lastPassBuildMaxMs: passSurfaceBuildMaxMs,
    lastPassStaleServed: passStaleServed,
    lastPassDeferred: passDeferredSurfaces,
    lastPassDirectDraws: passDirectImageDraws,
    lastPassThumbServed: passThumbServed,
    lastPassColdStanddowns: passColdStanddowns,
    lastPassImagePlaceholders: passImagePlaceholders,
    lastPassDemand: lastPassSurfaceDemand,
  };
}

/**
 * v52.9: how long the last renderDocument pass took, in ms. The Perf HUD
 * shows this next to its frame-time metrics so a "6 fps" moment splits into
 * "the paint itself is expensive" (high paint ms) vs "the main thread was
 * busy elsewhere" (low paint ms + long tasks) — the exact split the load-
 * window screenshot needed.
 */
export function readLastRenderDurationMs(): number {
  return lastRenderDurationMs;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : 0;
}

/** Extends the zoom fast-path window; call once per zoom wheel event. */
export function markImageResampleGesture(settleMs = 220): void {
  gestureFastPathDeadline = nowMs() + settleMs;
}

/** True while a zoom gesture is considered live. */
export function imageResampleGestureActive(): boolean {
  return nowMs() < gestureFastPathDeadline;
}
// Photo-collage documents routinely show 15-25 distinct photos per frame
// (several duplicated/variant artboards). A 12-entry LRU thrashed under
// that: every pan frame evicted and rebuilt high-quality resamples, which
// both stuttered the pan and briefly showed soft surfaces. 32 entries was
// still far too small for icon/collage documents: a frame that shows more
// images than the cap evicts its own freshly built surfaces, so EVERY paint
// rebuilt up to the whole visible set — with a 690-image import that was
// ~660 canvas allocations + high-quality resamples per frame, and the
// decode-complete cascade of 690 loads re-painted hundreds of times. The
// cache now holds up to 512 entries; the byte budget below stays the real
// memory guard (512 minimum-size 64×64 surfaces are ~8 MB, so the entry
// cap only bites on genuinely large photo sets).
const SCALED_IMAGE_CACHE_LIMIT = 512;
/** Total RGBA bytes the cache may hold before LRU eviction kicks in. */
const SCALED_IMAGE_CACHE_MAX_BYTES = 320 * 1024 * 1024;
/**
 * v52.6 fair-share divisor floor. Documents showing fewer images than this
 * keep the full 1.5×-headroom target for every surface; anything larger
 * splits the byte budget evenly (see rule 4 above), each surface capped at
 * SCALED_IMAGE_CACHE_MAX_BYTES / occupancy so the visible set never evicts
 * itself. 16 keeps every realistic single-screen collage uncapped while
 * making the 72-224 photo documents — the freeze reports — fit by construction.
 */
const SURFACE_SHARE_MIN_IMAGES = 16;
/**
 * Images whose on-screen destination is at or below this device-pixel area
 * are drawn straight from the decoded bitmap — compositing a ≤64×64 dest is
 * cheap regardless of source size, while a cached surface per far-zoomed-out
 * image is exactly what made thousand-image documents thrash the cache.
 * Returning "no surface" from scaledImageFor makes the paint path fall back
 * to the direct drawImage it already owns.
 */
const DIRECT_DRAW_MAX_DEVICE_PIXELS = 64 * 64;
/**
 * Hard cap on new surface builds per paint pass. The LRU can only absorb so
 * many images per frame; without this cap the first paint after a large
 * import or a zoom-out paid for hundreds of resamples in one frame. The
 * cache then fills across the following frames (budget resets each paint).
 */
const SURFACE_BUDGET_PER_PAINT = 8;
let surfaceBuildBudget = 0;
/** Running sum of entry.bytes, maintained on insert/evict/clear. */
let scaledImageTotalBytes = 0;
/**
 * v52.5 wall-clock budget for surface builds within one paint pass. The count
 * cap above assumed each resample costs ~1 ms; on integrated GPUs a
 * high-quality resample of a 2048px source costs ~10 ms, so 8 builds in one
 * pass WAS the ≥100 ms wheel-zoom freeze from the v52.4 on-device benchmark.
 * The time budget is the real, machine-adaptive guard: once the pass has spent
 * this much time building, further builds defer to later passes. At least one
 * build per pass always proceeds so the cache keeps making progress even on
 * slow hardware (progressive sharpening, never a stall).
 */
const SURFACE_BUILD_TIME_BUDGET_MS = 4;
let surfaceBuildTimeBudgetMs = SURFACE_BUILD_TIME_BUDGET_MS;
/** Milliseconds this paint pass has spent building surfaces so far. */
let surfaceBuildSpentMs = 0;
/**
 * Surfaces the last paint pass served stale-soft (or deferred entirely)
 * because the budget ran out — the stage's refill loop repaints until this
 * clears, so softness lasts a few frames instead of until the next edit.
 */
let pendingSurfaceRefills = 0;
/** Surfaces at or below this size are built exactly; resampling them is cheap. */
export const SURFACE_SIZE_STEP_PX = 64;
/** Hard pixel ceiling for one resampled surface (~67 MB of RGBA). */
const MAX_SURFACE_PIXELS = 4096 * 4096;
let scaledImageClock = 0;

/**
 * Snaps a surface dimension onto the 64·2^k ladder (64, 128, 256, …).
 *
 * A resize drag or a zoom changes the on-screen size continuously; without
 * quantization the resampled surface would be rebuilt — a full high-quality
 * resample of the source — on every single frame. On the ladder, a slow size
 * change keeps hitting the same rung and only crosses a rebuild boundary
 * once per doubling, while the always-equal-or-larger surface never costs
 * sharpness. Sizes at or below the step are built exactly: their resample
 * cost is negligible.
 */
export function quantizedSurfaceSize(value: number): number {
  if (!(value > SURFACE_SIZE_STEP_PX)) return Math.max(1, Math.round(value));
  const exponent = Math.ceil(Math.log2(value / SURFACE_SIZE_STEP_PX) - 1e-9);
  return SURFACE_SIZE_STEP_PX * 2 ** exponent;
}

let scaledImageSurfaceFactory:
  | ((width: number, height: number) => HTMLCanvasElement | null)
  | null = null;

/**
 * Test hook: replaces offscreen surface construction so cache reuse can be
 * asserted without a real 2D canvas. Pass `null` to restore the default.
 */
export function setScaledImageSurfaceFactoryForTests(
  factory: ((width: number, height: number) => HTMLCanvasElement | null) | null,
): void {
  scaledImageSurfaceFactory = factory;
}

/** Test hook: current number of cached resampled surfaces. */
export function scaledImageCacheSizeForTests(): number {
  return scaledImageCache.size;
}

/** Test hook: the number of surfaces built during the current paint pass. */
export function surfaceBuildsThisPassForTests(): number {
  return SURFACE_BUDGET_PER_PAINT - surfaceBuildBudget;
}

/**
 * Test hook: overrides the per-pass wall-clock build budget. Pass `null` to
 * restore the production default (4 ms). A budget of 0 lets exactly one build
 * per pass through — the minimal progress guarantee.
 */
export function setSurfaceBuildTimeBudgetForTests(ms: number | null): void {
  surfaceBuildTimeBudgetMs = ms === null ? SURFACE_BUILD_TIME_BUDGET_MS : Math.max(0, ms);
}

/**
 * True when the last paint pass ended with stale or deferred image surfaces —
 * the signal the stage's refill loop polls to keep sharpening progressively.
 */
export function imageSurfaceRefillPending(): boolean {
  return pendingSurfaceRefills > 0;
}

/** Whether this pass may still build a surface (count cap + time budget). */
function surfaceBuildAllowed(): boolean {
  if (surfaceBuildBudget <= 0) return false;
  if (
    SURFACE_BUDGET_PER_PAINT - surfaceBuildBudget > 0 &&
    surfaceBuildSpentMs >= surfaceBuildTimeBudgetMs
  ) {
    return false;
  }
  return true;
}

function createScaledSurface(width: number, height: number): HTMLCanvasElement | null {
  if (scaledImageSurfaceFactory !== null) return scaledImageSurfaceFactory(width, height);
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  } catch {
    return null;
  }
}

function resampleIntoSurface(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  plan: ImageDrawPlan,
): boolean {
  try {
    const surfaceCtx = canvas.getContext('2d');
    if (surfaceCtx === null) return false;
    surfaceCtx.imageSmoothingEnabled = true;
    try {
      surfaceCtx.imageSmoothingQuality = 'high';
    } catch {
      // Quality hint is best-effort; older engines ignore it.
    }
    surfaceCtx.drawImage(
      image,
      plan.sourceX,
      plan.sourceY,
      plan.sourceWidth,
      plan.sourceHeight,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    return true;
  } catch {
    // A tainted or unavailable 2D context must fall back to direct drawing.
    return false;
  }
}

function scaledImageFor(
  src: string,
  image: HTMLImageElement,
  plan: ImageDrawPlan,
  deviceWidth: number,
  deviceHeight: number,
  allowStale: boolean,
): HTMLCanvasElement | null {
  if (
    !(deviceWidth > 0) ||
    !(deviceHeight > 0) ||
    !Number.isFinite(deviceWidth) ||
    !Number.isFinite(deviceHeight) ||
    !(plan.sourceWidth > 0) ||
    !(plan.sourceHeight > 0)
  ) {
    return null;
  }
  // Far-zoomed-out images composite a tiny destination; sampling directly
  // from the decoded bitmap is cheap, while a cached surface per image is
  // what thrashed the LRU on hundred+-image documents. Below the floor the
  // caller keeps its own direct-draw path and the cache is never touched.
  if (deviceWidth * deviceHeight <= DIRECT_DRAW_MAX_DEVICE_PIXELS) return null;
  // 1.5x headroom keeps small zoom-ins off the rebuild path; never upsample
  // beyond the source crop itself. The ladder quantization keeps resize drags
  // and zooms from rebuilding the surface on every single frame.
  const rawWidth = Math.max(
    1,
    Math.min(plan.sourceWidth, Math.round(deviceWidth * 1.5)),
  );
  const rawHeight = Math.max(
    1,
    Math.min(plan.sourceHeight, Math.round(deviceHeight * 1.5)),
  );
  let targetWidth = Math.min(plan.sourceWidth, quantizedSurfaceSize(rawWidth));
  let targetHeight = Math.min(plan.sourceHeight, quantizedSurfaceSize(rawHeight));
  // One surface may never exceed the pixel budget; oversized requests shrink
  // proportionally — slightly softer at extreme zoom, far cheaper in memory.
  const pixels = targetWidth * targetHeight;
  if (pixels > MAX_SURFACE_PIXELS) {
    const shrink = Math.sqrt(MAX_SURFACE_PIXELS / pixels);
    targetWidth = Math.max(1, Math.floor(targetWidth * shrink));
    targetHeight = Math.max(1, Math.floor(targetHeight * shrink));
  }
  // v52.6 fair share (progressive paints only): cap this surface at an even
  // slice of the cache's byte budget, sized by how many images actually
  // demanded a surface — the previous pass's request count plus the live
  // cache occupancy, whichever is larger. Without it a 72-photo document at
  // high zoom wants ~900 MB of surfaces against a 320 MB budget — every
  // insert evicts a visible entry and the next pass rebuilds it, which is
  // the alloc/evict churn the on-device benchmark caught as 50-139 ms tasks.
  // Capping the TARGET (not just the build) is what keeps a capped entry
  // "covering" its own target on later passes — no rebuild storm. The 0.9
  // factor leaves headroom so N share-sized surfaces sit safely UNDER the
  // budget (N × budget/4/N × 4 == budget exactly would live on the eviction
  // knife-edge and oscillate). Exports (allowStale=false) keep the uncapped
  // target.
  if (allowStale) {
    const shareImages = Math.max(
      SURFACE_SHARE_MIN_IMAGES,
      scaledImageCache.size,
      lastPassSurfaceDemand,
    );
    const shareMaxPixels = (SCALED_IMAGE_CACHE_MAX_BYTES * 0.9) / 4 / shareImages;
    const sharePixels = targetWidth * targetHeight;
    if (sharePixels > shareMaxPixels && shareMaxPixels >= 1) {
      const shrink = Math.sqrt(shareMaxPixels / sharePixels);
      targetWidth = Math.max(1, Math.floor(targetWidth * shrink));
      targetHeight = Math.max(1, Math.floor(targetHeight * shrink));
    }
  }

  // Fair-share input: this image demanded a surface this pass (counted after
  // the direct-draw floor — below it the image never touches the cache).
  passSurfaceDemand += 1;

  const entry = scaledImageCache.get(src);
  const gestureLive = imageResampleGestureActive();
  if (entry !== undefined) {
    const cropMatches =
      Math.abs(entry.crop.x - plan.sourceX) < 0.5 &&
      Math.abs(entry.crop.y - plan.sourceY) < 0.5 &&
      Math.abs(entry.crop.width - plan.sourceWidth) < 0.5 &&
      Math.abs(entry.crop.height - plan.sourceHeight) < 0.5;
    const coversTarget =
      entry.pixelWidth >= targetWidth && entry.pixelHeight >= targetHeight;
    // Hysteresis against the raw ideal: a fresh build always lands within one
    // ladder step of the raw target, so this only trips on a real zoom-out —
    // a zoomed-out frame must not keep compositing a needlessly large
    // surface.
    const notOversized =
      entry.pixelWidth <= rawWidth * 2 && entry.pixelHeight <= rawHeight * 2;
    if (cropMatches && coversTarget && notOversized) {
      scaledImageClock += 1;
      entry.lastUsed = scaledImageClock;
      // v52.17: a sharp surface serve needs the full-res element behind it —
      // this is a genuine full-res use for the inventory's LRU.
      touchFullRes(src);
      return entry.canvas;
    }
    // Soft-serve rules (see the v52.6 comment above): a live gesture always
    // stretches a matching-crop surface, and a budget-exhausted pass does the
    // same for progressive (screen) paints instead of compositing a
    // full-resolution bitmap. The settle/refill path sharpens it a few
    // surfaces per frame afterwards.
    if (cropMatches && gestureLive) {
      scaledImageClock += 1;
      entry.lastUsed = scaledImageClock;
      passStaleServed += 1;
      if (allowStale) pendingSurfaceRefills += 1;
      return entry.canvas;
    }
    if (cropMatches && allowStale && !surfaceBuildAllowed()) {
      scaledImageClock += 1;
      entry.lastUsed = scaledImageClock;
      passStaleServed += 1;
      pendingSurfaceRefills += 1;
      return entry.canvas;
    }
  }
  // v52.6 rule 2: while a zoom gesture is live a progressive paint builds
  // NOTHING — the pass's "first build" used to be unlimited-time, and at the
  // top of a sweep it is the most expensive resample of the whole gesture.
  // The caller's direct draw stands in for this frame; the deferral report
  // makes the settle paint + refill loop rebuild it inside the budget.
  // Exports (allowStale=false) are never gesture-deferred.
  if (gestureLive && allowStale) {
    pendingSurfaceRefills += 1;
    passDeferredSurfaces += 1;
    return null;
  }
  if (!surfaceBuildAllowed()) {
    // Nothing to stretch: the caller's direct draw stands in for this frame.
    // Progressive paints report the deferral so the refill loop retries once
    // the budget resets; exports keep the sharp direct draw unconditionally.
    if (allowStale) {
      pendingSurfaceRefills += 1;
      passDeferredSurfaces += 1;
    }
    return null;
  }

  const buildStart = nowMs();
  const canvas = createScaledSurface(targetWidth, targetHeight);
  if (canvas === null || !resampleIntoSurface(canvas, image, plan)) return null;
  const buildMs = Math.max(0, nowMs() - buildStart);
  surfaceBuildSpentMs += buildMs;
  passSurfaceBuildMaxMs = Math.max(passSurfaceBuildMaxMs, buildMs);
  totalSurfaceBuilds += 1;
  if (gestureLive) totalSurfaceBuildsDuringGesture += 1;
  totalSurfaceBuildMs += buildMs;
  totalSurfaceBuildMaxMs = Math.max(totalSurfaceBuildMaxMs, buildMs);
  surfaceBuildBudget -= 1;
  scaledImageClock += 1;
  // v52.17: building a surface reads the full-resolution bitmap — a
  // genuine full-res use for the inventory's LRU.
  touchFullRes(src);
  const inserted: ScaledImageSurface = {
    canvas,
    crop: {
      x: plan.sourceX,
      y: plan.sourceY,
      width: plan.sourceWidth,
      height: plan.sourceHeight,
    },
    pixelWidth: targetWidth,
    pixelHeight: targetHeight,
    bytes: targetWidth * targetHeight * 4,
    lastUsed: scaledImageClock,
  };
  const previous = scaledImageCache.get(src);
  if (previous !== undefined) {
    scaledImageTotalBytes = Math.max(0, scaledImageTotalBytes - previous.bytes);
    if (previous.canvas !== canvas) disposeCanvasSurface(previous.canvas);
  }
  scaledImageCache.set(src, inserted);
  scaledImageTotalBytes += inserted.bytes;
  evictScaledImages(src);
  return canvas;
}

/**
 * v52.17: refreshes the full-res LRU clock for a source whose pixels the
 * pass genuinely consumed (surface serve/build, direct draw). Thumb-only
 * serves never call this, so an overview session ages its full-res
 * inventory out while the 174 KB thumbs carry the visuals.
 */
function touchFullRes(src: string): void {
  const cached = imageCache.get(src);
  if (cached === undefined || cached.status !== 'ready') return;
  imageCacheClock += 1;
  cached.lastFullUse = imageCacheClock;
}

/**
 * v52.17: read-only surface lookup for COLD entries — a surface left over
 * from an earlier zoom-in that still covers this destination serves without
 * demanding the full-resolution element back, so LRU eviction is invisible
 * wherever the surface cache already carries the display resolution.
 * Conservative by design: only an exact-crop, destination-covering,
 * non-oversized surface qualifies; anything else falls through to the
 * thumb/placeholder/reload path.
 */
function peekScaledImage(
  src: string,
  plan: ImageDrawPlan,
  deviceWidth: number,
  deviceHeight: number,
): HTMLCanvasElement | null {
  if (!(deviceWidth > 0) || !(deviceHeight > 0)) return null;
  const entry = scaledImageCache.get(src);
  if (entry === undefined) return null;
  const cropMatches =
    Math.abs(entry.crop.x - plan.sourceX) < 0.5 &&
    Math.abs(entry.crop.y - plan.sourceY) < 0.5 &&
    Math.abs(entry.crop.width - plan.sourceWidth) < 0.5 &&
    Math.abs(entry.crop.height - plan.sourceHeight) < 0.5;
  const coversTarget = entry.pixelWidth >= deviceWidth && entry.pixelHeight >= deviceHeight;
  const notOversized =
    entry.pixelWidth <= Math.max(deviceWidth * 3, 64) &&
    entry.pixelHeight <= Math.max(deviceHeight * 3, 64);
  if (cropMatches && coversTarget && notOversized) {
    scaledImageClock += 1;
    entry.lastUsed = scaledImageClock;
    return entry.canvas;
  }
  return null;
}

/**
 * Keeps the cache within its entry count and byte budget, never evicting the
 * surface that was just inserted. The byte budget matters because one capped
 * surface can hold ~67 MB — twelve of those would pin hundreds of megabytes.
 */
function evictScaledImages(justInserted: string): void {
  const evictOldest = (): string | null => {
    let oldestKey: string | null = null;
    let oldestUse = Infinity;
    for (const [key, value] of scaledImageCache) {
      if (key !== justInserted && value.lastUsed < oldestUse) {
        oldestUse = value.lastUsed;
        oldestKey = key;
      }
    }
    return oldestKey;
  };
  const drop = (): void => {
    const oldestKey = evictOldest();
    if (oldestKey === null) return;
    const entry = scaledImageCache.get(oldestKey);
    scaledImageTotalBytes = Math.max(0, scaledImageTotalBytes - (entry?.bytes ?? 0));
    disposeCanvasSurface(entry?.canvas);
    scaledImageCache.delete(oldestKey);
    totalCacheEvictions += 1;
  };
  if (scaledImageCache.size > SCALED_IMAGE_CACHE_LIMIT) drop();
  while (scaledImageTotalBytes > SCALED_IMAGE_CACHE_MAX_BYTES && scaledImageCache.size > 1) {
    drop();
  }
}

/* ------------------------------------------------------------------------
 * v52.16 — overview artboard composites.
 *
 * A zoom or pan at overview zoom repaints the WHOLE project every frame: on
 * the real 165-layer / 72-photo project the on-device HUD measured a 16.1 ms
 * paint per frame at 5% zoom (38 fps) — the "zoom at overview lags" report
 * that survived every image-path fix, because at overview the cost is the
 * node walk itself, not the images. Each artboard's content, however, is
 * invariant across camera motion: only edits and asset landings change it.
 * While the camera is at overview zoom this section bakes each top-level
 * artboard ONCE into a small offscreen composite (ladder-rung sized, padded
 * for shadows and small overflow) and blits it per frame, so an overview
 * frame costs one blit per artboard instead of the full node walk.
 *
 * The composite is baked in WORLD space (the bake camera frames the
 * artboard's world AABB), so rotated and scaled artboards blit correctly,
 * and the same progressive contract as image surfaces applies:
 *   1. While a camera gesture is live no composite is baked — a stale one
 *      stretches (momentarily soft/pixels-old) and the settle paint plus
 *      refill loop rebake inside the budget.
 *   2. Per-pass budget: at most ARTBOARD_COMPOSITE_BUDGET_PER_PAINT bakes
 *      and ARTBOARD_COMPOSITE_TIME_BUDGET_MS of bake time; the refill loop
 *      materializes the rest over the next frames.
 *   3. Cache keys are identity keys: the artboard node object, its children
 *      array (any immutable edit inside replaces one of them), and the
 *      caller's contentEpoch (asset readiness / variables / document
 *      identity from the stage). Camera motion never invalidates.
 *   4. Only progressive SCREEN paints engage (exports, thumbnails, the drag
 *      backdrop capture and any exclude-carrying pass keep the exact old
 *      pixel contract); only the outer renderDocument pass plans composites
 *      so a bake can never recurse.
 * ---------------------------------------------------------------------- */

const ARTBOARD_COMPOSITE_MAX_ZOOM = 0.35;
/** Largest composite edge (ladder rung) worth baking (~4 MB RGBA at most). */
const ARTBOARD_COMPOSITE_MAX_RUNG = 1024;
/** Composite pad per side, as a fraction of the artboard's world AABB side. */
const ARTBOARD_COMPOSITE_PAD = 0.125;
/** Bake headroom over the on-device size, in the same spirit as surfaces. */
const ARTBOARD_COMPOSITE_HEADROOM = 1.25;
/** Composite bakes allowed per paint pass (progressive materialization). */
const ARTBOARD_COMPOSITE_BUDGET_PER_PAINT = 2;
/** Wall-clock bake budget shared by every composite of one pass. */
const ARTBOARD_COMPOSITE_TIME_BUDGET_MS = 6;
let artboardCompositeTimeBudgetMs = ARTBOARD_COMPOSITE_TIME_BUDGET_MS;
const ARTBOARD_COMPOSITE_CACHE_LIMIT = 48;
const ARTBOARD_COMPOSITE_CACHE_MAX_BYTES = 96 * 1024 * 1024;

interface ArtboardCompositeSurface {
  readonly canvas: HTMLCanvasElement;
  /** Artboard node object identity — an immutable edit replaces the object. */
  readonly node: unknown;
  /** Children array identity — any edit inside the artboard replaces it. */
  readonly children: readonly NodeId[];
  /** Caller-side content epoch (asset readiness, variables, doc identity). */
  readonly contentEpoch: number;
  /** Per-artboard edit epoch so edits inside artboard A never invalidate artboard B. */
  readonly artboardEpoch: number;
  /** World-space rect the canvas covers (the padded AABB). */
  readonly worldX: number;
  readonly worldY: number;
  readonly worldWidth: number;
  readonly worldHeight: number;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly bytes: number;
  /** True if the bake painted any image placeholder or cold stand-down. */
  readonly bakedWithPlaceholders: boolean;
  /** Image readiness epoch at bake time (used to invalidate placeholder bakes). */
  readonly imageStateEpoch: number;
  lastUsed: number;
}

const artboardCompositeCache = new Map<NodeId, ArtboardCompositeSurface>();
let artboardCompositeClock = 0;
let artboardCompositeTotalBytes = 0;
let artboardCompositeBudget = 0;
let artboardCompositeSpentMs = 0;
let passCompositeStaleServed = 0;
let totalArtboardCompositeBuilds = 0;

/**
 * v52.16: renderDocument re-entrancy depth. Bakes call renderDocument
 * recursively; only the outermost pass resets the per-pass budgets, plans
 * composites (a bake camera never re-plans, so recursion is impossible) and
 * publishes the HUD's paint duration.
 */
let renderPassDepth = 0;

/**
 * Test hook: overrides the overview composite wall-clock budget. Pass `null`
 * to restore the production default. Composite cache tests use a generous
 * deterministic budget so they assert cache invalidation, not machine speed.
 */
export function setArtboardCompositeTimeBudgetForTests(ms: number | null): void {
  artboardCompositeTimeBudgetMs =
    ms === null ? ARTBOARD_COMPOSITE_TIME_BUDGET_MS : Math.max(0, ms);
}

/** Test hook: the composite subsystem's bookkeeping for unit assertions. */
export function artboardCompositeStatsForTests(): {
  readonly entries: number;
  readonly bytes: number;
  readonly builds: number;
  readonly staleServed: number;
} {
  return {
    entries: artboardCompositeCache.size,
    bytes: artboardCompositeTotalBytes,
    builds: totalArtboardCompositeBuilds,
    staleServed: passCompositeStaleServed,
  };
}

function artboardCompositeBuildAllowed(): boolean {
  return artboardCompositeBudget > 0 && artboardCompositeSpentMs < artboardCompositeTimeBudgetMs;
}

/** Pixel size of the composite for a padded world rect, or null when oversized. */
function compositeTargetPixels(
  worldWidth: number,
  worldHeight: number,
  zoom: number,
  pixelRatio: number,
): { readonly width: number; readonly height: number } | null {
  const zoomScale = zoom * (pixelRatio > 0 ? pixelRatio : 1) * ARTBOARD_COMPOSITE_HEADROOM;
  const rawScale = Number.isFinite(zoomScale) && zoomScale > 0 ? zoomScale : 1;
  const rungW = quantizedSurfaceSize(worldWidth * rawScale);
  const rungH = quantizedSurfaceSize(worldHeight * rawScale);
  if (rungW > ARTBOARD_COMPOSITE_MAX_RUNG || rungH > ARTBOARD_COMPOSITE_MAX_RUNG) return null;
  // Uniform scale keeps the aspect; the ladder only picks the magnitude.
  const scale = Math.min(rungW / worldWidth, rungH / worldHeight);
  return {
    width: Math.max(1, Math.ceil(worldWidth * scale)),
    height: Math.max(1, Math.ceil(worldHeight * scale)),
  };
}

function evictArtboardComposites(justInserted: NodeId): void {
  const drop = (): void => {
    let oldestKey: NodeId | null = null;
    let oldestUse = Infinity;
    for (const [key, value] of artboardCompositeCache) {
      if (key !== justInserted && value.lastUsed < oldestUse) {
        oldestUse = value.lastUsed;
        oldestKey = key;
      }
    }
    if (oldestKey === null) return;
    const entry = artboardCompositeCache.get(oldestKey);
    artboardCompositeTotalBytes = Math.max(0, artboardCompositeTotalBytes - (entry?.bytes ?? 0));
    disposeCanvasSurface(entry?.canvas);
    artboardCompositeCache.delete(oldestKey);
  };
  if (artboardCompositeCache.size > ARTBOARD_COMPOSITE_CACHE_LIMIT) drop();
  while (
    artboardCompositeTotalBytes > ARTBOARD_COMPOSITE_CACHE_MAX_BYTES &&
    artboardCompositeCache.size > 1
  ) {
    drop();
  }
}

/**
 * Bakes one artboard's subtree into a fresh composite. The bake renders
 * through the ordinary pipeline (includeRoots prunes everything else) with a
 * world-space camera framing the padded AABB, so rotation, scale, shadows and
 * overflow spill all land exactly as the node walk would have painted them.
 */
function bakeArtboardComposite(
  nodes: NodeMap,
  rootId: NodeId,
  artboardId: NodeId,
  worldX: number,
  worldY: number,
  worldWidth: number,
  worldHeight: number,
  target: { readonly width: number; readonly height: number },
  options: RenderOptions,
): ArtboardCompositeSurface | null {
  const bakeStart = nowMs();
  const canvas = createScaledSurface(target.width, target.height);
  if (canvas === null) return null;
  const bakeCtx = canvas.getContext('2d');
  if (bakeCtx === null) return null;
  const placeholdersBefore = passImagePlaceholders;
  const standdownsBefore = passColdStanddowns;
  const scale = target.width / worldWidth;
  renderDocument(bakeCtx, nodes, rootId, {
    camera: { x: worldX, y: worldY, zoom: scale },
    viewport: { width: target.width, height: target.height },
    pixelRatio: 1,
    background: 'rgba(0,0,0,0)',
    cull: false,
    artboards: options.artboards,
    includeRoots: [artboardId],
    variables: options.variables,
    resolveImageSource: options.resolveImageSource,
    onAssetChange: options.onAssetChange,
    progressiveImageSurfaces: true,
    skipBackground: true,
  });
  const bakedWithPlaceholders =
    passImagePlaceholders > placeholdersBefore || passColdStanddowns > standdownsBefore;
  // Never freeze a placeholder-filled artboard into the composite cache while
  // images or thumbs are still decoding — let the live draw list paint each
  // image the moment it arrives instead of trapping checkerboards on screen.
  if (bakedWithPlaceholders && (imageLoadInFlight > 0 || pendingThumbCount > 0)) {
    disposeCanvasSurface(canvas);
    pendingSurfaceRefills += 1;
    return null;
  }
  const node = nodes[artboardId]!;
  const baked: ArtboardCompositeSurface = {
    canvas,
    node,
    children: node.children,
    contentEpoch: options.contentEpoch ?? 0,
    artboardEpoch: options.artboardEpochs?.get(artboardId) ?? 0,
    worldX,
    worldY,
    worldWidth,
    worldHeight,
    pixelWidth: target.width,
    pixelHeight: target.height,
    bytes: target.width * target.height * 4,
    bakedWithPlaceholders,
    imageStateEpoch,
    lastUsed: ++artboardCompositeClock,
  };
  const previous = artboardCompositeCache.get(artboardId);
  if (previous !== undefined) {
    artboardCompositeTotalBytes = Math.max(0, artboardCompositeTotalBytes - previous.bytes);
    if (previous.canvas !== canvas) disposeCanvasSurface(previous.canvas);
  }
  artboardCompositeCache.set(artboardId, baked);
  artboardCompositeTotalBytes += baked.bytes;
  evictArtboardComposites(artboardId);
  artboardCompositeBudget -= 1;
  artboardCompositeSpentMs += Math.max(0, nowMs() - bakeStart);
  totalArtboardCompositeBuilds += 1;
  return baked;
}

/**
 * The per-frame composite plan: which top-level artboards blit this pass.
 * Returns null when composites cannot engage at all (the caller then keeps
 * the plain single-pass draw list). Artboards absent from the plan's blits
 * paint through their ordinary subtree commands this frame.
 */
function planOverviewComposites(
  nodes: NodeMap,
  rootId: NodeId,
  options: RenderOptions,
  camera: Camera,
  pixelRatio: number,
): Map<NodeId, ArtboardCompositeSurface> | null {
  if (renderPassDepth !== 1) return null;
  if (options.disableArtboardComposite === true) return null;
  if (options.progressiveImageSurfaces !== true) return null;
  if (options.artboards === undefined) return null;
  if (options.exclude != null && options.exclude.length > 0) return null;
  if (options.exportArtboards === true) return null;
  if (options.includeRoots !== undefined) return null;
  if (options.skipBackground === true) return null;
  if (!(camera.zoom > 0) || camera.zoom > ARTBOARD_COMPOSITE_MAX_ZOOM) return null;
  const rootNode = nodes[rootId];
  if (rootNode === undefined) return null;
  const artboardSet = new Set(options.artboards);
  const gestureLive = imageResampleGestureActive();
  const epoch = options.contentEpoch ?? 0;
  const blits = new Map<NodeId, ArtboardCompositeSurface>();
  for (const childId of rootNode.children) {
    const node = nodes[childId];
    if (node === undefined || !node.visible) continue;
    if (!artboardSet.has(childId)) continue;
    const width = node.size.width;
    const height = node.size.height;
    if (!(width > 0) || !(height > 0)) continue;
    // World AABB of the artboard (rotation-safe), padded for shadows/spill.
    const matrix = worldMatrix(nodes, childId);
    const bounds = transformRect(matrix, { x: 0, y: 0, width, height });
    const padX = Math.max(8, bounds.width * ARTBOARD_COMPOSITE_PAD);
    const padY = Math.max(8, bounds.height * ARTBOARD_COMPOSITE_PAD);
    const worldX = bounds.x - padX;
    const worldY = bounds.y - padY;
    const worldWidth = bounds.width + padX * 2;
    const worldHeight = bounds.height + padY * 2;
    const target = compositeTargetPixels(worldWidth, worldHeight, camera.zoom, pixelRatio);
    if (target === null) continue;
    const entry = artboardCompositeCache.get(childId);
    const rawScale =
      camera.zoom * (pixelRatio > 0 ? pixelRatio : 1) * ARTBOARD_COMPOSITE_HEADROOM;
    const artboardEpoch = options.artboardEpochs?.get(childId) ?? 0;
    const imagesStillFresh =
      entry !== undefined &&
      (!entry.bakedWithPlaceholders || entry.imageStateEpoch === imageStateEpoch);
    const fresh =
      entry !== undefined &&
      entry.node === node &&
      entry.children === node.children &&
      entry.contentEpoch === epoch &&
      entry.artboardEpoch === artboardEpoch &&
      imagesStillFresh &&
      entry.pixelWidth >= target.width &&
      entry.pixelHeight >= target.height &&
      entry.pixelWidth <= worldWidth * rawScale * 2 &&
      entry.pixelHeight <= worldHeight * rawScale * 2;
    if (fresh) {
      entry.lastUsed = ++artboardCompositeClock;
      blits.set(childId, entry);
      continue;
    }
    if (entry !== undefined) {
      // Stale composite: stretch it this frame and rebake when allowed —
      // the shared refill signal keeps the stage sharpening afterwards.
      entry.lastUsed = ++artboardCompositeClock;
      blits.set(childId, entry);
      passCompositeStaleServed += 1;
      pendingSurfaceRefills += 1;
      if (!gestureLive && artboardCompositeBuildAllowed()) {
        const baked = bakeArtboardComposite(
          nodes, rootId, childId, worldX, worldY, worldWidth, worldHeight, target, options,
        );
        if (baked !== null) blits.set(childId, baked);
      }
      continue;
    }
    // No composite yet: report the pending refill so the stage's refill loop
    // materializes composites over the next passes; bake one now if allowed.
    pendingSurfaceRefills += 1;
    if (!gestureLive && artboardCompositeBuildAllowed()) {
      const baked = bakeArtboardComposite(
        nodes, rootId, childId, worldX, worldY, worldWidth, worldHeight, target, options,
      );
      if (baked !== null) blits.set(childId, baked);
    }
  }
  if (blits.size === 0) return null;
  return blits;
}

/** Blits one artboard composite at its recorded padded world rect. */
function blitArtboardComposite(
  ctx: CanvasRenderingContext2D,
  entry: ArtboardCompositeSurface,
): void {
  const drawImage = (ctx as unknown as { drawImage?: (...args: unknown[]) => void }).drawImage;
  if (drawImage === undefined) return;
  ctx.imageSmoothingEnabled = true;
  try {
    ctx.imageSmoothingQuality = 'high';
  } catch {
    // Quality hint is best-effort; older engines ignore it.
  }
  drawImage.call(
    ctx,
    entry.canvas,
    entry.worldX,
    entry.worldY,
    entry.worldWidth,
    entry.worldHeight,
  );
}

/* ------------------------------------------------------------------------
 * v39.2 background (frosted-glass) blur support.
 *
 * `backdrop-filter` does not exist on Canvas2D, so the glass pass is built
 * from primitives the painter already owns: everything BELOW the glass node
 * is already on the canvas when its command runs (the draw list paints in
 * z-order), so the pass snapshots that region into a scratch surface, draws
 * it back blurred, and clips to the node's own shape. The node's ink —
 * typically a translucent fill — lands on top, completing the glass.
 * ---------------------------------------------------------------------- */

interface BackdropSurface {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
}

/** One reused grow-only scratch surface; glass nodes are few per document. */
let backdropSurface: BackdropSurface | null = null;
let backdropSurfaceFactory:
  | ((width: number, height: number) => BackdropSurface | null)
  | null = null;

/** Hard pixel ceiling for one backdrop snapshot (~67 MB of RGBA). */
const BACKDROP_MAX_PIXELS = 4096 * 4096;

/**
 * Test hook: replaces scratch-surface construction so the glass pass can be
 * asserted without a real 2D canvas. Pass `null` to restore the default.
 */
export function setBackdropSurfaceFactoryForTests(
  factory: ((width: number, height: number) => BackdropSurface | null) | null,
): void {
  backdropSurfaceFactory = factory;
  backdropSurface = null;
}

function backdropSurfaceFor(width: number, height: number): BackdropSurface | null {
  if (backdropSurfaceFactory !== null) return backdropSurfaceFactory(width, height);
  if (typeof document === 'undefined') return null;
  try {
    if (backdropSurface === null) {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (ctx === null) return null;
      backdropSurface = { canvas, ctx };
    }
    const surface = backdropSurface;
    if (surface.canvas.width < width || surface.canvas.height < height) {
      // Grow-only: shrinking would churn reallocation on every zoom step.
      surface.canvas.width = Math.max(surface.canvas.width, width);
      surface.canvas.height = Math.max(surface.canvas.height, height);
    }
    // The reused region must start clean — stale glass pixels from an
    // earlier, larger frame must never bleed into this snapshot.
    surface.ctx.setTransform(1, 0, 0, 1, 0, 0);
    surface.ctx.clearRect(0, 0, width, height);
    return surface;
  } catch {
    return null;
  }
}

/**
 * Reads the accumulated canvas transform so image draws can size their
 * resample to real device pixels. Environments without `getTransform`
 * (test stubs, old engines) return `null` and keep the direct draw path.
 */
function currentCanvasTransform(ctx: CanvasRenderingContext2D): Matrix | null {
  const getTransform = (ctx as unknown as {
    getTransform?: () => DOMMatrix | null;
  }).getTransform;
  if (typeof getTransform !== 'function') return null;
  try {
    const matrix = getTransform.call(ctx);
    if (matrix === null || matrix === undefined) return null;
    return { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, e: matrix.e, f: matrix.f };
  } catch {
    return null;
  }
}

/**
 * Canvas `transform()` arguments are already in column-major order.
 * Shared with the overlay painter so both use one code path.
 */
export function applyMatrix(ctx: CanvasRenderingContext2D, m: Matrix): void {
  ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
}

/**
 * The subset of path methods a shape needs — satisfied by both a 2D context
 * and a `Path2D`, so one builder serves painting and clipping alike.
 */
export interface PathSurface {
  rect(x: number, y: number, width: number, height: number): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(
    control1X: number,
    control1Y: number,
    control2X: number,
    control2Y: number,
    x: number,
    y: number,
  ): void;
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void;
  closePath(): void;
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
  ): void;
}

function roundedRectPath(
  surface: PathSurface,
  width: number,
  height: number,
  radii: CornerRadii,
): void {
  // Safety clamp: drawlist already resolves overlaps, but hand-built commands
  // (tests, future callers) must still paint a sane box.
  const limit = Math.max(0, Math.min(width, height) / 2);
  const clamp = (radius: number): number =>
    Number.isFinite(radius) ? Math.max(0, Math.min(limit, radius)) : 0;
  const [rawTl, rawTr, rawBr, rawBl] = radii;
  const tl = clamp(rawTl ?? 0);
  const tr = clamp(rawTr ?? 0);
  const br = clamp(rawBr ?? 0);
  const bl = clamp(rawBl ?? 0);
  if (tl === 0 && tr === 0 && br === 0 && bl === 0) {
    surface.rect(0, 0, width, height);
    return;
  }
  surface.moveTo(tl, 0);
  surface.lineTo(width - tr, 0);
  if (tr > 0) surface.arcTo(width, 0, width, tr, tr);
  surface.lineTo(width, height - br);
  if (br > 0) surface.arcTo(width, height, width - br, height, br);
  surface.lineTo(bl, height);
  if (bl > 0) surface.arcTo(0, height, 0, height - bl, bl);
  surface.lineTo(0, tl);
  if (tl > 0) surface.arcTo(0, 0, tl, 0, tl);
  surface.closePath();
}

function pathGeometryPath(
  surface: PathSurface,
  points: readonly PathPoint[],
  closed: boolean,
): void {
  const segments = pathSegments(points, closed);
  const first = segments[0];
  if (first === undefined) return;
  surface.moveTo(first.from.x, first.from.y);
  for (const segment of segments) {
    if (segment.control1 === undefined || segment.control2 === undefined) {
      surface.lineTo(segment.to.x, segment.to.y);
    } else {
      surface.bezierCurveTo(
        segment.control1.x,
        segment.control1.y,
        segment.control2.x,
        segment.control2.y,
        segment.to.x,
        segment.to.y,
      );
    }
  }
  if (closed) surface.closePath();
}

function pathContoursGeometryPath(
  surface: PathSurface,
  contours: readonly PathContour[],
): void {
  for (const contour of contours) pathGeometryPath(surface, contour.points, contour.closed);
}

/**
 * v52.11: one Path2D per contours array, built once and reused across
 * frames. Identity-keyed WeakMap: the drawlist passes the node's own
 * contours array by reference, and any edit replaces the array, so a hit is
 * always geometry-identical. Repainting a heavy vector document used to
 * re-walk pathSegments for EVERY contour of EVERY path node on EVERY frame
 * — a fresh segment object per segment plus hundreds of bezierCurveTo calls
 * per node, the allocation + call churn behind the measured 106-173 ms
 * paints at 5% zoom (on-device load screenshots, node-heavy project). A
 * cached Path2D turns the per-frame cost into one ctx.fill(path) /
 * ctx.stroke(path). Environments without Path2D (test stubs) keep the
 * inline build.
 */
const contoursPathCache = new WeakMap<object, Path2D>();

function cachedContoursPath(contours: readonly PathContour[]): Path2D | null {
  if (typeof Path2D !== 'function') return null;
  let path = contoursPathCache.get(contours);
  if (path === undefined) {
    path = new Path2D();
    pathContoursGeometryPath(path, contours);
    contoursPathCache.set(contours, path);
  }
  return path;
}

/**
 * How a stroke lands on its outline, as a plan a unit test can check without
 * a canvas: `lineWidth` is what the context is asked for and `clip` says
 * which side of the outline is thrown away first.
 *
 * Inside and outside are the same centred stroke of double width with one
 * half clipped off — which is exactly how design tools make a thick stroke
 * grow one way only instead of eating into the shape.
 */
export function strokePlan(
  align: Stroke['align'],
  width: number,
): { readonly lineWidth: number; readonly clip: 'none' | 'inside' | 'outside' } {
  if (width <= 0) return { lineWidth: width, clip: 'none' };
  if (align === 'center') return { lineWidth: width, clip: 'none' };
  return { lineWidth: width * 2, clip: align };
}

/**
 * Device scale of the current canvas transform (camera zoom × DPR folded
 * in). Canvas shadow offsets/blur and `ctx.filter` blur are specified in
 * device pixels and are NOT scaled by the transform, so effect values in
 * document units must be multiplied by this factor to look identical at
 * every zoom level.
 */
function deviceScaleOf(ctx: CanvasRenderingContext2D): number {
  const view = currentCanvasTransform(ctx);
  if (view === null) return 1;
  const determinant = view.a * view.d - view.b * view.c;
  const scale = Math.sqrt(Math.abs(determinant));
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

/**
 * The frosted-glass pass for one command, run BEFORE the command paints any
 * of its own ink (the draw list guarantees everything beneath it is already
 * on the canvas at that moment).
 *
 * 1. Snapshot the canvas region under the node's box, inflated by the blur's
 *    3σ reach (plus stroke), in device pixels.
 * 2. Draw that snapshot back through `ctx.filter = blur(3σ·scale)` clipped
 *    to the node's shape in device space — blurred backdrop replaces the
 *    sharp backdrop inside the shape, exactly like CSS `backdrop-filter`.
 *    `brightness` (0–200%, 100 = neutral) joins the same filter chain, and
 *    `opacity` (0–100%) fades the frosted pane over the sharp backdrop so
 *    lower values read as a subtler glass.
 * 3. The caller then paints the node's own fill/stroke on top untouched.
 *
 * `nodeMatrix` is the command's emission matrix. The pass runs before the
 * caller applies it to the context, so it is composed here — v39.3 forgot
 * this and painted every pane at the world origin, which read as a smudgy
 * "shadow" beside the real shape while the shape's own fill hid the glass.
 *
 * Graceful degradation is deliberate: environments without `Path2D`,
 * `DOMMatrix`, `getTransform`, a readable canvas, or a scratch surface (test
 * stubs, tainted canvases, absurd regions) skip the pass and the node paints
 * as a plain shape — never throws, never leaves state changed on failure.
 */
function paintBackgroundBlur(
  ctx: CanvasRenderingContext2D,
  glass: { radius: number; brightness: number; saturation: number; opacity: number },
  nodeMatrix: Matrix,
  width: number,
  height: number,
  buildLocalPath: (surface: PathSurface) => void,
  extraMargin: number,
  nodeOpacity = 1,
): boolean {
  if (!(glass.radius > 0) || !(nodeOpacity > 0.001)) return false;
  if (typeof Path2D !== 'function' || typeof DOMMatrix !== 'function') return false;
  const cameraView = currentCanvasTransform(ctx);
  if (cameraView === null) return false;
  const canvas = (ctx as unknown as { canvas?: HTMLCanvasElement | null }).canvas;
  if (canvas === undefined || canvas === null) return false;
  const canvasWidth = Number(canvas.width);
  const canvasHeight = Number(canvas.height);
  if (!(canvasWidth > 0) || !(canvasHeight > 0)) return false;

  // The node's own placement first (node-local → clip space), then the
  // accumulated canvas transform (clip space → device pixels):
  // `multiply(a, b)` applies `a` first, so the full matrix maps node-local
  // points straight to device — the same product the context itself would
  // reach via `transform(command.matrix)`.
  // v39.4 had the operands swapped: the camera was applied first and the
  // node's position then translated in RAW DEVICE pixels, so every pane
  // drifted (1 − deviceScale) × position away from its shape — zero at the
  // parent's origin and further the further the shape was moved, which read
  // as the glass "sliding" behind the square while dragging it.
  const view = multiply(nodeMatrix, cameraView);
  // Device scale of the blur/reach stays CAMERA-only: the radius is in
  // document units and the backdrop lives in document space, so a scaled-up
  // node must not blur its backdrop any harder.
  const scale = deviceScaleOf(ctx);
  // 3σ pull-in reach of the Gaussian, plus any stroke sticking past the box.
  const reach = (glass.radius * 3 + Math.max(0, extraMargin)) * scale;
  const boxCorners: readonly Vec2[] = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const corner of boxCorners) {
    const point = applyToPoint(view, corner);
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  const sx = Math.max(0, Math.floor(minX - reach));
  const sy = Math.max(0, Math.floor(minY - reach));
  const sw = Math.min(canvasWidth, Math.ceil(maxX + reach)) - sx;
  const sh = Math.min(canvasHeight, Math.ceil(maxY + reach)) - sy;
  if (!(sw > 0) || !(sh > 0)) return false;
  if (sw * sh > BACKDROP_MAX_PIXELS) return false;

  const surface = backdropSurfaceFor(sw, sh);
  if (surface === null) return false;
  try {
    surface.ctx.drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, sw, sh);
  } catch {
    // A tainted source canvas cannot be snapshotted; paint without glass.
    return false;
  }

  const localPath = new Path2D();
  buildLocalPath(localPath);
  const devicePath = new Path2D();
  devicePath.addPath(localPath, new DOMMatrix([view.a, view.b, view.c, view.d, view.e, view.f]));
  ctx.save();
  try {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clip(devicePath);
    const glassAlpha = glass.opacity >= 100 ? 1 : Math.max(0, glass.opacity) / 100;
    ctx.globalAlpha = Math.max(0, Math.min(1, glassAlpha * nodeOpacity));
    // Same convention as the layer blur: one filter chain, adjustments only
    // when they actually deviate from neutral so ordinary glass keeps the
    // exact filter string the snapshot tests assert.
    const filterParts = [`blur(${glass.radius * scale}px)`];
    if (glass.saturation !== 100) {
      filterParts.push(`saturate(${Number((glass.saturation / 100).toFixed(4))})`);
    }
    if (glass.brightness !== 100) {
      filterParts.push(`brightness(${Number((glass.brightness / 100).toFixed(4))})`);
    }
    ctx.filter = filterParts.join(' ');
    ctx.drawImage(surface.canvas, 0, 0, sw, sh, sx, sy, sw, sh);
    ctx.filter = 'none';
  } finally {
    ctx.restore();
  }
  return true;
}

/**
 * Applies a command's effects to the drawing state. Must run inside the
 * command's `save()`/`restore()` pair so nothing leaks to neighbours.
 */
function applyCommandEffects(
  ctx: CanvasRenderingContext2D,
  effects: ResolvedEffects | undefined,
): void {
  if (effects === undefined) return;
  const scale = deviceScaleOf(ctx);
  if (effects.shadow !== null) {
    ctx.shadowColor = effects.shadow.color;
    ctx.shadowOffsetX = effects.shadow.x * scale;
    ctx.shadowOffsetY = effects.shadow.y * scale;
    ctx.shadowBlur = effects.shadow.blur * scale;
  }
  if (effects.blur > 0) {
    ctx.filter = `blur(${effects.blur * scale}px)`;
  }
}

const TRANSPARENT_SHADOW = 'rgba(0, 0, 0, 0)';

/** Disables the shadow between ink passes so a stroke never doubles it. */
function clearShadow(ctx: CanvasRenderingContext2D): void {
  ctx.shadowColor = TRANSPARENT_SHADOW;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.shadowBlur = 0;
}

/** True when the command carries an active drop shadow. */
function hasDropShadow(effects: ResolvedEffects | undefined): boolean {
  return effects !== undefined && effects.shadow !== null;
}

/**
 * Paints one stroke of a closed shape, honouring its alignment. Needs a real
 * `Path2D` for the outside case (every browser has one); a stub context
 * without it falls back to a centred stroke rather than to nothing.
 */
function paintShapeStroke(
  ctx: CanvasRenderingContext2D,
  build: (surface: PathSurface) => void,
  stroke: Stroke,
  boxWidth: number,
  boxHeight: number,
): void {
  const plan = strokePlan(stroke.align, stroke.width);
  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = plan.lineWidth;

  if (plan.clip === 'inside') {
    ctx.save();
    ctx.beginPath();
    build(ctx);
    ctx.clip();
    ctx.beginPath();
    build(ctx);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (plan.clip === 'outside' && typeof Path2D === 'function') {
    const outer = stroke.width + 2;
    const region = new Path2D();
    region.rect(-outer, -outer, boxWidth + outer * 2, boxHeight + outer * 2);
    region.addPath(shapePath(build));
    ctx.save();
    ctx.clip(region, 'evenodd');
    ctx.beginPath();
    build(ctx);
    ctx.stroke();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  build(ctx);
  ctx.stroke();
}

/** The shape as a standalone `Path2D`, for clipping outside strokes. */
function shapePath(build: (surface: PathSurface) => void): Path2D {
  const path = new Path2D();
  build(path);
  return path;
}

/** Paint one laid-out line with explicit tracking, cursive BiDi safety, and text decoration. */
function paintTextLine(
  ctx: CanvasRenderingContext2D,
  line: string,
  anchorX: number,
  boxWidth: number,
  align: 'left' | 'center' | 'right',
  letterSpacing: number,
  y: number,
  stroke: Stroke | null,
  effects?: ResolvedEffects | undefined,
  options?: {
    readonly lineWidth?: number | undefined;
    readonly fontSize?: number | undefined;
    readonly capHeight?: number | undefined;
    readonly decoration?: import('../scene/node').TextDecoration | undefined;
    readonly direction?: 'ltr' | 'rtl' | undefined;
    readonly explicitDirection?: boolean | undefined;
  },
): void {
  const measurable =
    typeof (ctx as unknown as { measureText?: unknown }).measureText === 'function';
  if (
    options?.direction !== undefined &&
    (options.direction === 'rtl' || options.explicitDirection === true)
  ) {
    ctx.direction = options.direction;
  }
  // The outline pass must not double the drop shadow: cast it from the glyph
  // fill only, so the shadow is restored right after each strokeText.
  const shadowed = hasDropShadow(effects);
  const restoreShadow = (): void => {
    if (shadowed) applyCommandEffects(ctx, effects);
  };
  let renderedWidth = options?.lineWidth ?? 0;
  if (letterSpacing === 0 || !measurable || isComplexCursiveScript(line)) {
    ctx.textAlign = align;
    if (stroke !== null && stroke.width > 0) {
      if (shadowed) clearShadow(ctx);
      ctx.strokeText(line, anchorX, y);
      restoreShadow();
    }
    ctx.fillText(line, anchorX, y);
    if (renderedWidth === 0 && measurable && line.length > 0) {
      renderedWidth = ctx.measureText(line).width;
    }
  } else {
    const glyphs = segmentGraphemes(line);
    if (glyphs.length === 0) return;
    const measure = (glyph: string): number => ctx.measureText(glyph).width;
    const widths = measureGlyphs(line, measure);
    const runWidth = widths.reduce((sum, width) => sum + width, 0) +
      Math.max(0, glyphs.length - 1) * letterSpacing;
    renderedWidth = runWidth;
    let x = align === 'center' ? boxWidth / 2 - runWidth / 2 : align === 'right' ? boxWidth - runWidth : 0;
    ctx.textAlign = 'left';
    glyphs.forEach((glyph, index) => {
      if (stroke !== null && stroke.width > 0) {
        if (shadowed) clearShadow(ctx);
        ctx.strokeText(glyph, x, y);
        restoreShadow();
      }
      ctx.fillText(glyph, x, y);
      x += widths[index] ?? 0;
      if (index < glyphs.length - 1) x += letterSpacing;
    });
  }

  // Paint underline / strikethrough cleanly aligned with the laid-out line.
  if (
    options?.decoration !== undefined &&
    options.decoration !== 'none' &&
    options.fontSize !== undefined &&
    line.trim().length > 0
  ) {
    const metrics = decorationStrokeMetrics(
      options.decoration,
      options.fontSize,
      y,
      options.capHeight,
    );
    const widthForDeco = renderedWidth > 0 ? renderedWidth : line.length * options.fontSize * 0.55;
    if (metrics !== null && widthForDeco > 0) {
      const { leftX } = lineHorizontalPlacement(align, boxWidth, widthForDeco);
      ctx.fillRect(leftX, metrics.y - metrics.thickness / 2, widthForDeco, metrics.thickness);
    }
  }
}

function paintImagePlaceholder(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  // v52.19: counted for the pass — the drag-backdrop capture refuses to
  // freeze a frame that painted placeholders (see passImagePlaceholders).
  passImagePlaceholders += 1;
  const cell = 16;
  ctx.fillStyle = '#27303d';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#313c4c';
  for (let y = 0; y < height; y += cell) {
    for (let x = 0; x < width; x += cell) {
      if ((Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 0) {
        ctx.fillRect(x, y, Math.min(cell, width - x), Math.min(cell, height - y));
      }
    }
  }
}

/** Texts shorter than this never pay for viewport culling bookkeeping. */
const CULL_MIN_LINES = 32;

/**
 * The `fillStyle` for a resolved paint: a plain colour for solids, a live
 * CanvasGradient for gradients. Gradient geometry is stored in node-box
 * fractions, and the painter executes commands under the node's own matrix —
 * so building the gradient in local units (fractions × box size) makes it
 * scale, rotate and move with the shape for free, exactly like a solid.
 *
 * Degenerate geometry (zero-length gradient line, zero radius, zero box)
 * would make the canvas gradient paint nothing; the last stop's colour keeps
 * the shape visibly filled instead of vanishing.
 */
function fillStyleFor(
  ctx: CanvasRenderingContext2D,
  fill: ResolvedFill,
  width: number,
  height: number,
): string | CanvasGradient {
  if (fill.type !== 'gradient') return fill.color;
  const stops = sortedGradientStops(fill.stops);
  const fallback = stops.length > 0 ? stopCss(stops[stops.length - 1]!) : 'rgba(0, 0, 0, 0)';
  const addStops = (gradient: CanvasGradient): CanvasGradient => {
    for (const stop of stops) {
      gradient.addColorStop(Math.max(0, Math.min(1, stop.position)), stopCss(stop));
    }
    return gradient;
  };
  if (fill.gradient.type === 'linear') {
    const { start, end } = fill.gradient;
    const x0 = start.x * width;
    const y0 = start.y * height;
    const x1 = end.x * width;
    const y1 = end.y * height;
    if (Math.abs(x1 - x0) < 1e-6 && Math.abs(y1 - y0) < 1e-6) return fallback;
    return addStops(ctx.createLinearGradient(x0, y0, x1, y1));
  }
  const radius = fill.gradient.radius * Math.hypot(width, height);
  if (!(radius > 1e-6)) return fallback;
  const cx = fill.gradient.center.x * width;
  const cy = fill.gradient.center.y * height;
  return addStops(ctx.createRadialGradient(cx, cy, 0, cx, cy, radius));
}

/**
 * Wrapped lines per context+node, invalidated by content.
 *
 * Repainting an unchanged scene used to re-wrap every text node — thousands
 * of `measureText` calls per frame for a pasted long document. The cache is
 * keyed by everything the layout depends on (text, box width, tracking,
 * font), so any edit produces a new key and the old entry is simply replaced.
 * Per-context (WeakMap) keeps recorder stubs in tests from sharing lines
 * measured under a different context's font.
 */
const WRAP_LINE_CACHE_MAX_ENTRIES = 1024;
let wrapLineCacheEpoch = 0;
const wrapLineCache = new WeakMap<
  object,
  { epoch: number; map: Map<NodeId, { key: string; layout: TextLayoutResult }> }
>();

function cachedTextLayout(
  ctx: CanvasRenderingContext2D,
  command: TextCommand,
  measurable: boolean,
): TextLayoutResult {
  const key = [
    command.autoSize,
    command.fontStyle ?? 'normal',
    command.fontWeight,
    command.fontSize,
    command.fontFamily,
    command.lineHeight,
    command.width,
    command.autoSize === 'fixed' ? command.height : 0,
    command.letterSpacing,
    command.paragraphSpacing ?? 0,
    command.verticalAlign ?? 'top',
    command.verticalTrim ?? 'none',
    command.textTransform ?? 'none',
    command.textDirection ?? 'auto',
    measurable ? 1 : 0,
    command.text,
  ].join('\u0000');
  let bucket = wrapLineCache.get(ctx);
  if (bucket === undefined || bucket.epoch !== wrapLineCacheEpoch) {
    bucket = { epoch: wrapLineCacheEpoch, map: new Map() };
    wrapLineCache.set(ctx, bucket);
  }
  const perContext = bucket.map;
  const cached = perContext.get(command.nodeId);
  if (cached !== undefined && cached.key === key) {
    // Refresh LRU order on hit.
    perContext.delete(command.nodeId);
    perContext.set(command.nodeId, cached);
    return cached.layout;
  }
  const fontMetrics = measurable
    ? measureCanvasFontMetrics(ctx, command.fontSize)
    : defaultFontMetrics(command.fontSize);
  const layout = layoutText({
    text: command.text,
    fontSize: command.fontSize,
    lineHeight: command.lineHeight,
    autoSize: command.autoSize,
    boxSize: { width: command.width, height: command.height },
    measure: measurable ? (value) => ctx.measureText(value).width : null,
    fontMetrics,
    letterSpacing: command.letterSpacing,
    paragraphSpacing: command.paragraphSpacing,
    textTransform: command.textTransform,
    verticalAlign: command.verticalAlign,
    verticalTrim: command.verticalTrim,
    textDirection: command.textDirection,
  });
  if (perContext.has(command.nodeId)) {
    perContext.delete(command.nodeId);
  } else if (perContext.size >= WRAP_LINE_CACHE_MAX_ENTRIES) {
    const oldest = perContext.keys().next();
    if (oldest.done !== true) perContext.delete(oldest.value);
  }
  perContext.set(command.nodeId, { key, layout });
  return layout;
}

/**
 * The vertical band of the world-space viewport, in a text node's local
 * space. The full inverse (not just translation) keeps rotated/scaled
 * ancestors honest: the four viewport corners map through the inverse and
 * the band spans their min/max local Y.
 */
function visibleLocalBand(
  visibleWorld: Rect,
  matrix: Matrix,
): { top: number; bottom: number } | null {
  const inverse = invert(matrix);
  if (inverse === null) return null;
  const corners: readonly Vec2[] = [
    { x: visibleWorld.x, y: visibleWorld.y },
    { x: visibleWorld.x + visibleWorld.width, y: visibleWorld.y },
    { x: visibleWorld.x, y: visibleWorld.y + visibleWorld.height },
    { x: visibleWorld.x + visibleWorld.width, y: visibleWorld.y + visibleWorld.height },
  ];
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const corner of corners) {
    const local = applyToPoint(inverse, corner);
    top = Math.min(top, local.y);
    bottom = Math.max(bottom, local.y);
  }
  return { top, bottom };
}

/**
 * Executes a draw list. The caller is responsible for the camera transform, so
 * this function only ever deals with node-local coordinates.
 *
 * `visibleWorld` — when the caller knows the world-space viewport (the live
 * canvas does; exporters don't) — lets long text paint only the lines that
 * can actually appear, so a pasted multi-thousand-line box no longer re-lays
 * out and re-fills every glyph on each frame.
 */
export function paintDrawList(
  ctx: CanvasRenderingContext2D,
  commands: readonly DrawCommand[],
  options: {
    readonly onAssetChange?: () => void;
    readonly visibleWorld?: Rect;
    /** v52.5: screen paints may stretch stale image surfaces (progressive). */
    readonly progressiveImageSurfaces?: boolean;
  } = {},
): void {
  const paintCommand = (command: DrawCommand, forceDim = false): void => {
    // Out-of-artboard ghosts paint dimmed but whole: visible and grabbable,
    // never lost. Exporters clip them geometrically instead.
    const dim = forceDim || ('dimmed' in command && command.dimmed === true)
      ? OUTSIDE_ARTBOARD_OPACITY
      : 1;
    switch (command.kind) {
      case 'unclip': {
        ctx.restore();
        break;
      }

      case 'clip': {
        ctx.save();
        applyMatrix(ctx, command.matrix);
        ctx.beginPath();
        roundedRectPath(ctx, command.width, command.height, command.corners);
        ctx.clip();
        break;
      }

      case 'rect': {
        // v39.2 frosted glass: snapshot+blur the backdrop before any of this
        // node's own ink lands on the canvas.
        const rectGlass = command.effects?.backgroundBlur;
        if (rectGlass !== undefined && rectGlass.radius > 0) {
          paintBackgroundBlur(
            ctx,
            rectGlass,
            command.matrix,
            command.width,
            command.height,
            (surface) => roundedRectPath(surface, command.width, command.height, command.corners),
            command.stroke?.width ?? 0,
            command.opacity * dim,
          );
        }
        ctx.save();
        applyMatrix(ctx, command.matrix);
        applyCommandEffects(ctx, command.effects);
        ctx.beginPath();
        const rectBuild = (surface: PathSurface): void =>
          roundedRectPath(surface, command.width, command.height, command.corners);
        rectBuild(ctx);
        const rectFillInk = command.fill !== null && command.fill.opacity > 0;
        if (rectFillInk && command.fill !== null) {
          ctx.globalAlpha = command.opacity * dim * command.fill.opacity;
          ctx.fillStyle = fillStyleFor(ctx, command.fill, command.width, command.height);
          ctx.fill();
        }
        if (rectFillInk && hasDropShadow(command.effects)) clearShadow(ctx);
        if (command.stroke !== null && command.stroke.width > 0) {
          ctx.globalAlpha = command.opacity * dim;
          paintShapeStroke(ctx, rectBuild, command.stroke, command.width, command.height);
        }
        ctx.restore();
        break;
      }

      case 'ellipse': {
        const ellipseGlass = command.effects?.backgroundBlur;
        if (ellipseGlass !== undefined && ellipseGlass.radius > 0) {
          paintBackgroundBlur(
            ctx,
            ellipseGlass,
            command.matrix,
            command.width,
            command.height,
            (surface) =>
              surface.ellipse(command.width / 2, command.height / 2, command.width / 2, command.height / 2, 0, 0, Math.PI * 2),
            command.stroke?.width ?? 0,
            command.opacity * dim,
          );
        }
        ctx.save();
        applyMatrix(ctx, command.matrix);
        applyCommandEffects(ctx, command.effects);
        const width = command.width;
        const height = command.height;
        const ellipseBuild = (surface: PathSurface): void => {
          surface.ellipse(width / 2, height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
        };
        ctx.beginPath();
        ellipseBuild(ctx);
        const ellipseFillInk = command.fill !== null && command.fill.opacity > 0;
        if (ellipseFillInk && command.fill !== null) {
          ctx.globalAlpha = command.opacity * dim * command.fill.opacity;
          ctx.fillStyle = fillStyleFor(ctx, command.fill, width, height);
          ctx.fill();
        }
        if (ellipseFillInk && hasDropShadow(command.effects)) clearShadow(ctx);
        if (command.stroke !== null && command.stroke.width > 0) {
          ctx.globalAlpha = command.opacity * dim;
          paintShapeStroke(ctx, ellipseBuild, command.stroke, width, height);
        }
        ctx.restore();
        break;
      }

      case 'line': {
        ctx.save();
        applyMatrix(ctx, command.matrix);
        applyCommandEffects(ctx, command.effects);
        ctx.globalAlpha = command.opacity * dim;
        ctx.strokeStyle = command.color;
        ctx.lineWidth = command.strokeWidth;
        // End caps: Round → round, Projecting → square, absent/Butt → butt.
        ctx.lineCap = lineCapToCanvas(command.capStyle);
        ctx.beginPath();
        ctx.moveTo(command.start.x, command.start.y);
        ctx.lineTo(command.end.x, command.end.y);
        ctx.stroke();
        ctx.restore();
        break;
      }
      case 'path': {
        const pathGlass = command.effects?.backgroundBlur;
        if (pathGlass !== undefined && pathGlass.radius > 0) {
          paintBackgroundBlur(
            ctx,
            pathGlass,
            command.matrix,
            command.width,
            command.height,
            (surface) => pathContoursGeometryPath(surface, command.contours),
            command.stroke?.width ?? 0,
            command.opacity * dim,
          );
        }
        ctx.save();
        applyMatrix(ctx, command.matrix);
        applyCommandEffects(ctx, command.effects);
        const pathFillInk =
          command.fill !== null &&
          command.contours.some((contour) => contour.closed) &&
          command.fill.opacity > 0;
        // v52.11: paint from the cached Path2D when the environment has one —
        // the geometry is built once per contours array, not re-issued every
        // frame (see cachedContoursPath). Same fill/shadow/stroke order and
        // state as the inline path below.
        const contoursPath2D = cachedContoursPath(command.contours);
        if (contoursPath2D !== null) {
          if (pathFillInk && command.fill !== null) {
            ctx.globalAlpha = command.opacity * dim * command.fill.opacity;
            ctx.fillStyle = fillStyleFor(ctx, command.fill, command.width, command.height);
            ctx.fill(contoursPath2D);
          }
          if (pathFillInk && hasDropShadow(command.effects)) clearShadow(ctx);
          if (command.stroke !== null && command.stroke.width > 0) {
            const hasTrim =
              command.trimStart !== undefined ||
              command.trimEnd !== undefined ||
              command.trimOffset !== undefined;
            const trim = hasTrim
              ? resolveTrimDashPattern(
                  computeContoursLength(command.contours),
                  command.trimStart ?? 0,
                  command.trimEnd ?? 100,
                  command.trimOffset ?? 0,
                )
              : null;
            if (trim === null || trim.mode !== 'empty') {
              ctx.globalAlpha = command.opacity * dim;
              ctx.strokeStyle = command.stroke.color;
              ctx.lineWidth = command.stroke.width;
              ctx.lineJoin = 'round';
              ctx.lineCap = 'round';
              if (trim !== null && trim.mode === 'trimmed' && typeof ctx.setLineDash === 'function') {
                ctx.setLineDash([trim.dashArray[0], trim.dashArray[1]]);
                ctx.lineDashOffset = trim.dashOffset;
              }
              ctx.stroke(contoursPath2D);
              if (trim !== null && trim.mode === 'trimmed' && typeof ctx.setLineDash === 'function') {
                ctx.setLineDash([]);
              }
            }
          }
        } else {
          ctx.beginPath();
          pathContoursGeometryPath(ctx, command.contours);
          if (pathFillInk && command.fill !== null) {
            ctx.globalAlpha = command.opacity * dim * command.fill.opacity;
            ctx.fillStyle = fillStyleFor(ctx, command.fill, command.width, command.height);
            ctx.fill();
          }
          if (pathFillInk && hasDropShadow(command.effects)) clearShadow(ctx);
          if (command.stroke !== null && command.stroke.width > 0) {
            const hasTrim =
              command.trimStart !== undefined ||
              command.trimEnd !== undefined ||
              command.trimOffset !== undefined;
            const trim = hasTrim
              ? resolveTrimDashPattern(
                  computeContoursLength(command.contours),
                  command.trimStart ?? 0,
                  command.trimEnd ?? 100,
                  command.trimOffset ?? 0,
                )
              : null;
            if (trim === null || trim.mode !== 'empty') {
              ctx.globalAlpha = command.opacity * dim;
              ctx.strokeStyle = command.stroke.color;
              ctx.lineWidth = command.stroke.width;
              ctx.lineJoin = 'round';
              ctx.lineCap = 'round';
              if (trim !== null && trim.mode === 'trimmed' && typeof ctx.setLineDash === 'function') {
                ctx.setLineDash([trim.dashArray[0], trim.dashArray[1]]);
                ctx.lineDashOffset = trim.dashOffset;
              }
              ctx.stroke();
              if (trim !== null && trim.mode === 'trimmed' && typeof ctx.setLineDash === 'function') {
                ctx.setLineDash([]);
              }
            }
          }
        }
        ctx.restore();
        break;
      }
      case 'image': {
        const imageGlass = command.effects?.backgroundBlur;
        if (imageGlass !== undefined && imageGlass.radius > 0) {
          paintBackgroundBlur(
            ctx,
            imageGlass,
            command.matrix,
            command.width,
            command.height,
            (surface) => roundedRectPath(surface, command.width, command.height, command.corners),
            command.stroke?.width ?? 0,
            command.opacity * dim,
          );
        }
        ctx.save();
        applyMatrix(ctx, command.matrix);
        applyCommandEffects(ctx, command.effects);
        ctx.globalAlpha = command.opacity * dim;
        // v52.17: entry acquisition no longer touches the network. Natural
        // dimensions arrive from the command's asset metadata; the
        // full-resolution element only materialises when this pass actually
        // needs its pixels (see demandFullRes below).
        const entry = ensureImageEntry(
          command.src,
          command.naturalWidth > 0 && command.naturalHeight > 0
            ? { width: command.naturalWidth, height: command.naturalHeight }
            : null,
          options.onAssetChange,
        );
        // v52.17: a READY element is read directly here — the LRU clock only
        // moves at the genuine full-res use sites (surface serve/build,
        // direct draw), never for thumb-served overview passes. Legacy src
        // nodes (no metadata dims) keep the old IMMEDIATE-load contract
        // (their dimensions only surface through the decode); NON-progressive
        // passes (exports — sharpness required, no placeholder contract)
        // demand through the bounded queue.
        let image: HTMLImageElement | null = null;
        if (entry !== null) {
          if (entry.status === 'ready') {
            image = entry.image;
          } else if (command.naturalWidth === 0 || options.progressiveImageSurfaces !== true) {
            image = demandFullResImmediate(entry);
          }
        }
        const drawImage = (ctx as unknown as {
          drawImage?: (...args: unknown[]) => void;
        }).drawImage;
        const naturalWidth =
          (image?.naturalWidth || image?.width || 0) || entry?.naturalWidth || 0;
        const naturalHeight =
          (image?.naturalHeight || image?.height || 0) || entry?.naturalHeight || 0;
        const imageReady =
          image !== null && naturalWidth > 0 && naturalHeight > 0 && drawImage !== undefined;
        // The image's own box clip would also clip its drop shadow (shadows
        // are subject to the clip region). Cast the shadow first from an
        // unclipped silhouette of the image's destination rect — for fill/
        // cover that is exactly the box, for contain it hugs the visible
        // bitmap — filled with the shadow colour itself so a semi-transparent
        // image reads as a real shadow behind ink rather than a black plate.
        if (imageReady && hasDropShadow(command.effects)) {
          // Scratch plan (v52.7): consumed synchronously inside this block.
          const shadowPlan = imageDrawPlan(
            naturalWidth,
            naturalHeight,
            command.width,
            command.height,
            command.fit,
            shadowPlanScratch,
          );
          ctx.save();
          ctx.translate(shadowPlan.destinationX, shadowPlan.destinationY);
          ctx.beginPath();
          roundedRectPath(
            ctx,
            shadowPlan.destinationWidth,
            shadowPlan.destinationHeight,
            command.corners,
          );
          ctx.fillStyle = command.effects!.shadow!.color;
          ctx.fill();
          ctx.restore();
          clearShadow(ctx);
        }
        ctx.beginPath();
        roundedRectPath(ctx, command.width, command.height, command.corners);
        ctx.clip();
        // Scratch plan (v52.7): its values are read only within this block,
        // so one preallocated object serves image after image instead of
        // allocating a fresh plan per image per frame. v52.17: the plan needs
        // only the natural dimensions — which the command's asset metadata
        // supplies even before the element exists — so the COLD branch below
        // can pick its source (surface peek / thumb / reload) without a
        // decoded texture.
        const plan =
          naturalWidth > 0 && naturalHeight > 0 && drawImage !== undefined
            ? imageDrawPlan(
                naturalWidth,
                naturalHeight,
                command.width,
                command.height,
                command.fit,
                drawPlanScratch,
              )
            : null;
        if (imageReady && plan !== null && image !== null) {
          ctx.imageSmoothingEnabled = true;
          // Prefer compositing from a display-resolution surface: resampling a
          // 20-35MB bitmap per frame is what makes image drags stutter.
          //
          // v52.7 added the deep-minified tier (below ~1/8× the source width a
          // direct full-res draw pays the texture's mip chain; the 256px thumb
          // composites instead). v52.8 generalises the tier to the whole
          // minification band that actually stalls, per the two v52.7 on-device
          // Extreme reports:
          //  • wheel-zoom, clean doc: two 106 ms frames with builds=0 — the
          //    63 surface-less photos crossing the 1/8→1/2 band mid-sweep,
          //    each direct draw scanning its full 2048px raster.
          //  • wheel-zoom, heavy project: five 112-410 ms long tasks exactly
          //    at the direction flips (same band, same mechanism, ×5 photos).
          //  • load at 5% zoom: 162 ms steady / 390 ms worst frames — every
          //    photo deep-minified with its thumb still decoding, i.e. dozens
          //    of full-res scans per frame for the whole decode window.
          // The rules below keep a sharp source whenever one exists (surface,
          // or a thumb that oversamples the destination) and otherwise stand
          // the 256px thumb in for ANY destination under half the source width
          // — a near-1:1 blit above that is cheaper and sharper than any
          // stretch, and below it every full-res draw pays the whole source
          // raster. Soft for a few frames at worst; the settle paint and the
          // refill loop restore sharp surfaces right after the motion.
          //
          // v52.9 added two burst guards on top, both aimed at the FIRST sample
          // of a full-resolution texture (GPU upload + mip-chain build, the
          // only cost every main-thread counter is blind to):
          //  • decode bursts (project Open, mass import): while more than
          //    PENDING_THUMB_BURST_THRESHOLD thumbs decode at once, pending
          //    draws are placeholders at ANY zoom — the open path paints before
          //    the fit effect clamps the camera, so photos can land near 1:1.
          //  • live camera gestures: a cold texture beyond the pass's warm-up
          //    slots stands in on its thumb — a zoom sweep crossing the
          //    dest ≥ src/2 band used to make ~every visible photo's first
          //    full-res sample land in one or two frames (103.8 ms freeze,
          //    builds/evictions/long-tasks all zero).
          //
          // v52.10 REPLACES the warm-up allowance with the cold stand-down: the
          // v52.9 Extreme pair proved the allowance itself was the surviving
          // freeze (4 slots ≈ 4 × 26 ms ≈ the 104.3 ms clean-doc max, while the
          // heavy run over already-warm textures stayed at 11.4 ms). While a
          // gesture is live a large cold texture takes NO first sample at all;
          // outside one, at most IMAGE_COLD_SAMPLE_PER_PASS may. Everything
          // else stands down on its thumb (or placeholder while the thumb
          // decodes) and reports a pending refill so the settle paint and the
          // refill loop keep sharpening until every texture is warm or surfaced.
          let drawSource: HTMLImageElement | HTMLCanvasElement | ImageBitmap = image;
          let thumbScale = 1;
          let thumbDraw = false;
          let placeholderInstead = false;
          const view = currentCanvasTransform(ctx);
          if (view !== null) {
            // Closed-form AABB extents (rectExtents) — transformRect's exact
            // answer for an axis-aligned rect, without its six temporary
            // objects per image per frame.
            const extents = rectExtents(
              view,
              plan.destinationWidth,
              plan.destinationHeight,
            );
            const progressive = options.progressiveImageSurfaces === true;
            const thumb = progressive ? cachedThumbnail(command.src) : null;
            // v52.10: cold LARGE sources are the ones whose first direct
            // sample stalls the GPU (upload + mip chain of a >512px raster).
            // Small sources are exempt: cheap uploads, and no thumb exists to
            // stand in anyway.
            const coldLargeSource =
              progressive &&
              naturalWidth > IMAGE_COLD_SAMPLE_MIN_SOURCE &&
              !warmedDirectSources.has(command.src);
            const deepMinified =
              extents.width > 0 &&
              extents.width / plan.sourceWidth < 1 / IMAGE_THUMB_MINIFICATION;
            // v52.9: the whole minify band, not just 1/8 — below half the
            // source width every direct draw pays the whole source raster, so
            // the idle fallback stands the thumb in there (see below).
            const softMinified =
              extents.width > 0 &&
              extents.width < plan.sourceWidth / IMAGE_THUMB_SOFT_MINIFICATION;
            // A thumb that already covers the destination in BOTH axes is a
            // display-resolution source: at deep minification it replaces the
            // surface cache entirely (no demand, no build, no refill — the
            // whole zoomed-out overview composites from ~174 KB thumbs).
            const thumbCoversDestination =
              thumb !== null &&
              thumb.width > 0 &&
              thumb.width >= extents.width &&
              thumb.height >= extents.height;
            if (deepMinified && thumbCoversDestination) {
              drawSource = thumb;
              thumbScale = thumb.width / naturalWidth;
              thumbDraw = true;
            } else if (
              progressive &&
              imageThumbPending(command.src) &&
              (deepMinified || pendingThumbCount >= PENDING_THUMB_EARLY_BURST)
            ) {
              // Reuse an already-cached matching surface (or already-warmed
              // GPU texture when not deep-minified) instead of regressing a
              // visible image back to a dark checkerboard while a thumb decodes.
              const cachedSurface = peekScaledImage(
                command.src,
                plan,
                extents.width,
                extents.height,
              );
              if (cachedSurface !== null) {
                drawSource = cachedSurface;
              } else if (!deepMinified && warmedDirectSources.has(command.src)) {
                drawSource = image;
              } else {
                placeholderInstead = true;
              }
            } else {
              const surface = scaledImageFor(
                command.src,
                image,
                plan,
                extents.width,
                extents.height,
                progressive,
              );
              if (surface !== null) {
                drawSource = surface;
              } else if (
                thumb !== null &&
                thumb.width > 0 &&
                extents.width > 0 &&
                softMinified
              ) {
                // v52.8 idle soft band: below half the source width every
                // direct draw pays the whole source raster; the thumb stands in
                // and the settle/refill loop restores sharpness.
                drawSource = thumb;
                thumbScale = thumb.width / naturalWidth;
                thumbDraw = true;
              } else if (
                coldLargeSource &&
                extents.width > 0 &&
                (imageResampleGestureActive() || passColdSamples >= IMAGE_COLD_SAMPLE_PER_PASS)
              ) {
                // v52.10 cold stand-down: a cold LARGE texture's first direct
                // sample is the one remaining wheel-zoom freeze source — never
                // take it while a gesture is live, and at most one per pass
                // otherwise. The thumb stands in when it exists; while it is
                // still decoding the draw is a placeholder. Either way the
                // refill signal stays raised so the settle paint + refill loop
                // warm/build the texture within a few passes.
                if (thumb !== null && thumb.width > 0) {
                  drawSource = thumb;
                  thumbScale = thumb.width / naturalWidth;
                  thumbDraw = true;
                } else {
                  placeholderInstead = true;
                }
                passColdStanddowns += 1;
                if (progressive) pendingSurfaceRefills += 1;
              }
            }
            if (placeholderInstead) {
              paintImagePlaceholder(ctx, command.width, command.height);
            } else if (drawSource === image) {
              // v52.6 telemetry: this image composited straight from its
              // decoded bitmap this pass (gesture deferral, direct-draw
              // floor, or a thumb still decoding) — the benchmark reports
              // the per-scenario count. v52.10: a COLD LARGE first sample
              // marks the texture warm (GPU-resident from now on) and spends
              // one of the pass's metered cold-sample slots.
              passDirectImageDraws += 1;
              if (
                naturalWidth > IMAGE_COLD_SAMPLE_MIN_SOURCE &&
                !warmedDirectSources.has(command.src)
              ) {
                // The GPU texture is resident from this draw on — exports and
                // small sources mark it too; only metered progressive samples
                // spend a pass slot.
                warmedDirectSources.add(command.src);
                if (coldLargeSource) passColdSamples += 1;
              }
            } else if (thumbDraw) {
              passThumbServed += 1;
            }
          }
          if (!placeholderInstead) {
            if (drawSource === image) {
              drawImage.call(
                ctx,
                image,
                plan.sourceX,
                plan.sourceY,
                plan.sourceWidth,
                plan.sourceHeight,
                plan.destinationX,
                plan.destinationY,
                plan.destinationWidth,
                plan.destinationHeight,
              );
            } else if (thumbScale !== 1) {
              // Thumb draw: same destination, source rect rescaled into the
              // thumb's pixel space (the thumb spans the full natural bitmap).
              drawImage.call(
                ctx,
                drawSource,
                plan.sourceX * thumbScale,
                plan.sourceY * thumbScale,
                plan.sourceWidth * thumbScale,
                plan.sourceHeight * thumbScale,
                plan.destinationX,
                plan.destinationY,
                plan.destinationWidth,
                plan.destinationHeight,
              );
            } else {
              drawImage.call(
                ctx,
                drawSource,
                plan.destinationX,
                plan.destinationY,
                plan.destinationWidth,
                plan.destinationHeight,
              );
            }
          }
        } else if (plan !== null) {
          // v52.17 — the cold path: dimensions are known (the command's asset
          // metadata) but the full-resolution element is not resident — never
          // loaded, or LRU-evicted out of the byte budget. The pass picks a
          // source WITHOUT materialising the ~17MB texture:
          //   1. A surface left over from an earlier zoom-in that still covers
          //      this destination serves cold (the surface cache is display
          //      resolution — eviction of the element is invisible).
          //   2. A ready thumb that covers the destination serves cold — NO
          //      load at all. This is the overview path: 128 placed ~4MP
          //      images at 45% zoom composite from 128 × ~174KB thumbs.
          //   3. A thumb that WILL cover once decoded (pending or requested
          //      now, straight from the source bytes): placeholder this pass,
          //      still no full-res load.
          //   4. Genuinely sharp demand (destination past thumb coverage, or a
          //      non-progressive pass like an export): the bounded load queue
          //      starts the reload; the soft band stands the thumb in.
          ctx.imageSmoothingEnabled = true;
          let coldSource: HTMLCanvasElement | ImageBitmap | null = null;
          let coldThumbScale = 1;
          let coldThumbDraw = false;
          const coldView = currentCanvasTransform(ctx);
          if (coldView !== null) {
            const extents = rectExtents(
              coldView,
              plan.destinationWidth,
              plan.destinationHeight,
            );
            const progressive = options.progressiveImageSurfaces === true;
            const thumb = progressive ? cachedThumbnail(command.src) : null;
            const thumbCovers =
              thumb !== null &&
              thumb.width > 0 &&
              thumb.width >= extents.width &&
              thumb.height >= extents.height;
            const peeked = peekScaledImage(
              command.src,
              plan,
              extents.width,
              extents.height,
            );
            if (peeked !== null) {
              coldSource = peeked;
            } else if (thumbCovers) {
              coldSource = thumb;
              coldThumbScale = thumb.width / naturalWidth;
              coldThumbDraw = true;
              passThumbServed += 1;
            } else {
              // Would the 256px thumb cover this destination once decoded?
              // (Small sources and failed thumbs never wait for a thumb — they demand directly.)
              const thumbable =
                naturalWidth > IMAGE_THUMB_MAX_EDGE * 2 && entry?.thumbState !== 'failed';
              const eventualThumbHeight = Math.round(
                (IMAGE_THUMB_MAX_EDGE * naturalHeight) / Math.max(1, naturalWidth),
              );
              const thumbWouldCover =
                thumbable &&
                extents.width > 0 &&
                extents.width <= IMAGE_THUMB_MAX_EDGE &&
                extents.height <= eventualThumbHeight;
              if (entry !== null) {
                if (progressive && entry.thumbState === 'unneeded') {
                  requestImageThumb(entry);
                }
                if (!progressive) {
                  demandFullResImmediate(entry);
                } else if (!thumbWouldCover) {
                  demandFullRes(entry);
                }
              }
              if (thumb !== null && thumb.width > 0) {
                // While full-res reloads (even past the soft-minification band),
                // show the ready thumbnail as a progressive preview instead of
                // flashing a dark checkerboard.
                coldSource = thumb;
                coldThumbScale = thumb.width / naturalWidth;
                coldThumbDraw = true;
                passThumbServed += 1;
              }
            }
          } else {
            // No transform telemetry: exports and recorders demand sharpness.
            if (entry !== null) demandFullResImmediate(entry);
          }
          if (coldSource !== null && drawImage !== undefined) {
            if (coldThumbDraw) {
              drawImage.call(
                ctx,
                coldSource,
                plan.sourceX * coldThumbScale,
                plan.sourceY * coldThumbScale,
                plan.sourceWidth * coldThumbScale,
                plan.sourceHeight * coldThumbScale,
                plan.destinationX,
                plan.destinationY,
                plan.destinationWidth,
                plan.destinationHeight,
              );
            } else {
              drawImage.call(
                ctx,
                coldSource,
                plan.destinationX,
                plan.destinationY,
                plan.destinationWidth,
                plan.destinationHeight,
              );
            }
          } else {
            paintImagePlaceholder(ctx, command.width, command.height);
          }
        } else {
          paintImagePlaceholder(ctx, command.width, command.height);
        }
        if (command.stroke !== null && command.stroke.width > 0) {
          if (hasDropShadow(command.effects)) clearShadow(ctx);
          ctx.globalAlpha = command.opacity * dim;
          paintShapeStroke(
            ctx,
            (surface) => roundedRectPath(surface, command.width, command.height, command.corners),
            command.stroke,
            command.width,
            command.height,
          );
        }
        ctx.restore();
        break;
      }
      case 'text': {
        ctx.save();
        applyMatrix(ctx, command.matrix);
        applyCommandEffects(ctx, command.effects);
        ctx.globalAlpha = command.opacity * dim;
        // Fixed-size text is a real frame: layout still wraps at its width,
        // but glyphs beyond its height stay inside the frame instead of
        // spilling into the canvas or changing the camera's visual bounds.
        if (command.autoSize === 'fixed') {
          const italicPad = command.fontStyle === 'italic' ? Math.ceil(command.fontSize * 0.22) : 0;
          ctx.beginPath();
          ctx.rect(-italicPad, 0, command.width + italicPad * 2, command.height);
          ctx.clip();
        }
        ctx.font = buildCanvasFontSpec({
          fontStyle: command.fontStyle,
          fontWeight: command.fontWeight,
          fontSize: command.fontSize,
          fontFamily: command.fontFamily,
        });
        // v63.0: True alphabetic baseline with CSS/Figma symmetric half-leading
        // (eliminates the dead bottom space produced by legacy `top` baseline
        // and matches `<textarea>` + SVG vertically to the sub-pixel).
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = command.color;
        // Unified text layout engine: shared across painter, overlay, editor,
        // resize, Auto Layout, and SVG export.
        const measurable =
          typeof (ctx as unknown as { measureText?: unknown }).measureText === 'function';
        const laid = cachedTextLayout(ctx, command, measurable);
        const lines = laid.lines;
        // Viewport culling: an unchanged, off-screen-heavy text must not
        // refill every line each frame. Binary search over exact `line.y`
        // handles paragraphSpacing and verticalAlign accurately.
        let firstLine = 0;
        let lastLine = lines.length;
        const lineH = laid.lineHeightPx;
        if (options.visibleWorld !== undefined && lines.length > CULL_MIN_LINES) {
          const band = visibleLocalBand(options.visibleWorld, command.matrix);
          if (band !== null) {
            const minY = band.top - lineH * 2;
            const maxY = band.bottom + lineH * 2;
            let lo = 0;
            let hi = lines.length;
            while (lo < hi) {
              const mid = (lo + hi) >>> 1;
              const entry = lines[mid]!;
              if (entry.y + entry.height < minY) lo = mid + 1;
              else hi = mid;
            }
            firstLine = lo;
            lo = firstLine;
            hi = lines.length;
            while (lo < hi) {
              const mid = (lo + hi) >>> 1;
              if (lines[mid]!.y <= maxY) lo = mid + 1;
              else hi = mid;
            }
            lastLine = lo;
          }
        }
        const stroke = command.stroke;
        if (stroke !== null && stroke.width > 0) {
          ctx.strokeStyle = stroke.color;
          ctx.lineWidth = stroke.width;
          ctx.lineJoin = 'round';
        }
        const anchorX =
          command.textAlign === 'center'
            ? command.width / 2
            : command.textAlign === 'right'
              ? command.width
              : 0;
        const explicitDirection =
          command.textDirection === 'ltr' || command.textDirection === 'rtl';
        for (let index = firstLine; index < lastLine; index += 1) {
          const entry = lines[index];
          if (entry === undefined) continue;
          paintTextLine(
            ctx,
            entry.text,
            anchorX,
            command.width,
            command.textAlign,
            command.letterSpacing,
            entry.baselineY,
            stroke,
            command.effects,
            {
              lineWidth: entry.width,
              fontSize: command.fontSize,
              capHeight: laid.fontMetrics.capHeight,
              decoration: command.textDecoration,
              direction: entry.direction,
              explicitDirection,
            },
          );
        }
        ctx.restore();
        break;
      }
    }
  };

  const tracePolygon = (path: readonly Vec2[]): void => {
    const first = path[0];
    if (first === undefined) return;
    ctx.moveTo(first.x, first.y);
    for (const point of path.slice(1)) ctx.lineTo(point.x, point.y);
    ctx.closePath();
  };

  const regionPaths = (
    rects: readonly Rect[],
    paths: readonly (readonly Vec2[])[] | undefined,
  ): readonly (readonly Vec2[])[] =>
    paths !== undefined && paths.length === rects.length
      ? paths
      : rects.map((rect) => [
          { x: rect.x, y: rect.y },
          { x: rect.x + rect.width, y: rect.y },
          { x: rect.x + rect.width, y: rect.y + rect.height },
          { x: rect.x, y: rect.y + rect.height },
        ]);

  const clipInsideArtboards = (
    rects: readonly Rect[],
    paths: readonly (readonly Vec2[])[] | undefined,
  ): void => {
    ctx.beginPath();
    for (const path of regionPaths(rects, paths)) tracePolygon(path);
    ctx.clip();
  };

  const clipOutsideArtboards = (
    rects: readonly Rect[],
    paths: readonly (readonly Vec2[])[] | undefined,
  ): void => {
    // The editor only uses this for the short-lived overflow pass. The large
    // outer ring is the visible world envelope; even-odd removes the actual
    // Artboard polygon holes, not an AABB introduced by a rotated ancestor.
    ctx.beginPath();
    ctx.rect(-1_000_000_000, -1_000_000_000, 2_000_000_000, 2_000_000_000);
    for (const path of regionPaths(rects, paths)) tracePolygon(path);
    ctx.clip('evenodd');
  };

  for (const command of commands) {
    const rects = 'overflowArtboards' in command ? command.overflowArtboards : undefined;
    const paths = 'overflowArtboardPaths' in command ? command.overflowArtboardPaths : undefined;
    if (rects !== undefined && rects.length > 0) {
      ctx.save();
      clipOutsideArtboards(rects, paths);
      paintCommand({ ...command, dimmed: true } as DrawCommand, true);
      ctx.restore();
      ctx.save();
      clipInsideArtboards(rects, paths);
      paintCommand({ ...command, dimmed: false } as DrawCommand);
      ctx.restore();
    } else {
      paintCommand(command);
    }
  }
}

export interface RenderOptions {
  readonly camera: Camera;
  readonly viewport: ViewportSize;
  /** Device pixel ratio; the canvas backing store is scaled by this. */
  readonly pixelRatio: number;
  readonly background: string;
  readonly gridColor?: string;
  readonly showGrid?: boolean;
  /**
   * Hairline drawn around every artboard (workspace theming): keeps a white
   * artboard readable on the white workspace. Screen painting only — export
   * paths never pass it, so exported pixels stay untouched.
   */
  readonly artboardOutlineColor?: string;
  /** Subtrees to skip; forwarded to the draw list (inline text editing). */
  readonly exclude?: readonly NodeId[] | undefined;
  /** Artboards whose bounds mark content as inside; forwarded to the draw list. */
  readonly artboards?: readonly NodeId[] | undefined;
  /** Export only artboards and clip each artboard to its own bounds. */
  readonly exportArtboards?: boolean;
  /** Export mask: paint only these subtrees (ancestors stay transform-only). */
  readonly includeRoots?: readonly NodeId[] | undefined;
  /**
   * Draw-list culling toggle, forwarded verbatim. Screen painting keeps the
   * default (on); export paths pass `false` so off-screen content still
   * renders — the exporter's viewport covers the whole output region and
   * nothing outside it may be silently skipped.
   */
  readonly cull?: boolean | undefined;
  /** Persistent variables/tokens used to resolve visual bindings. */
  readonly variables?: VariableMap | undefined;
  /** Resolves an ImageNode assetId to a browser-loadable source URL. */
  readonly resolveImageSource?: ((assetId: string) => string | null) | undefined;
  /** Invalidates the owning canvas after a lazy image resource becomes ready. */
  readonly onAssetChange?: (() => void) | undefined;
  /**
   * v52.5 progressive image surfaces: screen paints may stretch a stale
   * resampled surface (momentarily soft) while the stage's refill loop
   * rebuilds a few surfaces per frame. Defaults to false so export renders
   * keep the sharp rebuild-or-direct contract — exported pixels must never
   * come out soft.
   */
  readonly progressiveImageSurfaces?: boolean | undefined;
  /**
   * v52.16 overview artboard composites: a caller-side epoch that must change
   * whenever painted CONTENT can change without node-object edits — asset
   * readiness (an image decoding in), variables, document replacement. The
   * stage passes its assetVersion-derived counter; camera motion never
   * changes it. Composites key on it alongside node/children identity.
   */
  readonly contentEpoch?: number | undefined;
  /**
   * Per-artboard mutation epoch so editing descendants inside one artboard
   * invalidates only that artboard's overview composite.
   */
  readonly artboardEpochs?: ReadonlyMap<NodeId, number> | undefined;
  /**
   * Bypasses overview artboard composite bitmaps during live motion overrides
   * (EcoMotion scrubbing/playback) so animated artboard & child properties
   * repaint pixel-accurately every frame at any zoom level.
   */
  readonly disableArtboardComposite?: boolean | undefined;
  /**
   * v52.14 drag backdrop: composites on top of an already-painted frame —
   * skips the clear, the background fill and the grid. The caller blitted a
   * captured backdrop first; this pass draws only the moving subtrees over it.
   * Without it the moving pass would wipe the backdrop it sits on.
   */
  readonly skipBackground?: boolean | undefined;
  /**
   * v52.14 drag backdrop: skips the artboard outline pass. The outlines are
   * part of the captured backdrop; repainting them on every drag frame would
   * double-stroke them and repeat the whole-artboard walk.
   */
  readonly skipArtboardOutlines?: boolean | undefined;
}

/** Picks a world-space grid step that lands near 32 screen pixels. */
function gridStep(zoom: number): number {
  let step = 8;
  while (step * zoom < 24) step *= 2;
  while (step * zoom > 96) step /= 2;
  return step;
}

function paintGrid(
  ctx: CanvasRenderingContext2D,
  camera: Camera,
  viewport: ViewportSize,
  color: string,
): void {
  const step = gridStep(camera.zoom);
  const radius = camera.zoom > 3 ? 1 : 0.75;
  const topLeft = { x: camera.x, y: camera.y };
  const bottomRight = {
    x: camera.x + viewport.width / camera.zoom,
    y: camera.y + viewport.height / camera.zoom,
  };

  ctx.fillStyle = color;
  const startX = Math.floor(topLeft.x / step) * step;
  const startY = Math.floor(topLeft.y / step) * step;

  // One path and one fill for the whole grid: identical pixels, far fewer calls.
  ctx.beginPath();
  for (let worldX = startX; worldX <= bottomRight.x; worldX += step) {
    for (let worldY = startY; worldY <= bottomRight.y; worldY += step) {
      const screen = worldToScreen(camera, { x: worldX, y: worldY });
      ctx.moveTo(screen.x + radius, screen.y);
      ctx.arc(screen.x, screen.y, radius, 0, Math.PI * 2);
    }
  }
  ctx.fill();
}

/**
 * Full pipeline for one frame: clear, background, grid, then the scene.
 *
 * The canvas backing store is sized in device pixels while the camera works in
 * CSS pixels, so the ratio is folded into the base transform once.
 */
export function renderDocument(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  rootId: NodeId,
  options: RenderOptions,
): void {
  const { camera, viewport, pixelRatio, background } = options;

  // v52.9: the pass's own wall-clock duration, read by the Perf HUD (see
  // readLastRenderDurationMs) — the "is the paint expensive or is the main
  // thread busy elsewhere" split.
  const renderStart = nowMs();

  // v52.16: composite bakes re-enter renderDocument recursively. Only the
  // OUTERMOST pass owns the per-pass budgets (a bake shares them instead of
  // resetting them mid-pass), plans overview composites, and publishes the
  // HUD's paint duration.
  const isOuterPass = renderPassDepth === 0;
  renderPassDepth += 1;
  try {
    // New paint pass: the per-pass surface build budget resets here so a
    // single frame can never resample more than SURFACE_BUDGET_PER_PAINT
    // images, nor spend more than SURFACE_BUILD_TIME_BUDGET_MS building them
    // (v52.5 — the machine-adaptive guard; see above), no matter how many
    // images are visible. The v52.6 per-pass telemetry counters reset with it.
    if (isOuterPass) {
      surfaceBuildBudget = SURFACE_BUDGET_PER_PAINT;
      surfaceBuildSpentMs = 0;
      pendingSurfaceRefills = 0;
      passSurfaceBuildMaxMs = 0;
      passStaleServed = 0;
      passDeferredSurfaces = 0;
      passDirectImageDraws = 0;
      passThumbServed = 0;
      passColdStanddowns = 0;
      passColdSamples = 0;
      passImagePlaceholders = 0;
      artboardCompositeBudget = ARTBOARD_COMPOSITE_BUDGET_PER_PAINT;
      artboardCompositeSpentMs = 0;
      passCompositeStaleServed = 0;
    }
    // The previous pass's final demand becomes this pass's share divisor input
    // (lagging one pass keeps the divisor stable within a pass — draw order
    // would otherwise make the first ~16 images of every pass uncapped).
    if (isOuterPass) {
      lastPassSurfaceDemand = passSurfaceDemand;
      passSurfaceDemand = 0;
    }

    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    // v52.14: a drag-frame's moving pass composites over a captured backdrop —
    // the clear/fill/grid belong to the captured pass only.
    if (options.skipBackground !== true) {
      ctx.clearRect(0, 0, viewport.width, viewport.height);
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, viewport.width, viewport.height);

      if (options.showGrid !== false && options.gridColor !== undefined) {
        ctx.save();
        paintGrid(ctx, camera, viewport, options.gridColor);
        ctx.restore();
      }
    }

    ctx.save();
    applyMatrix(ctx, cameraMatrix(camera));
    // v52.16: at overview zoom, top-level artboards blit from baked
    // composites; everything else keeps the ordinary draw list. The plan
    // runs only on the outer pass and returns null whenever composites
    // cannot engage (gesture-carrying passes, exports, high zoom, …).
    const compositeBlits = planOverviewComposites(nodes, rootId, options, camera, pixelRatio);
    if (compositeBlits === null) {
      paintDrawList(
        ctx,
        buildDrawList(nodes, rootId, {
          camera,
          viewport,
          ...(options.cull === undefined ? {} : { cull: options.cull }),
          exclude: options.exclude,
          artboards: options.artboards,
          exportArtboards: options.exportArtboards,
          includeRoots: options.includeRoots,
          variables: options.variables,
          resolveImageSource: options.resolveImageSource,
        }),
        {
          ...(options.onAssetChange === undefined ? {} : { onAssetChange: options.onAssetChange }),
          ...(options.progressiveImageSurfaces === true
            ? { progressiveImageSurfaces: true }
            : {}),
          // Long text paints only the lines the viewport can show (see
          // paintDrawList); the camera transform itself stays the caller's job.
          visibleWorld: visibleWorldRect(camera, viewport),
        },
      );
    } else {
      // Per-top-level-child painting keeps z-order between composites and
      // ordinary subtrees exact (the draw list's DFS emits each root child's
      // subtree contiguously, and includeRoots prunes everything but one).
      const rootNode = nodes[rootId]!;
      for (const childId of rootNode.children) {
        const childNode = nodes[childId];
        if (childNode === undefined || !childNode.visible) continue;
        const entry = compositeBlits.get(childId);
        if (entry !== undefined) {
          blitArtboardComposite(ctx, entry);
          continue;
        }
        paintDrawList(
          ctx,
          buildDrawList(nodes, rootId, {
            camera,
            viewport,
            ...(options.cull === undefined ? {} : { cull: options.cull }),
            exclude: options.exclude,
            artboards: options.artboards,
            includeRoots: [childId],
            variables: options.variables,
            resolveImageSource: options.resolveImageSource,
          }),
          {
            ...(options.onAssetChange === undefined ? {} : { onAssetChange: options.onAssetChange }),
            ...(options.progressiveImageSurfaces === true
              ? { progressiveImageSurfaces: true }
              : {}),
            visibleWorld: visibleWorldRect(camera, viewport),
          },
        );
      }
    }
    if (options.artboardOutlineColor !== undefined && options.skipArtboardOutlines !== true) {
      paintArtboardOutlines(ctx, nodes, options.artboards ?? [], camera, options.artboardOutlineColor);
    }
    ctx.restore();
    // v52.11: a zoom gesture parks the thumb queue (see pumpThumbDecodeQueue).
    // The first paint after the gesture expires — normally the settle paint —
    // restarts the drain, so the burst lands BETWEEN gestures, never during
    // one. Cheap no-op while the queue is empty or a gesture is still live.
    if (thumbDecodeQueue.length > 0 && !imageResampleGestureActive()) {
      pumpThumbDecodeQueue();
    }
    // v52.17: the full-res load queue gets the same end-of-pass resume — a
    // paint after the gesture window closes starts the parked loads (within
    // the single-slot resume window), so a zoom-in's sharp reloads land
    // between gestures, exactly like thumb decodes.
    if (imageLoadQueue.length > 0 && !imageResampleGestureActive()) {
      pumpImageLoadQueue();
    }
    if (isOuterPass) {
      lastRenderDurationMs = Math.max(0, nowMs() - renderStart);
    }
  } finally {
    renderPassDepth -= 1;
  }
}

/**
 * One hairline polygon per artboard, in artboard-local space transformed by
 * the node's world matrix (rotated artboards stay a true outline, not an
 * AABB). Constant screen width regardless of zoom.
 */
function paintArtboardOutlines(
  ctx: CanvasRenderingContext2D,
  nodes: NodeMap,
  artboards: readonly NodeId[],
  camera: Camera,
  color: string,
): void {
  ctx.lineWidth = 1 / camera.zoom;
  ctx.strokeStyle = color;
  for (const id of artboards) {
    const node = nodes[id];
    if (node === undefined) continue;
    const matrix = worldMatrix(nodes, id);
    const corners: readonly Vec2[] = [
      applyToPoint(matrix, { x: 0, y: 0 }),
      applyToPoint(matrix, { x: node.size.width, y: 0 }),
      applyToPoint(matrix, { x: node.size.width, y: node.size.height }),
      applyToPoint(matrix, { x: 0, y: node.size.height }),
    ];
    ctx.beginPath();
    corners.forEach((point, index) => {
      if (index === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    });
    ctx.closePath();
    ctx.stroke();
  }
}

/** Convenience export used by the UI for hover/selection styling later on. */
export { buildDrawList };
