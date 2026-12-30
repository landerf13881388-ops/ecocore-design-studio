// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { installBrowserGuards, isEditableEventTarget } from './browser-guards';

/**
 * v38.3 — desktop-shell behaviour guards. The WebView leaks two browser
 * behaviours into the app: the native right-click menu on surfaces without a
 * custom one, and native text selection (Ctrl+A paints every label blue).
 * These tests pin the document-level guards: blocked on plain chrome, kept
 * alive on editable fields, and — critically — propagation is never stopped,
 * so the app's own React context menus and the editor shell's own select-all
 * handler still receive every event.
 */

/**
 * jsdom does not implement `isContentEditable` (it returns undefined where
 * Chromium/WebView2 computes editability, inheritance included). Stub it the
 * same way this suite stubs ResizeObserver and the 2D canvas.
 */
function makeEditable(tag: string): HTMLElement {
  const el = document.createElement(tag);
  Object.defineProperty(el, 'isContentEditable', { value: true });
  return el;
}

function dispatchContextMenu(target: Element): MouseEvent {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

function dispatchKeyDown(
  target: Element,
  init: {
    key: string;
    code?: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
  },
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

/** One guard pair per test; disposed after each so tests stay independent. */
let disposeGuards: (() => void) | null = null;
function useGuards(): void {
  const handle = installBrowserGuards();
  disposeGuards = () => handle.dispose();
}

afterEach(() => {
  disposeGuards?.();
  disposeGuards = null;
});

describe('contextmenu guard', () => {
  it('prevents the native browser menu on non-editable chrome', () => {
    useGuards();
    const plain = document.createElement('div');
    document.body.appendChild(plain);

    expect(dispatchContextMenu(document.body).defaultPrevented).toBe(true);
    expect(dispatchContextMenu(plain).defaultPrevented).toBe(true);
  });

  it('keeps the native menu available on editable fields', () => {
    useGuards();
    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const editable = makeEditable('div');
    for (const el of [input, textarea, editable]) document.body.appendChild(el);

    expect(dispatchContextMenu(input).defaultPrevented).toBe(false);
    expect(dispatchContextMenu(textarea).defaultPrevented).toBe(false);
    expect(dispatchContextMenu(editable).defaultPrevented).toBe(false);
  });

  it('does not stop propagation — the app’s own React menus still fire', () => {
    useGuards();
    let bubbleListenerCalls = 0;
    const onBubble = (): void => {
      bubbleListenerCalls += 1;
    };
    document.addEventListener('contextmenu', onBubble);
    try {
      const plain = document.createElement('div');
      document.body.appendChild(plain);
      const event = dispatchContextMenu(plain);
      // Both halves of the contract: native menu suppressed, custom menu
      // handler (the shape of CanvasStage/LayersPanel/StartCenter listeners)
      // still invoked.
      expect(event.defaultPrevented).toBe(true);
      expect(bubbleListenerCalls).toBe(1);
    } finally {
      document.removeEventListener('contextmenu', onBubble);
    }
  });
});

describe('Ctrl+A guard', () => {
  it('prevents the browser select-everything on non-editable targets', () => {
    useGuards();
    const plain = document.createElement('div');
    document.body.appendChild(plain);

    expect(
      dispatchKeyDown(document.body, { key: 'a', code: 'KeyA', ctrlKey: true }).defaultPrevented,
    ).toBe(true);
    // Windows and macOS parity: both modifiers are swallowed.
    expect(
      dispatchKeyDown(plain, { key: 'a', code: 'KeyA', metaKey: true }).defaultPrevented,
    ).toBe(true);
  });

  it('keeps native select-all inside editable fields', () => {
    useGuards();
    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    document.body.appendChild(input);
    document.body.appendChild(textarea);

    expect(
      dispatchKeyDown(input, { key: 'a', code: 'KeyA', ctrlKey: true }).defaultPrevented,
    ).toBe(false);
    expect(
      dispatchKeyDown(textarea, { key: 'a', code: 'KeyA', ctrlKey: true }).defaultPrevented,
    ).toBe(false);
  });

  it('leaves every other shortcut and bare keys untouched', () => {
    useGuards();
    expect(dispatchKeyDown(document.body, { key: 'c', code: 'KeyC', ctrlKey: true })
      .defaultPrevented).toBe(false);
    expect(dispatchKeyDown(document.body, { key: 'a', code: 'KeyA' }).defaultPrevented).toBe(
      false,
    );
    // Shift+0 (zoom 100%) must reach the shell unmodified.
    expect(dispatchKeyDown(document.body, { key: '0', code: 'Digit0', shiftKey: true })
      .defaultPrevented).toBe(false);
  });

  it('lets the shell’s own select-all handler still run (capture ≠ stopPropagation)', () => {
    useGuards();
    let shellHandlerCalls = 0;
    const onShellKeyDown = (): void => {
      shellHandlerCalls += 1;
    };
    // The editor shell listens on the bubble phase (window); document bubble
    // is the same story: capture-phase preventDefault must not skip it.
    document.addEventListener('keydown', onShellKeyDown);
    try {
      const event = dispatchKeyDown(document.body, {
        key: 'a',
        code: 'KeyA',
        ctrlKey: true,
      });
      expect(event.defaultPrevented).toBe(true);
      expect(shellHandlerCalls).toBe(1);
    } finally {
      document.removeEventListener('keydown', onShellKeyDown);
    }
  });
});

describe('dispose', () => {
  it('removes both guards so native behaviour returns', () => {
    const handle = installBrowserGuards();
    handle.dispose();

    const plain = document.createElement('div');
    document.body.appendChild(plain);
    expect(dispatchContextMenu(plain).defaultPrevented).toBe(false);
    expect(
      dispatchKeyDown(plain, { key: 'a', code: 'KeyA', ctrlKey: true }).defaultPrevented,
    ).toBe(false);
  });
});

describe('isEditableEventTarget', () => {
  it('accepts text fields and contenteditable, rejects chrome', () => {
    const input = document.createElement('input');
    const editable = makeEditable('div');
    const plain = document.createElement('div');

    expect(isEditableEventTarget(input)).toBe(true);
    expect(isEditableEventTarget(document.createElement('textarea'))).toBe(true);
    expect(isEditableEventTarget(editable)).toBe(true);
    expect(isEditableEventTarget(plain)).toBe(false);
    expect(isEditableEventTarget(null)).toBe(false);
    expect(isEditableEventTarget(document)).toBe(false);
  });
});

describe('styles.css tripwire', () => {
  // Vitest rewrites import.meta.url, so resolve from the package root the
  // runner always starts in.
  const css = readFileSync(join(process.cwd(), 'src', 'ui', 'styles.css'), 'utf8');

  it('keeps user-select: none on the app root (visual half of the guard)', () => {
    expect(css).toContain('user-select: none;');
    expect(css).toContain('-webkit-user-select: none;');
  });

  it('keeps the editable opt-in that restores field selection', () => {
    expect(css).toContain("[contenteditable]:not([contenteditable='false'])");
    expect(css).toContain('user-select: text;');
  });
});

describe('DevTools shortcut guard', () => {
  it('blocks F12, Ctrl/Cmd+Shift+I/J/C, Cmd+Alt+I/J/C, and Ctrl/Cmd+U when enabled', () => {
    const handle = installBrowserGuards(document, { blockDevTools: true });
    try {
      expect(dispatchKeyDown(document.body, { key: 'F12', code: 'F12' }).defaultPrevented).toBe(true);
      expect(
        dispatchKeyDown(document.body, { key: 'I', code: 'KeyI', ctrlKey: true, shiftKey: true })
          .defaultPrevented,
      ).toBe(true);
      expect(
        dispatchKeyDown(document.body, { key: 'J', code: 'KeyJ', ctrlKey: true, shiftKey: true })
          .defaultPrevented,
      ).toBe(true);
      expect(
        dispatchKeyDown(document.body, { key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true })
          .defaultPrevented,
      ).toBe(true);
      expect(
        dispatchKeyDown(document.body, { key: 'i', code: 'KeyI', metaKey: true, altKey: true })
          .defaultPrevented,
      ).toBe(true);
      expect(
        dispatchKeyDown(document.body, { key: 'u', code: 'KeyU', ctrlKey: true })
          .defaultPrevented,
      ).toBe(true);
      // Normal editing shortcuts must continue working.
      expect(
        dispatchKeyDown(document.body, { key: 'c', code: 'KeyC', ctrlKey: true })
          .defaultPrevented,
      ).toBe(false);
      expect(
        dispatchKeyDown(document.body, { key: 's', code: 'KeyS', ctrlKey: true })
          .defaultPrevented,
      ).toBe(false);
    } finally {
      handle.dispose();
    }
  });

  it('leaves DevTools shortcuts enabled by default (dev mode)', () => {
    useGuards();
    expect(dispatchKeyDown(document.body, { key: 'F12', code: 'F12' }).defaultPrevented).toBe(false);
    expect(
      dispatchKeyDown(document.body, { key: 'I', code: 'KeyI', ctrlKey: true, shiftKey: true })
        .defaultPrevented,
    ).toBe(false);
  });
});
