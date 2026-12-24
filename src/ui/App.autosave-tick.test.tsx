// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentStore, type SceneNode } from '../engine';
import { autosaveBridge, AUTOSAVE_INTERVAL_MS, AUTOSAVE_MAX_PAYLOAD_BYTES } from '../shell/autosave';
import { App } from './App';

interface RuntimeGlobals {
  __TAURI_INTERNALS__?: {
    invoke?: unknown;
  };
  __studio?: {
    readonly store: DocumentStore;
  };
}

const runtimeGlobals = globalThis as unknown as RuntimeGlobals;
// Captured before any fake-timer installation: jsdom internals (e.g. FileReader
// inside blobToBytes) schedule on the real clock, so tests must pump both.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeAll(() => {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  HTMLCanvasElement.prototype.getContext = () => null;
});

beforeEach(() => {
  vi.useFakeTimers();
  aliasWindowTimers();
});

afterEach(async () => {
  vi.useRealTimers();
  aliasWindowTimers();
  if (root !== null) {
    await act(async () => root?.unmount());
  }
  container?.remove();
  root = null;
  container = null;
  delete runtimeGlobals.__studio;
  vi.restoreAllMocks();
});

/**
 * EditorShell schedules its autosave interval through `window.*`; in jsdom the
 * window timer functions are distinct objects from the faked global ones, so
 * route the window surface onto whatever the global clock currently is.
 */
function aliasWindowTimers(): void {
  const globalTimers = globalThis as unknown as Record<string, unknown>;
  const windowTimers = window as unknown as Record<string, unknown>;
  for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']) {
    windowTimers[name] = globalTimers[name];
  }
}

async function renderApp(): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<App />);
  });
}

async function tick(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

/** Flushes both clocks: faked timers/microtasks, then real jsdom timers. */
async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((resolve) => realSetTimeout(resolve, 0));
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function click(selector: string): Promise<void> {
  if (container === null) throw new Error('App has not been rendered');
  const button = container.querySelector<HTMLButtonElement>(selector);
  if (button === null) throw new Error(`Button not found: ${selector}`);
  await act(async () => {
    button.click();
    await vi.advanceTimersByTimeAsync(0);
  });
}

function currentStore(): DocumentStore {
  const store = runtimeGlobals.__studio?.store;
  if (store === undefined) throw new Error('Editor debug store was not mounted');
  return store;
}

function firstArtboardId(store: DocumentStore): string {
  const artboard = Object.values(store.document.nodes).find(
    (node: SceneNode) => node.type === 'frame' && node.isArtboard === true,
  );
  if (artboard === undefined) throw new Error('No artboard in the fresh document');
  return artboard.id;
}

/** Creates a document through the New dialog so the editor (and its timers) mount. */
async function createEditorDocument(): Promise<DocumentStore> {
  await renderApp();
  await tick(0);
  await click('[data-testid="start-empty-new"]');
  const mobile = [
    ...(container?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []),
  ].find((option) => option.textContent?.includes('Mobile'));
  if (mobile === undefined) throw new Error('Mobile preset was not rendered');
  await act(async () => {
    mobile.click();
    await vi.advanceTimersByTimeAsync(0);
  });
  await click('button.modal-primary');
  return currentStore();
}

describe('editor autosave tick', () => {
  it('snapshots a dirty document every interval and stops when clean', async () => {
    const store = await createEditorDocument();
    // v48: the tick checks bridge availability before building a snapshot;
    // jsdom has no Tauri runtime, so the tests assert the wiring with the
    // bridge stubbed available (the write itself is spied below anyway).
    // v51: the real container writer runs — the demo document carries no
    // asset payloads, so no Blob read ever touches the fake clock.
    vi.spyOn(autosaveBridge, 'isAvailable').mockReturnValue(true);
    const writeSpy = vi.spyOn(autosaveBridge, 'write').mockResolvedValue(undefined);
    const clearSpy = vi.spyOn(autosaveBridge, 'clear').mockResolvedValue(undefined);

    // A clean document is never snapshotted — the dirty flag is the tick's
    // only precondition.
    act(() => {
      store.markSaved();
    });
    await tick(AUTOSAVE_INTERVAL_MS);
    expect(writeSpy).not.toHaveBeenCalled();

    // A dirty document is snapshotted with metadata and a non-empty payload.
    act(() => {
      store.transact('Tick test', () => {
        store.update(firstArtboardId(store), { name: 'Tick test' });
      });
    });
    writeSpy.mockClear();
    await tick(AUTOSAVE_INTERVAL_MS);
    await settle();

    expect(writeSpy).toHaveBeenCalledTimes(1);
    const [meta, bytes] = writeSpy.mock.calls[0] as unknown as [
      { schemaVersion: 1; savedAt: number; displayName: string },
      Uint8Array,
    ];
    expect(meta.schemaVersion).toBe(1);
    expect(typeof meta.savedAt).toBe('number');
    expect(meta.displayName).toMatch(/\.studio$/);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(clearSpy).not.toHaveBeenCalled();

    // The document is still dirty, so the next interval snapshots again.
    await tick(AUTOSAVE_INTERVAL_MS);
    await settle();
    expect(writeSpy).toHaveBeenCalledTimes(2);

    // Once the document is clean (saved), no further snapshots appear.
    act(() => {
      store.markSaved();
    });
    await tick(AUTOSAVE_INTERVAL_MS);
    expect(writeSpy).toHaveBeenCalledTimes(2);
  });

  it('clears a stale snapshot when a save completes while the write is in flight', async () => {
    const store = await createEditorDocument();
    vi.spyOn(autosaveBridge, 'isAvailable').mockReturnValue(true);
    const clearSpy = vi.spyOn(autosaveBridge, 'clear').mockResolvedValue(undefined);
    vi.spyOn(autosaveBridge, 'write').mockImplementation(async () => {
      // Simulates a successful Save landing while the snapshot is in flight.
      store.markContainerSaved();
    });

    act(() => {
      store.transact('Tick test', () => {
        store.update(firstArtboardId(store), { name: 'Tick test' });
      });
    });
    await tick(AUTOSAVE_INTERVAL_MS);
    await settle();

    expect(clearSpy).toHaveBeenCalled();
  });

  it('writes the container snapshot and falls back to JSON only on failure (v38.2)', async () => {
    const store = await createEditorDocument();
    vi.spyOn(autosaveBridge, 'isAvailable').mockReturnValue(true);
    // v51: the real container writer runs for the success case — the demo
    // document carries no asset payloads, so every segment is a plain
    // Uint8Array and no Blob read ever touches the fake clock.
    const containerSpy = vi.spyOn(store, 'serializeContainerWrite');
    const writeSpy = vi.spyOn(autosaveBridge, 'write').mockResolvedValue(undefined);
    vi.spyOn(autosaveBridge, 'clear').mockResolvedValue(undefined);

    act(() => {
      store.transact('Tick test', () => {
        store.update(firstArtboardId(store), { name: 'Tick test' });
      });
    });
    writeSpy.mockClear();
    await tick(AUTOSAVE_INTERVAL_MS);
    await settle();

    // The snapshot went through the container path: PK local-file magic.
    expect(containerSpy).toHaveBeenCalledTimes(1);
    expect(writeSpy).toHaveBeenCalledTimes(1);
    const [, containerBytes] = writeSpy.mock.calls[0] as unknown as [unknown, Uint8Array];
    expect(containerBytes[0]).toBe(0x50);
    expect(containerBytes[1]).toBe(0x4b);

    // Best-effort contract: when the container path refuses (e.g. an
    // unreadable asset), the JSON payload still leaves the building instead
    // of silently skipping the snapshot.
    containerSpy.mockRejectedValueOnce(new Error('unreadable asset'));
    writeSpy.mockClear();
    await tick(AUTOSAVE_INTERVAL_MS);
    await settle();

    expect(writeSpy).toHaveBeenCalledTimes(1);
    const [, fallbackBytes] = writeSpy.mock.calls[0] as unknown as [unknown, Uint8Array];
    expect(fallbackBytes[0]).not.toBe(0x50); // canonical JSON starts with '{'
  });

  it('skips an oversized snapshot instead of assembling it (v52.17)', async () => {
    const store = await createEditorDocument();
    vi.spyOn(autosaveBridge, 'isAvailable').mockReturnValue(true);
    const writeSpy = vi.spyOn(autosaveBridge, 'write').mockResolvedValue(undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // The freeze report's shape: 629 imported photos made the first dirty
    // tail ~1.9 GB of asset bytes — flattening that into ONE Uint8Array on
    // the main thread (plus the same-size IPC copy) is what swapped the
    // whole 16 GB machine to death. The plan's byteLength alone must veto
    // the snapshot BEFORE any buffer is assembled.
    const oversizeWrite = {
      byteLength: AUTOSAVE_MAX_PAYLOAD_BYTES + 1,
      segments: [],
    } as unknown as Awaited<ReturnType<typeof store.serializeContainerWrite>>;
    vi.spyOn(store, 'serializeContainerWrite').mockResolvedValue(oversizeWrite);

    act(() => {
      store.transact('Tick test', () => {
        store.update(firstArtboardId(store), { name: 'Tick test' });
      });
    });
    await tick(AUTOSAVE_INTERVAL_MS);
    await settle();

    // No payload left the building and the skip is explained once.
    expect(writeSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]?.[0]).toContain('autosave skipped');

    // The tick keeps re-planning cheaply every cadence — the warning never
    // repeats and nothing is ever assembled.
    await tick(AUTOSAVE_INTERVAL_MS);
    await settle();
    expect(writeSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});
