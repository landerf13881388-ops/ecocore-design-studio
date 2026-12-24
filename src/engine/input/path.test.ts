import { describe, expect, it } from 'vitest';
import { createDocument } from '../document/document';
import { DocumentStore } from '../document/store';
import { createPath } from '../scene/factory';
import { localMatrix } from '../scene/scene';
import { applyToPoint } from '../math/matrix';
import { hitPathHandle, pathHandlePositions, pathLocalPoint, refitPathBox } from './path';

describe('vector node-edit handles', () => {
  it('projects anchors and Bézier handles into world space', () => {
    const store = new DocumentStore({ document: createDocument() });
    const path = store.add(
      createPath({
        id: 'path-handles',
        position: { x: 20, y: 30 },
        size: { width: 100, height: 100 },
        points: [
          { x: 0, y: 10, handleOut: { x: 30, y: 10 } },
          { x: 80, y: 90, handleIn: { x: 50, y: 70 } },
        ],
      }),
      store.rootId,
    );

    const handles = pathHandlePositions(store.nodes, path.id);
    expect(handles.map((handle) => [handle.index, handle.kind, handle.world])).toEqual([
      [0, 'point', { x: 20, y: 40 }],
      [0, 'handle-out', { x: 50, y: 40 }],
      [1, 'point', { x: 100, y: 120 }],
      [1, 'handle-in', { x: 70, y: 100 }],
    ]);
    expect(hitPathHandle(store.nodes, path.id, { x: 50, y: 40 }, 1)?.kind).toBe('handle-out');
    expect(pathLocalPoint(store.nodes, path.id, { x: 100, y: 120 })).toEqual({ x: 80, y: 90 });
  });
});

describe('refitPathBox (v37.1 frame auto-fit)', () => {
  function quad(points: { x: number; y: number }[]) {
    return points;
  }

  it('returns null when the box already hugs the ink', () => {
    const node = createPath({
      id: 'fits',
      position: { x: 10, y: 10 },
      size: { width: 100, height: 80 },
      points: quad([
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 80 },
        { x: 0, y: 80 },
      ]),
    });
    expect(refitPathBox(node as never)).toBeNull();
  });

  it('grows the box when a vertex is dragged beyond it and keeps every vertex world-stable', () => {
    const position = { x: 50, y: 70 };
    const size = { width: 100, height: 80 };
    const before = quad([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 80 },
      { x: 140, y: 120 }, // dragged out of the box
    ]);
    const node = createPath({ id: 'grown', position, size, points: before });
    const refit = refitPathBox(node as never);
    expect(refit).not.toBeNull();
    expect(refit!.size.width).toBeCloseTo(140, 3);
    expect(refit!.size.height).toBeCloseTo(120, 3);

    // World-stability invariant: every old point maps through the OLD local
    // matrix to exactly where its SHIFTED twin lands through the NEW one.
    const oldMatrix = localMatrix(node);
    const next = { ...node, ...refit! };
    const newMatrix = localMatrix(next);
    refit!.contours[0]!.points.forEach((shifted, index) => {
      const expected = applyToPoint(oldMatrix, before[index]!);
      const actual = applyToPoint(newMatrix, shifted);
      expect(actual.x).toBeCloseTo(expected.x, 2);
      expect(actual.y).toBeCloseTo(expected.y, 2);
    });
  });

  it('shrinks and re-anchors when vertices pull inward, and survives rotation', () => {
    const position = { x: -30, y: 12 };
    const size = { width: 200, height: 160 };
    const before = quad([
      { x: 40, y: 30 }, // the ink no longer starts at the box origin
      { x: 150, y: 30 },
      { x: 150, y: 140 },
      { x: 40, y: 140 },
    ]);
    const node = {
      ...createPath({ id: 'rotated', position, size, points: before }),
      rotation: Math.PI / 2,
    };
    const refit = refitPathBox(node as never);
    expect(refit).not.toBeNull();
    expect(refit!.size.width).toBeCloseTo(110, 3);
    expect(refit!.size.height).toBeCloseTo(110, 3);

    const oldMatrix = localMatrix(node as never);
    const next = { ...node, ...refit! };
    const newMatrix = localMatrix(next as never);
    // Invariant: old local point p sits where the SHIFTED point p − m lands
    // under the new box (the refit deliberately moves both points and box).
    refit!.contours[0]!.points.forEach((shifted, index) => {
      const expected = applyToPoint(oldMatrix, before[index]!);
      const actual = applyToPoint(newMatrix, shifted);
      expect(actual.x).toBeCloseTo(expected.x, 2);
      expect(actual.y).toBeCloseTo(expected.y, 2);
    });
    // The shifted ink starts at the local origin again.
    expect(refit!.contours[0]!.points[0]).toEqual({ x: 0, y: 0 });
  });
});
