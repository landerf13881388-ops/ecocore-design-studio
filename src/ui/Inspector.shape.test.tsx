// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPath, DocumentStore } from '../engine';
import { Inspector } from './Inspector';

/**
 * v36.8 — flyout shapes are parametric solids, not pen paths: the Inspector
 * shows a plain identity line for them and must NOT offer the pen-style
 * "Open path / Close path" surgery (the exact v36.7 feedback). Free-form
 * paths — pen, import, boolean results — keep the toggle untouched.
 */

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  Element.prototype.scrollIntoView = () => {};
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function renderInspector(store: DocumentStore, selection: readonly string[]): Promise<void> {
  await act(async () => {
    root.render(
      <Inspector
        store={store}
        selection={[...selection]}
        onDelete={() => {}}
        onAlign={() => {}}
        onCreateInstance={() => {}}
        onResetInstanceOverrides={() => {}}
        onSyncInstanceStructure={() => {}}
      />,
    );
  });
}

function shapeStore(): { store: DocumentStore; starId: string } {
  const store = new DocumentStore();
  const star = store.add(
    createPath({
      id: 'shape-star',
      shapeKind: 'star',
      contours: [
        {
          points: [
            { x: 0, y: 0 },
            { x: 100, y: 50 },
            { x: 0, y: 100 },
          ],
          closed: true,
        },
      ],
      fills: [{ type: 'solid', color: '#D9D9D9', opacity: 1 }],
      strokes: [],
    }),
    store.rootId,
  );
  return { store, starId: star.id };
}

describe('Inspector shape vs. vector path sections (v36.8)', () => {
  it('a flyout shape shows a Shape identity line with no Open/Close path toggle', async () => {
    const { store, starId } = shapeStore();
    await renderInspector(store, [starId]);

    const section = container.querySelector('.vector-section');
    expect(section).not.toBeNull();
    expect(section?.querySelector('.insp-label')?.textContent).toBe('Shape');
    expect(section?.querySelector('.insp-num')?.textContent).toBe('Star');
    expect(container.querySelector('button[aria-label="Open path"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Close path"]')).toBeNull();
  });

  it('a free-form (pen) path keeps the Vector path section and its toggle', async () => {
    const store = new DocumentStore();
    const path = store.add(
      createPath({
        id: 'pen-loop',
        contours: [
          {
            points: [
              { x: 0, y: 0 },
              { x: 80, y: 0 },
              { x: 40, y: 60 },
            ],
            closed: true,
          },
        ],
      }),
      store.rootId,
    );
    await renderInspector(store, [path.id]);

    const open = container.querySelector<HTMLButtonElement>('button[aria-label="Open path"]');
    expect(open).not.toBeNull();
    expect(container.querySelector('.vector-section .insp-label')?.textContent).toBe(
      'Vector path',
    );
    await act(async () => open!.click());
    // The store actually opened the contour…
    const node = store.getNode(path.id);
    expect(node?.type === 'path' ? node.closed : null).toBe(false);
    // …and the toggle flipped to the closing direction.
    expect(container.querySelector('button[aria-label="Close path"]')).not.toBeNull();
  });
});
