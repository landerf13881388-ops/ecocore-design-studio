// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDemoStore } from '../app/demo';
import {
  fitToRect,
  pathLocalBounds,
  resolveCreationParent,
  worldBoundsOfMany,
  worldToScreen,
} from '../engine';
import type { Camera, PathPoint, Vec2 } from '../engine';
import { EditorShell } from './EditorShell';

/**
 * v36.7 parametric shapes, end to end: the flyout pick arms the Shapes tool,
 * a canvas drag stamps the real node through the same creation pipeline as
 * the rectangle tool — parenting, naming, history and undo included.
 */

const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 800;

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

/** The camera App converges to on mount: identical inputs, identical math. */
function expectedCamera(): Camera {
  const demo = createDemoStore();
  const bounds = worldBoundsOfMany(demo.store.nodes, demo.artboards);
  if (bounds === null) throw new Error('Demo artboards have no bounds');
  return fitToRect(bounds, { width: STAGE_WIDTH, height: STAGE_HEIGHT }, 80, 0.02, 8);
}

let container: HTMLDivElement;
let root: Root;

function studioStore(): ReturnType<typeof createDemoStore>['store'] {
  const debug = (window as unknown as { __studio?: { store: ReturnType<typeof createDemoStore>['store'] } })
    .__studio;
  if (debug === undefined) throw new Error('Studio debug hook is not mounted');
  return debug.store;
}

function canvas(): HTMLCanvasElement {
  const el = container.querySelector('canvas');
  if (el === null) throw new Error('No canvas mounted');
  return el;
}

function pointer(type: string, x: number, y: number): MouseEvent {
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    detail: 1,
  });
}

async function dragAt(fromX: number, fromY: number, toX: number, toY: number): Promise<void> {
  await act(async () => {
    canvas().dispatchEvent(pointer('pointerdown', fromX, fromY));
    canvas().dispatchEvent(pointer('pointermove', toX, toY));
    canvas().dispatchEvent(pointer('pointerup', toX, toY));
  });
}

/** v52.1: Node Edit is the Enter command now — the double-click deep-selects. */
async function pressEnter(): Promise<void> {
  await act(async () => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
  });
}

function studioSelection(): string[] {
  const debug = (
    window as unknown as { __studio?: { getSelection?: () => string[] } }
  ).__studio;
  if (debug?.getSelection === undefined) throw new Error('Studio debug hook is not mounted');
  return debug.getSelection();
}

async function pickShape(kind: string): Promise<void> {
  const trigger = container.querySelector<HTMLButtonElement>('[data-testid="tool-shapes-trigger"]');
  if (trigger === null) throw new Error('Shapes trigger not mounted');
  await act(async () => {
    trigger.click();
  });
  const item = container.querySelector<HTMLButtonElement>(`[data-testid="shape-kind-${kind}"]`);
  if (item === null) throw new Error(`Shape kind ${kind} not in flyout`);
  await act(async () => {
    item.click();
  });
}

function pathNodes(name?: string): ReturnType<typeof Object.values> {
  const nodes = studioStore().nodes;
  return Object.values(nodes).filter(
    (node) => node.type === 'path' && (name === undefined || node.name === name),
  );
}

function rectNodes(name?: string): ReturnType<typeof Object.values> {
  const nodes = studioStore().nodes;
  return Object.values(nodes).filter(
    (node) => node.type === 'rect' && (name === undefined || node.name === name),
  );
}

function ellipseNodes(name?: string): ReturnType<typeof Object.values> {
  const nodes = studioStore().nodes;
  return Object.values(nodes).filter(
    (node) => node.type === 'ellipse' && (name === undefined || node.name === name),
  );
}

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
  HTMLCanvasElement.prototype.getContext = () => null;
});

beforeEach(async () => {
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

describe('Shapes flyout stamping on the stage (v36.7)', () => {
  it('stamps a pentagon path at the dragged box and undoes as one step', async () => {
    const store = studioStore();
    const beforeDepth = store.getHistory().depth;

    await pickShape('pentagon');

    // A pasteboard drag well below the demo artboards (root-parented).
    const camera = expectedCamera();
    const from: Vec2 = { x: 640, y: 1150 };
    const to: Vec2 = { x: 840, y: 1290 };
    const screenFrom = worldToScreen(camera, from);
    const screenTo = worldToScreen(camera, to);
    await dragAt(screenFrom.x, screenFrom.y, screenTo.x, screenTo.y);

    const pentagons = pathNodes('Pentagon');
    expect(pentagons).toHaveLength(1);
    const pentagon = pentagons[0];
    if (pentagon === undefined || pentagon.type !== 'path') throw new Error('Pentagon missing');

    // A closed six-point… five-point contour filling exactly the drag box.
    expect(pentagon.closed).toBe(true);
    expect(pentagon.contours).toHaveLength(1);
    expect(pentagon.contours[0]?.closed).toBe(true);
    expect(pentagon.contours[0]?.points).toHaveLength(5);
    expect(pentagon.size.width).toBeCloseTo(200, 6);
    expect(pentagon.size.height).toBeCloseTo(140, 6);
    expect(pentagon.position.x).toBeCloseTo(640, 6);
    expect(pentagon.position.y).toBeCloseTo(1150, 6);
    for (const point of pentagon.contours[0]?.points ?? []) {
      expect(point.x).toBeGreaterThanOrEqual(-0.001);
      expect(point.x).toBeLessThanOrEqual(200.001);
      expect(point.y).toBeGreaterThanOrEqual(-0.001);
      expect(point.y).toBeLessThanOrEqual(140.001);
    }

    // Root-parented (pasteboard), selected, one transaction, undo removes it.
    expect(pentagon.parent).toBe(store.rootId);
    expect(resolveCreationParent(store.nodes, store.rootId, from)).toBe(store.rootId);
    // v36.8: the parametric marker rides along — this is what keeps the
    // Inspector and double-click from treating the shape as a pen path.
    expect(pentagon.shapeKind).toBe('pentagon');
    expect(store.getHistory().depth).toBe(beforeDepth + 1);
    expect(store.undoLabel).toBe('Add Pentagon');
    expect(store.undo()).toBe(true);
    expect(pathNodes('Pentagon')).toHaveLength(0);
  });

  it('stamps a rounded rectangle as a rect node with a default radius', async () => {
    const store = studioStore();
    await pickShape('rounded-rectangle');

    const camera = expectedCamera();
    const from: Vec2 = { x: 200, y: 1150 };
    const to: Vec2 = { x: 500, y: 1250 };
    const screenFrom = worldToScreen(camera, from);
    const screenTo = worldToScreen(camera, to);
    await dragAt(screenFrom.x, screenFrom.y, screenTo.x, screenTo.y);

    const rounded = rectNodes('Rectangle');
    expect(rounded).toHaveLength(1);
    const rect = rounded[0];
    if (rect === undefined || rect.type !== 'rect') throw new Error('Rounded rectangle missing');
    expect(rect.size).toEqual({ width: 300, height: 100 });
    // Proportional default: a sixth of the short side, clamped by the factory.
    expect(rect.cornerRadius).toBeCloseTo(100 / 6, 6);
  });

  it('stamps a plain rectangle from the flyout with no radius', async () => {
    await pickShape('rectangle');
    const camera = expectedCamera();
    const screenFrom = worldToScreen(camera, { x: 100, y: 1150 });
    const screenTo = worldToScreen(camera, { x: 220, y: 1230 });
    await dragAt(screenFrom.x, screenFrom.y, screenTo.x, screenTo.y);
    const rects = rectNodes('Rectangle');
    expect(rects).toHaveLength(1);
    expect(rects[0]?.type === 'rect' ? rects[0]?.cornerRadius : -1).toBe(0);
  });

  it('a bare click with the Shapes tool deselects instead of stamping', async () => {
    const store = studioStore();
    const beforePath = pathNodes().length;
    await pickShape('star');
    const camera = expectedCamera();
    const at = worldToScreen(camera, { x: 640, y: 1150 });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', at.x, at.y));
      canvas().dispatchEvent(pointer('pointerup', at.x, at.y));
    });
    expect(pathNodes()).toHaveLength(beforePath);
    expect(store.getHistory().depth).toBe(0);
  });

  it('v37: double-clicking a flyout shape enters node editing on its closed contour', async () => {
    await pickShape('star');
    const camera = expectedCamera();
    const from = worldToScreen(camera, { x: 640, y: 1150 });
    const to = worldToScreen(camera, { x: 840, y: 1290 });
    await dragAt(from.x, from.y, to.x, to.y);
    const stars = pathNodes('Star');
    expect(stars).toHaveLength(1);

    // Back to Select, then a full double-click on the shape's centre.
    const select = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (select === null) throw new Error('Select tool not rendered');
    await act(async () => select.click());
    const center = worldToScreen(camera, { x: 740, y: 1220 });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', center.x, center.y));
      canvas().dispatchEvent(pointer('pointerup', center.x, center.y));
    });
    // v52.1: the double-click no longer enters node edit — Enter does.
    await pressEnter();

    // The shape is now in node edit mode: the hint announces it and Escape
    // is the way out — exactly like a pen path.
    const hint = container.querySelector('.stage-hint')?.textContent ?? '';
    expect(hint).toContain('Node edit');
  });

  it('v37.1: anchor edits keep the Shape identity; the box refits and one undo restores geometry', async () => {
    const store = studioStore();
    await pickShape('star');
    const camera = expectedCamera();
    const from = worldToScreen(camera, { x: 640, y: 1150 });
    const to = worldToScreen(camera, { x: 840, y: 1290 });
    await dragAt(from.x, from.y, to.x, to.y);
    const star = pathNodes('Star')[0];
    if (star === undefined || star.type !== 'path') throw new Error('Star missing');
    expect(star.shapeKind).toBe('star');
    // Snapshot the topmost anchor (local y = 0) to verify the undo restore.
    const topIndex = star.points.reduce(
      (best: number, point: { y: number }, index: number) =>
        point.y < (star.points[best]?.y ?? Infinity) ? index : best,
      0,
    );
    const topBefore = star.points[topIndex];

    const select = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (select === null) throw new Error('Select tool not rendered');
    await act(async () => select.click());
    const center = worldToScreen(camera, { x: 740, y: 1220 });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', center.x, center.y));
      canvas().dispatchEvent(pointer('pointerup', center.x, center.y));
    });
    // v52.1: the double-click no longer enters node edit — Enter does.
    await pressEnter();

    // Drag the star's topmost anchor (local (100, 0) → world (740, 1150))
    // downwards. v37.1: the shape keeps its Shape identity forever — the
    // "Open path" surgery must never appear for shapes — and the node box
    // refits to hug the edited geometry in the same transaction.
    const top = worldToScreen(camera, { x: 740, y: 1150 });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', top.x, top.y));
      canvas().dispatchEvent(pointer('pointermove', top.x, top.y + 30));
      canvas().dispatchEvent(pointer('pointerup', top.x, top.y + 30));
    });

    const edited = store.getNode(star.id);
    if (edited === undefined || edited.type !== 'path') throw new Error('Star vanished');
    expect(edited.shapeKind).toBe('star');
    expect(edited.closed).toBe(true);
    const dragged = edited.points.reduce((max, point) => Math.max(max, point.y), 0);
    expect(dragged).toBeGreaterThan(0.5);
    // The box hugs the ink again: the refit ran inside the edit transaction.
    const bounds = pathLocalBounds(edited);
    expect(bounds).not.toBeNull();
    expect(Math.abs(edited.size.width - (bounds!.x + bounds!.width))).toBeLessThanOrEqual(0.01);
    expect(Math.abs(edited.size.height - (bounds!.y + bounds!.height))).toBeLessThanOrEqual(0.01);

    // One undo step brings back geometry AND keeps the shape identity.
    expect(store.undo()).toBe(true);
    const restored = store.getNode(star.id);
    if (restored === undefined || restored.type !== 'path') throw new Error('Undo lost the star');
    expect(restored.shapeKind).toBe('star');
    expect(restored.points[topIndex]).toEqual(topBefore);
  });

  it('v37: double-clicking a rectangle converts it to a closed path in place', async () => {
    const store = studioStore();
    await pickShape('rectangle');
    const camera = expectedCamera();
    const from = worldToScreen(camera, { x: 100, y: 1150 });
    const to = worldToScreen(camera, { x: 320, y: 1270 });
    await dragAt(from.x, from.y, to.x, to.y);
    const rect = rectNodes('Rectangle')[0];
    if (rect === undefined || rect.type !== 'rect') throw new Error('Rectangle missing');

    const select = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (select === null) throw new Error('Select tool not rendered');
    await act(async () => select.click());
    const center = worldToScreen(camera, { x: 210, y: 1210 });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', center.x, center.y));
      canvas().dispatchEvent(pointer('pointerup', center.x, center.y));
    });
    // v52.1: the double-click no longer enters node edit — Enter does.
    await pressEnter();

    // Same node id, now a closed 4-anchor path with the styles intact.
    const converted = store.getNode(rect.id);
    if (converted === undefined || converted.type !== 'path') {
      throw new Error('Rectangle was not converted');
    }
    expect(converted.shapeKind).toBe('rectangle');
    expect(converted.closed).toBe(true);
    expect(converted.contours[0]?.points).toHaveLength(4);
    expect(converted.fills).toEqual(rect.fills);
    expect(converted.size).toEqual(rect.size);
    const hint = container.querySelector('.stage-hint')?.textContent ?? '';
    expect(hint).toContain('Node edit');

    // One undo steps back to the parametric rectangle.
    expect(store.undoLabel).toBe('Convert to vector');
    expect(store.undo()).toBe(true);
    const restored = store.getNode(rect.id);
    expect(restored?.type).toBe('rect');
  });

  it('v37: a rounded rectangle converts with its arcs baked into 8 anchors', async () => {
    const store = studioStore();
    await pickShape('rounded-rectangle');
    const camera = expectedCamera();
    const from = worldToScreen(camera, { x: 200, y: 1150 });
    const to = worldToScreen(camera, { x: 500, y: 1250 });
    await dragAt(from.x, from.y, to.x, to.y);
    const rect = rectNodes('Rectangle')[0];
    if (rect === undefined || rect.type !== 'rect') throw new Error('Rounded rectangle missing');

    const select = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (select === null) throw new Error('Select tool not rendered');
    await act(async () => select.click());
    const center = worldToScreen(camera, { x: 350, y: 1200 });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', center.x, center.y));
      canvas().dispatchEvent(pointer('pointerup', center.x, center.y));
    });
    // v52.1: the double-click no longer enters node edit — Enter does.
    await pressEnter();

    const converted = store.getNode(rect.id);
    if (converted === undefined || converted.type !== 'path') {
      throw new Error('Rounded rectangle was not converted');
    }
    expect(converted.shapeKind).toBe('rounded-rectangle');
    expect(converted.contours[0]?.points).toHaveLength(8);
    expect(converted.contours[0]?.points.some((point) => point.handleIn !== undefined)).toBe(
      true,
    );
  });

  it('v37: double-clicking an ellipse converts to a 4-anchor bézier oval', async () => {
    const store = studioStore();
    await pickShape('ellipse');
    const camera = expectedCamera();
    const from = worldToScreen(camera, { x: 100, y: 1150 });
    const to = worldToScreen(camera, { x: 300, y: 1250 });
    await dragAt(from.x, from.y, to.x, to.y);
    const ellipse = ellipseNodes('Ellipse')[0];
    if (ellipse === undefined || ellipse.type !== 'ellipse') throw new Error('Ellipse missing');

    const select = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (select === null) throw new Error('Select tool not rendered');
    await act(async () => select.click());
    const center = worldToScreen(camera, { x: 200, y: 1200 });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', center.x, center.y));
      canvas().dispatchEvent(pointer('pointerup', center.x, center.y));
    });
    // v52.1: the double-click no longer enters node edit — Enter does.
    await pressEnter();

    const converted = store.getNode(ellipse.id);
    if (converted === undefined || converted.type !== 'path') {
      throw new Error('Ellipse was not converted');
    }
    expect(converted.shapeKind).toBe('ellipse');
    expect(converted.closed).toBe(true);
    expect(converted.contours[0]?.points).toHaveLength(4);
    for (const point of converted.contours[0]?.points ?? []) {
      expect(point.handleIn).toBeDefined();
      expect(point.handleOut).toBeDefined();
    }
    expect(converted.size).toEqual(ellipse.size);
  });

  it('v52: pulling a speech bubble past its edge mirrors it through instead of sticking', async () => {
    const store = studioStore();
    await pickShape('speech-bubble');
    const camera = expectedCamera();
    const from = worldToScreen(camera, { x: 100, y: 1150 });
    const to = worldToScreen(camera, { x: 300, y: 1290 });
    await dragAt(from.x, from.y, to.x, to.y);
    const bubble = pathNodes('Speech bubble')[0];
    if (bubble === undefined || bubble.type !== 'path') throw new Error('Speech bubble missing');
    const width0 = bubble.size.width; // 200
    // The tail tip is the contour's unique bottom point (y = height) — at
    // birth it sits at 0.2·w, LEFT of centre.
    const points0: readonly PathPoint[] = bubble.contours[0]?.points ?? [];
    const tailTipIndex = points0.findIndex((point) => point.y >= bubble.size.height - 0.5);
    const tailBefore = points0[tailTipIndex];
    if (tailBefore === undefined) throw new Error('Tail anchor missing');
    expect(tailBefore.x).toBeLessThan(width0 / 2);

    const select = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (select === null) throw new Error('Select tool not rendered');
    await act(async () => select.click());
    const center = worldToScreen(camera, { x: 200, y: 1200 });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', center.x, center.y));
      canvas().dispatchEvent(pointer('pointerup', center.x, center.y));
    });

    // Ctrl held: pure geometry, smart-snap out of the picture.
    const modPointer = (type: string, x: number, y: number): MouseEvent =>
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 0,
        detail: 1,
        ctrlKey: true,
      });
    // East handle dragged 60 world units past the WEST edge (creation snaps
    // edges, so the box is read from the node, not from the drag input).
    const west0 = bubble.position.x;
    const eastX = west0 + bubble.size.width;
    const midY = bubble.position.y + bubble.size.height / 2;
    const east = worldToScreen(camera, { x: eastX, y: midY });
    const target = worldToScreen(camera, { x: west0 - 60, y: midY });
    await act(async () => {
      canvas().dispatchEvent(modPointer('pointerdown', east.x, east.y));
      canvas().dispatchEvent(modPointer('pointermove', target.x, target.y));
      canvas().dispatchEvent(modPointer('pointerup', target.x, target.y));
    });

    const flipped = store.getNode(bubble.id);
    if (flipped === undefined || flipped.type !== 'path') throw new Error('Bubble lost');
    // Mirrored, box on the far side of the pinned west edge: [west-60, west].
    expect(flipped.size.width).toBeCloseTo(60, 0);
    expect(flipped.position.x).toBeCloseTo(west0 - 60, 0);
    const tailAfter = flipped.contours[0]?.points[tailTipIndex];
    if (tailAfter === undefined) throw new Error('Tail anchor lost');
    expect(tailAfter.x).toBeGreaterThan(flipped.size.width / 2);

    // One undo step: the whole pass-through was a single Resize.
    expect(store.undoLabel).toBe('Resize');
    expect(store.undo()).toBe(true);
    const restored = store.getNode(bubble.id);
    if (restored === undefined || restored.type !== 'path') throw new Error('Undo lost the bubble');
    expect(restored.size.width).toBeCloseTo(width0, 6);
    const tailRestored = restored.contours[0]?.points[tailTipIndex];
    expect(tailRestored?.x).toBeCloseTo(tailBefore.x, 6);
  });
});

describe('v52.1 — double-click deep select, Node Edit on Enter / right-click', () => {
  it('double-click on a star selects it instead of dropping into node edit', async () => {
    await pickShape('star');
    const camera = expectedCamera();
    const from = worldToScreen(camera, { x: 640, y: 1150 });
    const to = worldToScreen(camera, { x: 840, y: 1290 });
    await dragAt(from.x, from.y, to.x, to.y);
    const stars = pathNodes('Star');
    expect(stars).toHaveLength(1);
    const star = stars[0];
    if (star === undefined || star.type !== 'path') throw new Error('Star missing');

    const select = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (select === null) throw new Error('Select tool not rendered');
    await act(async () => select.click());

    // One double-click on the star: a plain selection — the old build
    // dropped the user into Node Edit exactly here.
    const center = worldToScreen(camera, { x: 740, y: 1220 });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', center.x, center.y));
      canvas().dispatchEvent(pointer('pointerup', center.x, center.y));
    });
    await act(async () => {
      canvas().dispatchEvent(
        new MouseEvent('dblclick', {
          bubbles: true,
          cancelable: true,
          clientX: center.x,
          clientY: center.y,
          button: 0,
          detail: 2,
        }),
      );
    });

    expect(container.querySelector('.stage-hint')?.textContent ?? '').not.toContain('Node edit');
    expect(studioSelection()).toEqual([star.id]);
  });

  it('double-click drills beneath a star to the rectangle painted under it', async () => {
    const store = studioStore();
    // Bottom of the z stack: rectangle. Top: a star overlapping it — the
    // user's red-square-over-white-square report, with a path on top.
    await pickShape('rectangle');
    const camera = expectedCamera();
    const rectFrom = worldToScreen(camera, { x: 640, y: 1150 });
    const rectTo = worldToScreen(camera, { x: 840, y: 1250 });
    await dragAt(rectFrom.x, rectFrom.y, rectTo.x, rectTo.y);
    await pickShape('star');
    const starFrom = worldToScreen(camera, { x: 700, y: 1180 });
    const starTo = worldToScreen(camera, { x: 900, y: 1280 });
    await dragAt(starFrom.x, starFrom.y, starTo.x, starTo.y);
    const stars = pathNodes('Star');
    expect(stars).toHaveLength(1);
    const rects = rectNodes('Rectangle');
    expect(rects).toHaveLength(1);
    const star = stars[0];
    if (star === undefined || star.type !== 'path') throw new Error('Star missing');
    const rect = rects[0];
    if (rect === undefined || rect.type !== 'rect') throw new Error('Rectangle missing');

    const select = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (select === null) throw new Error('Select tool not rendered');
    await act(async () => select.click());

    // The star's centre is inside BOTH layers: the click selects the topmost
    // star, then the double-click reaches beneath it to the rectangle — and
    // NEVER converts the star on the way.
    const overlap = worldToScreen(camera, { x: 800, y: 1230 });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', overlap.x, overlap.y));
      canvas().dispatchEvent(pointer('pointerup', overlap.x, overlap.y));
    });
    expect(studioSelection()).toEqual([star.id]);
    await act(async () => {
      canvas().dispatchEvent(
        new MouseEvent('dblclick', {
          bubbles: true,
          cancelable: true,
          clientX: overlap.x,
          clientY: overlap.y,
          button: 0,
          detail: 2,
        }),
      );
    });

    expect(studioSelection()).toEqual([rect.id]);
    expect(store.getNode(star.id)?.type).toBe('path');
    expect(container.querySelector('.stage-hint')?.textContent ?? '').not.toContain('Node edit');
  });

  it('the right-click menu offers Node Edit and converts the selected rectangle', async () => {
    const store = studioStore();
    await pickShape('rectangle');
    const camera = expectedCamera();
    const from = worldToScreen(camera, { x: 100, y: 1150 });
    const to = worldToScreen(camera, { x: 300, y: 1250 });
    await dragAt(from.x, from.y, to.x, to.y);
    const rects = rectNodes('Rectangle');
    expect(rects).toHaveLength(1);
    const rect = rects[0];
    if (rect === undefined || rect.type !== 'rect') throw new Error('Rectangle missing');

    const select = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (select === null) throw new Error('Select tool not rendered');
    await act(async () => select.click());

    const center = worldToScreen(camera, { x: 200, y: 1200 });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', center.x, center.y));
      canvas().dispatchEvent(pointer('pointerup', center.x, center.y));
    });
    await act(async () => {
      canvas().dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: center.x,
          clientY: center.y,
          button: 2,
        }),
      );
    });
    const items = [...document.body.querySelectorAll<HTMLButtonElement>('.context-menu-item')];
    const nodeEdit = items.find((el) => (el.textContent ?? '').startsWith('Node Edit'));
    if (nodeEdit === undefined) {
      throw new Error(
        `Node Edit item missing among: ${items.map((el) => el.textContent).join(', ')}`,
      );
    }
    expect(nodeEdit.disabled).toBe(false);
    await act(async () => {
      nodeEdit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    // Same node id, converted in place (the v37 step), straight into node
    // editing — one undo step back to the parametric rectangle.
    const converted = store.getNode(rect.id);
    if (converted === undefined || converted.type !== 'path') {
      throw new Error('Rectangle was not converted by the menu command');
    }
    expect(converted.shapeKind).toBe('rectangle');
    expect(container.querySelector('.stage-hint')?.textContent ?? '').toContain('Node edit');
    expect(store.undoLabel).toBe('Convert to vector');
  });

  it('double-click reaches beneath on the FIRST gesture, no pre-selection needed', async () => {
    const store = studioStore();
    // Identical stacking to the sibling test above (rect beneath, star on
    // top) — but NO pre-click this time: the very first double-click must
    // already land on the rectangle. v52.1 gated the drill on the top layer
    // being the sole selection, so the first double-click only re-selected
    // the star and the retest read as "the beneath-select still isn't there".
    await pickShape('rectangle');
    const camera = expectedCamera();
    const rectFrom = worldToScreen(camera, { x: 640, y: 1150 });
    const rectTo = worldToScreen(camera, { x: 840, y: 1250 });
    await dragAt(rectFrom.x, rectFrom.y, rectTo.x, rectTo.y);
    await pickShape('star');
    const starFrom = worldToScreen(camera, { x: 700, y: 1180 });
    const starTo = worldToScreen(camera, { x: 900, y: 1280 });
    await dragAt(starFrom.x, starFrom.y, starTo.x, starTo.y);
    const stars = pathNodes('Star');
    expect(stars).toHaveLength(1);
    const rects = rectNodes('Rectangle');
    expect(rects).toHaveLength(1);
    const star = stars[0];
    const rect = rects[0];
    if (star === undefined || star.type !== 'path') throw new Error('Star missing');
    if (rect === undefined || rect.type !== 'rect') throw new Error('Rectangle missing');

    const select = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (select === null) throw new Error('Select tool not rendered');
    await act(async () => select.click());

    const overlap = worldToScreen(camera, { x: 800, y: 1230 });
    await act(async () => {
      canvas().dispatchEvent(
        new MouseEvent('dblclick', {
          bubbles: true,
          cancelable: true,
          clientX: overlap.x,
          clientY: overlap.y,
          button: 0,
          detail: 2,
        }),
      );
    });

    expect(studioSelection()).toEqual([rect.id]);
    expect(store.getNode(star.id)?.type).toBe('path');
    expect(container.querySelector('.stage-hint')?.textContent ?? '').not.toContain('Node edit');
  });

  it('a body press-drag while node editing never moves the shape', async () => {
    const store = studioStore();
    await pickShape('rectangle');
    const camera = expectedCamera();
    const from = worldToScreen(camera, { x: 100, y: 1150 });
    const to = worldToScreen(camera, { x: 300, y: 1250 });
    await dragAt(from.x, from.y, to.x, to.y);
    const rects = rectNodes('Rectangle');
    expect(rects).toHaveLength(1);
    const rect = rects[0];
    if (rect === undefined || rect.type !== 'rect') throw new Error('Rectangle missing');

    const select = container.querySelector<HTMLButtonElement>('button[aria-label="Select tool"]');
    if (select === null) throw new Error('Select tool not rendered');
    await act(async () => select.click());

    // Select the filled rectangle, then Enter: convert-to-vector + node edit.
    const center = worldToScreen(camera, { x: 200, y: 1200 });
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', center.x, center.y));
      canvas().dispatchEvent(pointer('pointerup', center.x, center.y));
    });
    await pressEnter();
    const converted = store.getNode(rect.id);
    if (converted === undefined || converted.type !== 'path') {
      throw new Error('Rectangle did not convert for node edit');
    }
    const before = {
      position: { ...converted.position },
      size: { ...converted.size },
      points: converted.points.map((point) => ({ ...point })),
    };
    expect(container.querySelector('.stage-hint')?.classList.contains('is-node-edit')).toBe(true);

    // The report: pressing inside the shape (adding-a-point aim) and dragging
    // translated the WHOLE shape — the press fell through to the move
    // gesture. Now the body press is inert while node editing.
    await act(async () => {
      canvas().dispatchEvent(pointer('pointerdown', center.x, center.y));
      canvas().dispatchEvent(pointer('pointermove', center.x + 90, center.y - 70));
      canvas().dispatchEvent(pointer('pointerup', center.x + 90, center.y - 70));
    });

    const after = store.getNode(rect.id);
    if (after === undefined || after.type !== 'path') throw new Error('Converted path vanished');
    expect(after.position).toEqual(before.position);
    expect(after.size).toEqual(before.size);
    expect(after.points).toEqual(before.points);
    // No Move transaction was opened — the last undo entry is still the
    // conversion itself.
    expect(store.undoLabel).toBe('Convert to vector');
    // Still in node edit: the mode survives the inert body press.
    expect(container.querySelector('.stage-hint')?.classList.contains('is-node-edit')).toBe(true);
  });
});
