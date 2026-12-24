import { describe, expect, it } from 'vitest';
import { buildDrawList } from '../render/drawlist';
import { loadDocument, saveDocument } from '../document/persistence';
import { DocumentStore } from '../document/store';
import { createDocument } from '../document/document';
import { createPath, createPathFromPoints } from './factory';
import { hitPath, pathLocalBounds, pathSegments } from './path';

const camera = { x: -20, y: -20, zoom: 1 };
const viewport = { width: 400, height: 400 };

describe('vector path geometry', () => {
  it('normalizes pen points into a path box without changing their shape', () => {
    const path = createPathFromPoints([
      { x: 40, y: 70 },
      { x: 140, y: 20 },
      { x: 220, y: 80 },
    ]);

    expect(path.position).toEqual({ x: 40, y: 20 });
    expect(path.size).toEqual({ width: 180, height: 60 });
    expect(path.points).toEqual([
      { x: 0, y: 50 },
      { x: 100, y: 0 },
      { x: 180, y: 60 },
    ]);
    expect(pathLocalBounds(path)).toEqual({ x: 0, y: 0, width: 180, height: 60 });
  });

  it('emits cubic controls and an optional closing segment deterministically', () => {
    const points = [
      { x: 0, y: 0, handleOut: { x: 20, y: 0 } },
      { x: 40, y: 40, handleIn: { x: 40, y: 20 }, handleOut: { x: 60, y: 60 } },
      { x: 80, y: 0, handleIn: { x: 60, y: 20 } },
    ];
    const open = pathSegments(points, false);
    const closed = pathSegments(points, true);

    expect(open).toHaveLength(2);
    expect(open[0]?.control1).toEqual({ x: 20, y: 0 });
    expect(open[0]?.control2).toEqual({ x: 40, y: 20 });
    expect(closed).toHaveLength(3);
    expect(closed[2]?.from).toEqual({ x: 80, y: 0 });
    expect(closed[2]?.to).toEqual({ x: 0, y: 0 });
  });

  it('hits open stroke ink and closed fill interiors without a DOM canvas', () => {
    const open = createPath({
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      size: { width: 100, height: 1 },
      strokes: [{ color: '#000000', width: 4, align: 'center' }],
    });
    expect(hitPath(open, { x: 50, y: 1.5 })).toBe(true);
    expect(hitPath(open, { x: 50, y: 8 })).toBe(false);

    const closed = createPath({
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 100 }],
      size: { width: 100, height: 100 },
      closed: true,
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
      strokes: [],
    });
    expect(hitPath(closed, { x: 50, y: 30 })).toBe(true);
    expect(hitPath(closed, { x: 95, y: 95 })).toBe(false);
  });

  it('supports multiple contours and nonzero holes for bounds and hit-testing', () => {
    const path = createPath({
      contours: [
        {
          points: [
            { x: 0, y: 0 },
            { x: 100, y: 0 },
            { x: 100, y: 100 },
            { x: 0, y: 100 },
          ],
          closed: true,
        },
        {
          // Reverse winding makes this contour a nonzero hole.
          points: [
            { x: 25, y: 25 },
            { x: 25, y: 75 },
            { x: 75, y: 75 },
            { x: 75, y: 25 },
          ],
          closed: true,
        },
      ],
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
      strokes: [],
    });

    expect(path.contours).toHaveLength(2);
    expect(pathLocalBounds(path)).toEqual({ x: 0, y: 0, width: 100, height: 100 });
    expect(hitPath(path, { x: 10, y: 10 })).toBe(true);
    expect(hitPath(path, { x: 50, y: 50 })).toBe(false);
  });

  it('emits a path draw command and round-trips path data through persistence', () => {
    const document = createDocument();
    const path = createPath({
      points: [
        { x: 0, y: 0, handleOut: { x: 25, y: 0 } },
        { x: 100, y: 100, handleIn: { x: 75, y: 100 } },
      ],
      closed: false,
    });
    const store = new DocumentStore({ document });
    store.add(path, store.rootId);

    const commands = buildDrawList(store.nodes, store.rootId, {
      camera,
      viewport,
      cull: false,
    });
    const command = commands.find((item) => item.kind === 'path');
    expect(command?.kind).toBe('path');
    expect(command && command.kind === 'path' ? command.contours : undefined).toEqual(path.contours);
    expect(command && command.kind === 'path' ? command.points[0]?.handleOut : undefined).toEqual({
      x: 25,
      y: 0,
    });
    expect(loadDocument(saveDocument(store.document))).toEqual(store.document);
  });

  it('keeps compatibility mirrors as read-only getters after every path mutation', () => {
    const store = new DocumentStore({ document: createDocument() });
    const path = store.add(
      createPath({ points: [{ x: 0, y: 0 }, { x: 50, y: 50 }] }),
      store.rootId,
    );

    const assertMirror = (): void => {
      const current = store.require(path.id);
      if (current.type !== 'path') throw new Error('expected path');
      const first = current.contours[0];
      if (first === undefined) throw new Error('expected first contour');
      expect(current.points).toBe(first.points);
      expect(current.closed).toBe(first.closed);
      expect(Object.getOwnPropertyDescriptor(current, 'points')?.enumerable).toBe(false);
      expect(Object.getOwnPropertyDescriptor(current, 'points')?.set).toBeUndefined();
    };

    assertMirror();
    store.setPathPoints(path.id, [{ x: 0, y: 0 }, { x: 80, y: 40 }]);
    assertMirror();
    store.setPathClosed(path.id, true);
    assertMirror();
    store.setSize(path.id, { width: 160, height: 80 });
    assertMirror();
  });

  it('scales path points and handles when the generic resize changes its box', () => {
    const store = new DocumentStore({ document: createDocument() });
    const path = store.add(
      createPath({
        points: [{ x: 0, y: 0, handleOut: { x: 20, y: 0 } }, { x: 100, y: 100 }],
        size: { width: 100, height: 100 },
      }),
      store.rootId,
    );
    store.setSize(path.id, { width: 200, height: 50 });

    const resized = store.require(path.id);
    if (resized.type !== 'path') throw new Error('expected path');
    expect(resized.points).toEqual([
      { x: 0, y: 0, handleOut: { x: 40, y: 0 } },
      { x: 200, y: 50 },
    ]);
    expect(store.undo()).toBe(true);
    const undone = store.require(path.id);
    expect(undone.type === 'path' ? undone.size : null).toEqual({ width: 100, height: 100 });
  });
});
