import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FILL_COLOR,
  DocumentStore,
  bezierEllipseContour,
  createEllipse,
  createRect,
  roundedRectContour,
  type PathNode,
} from '../index';

/**
 * v37 "convert to vector": double-clicking a parametric rect/ellipse turns it
 * into a closed vector path in place so the node editor can drag its anchors.
 * These tests pin the store-level contract; the canvas wiring is covered by
 * CanvasStage.shape.test.tsx.
 */

describe('bezierEllipseContour', () => {
  it('emits four closed anchors with kappa handles', () => {
    const contour = bezierEllipseContour({ size: { width: 200, height: 100 } });
    expect(contour.closed).toBe(true);
    expect(contour.points).toHaveLength(4);
    const [left, top, right, bottom] = contour.points;
    expect(left).toMatchObject({ x: 0, y: 50 });
    expect(top).toMatchObject({ x: 100, y: 0 });
    expect(right).toMatchObject({ x: 200, y: 50 });
    expect(bottom).toMatchObject({ x: 100, y: 100 });
    // kappa = 4/3·tan(π/8) ≈ 0.5523 — the standard quarter-circle constant.
    const kappa = (4 / 3) * Math.tan(Math.PI / 8);
    expect(left?.handleOut?.y).toBeCloseTo(50 - 50 * kappa, 6);
    expect(top?.handleIn?.x).toBeCloseTo(100 - 100 * kappa, 6);
    expect(right?.handleIn?.y).toBeCloseTo(50 - 50 * kappa, 6);
    expect(bottom?.handleOut?.x).toBeCloseTo(100 - 100 * kappa, 6);
  });
});

describe('DocumentStore.convertToPath', () => {
  it('converts a rect in place — same id, styles and slot — as one undo step', () => {
    const store = new DocumentStore();
    const rect = store.add(
      createRect({
        name: 'Box',
        position: { x: 30, y: 44 },
        size: { width: 120, height: 80 },
        fills: [{ type: 'solid', color: DEFAULT_FILL_COLOR, opacity: 1 }],
      }),
      store.rootId,
    );
    const depthBefore = store.getHistory().depth;

    const path: PathNode = store.convertToPath(rect.id, [roundedRectContour(rect)], {
      shapeKind: 'rectangle',
    });

    expect(path.id).toBe(rect.id);
    expect(path.type).toBe('path');
    expect(path.name).toBe('Box');
    expect(path.parent).toBe(store.rootId);
    expect(path.position).toEqual(rect.position);
    expect(path.size).toEqual(rect.size);
    expect(path.fills).toEqual(rect.fills);
    expect(path.closed).toBe(true);
    expect(path.contours[0]?.points).toHaveLength(4);
    // The identity marker keeps the pre-edit object recognisable; the corner
    // radius field itself is dropped (a path has no corner-radius semantics).
    expect(path.shapeKind).toBe('rectangle');
    expect(path.cornerRadius).toBe(0);
    expect(store.getHistory().depth).toBe(depthBefore + 1);
    expect(store.undoLabel).toBe('Convert to vector');

    expect(store.undo()).toBe(true);
    const restored = store.getNode(rect.id);
    expect(restored?.type).toBe('rect');
  });

  it('bakes a rounded rectangle into eight anchors and re-marks the kind', () => {
    const store = new DocumentStore();
    const rect = store.add(
      createRect({
        name: 'Pill',
        size: { width: 300, height: 100 },
        cornerRadius: 24,
      }),
      store.rootId,
    );
    const path = store.convertToPath(rect.id, [roundedRectContour(rect)], {
      shapeKind: 'rounded-rectangle',
    });
    // Sharp box → 4 anchors; rounded box → 8 (arc endpoints carry handles).
    expect(path.contours[0]?.points).toHaveLength(8);
    expect(path.contours[0]?.points.some((point) => point.handleIn !== undefined)).toBe(true);
    expect(path.shapeKind).toBe('rounded-rectangle');
  });

  it('keeps an ellipse oval honest: four handled anchors at the same box', () => {
    const store = new DocumentStore();
    const ellipse = store.add(
      createEllipse({ name: 'Dot', position: { x: 8, y: 9 }, size: { width: 90, height: 60 } }),
      store.rootId,
    );
    const path = store.convertToPath(ellipse.id, [bezierEllipseContour(ellipse)], {
      shapeKind: 'ellipse',
    });
    expect(path.type).toBe('path');
    expect(path.size).toEqual(ellipse.size);
    expect(path.position).toEqual(ellipse.position);
    expect(path.contours[0]?.points).toHaveLength(4);
    for (const point of path.contours[0]?.points ?? []) {
      expect(point.handleIn).toBeDefined();
      expect(point.handleOut).toBeDefined();
    }
  });

  it('refuses locked nodes and non-rect/ellipse inputs', () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ size: { width: 40, height: 40 } }), store.rootId);
    store.setLocked(rect.id, true);
    expect(() => store.convertToPath(rect.id, [roundedRectContour(rect)])).toThrow(/locked/);

    store.setLocked(rect.id, false);
    // The converted node itself is no longer a legal source — conversion is
    // a rect/ellipse-only operation.
    const path = store.convertToPath(rect.id, [roundedRectContour(rect)]);
    expect(() => store.convertToPath(path.id, [roundedRectContour(rect)])).toThrow(
      /rect or ellipse/,
    );
  });
});
