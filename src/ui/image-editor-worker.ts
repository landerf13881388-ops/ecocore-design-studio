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

self.onmessage = async (event: MessageEvent<ImageEditorWorkerRequest>) => {
  const req = event.data;
  if (req.kind !== 'render-blob') return;

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(req.sourceBlob);
    const oriented = computeOrientedDimensions(bitmap.width, bitmap.height, req.state.rotate);
    const crop = clampNormalizedRect(req.state.crop, 0.005);
    const out = computeOutputDimensions(bitmap.width, bitmap.height, req.state.rotate, crop);

    // Step 1: draw oriented + straightened image onto an intermediate OffscreenCanvas
    const orientedCanvas = new OffscreenCanvas(oriented.width, oriented.height);
    const octx = orientedCanvas.getContext('2d');
    if (octx === null) throw new Error('2D context unavailable in worker');

    octx.translate(oriented.width / 2, oriented.height / 2);
    if (req.state.rotate !== 0) {
      octx.rotate((req.state.rotate * Math.PI) / 180);
    }
    if (Math.abs(req.state.straighten) > 0.01) {
      // Scale slightly so straightened corners stay filled with no empty wedges
      const rad = (req.state.straighten * Math.PI) / 180;
      const absSin = Math.abs(Math.sin(rad));
      const absCos = Math.abs(Math.cos(rad));
      const baseW = req.state.rotate === 90 || req.state.rotate === 270 ? bitmap.height : bitmap.width;
      const baseH = req.state.rotate === 90 || req.state.rotate === 270 ? bitmap.width : bitmap.height;
      const fillScale = Math.max(
        (baseW * absCos + baseH * absSin) / baseW,
        (baseW * absSin + baseH * absCos) / baseH,
      );
      octx.rotate(rad);
      octx.scale(fillScale, fillScale);
    }
    octx.scale(req.state.flipH ? -1 : 1, req.state.flipV ? -1 : 1);
    octx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);

    // Step 2: crop to final output OffscreenCanvas
    const outCanvas = new OffscreenCanvas(out.width, out.height);
    const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
    if (ctx === null) throw new Error('Output 2D context unavailable in worker');
    const sx = Math.round(crop.x * oriented.width);
    const sy = Math.round(crop.y * oriented.height);
    const sw = Math.max(1, Math.round(crop.width * oriented.width));
    const sh = Math.max(1, Math.round(crop.height * oriented.height));
    ctx.drawImage(orientedCanvas, sx, sy, sw, sh, 0, 0, out.width, out.height);

    // Release intermediate canvas eagerly
    orientedCanvas.width = 0;
    orientedCanvas.height = 0;

    // Step 3: apply full-resolution pixel adjustments, filters, and cutouts
    const imgData = ctx.getImageData(0, 0, out.width, out.height);
    applyPixelEdits(imgData.data, out.width, out.height, req.state, { applyCutouts: true });
    ctx.putImageData(imgData, 0, 0);

    const blob = await outCanvas.convertToBlob({
      type: req.mime,
      quality: req.quality,
    });
    outCanvas.width = 0;
    outCanvas.height = 0;

    const reply: ImageEditorWorkerResponse = {
      id: req.id,
      ok: true,
      blob,
      width: out.width,
      height: out.height,
    };
    self.postMessage(reply);
  } catch (err) {
    const reply: ImageEditorWorkerResponse = {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Worker render failed',
    };
    self.postMessage(reply);
  } finally {
    bitmap?.close();
  }
};
