import { Channel, invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../../shell/native-project-file';
import { readEcoBotApiBase } from './apiBase';

export interface NativeHttpRequestPayload {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly timeoutMs?: number;
}

export interface NativeHttpTextResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

type NativeHttpStreamEvent =
  | {
      readonly kind: 'headers';
      readonly status: number;
      readonly ok: boolean;
      readonly headers: Readonly<Record<string, string>>;
    }
  | { readonly kind: 'chunk'; readonly text: string }
  | { readonly kind: 'done' }
  | { readonly kind: 'error'; readonly message: string };

export interface DirectHttpTransport {
  request(
    payload: NativeHttpRequestPayload,
    signal?: AbortSignal,
  ): Promise<NativeHttpTextResponse>;
  stream(
    payload: NativeHttpRequestPayload,
    signal?: AbortSignal,
  ): Promise<{
    readonly status: number;
    readonly ok: boolean;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: ReadableStream<Uint8Array>;
  }>;
}

/**
 * Returns true in the packaged Tauri desktop app when no explicit external
 * proxy server override (`VITE_ECOBOT_API_BASE` / `localStorage`) is set.
 */
export function shouldUseDirectDesktopEcoBot(): boolean {
  return isTauriRuntime() && readEcoBotApiBase().length === 0;
}

export async function nativeHttpRequest(
  payload: NativeHttpRequestPayload,
  signal?: AbortSignal,
): Promise<NativeHttpTextResponse> {
  if (signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }

  let abortListener: (() => void) | undefined;
  const abortPromise =
    signal !== undefined
      ? new Promise<never>((_, reject) => {
          abortListener = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
          signal.addEventListener('abort', abortListener, { once: true });
        })
      : null;

  try {
    const reqPromise = invoke<NativeHttpTextResponse>('native_http_request', {
      request: {
        url: payload.url,
        method: payload.method,
        headers: payload.headers ?? {},
        ...(payload.body !== undefined ? { body: payload.body } : {}),
        ...(payload.timeoutMs !== undefined ? { timeoutMs: payload.timeoutMs } : {}),
      },
    });
    return abortPromise !== null ? await Promise.race([reqPromise, abortPromise]) : await reqPromise;
  } finally {
    if (signal !== undefined && abortListener !== undefined) {
      signal.removeEventListener('abort', abortListener);
    }
  }
}

export async function nativeHttpStream(
  payload: NativeHttpRequestPayload,
  signal?: AbortSignal,
): Promise<{
  readonly status: number;
  readonly ok: boolean;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: ReadableStream<Uint8Array>;
}> {
  if (signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }

  const encoder = new TextEncoder();
  let requestId: string | null = null;
  let closed = false;
  let abortSent = false;
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;

  const abortNativeStream = () => {
    if (abortSent) return;
    abortSent = true;
    if (requestId !== null) {
      void invoke('native_http_stream_abort', { requestId }).catch(() => {});
    }
  };

  let resolveHeaders!: (meta: {
    status: number;
    ok: boolean;
    headers: Readonly<Record<string, string>>;
  }) => void;
  let rejectHeaders!: (err: Error) => void;
  let headersSettled = false;

  const headersPromise = new Promise<{
    status: number;
    ok: boolean;
    headers: Readonly<Record<string, string>>;
  }>((resolve, reject) => {
    resolveHeaders = resolve;
    rejectHeaders = reject;
  });

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
    },
    cancel() {
      closed = true;
      abortNativeStream();
    },
  });

  const cleanupSignal = () => {
    if (signal !== undefined) {
      signal.removeEventListener('abort', onAbort);
    }
  };

  const onAbort = () => {
    closed = true;
    abortNativeStream();
    if (!headersSettled) {
      headersSettled = true;
      rejectHeaders(new DOMException('The operation was aborted.', 'AbortError'));
    } else {
      try {
        streamController?.error(new DOMException('The operation was aborted.', 'AbortError'));
      } catch {
        // Already closed/errored.
      }
    }
    cleanupSignal();
  };

  if (signal !== undefined) {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  const channel = new Channel<NativeHttpStreamEvent>((event) => {
    if (event.kind === 'headers') {
      if (!headersSettled) {
        headersSettled = true;
        resolveHeaders({ status: event.status, ok: event.ok, headers: event.headers });
      }
      return;
    }

    if (event.kind === 'chunk') {
      if (!closed && event.text.length > 0) {
        try {
          streamController?.enqueue(encoder.encode(event.text));
        } catch {
          closed = true;
          abortNativeStream();
        }
      }
      return;
    }

    if (event.kind === 'done') {
      cleanupSignal();
      if (!headersSettled) {
        headersSettled = true;
        rejectHeaders(new Error('Stream ended before HTTP headers arrived.'));
      }
      if (!closed) {
        closed = true;
        try {
          streamController?.close();
        } catch {
          // Already closed.
        }
      }
      return;
    }

    cleanupSignal();
    const err = new Error(event.message || 'Native HTTP stream failed.');
    if (!headersSettled) {
      headersSettled = true;
      rejectHeaders(err);
    } else if (!closed) {
      closed = true;
      try {
        streamController?.error(err);
      } catch {
        // Already closed/errored.
      }
    }
  });

  try {
    requestId = await invoke<string>('native_http_stream_start', {
      request: {
        url: payload.url,
        method: payload.method,
        headers: payload.headers ?? {},
        ...(payload.body !== undefined ? { body: payload.body } : {}),
      },
      onEvent: channel,
    });
    if (signal?.aborted) {
      abortNativeStream();
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
  } catch (err) {
    cleanupSignal();
    if (!headersSettled) {
      headersSettled = true;
      rejectHeaders(err instanceof Error ? err : new Error(String(err)));
    }
    throw err;
  }

  const meta = await headersPromise;
  return {
    status: meta.status,
    ok: meta.ok,
    headers: meta.headers,
    body,
  };
}

export const tauriDirectHttpTransport: DirectHttpTransport = {
  request: nativeHttpRequest,
  stream: nativeHttpStream,
};
