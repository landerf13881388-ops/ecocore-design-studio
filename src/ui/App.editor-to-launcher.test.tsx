// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DocumentStore } from '../engine';
import {
  nativeProjectFileBridge,
  type NativeProjectFileRef,
} from '../shell/native-project-file';
import type { EditorSession } from './editor-session';
import { App } from './App';

type StudioDebug = {
  readonly session: EditorSession;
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
  vi.spyOn(nativeProjectFileBridge, 'listRecentProjects').mockResolvedValue([]);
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
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function createProject(): Promise<{ session: EditorSession; store: DocumentStore }> {
  await click('[data-testid="start-empty-new"]');
  await click('button.modal-primary');
  await flush();
  const debug = runtimeGlobals.__studio;
  if (debug === undefined) throw new Error('Editor session was not mounted');
  return debug;
}

async function makeDirty(store: DocumentStore): Promise<void> {
  await act(async () => {
    store.renameDocument(`${store.document.name} changed`);
  });
}

async function requestCloseProject(): Promise<void> {
  await click('.menu-trigger');
  if (container === null) throw new Error('App has not been rendered');
  const command = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.includes('Close project'),
  );
  if (command === undefined) throw new Error('Close project command was not rendered');
  await act(async () => {
    command.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function nativeFile(): NativeProjectFileRef {
  return { token: 'close-project-file', fileName: 'Close-project.studio' };
}

describe('Editor to Launcher dirty guard', () => {
  it('keeps the same session and store when Dirty is cancelled', async () => {
    enableNativeRuntime();
    await renderApp();
    const original = await createProject();
    await makeDirty(original.store);

    await requestCloseProject();
    expect(container?.querySelector('[data-testid="close-project-save"]')).not.toBeNull();
    await click('[data-testid="close-project-cancel"]');

    expect(container?.querySelector('[data-testid="studio-launcher"]')).toBeNull();
    expect(container?.querySelector('.stage')).not.toBeNull();
    expect(runtimeGlobals.__studio?.session).toBe(original.session);
    expect(runtimeGlobals.__studio?.store).toBe(original.store);
    expect(original.store.isDirty).toBe(true);
  });

  it('saves through the normal save path before returning to Launcher', async () => {
    enableNativeRuntime();
    const file = nativeFile();
    let resolveSave: ((result: { file: NativeProjectFileRef; fileName: string }) => void) | undefined;
    const saveResult = new Promise<{ file: NativeProjectFileRef; fileName: string }>((resolve) => {
      resolveSave = resolve;
    });
    const saveAs = vi.spyOn(nativeProjectFileBridge, 'saveProjectAsStreamed').mockReturnValue(saveResult);
    vi.spyOn(nativeProjectFileBridge, 'recordRecentProject').mockResolvedValue([]);

    await renderApp();
    const original = await createProject();
    await makeDirty(original.store);
    await requestCloseProject();
    await click('[data-testid="close-project-save"]');

    expect(saveAs).toHaveBeenCalledOnce();
    expect(original.store.isDirty).toBe(true);
    expect(runtimeGlobals.__studio?.session).toBe(original.session);
    expect(container?.querySelector('[data-testid="studio-launcher"]')).toBeNull();
    expect(container?.querySelector('.stage')).not.toBeNull();

    resolveSave?.({ file, fileName: file.fileName });
    await flush();

    expect(original.store.isDirty).toBe(false);
    expect(container?.querySelector('[data-testid="studio-launcher"]')).not.toBeNull();
    expect(container?.querySelector('.stage')).toBeNull();
    expect(runtimeGlobals.__studio).toBeUndefined();
  });

  it('keeps the Editor and dirty store when the guard Save fails', async () => {
    enableNativeRuntime();
    vi.spyOn(nativeProjectFileBridge, 'saveProjectAsStreamed').mockRejectedValue(new Error('disk full'));

    await renderApp();
    const original = await createProject();
    await makeDirty(original.store);
    await requestCloseProject();
    await click('[data-testid="close-project-save"]');

    expect(container?.querySelector('[data-testid="studio-launcher"]')).toBeNull();
    expect(container?.querySelector('.stage')).not.toBeNull();
    expect(container?.querySelector('[data-testid="close-project-save"]')).not.toBeNull();
    expect(container?.querySelector('.app-notice')?.textContent).toContain(
      'Save failed: disk full',
    );
    expect(original.store.isDirty).toBe(true);
  });

  it('discards the dirty session and returns to Launcher without creating a new one', async () => {
    enableNativeRuntime();
    await renderApp();
    const original = await createProject();
    await makeDirty(original.store);
    await requestCloseProject();
    await click('[data-testid="close-project-discard"]');

    expect(container?.querySelector('[data-testid="studio-launcher"]')).not.toBeNull();
    expect(container?.querySelector('.stage')).toBeNull();
    expect(runtimeGlobals.__studio).toBeUndefined();
    expect(original.store.isDirty).toBe(true);
  });

  it('returns a clean Editor directly to Launcher without showing the guard', async () => {
    enableNativeRuntime();
    await renderApp();
    const original = await createProject();

    await requestCloseProject();

    expect(original.store.isDirty).toBe(false);
    expect(container?.querySelector('[data-testid="close-project-save"]')).toBeNull();
    expect(container?.querySelector('[data-testid="studio-launcher"]')).not.toBeNull();
    expect(runtimeGlobals.__studio).toBeUndefined();
  });
});
