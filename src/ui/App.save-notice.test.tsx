// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createDemoStore } from '../app/demo';
import { EditorShell } from './EditorShell';
import type { ProjectFileHandle, ProjectFilePicker, ProjectWritableFile } from './project-file';

function fileHandle(
  name: string,
  write: (data: Blob | Uint8Array) => Promise<void>,
): ProjectFileHandle {
  const writable: ProjectWritableFile = {
    write,
    close: async () => {},
    abort: async () => {},
  };
  return {
    kind: 'file',
    name,
    createWritable: async () => writable,
  };
}

function installSavePicker(
  picker: NonNullable<ProjectFilePicker['showSaveFilePicker']>,
): () => void {
  const browser = globalThis as unknown as ProjectFilePicker;
  const previous = browser.showSaveFilePicker;
  browser.showSaveFilePicker = picker;
  return () => {
    if (previous === undefined) delete browser.showSaveFilePicker;
    else browser.showSaveFilePicker = previous;
  };
}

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
    await act(async () => {
      root?.unmount();
    });
  }
  container?.remove();
  root = null;
  container = null;
});

async function renderApp(): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<EditorShell session={createDemoStore()} />);
  });
}

async function clickSaveMenuItem(): Promise<void> {
  if (container === null) throw new Error('App has not been rendered');
  const trigger = container.querySelector<HTMLButtonElement>('button.menu-trigger');
  if (trigger === null) throw new Error('File menu trigger was not rendered');

  await act(async () => {
    trigger.click();
  });

  const save = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.querySelector('span')?.textContent === 'Save',
  );
  if (save === undefined) throw new Error('Save menu item was not rendered');

  await act(async () => {
    save.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('save notifications', () => {
  it('shows a bottom-left Saved notice after a successful file save', async () => {
    let writtenBytes = 0;
    const handle = fileHandle('Canvas.studio', async (data) => {
      // v49: Save streams multiple ZIP segments (headers, payloads, central
      // directory) — count every one of them.
      writtenBytes += data instanceof Blob ? data.size : data.byteLength;
    });
    const restorePicker = installSavePicker(async () => handle);

    try {
      await renderApp();
      await clickSaveMenuItem();

      expect(writtenBytes).toBeGreaterThan(0);
      expect(container?.querySelector('.app-notice')?.textContent).toContain('Saved Canvas.studio');
      expect(container?.querySelector('.app-notice')?.getAttribute('role')).toBe('status');
    } finally {
      restorePicker();
    }
  });

  it('shows a bottom-left Save failed notice after a file write error', async () => {
    const failure = new Error('disk full');
    const handle = fileHandle('Broken.studio', async () => {
      throw failure;
    });
    const restorePicker = installSavePicker(async () => handle);

    try {
      await renderApp();
      await clickSaveMenuItem();

      expect(container?.querySelector('.app-notice')?.textContent).toContain('Save failed: disk full');
      expect(container?.querySelector('.app-notice')?.getAttribute('role')).toBe('alert');
    } finally {
      restorePicker();
    }
  });
});
