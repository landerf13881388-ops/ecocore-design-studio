import { describe, expect, it } from 'vitest';
import {
  collectConstraintResizeWrites,
  createDocumentWithArtboard,
  createFrame,
  createPathFromPoints,
  DocumentStore,
  measureDistanceGuides,
  type PathNode,
} from '../index';

describe('Wave 2 Stabilization — Alt Measurement & Constrained Vector Scaling', () => {
  it('measures edge-to-edge offsets for partially overlapping siblings during Alt inspection', () => {
    const guides = measureDistanceGuides(
      { x: 100, y: 100, width: 100, height: 80 },
      { x: 140, y: 120, width: 100, height: 80 },
      'peer',
    );
    expect(guides.map((g) => [g.axis, g.label])).toEqual([
      ['x', '40.0'],
      ['x', '40.0'],
      ['y', '20.0'],
      ['y', '20.0'],
    ]);
  });

  it('rescales PathNode contours and Bezier handles during responsive constraint resizes and preserves non-enumerable path mirrors', () => {
    const { document: doc, artboardId: abId } = createDocumentWithArtboard({
      documentName: 'Wave2',
      artboardName: 'Board',
      width: 400,
      height: 300,
    });
    const store = new DocumentStore({ document: doc });
    const frame = store.add(
      createFrame({
        position: { x: 0, y: 0 },
        size: { width: 200, height: 100 },
        name: 'Card',
      }),
      abId,
    );
    const arrow = store.add(
      createPathFromPoints(
        [
          { x: 0, y: 0, handleOut: { x: 20, y: 10 } },
          { x: 100, y: 50, handleIn: { x: 80, y: 40 } },
        ],
        {
          closed: false,
          name: 'Curve',
          position: { x: 20, y: 10 },
          constraints: { horizontal: 'scale', vertical: 'scale' },
        },
      ),
      frame.id,
    );

    const view = { ...store.nodes };
    const writes = collectConstraintResizeWrites(
      view,
      frame.id,
      { width: 200, height: 100 },
      { width: 400, height: 200 },
    );

    const updated = writes.get(arrow.id) as PathNode | undefined;
    expect(updated).toBeDefined();
    expect(updated?.position).toEqual({ x: 40, y: 20 });
    expect(updated?.size).toEqual({ width: 200, height: 100 });
    expect(updated?.contours[0]?.points[0]?.handleOut).toEqual({ x: 40, y: 20 });
    expect(updated?.contours[0]?.points[1]).toEqual({
      x: 200,
      y: 100,
      handleIn: { x: 160, y: 80 },
    });
    expect(Object.getOwnPropertyDescriptor(updated, 'points')?.enumerable).toBe(false);
    expect(updated?.points[1]?.x).toBe(200);
  });
});
