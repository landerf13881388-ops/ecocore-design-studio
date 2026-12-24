import { describe, expect, it } from 'vitest';
import { DocumentStore } from './store';
import { duplicateRoots } from './duplicate';
import { createFrame, createRect } from '../scene/factory';
import { resetIdCounter, type NodeId } from '../scene/ids';

function addInstanceBoard(store: DocumentStore): NodeId {
  store.add(createFrame({ id: 'instance-board', isArtboard: true }), store.rootId);
  return 'instance-board';
}

describe('component definitions', () => {
  it('registers a source node and keeps creation in one undo entry', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    store.add(createRect({ id: 'card', name: 'Card' }), store.rootId);

    const definition = store.createComponent('card');
    expect(definition).toEqual({
      id: 'component3',
      name: 'Card',
      rootId: 'card',
      structureVersion: 0,
    });
    expect(store.getComponentForRoot('card')).toEqual(definition);
    expect(store.getHistory().depth).toBe(2);
    expect(store.undoLabel).toBe('Create component');

    expect(store.undo()).toBe(true);
    expect(store.getComponentForRoot('card')).toBeUndefined();
    expect(store.getNode('card')).toBeDefined();
    expect(store.redo()).toBe(true);
    expect(store.getComponentForRoot('card')).toEqual(definition);
  });

  it('cleans the definition with the source and restores both on undo', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    store.add(createRect({ id: 'card' }), store.rootId);
    const definition = store.createComponent('card', 'Reusable card');

    store.remove('card', 'Delete card');
    expect(store.getNode('card')).toBeUndefined();
    expect(store.getComponent(definition.id)).toBeUndefined();
    expect(store.undoLabel).toBe('Delete card');

    expect(store.undo()).toBe(true);
    expect(store.getNode('card')).toBeDefined();
    expect(store.getComponent(definition.id)).toEqual(definition);
    expect(store.redo()).toBe(true);
    expect(store.getNode('card')).toBeUndefined();
    expect(store.getComponent(definition.id)).toBeUndefined();
  });

  it('gives a duplicated instance a fresh identity while preserving its source link', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    store.add(createRect({ id: 'card', name: 'Card' }), store.rootId);
    const definition = store.createComponent('card');
    const instanceParent = addInstanceBoard(store);
    const instanceId = store.createInstance(definition.id, instanceParent, { x: 200, y: 0 });
    let copies: NodeId[] = [];
    store.transact('Duplicate', () => {
      copies = duplicateRoots(store, [instanceId], { x: 16, y: 16 });
    });
    const copy = store.require(copies[0] as NodeId);
    expect(copy.instanceOf).toBe(definition.id);
    expect(copy.instanceId).not.toBe(store.require(instanceId).instanceId);
    expect(copy.instanceSourceId).toBe('card');
    expect(store.getInstanceRootId(copy.id)).toBe(copy.id);
  });

  it('tracks source topology revisions and stamps new instances with the current revision', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    const source = store.add(createFrame({ id: 'source' }), store.rootId);
    store.add(createRect({ id: 'child-a' }), source.id);
    const definition = store.createComponent(source.id);
    const instanceParent = addInstanceBoard(store);
    const firstInstanceId = store.createInstance(definition.id, instanceParent);
    const firstInstance = store.require(firstInstanceId);

    expect(store.getComponent(definition.id)?.structureVersion).toBe(0);
    expect(firstInstance.instanceStructureVersion).toBe(0);
    expect(firstInstance.instanceStructuralOverride).toBe(false);

    store.add(createRect({ id: 'child-b' }), source.id);
    expect(store.getComponent(definition.id)?.structureVersion).toBe(1);
    expect(store.require(firstInstanceId).instanceStructureVersion).toBe(0);

    const secondInstanceId = store.createInstance(definition.id, instanceParent);
    expect(store.require(secondInstanceId).instanceStructureVersion).toBe(1);
  });

  it('increments topology revisions for reorder/remove and flags local instance structure edits', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    const source = store.add(createFrame({ id: 'source' }), store.rootId);
    store.add(createRect({ id: 'child-a' }), source.id);
    store.add(createRect({ id: 'child-b' }), source.id);
    const definition = store.createComponent(source.id);
    const instanceParent = addInstanceBoard(store);
    const instanceId = store.createInstance(definition.id, instanceParent);

    store.reorder('child-b', 0);
    expect(store.getComponent(definition.id)?.structureVersion).toBe(1);
    store.remove('child-a');
    expect(store.getComponent(definition.id)?.structureVersion).toBe(2);

    store.add(createRect({ id: 'local-child' }), instanceId);
    expect(store.require(instanceId).instanceStructuralOverride).toBe(true);
    expect(store.getComponent(definition.id)?.structureVersion).toBe(2);
  });

  it('keeps the definition name in sync when the source uses its layer name', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    store.add(createRect({ id: 'card', name: 'Card' }), store.rootId);
    store.createComponent('card');

    store.setName('card', 'Pricing card', 'Rename layer');
    expect(store.getComponentForRoot('card')?.name).toBe('Pricing card');
    expect(store.undoLabel).toBe('Rename layer');
    store.undo();
    expect(store.getComponentForRoot('card')?.name).toBe('Card');
  });

  it('propagates source edge-resize position deltas while preserving instance placement offsets', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    store.add(
      createFrame({
        id: 'source',
        position: { x: 20, y: 30 },
        size: { width: 200, height: 100 },
      }),
      store.rootId,
    );
    const definition = store.createComponent('source');
    const instanceParent = addInstanceBoard(store);
    const instanceId = store.createInstance(definition.id, instanceParent, { x: 300, y: 120 });
    const before = store.require(instanceId);

    // Simulate dragging the source's top edge downward by 10: the source
    // position moves down and its height shrinks, so the bottom edge stays put.
    store.update(
      'source',
      {
        position: { x: 20, y: 40 },
        size: { width: 200, height: 90 },
      },
      'Resize source',
    );
    const inherited = store.require(instanceId);
    expect(inherited.position).toEqual({ x: before.position.x, y: before.position.y + 10 });
    expect(inherited.size).toEqual({ width: 200, height: 90 });

    // A user-moved instance owns a position override; future source movement
    // must not move its placement, while the unoverridden size still follows.
    store.setPosition(instanceId, { x: 500, y: 260 }, 'Move instance');
    store.update(
      'source',
      { position: { x: 20, y: 50 }, size: { width: 200, height: 80 } },
      'Resize source again',
    );
    const overridden = store.require(instanceId);
    expect(overridden.position).toEqual({ x: 500, y: 260 });
    expect(overridden.size).toEqual({ width: 200, height: 80 });

    expect(store.undoLabel).toBe('Resize source again');
    expect(store.undo()).toBe(true);
    expect(store.require(instanceId).size).toEqual({ width: 200, height: 90 });
    expect(store.require(instanceId).position).toEqual({ x: 500, y: 260 });
  });

  it('keeps every source resize edge direction when UI sends position and size separately', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    store.add(
      createFrame({
        id: 'source',
        position: { x: 100, y: 100 },
        size: { width: 200, height: 120 },
      }),
      store.rootId,
    );
    const definition = store.createComponent('source');
    const instanceParent = addInstanceBoard(store);
    const instanceId = store.createInstance(definition.id, instanceParent, { x: 500, y: 300 });

    const cases = [
      {
        label: 'top',
        position: { x: 100, y: 120 },
        size: { width: 200, height: 100 },
        expected: { position: { x: 500, y: 320 }, size: { width: 200, height: 100 } },
      },
      {
        label: 'bottom',
        position: { x: 100, y: 120 },
        size: { width: 200, height: 80 },
        expected: { position: { x: 500, y: 320 }, size: { width: 200, height: 80 } },
      },
      {
        label: 'left',
        position: { x: 125, y: 120 },
        size: { width: 175, height: 80 },
        expected: { position: { x: 525, y: 320 }, size: { width: 175, height: 80 } },
      },
      {
        label: 'right',
        position: { x: 125, y: 120 },
        size: { width: 150, height: 80 },
        expected: { position: { x: 525, y: 320 }, size: { width: 150, height: 80 } },
      },
    ] as const;

    for (const item of cases) {
      store.update('source', { position: item.position }, `Resize source ${item.label} position`);
      store.update('source', { size: item.size }, `Resize source ${item.label} size`);
      const instance = store.require(instanceId);
      expect(instance.position, item.label).toEqual(item.expected.position);
      expect(instance.size, item.label).toEqual(item.expected.size);
    }

    store.setPosition(instanceId, { x: 900, y: 700 }, 'Move instance');
    store.update('source', { position: { x: 160, y: 140 } }, 'Resize overridden source position');
    store.update('source', { size: { width: 140, height: 60 } }, 'Resize overridden source size');
    expect(store.require(instanceId).position).toEqual({ x: 900, y: 700 });
    expect(store.require(instanceId).size).toEqual({ width: 140, height: 60 });
  });

  it('creates a linked instance and propagates source edits until an override is set', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    const source = store.add(
      createFrame({ id: 'source', name: 'Card', size: { width: 200, height: 100 } }),
      store.rootId,
    );
    store.add(createRect({ id: 'source-child', name: 'Title' }), source.id);
    const definition = store.createComponent(source.id);
    const instanceParent = addInstanceBoard(store);
    const instanceId = store.createInstance(definition.id, instanceParent, { x: 300, y: 0 });
    const instance = store.require(instanceId);
    const instanceChild = Object.values(store.nodes).find(
      (node) => node.instanceId === instance.instanceId && node.instanceSourceId === 'source-child',
    );
    if (instanceChild === undefined) throw new Error('instance child not found');
    expect(instance.instanceOf).toBe(definition.id);
    expect(instance.instanceSourceId).toBe('source');
    expect(instanceChild.parent).toBe(instance.id);

    store.update('source-child', { fills: [{ type: 'solid', color: '#FF0000', opacity: 1 }] });
    const propagated = store.require(instanceChild.id).fills[0];
    expect(propagated?.type === 'solid' && propagated.color).toBe('#FF0000');

    store.setName(instanceId, 'Local card');
    store.setName('source', 'Updated card');
    expect(store.require(instanceId).name).toBe('Local card');
    expect(store.getInstanceOverrideCount(instanceId)).toBe(1);

    store.resetInstanceOverrides(instanceId);
    expect(store.require(instanceId).name).toBe('Updated card');
    expect(store.getInstanceOverrideCount(instanceId)).toBe(0);
  });
});
