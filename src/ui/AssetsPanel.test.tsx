// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDocument, type LibraryEntry } from '../engine/document/document';
import { DocumentStore } from '../engine/document/store';
import { AssetsPanel } from './AssetsPanel';

/**
 * v47: Assets panel behaviour — selection model (click / ctrl / shift),
 * Place and Remove wiring, drag payload, and the empty state. The store is
 * real; only the object-URL thumbnails come from the environment (jsdom has
 * no createObjectURL, so tiles render the broken placeholder — the thumb
 * path itself is browser-only).
 */

const ENTRIES: LibraryEntry[] = [
  { assetId: 'sha256:a', name: 'alpha', mime: 'image/png', width: 10, height: 20, byteLength: 4 },
  { assetId: 'sha256:b', name: 'beta', mime: 'image/png', width: 30, height: 40, byteLength: 4 },
  { assetId: 'sha256:c', name: 'gamma', mime: 'image/svg+xml', width: 50, height: 60, byteLength: 4 },
];

let container: HTMLDivElement;
let root: Root;
let store: DocumentStore;
let placed: string[][];

function renderPanel(): void {
  act(() => {
    root.render(<AssetsPanel store={store} onPlace={(ids) => placed.push([...ids])} />);
  });
}

function tiles(): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('.asset-tile')];
}

function clickTile(index: number, modifiers: Partial<{ ctrl: boolean; shift: boolean; meta: boolean }> = {}): void {
  const tile = tiles()[index];
  if (tile === undefined) throw new Error(`no tile at ${index}`);
  act(() => {
    tile.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        ctrlKey: modifiers.ctrl ?? false,
        metaKey: modifiers.meta ?? false,
        shiftKey: modifiers.shift ?? false,
      }),
    );
  });
}

function button(label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll<HTMLButtonElement>('.assets-action')].find(
    (candidate) => candidate.textContent?.includes(label),
  );
  if (button === undefined) throw new Error(`no button ${label}`);
  return button;
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  store = new DocumentStore({ document: createDocument() });
  store.addToLibrary(ENTRIES);
  placed = [];
  renderPanel();
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe('AssetsPanel', () => {
  it('renders one tile per library entry with its name', () => {
    expect(tiles()).toHaveLength(3);
    const names = tiles().map((tile) => tile.querySelector('.asset-name')?.textContent);
    expect(names).toEqual(['alpha', 'beta', 'gamma']);
    expect(container.querySelector('.panel-count')?.textContent).toBe('3 items');
  });

  it('shows the empty state when the library is empty', async () => {
    await act(async () => {
      root.unmount();
    });
    store = new DocumentStore({ document: createDocument() });
    root = createRoot(container);
    act(() => {
      root.render(<AssetsPanel store={store} onPlace={() => {}} />);
    });
    expect(container.querySelector('.assets-empty')).not.toBeNull();
    expect(button('Place').disabled).toBe(true);
  });

  it('click selects one, ctrl+click toggles, shift+click ranges', () => {
    clickTile(0);
    expect(tiles()[0]?.className).toContain('is-selected');
    expect(tiles()[1]?.className).not.toContain('is-selected');

    clickTile(2, { ctrl: true });
    expect(tiles()[0]?.className).toContain('is-selected');
    expect(tiles()[2]?.className).toContain('is-selected');

    clickTile(0, { ctrl: true });
    expect(tiles()[0]?.className).not.toContain('is-selected');
    expect(tiles()[2]?.className).toContain('is-selected');

    clickTile(0);
    clickTile(2, { shift: true });
    const selected = tiles().filter((tile) => tile.className.includes('is-selected'));
    expect(selected).toHaveLength(3);
  });

  it('Place places the selection; with no selection it places everything', () => {
    clickTile(1);
    act(() => {
      button('Place').click();
    });
    expect(placed).toEqual([['sha256:b']]);

    act(() => {
      tiles()[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    // Selection now = beta only (plain click replaced). Place-all needs an
    // empty selection — clear it via Remove on empty? Instead simulate the
    // no-selection state directly:
    clickTile(1);
    clickTile(1, { ctrl: true });
    expect(tiles().every((tile) => !tile.className.includes('is-selected'))).toBe(true);
    act(() => {
      button('Place').click();
    });
    expect(placed.at(-1)).toEqual(['sha256:a', 'sha256:b', 'sha256:c']);
  });

  it('Remove drops the selection from the store and clears the tiles', () => {
    clickTile(0);
    clickTile(2, { ctrl: true });
    act(() => {
      button('Remove').click();
    });
    expect(store.library.map((entry) => entry.assetId)).toEqual(['sha256:b']);
    expect(tiles()).toHaveLength(1);
    expect(placed).toHaveLength(0);
  });

  it('double-click places exactly that entry', () => {
    act(() => {
      tiles()[1]?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(placed).toEqual([['sha256:b']]);
  });

  it('dragging a tile publishes the library payload', () => {
    const tile = tiles()[0];
    if (tile === undefined) throw new Error('no tiles rendered');
    const payload = new Map<string, string>();
    // jsdom has no DragEvent constructor — a bubbling MouseEvent carries the
    // same type React listens for; only dataTransfer matters to the handler.
    const event = new MouseEvent('dragstart', { bubbles: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        setData: (type: string, value: string) => payload.set(type, value),
        effectAllowed: 'none',
      },
    });
    act(() => {
      tile.dispatchEvent(event);
    });
    expect(payload.get('application/x-studio-assets')).toBe(JSON.stringify(['sha256:a']));
  });

  it('dragging a tile inside the multi-selection carries the whole selection (v48)', () => {
    clickTile(0);
    clickTile(2, { ctrl: true });
    const tile = tiles()[0];
    if (tile === undefined) throw new Error('no tiles rendered');
    const payload = new Map<string, string>();
    const event = new MouseEvent('dragstart', { bubbles: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        setData: (type: string, value: string) => payload.set(type, value),
        effectAllowed: 'none',
      },
    });
    act(() => {
      tile.dispatchEvent(event);
    });
    expect(payload.get('application/x-studio-assets')).toBe(
      JSON.stringify(['sha256:a', 'sha256:c']),
    );
  });

  it('dragging an unselected tile while other tiles are selected carries only that tile', () => {
    clickTile(0);
    clickTile(1, { ctrl: true });
    const tile = tiles()[2]; // gamma — not part of the selection
    if (tile === undefined) throw new Error('no tiles rendered');
    const payload = new Map<string, string>();
    const event = new MouseEvent('dragstart', { bubbles: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        setData: (type: string, value: string) => payload.set(type, value),
        effectAllowed: 'none',
      },
    });
    act(() => {
      tile.dispatchEvent(event);
    });
    expect(payload.get('application/x-studio-assets')).toBe(JSON.stringify(['sha256:c']));
  });

  it('Delete removes the selection from the focused panel', () => {
    clickTile(0);
    const body = container.querySelector<HTMLElement>('.assets-body');
    if (body === null) throw new Error('no assets body');
    act(() => {
      body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }),
      );
    });
    expect(store.library).toHaveLength(2);
  });
});

describe('AssetsPanel context menu (v50)', () => {
  function contextClickTile(index: number): void {
    const tile = tiles()[index];
    if (tile === undefined) throw new Error(`no tile at ${index}`);
    act(() => {
      tile.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 40,
          clientY: 60,
        }),
      );
    });
  }

  function menuButtons(): HTMLButtonElement[] {
    return [...document.body.querySelectorAll<HTMLButtonElement>('.context-menu-item')];
  }

  function menuContaining(text: string): string | undefined {
    return menuButtons().find((button) => button.textContent === text)?.textContent;
  }

  it('right-click opens Place / Rename / Remove and places through the menu', () => {
    contextClickTile(1);
    const labels = menuButtons().map((button) => button.textContent);
    expect(labels).toContain('Place on canvas');
    expect(labels).toContain('Rename');
    expect(labels).toContain('Remove from Assets');

    act(() => {
      menuButtons().find((button) => button.textContent === 'Place on canvas')?.click();
    });
    expect(placed).toEqual([['sha256:b']]);
    expect(document.body.querySelector('.context-menu')).toBeNull();
  });

  it('menu commands fire exactly once under StrictMode (v50.2 double-import fix)', async () => {
    // Production mounts the app inside <StrictMode> (see main.tsx); React's
    // development build double-invokes state updater functions there. The v50
    // menu handler ran onPlace INSIDE the setMenu updater, so "Place 6 on
    // canvas" placed 12 tiles. Re-mount the panel exactly like main.tsx does
    // and prove the command still fires exactly once.
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    act(() => {
      root.render(
        <StrictMode>
          <AssetsPanel store={store} onPlace={(ids) => placed.push([...ids])} />
        </StrictMode>,
      );
    });

    clickTile(0);
    clickTile(2, { ctrl: true });
    contextClickTile(2);
    act(() => {
      menuButtons().find((button) => button.textContent === 'Place 2 on canvas')?.click();
    });
    expect(placed).toEqual([['sha256:a', 'sha256:c']]);
    expect(document.body.querySelector('.context-menu')).toBeNull();

    contextClickTile(1);
    act(() => {
      menuButtons().find((button) => button.textContent === 'Remove from Assets')?.click();
    });
    expect(store.library.map((entry) => entry.assetId)).toEqual(['sha256:a', 'sha256:c']);
  });

  it('right-click on an unselected tile selects it first', () => {
    clickTile(0);
    contextClickTile(2);
    // The right-click moved the selection to gamma alone.
    act(() => {
      menuButtons().find((button) => button.textContent === 'Place on canvas')?.click();
    });
    expect(placed).toEqual([['sha256:c']]);
  });

  it('right-click inside a multi-selection keeps it and acts on all of it', () => {
    clickTile(0);
    clickTile(2, { ctrl: true });
    contextClickTile(2);
    expect(menuContaining('Remove 2 from Assets')).toBe('Remove 2 from Assets');
    expect(menuContaining('Place 2 on canvas')).toBe('Place 2 on canvas');

    act(() => {
      menuButtons().find((button) => button.textContent === 'Remove 2 from Assets')?.click();
    });
    expect(store.library.map((entry) => entry.assetId)).toEqual(['sha256:b']);
  });

  it('Rename edits the entry name inline and commits on Enter', () => {
    contextClickTile(0);
    act(() => {
      menuButtons().find((button) => button.textContent === 'Rename')?.click();
    });
    const input = container.querySelector<HTMLInputElement>('.asset-rename');
    if (input === null) throw new Error('rename input did not render');
    expect(input.value).toBe('alpha');

    act(() => {
      input.value = 'hero shot';
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    });
    expect(store.library[0]?.name).toBe('hero shot');
    expect(container.querySelector('.asset-rename')).toBeNull();
    expect(tiles()[0]?.querySelector('.asset-name')?.textContent).toBe('hero shot');
  });

  it('Rename cancels on Escape without touching the store', () => {
    contextClickTile(1);
    act(() => {
      menuButtons().find((button) => button.textContent === 'Rename')?.click();
    });
    const input = container.querySelector<HTMLInputElement>('.asset-rename');
    if (input === null) throw new Error('rename input did not render');
    act(() => {
      input.value = 'discarded';
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(store.library[1]?.name).toBe('beta');
  });

  it('an empty rename falls back to the old name', () => {
    contextClickTile(0);
    act(() => {
      menuButtons().find((button) => button.textContent === 'Rename')?.click();
    });
    const input = container.querySelector<HTMLInputElement>('.asset-rename');
    if (input === null) throw new Error('rename input did not render');
    act(() => {
      input.value = '   ';
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    });
    expect(store.library[0]?.name).toBe('alpha');
  });

  it('Rename is disabled for a multi-selection', () => {
    clickTile(0);
    clickTile(1, { ctrl: true });
    contextClickTile(1);
    const rename = menuButtons().find((button) => button.textContent === 'Rename');
    if (rename === undefined) throw new Error('no rename entry');
    expect(rename.disabled).toBe(true);
  });

  it('shift+wheel scrolls the list vertically instead of horizontally', () => {
    const body = container.querySelector<HTMLElement>('.assets-body');
    if (body === null) throw new Error('no assets body');
    body.style.overflowY = 'scroll';
    // jsdom does not lay out, so the scroll height is whatever the test sets.
    Object.defineProperty(body, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(body, 'clientHeight', { value: 400, configurable: true });
    const before = body.scrollTop;
    act(() => {
      body.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          shiftKey: true,
          deltaY: 240,
          deltaX: 0,
        }),
      );
    });
    expect(body.scrollTop).toBeGreaterThan(before);

    // The native (horizontal) default was suppressed on the shift gesture.
    let prevented = false;
    body.addEventListener('wheel', (event) => {
      prevented = event.defaultPrevented;
    });
    body.dispatchEvent(
      new WheelEvent('wheel', { bubbles: true, cancelable: true, shiftKey: true, deltaY: 120 }),
    );
    expect(prevented).toBe(true);
  });

  it('plain wheel events keep their native behaviour', () => {
    const body = container.querySelector<HTMLElement>('.assets-body');
    if (body === null) throw new Error('no assets body');
    const before = body.scrollTop;
    body.dispatchEvent(
      new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 240 }),
    );
    expect(body.scrollTop).toBe(before);
  });
});
