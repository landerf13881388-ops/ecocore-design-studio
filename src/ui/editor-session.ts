import {
  createDocumentWithArtboard,
  DocumentStore,
  type DesignDocument,
  type NewDocumentSpec,
  type NodeId,
  type SceneNode,
} from '../engine';
import { ensureProjectFileName } from '../app/product';
import { documentAssetPriority } from '../engine/document/asset-priority';
import { imageResampleGestureActive } from '../engine/render/painter';
import type { ContainerByteReader } from '../engine/document/container';
import type { NativeProjectFileRef } from '../shell/native-project-file';
import type { OpenTrace } from './open-trace';
import type { ProjectFileHandle } from './project-file';
import { createAutoLayoutTextMeasure } from './textMeasure';

export type EditorSessionBinding =
  | { readonly mode: 'browser'; readonly handle: ProjectFileHandle | null }
  | { readonly mode: 'native'; readonly file: NativeProjectFileRef };

export interface EditorSession {
  readonly store: DocumentStore;
  readonly artboards: readonly NodeId[];
  readonly projectFileName?: string;
  readonly browserHandle?: ProjectFileHandle | null;
  readonly nativeFile?: NativeProjectFileRef | null;
}

export interface LoadedEditorSession {
  readonly session: EditorSession;
  readonly hydrationFailures: number;
}

function artboardsFor(document: DesignDocument): NodeId[] {
  return Object.values(document.nodes)
    .filter(
      (node): node is Extract<SceneNode, { type: 'frame' }> =>
        node.type === 'frame' && node.isArtboard === true,
    )
    .map((node) => node.id);
}

function isStudioContainer(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b;
}

/**
 * v50: Blob variant of the two-byte container sniff — reads only 2 bytes, so
 * the fast path never pulls a multi-GB file into memory just to peek at it.
 */
async function isStudioContainerBlob(blob: Blob): Promise<boolean> {
  if (blob.size < 4) return false;
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  return head[0] === 0x50 && head[1] === 0x4b;
}

/** Creates an Editor session only after the user has submitted New Document. */
export function createNewEditorSession(spec: NewDocumentSpec): EditorSession {
  const next = createDocumentWithArtboard(spec);
  const store = new DocumentStore({
    document: next.document,
    freezeSnapshots: import.meta.env.DEV,
    textMeasure: createAutoLayoutTextMeasure(),
  });
  return {
    store,
    artboards: [next.artboardId],
    projectFileName: ensureProjectFileName(spec.documentName),
    browserHandle: null,
    nativeFile: null,
  };
}

/**
 * Loads a project into an unmounted store and returns a session only after the
 * document has loaded successfully. The caller may discard the store when the
 * loader throws without ever mounting the Editor.
 *
 * v50: Blob inputs ride the zero-copy container reader — the payload is never
 * pulled into the JS heap. Byte inputs keep the hash-verified reader.
 */
export async function loadEditorSession(
  input: Blob | Uint8Array,
  fileName: string,
  binding: EditorSessionBinding,
  trace?: OpenTrace,
): Promise<LoadedEditorSession> {
  const store = new DocumentStore({
    freezeSnapshots: import.meta.env.DEV,
    textMeasure: createAutoLayoutTextMeasure(),
  });
  let hydrationFailures = 0;
  if (input instanceof Blob ? await isStudioContainerBlob(input) : isStudioContainer(input)) {
    // v51.4: the launcher's opens report the same OpenTrace stage split as
    // the in-editor mount — the container reader covers parse AND asset
    // registration (for Blob inputs the slice-wise read lives inside it).
    trace?.begin('parse');
    try {
      await store.loadContainer(input, true);
    } finally {
      trace?.end('parse');
    }
  } else {
    // v51.4: legacy JSON path — blobToBytes is the read phase, the
    // load+hydrate call is one umbrella phase (the JSON reader parses and
    // registers in one pass). Same split as EditorShell's mount.
    trace?.begin('read');
    trace?.begin('hydrate');
    try {
      const bytes = input instanceof Blob ? await blobToBytes(input) : input;
      trace?.end('read');
      const report = await store.loadSerializedAndHydrate(new TextDecoder().decode(bytes), true);
      hydrationFailures = report.failures.length;
    } finally {
      trace?.end('hydrate');
      trace?.end('read');
    }
  }
  return {
    session: {
      store,
      artboards: artboardsFor(store.document),
      projectFileName: fileName,
      browserHandle: binding.mode === 'browser' ? binding.handle : null,
      nativeFile: binding.mode === 'native' ? binding.file : null,
    },
    hydrationFailures,
  };
}

export async function blobToBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  if (typeof FileReader === 'undefined') {
    throw new Error('Project payload bytes are unavailable in this runtime');
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (!(reader.result instanceof ArrayBuffer)) {
        reject(new Error('Project payload bytes could not be read'));
        return;
      }
      resolve(new Uint8Array(reader.result));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Project payload bytes could not be read'));
    reader.readAsArrayBuffer(blob);
  });
}

/** v51.6: legacy files have no directory — read them whole, in bounded windows. */
const RANGED_WHOLE_READ_CHUNK = 64 * 1024 * 1024;

export async function readWholeReader(reader: ContainerByteReader): Promise<Uint8Array> {
  const out = new Uint8Array(reader.size);
  let offset = 0;
  while (offset < reader.size) {
    const length = Math.min(RANGED_WHOLE_READ_CHUNK, reader.size - offset);
    const bytes = await reader.read(offset, length);
    if (bytes.byteLength === 0) break; // EOF clamp; the file shrank under us.
    out.set(bytes, offset);
    offset += bytes.byteLength;
  }
  return out;
}

function traceClock(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

/**
 * v51.6: the ranged counterpart of `loadEditorSession` for native opens.
 *
 * Same dispatch and same outputs — but the container's payload region never
 * crosses the WebView bridge: the reader pulls only the end record, central
 * directory, and the two JSON entries, and asset payloads hydrate from byte
 * ranges in the background right after the open. The measured byte-transfer
 * time is recorded into the trace's `read` stage, overriding the umbrella
 * duration the caller's read callback produced (reader creation only).
 *
 * v51.7: `hydrationReader` is the pump's SILENT sibling (see
 * `createRangedReaderPair`) — it omits the trace id, so the background pump
 * never prints per-asset terminal lines; it reports ONE aggregate hydrate
 * line through `trace.hydration` instead. Without one, the pump binds the
 * open reader (behavior unchanged for in-memory callers).
 */
export async function loadEditorSessionRanged(
  reader: ContainerByteReader,
  fileName: string,
  binding: EditorSessionBinding,
  trace?: OpenTrace,
  hydrationReader?: ContainerByteReader,
): Promise<LoadedEditorSession> {
  const store = new DocumentStore({
    freezeSnapshots: import.meta.env.DEV,
    textMeasure: createAutoLayoutTextMeasure(),
  });
  let hydrationFailures = 0;
  let readMs = 0;
  const timedReader: ContainerByteReader = {
    size: reader.size,
    read: async (offset, length, expectedCrc) => {
      const started = traceClock();
      const bytes = await reader.read(offset, length, expectedCrc);
      readMs += traceClock() - started;
      return bytes;
    },
  };
  const head = await timedReader.read(0, 2);
  const isZip = head.length >= 2 && head[0] === 0x50 && head[1] === 0x4b;
  if (isZip) {
    trace?.begin('parse');
    try {
      // Open-time reads go through the timed (traced) reader; the background
      // pump binds the caller's SILENT sibling (v51.7), so the terminal keeps
      // one native-range line per open-time read plus ONE aggregate hydrate
      // line — never one line per image.
      await store.loadContainerRanged(timedReader, true, {
        hydrationReader: hydrationReader ?? reader,
      });
    } finally {
      trace?.end('parse');
    }
    // v51.6: asset payloads hydrate in the background — never on the open
    // critical path. Failed hydrations stay deferred for on-demand retry.
    // v51.7: the pump reports one aggregate line — only when there was work.
    // v51.8: the pump hydrates the document's usage order first — the images
    // the open canvas is about to show — then archive-order leftovers.
    // v52.13: 3 → 6 pump lanes. The real-content diagnostics (84-photo
    // Desktop project) measured priorityMs = 7994 — 222 MB at ~28 MB/s, an
    // IPC-round-trip pipeline three wide. Each Rust read is an independent
    // spawn_blocking (own File handle, seek + read, no shared lock), so six
    // lanes overlap disk, CRC and IPC transfer; the pump's per-asset JS work
    // (one Blob, one source-ready ping) stays sub-millisecond.
    void store.assetStore
      .hydrateAllDeferred(6, documentAssetPriority(store.document), {
        // v52.16: the pump yields to live camera gestures — a zoom started
        // right after a ranged open must not fight the decode burst it is
        // still feeding (worst 387 ms / LT 19 per 10 s on the real project's
        // open window). Lanes park while the gesture window is open and
        // resume between gestures; the window always expires.
        shouldYield: imageResampleGestureActive,
      })
      .then((report) => {
        if (report.assets > 0) trace?.hydration(report);
      });
  } else {
    trace?.begin('read');
    trace?.begin('hydrate');
    try {
      const bytes = await readWholeReader(timedReader);
      trace?.end('read');
      const report = await store.loadSerializedAndHydrate(new TextDecoder().decode(bytes), true);
      hydrationFailures = report.failures.length;
    } finally {
      trace?.end('hydrate');
      trace?.end('read');
    }
  }
  trace?.record('read', readMs);
  return {
    session: {
      store,
      artboards: artboardsFor(store.document),
      projectFileName: fileName,
      browserHandle: binding.mode === 'browser' ? binding.handle : null,
      nativeFile: binding.mode === 'native' ? binding.file : null,
    },
    hydrationFailures,
  };
}
