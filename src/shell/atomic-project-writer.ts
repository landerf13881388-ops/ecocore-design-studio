/**
 * Native/Shell boundary for project-container writes.
 *
 * This module deliberately contains no browser APIs. A native adapter must
 * create a temporary sibling of the target, write and flush the complete
 * payload, close it, and atomically replace the target. Browser downloads do
 * not use this contract and must not claim atomic filesystem replacement.
 */

export interface NativeTempProjectFile {
  /** Absolute or adapter-relative path selected by the native filesystem. */
  readonly path: string;
  write(bytes: Uint8Array): Promise<void>;
  /** Flushes buffered bytes before the file is closed and replaced. */
  flush(): Promise<void>;
  close(): Promise<void>;
  /** Best-effort cancellation for an open temporary file. */
  abort?: () => Promise<void>;
}

export interface NativeAtomicProjectFileSystem {
  /** Must create the temporary file beside `targetPath` on the same volume. */
  createTempSibling(targetPath: string): Promise<NativeTempProjectFile>;
  /** Must atomically replace `targetPath` with the already-closed temp file. */
  replaceAtomically(tempPath: string, targetPath: string): Promise<void>;
  /** Best-effort cleanup after a failed write or replacement. */
  remove(path: string): Promise<void>;
}

export type NativeProjectPayload = Blob | ArrayBuffer | Uint8Array;

async function payloadBytes(payload: NativeProjectPayload): Promise<Uint8Array> {
  if (payload instanceof Uint8Array) return new Uint8Array(payload);
  if (payload instanceof ArrayBuffer) return new Uint8Array(payload.slice(0));
  return new Uint8Array(await payload.arrayBuffer());
}

async function cleanupFailedWrite(
  file: NativeTempProjectFile,
  fileSystem: NativeAtomicProjectFileSystem,
  closeStarted: boolean,
  closed: boolean,
): Promise<void> {
  // A successfully closed temp file only needs path cleanup after a failed
  // replacement. Cleanup failures must never replace the original error.
  if (!closed) {
    // Prefer the adapter's cancellation primitive. If it does not have one,
    // close an operation that never reached close() so the native handle does
    // not leak.
    if (file.abort !== undefined) {
      try {
        await file.abort();
      } catch {
        if (!closeStarted) {
          try {
            await file.close();
          } catch {
            // Best effort only; the original failure remains authoritative.
          }
        }
      }
    } else if (!closeStarted) {
      try {
        await file.close();
      } catch {
        // Best effort only; the original failure remains authoritative.
      }
    }
  }

  try {
    await fileSystem.remove(file.path);
  } catch {
    // Best effort only; do not hide the write/flush/close/replace error.
  }
}

/**
 * Writes one complete project payload using native atomic replacement.
 *
 * No caller-visible saved state is changed here. The optional callback is
 * invoked only after `replaceAtomically()` resolves, so a shell can pass
 * `store.markContainerSaved` without ever marking a failed write as saved.
 */
export async function saveProjectContainerAtomically(
  payload: NativeProjectPayload,
  targetPath: string,
  fileSystem: NativeAtomicProjectFileSystem,
  onCommitted?: () => void,
): Promise<void> {
  const bytes = await payloadBytes(payload);
  const temp = await fileSystem.createTempSibling(targetPath);
  let closeStarted = false;
  let closed = false;

  try {
    await temp.write(bytes);
    await temp.flush();
    closeStarted = true;
    await temp.close();
    closed = true;
    await fileSystem.replaceAtomically(temp.path, targetPath);
    onCommitted?.();
  } catch (error) {
    await cleanupFailedWrite(temp, fileSystem, closeStarted, closed);
    throw error;
  }
}
