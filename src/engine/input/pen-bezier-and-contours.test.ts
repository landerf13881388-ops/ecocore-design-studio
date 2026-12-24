import { describe, expect, it } from 'vitest';
import {
  addPenDraftPoint,
  createDocumentWithArtboard,
  createPathFromPoints,
  DocumentStore,
  hitPathHandle,
  hitPathSegment,
  pathHandlePositions,
  runDestructiveBoolean,
  startPenDraft,
  updatePenDraftFirstHandles,
  updatePenDraftLastHandles,
} from '../index';

describe('Wave 1 Pen Bezier handles & Multi-Contour Node Edit', () => {
  it('drags symmetric and asymmetric Bezier handles during Pen drafting and preserves them in createPathFromPoints', () => {
    let draft = startPenDraft('root', { x: 100, y: 100 });
    draft = updatePenDraftLastHandles(draft, { x: 140, y: 80 }, { symmetric: true });
    expect(draft.points[0]?.handleOut).toEqual({ x: 140, y: 80 });
    expect(draft.points[0]?.handleIn).toEqual({ x: 60, y: 120 });

    draft = addPenDraftPoint(draft, { x: 260, y: 100 });
    draft = updatePenDraftLastHandles(draft, { x: 300, y: 150 }, { symmetric: false });
    expect(draft.points[1]?.handleOut).toEqual({ x: 300, y: 150 });
    expect(draft.points[1]?.handleIn).toBeUndefined();

    draft = addPenDraftPoint(draft, { x: 180, y: 220 });
    draft = updatePenDraftFirstHandles(draft, { x: 150, y: 70 });
    expect(draft.points[0]?.handleOut).toEqual({ x: 150, y: 70 });
    expect(draft.points[0]?.handleIn).toEqual({ x: 50, y: 130 });

    const node = createPathFromPoints(draft.points, { closed: true, name: 'Curve' });
    expect(node.points[0]?.handleOut).toBeDefined();
    expect(node.points[0]?.handleIn).toBeDefined();
    expect(node.points[1]?.handleOut).toBeDefined();
    // Curve bounds must enclose the cubic arc (non-zero width & height).
    expect(node.size.width).toBeGreaterThan(150);
    expect(node.size.height).toBeGreaterThan(100);
  });

  it('exposes handles and segment hits on ALL contours of a multi-contour Boolean hole path', () => {
    const { document: doc, artboardId: abId } = createDocumentWithArtboard({
      documentName: 'Test',
      artboardName: 'Board',
      width: 800,
      height: 600,
    });
    const store = new DocumentStore({ document: doc });
    const outer = store.add(
      createPathFromPoints(
        [
          { x: 0, y: 0 },
          { x: 200, y: 0 },
          { x: 200, y: 200 },
          { x: 0, y: 200 },
        ],
        { closed: true },
      ),
      abId,
    );
    const inner = store.add(
      createPathFromPoints(
        [
          { x: 60, y: 60 },
          { x: 140, y: 60 },
          { x: 140, y: 140 },
          { x: 60, y: 140 },
        ],
        { closed: true },
      ),
      abId,
    );
    const plan = runDestructiveBoolean({
      nodes: store.nodes,
      sourceIds: [outer.id, inner.id],
      operation: 'subtract',
    });
    expect(plan.output?.contours).toHaveLength(2);
    const donut = store.add(plan.output!, abId);

    const handles = pathHandlePositions(store.nodes, donut.id);
    const contour0Handles = handles.filter((h) => h.contourIndex === 0);
    const contour1Handles = handles.filter((h) => h.contourIndex === 1);
    expect(contour0Handles.length).toBeGreaterThanOrEqual(4);
    expect(contour1Handles.length).toBeGreaterThanOrEqual(4);

    // Hit-test a vertex on the inner hole (contourIndex === 1).
    const innerAnchor = contour1Handles[0]!;
    const hitH = hitPathHandle(store.nodes, donut.id, innerAnchor.world, 1);
    expect(hitH).not.toBeNull();
    expect(hitH?.contourIndex).toBe(1);

    // Hit-test the midpoint of an inner hole edge (contourIndex === 1).
    const p0 = contour1Handles[0]!.world;
    const p1 = contour1Handles[1]!.world;
    const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
    const hitSeg = hitPathSegment(store.nodes, donut.id, mid, 1);
    expect(hitSeg).not.toBeNull();
    expect(hitSeg?.contourIndex).toBe(1);
  });
});
