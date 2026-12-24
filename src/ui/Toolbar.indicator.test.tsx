// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { useState } from 'react';
import { Toolbar } from './Toolbar';

/**
 * v25 — the Apple-style sliding tool switch. jsdom has no layout engine, so
 * offsetLeft/offsetWidth are faked here: each .canvas-tool button reports a
 * 32px width and an (index × 34) offset — the real rail's 32px button +
 * 2px gap rhythm. The fake is installed before mounting and restored after
 * each test so other suites keep the stock jsdom behavior (0×0 → no pill).
 */

const originalOffsetLeft = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetLeft');
const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');

function installLayoutFake() {
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('canvas-tool') ? 32 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
    configurable: true,
    get(this: HTMLElement) {
      if (!this.classList.contains('canvas-tool')) return 0;
      const tools = Array.from(this.parentElement?.children ?? []).filter((el) =>
        el.classList.contains('canvas-tool'),
      );
      return tools.indexOf(this) * 34;
    },
  });
}

function restoreLayoutFake() {
  for (const [key, descriptor] of [
    ['offsetLeft', originalOffsetLeft],
    ['offsetWidth', originalOffsetWidth],
  ] as const) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, key);
  }
}

/** Controlled host — the real rail is controlled by CanvasStage's tool state. */
function Host() {
  const [tool, setTool] = useState('select');
  const [shapeKind, setShapeKind] = useState('triangle');
  return (
    <Toolbar
      tool={tool as never}
      onToolChange={(next) => setTool(next)}
      shapeKind={shapeKind as never}
      onShapeKindChange={(kind) => setShapeKind(kind)}
    />
  );
}

afterEach(() => {
  restoreLayoutFake();
  document.body.innerHTML = '';
});

describe('Toolbar sliding tool indicator (v25 Apple-style switch)', () => {
  it('mounts directly at the active slot without an entrance slide', () => {
    installLayoutFake();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<Host />);
    });

    const thumb = container.querySelector<HTMLElement>('[data-testid="tool-indicator"]');
    expect(thumb).not.toBeNull();
    // "select" is slot 0 → x 0. The style carries the final spot on mount.
    expect(thumb?.style.transform).toBe('translateX(0px)');
    expect(thumb?.style.width).toBe('32px');

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('glides to the clicked tool slot (transform tracks the slot offset)', async () => {
    installLayoutFake();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<Host />);
    });

    // v63.0: Scale (K) is slot 1 (34px) right after Select (V); Pan is slot 2 (68px).
    const scale = container.querySelector<HTMLButtonElement>('button[aria-label="Scale tool"]');
    expect(scale).not.toBeNull();
    await act(async () => {
      scale?.click();
    });

    const thumb = container.querySelector<HTMLElement>('[data-testid="tool-indicator"]');
    expect(thumb?.style.transform).toBe('translateX(34px)');
    expect(scale?.getAttribute('aria-pressed')).toBe('true');

    const pan = container.querySelector<HTMLButtonElement>('button[aria-label="Pan tool"]');
    expect(pan).not.toBeNull();
    await act(async () => {
      pan?.click();
    });
    expect(thumb?.style.transform).toBe('translateX(68px)');
    expect(pan?.getAttribute('aria-pressed')).toBe('true');

    // …and back to slot 0 (select) — the pill follows both directions.
    const select = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    await act(async () => {
      select?.click();
    });
    expect(thumb?.style.transform).toBe('translateX(0px)');

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('v36.8: offers no standalone rectangle/ellipse buttons — the flyout owns them', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<Host />);
    });

    expect(container.querySelector('button[aria-label="Rectangle tool"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Ellipse tool"]')).toBeNull();
    // 3 plain (Select, Scale, Pan) + 1 shapes trigger + 4 tail tools = 8.
    expect(container.querySelectorAll('.canvas-tool').length).toBe(8);

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('renders no pill when layout is unavailable (jsdom 0×0 guard)', () => {
    // No layout fake installed: offsetWidth reports 0 → the pill must be
    // skipped rather than rendered collapsed at the rail origin.
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<Host />);
    });

    expect(container.querySelector('[data-testid="tool-indicator"]')).toBeNull();
    // The rail itself still works: every tool button is present, including
    // the v36.7 Shapes flyout trigger and v63.0 Scale (K) tool (8 slots).

    act(() => {
      root.unmount();
    });
    container.remove();
  });
});
