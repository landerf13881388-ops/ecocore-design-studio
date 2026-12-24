import { beforeEach, describe, expect, it } from 'vitest';
import { DocumentStore } from '../document/store';
import type { Vec2 } from '../math/vec2';
import { createLine, createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import type { LineNode } from '../scene/node';
import { createCamera } from '../viewport/camera';
import { lineFrame, type LineFrame } from './create';
import {
  hitLineEndpoint,
  lineEndpointDragPoints,
  lineEndpointDragStart,
  lineEndpointFrame,
  lineEndpointRaySnapPoint,
  lineEndpointWorldPositions,
} from './linehandles';

let store: DocumentStore;
const camera = createCamera();

beforeEach(() => {
  resetIdCounter(0);
  store = new DocumentStore();
});

const nodes = () => store.nodes;
const addLine = (overrides: Partial<LineNode> = {}): string => {
  const node = createLine({ id: 'line', ...overrides });
  store.add(node, store.rootId);
  return node.id;
};

/** The frame's own endpoints, re-derived from its geometry. */
const endsOf = (frame: LineFrame): [Vec2, Vec2] => {
  const cx = frame.position.x + frame.size.width / 2;
  const cy = frame.position.y + frame.size.height / 2;
  const half = frame.size.width / 2;
  return [
    { x: cx - Math.cos(frame.rotation) * half, y: cy - Math.sin(frame.rotation) * half },
    { x: cx + Math.cos(frame.rotation) * half, y: cy + Math.sin(frame.rotation) * half },
  ];
};
const centerOf = (frame: LineFrame): Vec2 => ({
  x: frame.position.x + frame.size.width / 2,
  y: frame.position.y + frame.size.height / 2,
});
const holds = (frame: LineFrame, point: Vec2): boolean =>
  endsOf(frame).some((end) => Math.hypot(end.x - point.x, end.y - point.y) < 1e-6);

describe('lineEndpointWorldPositions', () => {
  it('puts a dot on each end of the segment', () => {
    const id = addLine({ position: { x: 100, y: 200 }, size: { width: 160, height: 2 } });
    const ends = lineEndpointWorldPositions(nodes(), id);
    expect(ends).not.toBeNull();
    expect(ends?.start.x).toBeCloseTo(100, 9);
    expect(ends?.start.y).toBeCloseTo(201, 9);
    expect(ends?.end.x).toBeCloseTo(260, 9);
    expect(ends?.end.y).toBeCloseTo(201, 9);
  });

  it('follows the frame rotation — the box is the segment', () => {
    const id = addLine({
      position: { x: 100, y: 200 },
      size: { width: 160, height: 2 },
      rotation: Math.PI / 2,
    });
    const ends = lineEndpointWorldPositions(nodes(), id);
    // Turned upright about its own centre (180, 201): top end first.
    expect(ends?.start.x).toBeCloseTo(180, 9);
    expect(ends?.start.y).toBeCloseTo(121, 9);
    expect(ends?.end.x).toBeCloseTo(180, 9);
    expect(ends?.end.y).toBeCloseTo(281, 9);
  });

  it('is null for anything that is not a line', () => {
    const box = createRect({ id: 'box' });
    store.add(box, store.rootId);
    expect(lineEndpointWorldPositions(nodes(), 'box')).toBeNull();
    expect(lineEndpointWorldPositions(nodes(), 'missing')).toBeNull();
  });
});

describe('hitLineEndpoint', () => {
  it('grabs in screen px and picks the nearer dot', () => {
    const id = addLine({ position: { x: 100, y: 200 }, size: { width: 160, height: 2 } });
    expect(hitLineEndpoint(nodes(), id, { x: 265, y: 201 }, camera)).toBe('end');
    expect(hitLineEndpoint(nodes(), id, { x: 95, y: 201 }, camera)).toBe('start');
    expect(hitLineEndpoint(nodes(), id, { x: 180, y: 201 }, camera)).toBeNull();
    // 9px off is past the 8px grab.
    expect(hitLineEndpoint(nodes(), id, { x: 269, y: 201 }, camera)).toBeNull();
  });

  it('keeps the grab the same size at any zoom', () => {
    const id = addLine({ position: { x: 100, y: 200 }, size: { width: 160, height: 2 } });
    const zoomed = createCamera({ zoom: 2 });
    // 6 world units = 12 screen px at 2×: past the grab.
    expect(hitLineEndpoint(nodes(), id, { x: 266, y: 201 }, zoomed)).toBeNull();
    // 3 world units = 6 screen px: still inside it.
    expect(hitLineEndpoint(nodes(), id, { x: 263, y: 201 }, zoomed)).toBe('end');
  });

  it('is null for anything that is not a line', () => {
    const box = createRect({ id: 'box' });
    store.add(box, store.rootId);
    expect(hitLineEndpoint(nodes(), 'box', { x: 0, y: 0 }, camera)).toBeNull();
  });
});

describe('lineEndpointDragStart', () => {
  it('snapshots the pinned end, the centre and the stroke width', () => {
    const id = addLine({ position: { x: 100, y: 100 }, size: { width: 100, height: 2 } });
    const drag = lineEndpointDragStart(nodes(), id, 'end');
    expect(drag?.anchor.x).toBeCloseTo(100, 9);
    expect(drag?.anchor.y).toBeCloseTo(101, 9);
    expect(drag?.center.x).toBeCloseTo(150, 9);
    expect(drag?.center.y).toBeCloseTo(101, 9);
    expect(drag?.strokeWidth).toBe(2);
  });

  it('reads the pressed end as the pinned one', () => {
    const id = addLine({ position: { x: 100, y: 100 }, size: { width: 100, height: 2 } });
    expect(lineEndpointDragStart(nodes(), id, 'start')?.anchor.x).toBeCloseTo(200, 9);
  });

  it('is null for anything that is not a line', () => {
    const box = createRect({ id: 'box' });
    store.add(box, store.rootId);
    expect(lineEndpointDragStart(nodes(), 'box', 'end')).toBeNull();
  });
});

describe('lineEndpointFrame', () => {
  const dragOf = (): ReturnType<typeof lineEndpointDragStart> => {
    const id = addLine({ position: { x: 100, y: 100 }, size: { width: 100, height: 2 } });
    return lineEndpointDragStart(nodes(), id, 'end');
  };

  it('moves the dragged end and pins the other one', () => {
    const drag = dragOf();
    if (drag === null) throw new Error('expected a drag snapshot');
    const frame = lineEndpointFrame({ drag, cursor: { x: 100, y: 301 } });
    // Straight down from the pinned end (100, 101): 200 long, 90°.
    expect(frame.size.width).toBeCloseTo(200, 9);
    expect(frame.size.height).toBe(2);
    expect(frame.rotation).toBeCloseTo(Math.PI / 2, 9);
    expect(holds(frame, { x: 100, y: 101 })).toBe(true);
    expect(holds(frame, { x: 100, y: 301 })).toBe(true);
  });

  it('normalises a leftward drag instead of reading 180°', () => {
    const drag = dragOf();
    if (drag === null) throw new Error('expected a drag snapshot');
    const frame = lineEndpointFrame({ drag, cursor: { x: 0, y: 101 } });
    expect(frame.rotation).toBe(0);
    expect(frame.size.width).toBeCloseTo(100, 9);
    // The pinned end is now the frame's far end; both ends still match.
    expect(holds(frame, { x: 100, y: 101 })).toBe(true);
    expect(holds(frame, { x: 0, y: 101 })).toBe(true);
  });

  it('locks the angle to 45° with shift, length still free', () => {
    const drag = dragOf();
    if (drag === null) throw new Error('expected a drag snapshot');
    const frame = lineEndpointFrame({
      drag,
      cursor: { x: 150, y: 111 },
      angleSnap: true,
    });
    expect(frame.rotation).toBe(0);
    expect(frame.size.width).toBeCloseTo(Math.hypot(50, 10), 9);
  });

  it('grows both ways from the centre with alt', () => {
    const drag = dragOf();
    if (drag === null) throw new Error('expected a drag snapshot');
    const frame = lineEndpointFrame({
      drag,
      cursor: { x: 250, y: 101 },
      symmetric: true,
    });
    expect(frame.size.width).toBeCloseTo(200, 9);
    expect(centerOf(frame).x).toBeCloseTo(150, 9);
    expect(centerOf(frame).y).toBeCloseTo(101, 9);
    expect(holds(frame, { x: 50, y: 101 })).toBe(true);
    expect(holds(frame, { x: 250, y: 101 })).toBe(true);
  });

  it('keeps the pinned end of an already-rotated line', () => {
    const id = addLine({
      position: { x: 100, y: 100 },
      size: { width: 100, height: 2 },
      rotation: Math.PI / 6,
    });
    const drag = lineEndpointDragStart(nodes(), id, 'end');
    if (drag === null) throw new Error('expected a drag snapshot');
    // Re-derive the pinned end: the local (0, 1) corner of a frame whose
    // centre sits at (150, 101), turned 30°.
    const pinned = {
      x: 150 - Math.cos(Math.PI / 6) * 50,
      y: 101 - Math.sin(Math.PI / 6) * 50,
    };
    expect(drag.anchor.x).toBeCloseTo(pinned.x, 9);
    expect(drag.anchor.y).toBeCloseTo(pinned.y, 9);
    const frame = lineEndpointFrame({ drag, cursor: { x: 300, y: 100 } });
    expect(holds(frame, pinned)).toBe(true);
    expect(holds(frame, { x: 300, y: 100 })).toBe(true);
    expect(frame.rotation).toBeCloseTo(Math.atan2(100 - pinned.y, 300 - pinned.x), 9);
  });
});

describe('lineEndpointDragPoints', () => {
  it('exposes the same endpoints the frame is solved from', () => {
    const id = addLine({ position: { x: 100, y: 100 }, size: { width: 100, height: 2 } });
    const drag = lineEndpointDragStart(nodes(), id, 'end');
    if (drag === null) throw new Error('drag snapshot missing');
    const points = lineEndpointDragPoints({ drag, cursor: { x: 220, y: 150 } });
    expect(points.moving).toEqual({ x: 220, y: 150 });
    expect(points.fixed).toEqual({ x: 100, y: 101 });
    const frame = lineFrame(points.fixed, points.moving, drag.strokeWidth);
    const solved = lineEndpointFrame({ drag, cursor: { x: 220, y: 150 } });
    expect(frame).toEqual(solved);
  });

  it('mirrors both ends around the centre with Alt', () => {
    const id = addLine({ position: { x: 100, y: 100 }, size: { width: 100, height: 2 } });
    const drag = lineEndpointDragStart(nodes(), id, 'end');
    if (drag === null) throw new Error('drag snapshot missing');
    const points = lineEndpointDragPoints({ drag, cursor: { x: 220, y: 150 }, symmetric: true });
    // Pivot is the press-time centre (150, 101): the cursor offset (+70, +49)
    // mirrors to a fixed end at (-70, -49) from it.
    expect(points.moving).toEqual({ x: 220, y: 150 });
    expect(points.fixed).toEqual({ x: 80, y: 52 });
  });

  it('locks the moving offset to 45° with Shift', () => {
    const id = addLine({ position: { x: 100, y: 100 }, size: { width: 100, height: 2 } });
    const drag = lineEndpointDragStart(nodes(), id, 'end');
    if (drag === null) throw new Error('drag snapshot missing');
    const length = 200;
    const cursor = {
      x: drag.anchor.x + Math.cos(Math.PI / 6) * length,
      y: drag.anchor.y + Math.sin(Math.PI / 6) * length,
    };
    const points = lineEndpointDragPoints({ drag, cursor, angleSnap: true });
    const half = length / Math.SQRT2;
    expect(points.moving.x).toBeCloseTo(drag.anchor.x + half, 6);
    expect(points.moving.y).toBeCloseTo(drag.anchor.y + half, 6);
  });
});

describe('lineEndpointRaySnapPoint', () => {
  it('slides a horizontal ray onto an x-target without bending it', () => {
    const point = lineEndpointRaySnapPoint(
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 40, y: 7 },
      'x',
    );
    expect(point).toEqual({ x: 40, y: 0 });
    // The ray never varies in y: a y-target is unsatisfiable.
    expect(lineEndpointRaySnapPoint({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 40, y: 7 }, 'y')).toBeNull();
  });

  it('slides a vertical ray onto a y-target without bending it', () => {
    const point = lineEndpointRaySnapPoint(
      { x: 0, y: 0 },
      { x: 0, y: 100 },
      { x: -5, y: 40 },
      'y',
    );
    expect(point).toEqual({ x: 0, y: 40 });
    expect(lineEndpointRaySnapPoint({ x: 0, y: 0 }, { x: 0, y: 100 }, { x: -5, y: 40 }, 'x')).toBeNull();
  });

  it('converges from either axis on a diagonal ray', () => {
    const pivot = { x: 0, y: 0 };
    const moving = { x: 100, y: 100 };
    expect(lineEndpointRaySnapPoint(pivot, moving, { x: 30, y: 999 }, 'x')).toEqual({ x: 30, y: 30 });
    expect(lineEndpointRaySnapPoint(pivot, moving, { x: 999, y: 30 }, 'y')).toEqual({ x: 30, y: 30 });
  });
});
