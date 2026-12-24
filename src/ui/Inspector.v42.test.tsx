// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRect, DocumentStore } from '../engine';
import type { GradientPaint } from '../engine';
import { Inspector } from './Inspector';

/**
 * v42 — three user-reported panel fixes:
 *
 * 1. The "Component" section must not render for a plain (non-component)
 *    selection — an empty section header is noise (user report #1).
 * 2. A Solid↔Gradient round-trip must bring back the gradient the layer had
 *    before the Solid switch: same type, geometry and stops (user report #2).
 * 3. Covered in GradientEditor.test.tsx — stop handles drag along the strip.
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

function buttonByText(text: string): HTMLButtonElement {
  const buttons = [...container.querySelectorAll('button')];
  const match = buttons.find((candidate) => candidate.textContent === text);
  if (match === undefined) throw new Error(`no button labelled "${text}"`);
  return match;
}

const CUSTOM_GRADIENT: GradientPaint = {
  type: 'gradient',
  opacity: 1,
  gradient: { type: 'linear', start: { x: 0, y: 1 }, end: { x: 1, y: 0 } },
  stops: [
    { position: 0, color: '#4602AC', alpha: 1 },
    { position: 0.42, color: '#00FF00', alpha: 0.6 },
    { position: 1, color: '#1E90FF', alpha: 1 },
  ],
};

function gradientRectStore(): { store: DocumentStore; rectId: string } {
  const store = new DocumentStore();
  const rect = store.add(
    createRect({
      position: { x: 0, y: 0 },
      size: { width: 200, height: 100 },
      fills: [{ ...CUSTOM_GRADIENT }],
    }),
    store.rootId,
  );
  return { store, rectId: rect.id };
}

describe('Inspector v42 fixes', () => {
  it('hides the Component section for a plain shape and shows it for a Main component', async () => {
    const store = new DocumentStore();
    const rect = store.add(
      createRect({
        position: { x: 0, y: 0 },
        size: { width: 120, height: 80 },
        fills: [{ type: 'solid', color: '#D9D9D9', opacity: 1 }],
      }),
      store.rootId,
    );

    await renderInspector(store, [rect.id]);
    expect(container.querySelector('.component-section')).toBeNull();

    store.createComponent(rect.id, 'Badge');
    await renderInspector(store, [rect.id]);
    const section = container.querySelector('.component-section');
    expect(section).not.toBeNull();
    expect(section?.textContent).toContain('Main');
    expect(section?.textContent).toContain('Badge');
  });

  it('restores the previous gradient after a Solid ↔ Gradient round-trip', async () => {
    const { store, rectId } = gradientRectStore();

    await renderInspector(store, [rectId]);
    await act(async () => {
      buttonByText('Solid').click();
    });
    const asSolid = store.document.nodes[rectId]?.fills?.[0];
    expect(asSolid?.type).toBe('solid');

    await act(async () => {
      buttonByText('Gradient').click();
    });
    const restored = store.document.nodes[rectId]?.fills?.[0];
    expect(restored?.type).toBe('gradient');
    // Same geometry, same stops — nothing reset to the two-stop seed.
    if (restored?.type !== 'gradient') throw new Error('expected a gradient fill');
    expect(restored.gradient).toEqual(CUSTOM_GRADIENT.gradient);
    expect(restored.stops).toEqual(CUSTOM_GRADIENT.stops);
    expect(restored.opacity).toBe(1);
  });

  it('keeps the remembered gradient even after a fill removal round-trip', async () => {
    const { store, rectId } = gradientRectStore();

    await renderInspector(store, [rectId]);
    await act(async () => {
      buttonByText('Solid').click();
    });
    await act(async () => {
      // Remove the solid fill entirely (trash button next to the colour row).
      const remove = [...container.querySelectorAll('button')].find(
        (candidate) => candidate.getAttribute('aria-label') === 'Remove fill',
      );
      remove?.click();
    });
    expect(store.document.nodes[rectId]?.fills?.[0]).toBeUndefined();

    await act(async () => {
      // "Add fill" seeds a solid; switching to Gradient must restore.
      const add = [...container.querySelectorAll('button')].find(
        (candidate) => candidate.textContent === 'Add fill',
      );
      add?.click();
    });
    await act(async () => {
      buttonByText('Gradient').click();
    });
    const restored = store.document.nodes[rectId]?.fills?.[0];
    expect(restored?.type).toBe('gradient');
    if (restored?.type !== 'gradient') throw new Error('expected a gradient fill');
    expect(restored.gradient).toEqual(CUSTOM_GRADIENT.gradient);
    expect(restored.stops).toEqual(CUSTOM_GRADIENT.stops);
  });
});
