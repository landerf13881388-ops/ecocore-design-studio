import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime, type NativeProjectFileRef } from './native-project-file';

/**
 * Crash-recovery autosave bridge.
 *
 * A snapshot is two files in the app data directory: the raw `.studio`
 * payload (`autosave_write_payload`, same binary IPC path as Save) and a
 * small metadata commit marker (`autosave_write_meta`). The marker is written
 * only after its payload landed, so its existence means "a complete payload
 * is on disk" — the launcher offers recovery exactly then, never before.
 *
 * Every method is a safe no-op outside the Tauri runtime, mirroring the
 * native project file bridge, so browser tests and the browser fallback stay
 * untouched.
 */

export interface AutosaveMeta {
  readonly schemaVersion: 1;
  /** Epoch milliseconds of the snapshot write. */
  readonly savedAt: number;
  /** Project file name at snapshot time, used by the recovery card. */
  readonly displayName: string;
}

export interface AutosaveSnapshot {
  readonly meta: AutosaveMeta;
  readonly bytes: Uint8Array;
}

/**
 * v51: parameters of a tail-only payload update (mirrors the container's
 * incremental save): the payload's untouched prefix ends at `startPosition`,
 * `bytes` is appended there, the result is `finalSize` long, and the existing
 * payload must still be `expectedSourceSize` long or the write aborts.
 */
export interface AutosaveTailPlan {
  readonly startPosition: number;
  readonly finalSize: number;
  readonly expectedSourceSize: number;
}

export interface AutosaveBridge {
  /**
   * v48: whether the bridge can actually persist a snapshot. The autosave
   * tick consults this BEFORE building a snapshot — outside Tauri the write
   * would no-op anyway, and building a multi-hundred-megabyte container just
   * to throw it away seized the main thread every cadence in the browser.
   */
  isAvailable(): boolean;
  /** Full snapshot: payload write + meta commit marker, atomically. */
  write(meta: AutosaveMeta, bytes: Uint8Array): Promise<void>;
  /**
   * v51: tail-only payload update — NO commit marker. The meta lands
   * separately through `writeMeta` after the tail succeeded, so a failed
   * tail never turns a stale snapshot into an offered recovery.
   */
  writePayloadTail(tail: AutosaveTailPlan, bytes: Uint8Array): Promise<void>;
  /** v51: commits the marker after a payload write/tail landed. */
  writeMeta(meta: AutosaveMeta): Promise<void>;
  /**
   * v51: copies the bound project file into the payload slot server-side
   * (no bytes through the webview), giving the autosave chain an incremental
   * base equal to the last Save/Open.
   */
  seedFromProject(file: NativeProjectFileRef): Promise<void>;
  read(): Promise<AutosaveSnapshot | null>;
  /**
   * v51: removes the recovery OFFER (the meta marker) only. The payload file
   * survives as the warm base for the next tail write — a payload without a
   * marker is inert, and overwriting it is always safe.
   */
  clear(): Promise<void>;
}

/** How often a dirty document is snapshotted while the editor is open. */
export const AUTOSAVE_INTERVAL_MS = 30_000;

/**
 * v52.17: the largest snapshot payload (full write, tail run, or JSON
 * fallback) the autosave is allowed to ASSEMBLE, never mind ship. The
 * on-device freeze report imported 629 photos into one project (~2.1 GB of
 * asset bytes) and the first dirty-cadence tick flattened that entire tail
 * into ONE `new Uint8Array(~1.9 GB)` on the main thread plus a same-size
 * IPC copy — on a 16 GB machine already carrying ~1.4 GB of decoded
 * textures the OS swapped to death: the window's Close button, and even
 * OTHER apps' terminals, stopped responding. Above this budget the tick
 * skips the snapshot (logged once); a manual Save re-bases the native
 * layout, after which ordinary-edit tails are kilobytes again and autosave
 * resumes on its own. Crash recovery for genuinely giant documents is
 * explicitly the Save button's job, not a background tick's.
 */
export const AUTOSAVE_MAX_PAYLOAD_BYTES = 256 * 1024 * 1024;

const IDB_NAME = 'ecocore-studio-autosave';
const IDB_STORE = 'snapshot';
const IDB_KEY = 'latest';

function hasIndexedDb(): boolean {
  return (
    typeof indexedDB !== 'undefined' &&
    indexedDB !== null &&
    typeof indexedDB.open === 'function'
  );
}

function openAutosaveDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open autosave IndexedDB'));
  });
}

async function idbWriteSnapshot(meta: AutosaveMeta, bytes: Uint8Array): Promise<void> {
  const db = await openAutosaveDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      tx.objectStore(IDB_STORE).put({ meta, buffer: copy.buffer }, IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to write autosave snapshot'));
      tx.onabort = () => reject(tx.error ?? new Error('Autosave transaction aborted'));
    });
  } finally {
    db.close();
  }
}

async function idbReadSnapshot(): Promise<AutosaveSnapshot | null> {
  const db = await openAutosaveDb();
  try {
    return await new Promise<AutosaveSnapshot | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => {
        const record = req.result as { meta?: AutosaveMeta; buffer?: ArrayBuffer } | undefined;
        if (record === undefined || record.meta === undefined || !(record.buffer instanceof ArrayBuffer)) {
          resolve(null);
          return;
        }
        resolve({ meta: record.meta, bytes: new Uint8Array(record.buffer) });
      };
      req.onerror = () => reject(req.error ?? new Error('Failed to read autosave snapshot'));
    });
  } finally {
    db.close();
  }
}

async function idbClearSnapshot(): Promise<void> {
  const db = await openAutosaveDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to clear autosave snapshot'));
    });
  } finally {
    db.close();
  }
}

export const autosaveBridge: AutosaveBridge = {
  isAvailable(): boolean {
    return isTauriRuntime() || hasIndexedDb();
  },

  async write(meta: AutosaveMeta, bytes: Uint8Array): Promise<void> {
    if (isTauriRuntime()) {
      // Payload first, metadata second — the meta call is the commit marker.
      await invoke('autosave_write_payload', bytes);
      await invoke('autosave_write_meta', { meta });
      return;
    }
    if (!hasIndexedDb()) return;
    await idbWriteSnapshot(meta, bytes);
  },

  async writePayloadTail(tail: AutosaveTailPlan, bytes: Uint8Array): Promise<void> {
    if (!isTauriRuntime()) {
      throw new Error('Incremental tail autosave is only supported in the native runtime');
    }
    const headers: Record<string, string> = {
      'x-studio-start-position': String(tail.startPosition),
      'x-studio-final-size': String(tail.finalSize),
      'x-studio-expected-source-size': String(tail.expectedSourceSize),
    };
    const payload =
      bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes
        : bytes.slice();
    await invoke('autosave_write_payload_tail', payload, { headers });
  },

  async writeMeta(meta: AutosaveMeta): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('autosave_write_meta', { meta });
  },

  async seedFromProject(file: NativeProjectFileRef): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('autosave_seed_from_project', { file });
  },

  async read(): Promise<AutosaveSnapshot | null> {
    if (isTauriRuntime()) {
      const meta = await invoke<AutosaveMeta | null>('autosave_read_meta');
      if (meta === null || meta === undefined) return null;
      const buffer = await invoke<ArrayBuffer>('autosave_read_payload');
      return { meta, bytes: new Uint8Array(buffer) };
    }
    if (!hasIndexedDb()) return null;
    try {
      return await idbReadSnapshot();
    } catch {
      return null;
    }
  },

  async clear(): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('autosave_clear');
      return;
    }
    if (!hasIndexedDb()) return;
    try {
      await idbClearSnapshot();
    } catch {
      // Best-effort cleanup in restricted browser contexts.
    }
  },
};
