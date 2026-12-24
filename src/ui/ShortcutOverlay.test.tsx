// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ShortcutOverlay } from './ShortcutOverlay';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('ShortcutOverlay', () => {
  it('renders nothing while closed', async () => {
    await act(async () => {
      root.render(<ShortcutOverlay open={false} onClose={() => {}} />);
    });
    expect(container.querySelector('.shortcuts')).toBeNull();
  });

  it('lists every shortcut group including the palette itself', async () => {
    await act(async () => {
      root.render(<ShortcutOverlay open onClose={() => {}} />);
    });
    const text = container.textContent ?? '';
    for (const group of ['Tools', 'File', 'Edit', 'Object', 'View']) {
      expect(text).toContain(group);
    }
    expect(text).toContain('Command palette');
    expect(text).toContain('Ctrl+K');
    expect(text).toContain('Duplicate');
    // Align & distribute shortcuts (Figma-compatible).
    expect(text).toContain('Alt+A / H / D');
    expect(text).toContain('Alt+W / S / X');
    expect(text).toContain('Ctrl+Alt+H');
    expect(text).toContain('Ctrl+Alt+V');
    // Proportional resize gesture (v32).
    expect(text).toContain('Resize / scale keeping proportions');
    // v38.1: the new keyboard commands are documented in the overlay too.
    expect(text).toContain('Select all');
    expect(text).toContain('Ctrl+A');
    expect(text).toContain('Zoom to fit');
    expect(text).toContain('Shift+1');
    expect(text).toContain('Shift+0');
    expect(text).toContain('Ctrl+,');
  });

  it('closes on Escape', async () => {
    let closed = false;
    await act(async () => {
      root.render(<ShortcutOverlay open onClose={() => (closed = true)} />);
    });
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(closed).toBe(true);
  });
});
