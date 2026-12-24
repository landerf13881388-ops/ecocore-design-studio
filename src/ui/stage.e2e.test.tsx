// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDemoStore } from '../app/demo';
import {
  IDENTITY,
  applyToPoint,
  ARC_MIDPOINT_FRACTION,
  cameraMatrix,
  collectScaleLeaves,
  createEllipse,
  createFrame,
  createGroup,
  createImage,
  createLine,
  compose,
  createPath,
  createRect,
  createText,
  cornerRadiusHandleWorldPosition,
  duplicateRoots,
  fitToRect,
  groupSelection,
  leavesBounds,
  lineEndpointWorldPositions,
  matrixEquals,
  multiHandlePositions,
  multiply,
  pathHandlePositions,
  OUTSIDE_ARTBOARD_OPACITY,
  scaling,
  worldBounds,
  worldBoundsOfMany,
  worldMatrix,
  worldToScreen,
} from '../engine';
import type { Camera, Matrix } from '../engine';
import { EditorShell } from './EditorShell';
import { DEFAULT_WORKSPACE_BACKGROUND, storeWorkspaceBackground } from './workspace-theme';

/**
 * End-to-end interaction tests: synthetic pointer events flow through the real
 * App + CanvasStage + store, and a recording canvas context captures the exact
 * transform every stroke/fill was painted with — so a selection outline can be
 * proven pixel-consistent with the scene geometry it outlines.
 */

const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 800;

interface PathOp {
  readonly op: 'rect' | 'ellipse' | 'other';
  readonly args: readonly number[];
}

interface PaintRecord {
  readonly run: number;
  readonly op: 'fill' | 'stroke' | 'fillText';
  readonly ctm: Matrix;
  readonly path: readonly PathOp[];
  readonly fillStyle: string;
  readonly strokeStyle: string;
  readonly lineWidth: number;
  /** Global alpha at paint time — the pasteboard-dim detector (0.3). */
  readonly globalAlpha: number;
}

/** A Canvas2D stand-in that records calls and tracks the transform stack. */
class RecordingContext {
  run = -1;
  readonly records: PaintRecord[] = [];
  private stack: Matrix[] = [{ ...IDENTITY }];
  private path: PathOp[] = [];

  globalAlpha = 1;
  fillStyle = '#000000';
  strokeStyle = '#000000';
  lineWidth = 1;
  font = '';
  textAlign = 'left';
  textBaseline = 'alphabetic';

  private get ctm(): Matrix {
    const top = this.stack[this.stack.length - 1];
    if (top === undefined) throw new Error('Transform stack underflow');
    return top;
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.run += 1;
    this.stack = [{ a, b, c, d, e, f }];
  }

  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    const top = this.ctm;
    this.stack[this.stack.length - 1] = multiply({ a, b, c, d, e, f }, top);
  }

  save(): void {
    this.stack.push({ ...this.ctm });
  }

  restore(): void {
    if (this.stack.length > 1) this.stack.pop();
  }

  clearRect(): void {}
  fillRect(): void {}
  beginPath(): void {
    this.path = [];
  }
  closePath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  bezierCurveTo(): void {}
  arcTo(): void {}
  setLineDash(): void {}

  arc(): void {
    this.path.push({ op: 'other', args: [] });
  }

  rect(x: number, y: number, w: number, h: number): void {
    this.path.push({ op: 'rect', args: [x, y, w, h] });
  }

  ellipse(x: number, y: number, rx: number, ry: number): void {
    this.path.push({ op: 'ellipse', args: [x, y, rx, ry] });
  }

  clip(): void {}

  private snapshot(op: PaintRecord['op']): void {
    this.records.push({
      run: this.run,
      op,
      ctm: { ...this.ctm },
      path: [...this.path],
      fillStyle: this.fillStyle,
      strokeStyle: this.strokeStyle,
      lineWidth: this.lineWidth,
      globalAlpha: this.globalAlpha,
    });
  }

  fill(): void {
    this.snapshot('fill');
  }

  stroke(): void {
    this.snapshot('stroke');
  }

  fillText(): void {
    this.snapshot('fillText');
  }

  /** Export-dialog preview blits: irrelevant to paint assertions, so a no-op. */
  drawImage(): void {}

  measureText(value: string): TextMetrics {
    const match = /([0-9]+(?:\.[0-9]+)?)px/.exec(this.font);
    const fontSize = match === null ? 16 : Number(match[1]);
    return { width: value.length * fontSize * 0.55 } as TextMetrics;
  }
}

let recorder: RecordingContext;
let container: HTMLDivElement;
let root: Root;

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

let originalCreateObjectUrl: typeof URL.createObjectURL;
let originalRevokeObjectUrl: typeof URL.revokeObjectURL;

beforeAll(() => {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  Element.prototype.getBoundingClientRect = rectStub;
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto['setPointerCapture'] = () => {};
  proto['releasePointerCapture'] = () => {};
  proto['hasPointerCapture'] = () => false;
  HTMLCanvasElement.prototype.getContext = (() => recorder) as never;
  // Vitest 5 + jsdom 31 throws when Node's URL.createObjectURL reads a jsdom Blob.
  originalCreateObjectUrl = URL.createObjectURL;
  originalRevokeObjectUrl = URL.revokeObjectURL;
  let objectUrlSeq = 0;
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: () => `blob:test-stage-${(objectUrlSeq += 1)}`,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: () => {},
  });
});

afterAll(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: originalCreateObjectUrl,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: originalRevokeObjectUrl,
  });
});

beforeEach(async () => {
  recorder = new RecordingContext();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<EditorShell session={createDemoStore()} />);
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

/** The camera App must converge to: identical inputs, identical math. */
function expectedCamera(): Camera {
  const demo = createDemoStore();
  const bounds = worldBoundsOfMany(demo.store.nodes, demo.artboards);
  if (bounds === null) throw new Error('Demo artboards have no bounds');
  return fitToRect(bounds, { width: STAGE_WIDTH, height: STAGE_HEIGHT }, 80, 0.02, 8);
}

function canvas(): HTMLCanvasElement {
  const el = container.querySelector('canvas');
  if (el === null) throw new Error('No canvas mounted');
  return el;
}

function pointer(
  type: string,
  x: number,
  y: number,
  shiftKey = false,
  detail = 1,
  ctrlKey = false,
): MouseEvent {
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    shiftKey,
    ctrlKey,
    detail,
  });
}

async function clickAt(x: number, y: number, shiftKey = false, detail = 1): Promise<void> {
  await act(async () => {
    canvas().dispatchEvent(pointer('pointerdown', x, y, shiftKey, detail));
    canvas().dispatchEvent(pointer('pointerup', x, y, shiftKey, detail));
  });
}

/** Full double-click: the real browser sequence — detail=1 press/release,
 *  detail=2 press/release, then the browser-level dblclick event. The first
 *  press plants the double-click base selection, which the drill semantics
 *  read ("was the target already the sole selection when the gesture began?"). */
async function doubleClickAt(x: number, y: number): Promise<void> {
  // Three acts: the presses must commit their selection before the next
  // handler reads it, mirroring the browser's own event ordering.
  await act(async () => {
    canvas().dispatchEvent(pointer('pointerdown', x, y, false, 1));
    canvas().dispatchEvent(pointer('pointerup', x, y, false, 1));
  });
  await act(async () => {
    canvas().dispatchEvent(pointer('pointerdown', x, y, false, 2));
    canvas().dispatchEvent(pointer('pointerup', x, y, false, 2));
  });
  await act(async () => {
    canvas().dispatchEvent(
      new MouseEvent('dblclick', {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 0,
        detail: 2,
      }),
    );
  });
}

/** Editor-level key press (window listener), mirroring real keyboard input. */
async function pressKey(key: string): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
}

/** A true drag: shapes are drawn by dragging, never by a bare click. */
async function dragAt(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  ctrlKey = false,
  shiftKey = false,
): Promise<void> {
  await act(async () => {
    canvas().dispatchEvent(pointer('pointerdown', fromX, fromY, shiftKey, 1, ctrlKey));
    canvas().dispatchEvent(pointer('pointermove', toX, toY, shiftKey, 1, ctrlKey));
    canvas().dispatchEvent(pointer('pointerup', toX, toY, shiftKey, 1, ctrlKey));
  });
}

/** Opens the canvas context menu at a point, as the right mouse button does. */
async function contextMenuAt(x: number, y: number): Promise<void> {
  await act(async () => {
    canvas().dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 2,
      }),
    );
  });
}

/**
 * v36.8: rectangle/ellipse are no longer standalone toolbar buttons — tests
 * arm them the way users do, through the Shapes flyout (trigger click opens
 * the menu, the kind click arms the tool).
 */
async function pickShapeKind(kind: string): Promise<void> {
  const trigger = container.querySelector<HTMLButtonElement>('[data-testid="tool-shapes-trigger"]');
  if (trigger === null) throw new Error('Shapes trigger not rendered');
  await act(async () => trigger.click());
  const item = container.querySelector<HTMLButtonElement>(`[data-testid="shape-kind-${kind}"]`);
  if (item === null) throw new Error(`Shape kind ${kind} not rendered`);
  await act(async () => item.click());
}

/** Activates one context-menu entry by its visible label. */
async function clickMenuItem(label: string): Promise<void> {
  const items = [...document.body.querySelectorAll<HTMLButtonElement>('.context-menu-item')];
  const item = items.find((el) => el.textContent === label);
  if (item === undefined) {
    throw new Error(`Context menu item "${label}" not found among: ${items.map((el) => el.textContent).join(', ')}`);
  }
  await act(async () => {
    item.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

function studioStore(): ReturnType<typeof createDemoStore>['store'] {
  const debug = (
    window as unknown as {
      __studio?: { store: ReturnType<typeof createDemoStore>['store'] };
    }
  ).__studio;
  if (debug === undefined) throw new Error('Studio debug hook is not mounted');
  return debug.store;
}

function studioSelection(): string[] {
  const debug = (
    window as unknown as { __studio?: { getSelection?: () => string[] } }
  ).__studio;
  if (debug?.getSelection === undefined) throw new Error('Studio debug hook is not mounted');
  return debug.getSelection();
}

function setDomValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set;
  if (setter === undefined) throw new Error('DOM value setter is unavailable');
  setter.call(element, value);
}

function selectedNames(): string[] {
  return [...container.querySelectorAll('.layer-row.is-selected')].map(
    (el) => el.textContent ?? '',
  );
}

function inspectorX(): string | null {
  // Position & size are editable inputs now; X lives in the labelled field.
  return container.querySelector<HTMLInputElement>('input[aria-label="Position X"]')?.value ?? null;
}

function hasEllipse(rec: PaintRecord, x: number, y: number, rx: number, ry: number): boolean {
  return rec.path.some(
    (p) =>
      p.op === 'ellipse' && p.args[0] === x && p.args[1] === y && p.args[2] === rx && p.args[3] === ry,
  );
}

function lastRun(): PaintRecord[] {
  return recorder.records.filter((r) => r.run === recorder.run);
}

describe('stage end to end', () => {
  it('fits the camera and sizes the canvas like the real layout', () => {
    const cam = expectedCamera();
    expect(container.querySelector('.zoom-value')?.textContent).toBe(`${Math.round(cam.zoom * 100)}%`);
    expect(canvas().width).toBe(STAGE_WIDTH);
    expect(canvas().height).toBe(STAGE_HEIGHT);
    expect(container.querySelector('[aria-label="Pasteboard"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Artboards"]')).not.toBeNull();
    expect(recorder.run).toBeGreaterThanOrEqual(0);
  });

  it('switches the workspace background from the empty-pasteboard menu', async () => {
    storeWorkspaceBackground(DEFAULT_WORKSPACE_BACKGROUND);
    const cam = expectedCamera();
    // Proven-empty pasteboard band below both demo artboards.
    const empty = worldToScreen(cam, { x: 1600, y: 880 });

    // The empty pasteboard opens the workspace menu: Paste (Figma parity)
    // plus the four backgrounds, checked on the default Violet Night (v29).
    await contextMenuAt(empty.x, empty.y);
    const labels = () =>
      [...document.body.querySelectorAll('.context-menu-item')].map((el) => el.textContent);
    expect(labels()).toContain('Paste');
    expect(labels()).toContain('✓Violet Night');
    expect(labels()).toContain('Modern Black');
    expect(labels()).toContain('Absolute Black');
    expect(labels()).toContain('White');
    await clickMenuItem('White');
    expect(window.localStorage.getItem('ecocore.workspace-background')).toBe('white');

    // Reopen: the check follows the stored choice.
    await contextMenuAt(empty.x, empty.y);
    expect(labels()).toContain('✓White');
    expect(labels()).not.toContain('✓Violet Night');
    await clickMenuItem('Modern Black');
    expect(window.localStorage.getItem('ecocore.workspace-background')).toBe('modern-black');

    // Back to the brand default so later tests start from the same state.
    await contextMenuAt(empty.x, empty.y);
    await clickMenuItem('Violet Night');
    expect(window.localStorage.getItem('ecocore.workspace-background')).toBe('violet-night');
  });

  it('creates a selected preset artboard from the New Document chooser', async () => {
    const pen = container.querySelector<HTMLButtonElement>('button[aria-label="Pen tool"]');
    if (pen === null) throw new Error('Pen tool not rendered');
    await act(async () => pen.click());
    await clickAt(500, 500);
    await clickAt(620, 500);

    const fileMenu = container.querySelector<HTMLButtonElement>('.menu-trigger');
    if (fileMenu === null) throw new Error('File menu not rendered');
    await act(async () => fileMenu.click());
    const newButton = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.includes('New'),
    );
    if (newButton === undefined) throw new Error('New file command not rendered');
    await act(async () => newButton.click());

    expect(container.querySelector('[role="dialog"]')?.textContent).toContain('New document');
    const desktop = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (button) => button.textContent?.includes('Desktop'),
    );
    if (desktop === undefined) throw new Error('Desktop preset not rendered');
    await act(async () => desktop.click());
    const create = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.startsWith('Create'),
    );
    if (create === undefined) throw new Error('Create button not rendered');
    await act(async () => create.click());

    expect(container.querySelector('.doc-name')).toBeNull();
    expect(selectedNames()).toEqual(['Desktop']);
    expect(container.querySelector('.layer-name[title="Desktop"]')).not.toBeNull();
    expect(container.querySelector('.layer-name[title="Vector"]')).toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Width"]')?.value).toBe('1920');
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Height"]')?.value).toBe('1080');
  });

  it('creates a closed vector path with the multi-click Pen tool', async () => {
    const pen = container.querySelector<HTMLButtonElement>('button[aria-label="Pen tool"]');
    if (pen === null) throw new Error('Pen tool not rendered');
    await act(async () => pen.click());

    await clickAt(500, 500);
    await clickAt(620, 500);
    await clickAt(560, 400);
    await clickAt(500, 500);

    expect(selectedNames()).toEqual([expect.stringContaining('Vector')]);
    expect(container.querySelector('.layer-name[title="Vector"]')).not.toBeNull();
    const openPath = container.querySelector<HTMLButtonElement>('button[aria-label="Open path"]');
    if (openPath === null) throw new Error('Closed path controls not rendered');
    await act(async () => openPath.click());
    expect(container.querySelector('button[aria-label="Close path"]')).not.toBeNull();
    expect(container.querySelector('.stage-hint')?.textContent).toContain('Click to select');

    const selectTool = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (selectTool === null) throw new Error('Select tool not rendered');
    await act(async () => selectTool.click());
    // v52.1: Node Edit moved off the double-click (it deep-selects now) —
    // the path is entered via the Enter command after a bare click selects it.
    await clickAt(500, 500);
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    });
    expect(container.querySelector('.stage-hint')?.textContent).toContain('Node edit');
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', 500, 500));
      canvas().dispatchEvent(pointer('pointermove', 520, 520));
      canvas().dispatchEvent(pointer('pointerup', 520, 520));
    });
    expect(container.querySelector('.stage-hint')?.textContent).toContain('Node edit');
  });

  it('keeps document history untouched while undoing points in an active Pen draft', async () => {
    await pickShapeKind('rectangle');
    await dragAt(860, 660, 940, 740);
    expect(container.querySelector('.layer-name[title="Rectangle"]')).not.toBeNull();

    const pen = container.querySelector<HTMLButtonElement>('button[aria-label="Pen tool"]');
    if (pen === null) throw new Error('Pen tool not rendered');
    await act(async () => pen.click());
    await clickAt(500, 500);
    await clickAt(620, 500);
    await clickAt(620, 600);

    const undoKey = () =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          code: 'KeyZ',
          key: 'z',
          ctrlKey: true,
        }),
      );
    const redoKey = () =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          code: 'KeyZ',
          key: 'z',
          ctrlKey: true,
          shiftKey: true,
        }),
      );

    await act(async () => undoKey());
    await act(async () => redoKey());
    const toolbarUndo = container.querySelector<HTMLButtonElement>('button[title="Undo Pen point"]');
    if (toolbarUndo === null) throw new Error('Pen Undo toolbar control not rendered');
    await act(async () => toolbarUndo.click());
    const toolbarRedo = container.querySelector<HTMLButtonElement>('button[title="Redo Pen point"]');
    if (toolbarRedo === null) throw new Error('Pen Redo toolbar control not rendered');
    await act(async () => toolbarRedo.click());
    const finalToolbarUndo = container.querySelector<HTMLButtonElement>('button[title="Undo Pen point"]');
    if (finalToolbarUndo === null) throw new Error('Pen Undo toolbar control not rendered');
    await act(async () => finalToolbarUndo.click());
    expect(container.querySelector('.layer-name[title="Rectangle"]')).not.toBeNull();

    await act(async () => {
      canvas().dispatchEvent(new MouseEvent('dblclick', {
        bubbles: true,
        cancelable: true,
        clientX: 620,
        clientY: 600,
        button: 0,
      }));
    });
    expect(container.querySelector('.vector-section .insp-num')?.textContent).toBe('2 points');
  });

  it('commits a valid Pen draft on tool switch without stealing the next document undo', async () => {
    await pickShapeKind('rectangle');
    await dragAt(860, 660, 940, 740);
    expect(container.querySelector('.layer-name[title="Rectangle"]')).not.toBeNull();

    const pen = container.querySelector<HTMLButtonElement>('button[aria-label="Pen tool"]');
    const select = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (pen === null || select === null) throw new Error('Pen/select controls not rendered');
    await act(async () => pen.click());
    await clickAt(500, 500);
    await clickAt(620, 500);
    await act(async () => select.click());

    expect(container.querySelector('button[title="Undo Pen point"]')).toBeNull();
    expect(container.querySelector('.layer-name[title="Vector"]')).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'z',
        code: 'KeyZ',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }));
    });
    expect(container.querySelector('.layer-name[title="Rectangle"]')).not.toBeNull();
    expect(container.querySelector('.layer-name[title="Vector"]')).toBeNull();

    await act(async () => pen.click());
    await clickAt(500, 500);
    await act(async () => select.click());
    expect(container.querySelector('.layer-name[title="Vector"]')).toBeNull();
  });

  it('imports a bitmap centered on the active artboard and exposes fit controls', async () => {
    const originalReader = (globalThis as unknown as { FileReader?: unknown }).FileReader;
    const originalImage = (globalThis as unknown as { Image?: unknown }).Image;
    class ReaderStub {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL(): void {
        this.result = 'data:image/png;base64,AA==';
        queueMicrotask(() => this.onload?.());
      }
    }
    class ImageStub {
      naturalWidth = 800;
      naturalHeight = 400;
      width = 800;
      height = 400;
      decoding = 'async';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    (globalThis as unknown as { FileReader: unknown }).FileReader = ReaderStub;
    (globalThis as unknown as { Image: unknown }).Image = ImageStub;
    try {
      const fileMenu = container.querySelector<HTMLButtonElement>('.menu-trigger');
      if (fileMenu === null) throw new Error('File menu not rendered');
      await act(async () => fileMenu.click());
      const importCommand = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (button) => button.textContent?.includes('Import'),
      );
      if (importCommand === undefined) throw new Error('Import command not rendered');
      const input = container.querySelector<HTMLInputElement>('input[aria-label="Choose image file"]');
      if (input === null) throw new Error('Image file input not rendered');
      let pickerClicks = 0;
      const nativeClick = input.click;
      input.click = () => {
        pickerClicks += 1;
      };
      await act(async () => importCommand.click());
      expect(pickerClicks).toBe(1);
      input.click = nativeClick;

      const file = new File(['bitmap'], 'photo.png', { type: 'image/png' });
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      });

      expect(container.querySelector('.layer-name[title="photo"]')).not.toBeNull();
      expect(selectedNames()).toEqual(['photo']);
      const imagePositionAndSize = (['Position X', 'Position Y', 'Width', 'Height'] as const).map(
        (label) => container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.value,
      );
      expect(imagePositionAndSize).toEqual(['320', '256', '640', '320']);
      const contain = container.querySelector<HTMLButtonElement>('button[aria-label="Image contain"]');
      if (contain === null) throw new Error('Image fit controls not rendered');
      await act(async () => contain.click());
      expect(contain.getAttribute('aria-pressed')).toBe('true');
    } finally {
      (globalThis as unknown as { FileReader?: unknown }).FileReader = originalReader;
      (globalThis as unknown as { Image?: unknown }).Image = originalImage;
    }
  });

  it('imports multiple files into a centered grid, keeps order, skips failures, and undoes as one batch', async () => {
    const originalReader = (globalThis as unknown as { FileReader?: unknown }).FileReader;
    const originalImage = (globalThis as unknown as { Image?: unknown }).Image;
    class ReaderStub {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL(): void {
        this.result = 'data:image/png;base64,AA==';
        queueMicrotask(() => this.onload?.());
      }
    }
    class ImageStub {
      naturalWidth = 800;
      naturalHeight = 400;
      width = 800;
      height = 400;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    (globalThis as unknown as { FileReader: unknown }).FileReader = ReaderStub;
    (globalThis as unknown as { Image: unknown }).Image = ImageStub;
    try {
      const store = studioStore();
      const beforeHistory = store.getHistory().depth;
      const fileMenu = container.querySelector<HTMLButtonElement>('.menu-trigger');
      if (fileMenu === null) throw new Error('File menu not rendered');
      await act(async () => fileMenu.click());
      const importCommand = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (button) => button.textContent?.includes('Import'),
      );
      if (importCommand === undefined) throw new Error('Import command not rendered');
      const input = container.querySelector<HTMLInputElement>('input[aria-label="Choose image file"]');
      if (input === null) throw new Error('Image file input not rendered');
      const goodA = new File(['a'], 'a.png', { type: 'image/png' });
      const bad = new File(['bad'], 'notes.txt', { type: 'text/plain' });
      const goodB = new File(['b'], 'b.png', { type: 'image/png' });
      Object.defineProperty(input, 'files', { configurable: true, value: [goodA, bad, goodB] });
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      });

      const images = Object.values(store.nodes).filter((node) => node.type === 'image');
      expect(images).toHaveLength(2);
      // Layers inherit the real file names (extension stripped), not "Image".
      expect(images.map((node) => node.name)).toEqual(['a', 'b']);
      // One row, side by side: file order left→right, tops aligned.
      expect(images[0]?.position.x).toBeLessThan(images[1]?.position.x ?? Infinity);
      expect(images[0]?.position.y).toBe(images[1]?.position.y);
      expect(studioSelection()).toEqual(images.map((node) => node.id));
      expect(store.getHistory().depth).toBe(beforeHistory + 1);
      expect(store.undoLabel).toBe('Import 2 files');
      expect(store.undo()).toBe(true);
      expect(Object.values(store.nodes).filter((node) => node.type === 'image')).toHaveLength(0);
      expect(store.getHistory().depth).toBeGreaterThanOrEqual(beforeHistory);
    } finally {
      (globalThis as unknown as { FileReader?: unknown }).FileReader = originalReader;
      (globalThis as unknown as { Image?: unknown }).Image = originalImage;
    }
  });

  it('starts inline text editing after a Text tool click', async () => {
    const textTool = container.querySelector<HTMLButtonElement>('button[aria-label="Text tool"]');
    if (textTool === null) throw new Error('Text tool not rendered');
    await act(async () => textTool.click());
    await clickAt(500, 500);

    expect(container.querySelector('textarea.text-editor')).not.toBeNull();
  });

  it('stamps a rectangle only by dragging: a bare click deselects instead', async () => {
    await pickShapeKind('rectangle');

    // Empty-pasteboard world point between the two demo artboards.
    const empty = worldToScreen(expectedCamera(), { x: 1340, y: 700 });
    await clickAt(empty.x, empty.y);
    expect(container.querySelector('.layer-name[title="Rectangle"]')).toBeNull();

    // Select the demo Glow, then a bare click with the tool deselects it
    // instead of stacking a default square on the scene.
    const selectTool = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (selectTool === null) throw new Error('Select tool not rendered');
    await act(async () => selectTool.click());
    const glow = worldToScreen(expectedCamera(), { x: 760, y: 590 });
    await clickAt(glow.x, glow.y);
    expect(selectedNames()).toEqual(['Glow']);
    await clickAt(empty.x, empty.y);
    expect(selectedNames()).toEqual([]);
    expect(container.querySelector('.layer-name[title="Rectangle"]')).toBeNull();

    // A real drag stamps the dragged box.
    await pickShapeKind('rectangle');
    await dragAt(empty.x, empty.y, empty.x + 120, empty.y + 90);
    expect(container.querySelector('.layer-name[title="Rectangle"]')).not.toBeNull();
  });

  it('lets Line creation join the smart-guide field exactly like Move', async () => {
    const store = studioStore();
    // A sibling on the empty pasteboard between the demo artboards: root
    // space, top edge at world y=620.
    await act(async () => {
      store.transact('Add SnapTarget', () => {
        store.add(
          createRect({
            name: 'SnapTarget',
            position: { x: 1300, y: 620 },
            size: { width: 100, height: 90 },
          }),
          store.rootId,
        );
      });
    });
    const cam = expectedCamera();
    // Horizontal draft 4 world px below that edge — inside the 6px screen
    // field, so the ink must finish exactly on it, the way Move would land.
    const from = worldToScreen(cam, { x: 1320, y: 625 });
    const to = worldToScreen(cam, { x: 1380, y: 625 });
    const lineTool = container.querySelector<HTMLButtonElement>('button[aria-label="Line tool"]');
    if (lineTool === null) throw new Error('Line tool not rendered');
    await act(async () => lineTool.click());
    await dragAt(from.x, from.y, to.x, to.y);

    const selected = studioSelection();
    expect(selected).toHaveLength(1);
    const lineId = selected[0];
    if (lineId === undefined) throw new Error('Line selection missing');
    const line = store.nodes[lineId];
    if (line === undefined || line.type !== 'line') throw new Error('Line was not created');
    const bounds = worldBounds(store.nodes, lineId);
    if (bounds === null) throw new Error('Line bounds missing');
    // The ink top snapped onto the sibling's top edge…
    expect(bounds.y).toBeCloseTo(620, 6);
    // …while the draft's horizontal centre and length survive untouched.
    expect(bounds.x).toBeCloseTo(1320, 6);
    expect(bounds.width).toBeCloseTo(60, 6);
  });

  it('lets a dragged line endpoint land exactly on a sibling line endpoint', async () => {
    const store = studioStore();
    // A horizontal anchor line across the pasteboard gap between the demo
    // artboards: root space, ends at (1300,200) and (1400,200).
    await act(async () => {
      store.transact('Add AnchorLine', () => {
        store.add(
          createLine({
            name: 'AnchorLine',
            position: { x: 1300, y: 199 },
            size: { width: 100, height: 2 },
          }),
          store.rootId,
        );
      });
    });
    const cam = expectedCamera();
    // Draw the dragged line in the gap, then grab its start dot and drop it
    // 4 world px shy of the anchor's start end — inside the 6px screen field
    // at the demo zoom, so the endpoint must finish exactly on it, ink edge
    // or not. The draw itself may land snapped (creation's field matches
    // sibling anchors across the gap, e.g. mobile content's centres), so the
    // pinned end's expectation reads back from the store after the draw.
    const lineTool = container.querySelector<HTMLButtonElement>('button[aria-label="Line tool"]');
    if (lineTool === null) throw new Error('Line tool not rendered');
    await act(async () => lineTool.click());
    const drawFrom = worldToScreen(cam, { x: 1312, y: 480 });
    const drawTo = worldToScreen(cam, { x: 1368, y: 480 });
    await dragAt(drawFrom.x, drawFrom.y, drawTo.x, drawTo.y);
    const selected = studioSelection();
    expect(selected).toHaveLength(1);
    const lineId = selected[0];
    if (lineId === undefined) throw new Error('Line selection missing');
    const drawnEnds = lineEndpointWorldPositions(store.nodes, lineId);
    if (drawnEnds === null) throw new Error('drawn endpoints missing');
    // Creation keeps its tool armed; the endpoint drag is a select-tool move.
    const selectTool = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (selectTool === null) throw new Error('Select tool not rendered');
    await act(async () => selectTool.click());

    const dot = worldToScreen(cam, drawnEnds.start);
    const near = worldToScreen(cam, { x: 1304, y: 204 });
    await dragAt(dot.x, dot.y, near.x, near.y);

    const ends = lineEndpointWorldPositions(store.nodes, lineId);
    if (ends === null) throw new Error('endpoint positions missing');
    // The dragged end finished precisely on the sibling's endpoint…
    expect(ends.start.x).toBeCloseTo(1300, 6);
    expect(ends.start.y).toBeCloseTo(200, 6);
    // …and the pinned end never moved.
    expect(ends.end.x).toBeCloseTo(drawnEnds.end.x, 6);
    expect(ends.end.y).toBeCloseTo(drawnEnds.end.y, 6);
  });

  it('snaps a node-edit anchor to a sibling edge in world space', async () => {
    const store = studioStore();
    await act(async () => {
      store.transact('Add node snap fixture', () => {
        store.add(
          createPath({
            id: 'node-snap-path',
            name: 'Node snap path',
            position: { x: 1400, y: 600 },
            size: { width: 100, height: 100 },
            points: [{ x: 0, y: 0 }, { x: 100, y: 100 }],
            closed: false,
          }),
          store.rootId,
        );
        store.add(
          createRect({
            id: 'node-snap-target',
            name: 'Node snap target',
            position: { x: 1550, y: 700 },
            size: { width: 80, height: 80 },
          }),
          store.rootId,
        );
      });
    });

    const cam = expectedCamera();
    const pathId = 'node-snap-path';
    const endpoint = pathHandlePositions(store.nodes, pathId).find(
      (handle) => handle.index === 1 && handle.kind === 'point',
    );
    if (endpoint === undefined) throw new Error('Node snap endpoint missing');
    const selectPoint = worldToScreen(cam, endpoint.world);
    await clickAt(selectPoint.x, selectPoint.y);
    expect(selectedNames()).toEqual(['Node snap path']);
    await pressKey('Enter');

    // Four world px off the target's top-left, well inside the existing
    // exact-only 6px screen field; the endpoint must land at (1550,700).
    const nearTarget = worldToScreen(cam, { x: 1546, y: 696 });
    await dragAt(selectPoint.x, selectPoint.y, nearTarget.x, nearTarget.y);
    const snappedEndpoint = pathHandlePositions(store.nodes, pathId).find(
      (handle) => handle.index === 1 && handle.kind === 'point',
    );
    if (snappedEndpoint === undefined) throw new Error('Snapped endpoint missing');
    expect(snappedEndpoint.world.x).toBeCloseTo(1550, 4);
    expect(snappedEndpoint.world.y).toBeCloseTo(700, 4);
  });

  it('snaps a node-edit point to another anchor inside its own path', async () => {
    const store = studioStore();
    await act(async () => {
      store.transact('Add self snap fixture', () => {
        store.add(
          createPath({
            id: 'node-self-snap-path',
            name: 'Self snap path',
            position: { x: 1400, y: 600 },
            size: { width: 200, height: 100 },
            points: [
              { x: 0, y: 0 },
              { x: 100, y: 100 },
              { x: 200, y: 0 },
            ],
            closed: false,
          }),
          store.rootId,
        );
      });
    });

    const cam = expectedCamera();
    const pathId = 'node-self-snap-path';
    const endpoint = pathHandlePositions(store.nodes, pathId).find(
      (handle) => handle.index === 1 && handle.kind === 'point',
    );
    if (endpoint === undefined) throw new Error('Self snap endpoint missing');
    const from = worldToScreen(cam, endpoint.world);
    await clickAt(from.x, from.y);
    expect(selectedNames()).toEqual(['Self snap path']);
    await pressKey('Enter');

    // Move the middle point four world px from the path's first anchor. The
    // active path is a valid Smart Guide source, but the point being dragged
    // is excluded so it cannot self-attract. The other anchor should win and
    // land exactly at (1400,600), even though no outside object is present.
    const nearOwnAnchor = worldToScreen(cam, { x: 1404, y: 604 });
    await dragAt(from.x, from.y, nearOwnAnchor.x, nearOwnAnchor.y);
    const snapped = pathHandlePositions(store.nodes, pathId).find(
      (handle) => handle.index === 1 && handle.kind === 'point',
    );
    if (snapped === undefined) throw new Error('Dropped endpoint missing');
    expect(snapped.world.x).toBeCloseTo(1400, 4);
    expect(snapped.world.y).toBeCloseTo(600, 4);
  });

  it('text tool: a click after creating deselects first, the next click stamps again', async () => {
    const textTool = container.querySelector<HTMLButtonElement>('button[aria-label="Text tool"]');
    if (textTool === null) throw new Error('Text tool not rendered');
    await act(async () => textTool.click());

    // First click stamps text #1 and opens the inline editor.
    const firstSpot = worldToScreen(expectedCamera(), { x: 1100, y: 120 });
    await clickAt(firstSpot.x, firstSpot.y);
    const editor = container.querySelector<HTMLTextAreaElement>('textarea.text-editor');
    if (editor === null) throw new Error('Text editor did not open');
    const store = studioStore();
    const firstId = studioSelection()[0];
    if (firstId === undefined) throw new Error('First text selection missing');
    const initialWidth = store.getNode(firstId)?.size.width;
    setDomValue(editor, 'First');
    await act(async () => editor.dispatchEvent(new Event('input', { bubbles: true })));
    const firstText = store.getNode(firstId);
    if (firstText === undefined || firstText.type !== 'text') throw new Error('First text node missing');
    expect(firstText.autoSize).toBe('auto-width');
    expect(firstText.size.width).toBeLessThan(initialWidth ?? Number.POSITIVE_INFINITY);

    // Second click away: commits the session and DESELECTS — no stacked text.
    const away = worldToScreen(expectedCamera(), { x: 1340, y: 700 });
    await clickAt(away.x, away.y);
    expect(container.querySelector('textarea.text-editor')).toBeNull();
    expect(container.querySelectorAll('.layer-name[title="First"]')).toHaveLength(1);
    expect(selectedNames()).toEqual([]);

    // Third click: only now a second layer is stamped.
    const secondSpot = worldToScreen(expectedCamera(), { x: 1340, y: 620 });
    await clickAt(secondSpot.x, secondSpot.y);
    const secondEditor = container.querySelector<HTMLTextAreaElement>('textarea.text-editor');
    if (secondEditor === null) throw new Error('Second text editor did not open');
    setDomValue(secondEditor, 'First');
    await act(async () => secondEditor.dispatchEvent(new Event('input', { bubbles: true })));
    expect(container.querySelectorAll('.layer-name[title="First"]')).toHaveLength(2);
  });

  it('keeps an artboard anchored: dragging its background marquees, a click selects it', async () => {
    const store = studioStore();
    const artboard = store.getNode('artboard-desktop');
    if (artboard === undefined) throw new Error('Demo desktop artboard missing');
    const cam = expectedCamera();
    const background = worldToScreen(cam, { x: 1100, y: 120 });

    // Dragging empty artboard background never translates the board.
    await dragAt(background.x, background.y, background.x + 140, background.y + 90);
    expect(store.getNode('artboard-desktop')?.position).toEqual(artboard.position);

    // A bare click selects the board itself (still reachable for resize).
    await clickAt(background.x, background.y);
    expect(selectedNames()).toEqual(['Landing / Desktop']);
  });

  it('exposes typography controls for a selected text node', async () => {
    const cam = expectedCamera();
    const headline = worldToScreen(cam, { x: 260, y: 230 });
    await clickAt(headline.x, headline.y);
    expect(selectedNames()).toEqual(['Headline']);

    expect(container.querySelector<HTMLSelectElement>('select[aria-label="Font family"]')?.value).toBe(
      'Inter, system-ui, sans-serif',
    );
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Font size"]')?.value).toBe('68');
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Line height"]')?.value).toBe('110');
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Align left"]')).not.toBeNull();
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Align left"]')?.getAttribute('aria-pressed')).toBe(
      'true',
    );

    const weight = container.querySelector<HTMLSelectElement>('select[aria-label="Font weight"]');
    if (weight === null) throw new Error('Font weight control not rendered');
    weight.value = '700';
    await act(async () => weight.dispatchEvent(new Event('change', { bubbles: true })));
    expect(weight.value).toBe('700');

    const alignRight = container.querySelector<HTMLButtonElement>('button[aria-label="Align right"]');
    if (alignRight === null) throw new Error('Text alignment control not rendered');
    await act(async () => alignRight.click());
    expect(alignRight.getAttribute('aria-pressed')).toBe('true');
  });

  it('batches a font-size edit, refits auto-height text, and restores both on undo/redo', async () => {
    const cam = expectedCamera();
    const headline = worldToScreen(cam, { x: 260, y: 230 });
    await clickAt(headline.x, headline.y);
    const store = studioStore();
    const node = Object.values(store.nodes).find((candidate) => candidate.name === 'Headline');
    if (node === undefined || node.type !== 'text') throw new Error('Headline text node not found');
    const beforeSize = { ...node.size };
    const field = container.querySelector<HTMLInputElement>('input[aria-label="Font size"]');
    if (field === null) throw new Error('Font size field not rendered');
    setDomValue(field, '120');
    await act(async () => field.dispatchEvent(new Event('input', { bubbles: true })));
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 450)));

    const changed = store.getNode(node.id);
    if (changed === undefined || changed.type !== 'text') throw new Error('Headline disappeared');
    expect(changed.fontSize).toBe(120);
    expect(changed.size.height).toBeGreaterThan(beforeSize.height);
    expect(store.canUndo).toBe(true);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true }));
    });
    const undone = store.getNode(node.id);
    if (undone === undefined || undone.type !== 'text') throw new Error('Headline disappeared after undo');
    expect(undone.fontSize).toBe(node.fontSize);
    expect(undone.size).toEqual(beforeSize);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', code: 'KeyY', ctrlKey: true, bubbles: true }));
    });
    const redone = store.getNode(node.id);
    if (redone === undefined || redone.type !== 'text') throw new Error('Headline disappeared after redo');
    expect(redone.fontSize).toBe(120);
    expect(redone.size.height).toBeGreaterThan(beforeSize.height);
  });

  it('routes Ctrl/Cmd+Z and redo from the inline text editor through document history', async () => {
    const store = studioStore();
    const node = Object.values(store.nodes).find((candidate) => candidate.name === 'Headline');
    if (node === undefined || node.type !== 'text') throw new Error('Headline text node not found');
    const original = node.text;
    const cam = expectedCamera();
    const headline = worldToScreen(cam, { x: 260, y: 230 });
    await doubleClickAt(headline.x, headline.y);
    const editor = container.querySelector<HTMLTextAreaElement>('textarea.text-editor');
    if (editor === null) throw new Error('Text editor did not open');
    const changedText = `${original} history`;
    setDomValue(editor, changedText);
    await act(async () => editor.dispatchEvent(new Event('input', { bubbles: true })));

    await act(async () => {
      editor.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'z',
          code: 'KeyZ',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const undone = store.getNode(node.id);
    if (undone === undefined || undone.type !== 'text') throw new Error('Headline disappeared after editor undo');
    expect(undone.text).toBe(original);
    expect(store.canRedo).toBe(true);

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'y',
          code: 'KeyY',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const redone = store.getNode(node.id);
    if (redone === undefined || redone.type !== 'text') throw new Error('Headline disappeared after editor redo');
    expect(redone.text).toBe(changedText);
  });

  it('keeps the toolbar and camera stable when a very long inline paste grows text', async () => {
    const store = studioStore();
    const node = Object.values(store.nodes).find((candidate) => candidate.name === 'Headline');
    if (node === undefined || node.type !== 'text') throw new Error('Headline text node not found');
    const cam = expectedCamera();
    const headline = worldToScreen(cam, { x: 260, y: 230 });
    await doubleClickAt(headline.x, headline.y);
    const editor = container.querySelector<HTMLTextAreaElement>('textarea.text-editor');
    if (editor === null) throw new Error('Text editor did not open');

    const longPaste = Array.from({ length: 180 }, (_, index) => `Pasted line ${index + 1}`).join('\n');
    // Simulate the real paste sequence: paste event first (marks the change as
    // paste-driven), then the value change with its input event.
    editor.dispatchEvent(new Event('paste', { bubbles: true }));
    setDomValue(editor, longPaste);
    await act(async () => editor.dispatchEvent(new Event('input', { bubbles: true })));

    expect(container.querySelector('.stage-controls')).not.toBeNull();
    expect(container.querySelector('.canvas-tools')).not.toBeNull();
    expect(container.querySelectorAll('.canvas-tools .canvas-tool').length).toBeGreaterThan(0);
    // The editor mirrors the node box instead of being capped to the stage:
    // a capped box grows a native page-tall scrollbar strip over the canvas,
    // while the uncapped box is the same geometry the selection outline
    // draws and is clipped by the stage itself. Controls sit in a higher
    // pointer-enabled layer, so nothing is masked.
    expect(editor.style.maxWidth).toBe('');
    expect(editor.style.maxHeight).toBe('');
    expect(editor.style.height).not.toBe('');
    expect(container.querySelector('.zoom-value')?.textContent).toBe(`${Math.round(cam.zoom * 100)}%`);
  });

  it('pastes a very long text into an auto-height box: fits the box and keeps the camera anchored', async () => {
    const store = studioStore();
    const node = Object.values(store.nodes).find((candidate) => candidate.name === 'Headline');
    if (node === undefined || node.type !== 'text') throw new Error('Headline text node not found');
    const cam = expectedCamera();
    const headline = worldToScreen(cam, { x: 260, y: 230 });
    await doubleClickAt(headline.x, headline.y);
    const editor = container.querySelector<HTMLTextAreaElement>('textarea.text-editor');
    if (editor === null) throw new Error('Text editor did not open');

    // A real stage has measurable client dimensions; jsdom reports 0, which
    // legitimately disables the caret keeper, so hand it a stage-sized one.
    const stage = editor.parentElement;
    if (stage === null) throw new Error('Editor has no stage parent');
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: STAGE_WIDTH });
    Object.defineProperty(stage, 'clientHeight', { configurable: true, value: STAGE_HEIGHT });

    const longPaste = Array.from({ length: 180 }, (_, index) => `Pasted line ${index + 1}`).join('\n');
    // Real paste sequence: paste event marks the change, then the input lands.
    editor.dispatchEvent(new Event('paste', { bubbles: true }));
    setDomValue(editor, longPaste);
    await act(async () => editor.dispatchEvent(new Event('input', { bubbles: true })));

    // Auto-height fit: one wrap per change, height = lines × fontSize × lineHeight.
    const updated = store.getNode(node.id);
    if (updated === undefined || updated.type !== 'text') throw new Error('Text vanished');
    expect(updated.size.height).toBeCloseTo(180 * 68 * 1.1, 6);
    expect(updated.size.width).toBe(node.size.width);

    // The paste tail sits thousands of pixels below the fold, and the camera
    // did NOT jump to it: paste keeps the viewport exactly where the user is
    // (the "camera jumps to the end of the text" report). The box grows in
    // place instead; scrolling to the tail is the user's call.
    const studio = (window as unknown as { __studio?: { getCamera: () => Camera } }).__studio;
    if (studio === undefined) throw new Error('Studio debug hook missing');
    const after = studio.getCamera();
    expect(after.x).toBeCloseTo(cam.x, 6);
    expect(after.y).toBeCloseTo(cam.y, 6);
    expect(after.zoom).toBe(cam.zoom);
    // The editor's own scroll stays pinned to the text head, not the tail.
    expect(editor.scrollTop).toBe(0);

    delete (stage as unknown as Record<string, unknown>)['clientWidth'];
    delete (stage as unknown as Record<string, unknown>)['clientHeight'];
  });

  it('pans the caret back into view while typing at the tail of a tall auto-height box', async () => {
    const store = studioStore();
    const node = Object.values(store.nodes).find((candidate) => candidate.name === 'Headline');
    if (node === undefined || node.type !== 'text') throw new Error('Headline text node not found');
    const cam = expectedCamera();
    const headline = worldToScreen(cam, { x: 260, y: 230 });
    await doubleClickAt(headline.x, headline.y);
    const editor = container.querySelector<HTMLTextAreaElement>('textarea.text-editor');
    if (editor === null) throw new Error('Text editor did not open');

    const stage = editor.parentElement;
    if (stage === null) throw new Error('Editor has no stage parent');
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: STAGE_WIDTH });
    Object.defineProperty(stage, 'clientHeight', { configurable: true, value: STAGE_HEIGHT });

    // Typing (no paste event) drives the caret to the tail of the grown box:
    // the camera follows it minimally — Figma's scroll-to-caret while typing.
    const typed = Array.from({ length: 180 }, (_, index) => `Typed line ${index + 1}`).join('\n');
    setDomValue(editor, typed);
    await act(async () => editor.dispatchEvent(new Event('input', { bubbles: true })));

    const studio = (window as unknown as { __studio?: { getCamera: () => Camera } }).__studio;
    if (studio === undefined) throw new Error('Studio debug hook missing');
    const after = studio.getCamera();
    const lineH = 68 * 1.1;
    const caretBottomWorld = node.position.y + 180 * lineH;
    const caretBottomScreenY = (caretBottomWorld - after.y) * after.zoom;
    expect(caretBottomScreenY).toBeCloseTo(STAGE_HEIGHT - 96, 0);
    expect(after.zoom).toBe(cam.zoom);

    delete (stage as unknown as Record<string, unknown>)['clientWidth'];
    delete (stage as unknown as Record<string, unknown>)['clientHeight'];
  });

  it('commits non-empty text edit on Escape and cancels blank text edit (Figma parity), commits on click-away', async () => {
    const store = studioStore();
    const node = Object.values(store.nodes).find((candidate) => candidate.name === 'Headline');
    if (node === undefined || node.type !== 'text') throw new Error('Headline text node not found');
    const original = node.text;
    const cam = expectedCamera();
    const headline = worldToScreen(cam, { x: 260, y: 230 });
    await clickAt(headline.x, headline.y, false, 2);
    let editor = container.querySelector<HTMLTextAreaElement>('textarea.text-editor');
    if (editor === null) throw new Error('Text editor did not open');
    setDomValue(editor, `${original} kept`);
    await act(async () => editor?.dispatchEvent(new Event('input', { bubbles: true })));
    await act(async () => editor?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    const kept = store.getNode(node.id);
    expect(kept?.type === 'text' ? kept.text : undefined).toBe(`${original} kept`);
    expect(store.canUndo).toBe(true);

    await clickAt(headline.x, headline.y, false, 2);
    editor = container.querySelector<HTMLTextAreaElement>('textarea.text-editor');
    if (editor === null) throw new Error('Text editor did not reopen');
    setDomValue(editor, `${original} committed`);
    await act(async () => editor?.dispatchEvent(new Event('input', { bubbles: true })));
    await act(async () => editor?.blur());
    const committed = store.getNode(node.id);
    expect(committed?.type === 'text' ? committed.text : undefined).toBe(`${original} committed`);
    expect(store.canUndo).toBe(true);
  });

  it('removes a fresh empty text layer without a separate undo entry', async () => {
    const store = studioStore();
    const before = Object.keys(store.nodes).length;
    const textTool = container.querySelector<HTMLButtonElement>('button[aria-label="Text tool"]');
    if (textTool === null) throw new Error('Text tool not rendered');
    await act(async () => textTool.click());
    await clickAt(500, 500);
    const editor = container.querySelector<HTMLTextAreaElement>('textarea.text-editor');
    if (editor === null) throw new Error('Fresh text editor did not open');
    await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(Object.keys(store.nodes)).toHaveLength(before);
    expect(store.canUndo).toBe(false);
  });

  it('selects the node under a canvas click', async () => {
    const cam = expectedCamera();
    // Glow centre in world: artboard(0,0) + position(640,470) + half-size(120,120).
    const at = worldToScreen(cam, { x: 760, y: 590 });
    await clickAt(at.x, at.y);
    expect(selectedNames()).toEqual(['Glow']);
  });

  it('shows a constrained corner-radius number field and slider for a rounded rectangle', async () => {
    const cam = expectedCamera();
    // Card block A: card body (860,256) + child (24,24), size 292 × 84.
    const at = worldToScreen(cam, { x: 1030, y: 346 });
    // v52.2: the bare click selects the outermost group (Figma model) and
    // the SECOND click drills into the pressed 'Block' leaf whose radius is
    // 12 — the double-click no longer drills (it deep-selects the layer
    // BENEATH the pointer now).
    await clickAt(at.x, at.y);
    await clickAt(at.x, at.y);
    const number = container.querySelector<HTMLInputElement>('input[aria-label="Corner radius"]');
    const slider = container.querySelector<HTMLInputElement>('input[aria-label="Corner radius slider"]');
    expect(number).not.toBeNull();
    expect(slider).not.toBeNull();
    expect(number?.value).toBe('12');
    expect(slider?.min).toBe('0');
    expect(slider?.max).toBe('42');
  });

  it('creates a main component from the context menu and undoes it', async () => {
    const cam = expectedCamera();
    const at = worldToScreen(cam, { x: 1030, y: 346 });
    // Drill into the 'Block' leaf first: the bare click selects its
    // outermost group, the second click drills to the leaf, and the
    // component takes the selected node's name (the double-click deep-
    // selects beneath since v52.2 — not a drill).
    await clickAt(at.x, at.y);
    await clickAt(at.x, at.y);
    await contextMenuAt(at.x, at.y);
    await clickMenuItem('Create Component');
    expect(container.querySelector('.component-name')?.textContent).toContain('Block');
    expect(container.querySelector('[aria-label="Main component: Block"]')).not.toBeNull();

    const undo = container.querySelector<HTMLButtonElement>('button[title^="Undo "]');
    if (undo === null) throw new Error('Undo button not found');
    await act(async () => {
      undo.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    // The menu owns component creation now; the offer returns after undo.
    await contextMenuAt(at.x, at.y);
    const items = [...document.body.querySelectorAll<HTMLButtonElement>('.context-menu-item')];
    const create = items.find((el) => el.textContent === 'Create Component');
    expect(create).toBeDefined();
    expect(create?.disabled).toBe(false);
  });

  it('explains why an Instance from a Pasteboard source is rejected', async () => {
    const store = studioStore();
    let sourceId = '';
    await act(async () => {
      const source = store.add(
        createRect({ id: 'pasteboard-component-source', name: 'Pasteboard Component Source' }),
        store.rootId,
      );
      sourceId = source.id;
      store.createComponent(source.id);
    });
    const sourceRow = [...container.querySelectorAll<HTMLElement>('.layer-row')].find((row) =>
      row.textContent?.includes('Pasteboard Component Source'),
    );
    if (sourceRow === undefined) throw new Error('Pasteboard source layer not found');
    await act(async () => {
      sourceRow.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const createInstance = container.querySelector<HTMLButtonElement>('button[aria-label="Create instance"]');
    if (createInstance === null) throw new Error(`Create instance button not found for ${sourceId}`);
    await act(async () => {
      createInstance.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Cannot create an Instance from a Pasteboard source',
    );
    expect(store.canUndo).toBe(true);
    expect(store.undoLabel).not.toBe('Create instance');
  });

  it('creates an instance and records a local transform override', async () => {
    const cam = expectedCamera();
    const at = worldToScreen(cam, { x: 1030, y: 346 });
    await clickAt(at.x, at.y);
    await contextMenuAt(at.x, at.y);
    await clickMenuItem('Create Component');
    const createInstance = container.querySelector<HTMLButtonElement>('button[aria-label="Create instance"]');
    if (createInstance === null) throw new Error('Create instance button not found');
    await act(async () => {
      createInstance.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('.component-section .badge')?.textContent).toBe('Instance');
    expect(container.querySelector('.instance-structure-status')?.textContent).toContain('In sync');

    const center = worldToScreen(cam, { x: 1046, y: 338 });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', center.x, center.y));
      canvas().dispatchEvent(pointer('pointermove', center.x + 12, center.y));
      canvas().dispatchEvent(pointer('pointerup', center.x + 12, center.y));
    });
    expect(container.querySelector('button[aria-label="Reset instance overrides"]')).not.toBeNull();

    const reset = container.querySelector<HTMLButtonElement>('button[aria-label="Reset instance overrides"]');
    if (reset === null) throw new Error('Reset overrides button not found');
    await act(async () => {
      reset.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('button[aria-label="Reset instance overrides"]')).toBeNull();
  });

  it('drags the direct corner handle and undoes the radius transaction independently', async () => {
    const cam = expectedCamera();
    const selectAt = worldToScreen(cam, { x: 1030, y: 346 });
    // Drill into the 'Block' leaf: the bare click selects its outermost
    // group, the second click drills to the leaf (v52.2: the double-click
    // itself deep-selects BENEATH, so it is no longer the drill gesture).
    await clickAt(selectAt.x, selectAt.y);
    await clickAt(selectAt.x, selectAt.y);
    // The handle floats at least 14 screen px inside the corner, so resolve
    // it through the engine instead of hardcoding the arc centre.
    const live = studioStore();
    const selectedId = studioSelection()[0];
    if (selectedId === undefined) throw new Error('expected a selected card body');
    const handleWorld = cornerRadiusHandleWorldPosition(live.nodes, selectedId, cam);
    if (handleWorld === null) throw new Error('expected a visible corner handle');
    const handle = worldToScreen(cam, handleWorld);
    // Drag diagonally inward by 48·f local units: the delta mapping turns
    // that into +48 radius units, clamped at this box's maximum of 42 —
    // proving the handle rides the radius all the way to full rounding
    // (the old bug froze it part-way) and matches the number field.
    const target = worldToScreen(cam, {
      x: handleWorld.x - 48 * ARC_MIDPOINT_FRACTION,
      y: handleWorld.y + 48 * ARC_MIDPOINT_FRACTION,
    });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', handle.x, handle.y));
      canvas().dispatchEvent(pointer('pointermove', target.x, target.y));
      canvas().dispatchEvent(pointer('pointerup', target.x, target.y));
    });
    const number = container.querySelector<HTMLInputElement>('input[aria-label="Corner radius"]');
    expect(number?.value).toBe('42');
    const undo = container.querySelector<HTMLButtonElement>('button[title^="Undo "]');
    if (undo === null) throw new Error('Undo button not found');
    await act(async () => {
      undo.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Corner radius"]')?.value).toBe('12');
  });

  it('paints the selection outline with the scene transform of the node', async () => {
    const cam = expectedCamera();
    const at = worldToScreen(cam, { x: 760, y: 590 });
    await clickAt(at.x, at.y);

    const run = lastRun();
    const sceneGlow = run.find(
      (r) => r.op === 'fill' && r.fillStyle === '#7DA2FF' && hasEllipse(r, 120, 120, 120, 120),
    );
    const overlayGlow = run.find(
      (r) => r.op === 'stroke' && r.strokeStyle === '#4C8DFF' && hasEllipse(r, 120, 120, 120, 120),
    );
    expect(sceneGlow).toBeDefined();
    expect(overlayGlow).toBeDefined();
    if (sceneGlow === undefined || overlayGlow === undefined) return;

    // Relative consistency: outline and fill share one transform.
    expect(matrixEquals(sceneGlow.ctm, overlayGlow.ctm)).toBe(true);

    // Absolute correctness: that transform maps glow-local coords to the
    // screen position the camera mathematics predicts.
    const demo = createDemoStore();
    const expected = compose(
      worldMatrix(demo.store.nodes, 'glow'),
      cameraMatrix(cam),
      scaling(1),
    );
    expect(matrixEquals(sceneGlow.ctm, expected)).toBe(true);
  });

  it('moves the selection by drag and undoes it in one step', async () => {
    const cam = expectedCamera();
    const at = worldToScreen(cam, { x: 760, y: 590 });
    await clickAt(at.x, at.y);
    expect(inspectorX()).toBe('640');

    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', at.x, at.y));
      canvas().dispatchEvent(pointer('pointermove', at.x + 10, at.y));
      canvas().dispatchEvent(pointer('pointermove', at.x + 35, at.y));
      canvas().dispatchEvent(pointer('pointerup', at.x + 35, at.y));
    });

    // The shared 20px attraction field may pull this endpoint toward a
    // contextual layer. The regression is about one gesture/one history entry,
    // so preserve the actual post-snap value for the undo/redo checks.
    const movedX = inspectorX();
    expect(movedX).not.toBe('640');

    const undo = container.querySelector<HTMLButtonElement>('button[title^="Undo "]');
    if (undo === null) throw new Error('Undo button not found');
    await act(async () => {
      undo.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(inspectorX()).toBe('640');

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          code: 'KeyY',
          key: 'y',
          ctrlKey: true,
        }),
      );
    });
    expect(inspectorX()).toBe(movedX);

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          code: 'KeyZ',
          key: 'z',
          ctrlKey: true,
        }),
      );
    });
    expect(inspectorX()).toBe('640');
  });

  it('follows the moved layer on successive undo and redo steps', async () => {
    const store = studioStore();
    const cam = expectedCamera();
    const layers = [
      createRect({
        name: 'UndoLayerA',
        position: { x: 120, y: 700 },
        size: { width: 80, height: 60 },
        fills: [{ type: 'solid', color: '#E85D75', opacity: 1 }],
      }),
      createRect({
        name: 'UndoLayerB',
        position: { x: 360, y: 700 },
        size: { width: 80, height: 60 },
        fills: [{ type: 'solid', color: '#4C8DFF', opacity: 1 }],
      }),
      createRect({
        name: 'UndoLayerC',
        position: { x: 600, y: 700 },
        size: { width: 80, height: 60 },
        fills: [{ type: 'solid', color: '#4ED17A', opacity: 1 }],
      }),
    ];
    const originalPositions = layers.map((layer) => ({ ...layer.position }));
    await act(async () => {
      store.transact('Add undo selection fixtures', () => {
        for (const layer of layers) store.add(layer, 'artboard-desktop');
      });
    });

    // Make three separate Move history entries, selecting a different layer
    // for each one. Ctrl disables snapping so the fixture positions are stable.
    for (const layer of layers) {
      const center = worldToScreen(cam, {
        x: layer.position.x + layer.size.width / 2,
        y: layer.position.y + layer.size.height / 2,
      });
      await clickAt(center.x, center.y);
      expect(studioSelection()).toEqual([layer.id]);
      await dragAt(center.x, center.y, center.x + 24, center.y + 8, true);
    }
    expect(studioSelection()).toEqual([layers[2]!.id]);

    const historyKey = async (key: 'z' | 'y'): Promise<void> => {
      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            code: key === 'z' ? 'KeyZ' : 'KeyY',
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    };

    // Undo walks the same layer sequence in reverse. The document position and
    // the selection frame must time-travel together: C, then B, then A.
    for (let index = layers.length - 1; index >= 0; index -= 1) {
      await historyKey('z');
      const layer = layers[index]!;
      expect(studioSelection()).toEqual([layer.id]);
      expect(selectedNames()).toEqual([layer.name]);
      expect(store.require(layer.id).position.x).toBeCloseTo(originalPositions[index]!.x, 3);
      expect(store.require(layer.id).position.y).toBeCloseTo(originalPositions[index]!.y, 3);
    }

    // Redo follows the forward history sequence and restores the matching
    // selection target as well.
    for (let index = 0; index < layers.length; index += 1) {
      await historyKey('y');
      expect(studioSelection()).toEqual([layers[index]!.id]);
      expect(selectedNames()).toEqual([layers[index]!.name]);
    }
  });

  it('double-click reaches the layer beneath; a plain click re-selects the top', async () => {
    const store = studioStore();
    const cam = expectedCamera();
    const cover = createRect({
      name: 'DeepCover',
      position: { x: 1060, y: 620 },
      size: { width: 180, height: 180 },
      fills: [{ type: 'solid', color: '#3366ff', opacity: 1 }],
    });
    const hidden = createEllipse({
      name: 'DeepHidden',
      position: { x: 1120, y: 680 },
      size: { width: 60, height: 60 },
      fills: [{ type: 'solid', color: '#ffaa00', opacity: 1 }],
    });
    await act(async () => {
      store.transact('Add deep-select fixtures', () => {
        // Hidden first, cover last: the cover paints on top and hides the ellipse.
        store.add({ ...hidden, children: [] }, 'artboard-desktop', undefined, 'Add DeepHidden');
        store.add({ ...cover, children: [] }, 'artboard-desktop', undefined, 'Add DeepCover');
      });
    });

    const point = worldToScreen(cam, { x: 1160, y: 710 });
    await clickAt(point.x, point.y);
    expect(selectedNames()).toEqual(['DeepCover']);

    // v52.2: the double-click reaches BENEATH the topmost hit — with NO
    // pre-selection requirement. The covered ellipse is selectable from the
    // canvas on the FIRST double-click (the report: a square under another
    // shape was only reachable from the layers panel; v52.1 still needed the
    // cover pre-selected, which read as "the feature isn't there").
    await doubleClickAt(point.x, point.y);
    expect(selectedNames()).toEqual(['DeepHidden']);
    // Repeated double-clicks keep drilling DOWN the stack; at the bottom
    // non-ancestor layer they stay put (the artboard beneath is an
    // ancestor and never counts as beneath).
    await doubleClickAt(point.x, point.y);
    expect(selectedNames()).toEqual(['DeepHidden']);
    // A plain click re-selects the topmost layer under the pointer.
    await clickAt(point.x, point.y);
    expect(selectedNames()).toEqual(['DeepCover']);

    // The covered layer stays reachable through the layers panel.
    const hiddenRow = container.querySelector<HTMLElement>(`[data-layer-id="${hidden.id}"]`);
    if (hiddenRow === null) throw new Error('Layer row not rendered');
    await act(async () => hiddenRow.click());
    expect(selectedNames()).toEqual(['DeepHidden']);
  });

  it('keeps a deep-selected hidden layer draggable where it sits', async () => {
    const store = studioStore();
    const cam = expectedCamera();
    const cover = createRect({
      name: 'DragCover',
      position: { x: 1060, y: 620 },
      size: { width: 180, height: 180 },
      fills: [{ type: 'solid', color: '#3366ff', opacity: 1 }],
    });
    const hidden = createEllipse({
      name: 'DragHidden',
      position: { x: 1120, y: 680 },
      size: { width: 60, height: 60 },
      fills: [{ type: 'solid', color: '#ffaa00', opacity: 1 }],
    });
    await act(async () => {
      store.transact('Add drag fixtures', () => {
        store.add({ ...hidden, children: [] }, 'artboard-desktop', undefined, 'Add DragHidden');
        store.add({ ...cover, children: [] }, 'artboard-desktop', undefined, 'Add DragCover');
      });
    });

    // Select the covered ellipse through the layers panel first — the
    // deep-selection press override then hands the drag to it.
    const hiddenRow = container.querySelector<HTMLElement>(`[data-layer-id="${hidden.id}"]`);
    if (hiddenRow === null) throw new Error('Layer row not rendered');
    await act(async () => hiddenRow.click());
    expect(selectedNames()).toEqual(['DragHidden']);

    const point = worldToScreen(cam, { x: 1160, y: 710 });
    const before = store.getNode(hidden.id)?.position;
    if (before === undefined) throw new Error('Hidden ellipse missing');

    // Pressing inside the deep selection drags the hidden ellipse, not the
    // cover. Smart-guide snapping may trim the exact delta, so the assertions
    // stay directional: the ellipse clearly moved right+down, the cover never.
    await dragAt(point.x, point.y, point.x + 40, point.y + 24);
    const after = store.getNode(hidden.id)?.position;
    const coverAfter = store.getNode(cover.id)?.position;
    if (after === undefined || coverAfter === undefined) throw new Error('Fixture disappeared');
    expect(after.x).toBeGreaterThan(before.x + 30 / cam.zoom);
    expect(after.y).toBeGreaterThan(before.y + 15 / cam.zoom);
    expect(coverAfter).toEqual(cover.position);
  });

  it('adds to the selection with shift-click', async () => {
    const cam = expectedCamera();
    const glow = worldToScreen(cam, { x: 760, y: 590 });
    const headline = worldToScreen(cam, { x: 424, y: 242 });
    await clickAt(glow.x, glow.y);
    await clickAt(headline.x, headline.y, true);
    expect(selectedNames().sort()).toEqual(['Glow', 'Headline']);
  });

  it('a click grabs the text painted above the covered selection (v51.9)', async () => {
    const store = studioStore();
    const cam = expectedCamera();
    const bottom = createText({
      name: 'StackBottom',
      position: { x: 300, y: 560 },
      size: { width: 220, height: 48 },
      text: 'Under',
    });
    const top = createText({
      name: 'StackTop',
      position: { x: 340, y: 560 },
      size: { width: 160, height: 48 },
      text: 'Over',
    });
    await act(async () => {
      store.transact('Add stacked text fixtures', () => {
        store.add({ ...bottom, children: [] }, 'artboard-desktop', undefined, 'Add StackBottom');
        store.add({ ...top, children: [] }, 'artboard-desktop', undefined, 'Add StackTop');
      });
    });

    // The report: with the lower text selected, clicking the text painted
    // above never selected it — every click kept the cover or fell into text
    // edit mode, and the layer panel was the only way out.
    const row = container.querySelector<HTMLElement>(`[data-layer-id="${bottom.id}"]`);
    if (row === null) throw new Error('Layer row not rendered');
    await act(async () => row.click());
    expect(selectedNames()).toEqual(['StackBottom']);

    // One bare click over the stack must land on the TOP text.
    const point = worldToScreen(cam, { x: 360, y: 584 });
    await clickAt(point.x, point.y);
    expect(selectedNames()).toEqual(['StackTop']);
  });

  it('a double-click drills from an image to the square painted beneath it (v51.9)', async () => {
    const store = studioStore();
    const cam = expectedCamera();
    const square = createRect({
      name: 'UnderSquare',
      position: { x: 1060, y: 620 },
      size: { width: 180, height: 180 },
      fills: [{ type: 'solid', color: '#3366ff', opacity: 1 }],
    });
    const photo = createImage({
      name: 'CoverPhoto',
      position: { x: 1100, y: 660 },
      size: { width: 120, height: 120 },
    });
    await act(async () => {
      store.transact('Add covered square fixtures', () => {
        store.add({ ...square, children: [] }, 'artboard-desktop', undefined, 'Add UnderSquare');
        store.add({ ...photo, children: [] }, 'artboard-desktop', undefined, 'Add CoverPhoto');
      });
    });

    const point = worldToScreen(cam, { x: 1160, y: 710 });
    // A plain click selects the topmost image (and plants the double-click
    // base selection, exactly like a real gesture sequence).
    await clickAt(point.x, point.y);
    expect(selectedNames()).toEqual(['CoverPhoto']);
    // Double-click on the already-selected image drills one layer beneath —
    // the square under the photo is now reachable from the canvas.
    await doubleClickAt(point.x, point.y);
    expect(selectedNames()).toEqual(['UnderSquare']);
  });

  it('walks the group hierarchy: a click selects the group, double-click drills to the child', async () => {
    const store = studioStore();
    const cam = expectedCamera();
    const left = createRect({
      name: 'GroupLeft',
      position: { x: 1080, y: 640 },
      size: { width: 60, height: 60 },
      fills: [{ type: 'solid', color: '#3366ff', opacity: 1 }],
    });
    const right = createRect({
      name: 'GroupRight',
      position: { x: 1170, y: 640 },
      size: { width: 60, height: 60 },
      fills: [{ type: 'solid', color: '#ffaa00', opacity: 1 }],
    });
    await act(async () => {
      store.transact('Add group fixtures', () => {
        store.add({ ...left, children: [] }, 'artboard-desktop', undefined, 'Add GroupLeft');
        store.add({ ...right, children: [] }, 'artboard-desktop', undefined, 'Add GroupRight');
      });
    });
    let groupId: string | null = null;
    await act(async () => {
      store.transact('Group fixtures', () => {
        groupId = groupSelection(store, [left.id, right.id]);
      });
    });
    if (groupId === null) throw new Error('Group was not created');
    // The created group's stored box hugs its content — no factory box.
    const box = store.require(groupId);
    expect(box.position.x).toBeCloseTo(1080);
    expect(box.position.y).toBeCloseTo(640);
    expect(box.size.width).toBeCloseTo(150);
    expect(box.size.height).toBeCloseTo(60);

    const point = worldToScreen(cam, { x: 1100, y: 660 });
    // Figma model: the first bare click selects the outermost group…
    await clickAt(point.x, point.y);
    expect(studioSelection()).toEqual([groupId]);
    // …and a double-click drills down to the pressed child.
    await doubleClickAt(point.x, point.y);
    expect(studioSelection()).toEqual([left.id]);

    // Escape climbs the whole container chain, Figma behaviour: the group,
    // then the owning artboard, and only then deselects.
    await pressKey('Escape');
    expect(studioSelection()).toEqual([groupId]);
    await pressKey('Escape');
    expect(studioSelection()).toEqual(['artboard-desktop']);
    await pressKey('Escape');
    expect(studioSelection()).toEqual([]);
  });

  it('escape climbs from a layer to its artboard, then deselects — the export-the-board path', async () => {
    const cam = expectedCamera();
    const glow = worldToScreen(cam, { x: 760, y: 590 });
    await clickAt(glow.x, glow.y);
    expect(selectedNames()).toEqual(['Glow']);

    // Figma's escape walk covers frames too: layer → artboard → deselect.
    // Selecting the board is exactly how its "export as one image" works.
    await pressKey('Escape');
    expect(studioSelection()).toEqual(['artboard-desktop']);
    expect(selectedNames()).toEqual(['Landing / Desktop']);
    await pressKey('Escape');
    expect(studioSelection()).toEqual([]);
  });

  it('runs clipboard, lock, hide, group and export commands from the context menu', async () => {
    const store = studioStore();
    const cam = expectedCamera();
    // Pasteboard band below both artboards: the fixtures must not sit on the
    // mobile board, or its background wins the right-click pre-selection.
    const a = createRect({ name: 'MenuA', position: { x: 1400, y: 880 }, size: { width: 60, height: 60 } });
    const b = createRect({ name: 'MenuB', position: { x: 1490, y: 880 }, size: { width: 60, height: 60 } });
    await act(async () => {
      store.transact('Add menu fixtures', () => {
        store.add({ ...a, children: [] }, 'artboard-desktop', undefined, 'Add MenuA');
        store.add({ ...b, children: [] }, 'artboard-desktop', undefined, 'Add MenuB');
      });
    });
    const pointA = worldToScreen(cam, { x: 1430, y: 910 });
    const pointB = worldToScreen(cam, { x: 1520, y: 910 });

    // Right-click pre-selects the hit node, then Copy fills the clipboard.
    await contextMenuAt(pointA.x, pointA.y);
    expect(studioSelection()).toEqual([a.id]);
    await clickMenuItem('Copy');

    // Paste lands with the clipboard's top-left at the right-click point.
    // The point is empty pasteboard: no pre-selection fires, so the paste
    // keeps the source's original parent and world placement.
    const pasteAt = worldToScreen(cam, { x: 1600, y: 880 });
    await contextMenuAt(pasteAt.x, pasteAt.y);
    await clickMenuItem('Paste');
    const pastedId = studioSelection()[0];
    if (pastedId === undefined) throw new Error('expected the pasted copy to be selected');
    const pasted = store.require(pastedId);
    expect(pasted.name).toBe('MenuA');
    expect(pasted.position.x).toBeCloseTo(1600, 3);
    expect(pasted.position.y).toBeCloseTo(880, 3);

    // Lock/Unlock toggle the selection's locked flag.
    await contextMenuAt(pointA.x, pointA.y);
    await clickMenuItem('Lock');
    expect(store.require(a.id).locked).toBe(true);
    await contextMenuAt(pointA.x, pointA.y);
    await clickMenuItem('Unlock');
    expect(store.require(a.id).locked).toBe(false);

    // Hide/Show toggle visibility.
    await contextMenuAt(pointA.x, pointA.y);
    await clickMenuItem('Hide');
    expect(store.require(a.id).visible).toBe(false);
    await contextMenuAt(pointA.x, pointA.y);
    await clickMenuItem('Show');
    expect(store.require(a.id).visible).toBe(true);

    // Group/Ungroup wrap and release the two fixtures.
    await clickAt(pointA.x, pointA.y);
    await clickAt(pointB.x, pointB.y, true);
    expect(studioSelection().sort()).toEqual([a.id, b.id].sort());
    await contextMenuAt(pointB.x, pointB.y);
    await clickMenuItem('Group');
    const menuGroupId = studioSelection()[0];
    if (menuGroupId === undefined) throw new Error('expected the new group to be selected');
    expect(store.require(menuGroupId).type).toBe('group');
    await contextMenuAt(pointB.x, pointB.y);
    await clickMenuItem('Ungroup');
    expect(studioSelection().sort()).toEqual([a.id, b.id].sort());

    // Delete removes the pressed layer: deselect on the empty pasteboard
    // first, so the right-click pre-selects MenuB alone instead of keeping
    // the multi-selection (Figma keeps a selection the right-click lands in).
    await clickAt(pointA.x - 60, pointA.y);
    await contextMenuAt(pointB.x, pointB.y);
    await clickMenuItem('Delete');
    expect(store.getNode(b.id)).toBeUndefined();
    expect(store.getNode(a.id)).toBeDefined();

    // Export selection… opens the export dialog for the live selection.
    await contextMenuAt(pointA.x, pointA.y);
    await clickMenuItem('Export selection…');
    expect(container.querySelector('.export-dialog')).not.toBeNull();
    const closeExport = container.querySelector<HTMLButtonElement>('button[aria-label="Close export"]');
    if (closeExport === null) throw new Error('Close export button not found');
    await act(async () => {
      closeExport.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('.export-dialog')).toBeNull();
  });

  it('stretches a lone group\'s content from an edge handle by default (single axis)', async () => {
    const store = studioStore();
    const cam = expectedCamera();
    const left = createRect({ name: 'EdgeLeft', position: { x: 1080, y: 640 }, size: { width: 60, height: 60 } });
    const right = createRect({ name: 'EdgeRight', position: { x: 1170, y: 640 }, size: { width: 60, height: 60 } });
    await act(async () => {
      store.transact('Add edge fixtures', () => {
        store.add({ ...left, children: [] }, 'artboard-desktop', undefined, 'Add EdgeLeft');
        store.add({ ...right, children: [] }, 'artboard-desktop', undefined, 'Add EdgeRight');
      });
    });
    let groupId: string | null = null;
    await act(async () => {
      store.transact('Group edge fixtures', () => {
        groupId = groupSelection(store, [left.id, right.id]);
      });
    });
    if (groupId === null) throw new Error('Group was not created');
    const inside = worldToScreen(cam, { x: 1100, y: 660 });
    await clickAt(inside.x, inside.y);
    expect(studioSelection()).toEqual([groupId]);

    // Edge drag (no Shift) — Figma single-axis stretch: every leaf's width
    // follows the box scale, heights stay, and the shapes genuinely squash.
    const bounds = leavesBounds(store.nodes, collectScaleLeaves(store.nodes, [groupId]));
    if (bounds === null) throw new Error('Group bounds missing');
    const handleScreen = worldToScreen(cam, multiHandlePositions(bounds)['e']);
    await dragAt(handleScreen.x, handleScreen.y, handleScreen.x - 30, handleScreen.y);

    const scaleX = (150 - 30 / cam.zoom) / 150;
    const movedLeft = store.require(left.id);
    const movedRight = store.require(right.id);
    expect(movedLeft.size.width).toBeCloseTo(60 * scaleX, 2);
    expect(movedLeft.size.height).toBeCloseTo(60, 3);
    expect(movedRight.size.width).toBeCloseTo(60 * scaleX, 2);
    expect(movedRight.size.height).toBeCloseTo(60, 3);
    // The gap rides the same mapping, so the row stretches evenly.
    const gapAfter = movedRight.position.x - (movedLeft.position.x + movedLeft.size.width);
    expect(gapAfter).toBeCloseTo(30 * scaleX, 2);
    // The stored group box re-hugs the scaled content on commit.
    const box = store.require(groupId);
    expect(box.size.width).toBeCloseTo(
      movedRight.position.x + movedRight.size.width - movedLeft.position.x,
      3,
    );
  });

  it('scales a multi-selection uniformly from a corner without Shift (photos keep their ratio)', async () => {
    const store = studioStore();
    const cam = expectedCamera();
    // Two loose images with different aspect ratios — the multi-import case.
    const square = createRect({ name: 'PhotoSquare', position: { x: 1080, y: 640 }, size: { width: 60, height: 60 } });
    const wide = createRect({ name: 'PhotoWide', position: { x: 1170, y: 640 }, size: { width: 120, height: 60 } });
    await act(async () => {
      store.transact('Add scale fixtures', () => {
        store.add({ ...square, children: [] }, 'artboard-desktop', undefined, 'Add PhotoSquare');
        store.add({ ...wide, children: [] }, 'artboard-desktop', undefined, 'Add PhotoWide');
      });
    });
    const aCenter = worldToScreen(cam, { x: 1110, y: 670 });
    const bCenter = worldToScreen(cam, { x: 1230, y: 670 });
    await clickAt(aCenter.x, aCenter.y);
    await clickAt(bCenter.x, bCenter.y, true);
    expect([...studioSelection()].sort()).toEqual([square.id, wide.id].sort());

    // Plain corner drag — the Figma default: ONE shared factor for the whole
    // selection, so every leaf keeps its own width:height ratio. No Shift.
    const bounds = leavesBounds(store.nodes, collectScaleLeaves(store.nodes, [square.id, wide.id]));
    if (bounds === null) throw new Error('Bounds missing');
    const handle = worldToScreen(cam, multiHandlePositions(bounds)['se']);
    await dragAt(handle.x, handle.y, handle.x + 40, handle.y + 20);

    const expected = Math.max(
      (bounds.width + 40 / cam.zoom) / bounds.width,
      (bounds.height + 20 / cam.zoom) / bounds.height,
    );
    const sq = store.require(square.id);
    const wd = store.require(wide.id);
    // Square stays 1:1, wide stays 2:1 — both grown by the same factor.
    expect(sq.size.width).toBeCloseTo(60 * expected, 2);
    expect(sq.size.height).toBeCloseTo(60 * expected, 2);
    expect(wd.size.width).toBeCloseTo(120 * expected, 2);
    expect(wd.size.height).toBeCloseTo(60 * expected, 2);
    expect(wd.size.width / wd.size.height).toBeCloseTo(2, 2);
    expect(sq.size.width / sq.size.height).toBeCloseTo(1, 2);
    // The opposite corner anchors: the nw-most leaf keeps its origin.
    expect(sq.position.x).toBeCloseTo(1080, 1);
    expect(sq.position.y).toBeCloseTo(640, 1);
  });

  it('frees the selection\'s corner ratio only with Shift (deliberate squash)', async () => {
    const store = studioStore();
    const cam = expectedCamera();
    const square = createRect({ name: 'FreeSquare', position: { x: 1080, y: 640 }, size: { width: 60, height: 60 } });
    const wide = createRect({ name: 'FreeWide', position: { x: 1170, y: 640 }, size: { width: 120, height: 60 } });
    await act(async () => {
      store.transact('Add free-corner fixtures', () => {
        store.add({ ...square, children: [] }, 'artboard-desktop', undefined, 'Add FreeSquare');
        store.add({ ...wide, children: [] }, 'artboard-desktop', undefined, 'Add FreeWide');
      });
    });
    const aCenter = worldToScreen(cam, { x: 1110, y: 670 });
    const bCenter = worldToScreen(cam, { x: 1230, y: 670 });
    await clickAt(aCenter.x, aCenter.y);
    await clickAt(bCenter.x, bCenter.y, true);

    const bounds = leavesBounds(store.nodes, collectScaleLeaves(store.nodes, [square.id, wide.id]));
    if (bounds === null) throw new Error('Bounds missing');
    const handle = worldToScreen(cam, multiHandlePositions(bounds)['se']);
    await dragAt(handle.x, handle.y, handle.x + 40, handle.y + 20, false, true);

    // Shift + corner drag: width and height follow the pointer independently,
    // so leaves distort — the one deliberate way to squash a selection.
    const scaleX = (bounds.width + 40 / cam.zoom) / bounds.width;
    const scaleY = (bounds.height + 20 / cam.zoom) / bounds.height;
    expect(scaleX).not.toBeCloseTo(scaleY, 3);
    const sq = store.require(square.id);
    const wd = store.require(wide.id);
    expect(sq.size.width).toBeCloseTo(60 * scaleX, 2);
    expect(sq.size.height).toBeCloseTo(60 * scaleY, 2);
    expect(wd.size.width).toBeCloseTo(120 * scaleX, 2);
    expect(wd.size.height).toBeCloseTo(60 * scaleY, 2);
    expect(wd.size.width / wd.size.height).not.toBeCloseTo(2, 1);
  });

  it('keeps a lone node\'s ratio from a corner by default and frees it with Shift', async () => {
    const store = studioStore();
    const cam = expectedCamera();
    const box = createRect({ name: 'SoloBox', position: { x: 1080, y: 640 }, size: { width: 60, height: 60 } });
    await act(async () => {
      store.transact('Add solo fixture', () => {
        store.add({ ...box, children: [] }, 'artboard-desktop', undefined, 'Add SoloBox');
      });
    });
    const center = worldToScreen(cam, { x: 1110, y: 670 });
    await clickAt(center.x, center.y);
    expect(studioSelection()).toEqual([box.id]);

    // Plain corner drag: proportional — the square stays square (the Figma
    // default, no Shift). Ctrl disables snapping so the assertion tracks
    // the raw pointer geometry.
    const handle = worldToScreen(cam, { x: 1140, y: 700 });
    await dragAt(handle.x, handle.y, handle.x + 48, handle.y + 16, true);
    const locked = store.require(box.id);
    const lockedScale = Math.max(
      (60 + 48 / cam.zoom) / 60,
      (60 + 16 / cam.zoom) / 60,
    );
    expect(locked.size.width).toBeCloseTo(60 * lockedScale, 2);
    expect(locked.size.height).toBeCloseTo(60 * lockedScale, 2);
    expect(locked.size.width).toBeCloseTo(locked.size.height, 2);

    // Shift + corner drag on a fresh box: the corner frees — the box follows
    // the pointer independently.
    const box2 = createRect({ name: 'SoloBoxShift', position: { x: 1080, y: 760 }, size: { width: 60, height: 60 } });
    await act(async () => {
      store.transact('Add solo shift fixture', () => {
        store.add({ ...box2, children: [] }, 'artboard-desktop', undefined, 'Add SoloBoxShift');
      });
    });
    const center2 = worldToScreen(cam, { x: 1110, y: 790 });
    await clickAt(center2.x, center2.y);
    expect(studioSelection()).toEqual([box2.id]);
    const handle2 = worldToScreen(cam, { x: 1140, y: 820 });
    await dragAt(handle2.x, handle2.y, handle2.x + 48, handle2.y + 16, true, true);
    const freed = store.require(box2.id);
    expect(freed.size.width).toBeCloseTo(60 + 48 / cam.zoom, 2);
    expect(freed.size.height).toBeCloseTo(60 + 16 / cam.zoom, 2);
  });
});

it('drags a child of a selected group as the whole group (Figma hierarchy)', async () => {
  const store = studioStore();
  const cam = expectedCamera();
  let groupId = '';
  let childId = '';
  await act(async () => {
    store.transact('Add group drag fixtures', () => {
      const child = store.add(
        createRect({ name: 'GroupChild', position: { x: 320, y: 320 }, size: { width: 80, height: 60 } }),
        'artboard-desktop',
      );
      const group = store.add(createGroup({ name: 'TheGroup', children: [] }), 'artboard-desktop');
      store.move(child.id, group.id, undefined, 'Add group drag fixtures');
      groupId = group.id;
      childId = child.id;
    });
  });

  const point = worldToScreen(cam, { x: 350, y: 340 });
  await clickAt(point.x, point.y);
  // First contact selects the OUTERMOST group, not the pressed leaf.
  expect(selectedNames()).toEqual(['TheGroup']);

  const groupBefore = { ...store.require(groupId).position };
  const childBefore = { ...store.require(childId).position };
  await dragAt(point.x, point.y, point.x + 40, point.y + 20);
  const groupAfter = store.require(groupId).position;
  const childAfter = store.require(childId).position;
  // Dragging "the child" moves the whole group; the child keeps its
  // parent-relative position. Margins tolerate snap trimming (max 6px/axis).
  expect(groupAfter.x).toBeGreaterThan(groupBefore.x + 30 / cam.zoom);
  expect(groupAfter.y).toBeGreaterThan(groupBefore.y + 10 / cam.zoom);
  expect(childAfter).toEqual(childBefore);
});

it('keeps group membership through resize, move, and child deep-selection', async () => {
  const store = studioStore();
  const cam = expectedCamera();
  const left = createRect({ name: 'StableGroupLeft', position: { x: 320, y: 320 }, size: { width: 80, height: 60 } });
  const right = createRect({ name: 'StableGroupRight', position: { x: 440, y: 330 }, size: { width: 70, height: 50 } });
  let groupId = '';
  await act(async () => {
    store.transact('Create stable group fixture', () => {
      const leftNode = store.add({ ...left, children: [] }, 'artboard-desktop');
      const rightNode = store.add({ ...right, children: [] }, 'artboard-desktop');
      const created = groupSelection(store, [leftNode.id, rightNode.id]);
      if (created === null) throw new Error('Stable group was not created');
      groupId = created;
    });
  });
  const assertMembership = (): void => {
    const group = store.require(groupId);
    expect(group.type).toBe('group');
    if (group.type !== 'group') throw new Error('Stable group disappeared');
    expect(group.children).toEqual(expect.arrayContaining([left.id, right.id]));
    expect(store.require(left.id).parent).toBe(groupId);
    expect(store.require(right.id).parent).toBe(groupId);
  };
  assertMembership();

  const firstCenter = worldToScreen(cam, { x: 360, y: 350 });
  await clickAt(firstCenter.x, firstCenter.y);
  expect(studioSelection()).toEqual([groupId]);
  const beforeResize = leavesBounds(store.nodes, collectScaleLeaves(store.nodes, [groupId]));
  if (beforeResize === null) throw new Error('Stable group bounds missing');
  const resizeHandle = worldToScreen(cam, multiHandlePositions(beforeResize)['se']);
  await dragAt(resizeHandle.x, resizeHandle.y, resizeHandle.x + 32, resizeHandle.y + 18, true);
  assertMembership();

  const resizedChild = worldBounds(store.nodes, left.id);
  if (resizedChild === null) throw new Error('Resized child bounds missing');
  const movedFrom = worldToScreen(cam, {
    x: resizedChild.x + resizedChild.width / 2,
    y: resizedChild.y + resizedChild.height / 2,
  });
  await dragAt(movedFrom.x, movedFrom.y, movedFrom.x + 36, movedFrom.y + 22, true);
  assertMembership();

  const movedChild = worldBounds(store.nodes, left.id);
  if (movedChild === null) throw new Error('Moved child bounds missing');
  const deepPoint = worldToScreen(cam, {
    x: movedChild.x + movedChild.width / 2,
    y: movedChild.y + movedChild.height / 2,
  });
  await doubleClickAt(deepPoint.x, deepPoint.y);
  expect(selectedNames()).toEqual(['StableGroupLeft']);
  assertMembership();
});

it('recovers undo after a lost pointerup by force-closing the stale gesture', async () => {
  const store = studioStore();
  const cam = expectedCamera();
  await act(async () => {
    store.transact('Add recovery fixture', () => {
      store.add(
        createRect({ name: 'RecoverRect', position: { x: 300, y: 300 }, size: { width: 80, height: 60 } }),
        'artboard-desktop',
      );
    });
  });
  const depthAfterAdd = store.getHistory().depth;

  const point = worldToScreen(cam, { x: 330, y: 320 });
  // Start a drag and never release it: the pointerup is lost (alt-tab,
  // OS-level capture loss). The move transaction stays open.
  await act(async () => {
    canvas().dispatchEvent(pointer('pointerdown', point.x, point.y));
    canvas().dispatchEvent(pointer('pointermove', point.x + 30, point.y + 16));
  });
  expect(store.hasOpenTransaction).toBe(true);

  // The next press force-closes the dangling gesture the same way a release
  // would — previously it orphaned the transaction and undo died silently.
  await clickAt(point.x + 120, point.y + 60);
  expect(store.hasOpenTransaction).toBe(false);
  expect(store.undoLabel).toBe('Move');
  expect(store.undo()).toBe(true);
  // The committed Move entry stays in the stack (undone); nothing extra
  // leaked in behind it.
  expect(store.getHistory().depth).toBe(depthAfterAdd + 1);
  expect(store.getHistory().snapshot().entries[depthAfterAdd]?.label).toBe('Move');
});

/** Paint records produced after `mark`, i.e. by the most recent commit. */
function recordsAfter(mark: number): PaintRecord[] {
  return recorder.records.slice(mark);
}

it('paints a duplicated artboard at full opacity, exactly beside its original', async () => {
  const store = studioStore();
  const readCamera = (): Camera => {
    const studio = (
      window as unknown as { __studio?: { getCamera: () => Camera } }
    ).__studio;
    if (studio?.getCamera === undefined) throw new Error('Studio debug hook is not mounted');
    return studio.getCamera();
  };
  const cameraBefore = readCamera();

  let copyId = '';
  await act(async () => {
    store.transact('Duplicate', () => {
      copyId = duplicateRoots(store, ['artboard-desktop'])[0] ?? '';
    });
  });

  // Placement contract (v12): the copy lands in the same row with a fixed gap.
  const original = store.require('artboard-desktop');
  const copy = store.require(copyId);
  if (copy.type !== 'frame') throw new Error('Duplicate of an artboard must be a frame');
  expect(copy.isArtboard).toBe(true);
  expect(copy.position.x).toBeCloseTo(original.position.x + original.size.width + 100, 3);
  expect(copy.position.y).toBeCloseTo(original.position.y, 3);

  // A duplicate must never yank the user's camera (fit runs per document,
  // not per artboard mutation).
  const cameraAfter = readCamera();
  expect(cameraAfter.x).toBeCloseTo(cameraBefore.x, 6);
  expect(cameraAfter.y).toBeCloseTo(cameraBefore.y, 6);
  expect(cameraAfter.zoom).toBe(cameraBefore.zoom);

  // THE regression the user reported: the copy used to render dimmed at 30%
  // opacity, like pasteboard content, because the renderer's artboard list
  // was a manual snapshot that never learned about the duplicate.
  const mark = recorder.records.length;
  await act(async () => {
    store.setPosition('nav-bg', { x: 0, y: 0 }, 'Repaint trigger');
  });
  const dimmed = recordsAfter(mark).filter(
    (record) => Math.abs(record.globalAlpha - OUTSIDE_ARTBOARD_OPACITY) < 1e-6,
  );
  expect(dimmed).toEqual([]);
});

it('creates an independent Artboard when the Frame tool is drawn on the pasteboard', async () => {
  await act(async () => {
    const frameTool = container.querySelector<HTMLButtonElement>('button[title="Frame (F)"]');
    if (frameTool === null) throw new Error('Frame tool button not rendered');
    frameTool.click();
  });

  const cam = expectedCamera();
  // Below the desktop artboard (832 tall): clear pasteboard.
  const from = worldToScreen(cam, { x: 120, y: 1000 });
  const to = worldToScreen(cam, { x: 420, y: 1200 });
  await dragAt(from.x, from.y, to.x, to.y);

  const store = studioStore();
  const createdId = studioSelection()[0];
  expect(createdId).toBeDefined();
  const created = store.require(createdId!);
  if (created.type !== 'frame') throw new Error('Frame tool must create a frame');
  expect(created.isArtboard).toBe(true);
  expect(created.parent).toBe(store.rootId);
  expect(created.name.startsWith('Artboard')).toBe(true);

  // And it paints as a sheet, never as a dimmed pasteboard ghost.
  const mark = recorder.records.length;
  await act(async () => {
    store.setPosition(createdId!, { x: 120, y: 1000 }, 'Repaint trigger');
  });
  const dimmed = recordsAfter(mark).filter(
    (record) => Math.abs(record.globalAlpha - OUTSIDE_ARTBOARD_OPACITY) < 1e-6,
  );
  expect(dimmed).toEqual([]);
});

it('keeps the Frame tool a plain nested frame when drawn inside an artboard', async () => {
  await act(async () => {
    const frameTool = container.querySelector<HTMLButtonElement>('button[title="Frame (F)"]');
    if (frameTool === null) throw new Error('Frame tool button not rendered');
    frameTool.click();
  });

  const cam = expectedCamera();
  const from = worldToScreen(cam, { x: 200, y: 520 });
  const to = worldToScreen(cam, { x: 380, y: 640 });
  await dragAt(from.x, from.y, to.x, to.y);

  const store = studioStore();
  const createdId = studioSelection()[0];
  expect(createdId).toBeDefined();
  const created = store.require(createdId!);
  if (created.type !== 'frame') throw new Error('Frame tool must create a frame');
  expect(created.isArtboard).toBe(false);
  expect(created.parent).toBe('artboard-desktop');
  expect(created.name.startsWith('Frame')).toBe(true);
});

describe('align & distribute keyboard shortcuts', () => {
  it('aligns the horizontal centres of two layers with Alt+H', async () => {
    const store = studioStore();
    const cam = expectedCamera();
    const a = createRect({
      name: 'AlignFixtureA',
      position: { x: 1000, y: 660 },
      size: { width: 40, height: 40 },
      fills: [{ type: 'solid', color: '#3366ff', opacity: 1 }],
    });
    const b = createRect({
      name: 'AlignFixtureB',
      position: { x: 1240, y: 680 },
      size: { width: 40, height: 40 },
      fills: [{ type: 'solid', color: '#ffaa00', opacity: 1 }],
    });
    await act(async () => {
      store.transact('Add align fixtures', () => {
        store.add(a, 'artboard-desktop', undefined, 'Add AlignFixtureA');
        store.add(b, 'artboard-desktop', undefined, 'Add AlignFixtureB');
      });
    });

    const pa = worldToScreen(cam, { x: 1020, y: 680 });
    const pb = worldToScreen(cam, { x: 1260, y: 700 });
    await clickAt(pa.x, pa.y);
    await clickAt(pb.x, pb.y, true);
    expect(studioSelection().length).toBe(2);

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'h',
          code: 'KeyH',
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    // Both centres converge on the union centre x = (1020 + 1260) / 2 = 1140,
    // so both positions land at 1120. If the pan tool had swallowed Alt+H the
    // positions would be untouched instead.
    expect(store.require(a.id).position.x).toBeCloseTo(1120, 5);
    expect(store.require(b.id).position.x).toBeCloseTo(1120, 5);

    // One undo step reverses both layers together.
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'z',
          code: 'KeyZ',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(store.require(a.id).position.x).toBeCloseTo(1000, 5);
    expect(store.require(b.id).position.x).toBeCloseTo(1240, 5);
  });

  it('drops into Auto Layout as Ignore Auto Layout with Ctrl+Shift and one history step', async () => {
    const store = studioStore();
    const frame = createFrame({
      name: 'IgnoreDropFrame',
      position: { x: 200, y: 200 },
      size: { width: 240, height: 100 },
      layoutMode: 'horizontal',
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
      padding: [12, 12, 12, 12],
      itemSpacing: 12,
    });
    const source = createRect({
      name: 'IgnoreDropSource',
      position: { x: 600, y: 220 },
      size: { width: 80, height: 40 },
    });
    await act(async () => {
      store.transact('Add Ignore Auto Layout fixtures', () => {
        store.add(frame, 'artboard-desktop', undefined, 'Add IgnoreDropFrame');
        store.add(source, 'artboard-desktop', undefined, 'Add IgnoreDropSource');
      });
    });

    const cam = expectedCamera();
    const from = worldToScreen(
      cam,
      applyToPoint(worldMatrix(store.nodes, source.id), {
        x: source.size.width / 2,
        y: source.size.height / 2,
      }),
    );
    const intoFrame = worldToScreen(
      cam,
      applyToPoint(worldMatrix(store.nodes, frame.id), {
        x: frame.size.width / 2,
        y: frame.size.height / 2,
      }),
    );
    const beforeDepth = store.getHistory().depth;
    await clickAt(from.x, from.y);
    expect(studioSelection()).toEqual([source.id]);
    await dragAt(from.x, from.y, intoFrame.x, intoFrame.y, true, true);

    expect(store.require(source.id).parent).toBe(frame.id);
    expect(store.require(source.id).layoutPositioning).toBe('absolute');
    expect(store.getHistory().depth).toBe(beforeDepth + 1);
    expect(store.undoLabel).toBe('Ignore Auto Layout');
    await act(async () => {
      expect(store.undo()).toBe(true);
    });
    expect(store.require(source.id).parent).toBe('artboard-desktop');

    // Releasing Ctrl+Shift before the mouse must fall back to an ordinary
    // in-flow drop, even though the last move carried the override.
    const fromAgain = worldToScreen(
      cam,
      applyToPoint(worldMatrix(store.nodes, source.id), {
        x: source.size.width / 2,
        y: source.size.height / 2,
      }),
    );
    const intoFrameAgain = worldToScreen(
      cam,
      applyToPoint(worldMatrix(store.nodes, frame.id), {
        x: frame.size.width / 2,
        y: frame.size.height / 2,
      }),
    );
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', fromAgain.x, fromAgain.y));
      canvas().dispatchEvent(pointer('pointermove', intoFrameAgain.x, intoFrameAgain.y, true, 1, true));
      canvas().dispatchEvent(pointer('pointerup', intoFrameAgain.x, intoFrameAgain.y));
    });
    expect(store.require(source.id).parent).toBe(frame.id);
    expect(store.require(source.id).layoutPositioning ?? 'auto').toBe('auto');
  });

  it('drops a multi-selection into Auto Layout as one stable block and undoes it', async () => {
    const store = studioStore();
    const frame = createFrame({
      name: 'MultiDropFrame',
      position: { x: 200, y: 200 },
      size: { width: 320, height: 120 },
      layoutMode: 'horizontal',
      layoutSizingHorizontal: 'fixed',
      layoutSizingVertical: 'fixed',
      padding: [12, 12, 12, 12],
      itemSpacing: 12,
    });
    const first = createRect({
      name: 'MultiDropFirst',
      position: { x: 600, y: 220 },
      size: { width: 80, height: 40 },
    });
    const second = createRect({
      name: 'MultiDropSecond',
      position: { x: 720, y: 220 },
      size: { width: 80, height: 40 },
    });
    await act(async () => {
      store.transact('Add multi-drop fixtures', () => {
        store.add(frame, 'artboard-desktop', undefined, 'Add MultiDropFrame');
        store.add(first, 'artboard-desktop', undefined, 'Add MultiDropFirst');
        store.add(second, 'artboard-desktop', undefined, 'Add MultiDropSecond');
      });
    });

    const cam = expectedCamera();
    const screenCenter = (id: string, size: { width: number; height: number }) =>
      worldToScreen(
        cam,
        applyToPoint(worldMatrix(store.nodes, id), {
          x: size.width / 2,
          y: size.height / 2,
        }),
      );
    const firstPoint = screenCenter(first.id, first.size);
    const secondPoint = screenCenter(second.id, second.size);
    const targetPoint = screenCenter(frame.id, frame.size);
    const beforeDepth = store.getHistory().depth;

    await clickAt(firstPoint.x, firstPoint.y);
    await clickAt(secondPoint.x, secondPoint.y, true);
    expect(studioSelection()).toEqual([first.id, second.id]);
    await dragAt(firstPoint.x, firstPoint.y, targetPoint.x, targetPoint.y);

    expect(store.require(frame.id).children).toEqual([first.id, second.id]);
    expect(store.require(first.id).parent).toBe(frame.id);
    expect(store.require(second.id).parent).toBe(frame.id);
    expect(store.require(first.id).layoutPositioning ?? 'auto').toBe('auto');
    expect(store.require(second.id).layoutPositioning ?? 'auto').toBe('auto');
    expect(store.getHistory().depth).toBe(beforeDepth + 1);
    expect(store.undo()).toBe(true);
    expect(store.require(first.id).parent).toBe('artboard-desktop');
    expect(store.require(second.id).parent).toBe('artboard-desktop');
  });

  it('distributes three layers with Ctrl+Alt+H', async () => {
    const store = studioStore();
    const cam = expectedCamera();
    const fixtures = [
      createRect({
        name: 'DistFixtureA',
        position: { x: 1000, y: 660 },
        size: { width: 40, height: 40 },
        fills: [{ type: 'solid', color: '#3366ff', opacity: 1 }],
      }),
      createRect({
        name: 'DistFixtureB',
        position: { x: 1100, y: 680 },
        size: { width: 40, height: 40 },
        fills: [{ type: 'solid', color: '#ffaa00', opacity: 1 }],
      }),
      createRect({
        name: 'DistFixtureC',
        position: { x: 1240, y: 700 },
        size: { width: 40, height: 40 },
        fills: [{ type: 'solid', color: '#4ed17a', opacity: 1 }],
      }),
    ];
    await act(async () => {
      store.transact('Add distribute fixtures', () => {
        for (const fixture of fixtures) {
          store.add(fixture, 'artboard-desktop', undefined, `Add ${fixture.name}`);
        }
      });
    });

    const points = [
      worldToScreen(cam, { x: 1020, y: 680 }),
      worldToScreen(cam, { x: 1120, y: 700 }),
      worldToScreen(cam, { x: 1260, y: 720 }),
    ];
    await clickAt(points[0]!.x, points[0]!.y);
    await clickAt(points[1]!.x, points[1]!.y, true);
    await clickAt(points[2]!.x, points[2]!.y, true);
    expect(studioSelection().length).toBe(3);

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'h',
          code: 'KeyH',
          ctrlKey: true,
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    // Span 1000..1280, sizes 40×3 → equal gaps of 80: only the middle layer
    // moves, from 1100 to 1120. The outer edges stay fixed.
    expect(store.require(fixtures[0]!.id).position.x).toBeCloseTo(1000, 5);
    expect(store.require(fixtures[1]!.id).position.x).toBeCloseTo(1120, 5);
    expect(store.require(fixtures[2]!.id).position.x).toBeCloseTo(1240, 5);
  });
});

describe('v65.0 Figma-parity Frame tool & device presets', () => {
  it('wraps enclosed sibling layers when dragging a Frame around them, returns to Select, and undoes in one step', async () => {
    const store = studioStore();
    const cam = expectedCamera();
    const item = createRect({
      name: 'WrapTarget',
      position: { x: 1020, y: 660 },
      size: { width: 48, height: 36 },
      fills: [{ type: 'solid', color: '#4f46e5', opacity: 1 }],
    });
    await act(async () => {
      store.add(item, 'artboard-desktop', undefined, 'Add WrapTarget');
    });
    const depthBefore = store.getHistory().depth;

    await act(async () => {
      const frameTool = container.querySelector<HTMLButtonElement>('button[title="Frame (F)"]');
      if (frameTool === null) throw new Error('Frame tool button not rendered');
      frameTool.click();
    });

    const from = worldToScreen(cam, { x: 990, y: 640 });
    const to = worldToScreen(cam, { x: 1120, y: 740 });
    await dragAt(from.x, from.y, to.x, to.y);

    const createdId = studioSelection()[0];
    expect(createdId).toBeDefined();
    const created = store.require(createdId!);
    expect(created.type).toBe('frame');
    expect(created.parent).toBe('artboard-desktop');
    expect(store.require(item.id).parent).toBe(created.id);
    // World position preserved inside the new frame
    const worldItem = worldBounds(store.nodes, item.id);
    expect(worldItem).not.toBeNull();
    expect(worldItem!.x).toBeCloseTo(1020, 1);
    expect(worldItem!.y).toBeCloseTo(660, 1);

    // Auto-returns to Select tool (Figma parity)
    const selectBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    expect(selectBtn?.getAttribute('aria-pressed')).toBe('true');

    // Single undo removes the frame and restores WrapTarget to artboard-desktop
    expect(store.getHistory().depth).toBe(depthBefore + 1);
    await act(async () => {
      expect(store.undo()).toBe(true);
    });
    expect(store.getNode(created.id)).toBeUndefined();
    expect(store.require(item.id).parent).toBe('artboard-desktop');
  });

  it('shows Frame presets in the Right Inspector when Frame tool is active and spawns adjacent artboards', async () => {
    const store = studioStore();
    await act(async () => {
      const frameTool = container.querySelector<HTMLButtonElement>('button[title="Frame (F)"]');
      if (frameTool === null) throw new Error('Frame tool button not rendered');
      frameTool.click();
    });

    const inspectorPresets = container.querySelector('[data-testid="inspector-frame-presets"]');
    expect(inspectorPresets).not.toBeNull();
    const mobilePresetBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="inspector-frame-preset-mobile-hd"]',
    );
    expect(mobilePresetBtn).not.toBeNull();

    await act(async () => {
      mobilePresetBtn!.click();
    });

    const createdId = studioSelection()[0];
    expect(createdId).toBeDefined();
    const created = store.require(createdId!);
    expect(created.type).toBe('frame');
    if (created.type !== 'frame') throw new Error('Expected frame');
    expect(created.isArtboard).toBe(true);
    expect(created.size).toEqual({ width: 1080, height: 1920 });
    expect(created.name).toBe('Mobile');
    // Placed right beside the existing artboard(s)
    const desktopBounds = worldBounds(store.nodes, 'artboard-desktop');
    expect(desktopBounds).not.toBeNull();
    const desktopRight = desktopBounds!.x + desktopBounds!.width;
    expect(created.position.x).toBeGreaterThanOrEqual(desktopRight + 80);
    // Returns to Select tool
    const selectBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    expect(selectBtn?.getAttribute('aria-pressed')).toBe('true');
  });

  it('opens the animated Frame presets flyout from the Toolbar Frame slot and spawns a Desktop HD artboard', async () => {
    const store = studioStore();
    const frameBtn = container.querySelector<HTMLButtonElement>('[data-testid="tool-frame-trigger"]');
    expect(frameBtn).not.toBeNull();

    // First click activates Frame tool; second click toggles the presets flyout open immediately.
    await act(async () => {
      frameBtn!.click();
    });
    await act(async () => {
      frameBtn!.click();
    });

    const flyout = container.querySelector('[data-testid="frame-flyout"]');
    expect(flyout).not.toBeNull();
    const desktopHdBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="frame-preset-desktop-hd"]',
    );
    expect(desktopHdBtn).not.toBeNull();

    await act(async () => {
      desktopHdBtn!.click();
    });

    const createdId = studioSelection()[0];
    expect(createdId).toBeDefined();
    const created = store.require(createdId!);
    expect(created.type).toBe('frame');
    if (created.type !== 'frame') throw new Error('Expected frame');
    expect(created.isArtboard).toBe(true);
    expect(created.size).toEqual({ width: 1920, height: 1080 });
    expect(created.name).toBe('Desktop HD');
    expect(container.querySelector('[data-testid="frame-flyout"]')).toBeNull();
  });
});

