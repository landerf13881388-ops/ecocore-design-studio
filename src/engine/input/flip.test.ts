import { describe, expect, it } from 'vitest';
import {
  createDocumentWithArtboard,
  createFrame,
  createLine,
  createPathFromPoints,
  createRect,
  DocumentStore,
  planFlipSelection,
  type GradientPaint,
  type PathNode,
} from '../index';

describe('planFlipSelection (Wave 1 Flip Horizontal / Vertical)', () => {
  it('mirrors asymmetric path contours and Bezier handles horizontally and vertically', () => {
    const { document: doc, artboardId: abId } = createDocumentWithArtboard({
      documentName: 'Test',
      artboardName: 'Board',
      width: 800,
      height: 600,
    });
    const store = new DocumentStore({ document: doc });
    const path = createPathFromPoints(
      [
        { x: 0, y: 0, handleOut: { x: 20, y: 10 } },
        { x: 100, y: 40, handleIn: { x: 80, y: 20 } },
        { x: 30, y: 80 },
      ],
      { closed: true, name: 'Arrow' },
    );
    const added = store.add(path, abId);

    const planH = planFlipSelection(store.nodes, [added.id], 'horizontal');
    expect(planH.updates).toHaveLength(1);
    const patchH = planH.updates[0]!.patch as Partial<PathNode>;
    expect(patchH.contours?.[0]?.points[0]?.x).toBe(100);
    expect(patchH.contours?.[0]?.points[0]?.handleOut?.x).toBe(80);
    expect(patchH.contours?.[0]?.points[1]?.x).toBe(0);
    expect(patchH.contours?.[0]?.points[2]?.x).toBe(70);

    store.updateMany(planH.updates, 'Flip horizontal');
    const planV = planFlipSelection(store.nodes, [added.id], 'vertical');
    const patchV = planV.updates[0]!.patch as Partial<PathNode>;
    expect(patchV.contours?.[0]?.points[0]?.y).toBe(80);
    expect(patchV.contours?.[0]?.points[0]?.handleOut?.y).toBe(70);
    expect(patchV.contours?.[0]?.points[2]?.y).toBe(0);
  });

  it('negates rotation on shapes, mirrors line orientation, swaps cornerRadii, and mirrors gradients', () => {
    const { document: doc, artboardId: abId } = createDocumentWithArtboard({
      documentName: 'Test',
      artboardName: 'Board',
      width: 800,
      height: 600,
    });
    const store = new DocumentStore({ document: doc });
    const gradient: GradientPaint = {
      type: 'gradient',
      opacity: 1,
      gradient: {
        type: 'linear',
        start: { x: 0.1, y: 0.2 },
        end: { x: 0.9, y: 0.8 },
      },
      stops: [
        { position: 0, color: '#FF0000', alpha: 1 },
        { position: 1, color: '#0000FF', alpha: 1 },
      ],
    };
    const rect = store.add(
      createRect({
        position: { x: 10, y: 20 },
        size: { width: 100, height: 60 },
        rotation: Math.PI / 6,
        cornerRadii: [4, 12, 20, 0],
        fills: [gradient],
      }),
      abId,
    );
    const line = store.add(
      createLine({
        position: { x: 50, y: 50 },
        size: { width: 100, height: 2 },
        rotation: Math.PI / 4,
      }),
      abId,
    );

    const rectH = planFlipSelection(store.nodes, [rect.id], 'horizontal');
    const rectPatch = rectH.updates[0]!.patch;
    expect(rectPatch.rotation).toBeCloseTo(-Math.PI / 6, 3);
    expect(rectPatch.cornerRadii).toEqual([12, 4, 0, 20]);
    const flippedFill = rectPatch.fills?.[0] as GradientPaint;
    expect(flippedFill.gradient.type).toBe('linear');
    if (flippedFill.gradient.type === 'linear') {
      expect(flippedFill.gradient.start.x).toBeCloseTo(0.9, 3);
      expect(flippedFill.gradient.end.x).toBeCloseTo(0.1, 3);
    }

    const lineH = planFlipSelection(store.nodes, [line.id], 'horizontal');
    expect(lineH.updates[0]!.patch.rotation).toBeCloseTo((3 * Math.PI) / 4, 3);
  });

  it('mirrors multi-selection positions across shared pivot and reverses Auto Layout container children', () => {
    const { document: doc, artboardId: abId } = createDocumentWithArtboard({
      documentName: 'Test',
      artboardName: 'Board',
      width: 800,
      height: 600,
    });
    const store = new DocumentStore({ document: doc });
    const a = store.add(
      createRect({ position: { x: 0, y: 0 }, size: { width: 40, height: 40 } }),
      abId,
    );
    const b = store.add(
      createRect({ position: { x: 160, y: 0 }, size: { width: 40, height: 40 } }),
      abId,
    );

    const multiH = planFlipSelection(store.nodes, [a.id, b.id], 'horizontal');
    const patchA = multiH.updates.find((u) => u.id === a.id)?.patch;
    const patchB = multiH.updates.find((u) => u.id === b.id)?.patch;
    expect(patchA?.position?.x).toBeCloseTo(160, 2);
    expect(patchB?.position?.x).toBeCloseTo(0, 2);

    const row = store.add(
      createFrame({
        position: { x: 0, y: 100 },
        size: { width: 200, height: 60 },
        layoutMode: 'horizontal',
      }),
      abId,
    );
    store.add(createRect({ size: { width: 40, height: 40 } }), row.id);
    store.add(createRect({ size: { width: 40, height: 40 } }), row.id);

    const rowH = planFlipSelection(store.nodes, [row.id], 'horizontal');
    expect(rowH.reverseChildrenOf).toEqual([row.id]);
    const rowV = planFlipSelection(store.nodes, [row.id], 'vertical');
    expect(rowV.reverseChildrenOf).toEqual([]);
  });

  it('never flips artboards or locked layers', () => {
    const { document: doc, artboardId: abId } = createDocumentWithArtboard({
      documentName: 'Test',
      artboardName: 'Board',
      width: 800,
      height: 600,
    });
    const store = new DocumentStore({ document: doc });
    const locked = store.add(
      createRect({ position: { x: 10, y: 10 }, size: { width: 50, height: 50 }, locked: true }),
      abId,
    );
    expect(planFlipSelection(store.nodes, [abId], 'horizontal').updates).toEqual([]);
    expect(planFlipSelection(store.nodes, [locked.id], 'horizontal').updates).toEqual([]);
  });
});
