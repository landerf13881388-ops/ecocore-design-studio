/**
 * Start Center thumbnail store.
 *
 * Project thumbnails (the small JPEG captured at save time) live in an
 * IndexedDB database inside the WebView profile, keyed by the native Recent
 * record id. They are regenerable UX sugar — the source of truth is always
 * the project file — so the store is deliberately tiny and failure-tolerant:
 * any error (private mode, quota, missing IndexedDB in tests) falls back to
 * an in-memory map and every read/write resolves instead of rejecting.
 *
 * No dependencies: a ~30-line promise wrapper around the raw IDB API keeps
 * the bundle budget the perf contract demands.
 */

const DB_NAME = 'ecocore-start-center';
const DB_VERSION = 1;
const STORE_NAME = 'thumbnails';

interface FallbackStore {
  readonly entries: Map<string, Blob>;
}

const fallback: FallbackStore = { entries: new Map() };

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise !== null) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined' || indexedDB === null) {
        resolve(null);
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

/** Stores (or replaces) the thumbnail blob for a Recent record id. */
export async function putThumbnail(recordId: string, blob: Blob): Promise<void> {
  if (recordId === '') return;
  const db = await openDb();
  if (db === null) {
    fallback.entries.set(recordId, blob);
    return;
  }
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    await requestToPromise(tx.objectStore(STORE_NAME).put(blob, recordId));
  } catch {
    // Quota or a closing database must never break a save; the in-memory copy
    // keeps the session consistent for this run.
    fallback.entries.set(recordId, blob);
  }
}

/** Reads a thumbnail blob, or `null` when the record has none yet. */
export async function getThumbnail(recordId: string): Promise<Blob | null> {
  if (recordId === '') return null;
  const db = await openDb();
  if (db === null) return fallback.entries.get(recordId) ?? null;
  try {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const blob = await requestToPromise<Blob | undefined>(
      tx.objectStore(STORE_NAME).get(recordId) as IDBRequest<Blob | undefined>,
    );
    return blob ?? fallback.entries.get(recordId) ?? null;
  } catch {
    return fallback.entries.get(recordId) ?? null;
  }
}

/** Removes the thumbnail of a forgotten record; tolerates a missing entry. */
export async function deleteThumbnail(recordId: string): Promise<void> {
  fallback.entries.delete(recordId);
  const db = await openDb();
  if (db === null) return;
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    await requestToPromise(tx.objectStore(STORE_NAME).delete(recordId));
  } catch {
    // Best effort by contract.
  }
}

/** Test hook: drops the in-memory fallback so suites start isolated. */
export function resetThumbnailFallbackForTests(): void {
  fallback.entries.clear();
  dbPromise = null;
}
