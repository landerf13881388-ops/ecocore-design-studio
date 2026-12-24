import { describe, expect, it } from 'vitest';
import { DocumentStore } from '../document/store';
import { createEllipse, createFrame, createPath, createRect } from '../scene/factory';
import { hitPath } from '../scene/path';
import { runDestructiveBoolean } from './adapter';

describe('destructive Boolean adapter', () => {
  it('unions sibling rectangles into one PathNode replacement plan', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'a', size: { width: 100, height: 80 }, position: { x: 0, y: 0 } }), store.rootId);
    store.add(createRect({ id: 'b', size: { width: 100, height: 80 }, position: { x: 50, y: 0 } }), store.rootId);

    const plan = runDestructiveBoolean({
      nodes: store.nodes,
      sourceIds: ['a', 'b'],
      operation: 'union',
      outputId: 'union-result',
    });

    expect(plan.removeIds).toEqual(['a', 'b']);
    expect(plan.parentId).toBe(store.rootId);
    expect(plan.output?.type).toBe('path');
    expect(plan.output?.id).toBe('union-result');
    expect(plan.output?.position).toEqual({ x: 0, y: 0 });
    expect(plan.output?.size.width).toBeCloseTo(150, 8);
    expect(plan.output?.size.height).toBeCloseTo(80, 8);
    expect(plan.output?.contours).toHaveLength(1);
    expect(plan.output?.points).toBe(plan.output?.contours[0]?.points);
  });

  it('subtracts a centered rectangle as a nonzero-winding hole', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'outer', size: { width: 100, height: 100 } }), store.rootId);
    store.add(
      createRect({ id: 'inner', size: { width: 40, height: 40 }, position: { x: 30, y: 30 } }),
      store.rootId,
    );

    const output = runDestructiveBoolean({
      nodes: store.nodes,
      sourceIds: ['outer', 'inner'],
      operation: 'subtract',
    }).output;
    if (output === null) throw new Error('expected a difference path');

    expect(output.contours).toHaveLength(2);
    expect(hitPath(output, { x: 10, y: 10 })).toBe(true);
    expect(hitPath(output, { x: 50, y: 50 })).toBe(false);
  });

  it('intersects an ellipse and a rectangle and emits flattened PathNode geometry', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'rect', size: { width: 100, height: 100 } }), store.rootId);
    store.add(
      createEllipse({ id: 'ellipse', size: { width: 100, height: 100 }, position: { x: 25, y: 0 } }),
      store.rootId,
    );

    const output = runDestructiveBoolean({
      nodes: store.nodes,
      sourceIds: ['rect', 'ellipse'],
      operation: 'intersect',
      tolerance: 0.25,
    }).output;
    if (output === null) throw new Error('expected an intersection path');

    expect(output.type).toBe('path');
    expect(output.position.x).toBeCloseTo(25, 5);
    expect(output.position.y).toBeCloseTo(0, 5);
    expect(output.size.width).toBeCloseTo(75, 5);
    expect(output.contours[0]?.points.length).toBeGreaterThan(8);
    expect(output.contours[0]?.points.every((point) => point.handleIn === undefined && point.handleOut === undefined)).toBe(
      true,
    );
  });

  it('computes in the common parent space even when that parent is rotated', () => {
    const store = new DocumentStore();
    store.add(
      createFrame({ id: 'frame', position: { x: 200, y: 100 }, rotation: Math.PI / 4, size: { width: 300, height: 300 } }),
      store.rootId,
    );
    store.add(createRect({ id: 'a', size: { width: 100, height: 100 }, position: { x: 0, y: 0 } }), 'frame');
    store.add(createRect({ id: 'b', size: { width: 100, height: 100 }, position: { x: 50, y: 0 } }), 'frame');

    const output = runDestructiveBoolean({
      nodes: store.nodes,
      sourceIds: ['a', 'b'],
      operation: 'union',
    }).output;
    if (output === null) throw new Error('expected a union path');

    expect(output.parent).toBe('frame');
    expect(output.position.x).toBeCloseTo(0, 8);
    expect(output.position.y).toBeCloseTo(0, 8);
    expect(output.size.width).toBeCloseTo(150, 8);
    expect(output.size.height).toBeCloseTo(100, 8);
  });

  it('rejects unsupported topology instead of treating an open stroke as fill geometry', () => {
    const store = new DocumentStore();
    store.add(createPath({ id: 'open', closed: false }), store.rootId);
    store.add(createRect({ id: 'rect' }), store.rootId);

    expect(() =>
      runDestructiveBoolean({
        nodes: store.nodes,
        sourceIds: ['open', 'rect'],
        operation: 'union',
      }),
    ).toThrow(/closed/);
  });

  it('supports cross-parent Boolean operands and places output in the first operand parent', () => {
    const store = new DocumentStore();
    store.add(
      createFrame({ id: 'frame', position: { x: 20, y: 10 }, size: { width: 200, height: 200 } }),
      store.rootId,
    );
    store.add(createRect({ id: 'nested', position: { x: 0, y: 0 }, size: { width: 100, height: 100 } }), 'frame');
    store.add(
      createRect({ id: 'root-shape', position: { x: 70, y: 10 }, size: { width: 100, height: 100 } }),
      store.rootId,
    );

    const plan = runDestructiveBoolean({
      nodes: store.nodes,
      sourceIds: ['nested', 'root-shape'],
      operation: 'union',
    });
    expect(plan.parentId).toBe('frame');
    expect(plan.output?.size.width).toBeCloseTo(150, 6);
    expect(plan.output?.size.height).toBeCloseTo(100, 6);
  });

  it('excludes overlapping regions via XOR while keeping outer areas filled', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'a', position: { x: 0, y: 0 }, size: { width: 100, height: 100 } }), store.rootId);
    store.add(createRect({ id: 'b', position: { x: 40, y: 0 }, size: { width: 100, height: 100 } }), store.rootId);

    const output = runDestructiveBoolean({
      nodes: store.nodes,
      sourceIds: ['a', 'b'],
      operation: 'exclude',
    }).output;
    if (output === null) throw new Error('expected an exclude path');

    expect(hitPath(output, { x: 15, y: 50 })).toBe(true);
    expect(hitPath(output, { x: 125, y: 50 })).toBe(true);
    expect(hitPath(output, { x: 70, y: 50 })).toBe(false);
  });
});
