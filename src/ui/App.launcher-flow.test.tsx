// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDocumentWithArtboard, DocumentStore } from '../engine';
import {
  nativeProjectFileBridge,
  type NativeProjectFileRef,
  type NativeRecentProject,
} from '../shell/native-project-file';
import { blobToBytes } from './editor-session';
import { App } from './App';

type StudioDebug = {
  readonly store: DocumentStore;
};

interface RuntimeGlobals {
  __TAURI_INTERNALS__?: {
    invoke?: unknown;
  };
  __studio?: StudioDebug;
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

function nativeFile(token: string, fileName: string): NativeProjectFileRef {
  return { token, fileName };
}

function recent(overrides: Partial<NativeRecentProject> = {}): NativeRecentProject {
  return {
    recordId: 'recent-1',
    displayName: 'Landing',
    fileName: 'Landing.studio',
    lastOpenedAt: Date.UTC(2026, 9, 20),
    lastSavedAt: null,
    state: 'available',
    ...overrides,
  };
}

/** v51.4: the console reports of every [Studio][OpenTrace] line emitted so far. */
function openTraceReports(): Array<Record<string, unknown>> {
  return vi
    .mocked(console.info)
    .mock.calls.filter((call) => call[0] === '[Studio][OpenTrace]')
    .map((call) => call[1] as Record<string, unknown>);
}

function spyOpenTrace(): void {
  vi.spyOn(console, 'info').mockImplementation(() => {});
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

/**
 * v51.6: the native open reads byte RANGES (projectFileSize +
 * readProjectRange) instead of one whole-file read — serve windows of the
 * payload the same way the Rust command does (EOF-clamped).
 */
function mockRangedProjectBytes(bytes: Uint8Array): void {
  vi.spyOn(nativeProjectFileBridge, 'projectFileSize').mockResolvedValue(bytes.length);
  vi.spyOn(nativeProjectFileBridge, 'readProjectRange').mockImplementation(
    async (_file, offset, length) => bytes.subarray(offset, offset + length),
  );
}

describe('Start Center flows', () => {
  it('keeps New dimensionless until the user submits a selected preset', async () => {
    await renderApp();

    expect(container?.querySelector('.stage')).toBeNull();
    expect(container?.querySelector('.stage-canvas')).toBeNull();
    await click('[data-testid="start-empty-new"]');
    expect(container?.querySelector('.new-document-dialog')).not.toBeNull();
    expect(container?.querySelector('.stage')).toBeNull();
    expect(container?.querySelector('.stage-canvas')).toBeNull();

    const mobile = [...(container?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])].find(
      (option) => option.textContent?.includes('Mobile'),
    );
    if (mobile === undefined) throw new Error('Mobile preset was not rendered');
    await act(async () => mobile.click());
    await click('button.modal-primary');

    expect(container?.querySelector('.stage')).not.toBeNull();
    expect(container?.querySelector('.stage-canvas')).not.toBeNull();
    expect(container?.textContent).toContain('Mobile');
  });

  it('opens a native project only after Open succeeds', async () => {
    enableNativeRuntime();
    spyOpenTrace();
    vi.spyOn(nativeProjectFileBridge, 'listRecentProjects').mockResolvedValue([]);
    vi.spyOn(nativeProjectFileBridge, 'recordRecentProject').mockResolvedValue([]);
    const file = nativeFile('open-1', 'Opened.studio');
    const begin = vi
      .spyOn(nativeProjectFileBridge, 'beginOpenProject')
      .mockResolvedValue(file);
    // v51: the read is a separate bridge step and runs under the loader.
    // v51.6: that step is the ranged reader (size + byte ranges).
    mockRangedProjectBytes(await projectBytes('Opened project', 'Opened artboard'));

    await renderApp();
    await flush();
    expect(container?.querySelector('.stage')).toBeNull();
    await click('[data-testid="start-empty-open"]');
    await flush();

    expect(begin).toHaveBeenCalledOnce();
    expect(container?.querySelector('.stage')).not.toBeNull();
    expect(container?.textContent).toContain('Opened artboard');
    // v51.4: a Start Center open reports the same OpenTrace line as an
    // in-editor open — read (the native IPC byte read) + parse (container
    // open and asset registration).
    const traces = openTraceReports();
    expect(traces).toHaveLength(1);
    expect(traces[0]?.file).toBe('Opened.studio');
    expect(traces[0]?.cold).toBe(true);
    const stages = traces[0]?.stagesMs as Record<string, number>;
    expect(typeof stages.read).toBe('number');
    expect(typeof stages.parse).toBe('number');
    expect(typeof traces[0]?.totalMs).toBe('number');
  });

  it('opens an available Recent project into the Editor', async () => {
    enableNativeRuntime();
    spyOpenTrace();
    const file = nativeFile('recent-1', 'Recent.studio');
    vi.spyOn(nativeProjectFileBridge, 'listRecentProjects').mockResolvedValue([recent({ fileName: file.fileName })]);
    vi.spyOn(nativeProjectFileBridge, 'recordRecentProject').mockResolvedValue([]);
    // v51: the recent open is split into registration + read (read under the
    // loader), so both bridge steps are stubbed here.
    const openRecent = vi
      .spyOn(nativeProjectFileBridge, 'beginOpenRecentProject')
      .mockResolvedValue(file);
    mockRangedProjectBytes(await projectBytes('Recent project', 'Recent artboard'));

    await renderApp();
    await flush();
    await click('button[aria-label="Open Recent.studio"]');
    await flush();

    expect(openRecent).toHaveBeenCalledWith('recent-1');
    expect(container?.querySelector('.stage')).not.toBeNull();
    expect(container?.textContent).toContain('Recent artboard');
    // v51.4: the Recent-card open reports its OpenTrace line too.
    const traces = openTraceReports();
    expect(traces).toHaveLength(1);
    expect(traces[0]?.file).toBe('Recent.studio');
    const stages = traces[0]?.stagesMs as Record<string, number>;
    expect(typeof stages.read).toBe('number');
    expect(typeof stages.parse).toBe('number');
  });

  it('keeps a corrupt Open payload in the launcher without creating a session', async () => {
    enableNativeRuntime();
    spyOpenTrace();
    vi.spyOn(nativeProjectFileBridge, 'listRecentProjects').mockResolvedValue([]);
    const begin = vi
      .spyOn(nativeProjectFileBridge, 'beginOpenProject')
      .mockResolvedValue(nativeFile('broken-1', 'Broken.studio'));
    mockRangedProjectBytes(new TextEncoder().encode('{ not valid Studio JSON'));

    await renderApp();
    await flush();
    await click('[data-testid="start-empty-open"]');
    await flush();

    expect(begin).toHaveBeenCalledOnce();
    expect(container?.querySelector('.stage')).toBeNull();
    expect(container?.querySelector('.stage-canvas')).toBeNull();
    expect(runtimeGlobals.__studio).toBeUndefined();
    expect(container?.querySelector('.app-notice')?.textContent).toContain('Cannot open');
    // v51.4: even a failed open reports its OpenTrace — the line never hides
    // time that was spent (hydrate is the legacy-JSON stage here).
    const traces = openTraceReports();
    expect(traces).toHaveLength(1);
    expect(traces[0]?.file).toBe('Broken.studio');
    const stages = traces[0]?.stagesMs as Record<string, number>;
    expect(typeof stages.hydrate).toBe('number');
  });

  it('shows a missing Recent notification without creating a session', async () => {
    enableNativeRuntime();
    vi.spyOn(nativeProjectFileBridge, 'listRecentProjects').mockResolvedValue([
      recent({ fileName: 'Missing.studio', state: 'missing' }),
    ]);

    await renderApp();
    await flush();
    await click('button[aria-label="Show missing project Missing.studio"]');

    expect(container?.querySelector('.stage')).toBeNull();
    expect(container?.querySelector('.app-notice')?.textContent).toContain('Missing.studio');
    expect(container?.querySelector('.app-notice')?.textContent).toContain('not found');
    expect(runtimeGlobals.__studio).toBeUndefined();
  });

  it('deletes a Recent project through the card context menu and confirm', async () => {
    enableNativeRuntime();
    vi.spyOn(nativeProjectFileBridge, 'listRecentProjects').mockResolvedValue([recent()]);
    const openRecent = vi.spyOn(nativeProjectFileBridge, 'openRecentProject');
    const deleteRecent = vi.spyOn(nativeProjectFileBridge, 'deleteRecentProject').mockResolvedValue([]);

    await renderApp();
    await flush();
    const card = container?.querySelector<HTMLElement>('[data-state="available"]');
    if (card === null || card === undefined) throw new Error('project card not found');
    await act(async () => {
      card.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 }),
      );
    });
    const deleteItem = [...document.querySelectorAll('.context-menu-item')].find(
      (element) => element.textContent === 'Delete',
    );
    if (deleteItem === undefined) throw new Error('Delete menu item not found');
    await act(async () => {
      (deleteItem as HTMLButtonElement).click();
    });
    await flush();

    // Two-step confirm: Cancel must not destroy anything.
    await click('[data-testid="start-cancel-delete"]');
    await flush();
    expect(deleteRecent).not.toHaveBeenCalled();

    await act(async () => {
      card.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 }),
      );
    });
    const deleteItemAgain = [...document.querySelectorAll('.context-menu-item')].find(
      (element) => element.textContent === 'Delete',
    );
    if (deleteItemAgain === undefined) throw new Error('Delete menu item not found on reopen');
    await act(async () => {
      (deleteItemAgain as HTMLButtonElement).click();
    });
    await flush();
    await click('[data-testid="start-confirm-delete"]');
    await flush();

    expect(deleteRecent).toHaveBeenCalledWith('recent-1');
    expect(openRecent).not.toHaveBeenCalled();
    expect(container?.querySelector('[data-state="available"]')).toBeNull();
    expect(container?.querySelector('.app-notice')?.textContent).toContain('Deleted Landing.studio');
  });
});
