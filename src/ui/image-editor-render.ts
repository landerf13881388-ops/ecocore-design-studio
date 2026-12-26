import {
  applyPixelEdits,
  clampNormalizedRect,
  computeOrientedDimensions,
  computeOutputDimensions,
  type ImageEditState,
  type ImageFilterId,
  DEFAULT_IMAGE_EDIT_STATE,
} from '../engine/image/image-editor';
import type { ImageEditorWorkerRequest, ImageEditorWorkerResponse } from './image-editor-worker';

export interface RenderedImageResult {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
}

/**
 * Draws the oriented, straightened, and flipped image onto `targetCanvas`.
 * Used for both fast live proxy previews and main-thread fallback exports.
 */
export function drawOrientedImage(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  state: Pick<ImageEditState, 'rotate' | 'straighten' | 'flipH' | 'flipV'>,
  targetCanvas: HTMLCanvasElement,
): { width: number; height: number } {
  const oriented = computeOrientedDimensions(srcWidth, srcHeight, state.rotate);
  if (targetCanvas.width !== oriented.width) targetCanvas.width = oriented.width;
  if (targetCanvas.height !== oriented.height) targetCanvas.height = oriented.height;
  const ctx = targetCanvas.getContext('2d');
  if (ctx === null) return oriented;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, oriented.width, oriented.height);
  ctx.translate(oriented.width / 2, oriented.height / 2);

  if (state.rotate !== 0) {
    ctx.rotate((state.rotate * Math.PI) / 180);
  }
  if (Math.abs(state.straighten) > 0.01) {
    const rad = (state.straighten * Math.PI) / 180;
    const absSin = Math.abs(Math.sin(rad));
    const absCos = Math.abs(Math.cos(rad));
    const baseW = state.rotate === 90 || state.rotate === 270 ? srcHeight : srcWidth;
    const baseH = state.rotate === 90 || state.rotate === 270 ? srcWidth : srcHeight;
    const fillScale = Math.max(
      (baseW * absCos + baseH * absSin) / baseW,
      (baseW * absSin + baseH * absCos) / baseH,
    );
    ctx.rotate(rad);
    ctx.scale(fillScale, fillScale);
  }
  ctx.scale(state.flipH ? -1 : 1, state.flipV ? -1 : 1);
  ctx.drawImage(source, -srcWidth / 2, -srcHeight / 2, srcWidth, srcHeight);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return oriented;
}

/**
 * Generates a small filter thumbnail data URL from the proxy image so switching
 * filter cards is instant and visually accurate.
 */
export function renderFilterThumbnail(
  proxyCanvas: HTMLCanvasElement,
  filterId: ImageFilterId,
  thumbSize = 72,
): string {
  const srcW = proxyCanvas.width;
  const srcH = proxyCanvas.height;
  if (srcW < 1 || srcH < 1) return '';
  const scale = Math.min(thumbSize / srcW, thumbSize / srcH, 1);
  const tw = Math.max(1, Math.round(srcW * scale));
  const th = Math.max(1, Math.round(srcH * scale));
  const c = document.createElement('canvas');
  c.width = tw;
  c.height = th;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (ctx === null) return '';
  ctx.drawImage(proxyCanvas, 0, 0, tw, th);
  if (filterId !== 'none') {
    const imgData = ctx.getImageData(0, 0, tw, th);
    applyPixelEdits(
      imgData.data,
      tw,
      th,
      { ...DEFAULT_IMAGE_EDIT_STATE, filterId, filterIntensity: 100 },
      { applyCutouts: false },
    );
    ctx.putImageData(imgData, 0, 0);
  }
  const url = c.toDataURL('image/jpeg', 0.8);
  c.width = 0;
  c.height = 0;
  return url;
}

/**
 * Renders the full-resolution edited image on a main-thread fallback canvas
 * when Web Worker or OffscreenCanvas is unavailable.
 */
async function renderBlobMainThread(
  sourceBlob: Blob,
  state: ImageEditState,
  mime: string,
  quality: number,
  smartMaskBlob?: Blob | null,
): Promise<RenderedImageResult> {
  const url = URL.createObjectURL(sourceBlob);
  let orientedCanvas: HTMLCanvasElement | null = null;
  let outCanvas: HTMLCanvasElement | null = null;
  let maskOriented: HTMLCanvasElement | null = null;
  let maskOut: HTMLCanvasElement | null = null;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode source image'));
      el.src = url;
    });
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    orientedCanvas = document.createElement('canvas');
    const oriented = drawOrientedImage(img, srcW, srcH, state, orientedCanvas);

    const crop = clampNormalizedRect(state.crop, 0.005);
    const out = computeOutputDimensions(srcW, srcH, state.rotate, crop);
    outCanvas = document.createElement('canvas');
    outCanvas.width = out.width;
    outCanvas.height = out.height;
    const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
    if (ctx === null) throw new Error('Canvas 2D context unavailable');

    const sx = Math.round(crop.x * oriented.width);
    const sy = Math.round(crop.y * oriented.height);
    const sw = Math.max(1, Math.round(crop.width * oriented.width));
    const sh = Math.max(1, Math.round(crop.height * oriented.height));
    ctx.drawImage(orientedCanvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
    orientedCanvas.width = 0;
    orientedCanvas.height = 0;
    orientedCanvas = null;

    let externalBgAlpha: Uint8Array | undefined;
    if (
      smartMaskBlob != null &&
      state.bgRemoval?.enabled &&
      state.bgRemoval.engine === 'smart'
    ) {
      const mUrl = URL.createObjectURL(smartMaskBlob);
      try {
        const maskImg = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Failed to decode mask image'));
          el.src = mUrl;
        });
        maskOriented = document.createElement('canvas');
        drawOrientedImage(maskImg, maskImg.naturalWidth || srcW, maskImg.naturalHeight || srcH, state, maskOriented);
        maskOut = document.createElement('canvas');
        maskOut.width = out.width;
        maskOut.height = out.height;
        const mctx = maskOut.getContext('2d', { willReadFrequently: true });
        if (mctx !== null) {
          mctx.drawImage(
            maskOriented,
            Math.round(crop.x * maskOriented.width),
            Math.round(crop.y * maskOriented.height),
            Math.max(1, Math.round(crop.width * maskOriented.width)),
            Math.max(1, Math.round(crop.height * maskOriented.height)),
            0,
            0,
            out.width,
            out.height,
          );
          const mData = mctx.getImageData(0, 0, out.width, out.height).data;
          externalBgAlpha = new Uint8Array(out.width * out.height);
          for (let p = 0; p < externalBgAlpha.length; p += 1) {
            externalBgAlpha[p] = mData[p * 4 + 3]!;
          }
        }
      } catch {
        // Proceed without externalBgAlpha if mask decode fails.
      } finally {
        URL.revokeObjectURL(mUrl);
        if (maskOriented !== null) {
          maskOriented.width = 0;
          maskOriented.height = 0;
          maskOriented = null;
        }
        if (maskOut !== null) {
          maskOut.width = 0;
          maskOut.height = 0;
          maskOut = null;
        }
      }
    }

    const imgData = ctx.getImageData(0, 0, out.width, out.height);
    applyPixelEdits(
      imgData.data,
      out.width,
      out.height,
      state,
      externalBgAlpha !== undefined
        ? { applyCutouts: true, externalBgAlpha }
        : { applyCutouts: true },
    );
    ctx.putImageData(imgData, 0, 0);

    const targetCanvas = outCanvas;
    const blob = await new Promise<Blob>((resolve, reject) => {
      targetCanvas.toBlob(
        (result) => {
          if (result !== null && result.size > 0) resolve(result);
          else reject(new Error('Failed to encode edited image'));
        },
        mime,
        quality,
      );
    });
    return { blob, width: out.width, height: out.height };
  } finally {
    URL.revokeObjectURL(url);
    if (orientedCanvas !== null) {
      orientedCanvas.width = 0;
      orientedCanvas.height = 0;
    }
    if (maskOriented !== null) {
      maskOriented.width = 0;
      maskOriented.height = 0;
    }
    if (maskOut !== null) {
      maskOut.width = 0;
      maskOut.height = 0;
    }
    if (outCanvas !== null) {
      outCanvas.width = 0;
      outCanvas.height = 0;
    }
  }
}

const RENDER_WORKER_TIMEOUT_MS = 12_000;

function createRenderAbortError(): Error {
  const err = new Error('Image render cancelled.');
  err.name = 'AbortError';
  return err;
}

/**
 * Renders the final edited image at full resolution using an off-main-thread
 * Web Worker + OffscreenCanvas when supported, with timeout & automatic fallback.
 * The worker is created on demand and terminated right after rendering so it
 * holds zero idle memory.
 */
export async function renderEditedImageBlob(
  sourceBlob: Blob,
  state: ImageEditState,
  mime: string,
  quality = 0.92,
  smartMaskBlob?: Blob | null,
  signal?: AbortSignal,
): Promise<RenderedImageResult> {
  if (signal?.aborted) throw createRenderAbortError();

  const canUseWorker =
    typeof Worker === 'function' &&
    typeof OffscreenCanvas === 'function' &&
    typeof createImageBitmap === 'function';

  if (!canUseWorker) {
    return renderBlobMainThread(sourceBlob, state, mime, quality, smartMaskBlob);
  }

  let worker: Worker | null = null;
  try {
    worker = new Worker(new URL('./image-editor-worker.ts', import.meta.url), {
      type: 'module',
    });
  } catch {
    return renderBlobMainThread(sourceBlob, state, mime, quality, smartMaskBlob);
  }

  return new Promise<RenderedImageResult>((resolve, reject) => {
    const reqId = 1;
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      signal?.removeEventListener('abort', onAbort);
      if (worker !== null) {
        worker.onmessage = null;
        worker.onerror = null;
        worker.terminate();
        worker = null;
      }
    };

    const fallback = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (signal?.aborted) {
        reject(createRenderAbortError());
        return;
      }
      void renderBlobMainThread(sourceBlob, state, mime, quality, smartMaskBlob).then(
        resolve,
        reject,
      );
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(createRenderAbortError());
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    timeoutId = setTimeout(fallback, RENDER_WORKER_TIMEOUT_MS);

    worker!.onmessage = (event: MessageEvent<ImageEditorWorkerResponse>) => {
      if (settled || event.data.id !== reqId) return;
      if (event.data.ok && event.data.blob !== undefined && event.data.blob.size > 0) {
        settled = true;
        cleanup();
        resolve({
          blob: event.data.blob,
          width: event.data.width ?? 1,
          height: event.data.height ?? 1,
        });
      } else {
        fallback();
      }
    };
    worker!.onerror = fallback;

    const message: ImageEditorWorkerRequest = {
      id: reqId,
      kind: 'render-blob',
      sourceBlob,
      smartMaskBlob: smartMaskBlob ?? null,
      state,
      mime,
      quality,
    };
    try {
      worker!.postMessage(message);
    } catch {
      fallback();
    }
  });
}
