import { beforeEach, describe, expect, it } from 'vitest';
import { applyToPoint, matrixEquals } from '../math/matrix';
import { createFrame, createGroup, createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import { worldMatrix, type NodeMap } from '../scene/scene';
import { DocumentStore } from './store';
import { groupSelection } from './group';
import {
  collectAffectedGroups,
  computeGroupBoundsWrite,
  groupContentLocalBounds,
} from './group-bounds';

function sceneWithFactoryBoxGroup(): NodeMap {
  const group = {
    ...createGroup({ id: 'g', parent: 'root' }),
    children: ['a', 'b'],
  };
  const root = {
    ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
    children: ['g'],
  };
  const a = { ...createRect({ id: 'a', position: { x: 100, y: 60 }, size: { width: 80, height: 40 } }), parent: 'g' };
  const b = { ...createRect({ id: 'b', position: { x: 240, y: 150 }, size: { width: 60, height: 50 } }), parent: 'g' };
  return { root, g: group, a, b } as unknown as NodeMap;
}

describe('group bounds', () => {
  beforeEach(() => {
    resetIdCounter(0);
  });

  it('derives a tight box from visible content and compensates children', () => {
    const nodes = sceneWithFactoryBoxGroup();
    // The factory box (100x100 at 0,0) covers none of the content.
    const write = computeGroupBoundsWrite(nodes, 'g');
    expect(write).not.toBeNull();
    if (write === null) return;
    // Content: union of (100,60,80,40) and (240,150,60,50).
    expect(write.position).toEqual({ x: 100, y: 60 });
    expect(write.size).toEqual({ width: 200, height: 140 });
    // Children shift back by the content minimum so their world position
    // stays put: a moves from (100,60) to (0,0) in the new local space.
    expect(write.childPositions.get('a')).toEqual({ x: 0, y: 0 });
    expect(write.childPositions.get('b')).toEqual({ x: 140, y: 90 });
  });

  it('keeps every child world matrix stable across the rewrite', () => {
    const nodes = sceneWithFactoryBoxGroup();
    const beforeA = worldMatrix(nodes, 'a');
    const beforeB = worldMatrix(nodes, 'b');
    const write = computeGroupBoundsWrite(nodes, 'g');
    if (write === null) throw new Error('expected a rewrite');
    const next: NodeMap = {
      ...nodes,
      g: { ...nodes.g, position: write.position, size: write.size },
      a: { ...nodes.a, position: write.childPositions.get('a')! },
      b: { ...nodes.b, position: write.childPositions.get('b')! },
    } as NodeMap;
    expect(matrixEquals(worldMatrix(next, 'a'), beforeA)).toBe(true);
    expect(matrixEquals(worldMatrix(next, 'b'), beforeB)).toBe(true);
  });

  it('keeps the rewrite exact for a rotated group', () => {
    const group = {
      ...createGroup({ id: 'g', parent: 'root', rotation: 0.7 }),
      children: ['a', 'b'],
    };
    const root = {
      ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
      children: ['g'],
    };
    const a = { ...createRect({ id: 'a', position: { x: 100, y: 60 } }), parent: 'g' };
    const b = { ...createRect({ id: 'b', position: { x: 240, y: 150 }, rotation: -0.3 }), parent: 'g' };
    const nodes = { root, g: group, a, b } as unknown as NodeMap;
    const beforeA = worldMatrix(nodes, 'a');
    const beforeB = worldMatrix(nodes, 'b');
    const write = computeGroupBoundsWrite(nodes, 'g');
    if (write === null) throw new Error('expected a rewrite');
    const next: NodeMap = {
      ...nodes,
      g: { ...nodes.g, position: write.position, size: write.size },
      a: { ...nodes.a, position: write.childPositions.get('a')! },
      b: { ...nodes.b, position: write.childPositions.get('b')! },
    } as NodeMap;
    expect(matrixEquals(worldMatrix(next, 'a'), beforeA)).toBe(true);
    expect(matrixEquals(worldMatrix(next, 'b'), beforeB)).toBe(true);
  });

  it('returns null when the box already hugs the content', () => {
    const group = {
      ...createGroup({ id: 'g', parent: 'root' }),
      children: ['a'],
      position: { x: 0, y: 0 },
      size: { width: 80, height: 40 },
    };
    const root = {
      ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
      children: ['g'],
    };
    const a = { ...createRect({ id: 'a', position: { x: 0, y: 0 }, size: { width: 80, height: 40 } }), parent: 'g' };
    const nodes = { root, g: group, a } as unknown as NodeMap;
    expect(computeGroupBoundsWrite(nodes, 'g')).toBeNull();
  });

  it('ignores hidden children when deriving the box', () => {
    const group = { ...createGroup({ id: 'g', parent: 'root' }), children: ['a', 'b'] };
    const root = {
      ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
      children: ['g'],
    };
    const a = { ...createRect({ id: 'a', position: { x: 10, y: 10 } }), parent: 'g' };
    const b = {
      ...createRect({ id: 'b', position: { x: 300, y: 300 } }),
      parent: 'g',
      visible: false,
    };
    const nodes = { root, g: group, a, b } as unknown as NodeMap;
    expect(groupContentLocalBounds(nodes, 'g')).toEqual({ x: 10, y: 10, width: 100, height: 100 });
  });

  it('collects affected groups deepest first, including groups that lost a child', () => {
    const inner = { ...createGroup({ id: 'inner', parent: 'outer' }), children: ['a'] };
    const outer = { ...createGroup({ id: 'outer', parent: 'root' }), children: ['inner', 'b'] };
    const root = {
      ...createFrame({ id: 'root', size: { width: 800, height: 600 }, clipsContent: false }),
      children: ['outer'],
    };
    const a = { ...createRect({ id: 'a', position: { x: 5, y: 5 } }), parent: 'inner' };
    const b = { ...createRect({ id: 'b', position: { x: 200, y: 200 } }), parent: 'outer' };
    const nodes = { root, outer, inner, a, b } as unknown as NodeMap;
    // Moving the leaf touches both ancestors; the deeper one sorts first.
    expect(collectAffectedGroups(nodes, [{ id: 'a', parentId: 'inner' }])).toEqual([
      'inner',
      'outer',
    ]);
    // A removed leaf: the pre-removal parent seed still reaches both groups.
    expect(collectAffectedGroups(nodes, [{ id: 'a', parentId: 'inner' }])).toEqual([
      'inner',
      'outer',
    ]);
    // A group seed includes the group itself and its ancestors.
    expect(collectAffectedGroups(nodes, [{ id: 'inner', parentId: 'outer' }])).toEqual([
      'inner',
      'outer',
    ]);
  });
});

describe('group bounds in the store', () => {
  beforeEach(() => {
    resetIdCounter(0);
    // A fresh store heals a factory-box group the moment it loads.
  });

  it('normalizes factory boxes once at load time', () => {
    const store = new DocumentStore();
    const rootId = store.rootId;
    const group = { ...createGroup({ id: 'g', parent: rootId }), children: ['a', 'b'] };
    const root = { ...store.document.nodes[rootId]!, children: ['g'] };
    const a = { ...createRect({ id: 'a', position: { x: 100, y: 60 }, size: { width: 80, height: 40 } }), parent: 'g' };
    const b = { ...createRect({ id: 'b', position: { x: 240, y: 150 }, size: { width: 60, height: 50 } }), parent: 'g' };
    store.replaceDocument(
      { ...store.document, nodes: { [rootId]: root, g: group, a, b } } as typeof store.document,
      true,
    );
    expect(store.require('g').position).toEqual({ x: 100, y: 60 });
    expect(store.require('g').size).toEqual({ width: 200, height: 140 });
    expect(store.require('a').position).toEqual({ x: 0, y: 0 });
    // Children stay exactly where they were on screen.
    expect(applyToPoint(worldMatrix(store.nodes, 'a'), { x: 40, y: 20 })).toEqual({
      x: 140,
      y: 80,
    });
  });

  it('keeps the group box hugging content as children move, in one undo step', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'a', position: { x: 40, y: 50 } }), store.rootId);
    store.add(createRect({ id: 'b', position: { x: 240, y: 180 } }), store.rootId);
    let groupId: string | null = null;
    store.transact('Group', () => {
      groupId = groupSelection(store, ['a', 'b']);
    });
    if (groupId === null) throw new Error('expected a group');
    // Created hugging: content (40,50)-(300,230) plus the default 100x100
    // rect boxes.
    const box = store.require(groupId);
    expect(box.position).toEqual({ x: 40, y: 50 });
    expect(box.size).toEqual({ width: 300, height: 230 });

    const depthBefore = store.getHistory().depth;
    const worldBefore = worldMatrix(store.nodes, 'a');
    // b's top-left goes to (600,400); a was compensated to the local origin
    // at grouping time, so the union spans (0,0)-(700,500).
    store.setPosition('b', { x: 600, y: 400 }, 'Move');
    expect(store.require(groupId).size).toEqual({ width: 700, height: 500 });
    expect(matrixEquals(worldMatrix(store.nodes, 'a'), worldBefore)).toBe(true);
    expect(store.getHistory().depth).toBe(depthBefore + 1);
    expect(store.undo()).toBe(true);
    expect(store.require(groupId).size).toEqual({ width: 300, height: 230 });
    // Undo restores the compensated grouping state: b sits at (200,130) in
    // the group's local space, which is world (240,180).
    expect(store.require('b').position).toEqual({ x: 200, y: 130 });
    expect(applyToPoint(worldMatrix(store.nodes, 'b'), { x: 50, y: 50 })).toEqual({
      x: 290,
      y: 230,
    });
  });

  it('shrinks the box when a child is deleted', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'a', position: { x: 40, y: 50 } }), store.rootId);
    store.add(createRect({ id: 'b', position: { x: 240, y: 180 } }), store.rootId);
    let groupId: string | null = null;
    store.transact('Group', () => {
      groupId = groupSelection(store, ['a', 'b']);
    });
    if (groupId === null) throw new Error('expected a group');
    store.remove('b', 'Delete');
    expect(store.require(groupId).size).toEqual({ width: 100, height: 100 });
    expect(store.require('a').position).toEqual({ x: 0, y: 0 });
  });
});
