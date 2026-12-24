// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDemoStore } from '../app/demo';
import {
  createPath,
  fitToRect,
  worldBounds,
  worldBoundsOfMany,
  worldToScreen,
} from '../engine';
import type { Camera, PathNode, Vec2 } from '../engine';
import { worldMatrix } from '../engine/scene/scene';
import { applyToPoint } from '../engine/math/matrix';
import { EditorShell } from './EditorShell';

/**
 * v39 — the node-edit operations the Path Editor was missing, driven
 * through the REAL event flow (EditorShell + CanvasStage + store): a bare
 * click on a segment inserts an anchor, a double-click on a segment inserts
 * exactly one, a selected anchor's Delete removes the anchor (never the
 * node — the shell's delete must lose the capture race), a double-click on
 * an anchor toggles corner↔smooth, and Delete with no anchor selection keeps
 * today's node-delete behaviour.
 *
 * v52.3 — the two-phase insert contract (the user's proposal, Figma's model):
 * a segment press + DRAG is fully inert (no bend, no move — the retest
 * "the shape moves while I add a point"), a bare click places AND selects
 * the new anchor, and dragging that anchor afterwards moves only the point
 * while every other anchor stays world-fixed.
 *
 * The stage geometry follows stage.e2e.test.tsx: the mount fit is computed
 * with the same engine math the shell runs, and clicks land on
 * `worldToScreen` of known world points.
 */

const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 800;

beforeAll(() => {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  HTMLCanvasElement.prototype.getContext = () => null;
});

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'getBoundingClientRect',
  );
  Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: function rectStub(this: Element): DOMRect {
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
    },
  });
  originalRectDescriptor = descriptor;
});

let originalRectDescriptor: PropertyDescriptor | undefined;

afterAll(() => {
  if (originalRectDescriptor !== undefined) {
    Object.defineProperty(
      HTMLElement.prototype,
      'getBoundingClientRect',
      originalRectDescriptor,
    );
  }
});

let container: HTMLDivElement;
let root: Root;
let demo: ReturnType<typeof createDemoStore>;
let camera: Camera;
let triId: string;

/** Local-space corner/midpoint table for the mounted square path. */
let origin: Vec2;

beforeEach(async () => {
  demo = createDemoStore();
  const firstArtboard = demo.artboards[0];
  if (firstArtboard === undefined) throw new Error('Demo has no artboards');
  const bounds = worldBounds(demo.store.nodes, firstArtboard);
  if (bounds === null) throw new Error('First artboard has no bounds');
  // A closed square INSIDE the first artboard: 4 anchors, deletable.
  origin = {
    x: bounds.x + bounds.width / 2 - 50,
    y: bounds.y + bounds.height / 2 - 40,
  };
  const square = createPath({
    id: 'square-path',
    points: [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 80 },
      { x: 0, y: 80 },
    ],
    closed: true,
    position: origin,
    size: { width: 100, height: 80 },
  });
  demo.store.add(square, demo.store.rootId);
  triId = square.id;

  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<EditorShell session={demo} />);
  });
  // The shell's mount fit — the same math, so screen points are predictable.
  const artboardBounds = worldBoundsOfMany(demo.store.nodes, demo.artboards);
  if (artboardBounds === null) throw new Error('Demo artboards have no bounds');
  camera = fitToRect(artboardBounds, { width: STAGE_WIDTH, height: STAGE_HEIGHT }, 80, 0.02, 8);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

const canvas = (): HTMLCanvasElement => {
  const el = container.querySelector('canvas');
  if (el === null) throw new Error('No canvas mounted');
  return el;
};

const pointer = (type: string, x: number, y: number, detail = 1): MouseEvent =>
  new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    detail,
  });

async function clickAt(x: number, y: number, detail = 1): Promise<void> {
  await act(async () => {
    canvas().dispatchEvent(pointer('pointerdown', x, y, detail));
    canvas().dispatchEvent(pointer('pointerup', x, y, detail));
  });
}

async function doubleClickAt(x: number, y: number): Promise<void> {
  await act(async () => {
    canvas().dispatchEvent(pointer('pointerdown', x, y, 2));
    canvas().dispatchEvent(pointer('pointerup', x, y, 2));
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

async function pressKey(key: string): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
}

const toScreen = (world: Vec2): Vec2 => worldToScreen(camera, world);

const tri = (): PathNode => {
  const node = demo.store.getNode(triId);
  if (node?.type !== 'path') throw new Error('square path vanished');
  return node;
};

const world = (local: Vec2): Vec2 => ({ x: origin.x + local.x, y: origin.y + local.y });

/**
 * Enters node edit by selecting the LEFT EDGE of the square and pressing
 * Enter — v52.1 moved Node Edit off the double-click (which deep-selects
 * now), and Enter is the command. (Stroke-only path: the centre is not
 * hittable, and the left edge is far from every other interaction point the
 * tests use afterwards.)
 */
async function enterNodeEdit(): Promise<void> {
  const edge = toScreen(world({ x: 0, y: 40 }));
  await clickAt(edge.x, edge.y);
  await pressKey('Enter');
}

describe('v39 Path Editor operations', () => {
  it('bare click on a segment inserts one anchor at that spot', async () => {
    await enterNodeEdit();
    const mid = toScreen(world({ x: 50, y: 0 })); // bottom edge midpoint
    await clickAt(mid.x, mid.y);

    const node = tri();
    expect(node.points).toHaveLength(5);
    // The insert lands between (0,0) and (100,0): index 1.
    const anchor = node.points[1];
    expect(anchor?.x).toBeCloseTo(50, 1);
    expect(anchor?.y).toBeCloseTo(0, 1);
    expect(anchor?.handleIn).toBeUndefined();
    expect(anchor?.handleOut).toBeUndefined();
    // One undo step removes exactly the inserted anchor.
    expect(demo.store.undo()).toBe(true);
    expect(tri().points).toHaveLength(4);
  });

  it('double-click on a segment still inserts exactly one straight anchor', async () => {
    await enterNodeEdit();
    const mid = toScreen(world({ x: 50, y: 0 }));
    await doubleClickAt(mid.x, mid.y);

    const node = tri();
    expect(node.points).toHaveLength(5);
    expect(node.points[1]?.x).toBeCloseTo(50, 1);
    expect(node.points[1]?.handleIn).toBeUndefined();
    expect(node.points[1]?.handleOut).toBeUndefined();
  });

  it('Delete with a selected anchor removes the anchor, never the node', async () => {
    await enterNodeEdit();
    const corner = toScreen(world({ x: 100, y: 80 })); // anchor index 2
    await clickAt(corner.x, corner.y);

    await pressKey('Delete');

    const node = tri();
    expect(node.points).toHaveLength(3);
    // The neighbours merged: the remaining anchors are the other three corners.
    expect(node.points.some((point) => point.x === 0 && point.y === 0)).toBe(true);
    expect(node.points.some((point) => point.x === 100 && point.y === 0)).toBe(true);
    expect(node.points.some((point) => point.x === 0 && point.y === 80)).toBe(true);
    // One undo restores the anchor.
    expect(demo.store.undo()).toBe(true);
    expect(tri().points).toHaveLength(4);
  });

  it('double-click on an anchor toggles it smooth (mirrored handles)', async () => {
    await enterNodeEdit();
    const corner = toScreen(world({ x: 100, y: 0 })); // anchor index 1
    await doubleClickAt(corner.x, corner.y);

    const anchor = tri().points[1];
    expect(anchor?.handleIn).toBeDefined();
    expect(anchor?.handleOut).toBeDefined();
    // Mirrored around the anchor.
    const inX = (anchor?.handleIn?.x ?? 0) - (anchor?.x ?? 0);
    const inY = (anchor?.handleIn?.y ?? 0) - (anchor?.y ?? 0);
    const outX = (anchor?.handleOut?.x ?? 0) - (anchor?.x ?? 0);
    const outY = (anchor?.handleOut?.y ?? 0) - (anchor?.y ?? 0);
    expect(inX + outX).toBeCloseTo(0, 2);
    expect(inY + outY).toBeCloseTo(0, 2);
    // Toggle again → corner: handles retracted.
    await doubleClickAt(corner.x, corner.y);
    expect(tri().points[1]?.handleIn).toBeUndefined();
    expect(tri().points[1]?.handleOut).toBeUndefined();
  });

  it('Delete with NO anchor selection keeps deleting the whole node', async () => {
    await enterNodeEdit();
    await pressKey('Delete');
    const node = demo.store.getNode(triId);
    expect(node).toBeUndefined();
  });
});

describe('v52.3 two-phase insert contract', () => {
  /** Press on the top-edge midpoint, drag, release — the reported gesture. */
  async function dragFromTopEdge(dxWorld: number, dyWorld: number): Promise<void> {
    const mid = toScreen(world({ x: 50, y: 0 }));
    const to = toScreen(world({ x: 50 + dxWorld, y: dyWorld }));
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', mid.x, mid.y));
    });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointermove', to.x, to.y));
    });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerup', to.x, to.y));
    });
  }

  it('a segment press + drag is INERT — the shape never moves while the button is down', async () => {
    await enterNodeEdit();
    const before = tri();
    const beforeSnapshot = JSON.stringify({
      position: before.position,
      size: before.size,
      points: before.points,
    });
    const undoLabelBefore = demo.store.undoLabel;

    // Up-left (the reported direction), far past every threshold.
    await dragFromTopEdge(-40, -60);

    const after = tri();
    expect(JSON.stringify({ position: after.position, size: after.size, points: after.points })).toBe(
      beforeSnapshot,
    );
    // No history entry opened: the last Undo label is untouched.
    expect(demo.store.undoLabel).toBe(undoLabelBefore);
    // The mode survives the inert drag.
    expect(container.querySelector('.stage-hint')?.classList.contains('is-node-edit')).toBe(true);

    // Down-right (into the shape) is equally inert.
    await dragFromTopEdge(30, 50);
    const after2 = tri();
    expect(JSON.stringify({ position: after2.position, size: after2.size, points: after2.points })).toBe(
      beforeSnapshot,
    );
  });

  it('a bare click inserts the anchor AND selects it — Delete removes just that point', async () => {
    await enterNodeEdit();
    const mid = toScreen(world({ x: 50, y: 0 }));
    await clickAt(mid.x, mid.y);

    const inserted = tri();
    expect(inserted.points).toHaveLength(5);
    expect(inserted.points[1]?.x).toBeCloseTo(50, 1);
    expect(inserted.points[1]?.y).toBeCloseTo(0, 1);

    // No anchor was clicked after the insert — Delete can only work because
    // the insert AUTO-SELECTED the fresh anchor.
    await pressKey('Delete');
    const afterDelete = tri();
    expect(afterDelete.points).toHaveLength(4);
    expect(
      afterDelete.points.some((point) => Math.abs(point.x - 50) < 0.5 && Math.abs(point.y) < 0.5),
    ).toBe(false);
  });

  it('phase two: dragging the just-placed anchor moves only that point — every other anchor stays world-fixed', async () => {
    await enterNodeEdit();
    const before = tri();
    const beforeMatrix = worldMatrix(demo.store.nodes, triId);
    const cornersBefore = before.points.map((point) =>
      applyToPoint(beforeMatrix, { x: point.x, y: point.y }),
    );

    // Phase 1: place the anchor on the top edge.
    const mid = toScreen(world({ x: 50, y: 0 }));
    await clickAt(mid.x, mid.y);
    expect(tri().points).toHaveLength(5);

    // Phase 2: grab the new anchor and drag it 40 up.
    const anchorScreen = toScreen(world({ x: 50, y: 0 }));
    const dragTo = toScreen(world({ x: 50, y: -40 }));
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', anchorScreen.x, anchorScreen.y));
    });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointermove', dragTo.x, dragTo.y));
    });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerup', dragTo.x, dragTo.y));
    });

    const after = tri();
    expect(after.points).toHaveLength(5);
    // The box refits upward around the bulge — world-compensated.
    expect(after.position.y).toBeCloseTo(origin.y - 40, 1);
    expect(after.size.height).toBeCloseTo(120, 1);
    const afterMatrix = worldMatrix(demo.store.nodes, triId);
    const anchorsAfter = after.points.map((point) =>
      applyToPoint(afterMatrix, { x: point.x, y: point.y }),
    );
    // The dragged anchor followed the cursor exactly.
    expect(anchorsAfter[1]?.x).toBeCloseTo(origin.x + 50, 1);
    expect(anchorsAfter[1]?.y).toBeCloseTo(origin.y - 40, 1);
    // The four original corners did not move AT ALL. (The insert shifted the
    // list: the pre-insert corners [0,1,2,3] live at post-insert [0,2,3,4].)
    [0, 2, 3, 4].forEach((afterIndex, slot) => {
      const beforeIndex = [0, 1, 2, 3][slot] ?? afterIndex;
      expect(anchorsAfter[afterIndex]?.x).toBeCloseTo(cornersBefore[beforeIndex]?.x ?? NaN, 2);
      expect(anchorsAfter[afterIndex]?.y).toBeCloseTo(cornersBefore[beforeIndex]?.y ?? NaN, 2);
    });
  });
});
