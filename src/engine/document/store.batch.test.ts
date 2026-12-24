import { beforeEach, describe, expect, it } from 'vitest';
import { createFrame, createRect } from '../scene/factory';
import { resetIdCounter, type NodeId } from '../scene/ids';
import { DocumentStore, type StoreChange } from './store';

let store: DocumentStore;

beforeEach(() => {
  resetIdCounter(0);
  store = new DocumentStore();
});

const root = () => store.rootId;

/** Subscribes and records every change until unsubscribe. */
function record(target: DocumentStore = store): { changes: StoreChange[]; unsubscribe: () => void } {
  const changes: StoreChange[] = [];
  const unsubscribe = target.subscribe((change) => changes.push(change));
  return { changes, unsubscribe };
}

/** Registers `sourceId` as a component and stamps one instance on a board. */
function makeInstance(target: DocumentStore, sourceId: string): NodeId {
  target.add(createFrame({ id: 'instance-board', isArtboard: true }), target.rootId);
  const definition = target.createComponent(sourceId);
  return target.createInstance(definition.id, 'instance-board', { x: 0, y: 0 });
}

describe('updateMany / setPositions (v44 batched writes)', () => {
  it('lands N position writes in ONE commit and ONE notification', () => {
    for (let index = 0; index < 5; index += 1) {
      store.add(createRect({ id: `r${index}` }), root());
    }
    const { changes, unsubscribe } = record();

    store.setPositions([
      ['r0', { x: 10, y: 0 }],
      ['r1', { x: 20, y: 0 }],
      ['r2', { x: 30, y: 0 }],
      ['r3', { x: 40, y: 0 }],
      ['r4', { x: 50, y: 0 }],
    ]);

    expect(changes).toHaveLength(1);
    expect(changes[0]?.affected).toHaveLength(5);
    expect(store.require('r0').position).toEqual({ x: 10, y: 0 });
    expect(store.require('r4').position).toEqual({ x: 50, y: 0 });
    unsubscribe();
  });

  it('folds a batched drag into ONE history entry that undoes all nodes together', () => {
    store.add(createRect({ id: 'a' }), root());
    store.add(createRect({ id: 'b' }), root());
    store.setPositions([
      ['a', { x: 5, y: 5 }],
      ['b', { x: 7, y: 9 }],
    ]);
    expect(store.canUndo).toBe(true);
    store.undo();
    expect(store.require('a').position).toEqual({ x: 0, y: 0 });
    expect(store.require('b').position).toEqual({ x: 0, y: 0 });
    store.redo();
    expect(store.require('a').position).toEqual({ x: 5, y: 5 });
    expect(store.require('b').position).toEqual({ x: 7, y: 9 });
  });

  it('joins an open gesture transaction instead of opening its own', () => {
    store.add(createRect({ id: 'a' }), root());
    store.beginTransaction('Move');
    store.setPositions([['a', { x: 3, y: 3 }]]);
    store.setPositions([['a', { x: 6, y: 6 }]]);
    store.commitTransaction();
    // One drag = one undo step back to the origin (the add entry sits below).
    expect(store.require('a').position).toEqual({ x: 6, y: 6 });
    store.undo();
    expect(store.require('a').position).toEqual({ x: 0, y: 0 });
    expect(store.undoLabel).toBe('Add');
  });

  it('skips no-op patches silently — an axis-locked drag writes only movers', () => {
    store.add(createRect({ id: 'a' }), root());
    store.add(createRect({ id: 'b' }), root());
    const { changes, unsubscribe } = record();

    store.setPositions([
      ['a', { x: 0, y: 0 }], // unchanged → skipped
      ['b', { x: 4, y: 0 }],
    ]);

    expect(changes).toHaveLength(1);
    expect(changes[0]?.affected).toEqual(['b']);
    unsubscribe();
  });

  it('skips the whole call when every patch is a no-op', () => {
    store.add(createRect({ id: 'a' }), root());
    const { changes, unsubscribe } = record();
    store.setPositions([['a', { x: 0, y: 0 }]]);
    expect(changes).toHaveLength(0);
    unsubscribe();
  });

  it('is atomic: one invalid patch rolls the whole batch back', () => {
    store.add(createRect({ id: 'a' }), root());
    store.add(createRect({ id: 'b' }), root());
    expect(() =>
      store.updateMany([
        { id: 'a', patch: { position: { x: 1, y: 1 } } },
        // NaN position must die in sanitization, not half-apply.
        { id: 'b', patch: { position: { x: Number.NaN, y: 0 } } },
      ]),
    ).toThrow();
    expect(store.require('a').position).toEqual({ x: 0, y: 0 });
    expect(store.require('b').position).toEqual({ x: 0, y: 0 });
  });

  it('throws for unknown ids and rolls back the batch', () => {
    store.add(createRect({ id: 'a' }), root());
    expect(() =>
      store.updateMany([
        { id: 'a', patch: { opacity: 0.5 } },
        { id: 'missing', patch: { opacity: 0.5 } },
      ]),
    ).toThrow();
    expect(store.require('a').opacity).toBe(1);
  });

  it('normalises corner radius exactly like the per-node path', () => {
    store.add(createRect({ id: 'a', size: { width: 40, height: 40 } }), root());
    store.updateMany([{ id: 'a', patch: { cornerRadius: 999 } }]);
    expect(store.require('a').cornerRadius).toBe(20);
  });

  it('keeps the instance-override bookkeeping of the per-node path', () => {
    store.add(createRect({ id: 'card' }), root());
    const inst = makeInstance(store, 'card');
    // Move the instance itself: position becomes a local override.
    store.updateMany([{ id: inst, patch: { position: { x: 33, y: 0 } } }]);
    expect(store.require(inst).position).toEqual({ x: 33, y: 0 });
    expect(store.require(inst).instanceOverrideKeys).toContain('position');
  });

  it('propagates a source resize through the index via the batched path', () => {
    store.add(createRect({ id: 'card', size: { width: 50, height: 50 } }), root());
    const inst = makeInstance(store, 'card');
    const { changes, unsubscribe } = record();

    store.updateMany([{ id: 'card', patch: { size: { width: 80, height: 50 } } }]);

    expect(store.require(inst).size).toEqual({ width: 80, height: 50 });
    expect(changes.length).toBeGreaterThanOrEqual(1);
    unsubscribe();
  });
});

describe('instance index maintenance (v44)', () => {
  it('propagates a source move to an instance created after construction', () => {
    store.add(createRect({ id: 'card' }), root());
    const inst = makeInstance(store, 'card');

    // The index must know this instance without a full rescan: moving the
    // source now reaches it through the delta-maintained index.
    store.setPosition('card', { x: 100, y: 100 });
    expect(store.require(inst).position).toEqual({ x: 100, y: 100 });
  });

  it('stops propagating after the instance is removed', () => {
    store.add(createRect({ id: 'card' }), root());
    const inst = makeInstance(store, 'card');
    store.remove(inst);

    store.setPosition('card', { x: 42, y: 0 });
    expect(store.require('card').position).toEqual({ x: 42, y: 0 });
  });

  it('survives undo/redo of instance creation and keeps propagating', () => {
    store.add(createRect({ id: 'card' }), root());
    const inst = makeInstance(store, 'card');

    expect(store.undo()).toBe(true); // undo create instance
    expect(store.redo()).toBe(true); // redo create instance — index must follow

    store.setPosition('card', { x: 7, y: 7 });
    expect(store.require(inst).position).toEqual({ x: 7, y: 7 });
  });

  it('keeps propagating after a document replace (index rebuilt)', () => {
    store.add(createRect({ id: 'card' }), root());
    const inst = makeInstance(store, 'card');

    const other = new DocumentStore();
    other.replaceDocument(structuredClone(store.document));

    other.setPosition('card', { x: 11, y: 0 });
    expect(other.require(inst).position).toEqual({ x: 11, y: 0 });
  });

  it('rolls an instance removal back into the index on transaction cancel', () => {
    store.add(createRect({ id: 'card' }), root());
    const inst = makeInstance(store, 'card');

    store.beginTransaction('Delete instance');
    store.remove(inst);
    store.cancelTransaction();

    // The rollback restored the node — and the index must see it again.
    store.setPosition('card', { x: 5, y: 5 });
    expect(store.require(inst).position).toEqual({ x: 5, y: 5 });
  });
});

describe('delta asset retention (v44)', () => {
  it('keeps the commit cost per frame, not per node, during a move drag', () => {
    for (let index = 0; index < 10; index += 1) {
      store.add(createRect({ id: `r${index}` }), root());
    }
    const { changes, unsubscribe } = record();

    store.beginTransaction('Drag');
    for (let frame = 1; frame <= 10; frame += 1) {
      store.setPositions(
        Array.from({ length: 10 }, (_, index) => [`r${index}`, { x: frame, y: 0 }] as const),
      );
    }
    store.commitTransaction();

    // Ten frames × ten shapes = exactly ten notifications, not a hundred.
    expect(changes).toHaveLength(10);
    expect(changes.every((change) => change.affected.length === 10)).toBe(true);
    unsubscribe();
  });

  it('moves never touch asset retention bookkeeping', () => {
    for (let index = 0; index < 6; index += 1) {
      store.add(createRect({ id: `r${index}` }), root());
    }
    // No image nodes exist; a full batch of position writes must still commit
    // cleanly (retention reads the delta and finds nothing to do).
    expect(() =>
      store.setPositions(
        Array.from({ length: 6 }, (_, index) => [`r${index}`, { x: 9, y: 9 }] as const),
      ),
    ).not.toThrow();
    expect(store.require('r0').position).toEqual({ x: 9, y: 9 });
  });
});
