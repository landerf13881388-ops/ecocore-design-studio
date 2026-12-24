// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { Toolbar } from './Toolbar';
import { SHAPE_DEFS } from '../engine';

/**
 * v36.7 Shapes flyout: hovering (or clicking) the toolbar slot opens the
 * shape grid; picking a kind arms the Shapes tool with that kind. Timers are
 * faked so the hover open/close grace periods are deterministic. Assertions
 * read the DOM (aria states, titles) — the same contract the real
 * CanvasStage-controlled rail exposes.
 */

describe('Toolbar shapes flyout (v36.7)', () => {
  let container: HTMLDivElement;
  let root: Root;

  // React synthesises pointerenter/leave from pointerover/out, so the tests
  // speak the same dialect the browser does.
  function firePointerOver(element: Element): void {
    element.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
  }

  function firePointerOut(element: Element): void {
    element.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }));
  }

  function fireKeyDown(element: Element, key: string): void {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  async function mount(): Promise<void> {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    function Host(): React.JSX.Element {
      const [tool, setTool] = useState<string>('select');
      const [kind, setKind] = useState<string>('triangle');
      return (
        <Toolbar
          tool={tool as never}
          onToolChange={setTool as never}
          shapeKind={kind as never}
          onShapeKindChange={setKind as never}
        />
      );
    }
    await act(async () => {
      root.render(<Host />);
    });
  }

  function trigger(): HTMLButtonElement {
    const el = container.querySelector<HTMLButtonElement>('[data-testid="tool-shapes-trigger"]');
    if (el === null) throw new Error('Shapes trigger not mounted');
    return el;
  }

  function flyout(): HTMLElement | null {
    return document.body.querySelector<HTMLElement>('[data-testid="shapes-flyout"]');
  }

  /** Settles state updates a dispatched event queued outside act(). */
  async function flush(): Promise<void> {
    await act(async () => {});
  }

  it('opens on hover after the grace delay and lists every shape kind', async () => {
    await mount();
    expect(flyout()).toBeNull();
    firePointerOver(trigger().parentElement as Element);
    expect(flyout()).toBeNull(); // still within the open grace period
    await act(async () => {
      vi.advanceTimersByTime(140);
    });
    const panel = flyout();
    expect(panel).not.toBeNull();
    expect(panel?.querySelectorAll('.shape-kind')).toHaveLength(SHAPE_DEFS.length);
    // Every entry names its shape for tooltips and assistive tech.
    const star = document.body.querySelector<HTMLButtonElement>('[data-testid="shape-kind-star"]');
    expect(star?.getAttribute('title')).toBe('Star');
  });

  it('closes on pointer leave after the close grace period', async () => {
    await mount();
    firePointerOver(trigger().parentElement as Element);
    await act(async () => {
      vi.advanceTimersByTime(140);
    });
    expect(flyout()).not.toBeNull();
    firePointerOut(trigger().parentElement as Element);
    expect(flyout()).not.toBeNull(); // close grace keeps it during the gap
    await act(async () => {
      vi.advanceTimersByTime(180);
    });
    expect(flyout()).toBeNull();
  });

  it('picking a shape arms the Shapes tool with that kind and closes', async () => {
    await mount();
    firePointerOver(trigger().parentElement as Element);
    await act(async () => {
      vi.advanceTimersByTime(140);
    });
    const pentagon = document.body.querySelector<HTMLButtonElement>('[data-testid="shape-kind-pentagon"]');
    expect(pentagon).not.toBeNull();
    pentagon?.click();
    await flush();
    // The picked kind becomes the tool's active shape: the trigger retitles
    // and the panel closes (the clicked node is unmounted with it).
    expect(trigger().getAttribute('title')).toBe('Shapes — Pentagon');
    expect(flyout()).toBeNull();
    expect(trigger().className).toContain('is-active');
    // Reopening shows the kind checked — the choice persisted.
    firePointerOver(trigger().parentElement as Element);
    await act(async () => {
      vi.advanceTimersByTime(140);
    });
    const reopened = document.body.querySelector<HTMLButtonElement>('[data-testid="shape-kind-pentagon"]');
    expect(reopened?.getAttribute('aria-checked')).toBe('true');
  });

  it('the trigger click opens the menu and selects the Shapes tool once', async () => {
    await mount();
    trigger().click();
    await flush();
    expect(flyout()).not.toBeNull();
    expect(trigger().className).toContain('is-active');
    // Second click toggles the panel, never re-fires a tool change.
    trigger().click();
    await flush();
    expect(flyout()).toBeNull();
    expect(trigger().className).toContain('is-active');
  });

  it('Escape closes the open flyout', async () => {
    await mount();
    trigger().click();
    await flush();
    expect(flyout()).not.toBeNull();
    fireKeyDown(trigger().parentElement as Element, 'Escape');
    await flush();
    expect(flyout()).toBeNull();
  });
});
