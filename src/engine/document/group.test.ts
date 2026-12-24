import { beforeEach, describe, expect, it } from 'vitest';
import { matrixEquals } from '../math/matrix';
import { createFrame, createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import { worldMatrix } from '../scene/scene';
import { DocumentStore } from './store';
import { groupSelection, ungroupSelection } from './group';

let store: DocumentStore;

beforeEach(() => {
  resetIdCounter(0);
  store = new DocumentStore();
});

describe('group and ungroup', () => {
  it('groups same-parent roots and keeps one undo entry', () => {
    store.add(createRect({ id: 'a', position: { x: 40, y: 50 }, rotation: 0.2 }), store.rootId);
    store.add(createRect({ id: 'b', position: { x: 240, y: 180 }, rotation: -0.15 }), store.rootId);
    const beforeA = worldMatrix(store.nodes, 'a');
    const beforeB = worldMatrix(store.nodes, 'b');
    const depthBefore = store.getHistory().depth;
    let groupId: string | null = null;

    store.transact('Group', () => {
      groupId = groupSelection(store, ['a', 'b']);
    });

    expect(groupId).not.toBeNull();
    if (groupId === null) return;
    expect(store.require(groupId).type).toBe('group');
    expect(store.require(groupId).children).toEqual(['a', 'b']);
    expect(store.require('a').parent).toBe(groupId);
    expect(store.require('b').parent).toBe(groupId);
    expect(matrixEquals(worldMatrix(store.nodes, 'a'), beforeA)).toBe(true);
    expect(matrixEquals(worldMatrix(store.nodes, 'b'), beforeB)).toBe(true);
    expect(store.getHistory().depth).toBe(depthBefore + 1);

    expect(store.undo()).toBe(true);
    expect(store.getNode(groupId)).toBeUndefined();
    expect(store.require('a').parent).toBe(store.rootId);
    expect(store.require('b').parent).toBe(store.rootId);
  });

  it('groups roots from different parents at their nearest common parent', () => {
    store.add(
      createFrame({ id: 'frame-a', position: { x: 80, y: 50 }, rotation: 0.12 }),
      store.rootId,
    );
    store.add(
      createFrame({ id: 'frame-b', position: { x: 520, y: 90 }, rotation: -0.2 }),
      store.rootId,
    );
    store.add(createRect({ id: 'a', position: { x: 30, y: 40 }, rotation: 0.3 }), 'frame-a');
    store.add(createRect({ id: 'b', position: { x: 70, y: 20 }, rotation: -0.25 }), 'frame-b');
    const beforeA = worldMatrix(store.nodes, 'a');
    const beforeB = worldMatrix(store.nodes, 'b');

    let groupId: string | null = null;
    store.transact('Group', () => {
      groupId = groupSelection(store, ['a', 'b']);
    });

    expect(groupId).not.toBeNull();
    if (groupId === null) return;
    expect(store.require(groupId).parent).toBe(store.rootId);
    expect(store.require('a').parent).toBe(groupId);
    expect(store.require('b').parent).toBe(groupId);
    expect(store.require('frame-a').children).toEqual([]);
    expect(store.require('frame-b').children).toEqual([]);
    expect(matrixEquals(worldMatrix(store.nodes, 'a'), beforeA)).toBe(true);
    expect(matrixEquals(worldMatrix(store.nodes, 'b'), beforeB)).toBe(true);
  });

  it('ungroups while preserving world transforms and sibling order', () => {
    store.add(createRect({ id: 'a', position: { x: 40, y: 50 }, rotation: 0.2 }), store.rootId);
    store.add(createRect({ id: 'b', position: { x: 240, y: 180 }, rotation: -0.15 }), store.rootId);
    let groupId: string | null = null;
    store.transact('Group', () => {
      groupId = groupSelection(store, ['a', 'b']);
    });
    if (groupId === null) return;
    const beforeA = worldMatrix(store.nodes, 'a');
    const beforeB = worldMatrix(store.nodes, 'b');

    let released: string[] = [];
    store.transact('Ungroup', () => {
      released = ungroupSelection(store, [groupId as string]);
    });

    expect(released).toEqual(['a', 'b']);
    expect(store.getNode(groupId)).toBeUndefined();
    expect(store.require(store.rootId).children).toEqual(['a', 'b']);
    expect(store.require('a').parent).toBe(store.rootId);
    expect(store.require('b').parent).toBe(store.rootId);
    expect(matrixEquals(worldMatrix(store.nodes, 'a'), beforeA)).toBe(true);
    expect(matrixEquals(worldMatrix(store.nodes, 'b'), beforeB)).toBe(true);
  });

  it('deduplicates a parent plus its selected child', () => {
    store.add(createFrame({ id: 'frame' }), store.rootId);
    store.add(createRect({ id: 'child' }), 'frame');
    let groupId: string | null = null;
    store.add(createRect({ id: 'other' }), store.rootId);
    store.transact('Group', () => {
      groupId = groupSelection(store, ['frame', 'child', 'other']);
    });

    expect(groupId).not.toBeNull();
    if (groupId === null) return;
    expect(store.require(groupId).children).toEqual(['frame', 'other']);
    expect(store.require('frame').children).toEqual(['child']);
  });
});
