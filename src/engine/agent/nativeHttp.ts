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

interface TauriRuntimeGlobals {
  readonly __TAURI_INTERNALS__?: {
    readonly invoke?: unknown;
  };
}

let registeredTransport: DirectHttpTransport | null = null;

/** Registers the platform HTTP transport (called from src/shell/native-http.ts). */
export function registerDirectHttpTransport(transport: DirectHttpTransport): void {
  registeredTransport = transport;
}

export function getRegisteredDirectHttpTransport(): DirectHttpTransport {
  if (registeredTransport === null) {
    throw new Error('Native desktop HTTP transport is not initialized.');
  }
  return registeredTransport;
}

/**
 * Returns true in the packaged Tauri desktop app when no explicit external
 * proxy server override (`VITE_ECOBOT_API_BASE` / `localStorage`) is set.
 */
export function shouldUseDirectDesktopEcoBot(): boolean {
  const globals = globalThis as unknown as TauriRuntimeGlobals;
  return typeof globals.__TAURI_INTERNALS__?.invoke === 'function' && readEcoBotApiBase().length === 0;
}
