/**
 * Dedicated Web Worker for local neural background removal (@imgly/background-removal).
 * Running ONNX/WASM inference here keeps the main editor thread at 60 FPS with zero UI freeze,
 * and allows instant cancellation via worker.terminate().
 */

import { installSmartBgOfflineFetchCache } from './smart-bg-cache';

interface SmartBgWorkerRequest {
  readonly id: number;
  readonly blob: Blob;
}

type SmartBgWorkerResponse =
  | { readonly id: number; readonly type: 'progress'; readonly phase: 'loading' | 'processing'; readonly percent: number }
  | { readonly id: number; readonly type: 'done'; readonly maskBlob: Blob }
  | { readonly id: number; readonly type: 'error'; readonly message: string };

self.onmessage = async (event: MessageEvent<SmartBgWorkerRequest>) => {
  const { id, blob } = event.data;
  const post = (msg: SmartBgWorkerResponse) => {
    (self as unknown as { postMessage: (m: SmartBgWorkerResponse) => void }).postMessage(msg);
  };

  const restoreFetch = installSmartBgOfflineFetchCache();
  try {
    post({ id, type: 'progress', phase: 'loading', percent: 6 });
    const mod = await import('@imgly/background-removal');
    const removeBackground = mod.removeBackground ?? mod.default;
    if (typeof removeBackground !== 'function') {
      throw new Error('Smart background removal engine could not be initialized.');
    }

    const maskBlob = await removeBackground(blob, {
      model: 'isnet_fp16',
      output: {
        format: 'image/png',
        quality: 1,
      },
      progress: (key: string, current: number, total: number) => {
        const ratio = total > 0 ? Math.min(1, Math.max(0, current / total)) : 0;
        const lower = key.toLowerCase();
        const isCompute = lower.includes('compute') || lower.includes('infer');
        post({
          id,
          type: 'progress',
          phase: isCompute ? 'processing' : 'loading',
          percent: Math.max(isCompute ? 12 : 6, Math.round(ratio * 100)),
        });
      },
    });

    post({ id, type: 'done', maskBlob });
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message || err.name
        : typeof err === 'string' && err.trim().length > 0
          ? err.trim()
          : 'Smart background removal failed.';
    post({
      id,
      type: 'error',
      message,
    });
  } finally {
    restoreFetch();
  }
};
