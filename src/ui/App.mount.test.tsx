// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createDemoStore } from '../app/demo';
import { EditorShell } from './EditorShell';

beforeAll(() => {
  // jsdom ships neither ResizeObserver nor a 2D canvas backend.
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  HTMLCanvasElement.prototype.getContext = () => null;
});

describe('App mount', () => {
  it('renders the shell without throwing', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<EditorShell session={createDemoStore()} />);
    });

    const text = container.textContent ?? '';
    // v36.5: the topbar no longer carries the brand lockup, so 'Studio' is not
    // in the editor shell anymore — the File trigger owns the top-left slot.
    expect(text).toContain('Layers');
    expect(text).toContain('Inspector');
    expect(text).toContain('Landing / Desktop');
    expect(text).toContain('Landing / Mobile');
    expect(container.querySelector('button[aria-label="Image tool"]')).toBeNull();
    expect(container.querySelector('.doc-name')).toBeNull();
    expect(container.querySelector('button.menu-trigger')).not.toBeNull();
    expect(container.querySelector('button.menu-trigger')?.textContent).toBe('File');
    expect(container.querySelector('.panel-count')?.textContent).toBe('32 layers');
    expect(container.querySelector('button[aria-label="Open project"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Save project"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Save project as"]')).toBeNull();
    expect(container.querySelector('input[aria-label="Choose image file"]')).not.toBeNull();

    const originalAnchorClick = HTMLAnchorElement.prototype.click;
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    HTMLAnchorElement.prototype.click = () => {};
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: () => 'blob:studio-test',
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: () => {},
    });

    try {
      const saveShortcut = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        code: 'KeyS',
        key: 's',
        ctrlKey: true,
      });
      await act(async () => {
        window.dispatchEvent(saveShortcut);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(saveShortcut.defaultPrevented).toBe(true);

      const saveAsShortcut = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        code: 'KeyS',
        key: 's',
        ctrlKey: true,
        shiftKey: true,
      });
      await act(async () => {
        window.dispatchEvent(saveAsShortcut);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(saveAsShortcut.defaultPrevented).toBe(true);
    } finally {
      HTMLAnchorElement.prototype.click = originalAnchorClick;
      Object.defineProperty(URL, 'createObjectURL', {
        configurable: true,
        value: originalCreateObjectUrl,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        configurable: true,
        value: originalRevokeObjectUrl,
      });
    }

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
