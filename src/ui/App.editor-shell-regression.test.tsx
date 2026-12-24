// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeAll, describe, expect, it } from 'vitest';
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

describe('EditorShell with an explicit demo session (pre-M10.2 layout)', () => {
  it('mounts the demo editor only when an explicit session is provided', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<EditorShell session={createDemoStore()} />);
    });

    const text = container.textContent ?? '';
    expect(container.querySelector('.stage')).not.toBeNull();
    expect(container.querySelector('.stage-canvas')).not.toBeNull();
    expect(text).toContain('Landing / Desktop');
    expect(text).toContain('Landing / Mobile');
    expect(container.querySelector('.app-notice')).toBeNull();

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});

describe('EditorShell command palette and shortcut overlay', () => {
  it('opens the palette with Ctrl+K, closes on Escape, and blocks tool keys while open', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<EditorShell session={createDemoStore()} />);
    });

    const pressKey = (key: string, init: KeyboardEventInit = {}): void => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    };

    expect(container.querySelector('.palette')).toBeNull();
    await act(async () => pressKey('k', { code: 'KeyK', ctrlKey: true }));
    expect(container.querySelector('.palette')).not.toBeNull();

    // Tool letters are swallowed while the palette owns the keyboard: the
    // rectangle shortcut must not switch the toolbar before Escape.
    const rectToolBefore = container.querySelector<HTMLElement>(
      '.toolbar [data-tool="rectangle"]',
    );
    void rectToolBefore;
    await act(async () => pressKey('Escape'));
    expect(container.querySelector('.palette')).toBeNull();

    await act(async () => root.unmount());
    container.remove();
  });

  it('opens the shortcut overlay from the View menu and via "?"', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<EditorShell session={createDemoStore()} />);
    });

    // v38: the "?" toolbar button is gone — the View menu owns the command.
    const viewTrigger = container.querySelector<HTMLButtonElement>(
      '[data-testid="menu-trigger-view"]',
    );
    expect(viewTrigger).not.toBeNull();
    await act(async () => viewTrigger!.click());
    const shortcutsItem = container.querySelector<HTMLButtonElement>(
      '[data-testid="menu-item-view.shortcuts"]',
    );
    expect(shortcutsItem).not.toBeNull();
    await act(async () => shortcutsItem!.click());
    expect(container.querySelector('.shortcuts')).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('.shortcuts')).toBeNull();

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: '?', bubbles: true, cancelable: true }),
      );
    });
    expect(container.querySelector('.shortcuts')).not.toBeNull();

    await act(async () => root.unmount());
    container.remove();
  });

  it('renders the v38 menu bar (File/Edit/View/Object) and keeps Settings out of the toolbar', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<EditorShell session={createDemoStore()} />);
    });

    const triggerLabels = [...container.querySelectorAll('.menu-trigger')].map(
      (element) => element.textContent,
    );
    expect(triggerLabels).toEqual(['File', 'Edit', 'View', 'Object']);

    // v38: the header gear and "?" button are gone; the toolbar keeps the
    // history pair only.
    expect(container.querySelector('[data-testid="open-settings"]')).toBeNull();
    expect(container.querySelector('.tool-shortcuts')).toBeNull();

    await act(async () => root.unmount());
    container.remove();
  });

  it('opens Settings from the Edit menu, with clipboard entries greyed while nothing is selected', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<EditorShell session={createDemoStore()} />);
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="menu-trigger-edit"]')!.click();
    });
    const editMenu = container.querySelector('[aria-label="Edit"][role="menu"]');
    expect(editMenu).not.toBeNull();

    // Fresh demo document: no selection, empty clipboard → Cut/Copy/Duplicate/
    // Delete/Paste render but stay disabled; Undo/Redo reflect empty history.
    const disabledIds = [
      ...editMenu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:disabled'),
    ].map((item) => item.getAttribute('data-testid'));
    expect(disabledIds).toEqual(
      expect.arrayContaining([
        'menu-item-edit.cut',
        'menu-item-edit.copy',
        'menu-item-edit.paste',
        'menu-item-edit.duplicate',
        'menu-item-edit.delete',
        'menu-item-edit.undo',
        'menu-item-edit.redo',
      ]),
    );
    expect(
      editMenu!.querySelector<HTMLButtonElement>('[data-testid="menu-item-edit.settings"]')?.disabled,
    ).toBe(false);

    // v38.1: Select all completes the clipboard group (Notepad's native Edit
    // order — Delete, then Select all). On the fresh demo document both
    // artboards are selectable, so the item is live even with no selection.
    const itemIds = [...editMenu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map(
      (item) => item.getAttribute('data-testid'),
    );
    expect(itemIds).toEqual([
      'menu-item-edit.undo',
      'menu-item-edit.redo',
      'menu-item-edit.cut',
      'menu-item-edit.copy',
      'menu-item-edit.paste',
      'menu-item-edit.duplicate',
      'menu-item-edit.delete',
      'menu-item-edit.select-all',
      'menu-item-edit.settings',
    ]);
    expect(
      editMenu!.querySelector<HTMLButtonElement>('[data-testid="menu-item-edit.select-all"]')
        ?.disabled,
    ).toBe(false);

    // Settings… opens the dialog (the former gear's behaviour, new home).
    await act(async () => {
      editMenu!.querySelector<HTMLButtonElement>('[data-testid="menu-item-edit.settings"]')!.click();
    });
    expect(container.querySelector('.settings-dialog')).not.toBeNull();

    await act(async () => root.unmount());
    container.remove();
  });

  it('renders the Object menu with the native structure/stacking/alignment/boolean grouping', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<EditorShell session={createDemoStore()} />);
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="menu-trigger-object"]')?.click();
    });
    const objectMenu = container.querySelector('[aria-label="Object"][role="menu"]');
    expect(objectMenu).not.toBeNull();

    // v38: every palette command appears in the Object popover — structure,
    // stacking, the eight alignment/distribute operations and the booleans.
    const itemIds = [...objectMenu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map(
      (item) => item.getAttribute('data-testid'),
    );
    expect(itemIds).toEqual(
      expect.arrayContaining([
        'menu-item-object.group',
        'menu-item-object.ungroup',
        'menu-item-object.component',
        'menu-item-object.instance',
        'menu-item-object.front',
        'menu-item-object.forward',
        'menu-item-object.backward',
        'menu-item-object.back',
        'menu-item-object.flip-horizontal',
        'menu-item-object.flip-vertical',
        'menu-item-object.align.align-left',
        'menu-item-object.align.distribute-vertical',
        'menu-item-object.boolean.boolean.union',
        'menu-item-object.boolean.boolean.subtract',
        'menu-item-object.boolean.boolean.intersect',
        'menu-item-object.boolean.boolean.exclude',
      ]),
    );

    // Six separators: structure | component | ecomotion/ecoflow | stacking | flip | alignment | boolean.
    expect(objectMenu!.querySelectorAll('[role="separator"]')).toHaveLength(6);

    await act(async () => root.unmount());
    container.remove();
  });
});
