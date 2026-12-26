import {
  applyPixelEdits,
  clampNormalizedRect,
  computeOrientedDimensions,
  computeOutputDimensions,
  type ImageEditState,
} from '../engine/image/image-editor';

export interface ImageEditorWorkerRequest {
  readonly id: number;
  readonly kind: 'render-blob';
  readonly sourceBlob: Blob;
  readonly smartMaskBlob?: Blob | null;
  readonly state: ImageEditState;
  readonly mime: string;
  readonly quality: number;
}

export interface ImageEditorWorkerResponse {
  readonly id: number;
  readonly ok: boolean;
  readonly blob?: Blob;
  readonly width?: number;
  readonly height?: number;
  readonly error?: string;
}

function drawTransformedBitmap(
  bitmap: ImageBitmap,
  state: ImageEditState,
  oriented: { width: number; height: number },
  target: OffscreenCanvas,
): void {
  const ctx = target.getContext('2d');
  if (ctx === null) throw new Error('2D context unavailable in worker');
  ctx.clearRect(0, 0, oriented.width, oriented.height);
  ctx.save();
  ctx.translate(oriented.width / 2, oriented.height / 2);
  if (state.rotate !== 0) {
    ctx.rotate((state.rotate * Math.PI) / 180);
  }
  if (Math.abs(state.straighten) > 0.01) {
    const rad = (state.straighten * Math.PI) / 180;
    const absSin = Math.abs(Math.sin(rad));
    const absCos = Math.abs(Math.cos(rad));
    const baseW = state.rotate === 90 || state.rotate === 270 ? bitmap.height : bitmap.width;
    const baseH = state.rotate === 90 || state.rotate === 270 ? bitmap.width : bitmap.height;
    const fillScale = Math.max(
      (baseW * absCos + baseH * absSin) / baseW,
      (baseW * absSin + baseH * absCos) / baseH,
    );
    ctx.rotate(rad);
    ctx.scale(fillScale, fillScale);
  }
  ctx.scale(state.flipH ? -1 : 1, state.flipV ? -1 : 1);
  ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  ctx.restore();
}

self.onmessage = async (event: MessageEvent<ImageEditorWorkerRequest>) => {
  const req = event.data;
  if (req.kind !== 'render-blob') return;
  const post = (reply: ImageEditorWorkerResponse) => {
    (self as unknown as { postMessage: (m: ImageEditorWorkerResponse) => void }).postMessage(reply);
  };

  let bitmap: ImageBitmap | null = null;
  let maskBitmap: ImageBitmap | null = null;
  let orientedCanvas: OffscreenCanvas | null = null;
  let outCanvas: OffscreenCanvas | null = null;
  let maskOriented: OffscreenCanvas | null = null;
  let maskOut: OffscreenCanvas | null = null;
  try {
    bitmap = await createImageBitmap(req.sourceBlob);
    const oriented = computeOrientedDimensions(bitmap.width, bitmap.height, req.state.rotate);
    const crop = clampNormalizedRect(req.state.crop, 0.005);
    const out = computeOutputDimensions(bitmap.width, bitmap.height, req.state.rotate, crop);

    orientedCanvas = new OffscreenCanvas(oriented.width, oriented.height);
    drawTransformedBitmap(bitmap, req.state, oriented, orientedCanvas);

    outCanvas = new OffscreenCanvas(out.width, out.height);
    const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
    if (ctx === null) throw new Error('Output 2D context unavailable in worker');
    const sx = Math.round(crop.x * oriented.width);
    const sy = Math.round(crop.y * oriented.height);
    const sw = Math.max(1, Math.round(crop.width * oriented.width));
    const sh = Math.max(1, Math.round(crop.height * oriented.height));
    ctx.drawImage(orientedCanvas, sx, sy, sw, sh, 0, 0, out.width, out.height);

    // Optional external semantic alpha mask (Smart Subject segmentation), transformed identically.
    let externalBgAlpha: Uint8Array | undefined;
    if (
      req.smartMaskBlob != null &&
      req.state.bgRemoval?.enabled &&
      req.state.bgRemoval.engine === 'smart'
    ) {
      try {
        maskBitmap = await createImageBitmap(req.smartMaskBlob);
        maskOriented = new OffscreenCanvas(oriented.width, oriented.height);
        const mctx = maskOriented.getContext('2d');
        if (mctx !== null) {
          mctx.save();
          mctx.translate(oriented.width / 2, oriented.height / 2);
          if (req.state.rotate !== 0) mctx.rotate((req.state.rotate * Math.PI) / 180);
          if (Math.abs(req.state.straighten) > 0.01) {
            const rad = (req.state.straighten * Math.PI) / 180;
            const absSin = Math.abs(Math.sin(rad));
            const absCos = Math.abs(Math.cos(rad));
            const baseW = req.state.rotate === 90 || req.state.rotate === 270 ? bitmap.height : bitmap.width;
            const baseH = req.state.rotate === 90 || req.state.rotate === 270 ? bitmap.width : bitmap.height;
            const fillScale = Math.max(
              (baseW * absCos + baseH * absSin) / baseW,
              (baseW * absSin + baseH * absCos) / baseH,
            );
            mctx.rotate(rad);
            mctx.scale(fillScale, fillScale);
          }
          mctx.scale(req.state.flipH ? -1 : 1, req.state.flipV ? -1 : 1);
          mctx.drawImage(maskBitmap, -bitmap.width / 2, -bitmap.height / 2, bitmap.width, bitmap.height);
          mctx.restore();
        }
        maskOut = new OffscreenCanvas(out.width, out.height);
        const moctx = maskOut.getContext('2d', { willReadFrequently: true });
        if (moctx !== null) {
          moctx.drawImage(maskOriented, sx, sy, sw, sh, 0, 0, out.width, out.height);
          const maskData = moctx.getImageData(0, 0, out.width, out.height).data;
          externalBgAlpha = new Uint8Array(out.width * out.height);
          for (let p = 0; p < externalBgAlpha.length; p += 1) {
            externalBgAlpha[p] = maskData[p * 4 + 3]!;
          }
        }
      } catch {
        // Leave externalBgAlpha undefined if mask decoding fails so export falls back cleanly.
      }
    }

    orientedCanvas.width = 0;
    orientedCanvas.height = 0;
    orientedCanvas = null;

    const imgData = ctx.getImageData(0, 0, out.width, out.height);
    applyPixelEdits(
      imgData.data,
      out.width,
      out.height,
      req.state,
      externalBgAlpha !== undefined
        ? { applyCutouts: true, externalBgAlpha }
        : { applyCutouts: true },
    );
    ctx.putImageData(imgData, 0, 0);

    const blob = await outCanvas.convertToBlob({
      type: req.mime,
      quality: req.quality,
    });
    if (blob.size === 0) {
      throw new Error('Encoded image output was empty');
    }

    post({
      id: req.id,
      ok: true,
      blob,
      width: out.width,
      height: out.height,
    });
  } catch (err) {
    post({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Worker render failed',
    });
  } finally {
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
    bitmap?.close();
    maskBitmap?.close();
  }
};
