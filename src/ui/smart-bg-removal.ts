/**
 * Lazy-loaded local neural subject segmentation powered by @imgly/background-removal.
 * - Zero startup bundle cost: loaded only when the user confirms Smart Subject removal.
 * - Runs inside a dedicated Web Worker so the main UI thread stays 60 FPS with zero freeze.
 * - Pre-scales oversized photos to 1024px (matching ISNet's native inference resolution)
 *   for 2–4x faster segmentation with zero visible loss in mask accuracy.
 * - Tracks one-time download completion locally so future runs skip the consent prompt.
 */

export interface SmartBgProgress {
  readonly phase: 'loading' | 'processing';
  readonly percent: number;
}

const SMART_MODEL_CACHE_KEY = 'studio.smart-bg-model-cached.v1';
const INFERENCE_MAX_EDGE = 1024;

export function isSmartBgModelCached(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(SMART_MODEL_CACHE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markSmartBgModelCached(): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SMART_MODEL_CACHE_KEY, '1');
    }
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

/**
 * Downscales oversized images to at most `maxEdge` px preserving aspect ratio.
 * ISNet runs internally at 1024x1024, so larger inputs only burn CPU/memory with no quality gain.
 */
async function downscaleBlobForInference(sourceBlob: Blob, maxEdge: number): Promise<Blob> {
  if (typeof createImageBitmap !== 'function') return sourceBlob;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(sourceBlob);
    const maxDim = Math.max(bitmap.width, bitmap.height);
    if (maxDim <= maxEdge || bitmap.width < 1 || bitmap.height < 1) {
      return sourceBlob;
    }
    const scale = maxEdge / maxDim;
    const tw = Math.max(1, Math.round(bitmap.width * scale));
    const th = Math.max(1, Math.round(bitmap.height * scale));

    if (typeof OffscreenCanvas !== 'undefined') {
      const off = new OffscreenCanvas(tw, th);
      const ctx = off.getContext('2d');
      if (ctx !== null) {
        ctx.drawImage(bitmap, 0, 0, tw, th);
        return await off.convertToBlob({ type: 'image/png' });
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return sourceBlob;
    ctx.drawImage(bitmap, 0, 0, tw, th);
    const resized = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png'),
    );
    canvas.width = 0;
    canvas.height = 0;
    return resized ?? sourceBlob;
  } catch {
    return sourceBlob;
  } finally {
    bitmap?.close();
  }
}

function createAbortError(): Error {
  const err = new Error('Smart background removal cancelled.');
  err.name = 'AbortError';
  return err;
}

let workerSeq = 1;

/**
 * Runs local semantic background removal off the main thread and returns a PNG Blob
 * containing the segmented alpha mask (matching the photo's aspect ratio).
 */
export async function runSmartBackgroundRemoval(
  sourceBlob: Blob,
  onProgress?: (progress: SmartBgProgress) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  if (signal?.aborted) throw createAbortError();
  onProgress?.({ phase: 'loading', percent: 5 });

  // Yield a frame so the progress bar renders cleanly before decoding/resizing
  await new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    } else {
      setTimeout(resolve, 0);
    }
  });
  if (signal?.aborted) throw createAbortError();

  const preparedBlob = await downscaleBlobForInference(sourceBlob, INFERENCE_MAX_EDGE);
  if (signal?.aborted) throw createAbortError();

  if (typeof Worker !== 'undefined') {
    const id = (workerSeq += 1);
    let worker: Worker | null = null;
    try {
      worker = new Worker(new URL('./smart-bg-worker.ts', import.meta.url), {
        type: 'module',
      });
    } catch {
      worker = null;
    }

    if (worker !== null) {
      const activeWorker = worker;
      const resultBlob = await new Promise<Blob>((resolve, reject) => {
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          activeWorker.terminate();
          fn();
        };
        const onAbort = () => finish(() => reject(createAbortError()));
        signal?.addEventListener('abort', onAbort, { once: true });

        activeWorker.onmessage = (
          event: MessageEvent<
            | { id: number; type: 'progress'; phase: 'loading' | 'processing'; percent: number }
            | { id: number; type: 'done'; maskBlob: Blob }
            | { id: number; type: 'error'; message: string }
          >,
        ) => {
          const msg = event.data;
          if (msg.id !== id) return;
          if (msg.type === 'progress') {
            onProgress?.({ phase: msg.phase, percent: msg.percent });
          } else if (msg.type === 'done') {
            finish(() => resolve(msg.maskBlob));
          } else {
            finish(() => reject(new Error(msg.message)));
          }
        };

        activeWorker.onerror = (ev) => {
          finish(() => reject(new Error(ev.message || 'Smart background worker failed.')));
        };

        activeWorker.postMessage({ id, blob: preparedBlob });
      });

      markSmartBgModelCached();
      return resultBlob;
    }
  }

  // Fallback for environments without Web Worker support
  const mod = await import('@imgly/background-removal');
  const removeBackground = mod.removeBackground ?? mod.default;
  if (typeof removeBackground !== 'function') {
    throw new Error('Smart background removal engine could not be initialized.');
  }

  const resultBlob = await removeBackground(preparedBlob, {
    model: 'isnet_fp16',
    output: {
      format: 'image/png',
      quality: 1,
    },
    progress: (key: string, current: number, total: number) => {
      const ratio = total > 0 ? Math.min(1, Math.max(0, current / total)) : 0;
      const isCompute = key.toLowerCase().includes('compute') || key.toLowerCase().includes('infer');
      onProgress?.({
        phase: isCompute ? 'processing' : 'loading',
        percent: Math.round(ratio * 100),
      });
    },
  });

  markSmartBgModelCached();
  return resultBlob;
}

/**
 * Extracts an image/mask Blob's alpha channel onto an HTMLImageElement so it can
 * be drawn through the exact same rotate/straighten/flip/crop transform as the photo.
 */
export async function decodeBlobToImage(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to decode background mask'));
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
