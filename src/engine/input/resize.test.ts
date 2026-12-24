import { describe, expect, it } from 'vitest';
import { applyToPoint, invert } from '../math/matrix';
import { createFrame, createRect, createText } from '../scene/factory';
import type { SceneNode } from '../scene/node';
import { localMatrix, parentWorldMatrix } from '../scene/scene';
import type { NodeMap } from '../scene/scene';
import { createCamera } from '../viewport/camera';
import {
  computeResize,
  handleWorldPositions,
  hitResizeHandle,
  mapContoursForResize,
  resizeCursor,
  visibleResizeHandles,
  worldRotation,
  type ResizeHandle,
  type ResizeOptions,
  textScaleForHandle,
} from './resize';

const PLAIN: ResizeOptions = { preserveAspect: false, fromCenter: false };

function mapWith(...nodes: SceneNode[]): NodeMap {
  const root = createFrame({ id: 'root', children: nodes.map((node) => node.id) });
  const map: Record<string, SceneNode> = { root };
  for (const node of nodes) map[node.id] = node;
  return map;
}

describe('computeResize', () => {
  const origin = {
    position: { x: 10, y: 20 },
    size: { width: 100, height: 50 },
    rotation: 0,
  };

  it('grows from the south-east corner, pinning the opposite corner', () => {
    const next = computeResize(origin, 'se', { x: 160, y: 120 }, PLAIN);
    expect(next.size).toEqual({ width: 150, height: 100 });
    expect(next.position).toEqual({ x: 10, y: 20 });
  });

  it('shrinks from the north-west corner, moving the position', () => {
    const next = computeResize(origin, 'nw', { x: 30, y: 40 }, PLAIN);
    expect(next.size).toEqual({ width: 80, height: 30 });
    expect(next.position).toEqual({ x: 30, y: 40 });
  });

  it('drives one axis from an edge handle, ignoring the other', () => {
    const east = computeResize(origin, 'e', { x: 160, y: 999 }, PLAIN);
    expect(east.size).toEqual({ width: 150, height: 50 });
    expect(east.position).toEqual({ x: 10, y: 20 });

    const north = computeResize(origin, 'n', { x: 999, y: 40 }, PLAIN);
    expect(north.size).toEqual({ width: 100, height: 30 });
    expect(north.position).toEqual({ x: 10, y: 40 });
  });

  it('resizes along rotated axes: a 90° east drag changes width only', () => {
    const rotated = { ...origin, position: { x: 0, y: 0 }, rotation: Math.PI / 2 };
    // Cursor straight down in parent space = along the node's local +x.
    const next = computeResize(rotated, 'e', { x: 50, y: 100 }, PLAIN);
    expect(next.size.width).toBeCloseTo(125, 9);
    expect(next.size.height).toBeCloseTo(50, 9);
    expect(next.position.x).toBeCloseTo(-12.5, 9);
    expect(next.position.y).toBeCloseTo(12.5, 9);
  });

  it('keeps the anchor pinned for an arbitrary rotation', () => {
    const node = createRect({
      id: 'r1',
      parent: 'root',
      position: { x: 44, y: 204 },
      size: { width: 120, height: 60 },
      rotation: Math.PI / 6,
    });
    const handle: ResizeHandle = 'ne'; // anchor is sw = local (0, h0)
    const before = applyToPoint(localMatrix(node), { x: 0, y: 60 });
    const next = computeResize(
      { position: node.position, size: node.size, rotation: node.rotation },
      handle,
      { x: 200, y: -50 },
      PLAIN,
    );
    const after = applyToPoint(localMatrix({ ...node, ...next }), {
      x: 0,
      y: next.size.height,
    });
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });

  it('locks the aspect ratio on corners, following the dominant axis', () => {
    const next = computeResize(origin, 'se', { x: 160, y: 120 }, {
      ...PLAIN,
      preserveAspect: true,
    });
    expect(next.size).toEqual({ width: 200, height: 100 });
    expect(next.position).toEqual({ x: 10, y: 20 });
  });

  it('ignores aspect lock on single-axis edge handles', () => {
    const next = computeResize(origin, 'e', { x: 160, y: 120 }, {
      ...PLAIN,
      preserveAspect: true,
    });
    expect(next.size).toEqual({ width: 150, height: 50 });
  });

  it('resizes symmetrically from the centre with Alt', () => {
    const next = computeResize(
      { ...origin, position: { x: 0, y: 0 } },
      'e',
      { x: 150, y: 25 },
      { ...PLAIN, fromCenter: true },
    );
    expect(next.size).toEqual({ width: 200, height: 50 });
    expect(next.position).toEqual({ x: -50, y: 0 });
    // Centre unchanged.
    expect(next.position.x + next.size.width / 2).toBeCloseTo(50, 9);
    expect(next.position.y + next.size.height / 2).toBeCloseTo(25, 9);
  });

  it('clamps to the minimum size past the anchor', () => {
    const next = computeResize(origin, 'se', { x: -100, y: -100 }, PLAIN);
    expect(next.size).toEqual({ width: 1, height: 1 });
    expect(Number.isFinite(next.position.x)).toBe(true);
    expect(Number.isFinite(next.position.y)).toBe(true);
  });

  it('composes with a translated parent: world → parent → resize', () => {
    // Frame the stage would apply: cursor world minus the artboard offset.
    const rect = createRect({
      id: 'r1',
      parent: 'frame',
      position: { x: 10, y: 20 },
      size: { width: 100, height: 50 },
    });
    const nested: NodeMap = {
      root: createFrame({ id: 'root', children: ['frame'] }),
      frame: createFrame({
        id: 'frame',
        parent: 'root',
        position: { x: 1000, y: 500 },
        children: ['r1'],
      }),
      r1: rect,
    };
    const inverse = invert(parentWorldMatrix(nested, 'r1'));
    if (inverse === null) throw new Error('expected an invertible parent transform');
    const cursorParent = applyToPoint(inverse, { x: 1160, y: 620 });
    expect(cursorParent.x).toBeCloseTo(160, 9);
    expect(cursorParent.y).toBeCloseTo(120, 9);
    const next = computeResize(origin, 'se', cursorParent, PLAIN);
    expect(next.size).toEqual({ width: 150, height: 100 });
    expect(next.position).toEqual({ x: 10, y: 20 });
  });
});

describe('handle hit-testing', () => {
  const nodes = mapWith(
    createRect({
      id: 'r1',
      parent: 'root',
      position: { x: 100, y: 100 },
      size: { width: 80, height: 60 },
    }),
  );
  const camera = createCamera({ x: 0, y: 0, zoom: 2 });

  it('finds the south-east handle within grab radius', () => {
    // SE corner world (180, 160); query 1 world unit = 2 screen px away.
    expect(hitResizeHandle(nodes, 'r1', { x: 181, y: 160 }, camera)).toBe('se');
  });

  it('returns null far from every handle', () => {
    expect(hitResizeHandle(nodes, 'r1', { x: 140, y: 130 }, camera)).toBeNull();
  });

  it('picks the nearest handle on a tiny box', () => {
    const tiny = mapWith(
      createRect({
        id: 'r1',
        parent: 'root',
        position: { x: 0, y: 0 },
        size: { width: 4, height: 4 },
      }),
    );
    const zoomedOut = createCamera({ x: 0, y: 0, zoom: 1 });
    expect(hitResizeHandle(tiny, 'r1', { x: 4, y: 3 }, zoomedOut)).toBe('se');
  });

  it('returns null for an unknown node', () => {
    expect(hitResizeHandle(nodes, 'missing', { x: 0, y: 0 }, camera)).toBeNull();
    expect(handleWorldPositions(nodes, 'missing')).toBeNull();
  });

  it('places handles through rotation: 90° east handle sits below the box', () => {
    const rotated = mapWith(
      createRect({
        id: 'r1',
        parent: 'root',
        position: { x: 0, y: 0 },
        size: { width: 100, height: 50 },
        rotation: Math.PI / 2,
      }),
    );
    const positions = handleWorldPositions(rotated, 'r1');
    expect(positions?.e.x).toBeCloseTo(50, 9);
    expect(positions?.e.y).toBeCloseTo(75, 9);
  });
});

describe('rotation helpers', () => {
  it('sums rotations down the ancestor chain', () => {
    const frame = createFrame({
      id: 'frame',
      parent: 'root',
      rotation: Math.PI / 6,
      children: ['r1'],
    });
    const nodes: NodeMap = {
      ...mapWith(
        createRect({ id: 'r1', parent: 'frame', rotation: Math.PI / 12 }),
      ),
      frame,
    };
    expect(worldRotation(nodes, 'r1')).toBeCloseTo(Math.PI / 4, 9);
  });

  it('maps handles to cursors, following rotation', () => {
    expect(resizeCursor('se', 0)).toBe('nwse-resize');
    expect(resizeCursor('e', 0)).toBe('ew-resize');
    expect(resizeCursor('n', 0)).toBe('ns-resize');
    expect(resizeCursor('sw', 0)).toBe('nesw-resize');
    // A quarter turn swaps the axes: east drags vertically now.
    expect(resizeCursor('e', Math.PI / 2)).toBe('ns-resize');
    expect(resizeCursor('se', Math.PI / 2)).toBe('nesw-resize');
  });
});

describe('text scaling', () => {
  const origin = {
    position: { x: 0, y: 0 },
    size: { width: 100, height: 50 },
    rotation: 0,
    fontSize: 20,
    letterSpacing: 2,
  };
  const options = { preserveAspect: false, fromCenter: false };

  it('scales uniformly from the dominant ratio on corner handles', () => {
    // SE drag doubles the width, keeps the height: uniform x2, nw pinned.
    const result = computeResize(origin, 'se', { x: 200, y: 50 }, options);
    expect(result.position).toEqual({ x: 0, y: 0 });
    expect(result.size).toEqual({ width: 200, height: 100 });
    expect(result.fontSize).toBe(40);
    expect(result.letterSpacing).toBe(4);
  });

  it('reshapes the box without touching the font on N/S handles', () => {
    // S drag doubles the height: the width and the type stay as they were,
    // top edge centre pinned — edges never scale glyphs (Figma semantics).
    const result = computeResize(origin, 's', { x: 50, y: 100 }, options);
    expect(result.position).toEqual({ x: 0, y: 0 });
    expect(result.size).toEqual({ width: 100, height: 100 });
    expect(result.fontSize).toBeUndefined();
    expect(result.letterSpacing).toBeUndefined();
  });

  it('reshapes the box without touching the font on E/W handles', () => {
    // E drag doubles the width: the height and the type stay as they were,
    // left edge centre pinned. Auto-sized text re-wraps at the new width.
    const result = computeResize(origin, 'e', { x: 200, y: 25 }, options);
    expect(result.position).toEqual({ x: 0, y: 0 });
    expect(result.size).toEqual({ width: 200, height: 50 });
    expect(result.fontSize).toBeUndefined();
    expect(result.letterSpacing).toBeUndefined();
  });

  it('omits font fields when the origin carries none', () => {
    const plain = {
      position: { x: 0, y: 0 },
      size: { width: 100, height: 50 },
      rotation: 0,
    };
    const result = computeResize(plain, 'se', { x: 200, y: 50 }, options);
    expect(result.size).toEqual({ width: 200, height: 50 });
    expect('fontSize' in result).toBe(false);
    expect('letterSpacing' in result).toBe(false);
  });

  it('keeps type on degenerate spans instead of exploding', () => {
    const flat = { ...origin, size: { width: 0, height: 50 } };
    const result = computeResize(flat, 'se', { x: 200, y: 50 }, options);
    expect(result.fontSize).toBe(20);
    expect(result.letterSpacing).toBe(2);
  });

  it('textScaleForHandle picks the dragged dimension', () => {
    expect(textScaleForHandle('se', 2, 3)).toBe(3);
    expect(textScaleForHandle('nw', 2, 3)).toBe(3);
    expect(textScaleForHandle('e', 2, 3)).toBe(2);
    expect(textScaleForHandle('s', 2, 3)).toBe(3);
    expect(textScaleForHandle('n', 2, 3)).toBe(3);
    expect(textScaleForHandle('se', Number.POSITIVE_INFINITY, 3)).toBe(1);
    expect(textScaleForHandle('se', Number.NaN, 3)).toBe(1);
    expect(textScaleForHandle('se', -2, 3)).toBe(3);
    expect(textScaleForHandle('s', 2, 0)).toBe(1);
  });
});

describe('visible resize handles per node mode', () => {
  const camera = createCamera({ zoom: 1 });

  it('v63.0 Model A: auto-width, auto-height, and fixed text expose all 8 handles', () => {
    const autoW = createText({
      id: 'tw',
      parent: 'root',
      position: { x: 0, y: 0 },
      size: { width: 120, height: 24 },
      text: 'auto width',
      autoSize: 'auto-width',
      fontSize: 16,
      letterSpacing: 0,
    });
    const autoH = createText({
      id: 'th',
      parent: 'root',
      position: { x: 0, y: 40 },
      size: { width: 120, height: 48 },
      text: 'auto height body text',
      autoSize: 'auto-height',
      fontSize: 16,
      letterSpacing: 0,
    });
    const fixed = createText({
      id: 'tf',
      parent: 'root',
      position: { x: 0, y: 120 },
      size: { width: 120, height: 48 },
      text: 'fixed box',
      autoSize: 'fixed',
      fontSize: 16,
      letterSpacing: 0,
    });
    const rect = createRect({
      id: 'r',
      parent: 'root',
      position: { x: 0, y: 200 },
      size: { width: 120, height: 48 },
    });
    const nodes = mapWith(autoW, autoH, fixed, rect);
    expect(visibleResizeHandles(nodes.tw)).toHaveLength(8);
    expect(visibleResizeHandles(nodes.th)).toHaveLength(8);
    expect(visibleResizeHandles(nodes.tf)).toHaveLength(8);
    expect(visibleResizeHandles(nodes.r)).toHaveLength(8);
    expect(visibleResizeHandles(undefined)).toHaveLength(8);
    expect(hitResizeHandle(nodes, 'tw', { x: 60, y: 24 }, camera)).toBe('s');
    expect(hitResizeHandle(nodes, 'tw', { x: 120, y: 12 }, camera)).toBe('e');
    expect(hitResizeHandle(nodes, 'th', { x: 60, y: 88 }, camera)).toBe('s');
    expect(hitResizeHandle(nodes, 'tf', { x: 60, y: 168 }, camera)).toBe('s');
  });

  it('v63.0 Scale (K) mode scales uniformly on side/vertical handles as well as corners', () => {
    const origin = {
      position: { x: 100, y: 100 },
      size: { width: 100, height: 50 },
      rotation: 0,
      fontSize: 20,
      letterSpacing: 2,
    };
    // Dragging east handle to 2x width in Scale (K) mode scales height, fontSize, and letterSpacing 2x!
    const resE = computeResize(origin, 'e', { x: 300, y: 125 }, {
      preserveAspect: true,
      fromCenter: false,
      scaleMode: true,
    });
    expect(resE.size.width).toBeCloseTo(200, 4);
    expect(resE.size.height).toBeCloseTo(100, 4);
    expect(resE.fontSize).toBeCloseTo(40, 4);
    expect(resE.letterSpacing).toBeCloseTo(4, 4);

    // Dragging south handle to 1.5x height in Scale (K) mode scales width and fontSize 1.5x!
    const resS = computeResize(origin, 's', { x: 150, y: 175 }, {
      preserveAspect: true,
      fromCenter: false,
      scaleMode: true,
    });
    expect(resS.size.height).toBeCloseTo(75, 4);
    expect(resS.size.width).toBeCloseTo(150, 4);
    expect(resS.fontSize).toBeCloseTo(30, 4);
  });
});

describe('degenerate-axis handle picking (v51.9 speech-bubble fix)', () => {
  const camera = createCamera({ x: 0, y: 0, zoom: 4 });

  it('a width-sliver grabs the east-side handles when pressing right of centre', () => {
    // The speech-bubble report: a shape squeezed to a 1px-wide sliver
    // collapsed every handle onto one point; nearest-centre then resolved to
    // the LEFT handle and the drag clamped straight back — the shape looked
    // frozen and would not open again.
    const sliver = mapWith(
      createRect({
        id: 'sliver',
        parent: 'root',
        position: { x: 0, y: 0 },
        size: { width: 1, height: 100 },
      }),
    );
    // Right of the sliver's centre (x >= 0.5): only east-side handles may win.
    expect(hitResizeHandle(sliver, 'sliver', { x: 1, y: 50 }, camera)).toBe('e');
    // Dragging that handle east re-opens the box instead of clamping shut.
    const reopened = computeResize(
      { position: { x: 0, y: 0 }, size: { width: 1, height: 100 }, rotation: 0 },
      'e',
      { x: 61, y: 50 },
      PLAIN,
    );
    expect(reopened.size.width).toBeGreaterThan(50);
  });

  it('a width-sliver grabs the west-side handles when pressing left of centre', () => {
    const sliver = mapWith(
      createRect({
        id: 'sliver',
        parent: 'root',
        position: { x: 0, y: 0 },
        size: { width: 1, height: 100 },
      }),
    );
    // Press within grab radius of the west handle (zoom 4 → 1.5 world units),
    // on the west side of the sliver's centre.
    expect(hitResizeHandle(sliver, 'sliver', { x: 0, y: 49 }, camera)).toBe('w');
  });

  it('a height-sliver picks the north handle above centre and the south below', () => {
    const flat = mapWith(
      createRect({
        id: 'flat',
        parent: 'root',
        position: { x: 0, y: 0 },
        size: { width: 200, height: 1 },
      }),
    );
    expect(hitResizeHandle(flat, 'flat', { x: 100, y: 0 }, camera)).toBe('n');
    expect(hitResizeHandle(flat, 'flat', { x: 100, y: 1 }, camera)).toBe('s');
    const reopened = computeResize(
      { position: { x: 0, y: 0 }, size: { width: 200, height: 1 }, rotation: 0 },
      's',
      { x: 100, y: 81 },
      PLAIN,
    );
    expect(reopened.size.height).toBeGreaterThan(50);
  });

  it('a normal box is unaffected: nearest handle still wins everywhere', () => {
    const normal = mapWith(
      createRect({
        id: 'normal',
        parent: 'root',
        position: { x: 0, y: 0 },
        size: { width: 80, height: 60 },
      }),
    );
    // Press near the centre-left edge: closest handle is 'w' even though the
    // box is nowhere near degenerate.
    expect(hitResizeHandle(normal, 'normal', { x: -1, y: 30 }, camera)).toBe('w');
  });
});

describe('v52 pass-through flip (allowFlip)', () => {
  const origin = {
    position: { x: 10, y: 20 },
    size: { width: 100, height: 50 },
    rotation: 0,
  };
  const FLIP: ResizeOptions = { ...PLAIN, allowFlip: true };

  it('clamps by default: a drag past the opposite edge stops at the minimum', () => {
    const next = computeResize(origin, 'e', { x: -40, y: 999 }, PLAIN);
    expect(next.size).toEqual({ width: 1, height: 50 });
    expect(next.flip).toBeUndefined();
  });

  it('an east drag past the west edge re-opens the shape mirrored on the far side', () => {
    const next = computeResize(origin, 'e', { x: -40, y: 999 }, FLIP);
    // Size is the absolute span; the box now lives LEFT of the pinned west
    // edge (x=10): it spans [-40, 10] — the dragged edge follows the cursor.
    expect(next.size).toEqual({ width: 50, height: 50 });
    expect(next.flip).toEqual({ x: true, y: false });
    expect(next.position).toEqual({ x: -40, y: 20 });
    expect(next.position.x + next.size.width).toBeCloseTo(10, 9);
  });

  it('a corner dragged past both edges mirrors on both axes', () => {
    const next = computeResize(origin, 'se', { x: -100, y: -100 }, FLIP);
    expect(next.size).toEqual({ width: 110, height: 120 });
    expect(next.flip).toEqual({ x: true, y: true });
    expect(next.position).toEqual({ x: -100, y: -100 });
    // The pinned north-west corner (10, 20) is the flipped box's south-east.
    expect(next.position.x + next.size.width).toBeCloseTo(10, 9);
    expect(next.position.y + next.size.height).toBeCloseTo(20, 9);
  });

  it('keeps per-axis signs under aspect lock: dominant magnitude, both flips', () => {
    const next = computeResize(origin, 'se', { x: -210, y: -120 }, {
      ...FLIP,
      preserveAspect: true,
    });
    expect(next.size).toEqual({ width: 280, height: 140 });
    expect(next.flip).toEqual({ x: true, y: true });
  });

  it('stays positive and flip-free while the drag has not crossed', () => {
    const next = computeResize(origin, 'e', { x: 160, y: 999 }, FLIP);
    expect(next.size).toEqual({ width: 150, height: 50 });
    expect(next.flip).toEqual({ x: false, y: false });
    expect(next.position).toEqual({ x: 10, y: 20 });
  });

  it('holds the minimum on the flipped side right at the crossing', () => {
    const next = computeResize(origin, 'e', { x: 9.5, y: 999 }, FLIP);
    expect(next.size.width).toBe(1);
    expect(next.flip?.x).toBe(true);
    // Box hugs the pinned west edge from the left.
    expect(next.position.x + next.size.width).toBeCloseTo(10, 9);
  });

  it('still honours Alt/from-center while flipping', () => {
    const centred = { ...origin, position: { x: 0, y: 0 } };
    // Cursor 25 left of the centre (50): a from-center drag mirrors through
    // it — signed span -50, absolute 50, box spanning [25, 75].
    const next = computeResize(centred, 'e', { x: 25, y: 25 }, { ...FLIP, fromCenter: true });
    expect(next.size).toEqual({ width: 50, height: 50 });
    expect(next.flip?.x).toBe(true);
    // Centre unchanged at the origin's centre (50): the box mirrors through it.
    expect(next.position.x + next.size.width / 2).toBeCloseTo(50, 9);
  });
});

describe('mapContoursForResize', () => {
  const contour = {
    points: [
      { x: 0, y: 0 },
      { x: 100, y: 0, handleOut: { x: 120, y: 10 } },
      { x: 100, y: 50, handleIn: { x: 80, y: 40 } },
    ],
    closed: true,
  };
  const originSize = { width: 100, height: 50 };

  it('scales points and handles without a flip', () => {
    const [mapped] = mapContoursForResize([contour], originSize, { width: 200, height: 100 }, {
      x: false,
      y: false,
    });
    if (mapped === undefined) throw new Error('contour lost');
    expect(mapped.points[1]).toMatchObject({ x: 200, y: 0 });
    expect(mapped.points[1]?.handleOut).toEqual({ x: 240, y: 20 });
    expect(mapped.points[2]?.handleIn).toEqual({ x: 160, y: 80 });
    expect(mapped.closed).toBe(true);
  });

  it('mirrors across the vertical axis when flip.x is set', () => {
    const [mapped] = mapContoursForResize([contour], originSize, { width: 100, height: 50 }, {
      x: true,
      y: false,
    });
    if (mapped === undefined) throw new Error('contour lost');
    expect(mapped.points[0]).toMatchObject({ x: 100, y: 0 });
    expect(mapped.points[1]).toMatchObject({ x: 0, y: 0 });
    expect(mapped.points[1]?.handleOut).toEqual({ x: -20, y: 10 });
    expect(mapped.points[2]?.handleIn).toEqual({ x: 20, y: 40 });
  });

  it('mirrors on both axes at once (180° pass-through)', () => {
    const [mapped] = mapContoursForResize([contour], originSize, { width: 200, height: 100 }, {
      x: true,
      y: true,
    });
    if (mapped === undefined) throw new Error('contour lost');
    // (100, 0) → scale ×2 then mirror: x = 200 − 200, y = 100 − 0.
    expect(mapped.points[1]).toMatchObject({ x: 0, y: 100 });
    expect(mapped.points[2]).toMatchObject({ x: 0, y: 0 });
  });

  it('maps an origin-scaled contour onto a shrunk box without compounding', () => {
    // Press-time 100×50 contour straight onto a 25×25 box — the absolute
    // mapping the stage uses mid-flip (no incremental rescale involved).
    const [mapped] = mapContoursForResize([contour], originSize, { width: 25, height: 25 }, {
      x: false,
      y: false,
    });
    if (mapped === undefined) throw new Error('contour lost');
    expect(mapped.points[1]).toMatchObject({ x: 25, y: 0 });
    expect(mapped.points[2]).toMatchObject({ x: 25, y: 25 });
  });
});
