// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildExportSvg,
  createFrame,
  createRect,
  createText,
  DEFAULT_LINEAR_GRADIENT,
  DocumentStore,
} from '../engine';
import type { GradientPaint, NodeId } from '../engine';
import { ExportDialog } from './ExportDialog';
import { GradientEditor } from './GradientEditor';
import { Inspector } from './Inspector';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function setDomValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set;
  if (setter === undefined) throw new Error('value setter missing');
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Wave 3 — SVG export clipPath & RTL text-anchor parity', () => {
  it('places transform inside the clipPath geometry element for offset artboards and clipped frames', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const board = createFrame({
      id: 'board-offset',
      name: 'Offset Board',
      isArtboard: true,
      position: { x: 250, y: 120 },
      size: { width: 400, height: 300 },
      clipsContent: true,
    });
    const inner = createFrame({
      id: 'clipped-card',
      name: 'Card',
      position: { x: 20, y: 30 },
      size: { width: 120, height: 80 },
      clipsContent: true,
    });
    const rect = createRect({
      id: 'inner-rect',
      name: 'Inner',
      position: { x: 5, y: 5 },
      size: { width: 50, height: 50 },
    });
    store.transact('seed', () => {
      store.add(board, store.rootId);
      store.add(inner, board.id);
      store.add(rect, inner.id);
    });

    const svg = await buildExportSvg({
      nodes: store.document.nodes,
      rootId: store.rootId,
      bounds: { x: 250, y: 120, width: 400, height: 300 },
      scale: 1,
      artboards: [board.id as NodeId],
    });

    // Must never emit malformed `/> transform="..."</clipPath>` text outside the element.
    expect(svg).not.toContain('/> transform="');
    expect(svg).toMatch(/<clipPath id="clip-\d+"><rect[^>]*transform="matrix\([^"]+\)"\/><\/clipPath>/);
  });

  it('inverts SVG text-anchor for RTL Persian text so right/left alignment matches Canvas2D', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const rtlRight = createText({
      id: 'rtl-right',
      name: 'Persian Right',
      position: { x: 0, y: 0 },
      size: { width: 200, height: 40 },
      text: 'سلام دنیا',
      textAlign: 'right',
      textDirection: 'rtl',
    });
    const rtlLeft = createText({
      id: 'rtl-left',
      name: 'Persian Left',
      position: { x: 0, y: 60 },
      size: { width: 200, height: 40 },
      text: 'سلام دنیا',
      textAlign: 'left',
      textDirection: 'rtl',
    });
    const ltrRight = createText({
      id: 'ltr-right',
      name: 'English Right',
      position: { x: 0, y: 120 },
      size: { width: 200, height: 40 },
      text: 'Hello World',
      textAlign: 'right',
      textDirection: 'ltr',
    });
    store.transact('seed text', () => {
      store.add(rtlRight, store.rootId);
      store.add(rtlLeft, store.rootId);
      store.add(ltrRight, store.rootId);
    });

    const svgRtlRight = await buildExportSvg({
      nodes: store.document.nodes,
      rootId: store.rootId,
      bounds: { x: 0, y: 0, width: 200, height: 40 },
      scale: 1,
      artboards: [],
      includeRoots: [rtlRight.id as NodeId],
    });
    expect(svgRtlRight).toContain('direction="rtl"');
    expect(svgRtlRight).toContain('text-anchor="start"');
    expect(svgRtlRight).toContain('x="200"');

    const svgRtlLeft = await buildExportSvg({
      nodes: store.document.nodes,
      rootId: store.rootId,
      bounds: { x: 0, y: 60, width: 200, height: 40 },
      scale: 1,
      artboards: [],
      includeRoots: [rtlLeft.id as NodeId],
    });
    expect(svgRtlLeft).toContain('direction="rtl"');
    expect(svgRtlLeft).toContain('text-anchor="end"');
    expect(svgRtlLeft).toContain('x="0"');

    const svgLtrRight = await buildExportSvg({
      nodes: store.document.nodes,
      rootId: store.rootId,
      bounds: { x: 0, y: 120, width: 200, height: 40 },
      scale: 1,
      artboards: [],
      includeRoots: [ltrRight.id as NodeId],
    });
    expect(svgLtrRight).toContain('text-anchor="end"');
    expect(svgLtrRight).toContain('x="200"');
  });
});

describe('Wave 3 — ExportDialog dismiss & GradientEditor polish', () => {
  it('dismisses ExportDialog on Escape key and backdrop click', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const board = store.add(
      createFrame({ id: 'b1', isArtboard: true, size: { width: 320, height: 240 } }),
      store.rootId,
    );
    const onClose = vi.fn();
    await act(async () => {
      root.render(
        <ExportDialog
          open
          store={store}
          artboards={[board.id]}
          selection={[board.id]}
          projectFileName="Demo.studio"
          onReplaceSelection={() => {}}
          onClose={onClose}
          onNotify={() => {}}
        />,
      );
    });

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    const backdrop = container.querySelector<HTMLDivElement>('.modal-backdrop');
    expect(backdrop).not.toBeNull();
    await act(async () => {
      backdrop?.click();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('renders a single remove button for 3+ stops and clears dragging state on pointerup', async () => {
    const paint: GradientPaint = {
      type: 'gradient',
      opacity: 1,
      gradient: { ...DEFAULT_LINEAR_GRADIENT },
      stops: [
        { position: 0, color: '#FF0000', alpha: 1 },
        { position: 0.5, color: '#00FF00', alpha: 1 },
        { position: 1, color: '#0000FF', alpha: 1 },
      ],
    };
    await act(async () => {
      root.render(<GradientEditor paint={paint} size={{ width: 200, height: 100 }} onChange={() => {}} />);
    });

    // Only one remove button, never a duplicate trash button from PaintRow.
    expect(container.querySelectorAll('.paint-remove')).toHaveLength(1);

    const wrap = container.querySelector<HTMLElement>('.gradient-strip-wrap');
    if (wrap === null) throw new Error('strip wrap missing');
    vi.spyOn(wrap, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 200,
      bottom: 26,
      width: 200,
      height: 26,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    const handle = container.querySelector<HTMLButtonElement>('button[aria-label="Colour stop at 0%"]');
    if (handle === null) throw new Error('stop handle missing');

    await act(async () => {
      handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 0 }));
      handle.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, button: 0, clientX: 40 }));
    });
    expect(handle.classList.contains('dragging')).toBe(true);

    await act(async () => {
      handle.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 40 }));
    });
    expect(handle.classList.contains('dragging')).toBe(false);
  });
});

describe('Wave 3 — Zero native dialogs & zero native color inputs in Inspector', () => {
  it('uses custom ColorPickerPopover for multi-selection Fill and Stroke swatches', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const a = store.add(
      createRect({
        position: { x: 0, y: 0 },
        size: { width: 40, height: 40 },
        fills: [{ type: 'solid', color: '#112233', opacity: 1 }],
        strokes: [{ color: '#445566', width: 2, align: 'center' }],
      }),
      store.rootId,
    );
    const b = store.add(
      createRect({
        position: { x: 60, y: 0 },
        size: { width: 40, height: 40 },
        fills: [{ type: 'solid', color: '#112233', opacity: 1 }],
        strokes: [{ color: '#445566', width: 2, align: 'center' }],
      }),
      store.rootId,
    );

    await act(async () => {
      root.render(
        <Inspector
          store={store}
          selection={[a.id, b.id]}
          onDelete={() => {}}
          onAlign={() => {}}
          onCreateInstance={() => {}}
          onResetInstanceOverrides={() => {}}
          onSyncInstanceStructure={() => {}}
        />,
      );
    });

    expect(container.querySelectorAll('input[type="color"]')).toHaveLength(0);
    const fillTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="Fill colour"]');
    expect(fillTrigger).not.toBeNull();
    await act(async () => {
      fillTrigger?.click();
    });
    expect(document.querySelector('.color-picker')).not.toBeNull();
  });

  it('creates and binds a variable inline without window.prompt or window.alert and reports duplicates inline', async () => {
    const promptSpy = vi.spyOn(window, 'prompt').mockImplementation(() => {
      throw new Error('window.prompt must never be called');
    });
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {
      throw new Error('window.alert must never be called');
    });

    try {
      const store = new DocumentStore({ freezeSnapshots: false });
      const rect = store.add(
        createRect({
          id: 'var-rect',
          name: 'Card',
          fills: [{ type: 'solid', color: '#3366FF', opacity: 1 }],
        }),
        store.rootId,
      );
      store.createVariable({ name: 'Existing Token', type: 'color', value: '#111111' });

      await act(async () => {
        root.render(
          <Inspector
            store={store}
            selection={[rect.id]}
            onDelete={() => {}}
            onAlign={() => {}}
            onCreateInstance={() => {}}
            onResetInstanceOverrides={() => {}}
            onSyncInstanceStructure={() => {}}
          />,
        );
      });

      const createBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Create Fill color variable"]',
      );
      expect(createBtn).not.toBeNull();
      await act(async () => {
        createBtn?.click();
      });

      const input = container.querySelector<HTMLInputElement>('input[aria-label="Variable name"]');
      expect(input).not.toBeNull();
      expect(input?.value).toBe('Card fill.color');

      // Duplicate name reports error inline instead of calling window.alert.
      await act(async () => {
        setDomValue(input!, 'Existing Token');
      });
      const submitBtn = container.querySelector<HTMLButtonElement>('.variable-create-btn.is-primary');
      await act(async () => {
        submitBtn?.click();
      });
      expect(container.querySelector('.variable-create-error')?.textContent).toContain('already exists');

      // Valid unique name creates & binds variable and closes inline form.
      await act(async () => {
        setDomValue(input!, 'Brand / Accent');
      });
      await act(async () => {
        submitBtn?.click();
      });
      expect(container.querySelector('.variable-create-form')).toBeNull();
      const boundId = store.getVariableBinding(rect.id, 'fill.color');
      expect(boundId).toBeDefined();
      expect(store.document.variables[boundId!]?.name).toBe('Brand / Accent');
      // Bound color variable uses custom ColorSwatchPicker, zero native input[type="color"].
      expect(container.querySelectorAll('input[type="color"]')).toHaveLength(0);
      expect(promptSpy).not.toHaveBeenCalled();
      expect(alertSpy).not.toHaveBeenCalled();
    } finally {
      promptSpy.mockRestore();
      alertSpy.mockRestore();
    }
  });

  it('uses inline confirmation instead of window.confirm for destructive instance structure sync', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockImplementation(() => {
      throw new Error('window.confirm must never be called');
    });
    const onSync = vi.fn();

    try {
      const store = new DocumentStore({ freezeSnapshots: false });
      const board = store.add(
        createFrame({ id: 'sync-board', name: 'Board', isArtboard: true, size: { width: 600, height: 400 } }),
        store.rootId,
      );
      const master = store.add(
        createFrame({ id: 'master', name: 'Button', size: { width: 120, height: 40 } }),
        board.id,
      );
      const label = store.add(
        createRect({ id: 'master-child', name: 'Icon', size: { width: 16, height: 16 } }),
        master.id,
      );
      const comp = store.createComponent(master.id, 'Button');
      const instanceId = store.createInstance(comp.id, board.id, { x: 200, y: 0 });
      // Add a local child inside the instance to trigger 'local-structural-override' out-of-sync state.
      store.add(
        createRect({ id: 'local-extra', name: 'Extra', size: { width: 10, height: 10 } }),
        instanceId,
      );
      // Reference label to keep lint happy.
      expect(label.id).toBe('master-child');

      await act(async () => {
        root.render(
          <Inspector
            store={store}
            selection={[instanceId]}
            onDelete={() => {}}
            onAlign={() => {}}
            onCreateInstance={() => {}}
            onResetInstanceOverrides={() => {}}
            onSyncInstanceStructure={onSync}
          />,
        );
      });

      const syncBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Sync to main component"]',
      );
      expect(syncBtn).not.toBeNull();
      await act(async () => {
        syncBtn?.click();
      });

      // Must show inline confirm instead of invoking callback immediately or calling window.confirm.
      expect(onSync).not.toHaveBeenCalled();
      expect(confirmSpy).not.toHaveBeenCalled();
      const confirmBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Confirm sync to main component"]',
      );
      expect(confirmBtn).not.toBeNull();

      await act(async () => {
        confirmBtn?.click();
      });
      expect(onSync).toHaveBeenCalledWith(instanceId, 'remove-source-match');
      expect(confirmSpy).not.toHaveBeenCalled();
    } finally {
      confirmSpy.mockRestore();
    }
  });
});
