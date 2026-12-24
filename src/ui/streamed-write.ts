import type { StudioContainerWrite } from '../engine';
import { blobToBytes } from './editor-session';

/**
 * v52.18 — the streamed (chunked) native save.
 *
 * The previous native Save flattened the whole container into ONE
 * `Uint8Array` and shipped it as a single raw IPC body. With ~600 imported
 * images that meant a ~1 GB archive living simultaneously in the JS heap AND
 * in the WebView IPC request, on top of the renderer's existing texture
 * budget — the measured end state was an OOM-killed renderer: a black window
 * whose Close button no longer responds.
 *
 * `streamWriteSegments` walks the SAME segment payload the browser path
 * streams to `FileSystemWritableFileStream` (each asset Blob decodes one at a
 * time, never the whole archive) and pushes it through a chunked bridge
 * instead: begin → bounded chunks → commit. Peak JS memory during a save is
 * one segment plus one chunk; the Rust side assembles the temp file and only
 * the commit performs the flush + atomic replace.
 */
export interface StreamWriteProgress {
  readonly bytesDone: number;
  readonly bytesTotal: number;
}

/**
 * The four native primitives a streamed save needs. `R` is the commit
 * result (the native bridge resolves its saved-project result).
 */
export interface StreamedWriteBridge<R> {
  /** Opens the session; resolves with the session id. */
  begin(finalSize: number): Promise<string>;
  /** Ships one bounded chunk of bytes. */
  writeChunk(sessionId: string, bytes: Uint8Array): Promise<void>;
  /** Verifies the byte count and lands the file atomically. */
  commit(sessionId: string, finalSize: number): Promise<R>;
  /** Best-effort cleanup of a broken stream's temp file. */
  abort(sessionId: string): Promise<void>;
}

/**
 * Upper bound for one IPC body. Eight megabytes keeps every invoke cheap on
 * the WebView bridge while a ~1 GB archive needs only ~125 round trips —
 * each await also yields to the event loop, so the saving overlay keeps
 * animating (and reporting real progress) throughout the write.
 */
export const STREAMED_WRITE_CHUNK_BYTES = 8 * 1024 * 1024;

/** Tuning + test knob for the per-invoke byte ceiling. */
export interface StreamWriteOptions {
  readonly onProgress?: (progress: StreamWriteProgress) => void;
  /** Defaults to STREAMED_WRITE_CHUNK_BYTES; tests inject small ceilings. */
  readonly chunkBytes?: number;
}

/**
 * Streams a container write through the bridge in bounded chunks. Progress
 * is reported after every segment — the same per-asset granularity the
 * browser save path reports. Any failure aborts the session (so Rust can
 * delete the temp sibling) and rethrows the original error.
 */
export async function streamWriteSegments<R>(
  write: StudioContainerWrite,
  bridge: StreamedWriteBridge<R>,
  options: StreamWriteOptions = {},
): Promise<R> {
  const chunkBytes = options.chunkBytes ?? STREAMED_WRITE_CHUNK_BYTES;
  if (chunkBytes <= 0) throw new Error('streamed write chunk size must be positive');
  const { onProgress } = options;
  const sessionId = await bridge.begin(write.byteLength);
  let bytesDone = 0;
  try {
    for (const segment of write.segments) {
      // One segment at a time in the JS heap — an asset Blob decodes to its
      // own bytes and the previous segment's buffer is collectable.
      const bytes = segment instanceof Blob ? await blobToBytes(segment) : segment;
      if (bytes.byteLength <= chunkBytes) {
        if (bytes.byteLength > 0) {
          const standalone =
            bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
              ? bytes
              : bytes.slice();
          await bridge.writeChunk(sessionId, standalone);
        }
      } else {
        for (let offset = 0; offset < bytes.byteLength; offset += chunkBytes) {
          const end = Math.min(offset + chunkBytes, bytes.byteLength);
          // An exact-size copy, never a subarray view: each chunk leaves as
          // the whole of its own buffer (byteOffset 0), immune to IPC body
          // serialization edge cases around views. Only oversized segments —
          // rare — pay for the copy.
          await bridge.writeChunk(sessionId, bytes.slice(offset, end));
        }
      }
      bytesDone += segment instanceof Blob ? segment.size : segment.byteLength;
      onProgress?.({ bytesDone, bytesTotal: write.byteLength });
    }
    return await bridge.commit(sessionId, write.byteLength);
  } catch (error) {
    try {
      await bridge.abort(sessionId);
    } catch {
      // Preserve the original error; abort is best-effort cleanup.
    }
    throw error;
  }
}
