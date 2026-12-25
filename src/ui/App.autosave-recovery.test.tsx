// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocumentWithArtboard, DocumentStore } from '../engine';
import { nativeProjectFileBridge, type NativeRecentProject } from '../shell/native-project-file';
import { autosaveBridge, type AutosaveSnapshot } from '../shell/autosave';
import { blobToBytes } from './editor-session';
import { App } from './App';

interface RuntimeGlobals {
  __TAURI_INTERNALS__?: {
    invoke?: unknown;
  };
  __studio?: unknown;
}

const runtimeGlobals = globalThis as unknown as RuntimeGlobals;
let previousTauriInternals: RuntimeGlobals['__TAURI_INTERNALS__'];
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

afterEach(async () => {
  if (root !== null) {
    await act(async () => root?.unmount());
  }
  container?.remove();
  root = null;
  container = null;
  delete runtimeGlobals.__studio;
  if (previousTauriInternals === undefined) delete runtimeGlobals.__TAURI_INTERNALS__;
  else runtimeGlobals.__TAURI_INTERNALS__ = previousTauriInternals;
  vi.restoreAllMocks();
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
    root?.render(<App />);
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function click(selector: string): Promise<void> {
  if (container === null) throw new Error('App has not been rendered');
  const button = container.querySelector<HTMLButtonElement>(selector);
  if (button === null) throw new Error(`Button not found: ${selector}`);
  await act(async () => {
    button.click();
  });
}

async function projectBytes(name: string, artboardName: string): Promise<Uint8Array> {
  const source = createDocumentWithArtboard({
    documentName: name,
    artboardName,
    width: 800,
    height: 600,
  });
  const store = new DocumentStore({ document: source.document });
  const payload = await store.serializeContainer();
  return blobToBytes(payload);
}

function snapshot(bytes: Uint8Array, displayName = 'Crashed.studio'): AutosaveSnapshot {
  return {
    meta: { schemaVersion: 1, savedAt: Date.UTC(2026, 9, 30, 8, 15), displayName },
    bytes,
  };
}

function recent(): NativeRecentProject {
  return {
    recordId: 'recent-1',
    displayName: 'Landing',
    fileName: 'Landing.studio',
    lastOpenedAt: Date.UTC(2026, 9, 20),
    lastSavedAt: null,
    state: 'available',
  };
}

/**
 * v51.6: the Recent open reads byte RANGES (projectFileSize +
 * readProjectRange) instead of one whole-file read — serve windows of the
 * payload the same way the Rust command does (EOF-clamped).
 */
function mockRangedProjectBytes(bytes: Uint8Array): void {
  vi.spyOn(nativeProjectFileBridge, 'projectFileSize').mockResolvedValue(bytes.length);
  vi.spyOn(nativeProjectFileBridge, 'readProjectRange').mockImplementation(
    async (_file, offset, length) => bytes.subarray(offset, offset + length),
  );
}

describe('Start Center autosave recovery', () => {
  let readSpy: ReturnType<typeof vi.spyOn>;
  let clearSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    readSpy = vi.spyOn(autosaveBridge, 'read').mockResolvedValue(null);
    clearSpy = vi.spyOn(autosaveBridge, 'clear').mockResolvedValue(undefined);
  });

  it('offers the recovery card when a snapshot exists', async () => {
    readSpy.mockResolvedValue(snapshot(await projectBytes('Crashed work', 'Crashed artboard')));

    await renderApp();
    await flush();

    expect(container?.querySelector('[data-testid="recovery-accept"]')).not.toBeNull();
    expect(container?.querySelector('[data-testid="recovery-discard"]')).not.toBeNull();
    expect(container?.textContent).toContain('Unsaved recovery snapshot found');
    expect(container?.textContent).toContain('Crashed.studio');
    expect(container?.textContent).toContain('Autosaved');
  });

  it('shows no recovery card without a snapshot', async () => {
    readSpy.mockResolvedValue(null);

    await renderApp();
    await flush();

    expect(container?.querySelector('[data-testid="recovery-accept"]')).toBeNull();
    expect(container?.textContent).not.toContain('Unsaved recovery snapshot found');
  });

  it('recovers the snapshot into the editor and clears the slot', async () => {
    readSpy.mockResolvedValue(
      snapshot(await projectBytes('Recovered project', 'Recovered artboard')),
    );

    await renderApp();
    await flush();
    await click('[data-testid="recovery-accept"]');
    await flush();

    expect(container?.querySelector('.stage')).not.toBeNull();
    expect(container?.textContent).toContain('Recovered artboard');
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps the offer when the snapshot cannot be opened', async () => {
    readSpy.mockResolvedValue(snapshot(new Uint8Array([1, 2, 3]), 'Broken.studio'));

    await renderApp();
    await flush();
    await click('[data-testid="recovery-accept"]');
    await flush();

    expect(container?.querySelector('.stage')).toBeNull();
    expect(clearSpy).not.toHaveBeenCalled();
    expect(container?.textContent).toContain('Cannot open project');
    expect(container?.querySelector('[data-testid="recovery-accept"]')).not.toBeNull();
  });

  it('requires two clicks before the snapshot is discarded', async () => {
    readSpy.mockResolvedValue(snapshot(await projectBytes('Pending', 'Pending artboard')));

    await renderApp();
    await flush();

    await click('[data-testid="recovery-discard"]');
    expect(clearSpy).not.toHaveBeenCalled();
    expect(container?.querySelector('[data-testid="recovery-discard"]')?.textContent).toContain(
      'Discard?',
    );

    await click('[data-testid="recovery-discard"]');
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(container?.querySelector('[data-testid="recovery-accept"]')).toBeNull();
  });

  it('gates New behind the pending recovery and explains why', async () => {
    readSpy.mockResolvedValue(snapshot(await projectBytes('Pending', 'Pending artboard')));

    await renderApp();
    await flush();
    await click('[data-testid="start-empty-new"]');

    expect(container?.querySelector('.new-document-dialog')).toBeNull();
    expect(container?.textContent).toContain('Resolve the recovered snapshot first');

    await click('[data-testid="recovery-discard"]');
    await click('[data-testid="recovery-discard"]');
    await click('[data-testid="start-empty-new"]');
    expect(container?.querySelector('.new-document-dialog')).not.toBeNull();
  });

  it('gates Recent projects behind the pending recovery', async () => {
    readSpy.mockResolvedValue(snapshot(await projectBytes('Pending', 'Pending artboard')));
    enableNativeRuntime();
    vi.spyOn(nativeProjectFileBridge, 'listRecentProjects').mockResolvedValue([recent()]);
    vi.spyOn(nativeProjectFileBridge, 'recordRecentProject').mockResolvedValue([]);
    // v51: the recent open is split into registration + read (read under the
    // loader), so both bridge steps are stubbed here.
    const openRecent = vi
      .spyOn(nativeProjectFileBridge, 'beginOpenRecentProject')
      .mockResolvedValue({ token: 'recent-1', fileName: 'Landing.studio' });
    mockRangedProjectBytes(await projectBytes('Landing', 'Landing artboard'));

    await renderApp();
    await flush();
    await click('button[aria-label="Open Landing.studio"]');
    await flush();

    expect(openRecent).not.toHaveBeenCalled();
    expect(container?.querySelector('.stage')).toBeNull();
    expect(container?.textContent).toContain('Resolve the recovered snapshot first');

    await click('[data-testid="recovery-discard"]');
    await click('[data-testid="recovery-discard"]');
    await click('button[aria-label="Open Landing.studio"]');
    await flush();
    expect(openRecent).toHaveBeenCalledTimes(1);
    expect(container?.querySelector('.stage')).not.toBeNull();
  });
});
