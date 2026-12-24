import { ExportRegionError, resolveExportRegion } from '../engine/export/bounds';
import { renderExportToCanvas } from '../engine/export/raster';
import { readImageSurfaceStats } from '../engine/render/painter';
import type { VariableMap } from '../engine/document/variables';
import type { NodeId } from '../engine/scene/ids';
import type { NodeMap } from '../engine/scene/scene';

/**
 * Start Center thumbnails: a small JPEG snapshot of the document, captured at
 * save time through the exact same painter the editor and the exporter use,
 * so the card shows what the user actually saw.
 *
 * Capture is a background courtesy — it must never delay a Save or throw:
 * every failure path resolves `null` and the card falls back to its
 * placeholder. The pixel budget stays tiny (≤ 640 px wide) so both the
 * render and the ~30 KB JPEG are invisible next to a save.
 *
 * v52.20: the capture renders with the editor's PROGRESSIVE image contract
 * and then WAITS for decodes to land. The previous loop re-rendered five
 * times but read its `assetChanged` flag synchronously after each render —
 * real image decodes resolve asynchronously, so the flag was always false,
 * the loop exited on the first pass, and a save right after opening (or
 * after the byte budget evicted the full-res inventory) captured a card with
 * one of six images. Two changes make the card truthful:
 *
 *  1. `progressiveImageSurfaces: true` — at card scale every image draws
 *     from its 256px thumb or a placeholder; big full-res textures are never
 *     demanded at all, so the capture no longer fires a 6-wide decode
 *     stampede of every document image on every save (that stampede is also
 *     what pushed decodes into transient OOM failures).
 *  2. The loop now polls the painter's per-pass placeholder counter
 *     (`lastPassImagePlaceholders`) between renders with a REAL delay, so
 *     async decodes — the whole point — actually get to land before encode.
 */

const THUMBNAIL_WIDTH = 640;
const THUMBNAIL_MIME = 'image/jpeg';
const THUMBNAIL_QUALITY = 0.8;
/** Between settle re-renders: long enough for a 256px thumb decode to land. */
const SETTLE_POLL_MS = 150;
/** Upper bound ≈ 24 × 150 ms ≈ 3.6 s of background waiting, then encode. */
const SETTLE_ATTEMPT_LIMIT = 24;

/**
 * v52.20 test hook: overrides the settle timing (null restores the defaults).
 * Suites shrink the deadline so the "placeholders never drain" path asserts
 * instantly instead of waiting out the real 3.6 s budget.
 */
let settlePollOverrideMs: number | null = null;
let settleAttemptsOverride: number | null = null;

export function setThumbnailSettleTimingForTests(
  pollMs: number | null,
  attempts: number | null,
): void {
  settlePollOverrideMs = pollMs;
  settleAttemptsOverride = attempts;
}

function settlePollMs(): number {
  return settlePollOverrideMs ?? SETTLE_POLL_MS;
}

function settleAttemptLimit(): number {
  return settleAttemptsOverride ?? SETTLE_ATTEMPT_LIMIT;
}

export interface ThumbnailSource {
  readonly nodes: NodeMap;
  readonly rootId: NodeId;
  readonly artboards: readonly NodeId[];
  readonly variables?: VariableMap;
  readonly resolveImageSource?: ((assetId: string) => string | null) | undefined;
}

/**
 * Picks the Recent record a save belongs to: the file name the shell saved
 * under, newest record first. The bridge returns the full updated list, and
 * the record id is the thumbnail key the Start Center reads back.
 */
export function findRecentRecordId(
  records: readonly {
    readonly recordId: string;
    readonly fileName: string;
    readonly lastOpenedAt?: number;
  }[],
  fileName: string,
): string | null {
  let best: { readonly recordId: string; readonly lastOpenedAt: number } | null = null;
  for (const record of records) {
    if (record.fileName !== fileName) continue;
    const opened = 'lastOpenedAt' in record ? Number(record.lastOpenedAt) : 0;
    const stamp = Number.isFinite(opened) ? opened : 0;
    if (best === null || stamp >= best.lastOpenedAt) {
      best = { recordId: record.recordId, lastOpenedAt: stamp };
    }
  }
  return best?.recordId ?? null;
}

function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Blob | null> {
  if (typeof canvas.toBlob !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (blob === null) {
            resolve(null);
            return;
          }
          resolve(blob.type === THUMBNAIL_MIME ? blob : new Blob([blob], { type: THUMBNAIL_MIME }));
        },
        THUMBNAIL_MIME,
        THUMBNAIL_QUALITY,
      );
    } catch {
      resolve(null);
    }
  });
}

function settleDelay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') {
      resolve();
      return;
    }
    window.setTimeout(resolve, ms);
  });
}

/** Renders the whole-document region at thumbnail scale; `null` when impossible. */
export async function captureProjectThumbnail(source: ThumbnailSource): Promise<Blob | null> {
  if (typeof document === 'undefined') return null;
  let region;
  try {
    region = resolveExportRegion(
      { nodes: source.nodes, rootId: source.rootId, artboards: source.artboards, selection: [] },
      'all-artboards',
    );
  } catch (error) {
    // An empty document has no artboards to frame — a legitimate no-thumb.
    if (error instanceof ExportRegionError) return null;
    throw error;
  }
  const scale = Math.min(1, THUMBNAIL_WIDTH / Math.max(1, region.bounds.width));
  // Render → wait for the pass's image placeholders to drain → re-render.
  // The last attempt encodes whatever is on the canvas (a thumb that never
  // decodes must not hold the capture forever — the card is regenerable).
  const attempts = settleAttemptLimit();
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const canvas = renderExportToCanvas({
      nodes: source.nodes,
      rootId: source.rootId,
      region,
      scale,
      transparent: false,
      background: '#ffffff',
      variables: source.variables,
      resolveImageSource: source.resolveImageSource,
      progressiveImageSurfaces: true,
    });
    if (canvas === null) return null;
    const pending = readImageSurfaceStats().lastPassImagePlaceholders;
    if (pending === 0 || attempt === attempts - 1) {
      try {
        return await canvasToJpeg(canvas);
      } finally {
        try {
          canvas.width = 0;
          canvas.height = 0;
        } catch {
          /* ignore stub canvas */
        }
      }
    }
    try {
      canvas.width = 0;
      canvas.height = 0;
    } catch {
      /* ignore stub canvas */
    }
    await settleDelay(settlePollMs());
  }
  return null;
}
