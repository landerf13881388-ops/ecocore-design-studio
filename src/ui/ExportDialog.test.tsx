// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExportDialog } from './ExportDialog';
import { DocumentStore } from '../engine';
import { createFrame, createRect, createEllipse } from '../engine';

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
  localStorage.removeItem('studio.export.prefs.v2');
});

const BOARD = 'artboard-board';
const SQUARE = 'square';
const CIRCLE = 'circle';

function buildStore(): { store: DocumentStore; artboards: string[] } {
  const store = new DocumentStore({ freezeSnapshots: false });
  const board = createFrame({
    id: BOARD,
    name: 'Board',
    isArtboard: true,
    size: { width: 800, height: 600 },
    position: { x: 0, y: 0 },
  });
  const square = createRect({
    id: SQUARE,
    name: 'Square',
    parent: BOARD,
    position: { x: 40, y: 40 },
    size: { width: 200, height: 200 },
  });
  const circle = createEllipse({
    id: CIRCLE,
    name: 'Circle',
    parent: BOARD,
    position: { x: 500, y: 300 },
    size: { width: 100, height: 100 },
  });
  store.transact('Build export test scene', () => {
    store.add(board, store.rootId);
    store.add(square, BOARD);
    store.add(circle, BOARD);
  });
  return { store, artboards: [BOARD] };
}

function renderDialog(
  store: DocumentStore,
  artboards: readonly string[],
  selection: readonly string[],
  onReplaceSelection: (ids: readonly string[]) => void = () => {},
): void {
  root.render(
    <ExportDialog
      open
      store={store}
      artboards={artboards}
      selection={selection}
      projectFileName="Test Project.studio"
      onReplaceSelection={onReplaceSelection}
      onClose={() => {}}
      onNotify={() => {}}
    />,
  );
}

function findButton(label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find((candidate) =>
    candidate.textContent?.includes(label),
  );
  if (button === undefined) throw new Error(`Button "${label}" not rendered`);
  return button;
}

describe('Export dialog — the Figma flow', () => {
  it('treats the selection as the export list, one file per layer', async () => {
    const { store, artboards } = buildStore();
    renderDialog(store, artboards, [SQUARE, CIRCLE]);
    await act(async () => {});

    expect(container.textContent).toContain('2 layers selected');
    expect(container.textContent).toContain('Square');
    expect(container.textContent).toContain('Circle');
    expect(container.textContent).toContain('2 layers × 1 setting = 2 files');
    expect(container.textContent).toContain('Square.png');
    expect(container.textContent).toContain('Circle.png');
    expect(findButton('Export 2 files').disabled).toBe(false);
  });

  it('adds a setting row and plans an output per layer per row', async () => {
    const { store, artboards } = buildStore();
    renderDialog(store, artboards, [SQUARE]);
    await act(async () => {});

    await act(async () => findButton('+ Add export setting').click());
    expect(container.textContent).toContain('1 layer × 2 settings = 2 files');
    // The repeat name is numbered instead of silently colliding.
    expect(container.textContent).toContain('Square.png');
    expect(container.textContent).toContain('Square 2.png');
    expect(findButton('Export 2 files').disabled).toBe(false);

    const remove = container.querySelector<HTMLButtonElement>('[aria-label="Remove export setting"]');
    if (remove === null) throw new Error('remove button not rendered');
    await act(async () => remove.click());
    expect(container.textContent).toContain('1 layer × 1 setting = 1 file');
    expect(container.textContent).not.toContain('Square 2.png');
  });

  it('switching a size preset auto-fills the figma suffix', async () => {
    const { store, artboards } = buildStore();
    renderDialog(store, artboards, [SQUARE]);
    await act(async () => {});

    const size = container.querySelector<HTMLSelectElement>('select[aria-label="Size"]');
    if (size === null) throw new Error('size select not rendered');
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(size, '2');
      size.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(container.textContent).toContain('Square@2x.png');
  });

  it('exports the whole canvas when nothing is selected (the normal mode)', async () => {
    const { store, artboards } = buildStore();
    renderDialog(store, artboards, []);
    await act(async () => {});

    expect(container.textContent).toContain('the whole canvas is the export');
    expect(container.textContent).toContain('Board.png');
    expect(findButton('Export 1 file').disabled).toBe(false);
  });

  it('guides instead of exporting when the document has no artboards and nothing is selected', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const loose = createRect({
      id: 'loose',
      name: 'Loose',
      position: { x: 0, y: 0 },
      size: { width: 40, height: 40 },
    });
    store.transact('Build boardless scene', () => {
      store.add(loose, store.rootId);
    });
    renderDialog(store, [], []);
    await act(async () => {});

    expect(container.textContent).toContain('Select layers on the canvas to export them.');
    expect(findButton('Export 0 files').disabled).toBe(true);
  });

  it('offers Frames to PDF whenever artboards exist', async () => {
    const { store, artboards } = buildStore();
    renderDialog(store, artboards, [SQUARE]);
    await act(async () => {});
    expect(findButton('Frames to PDF').disabled).toBe(false);
  });

  it('offers the owning artboard as one flattened image for layers inside it', async () => {
    const { store, artboards } = buildStore();
    const replaceSelection = vi.fn();
    renderDialog(store, artboards, [SQUARE, CIRCLE], replaceSelection);
    await act(async () => {});

    expect(container.textContent).toContain('flattened into one image');
    const switchButton = findButton('Export the whole artboard');
    await act(async () => switchButton.click());
    expect(replaceSelection).toHaveBeenCalledWith([BOARD]);
  });

  it('exports a selected artboard as a single flattened file with no switch hint', async () => {
    const { store, artboards } = buildStore();
    renderDialog(store, artboards, [BOARD]);
    await act(async () => {});

    expect(container.textContent).toContain('The whole artboard is selected');
    expect(container.textContent).toContain('Board.png');
    expect(container.querySelector('.export-board-switch')).toBeNull();
    expect(findButton('Export 1 file').disabled).toBe(false);
  });

  it('keeps the artboard switch away from pasteboard layers', async () => {
    const { store, artboards } = buildStore();
    const loose = createRect({
      id: 'loose',
      name: 'Loose',
      position: { x: 900, y: 0 },
      size: { width: 80, height: 80 },
    });
    await act(async () => {
      store.transact('Add loose fixture', () => {
        store.add(loose, store.rootId);
      });
    });
    renderDialog(store, artboards, ['loose']);
    await act(async () => {});

    expect(container.textContent).toContain('Loose.png');
    expect(container.querySelector('.export-board-switch')).toBeNull();
  });

  it('allows setting independent custom export filenames in multi-select without mutating layer names', async () => {
    const { store, artboards } = buildStore();
    renderDialog(store, artboards, [SQUARE, CIRCLE]);
    await act(async () => {});

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    const squareInput = container.querySelector<HTMLInputElement>('input[aria-label="File name: Square"]');
    const circleInput = container.querySelector<HTMLInputElement>('input[aria-label="File name: Circle"]');
    if (squareInput === null || circleInput === null) {
      throw new Error('Per-target filename inputs not rendered');
    }

    await act(async () => {
      setter?.call(squareInput, 'hero-card');
      squareInput.dispatchEvent(new Event('input', { bubbles: true }));
      setter?.call(circleInput, 'avatar-badge');
      circleInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    expect(container.textContent).toContain('hero-card.png');
    expect(container.textContent).toContain('avatar-badge.png');
    expect(container.textContent).not.toContain('Square.png');
    expect(store.require(SQUARE).name).toBe('Square');
    expect(store.require(CIRCLE).name).toBe('Circle');

    // Resetting Square restores its original name while keeping Circle's custom name.
    const resetSquare = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Reset to layer name: Square"]',
    );
    if (resetSquare === null) throw new Error('Reset button not rendered');
    await act(async () => resetSquare.click());

    expect(container.textContent).toContain('Square.png');
    expect(container.textContent).toContain('avatar-badge.png');
  });

  it('supports custom filename for a single artboard and falls back when cleared', async () => {
    const { store, artboards } = buildStore();
    renderDialog(store, artboards, [BOARD]);
    await act(async () => {});

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    const boardInput = container.querySelector<HTMLInputElement>('input[aria-label="File name: Board"]');
    if (boardInput === null) throw new Error('Board filename input not rendered');

    await act(async () => {
      setter?.call(boardInput, 'landing-desktop');
      boardInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.textContent).toContain('landing-desktop.png');

    await act(async () => {
      setter?.call(boardInput, '   ');
      boardInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.textContent).toContain('Board.png');
  });
});
