// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDemoStore } from '../app/demo';
import {
  AssetStore,
  createDocumentWithArtboard,
  createImage,
  DocumentStore,
  type SceneNode,
} from '../engine';
import {
  nativeProjectFileBridge,
  type NativeProjectFileRef,
} from '../shell/native-project-file';
import { autosaveBridge, AUTOSAVE_INTERVAL_MS } from '../shell/autosave';
import { EditorShell } from './EditorShell';
import type { EditorSession } from './editor-session';

const realSetTimeout = globalThis.setTimeout.bind(globalThis);

/**
 * EditorShell schedules its autosave interval through `window.*`; in jsdom
 * the window timer functions are distinct objects from the faked global ones,
 * so route the window surface onto whatever the global clock currently is.
 */
function aliasWindowTimers(): void {
  const globalTimers = globalThis as unknown as Record<string, unknown>;
  const windowTimers = window as unknown as Record<string, unknown>;
  for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']) {
    windowTimers[name] = globalTimers[name];
  }
}

interface RuntimeGlobals {
  __TAURI_INTERNALS__?: {
    invoke?: unknown;
  };
}

const runtimeGlobals = globalThis as unknown as RuntimeGlobals;

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let previousTauriInternals: RuntimeGlobals['__TAURI_INTERNALS__'];

beforeAll(() => {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  HTMLCanvasElement.prototype.getContext = () => null;
});

afterEach(async () => {
  if (root !== null) {
    await act(async () => {
      root?.unmount();
    });
  }
  container?.remove();
  root = null;
  container = null;
  vi.restoreAllMocks();
  if (previousTauriInternals === undefined) delete runtimeGlobals.__TAURI_INTERNALS__;
  else runtimeGlobals.__TAURI_INTERNALS__ = previousTauriInternals;
});

function enableNativeRuntime(): void {
  previousTauriInternals = runtimeGlobals.__TAURI_INTERNALS__;
  runtimeGlobals.__TAURI_INTERNALS__ = { invoke: () => Promise.resolve() };
}

async function renderApp(): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<EditorShell session={createDemoStore()} />);
  });
}

async function clickFileCommand(label: string): Promise<void> {
  if (container === null) throw new Error('App has not been rendered');
  const trigger = container.querySelector<HTMLButtonElement>('button.menu-trigger');
  if (trigger === null) throw new Error('File menu trigger was not rendered');

  await act(async () => {
    trigger.click();
  });
  const command = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.querySelector('span')?.textContent === label,
  );
  if (command === undefined) throw new Error(`${label} menu item was not rendered`);

  await act(async () => {
    command.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function nativeFile(token = 'native-file-1', fileName = 'Canvas.studio'): NativeProjectFileRef {
  return { token, fileName };
}

/**
 * v51.6: the in-editor native open reads byte RANGES (projectFileSize +
 * readProjectRange) instead of one whole-file read — serve windows of the
 * payload the same way the Rust command does (EOF-clamped).
 */
function mockRangedProjectBytes(bytes: Uint8Array): void {
  vi.spyOn(nativeProjectFileBridge, 'projectFileSize').mockResolvedValue(bytes.length);
  vi.spyOn(nativeProjectFileBridge, 'readProjectRange').mockImplementation(
    async (_file, offset, length) => bytes.subarray(offset, offset + length),
  );
}

async function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error('blob read failed'));
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * A Blob whose bytes hand out through a plain resolved promise — jsdom's
 * FileReader schedules on timers, which fake-clock tests never pump. The
 * AssetStore keeps whatever Blob it was given, so the whole save/snapshot
 * pipeline reads deterministically through `arrayBuffer()`.
 */
class DeterministicBlob extends Blob {
  private readonly payload: ArrayBuffer;

  constructor(parts: Uint8Array<ArrayBuffer>, type: string) {
    super([parts as unknown as BlobPart], { type });
    this.payload = parts.slice().buffer as ArrayBuffer;
  }

  override arrayBuffer(): Promise<ArrayBuffer> {
    return Promise.resolve(this.payload);
  }
}

/** A native-bound session whose document carries one real image asset. */
async function assetBackedSession(file: NativeProjectFileRef): Promise<EditorSession> {
  const source = createDocumentWithArtboard({
    documentName: 'Tail project',
    artboardName: 'Tail artboard',
    width: 800,
    height: 600,
  });
  // The asset must live in the store's registry — that is what the container
  // writer resolves image nodes against.
  const assets = new AssetStore();
  const metadata = await assets.register(
    new DeterministicBlob(new Uint8Array([9, 8, 7, 6]), 'image/png'),
    { width: 2, height: 2 },
  );
  const store = new DocumentStore({ assetStore: assets, document: source.document });
  const artboard = Object.values(store.document.nodes).find(
    (node): node is Extract<SceneNode, { type: 'frame' }> => node.type === 'frame' && node.isArtboard === true,
  );
  if (artboard === undefined) throw new Error('artboard missing');
  store.add(
    createImage({
      id: 'image-tail',
      name: 'Tail image',
      src: '',
      assetId: metadata.assetId,
      assetMetadata: metadata,
      size: { width: metadata.width, height: metadata.height },
    }),
    artboard.id,
  );
  return {
    store,
    artboards: [artboard.id],
    projectFileName: file.fileName,
    browserHandle: null,
    nativeFile: file,
  };
}

describe('native project file integration', () => {
  it('uses native Save As first and the opaque native file for subsequent Save', async () => {
    enableNativeRuntime();
    const file = nativeFile();
    // v52.18: both native saves now stream — the spy receives the segmented
    // container payload (never one flattened buffer).
    const saveAs = vi.spyOn(nativeProjectFileBridge, 'saveProjectAsStreamed').mockResolvedValue({
      file,
      fileName: file.fileName,
    });
    const save = vi.spyOn(nativeProjectFileBridge, 'saveProjectStreamed').mockResolvedValue({
      file,
      fileName: file.fileName,
    });

    await renderApp();
    await clickFileCommand('Save');

    expect(saveAs).toHaveBeenCalledOnce();
    const asPayload = saveAs.mock.calls[0]?.[1] as { byteLength: number; segments: readonly unknown[] };
    expect(asPayload.byteLength).toBeGreaterThan(0);
    expect(Array.isArray(asPayload.segments)).toBe(true);
    expect(asPayload.segments.length).toBeGreaterThan(0);
    expect(container?.querySelector('.app-notice')?.textContent).toContain('Saved Canvas.studio');

    await clickFileCommand('Save');

    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]?.[0]).toEqual(file);
    const savePayload = save.mock.calls[0]?.[1] as { byteLength: number; segments: readonly unknown[] };
    expect(savePayload.byteLength).toBeGreaterThan(0);
    expect(Array.isArray(savePayload.segments)).toBe(true);
  });

  it('v51: saves an asset-backed document through the incremental tail write', async () => {
    enableNativeRuntime();
    const file = nativeFile('native-file-tail', 'Canvas.studio');
    const session = await assetBackedSession(file);
    const saveAs = vi.spyOn(nativeProjectFileBridge, 'saveProjectAsStreamed').mockResolvedValue({
      file,
      fileName: file.fileName,
    });
    const save = vi.spyOn(nativeProjectFileBridge, 'saveProjectStreamed').mockResolvedValue({
      file,
      fileName: file.fileName,
    });
    const saveTail = vi.spyOn(nativeProjectFileBridge, 'saveProjectTail').mockResolvedValue({
      file,
      fileName: file.fileName,
      nativeWriteMs: 8,
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(<EditorShell session={session} />);
    });

    // First Save: the native file is bound but no layout is on record yet —
    // the authoritative FULL container write (v52.18: streamed, not one
    // flattened buffer).
    await clickFileCommand('Save');
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]?.[0]).toEqual(file);
    const fullPayload = save.mock.calls[0]?.[1] as { byteLength: number; segments: readonly unknown[] };
    expect(fullPayload.byteLength).toBeGreaterThan(0);
    expect(Array.isArray(fullPayload.segments)).toBe(true);
    expect(saveTail).not.toHaveBeenCalled();
    expect(saveAs).not.toHaveBeenCalled();

    // Second Save: the layout from the full write is still on disk, so the
    // save ships only the mutable tail (document + manifest + directory)
    // through the dedicated tail command — no full re-stream, no Save As.
    await clickFileCommand('Save');
    expect(saveTail).toHaveBeenCalledOnce();
    const [tailFile, plan, run] = saveTail.mock.calls[0] as unknown as [
      NativeProjectFileRef,
      { startPosition: number; finalSize: number; expectedSourceSize: number },
      Uint8Array,
    ];
    expect(tailFile).toEqual(file);
    expect(plan.finalSize).toBeGreaterThan(plan.startPosition);
    expect(run.byteLength).toBeLessThan(plan.finalSize);
    expect(save).toHaveBeenCalledOnce(); // still just the first full write
    expect(saveAs).not.toHaveBeenCalled();
    expect(container?.querySelector('.app-notice')?.textContent).toContain('incremental');
  });

  it('keeps native Save failures on the accessible error notification path', async () => {
    enableNativeRuntime();
    const failure = new Error('destination is locked');
    vi.spyOn(nativeProjectFileBridge, 'saveProjectAsStreamed').mockRejectedValue(failure);

    await renderApp();
    await clickFileCommand('Save');

    expect(container?.querySelector('.app-notice')?.textContent).toContain(
      'Save failed: destination is locked',
    );
    expect(container?.querySelector('.app-notice')?.getAttribute('role')).toBe('alert');
  });

  it('reports a missing native target on subsequent Save without falling back to Save As', async () => {
    enableNativeRuntime();
    const file = nativeFile('native-file-deleted', 'Deleted.studio');
    const saveAs = vi.spyOn(nativeProjectFileBridge, 'saveProjectAsStreamed').mockResolvedValue({
      file,
      fileName: file.fileName,
    });
    const save = vi.spyOn(nativeProjectFileBridge, 'saveProjectStreamed').mockRejectedValue(
      new Error('file not found'),
    );

    await renderApp();
    await clickFileCommand('Save');
    await clickFileCommand('Save');

    expect(saveAs).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledOnce();
    expect(container?.querySelector('.app-notice')?.textContent).toContain(
      'Save failed: file not found',
    );
    expect(container?.querySelector('.app-notice')?.getAttribute('role')).toBe('alert');
  });

  it('opens native bytes through the same container loader and retains the opaque file', async () => {
    enableNativeRuntime();
    const source = createDocumentWithArtboard({
      documentName: 'Opened native project',
      artboardName: 'Native artboard',
      width: 800,
      height: 600,
    });
    const sourceStore = new DocumentStore({ document: source.document });
    const payload = await sourceStore.serializeContainer();
    const file = nativeFile('native-file-open', 'Opened.studio');
    // v51: the in-editor Open splits into registration + read (read under
    // the overlay), so both bridge steps are stubbed here. v51.6: the read
    // is the ranged reader (size + byte ranges).
    const begin = vi.spyOn(nativeProjectFileBridge, 'beginOpenProject').mockResolvedValue(file);
    mockRangedProjectBytes(await blobBytes(payload));
    const save = vi.spyOn(nativeProjectFileBridge, 'saveProjectStreamed').mockResolvedValue({
      file,
      fileName: file.fileName,
    });

    await renderApp();
    await clickFileCommand('Open');

    expect(begin).toHaveBeenCalledOnce();
    expect(container?.querySelector('.app-notice')?.textContent).toContain('Opened Opened.studio');
    expect(container?.textContent).toContain('Native artboard');

    await clickFileCommand('Save');
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]?.[0]).toEqual(file);
  });

  it('v51: autosave seeds from the project file and continues with tail-only snapshots', async () => {
    enableNativeRuntime();
    const file = nativeFile('native-file-autosave', 'Autosaved.studio');
    const session = await assetBackedSession(file);
    const store = session.store;
    const writeSpy = vi.spyOn(autosaveBridge, 'write').mockResolvedValue(undefined);
    const tailSpy = vi.spyOn(autosaveBridge, 'writePayloadTail').mockResolvedValue(undefined);
    const metaSpy = vi.spyOn(autosaveBridge, 'writeMeta').mockResolvedValue(undefined);
    const seedSpy = vi.spyOn(autosaveBridge, 'seedFromProject').mockResolvedValue(undefined);
    vi.spyOn(autosaveBridge, 'isAvailable').mockReturnValue(true);
    vi.spyOn(autosaveBridge, 'clear').mockResolvedValue(undefined);

    vi.useFakeTimers();
    aliasWindowTimers();
    try {
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => {
        root?.render(<EditorShell session={session} />);
      });

      // Make the document dirty so the first cadence snapshots it. No layout
      // is on record yet, so the first snapshot is the full container write.
      await act(async () => {
        store.transact('Tick test', () => {
          store.update(artboardIdOf(store), { name: 'Tick test' });
        });
        await vi.advanceTimersByTimeAsync(AUTOSAVE_INTERVAL_MS);
      });
      await settleBoth();
      await settleBoth();

      expect(writeSpy).toHaveBeenCalledTimes(1);
      expect(seedSpy).not.toHaveBeenCalled();
      expect(tailSpy).not.toHaveBeenCalled();

      // Second cadence: the first snapshot left its layout on record, so the
      // chain continues TAIL-ONLY — the payload is extended with just the
      // mutable tail, then the commit marker lands.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AUTOSAVE_INTERVAL_MS);
      });
      await settleBoth();
      await settleBoth();
      await settleBoth();

      expect(tailSpy).toHaveBeenCalledTimes(1);
      const [plan, run] = tailSpy.mock.calls[0] as unknown as [
        { startPosition: number; finalSize: number; expectedSourceSize: number },
        Uint8Array,
      ];
      expect(plan.startPosition).toBeGreaterThan(0);
      expect(plan.finalSize).toBeGreaterThan(plan.startPosition);
      expect(plan.expectedSourceSize).toBeGreaterThan(0);
      expect(run.byteLength).toBeGreaterThan(0);
      expect(run.byteLength).toBeLessThan(plan.finalSize);
      expect(metaSpy).toHaveBeenCalledTimes(1);
      expect(writeSpy).toHaveBeenCalledTimes(1); // no second full write
      expect(seedSpy).not.toHaveBeenCalled(); // the chain needed no seed
    } finally {
      vi.useRealTimers();
      aliasWindowTimers();
    }
  });
});

/** Flushes both clocks: faked timers/microtasks, then real jsdom timers —
 * jsdom's FileReader-based Blob reads schedule on whichever clock is live. */
async function settleBoth(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((resolve) => realSetTimeout(resolve, 0));
    await vi.advanceTimersByTimeAsync(0);
  });
}

function artboardIdOf(store: DocumentStore): string {
  const artboard = Object.values(store.document.nodes).find(
    (node): node is Extract<SceneNode, { type: 'frame' }> => node.type === 'frame' && node.isArtboard === true,
  );
  if (artboard === undefined) throw new Error('artboard missing');
  return artboard.id;
}
