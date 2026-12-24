import { beforeEach, describe, expect, it } from 'vitest';
import { matrixEquals } from '../math/matrix';
import { createFrame, createRect } from '../scene/factory';
import { resetIdCounter, type NodeId } from '../scene/ids';
import { worldMatrix } from '../scene/scene';
import { duplicateRoots } from './duplicate';
import { DocumentStore } from './store';

beforeEach(() => {
  resetIdCounter(0);
});

function seed(): { store: DocumentStore; componentId: string; instanceId: NodeId } {
  const store = new DocumentStore();
  const source = store.add(createFrame({ id: 'source' }), store.rootId);
  store.add(createRect({ id: 'source-a' }), source.id);
  store.add(createRect({ id: 'source-b' }), source.id);
  const component = store.createComponent(source.id);
  store.add(createFrame({ id: 'instance-board', isArtboard: true }), store.rootId);
  const instanceId = store.createInstance(component.id, 'instance-board');
  return { store, componentId: component.id, instanceId };
}

describe('instance structure comparator', () => {
  it('reports in-sync and ignores property-only edits', () => {
    const { store, instanceId } = seed();
    const before = store.getInstanceStructureStatus(instanceId);

    expect(before?.status).toBe('in-sync');
    expect(before?.reasons).toEqual([]);

    store.setName('source', 'Updated source');
    const after = store.getInstanceStructureStatus(instanceId);
    expect(after?.status).toBe('in-sync');
    expect(after?.reasons).toEqual([]);
    expect(after).not.toBe(before);
  });

  it('detects source add, missing clone and orphan clone topology changes', () => {
    const { store, instanceId } = seed();
    const before = store.getInstanceStructureStatus(instanceId);
    store.add(createRect({ id: 'source-c' }), 'source');
    const afterAdd = store.getInstanceStructureStatus(instanceId);

    expect(before?.status).toBe('in-sync');
    expect(afterAdd?.status).toBe('out-of-sync');
    expect(afterAdd?.reasons).toEqual(expect.arrayContaining(['source-changed', 'missing-clone']));

    store.remove('source-a');
    const afterRemove = store.getInstanceStructureStatus(instanceId);
    expect(afterRemove?.reasons).toEqual(expect.arrayContaining(['orphan-clone']));

    const childToRemove = store.require(instanceId).children[0];
    if (childToRemove === undefined) throw new Error('expected an instance child');
    store.remove(childToRemove);
    const afterLocalRemove = store.getInstanceStructureStatus(instanceId);
    expect(afterLocalRemove?.reasons).toEqual(expect.arrayContaining(['missing-clone']));
  });

  it('detects source reorder without treating it as a property override', () => {
    const { store, instanceId } = seed();
    store.reorder('source-b', 0);

    const status = store.getInstanceStructureStatus(instanceId);
    expect(status?.status).toBe('out-of-sync');
    expect(status?.reasons).toEqual(expect.arrayContaining(['source-changed', 'order-mismatch']));
    expect(status?.reasons).not.toContain('local-structural-override');
  });

  it('marks direct instance topology edits as local structural overrides', () => {
    const { store, instanceId } = seed();
    store.add(createRect({ id: 'local-child' }), instanceId);

    const status = store.getInstanceStructureStatus(instanceId);
    expect(status?.status).toBe('out-of-sync');
    expect(status?.reasons).toContain('local-structural-override');
  });

  it('invalidates the snapshot cache after duplicate, load and undo', () => {
    const { store, instanceId } = seed();
    const before = store.getInstanceStructureStatus(instanceId);
    const serialized = store.serialize();

    store.transact('Duplicate', () => {
      duplicateRoots(store, [instanceId], { x: 16, y: 16 });
    });
    const afterDuplicate = store.getInstanceStructureStatus(instanceId);
    expect(afterDuplicate?.status).toBe('in-sync');
    expect(afterDuplicate).not.toBe(before);

    store.loadSerialized(serialized);
    const afterLoad = store.getInstanceStructureStatus(instanceId);
    expect(afterLoad?.status).toBe('in-sync');
    expect(afterLoad).not.toBe(afterDuplicate);

    store.add(createRect({ id: 'source-c' }), 'source');
    const afterSourceChange = store.getInstanceStructureStatus(instanceId);
    expect(afterSourceChange?.status).toBe('out-of-sync');

    expect(store.undo()).toBe(true);
    const afterUndo = store.getInstanceStructureStatus(instanceId);
    expect(afterUndo?.status).toBe('in-sync');
    expect(afterUndo).not.toBe(afterSourceChange);
  });

  it('syncs source add and updates the instance revision in one undoable action', () => {
    const { store, componentId, instanceId } = seed();
    store.add(createRect({ id: 'source-c' }), 'source');
    expect(store.getInstanceStructureStatus(instanceId)?.status).toBe('out-of-sync');

    const result = store.syncInstanceStructure(instanceId, 'remove-source-match');

    expect(result.applied).toBe(true);
    expect(result.after?.status).toBe('in-sync');
    expect(store.require(instanceId).instanceStructureVersion).toBe(
      store.getComponent(componentId)?.structureVersion,
    );
    expect(store.require(instanceId).children).toHaveLength(3);
    expect(store.undo()).toBe(true);
    expect(store.getInstanceStructureStatus(instanceId)?.status).toBe('out-of-sync');
    expect(store.redo()).toBe(true);
    expect(store.getInstanceStructureStatus(instanceId)?.status).toBe('in-sync');
  });

  it('defaults to cancel and requires an explicit policy for destructive sync', () => {
    const { store, instanceId } = seed();
    store.add(createRect({ id: 'source-c' }), 'source');
    const before = store.getInstanceStructureStatus(instanceId);

    const result = store.syncInstanceStructure(instanceId);

    expect(result.applied).toBe(false);
    expect(result.policy).toBe('cancel');
    expect(result.after).toBe(before);
    expect(store.require(instanceId).children).toHaveLength(2);
  });

  it('destructive sync removes local structural children only with explicit policy', () => {
    const { store, instanceId } = seed();
    store.add(createRect({ id: 'local-child' }), instanceId);
    expect(store.require(instanceId).instanceStructuralOverride).toBe(true);

    const result = store.syncInstanceStructure(instanceId, 'remove-source-match');

    expect(result.applied).toBe(true);
    expect(store.getNode('local-child')).toBeUndefined();
    expect(result.after?.status).toBe('in-sync');
  });

  it('offers keep-local for an overridden source node that was removed', () => {
    const { store, instanceId } = seed();
    const removedClone = store.require(instanceId).children[0];
    if (removedClone === undefined) throw new Error('expected an instance child');
    store.setName(removedClone, 'Local body');
    store.remove('source-a');

    const result = store.syncInstanceStructure(instanceId, 'keep-local');
    const localClone = store.getNode(removedClone);

    expect(result.applied).toBe(true);
    expect(result.conflicts.some((conflict) => conflict.type === 'removed-overridden-node')).toBe(true);
    expect(localClone?.instanceId).toBeUndefined();
    expect(store.require(instanceId).instanceStructuralOverride).toBe(true);
    expect(result.discardedOverrideKeys).toEqual([]);
  });

  it('removes overridden stale clones only with explicit destructive policy', () => {
    const { store, instanceId } = seed();
    const removedClone = store.require(instanceId).children[0];
    if (removedClone === undefined) throw new Error('expected an instance child');
    store.setName(removedClone, 'Local body');
    store.remove('source-a');

    const result = store.syncInstanceStructure(instanceId, 'remove-source-match');

    expect(result.applied).toBe(true);
    expect(result.discardedOverrideKeys).toContain('name');
    expect(store.getNode(removedClone)).toBeUndefined();
    expect(result.after?.status).toBe('in-sync');
  });

  it('preserves world appearance for a position override across source reparent', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    const source = store.add(createFrame({ id: 'source', position: { x: 20, y: 10 } }), store.rootId);
    const slotA = store.add(createFrame({ id: 'slot-a', position: { x: 30, y: 20 } }), source.id);
    store.add(createFrame({ id: 'slot-b', position: { x: 300, y: 40 } }), source.id);
    const item = store.add(createRect({ id: 'item', position: { x: 12, y: 18 } }), slotA.id);
    const component = store.createComponent(source.id);
    store.add(createFrame({ id: 'instance-board', isArtboard: true }), store.rootId);
    const instanceId = store.createInstance(component.id, 'instance-board', { x: 500, y: 80 });
    const instanceSlotA = store.require(instanceId).children[0];
    if (instanceSlotA === undefined) throw new Error('expected slot A clone');
    const instanceItem = store.require(instanceSlotA).children[0];
    if (instanceItem === undefined) throw new Error('expected item clone');
    store.setPosition(instanceItem, { x: 64, y: 32 });
    const beforeWorld = worldMatrix(store.nodes, instanceItem);

    store.move(item.id, 'slot-b');
    const result = store.syncInstanceStructure(instanceId, 'remove-source-match');

    expect(result.after?.status).toBe('in-sync');
    expect(matrixEquals(beforeWorld, worldMatrix(store.nodes, instanceItem))).toBe(true);
  });

  it('returns no structure status for a main node', () => {
    const { store } = seed();
    expect(store.getInstanceStructureStatus('source')).toBeUndefined();
  });
});
