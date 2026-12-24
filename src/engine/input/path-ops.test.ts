import { beforeEach, describe, expect, it } from 'vitest';
import { DocumentStore } from '../document/store';
import { cubicPoint, pathSegments } from '../scene/path';
import { createPath } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import type { PathNode, PathPoint } from '../scene/node';
import { createCamera } from '../viewport/camera';
import {
  deleteAnchorsFromPoints,
  hitPathSegment,
  insertAnchorAtSegment,
  toggleAnchorSmooth,
} from './path-ops';

/**
 * v39 — the node-edit operations the Path Editor was missing, pinned at
 * the engine layer where they are pure contour-0 geometry: segment hit with
 * exact curve parameter, geometry-preserving de Casteljau insertion (straight
 * AND curved AND the closed wrap), degenerate-safe anchor deletion, and the
 * corner↔smooth toggle cycle. (v52.3 removed the segment-body bend — insert
 * is click-to-place in the stage contract.)
 */

let store: DocumentStore;
const camera = createCamera();
const zoom = camera.zoom;

beforeEach(() => {
  resetIdCounter(0);
  store = new DocumentStore();
});

const addPath = (points: readonly PathPoint[], closed: boolean): PathNode => {
  const node = createPath({ id: 'path', points, closed, position: { x: 0, y: 0 } });
  store.add(node, store.rootId);
  return store.nodes['path'] as PathNode;
};

describe('hitPathSegment', () => {
  it('finds the segment, the parameter and the curve point', () => {
    addPath(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 50, y: 80 },
      ],
      true,
    );
    const hit = hitPathSegment(store.nodes, 'path', { x: 50, y: 0 }, zoom);
    expect(hit).not.toBeNull();
    expect(hit?.segmentIndex).toBe(0);
    expect(hit?.t).toBeCloseTo(0.5, 2);
    expect(hit?.local.x).toBeCloseTo(50, 1);
    expect(hit?.local.y).toBeCloseTo(0, 1);
  });

  it('respects the screen-pixel tolerance', () => {
    addPath(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      false,
    );
    expect(hitPathSegment(store.nodes, 'path', { x: 50, y: 6 }, zoom)).not.toBeNull();
    expect(hitPathSegment(store.nodes, 'path', { x: 50, y: 20 }, zoom)).toBeNull();
  });

  it('hits the closed wrap segment with the last index', () => {
    addPath(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 50, y: 80 },
      ],
      true,
    );
    // Midpoint of the wrap (50,80) → (0,0) is (25,40).
    const hit = hitPathSegment(store.nodes, 'path', { x: 25, y: 40 }, zoom);
    expect(hit?.segmentIndex).toBe(2);
    expect(hit?.t).toBeCloseTo(0.5, 2);
  });
});

describe('insertAnchorAtSegment', () => {
  it('splits a straight segment without inventing handles', () => {
    const next = insertAnchorAtSegment(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      false,
      0,
      0.5,
    );
    expect(next).toHaveLength(3);
    expect(next?.[0]).toEqual({ x: 0, y: 0 });
    expect(next?.[1]).toEqual({ x: 50, y: 0 });
    expect(next?.[2]).toEqual({ x: 100, y: 0 });
  });

  it('splits a curved segment geometry-preserving (de Casteljau)', () => {
    const original = addPath(
      [
        { x: 0, y: 0, handleOut: { x: 50, y: 60 } },
        { x: 100, y: 0, handleIn: { x: 50, y: -60 } },
      ],
      false,
    );
    const next = insertAnchorAtSegment(original.points, false, 0, 0.5);
    expect(next).toHaveLength(3);
    if (next === null) return;
    const before = pathSegments(original.points, false)[0];
    const first = pathSegments(next, false)[0];
    const second = pathSegments(next, false)[1];
    if (before === undefined || first === undefined || second === undefined) return;
    // First half: new(t') == original(t'/2); second half: new(t') == original(0.5 + t'/2).
    for (let step = 0; step <= 8; step += 1) {
      const t = step / 8;
      const left = cubicPoint(first, t);
      const leftExpected = cubicPoint(before, t / 2);
      expect(left.x).toBeCloseTo(leftExpected.x, 2);
      expect(left.y).toBeCloseTo(leftExpected.y, 2);
      const right = cubicPoint(second, t);
      const rightExpected = cubicPoint(before, 0.5 + t / 2);
      expect(right.x).toBeCloseTo(rightExpected.x, 2);
      expect(right.y).toBeCloseTo(rightExpected.y, 2);
    }
    // The inserted anchor carries both halves' handles.
    expect(next[1]?.handleIn).toBeDefined();
    expect(next[1]?.handleOut).toBeDefined();
  });

  it('inserts the wrap segment of a closed contour at the array end', () => {
    addPath(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 50, y: 80 },
      ],
      true,
    );
    const node = store.nodes['path'] as PathNode;
    const next = insertAnchorAtSegment(node.points, true, 2, 0.5);
    expect(next).toHaveLength(4);
    expect(next?.[3]?.x).toBeCloseTo(25, 1);
    expect(next?.[3]?.y).toBeCloseTo(40, 1);
    expect(next?.[0]).toEqual({ x: 0, y: 0 });
  });

  it('rejects invalid segments', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
    ];
    expect(insertAnchorAtSegment(points, false, 1, 0.5)).toBeNull();
    expect(insertAnchorAtSegment(points, false, -1, 0.5)).toBeNull();
    expect(insertAnchorAtSegment(points.slice(0, 1), false, 0, 0.5)).toBeNull();
  });
});

describe('deleteAnchorsFromPoints', () => {
  it('removes the listed anchors by original index', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 50, y: 1 },
      { x: 100, y: 0 },
    ];
    const next = deleteAnchorsFromPoints(points, false, [1]);
    expect(next).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ]);
  });

  it('enforces the degenerate guards (closed ≥ 3, open ≥ 2)', () => {
    const triangle = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 50, y: 80 },
    ];
    expect(deleteAnchorsFromPoints(triangle, true, [0])).toBeNull();
    expect(deleteAnchorsFromPoints(triangle, true, [0, 1])).toBeNull();
    expect(deleteAnchorsFromPoints(triangle, false, [0])).not.toBeNull();
    expect(deleteAnchorsFromPoints(triangle, false, [0, 1])).toBeNull();
    expect(deleteAnchorsFromPoints(triangle, false, [9])).toBeNull();
  });
});

describe('toggleAnchorSmooth', () => {
  it('auto-smooths a hard corner with mirrored handles', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 50, y: 80 },
    ];
    const next = toggleAnchorSmooth(points, true, 0);
    const anchor = next?.[0];
    expect(anchor?.handleIn).toBeDefined();
    expect(anchor?.handleOut).toBeDefined();
    // Mirrored: handleOut − A = −(handleIn − A).
    const inX = (anchor?.handleIn?.x ?? 0) - (anchor?.x ?? 0);
    const inY = (anchor?.handleIn?.y ?? 0) - (anchor?.y ?? 0);
    const outX = (anchor?.handleOut?.x ?? 0) - (anchor?.x ?? 0);
    const outY = (anchor?.handleOut?.y ?? 0) - (anchor?.y ?? 0);
    expect(inX + outX).toBeCloseTo(0, 2);
    expect(inY + outY).toBeCloseTo(0, 2);
  });

  it('retracts both handles back to a hard corner (one undo restores)', () => {
    const points: readonly PathPoint[] = [
      { x: 0, y: 0, handleIn: { x: -20, y: 0 }, handleOut: { x: 20, y: 0 } },
      { x: 100, y: 0 },
      { x: 50, y: 80 },
    ];
    const next = toggleAnchorSmooth(points, true, 0);
    expect(next?.[0]).toEqual({ x: 0, y: 0 });
  });

  it('completes a one-sided anchor by mirroring the existing handle', () => {
    const points: readonly PathPoint[] = [
      { x: 0, y: 0, handleOut: { x: 30, y: 10 } },
      { x: 100, y: 0 },
    ];
    const next = toggleAnchorSmooth(points, false, 0);
    expect(next?.[0]?.handleOut).toEqual({ x: 30, y: 10 });
    expect(next?.[0]?.handleIn).toEqual({ x: -30, y: -10 });
  });

  it('smooths an open-path endpoint along its only neighbour', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 90, y: 0 },
    ];
    const next = toggleAnchorSmooth(points, false, 0);
    const anchor = next?.[0];
    // Handle lies along the neighbour direction, length ⅓ of the segment.
    expect(anchor?.handleOut?.y).toBeCloseTo(0, 2);
    expect(anchor?.handleOut?.x).toBeCloseTo(30, 2);
    expect(anchor?.handleIn?.x).toBeCloseTo(-30, 2);
  });
});
