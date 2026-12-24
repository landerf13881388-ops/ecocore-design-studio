// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDemoStore } from '../app/demo';
import { createRect, fitToRect, worldBoundsOfMany } from '../engine';
import { EditorShell } from './EditorShell';
import { FIT_PADDING, MAX_ZOOM, MIN_ZOOM } from './CanvasStage';

/**
 * v38.1 — the keyboard-level additions on top of the v38 menu bar:
 * Ctrl+A (Select all) and the Shift+1 / Shift+0 zoom jumps.
 * v38.2 — Select all switched to CONTENT semantics (Figma's page-level
 * behaviour selected the artboard sheets themselves; the sheets are the
 * document's canvases here, so Ctrl+A picked nothing useful and Ctrl+A →
 * Delete could wipe the canvas). Assertions read the live DOM (zoom readout,
 * layer rows) and the demo store itself. jsdom has no layout engine, so the
 * canvas reports a fixed 1280×800 rect and the fit expectation is computed
 * with the identical engine math (the CanvasStage.viewhandle pattern).
 */

const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 800;

const originalGetBoundingClientRect = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'getBoundingClientRect',
);

function rectStub(this: Element): DOMRect {
  return {
    x: 0,
    y: 0,
    width: STAGE_WIDTH,
    height: STAGE_HEIGHT,
    top: 0,
    left: 0,
    right: STAGE_WIDTH,
    bottom: STAGE_HEIGHT,
    toJSON: () => ({}),
  } as unknown as DOMRect;
}

beforeAll(() => {
  // jsdom ships neither ResizeObserver nor a 2D canvas backend.
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  HTMLCanvasElement.prototype.getContext = () => null;
  Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: rectStub,
  });
});

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});

afterAll(() => {
  if (originalGetBoundingClientRect !== undefined) {
    Object.defineProperty(
      HTMLElement.prototype,
      'getBoundingClientRect',
      originalGetBoundingClientRect,
    );
  }
});

interface Mounted {
  readonly demo: ReturnType<typeof createDemoStore>;
  readonly container: HTMLDivElement;
  readonly root: Root;
}

async function mountShell(): Promise<Mounted> {
  const demo = createDemoStore();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<EditorShell session={demo} />);
  });
  return { demo, container, root };
}

async function unmountShell(mounted: Mounted): Promise<void> {
  await act(async () => {
    mounted.root.unmount();
  });
  mounted.container.remove();
}

const press = (key: string, init: KeyboardEventInit = {}): void => {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
  );
};

const rootChildren = (demo: ReturnType<typeof createDemoStore>): readonly string[] =>
  demo.store.nodes[demo.store.rootId]?.children ?? [];

/** The zoom readout text, e.g. "62%". */
const zoomText = (container: HTMLDivElement): string =>
  container.querySelector('.zoom-value')?.textContent ?? '';

/** The expected readout after a fit of the demo artboards into 1280×800. */
function expectedFitText(demo: ReturnType<typeof createDemoStore>): string {
  const bounds = worldBoundsOfMany(demo.store.nodes, demo.artboards);
  expect(bounds).not.toBeNull();
  const fit = fitToRect(
    bounds!,
    { width: STAGE_WIDTH, height: STAGE_HEIGHT },
    FIT_PADDING,
    MIN_ZOOM,
    MAX_ZOOM,
  );
  return `${Math.round(fit.zoom * 100)}%`;
}

const selectedIds = (container: HTMLDivElement): readonly (string | undefined)[] =>
  [...container.querySelectorAll<HTMLElement>('.layer-row.is-selected')].map(
    (row) => row.dataset.layerId,
  );

describe('Select all — Ctrl+A (v38.2 content semantics)', () => {
  it('selects the artboards’ content — never the artboard sheets', async () => {
    const mounted = await mountShell();
    expect(rootChildren(mounted.demo)).toHaveLength(2);

    await act(async () => press('a', { code: 'KeyA', ctrlKey: true }));

    // Content of both artboards is in — shapes, texts, and groups as units.
    const selected = selectedIds(mounted.container);
    expect(selected).toContain('nav-bg');
    expect(selected).toContain('headline');
    expect(selected).toContain('card-body');
    expect(selected).toContain('m-hero');
    // The sheets themselves stay out, and group children stay inside groups.
    expect(selected.some((id) => id?.startsWith('artboard-'))).toBe(false);
    expect(selected).not.toContain('card-body-surface');

    // …and Delete is a content operation: the canvas survives.
    await act(async () => press('Delete'));
    expect(rootChildren(mounted.demo)).toHaveLength(2);
    expect(mounted.demo.store.nodes['artboard-desktop']?.children ?? []).toHaveLength(0);
    expect(mounted.demo.store.nodes['artboard-mobile']?.children ?? []).toHaveLength(0);
    expect(mounted.container.querySelectorAll('.layer-row.is-selected')).toHaveLength(0);

    await unmountShell(mounted);
  });

  it('includes pasteboard items that are not artboards', async () => {
    const mounted = await mountShell();
    await act(async () => {
      mounted.demo.store.transact('Loose note', () => {
        mounted.demo.store.add(
          createRect({
            id: 'loose-note',
            name: 'Loose note',
            position: { x: -420, y: 120 },
            size: { width: 120, height: 80 },
            fills: [{ type: 'solid', color: '#3B6EF5', opacity: 1 }],
          }),
          mounted.demo.store.rootId,
        );
      });
    });

    await act(async () => press('a', { code: 'KeyA', ctrlKey: true }));

    const selected = selectedIds(mounted.container);
    expect(selected).toContain('loose-note');
    expect(selected).toContain('nav-bg');
    expect(selected.some((id) => id?.startsWith('artboard-'))).toBe(false);

    await unmountShell(mounted);
  });

  it('skips hidden and locked nodes at both levels — sheets and children', async () => {
    const mounted = await mountShell();
    await act(async () => {
      mounted.demo.store.setLocked('nav-bg', true);
      mounted.demo.store.setVisible('card', false);
    });

    await act(async () => press('a', { code: 'KeyA', ctrlKey: true }));

    const selected = selectedIds(mounted.container);
    expect(selected).not.toContain('nav-bg');
    expect(selected).not.toContain('card');
    expect(selected).toContain('nav-rule');
    expect(selected).toContain('card-bar');

    await unmountShell(mounted);
  });

  it('greys the menu item when no content is selectable', async () => {
    const mounted = await mountShell();
    await act(async () => {
      mounted.demo.store.setLocked('artboard-mobile', true);
      mounted.demo.store.setVisible('artboard-desktop', false);
    });

    await act(async () => press('a', { code: 'KeyA', ctrlKey: true }));
    expect(mounted.container.querySelectorAll('.layer-row.is-selected')).toHaveLength(0);

    // The Edit menu reflects the same truth: Select all exists but is greyed.
    await act(async () => {
      mounted.container
        .querySelector<HTMLButtonElement>('[data-testid="menu-trigger-edit"]')!
        .click();
    });
    const selectAll = mounted.container.querySelector<HTMLButtonElement>(
      '[data-testid="menu-item-edit.select-all"]',
    );
    expect(selectAll).not.toBeNull();
    expect(selectAll!.disabled).toBe(true);

    await unmountShell(mounted);
  });

  it('leaves panel-field text selection alone (browser default wins in inputs)', async () => {
    const mounted = await mountShell();
    const input = document.createElement('input');
    input.value = 'type here';
    document.body.appendChild(input);
    input.focus();

    // Ctrl+A aimed at a panel field is not ours to swallow: the shell guard
    // returns before the select-all branch, so no selection change fires.
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'a',
          code: 'KeyA',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(mounted.container.querySelectorAll('.layer-row.is-selected')).toHaveLength(0);

    input.remove();
    await unmountShell(mounted);
  });
});

describe('Zoom jumps — Shift+1 / Shift+0 (v38.1)', () => {
  it('Shift+0 lands the camera on exactly 100%', async () => {
    const mounted = await mountShell();

    await act(async () => press('!', { code: 'Digit1', shiftKey: true }));
    await act(async () => press('0', { code: 'Digit0', shiftKey: true }));

    expect(zoomText(mounted.container)).toBe('100%');
    await unmountShell(mounted);
  });

  it('Shift+1 frames all artboards with the same math as the mount fit', async () => {
    const mounted = await mountShell();

    await act(async () => press('0', { code: 'Digit0', shiftKey: true }));
    expect(zoomText(mounted.container)).toBe('100%');

    await act(async () => press('!', { code: 'Digit1', shiftKey: true }));
    expect(zoomText(mounted.container)).toBe(expectedFitText(mounted.demo));

    await unmountShell(mounted);
  });

  it('does nothing while the command palette owns the keyboard', async () => {
    const mounted = await mountShell();

    await act(async () => press('k', { code: 'KeyK', ctrlKey: true }));
    expect(mounted.container.querySelector('.palette')).not.toBeNull();

    await act(async () => press('!', { code: 'Digit1', shiftKey: true }));
    await act(async () => press('0', { code: 'Digit0', shiftKey: true }));
    expect(mounted.container.querySelector('.palette')).not.toBeNull();
    expect(zoomText(mounted.container)).toBe(expectedFitText(mounted.demo));

    await unmountShell(mounted);
  });

  it('typing a shifted digit into a panel field never zooms', async () => {
    const mounted = await mountShell();
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();

    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '!',
          code: 'Digit1',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(zoomText(mounted.container)).toBe(expectedFitText(mounted.demo));

    input.remove();
    await unmountShell(mounted);
  });

  it('Shift+2 frames exactly the current selection (v39)', async () => {
    const mounted = await mountShell();

    // Select content first (the same Ctrl+A content set), then jump to it.
    await act(async () => press('a', { code: 'KeyA', ctrlKey: true }));
    const targets = selectedIds(mounted.container)
      .filter((id): id is string => id !== undefined)
      .sort();
    expect(targets.length).toBeGreaterThan(0);

    await act(async () => press('@', { code: 'Digit2', shiftKey: true }));

    const bounds = worldBoundsOfMany(mounted.demo.store.nodes, targets);
    expect(bounds).not.toBeNull();
    const fit = fitToRect(
      bounds!,
      { width: STAGE_WIDTH, height: STAGE_HEIGHT },
      FIT_PADDING,
      MIN_ZOOM,
      MAX_ZOOM,
    );
    expect(zoomText(mounted.container)).toBe(`${Math.round(fit.zoom * 100)}%`);

    await unmountShell(mounted);
  });

  it('Shift+2 with an empty selection keeps the camera (v39)', async () => {
    const mounted = await mountShell();
    const before = zoomText(mounted.container);
    expect(before).not.toBe('');

    await act(async () => press('@', { code: 'Digit2', shiftKey: true }));
    expect(zoomText(mounted.container)).toBe(before);

    await unmountShell(mounted);
  });
});

describe('Palette mirrors the new commands (v38.1 / v39)', () => {
  it('lists Select all with Ctrl+A and the zoom jumps with Shift+1 / Shift+0', async () => {
    const mounted = await mountShell();

    await act(async () => press('k', { code: 'KeyK', ctrlKey: true }));
    const palette = mounted.container.querySelector('.palette');
    expect(palette).not.toBeNull();
    expect(palette!.textContent).toContain('Select all');
    expect(palette!.textContent).toContain('Ctrl+A');
    expect(palette!.textContent).toContain('Shift+1');
    expect(palette!.textContent).toContain('Shift+0');

    await unmountShell(mounted);
  });

  it('lists Zoom to selection with Shift+2 once something is selected (v39)', async () => {
    const mounted = await mountShell();

    await act(async () => press('a', { code: 'KeyA', ctrlKey: true }));
    await act(async () => press('k', { code: 'KeyK', ctrlKey: true }));
    const palette = mounted.container.querySelector('.palette');
    expect(palette).not.toBeNull();

    // The palette caps at 24 visible rows and selection-dependent commands
    // fill them first — type the filter query to surface the View entries.
    const input = palette!.querySelector('input');
    expect(input).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input!, 'zoom');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });

    expect(mounted.container.querySelector('.palette')!.textContent).toContain(
      'Zoom to selection',
    );
    expect(mounted.container.querySelector('.palette')!.textContent).toContain('Shift+2');

    await unmountShell(mounted);
  });
});
