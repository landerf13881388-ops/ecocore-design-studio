import { beforeEach, describe, expect, it } from 'vitest';
import { createFrame, createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import { placeRows, reorderSelection } from './reorder';
import { DocumentStore } from './store';

let store: DocumentStore;

beforeEach(() => {
  resetIdCounter(0);
  store = new DocumentStore();
});

/** Frame `f` holding [a, b, c, d], with `a` itself parenting `a1`. */
function seedRow(): void {
  const root = store.rootId;
  store.add(createFrame({ id: 'f', children: [] }), root);
  store.add(createFrame({ id: 'g', children: [] }), root);
  store.add(createFrame({ id: 'a', children: [] }), 'f');
  for (const id of ['b', 'c', 'd']) {
    store.add(createRect({ id }), 'f');
  }
  store.add(createRect({ id: 'a1' }), 'a');
  store.add(createRect({ id: 'x' }), 'g');
  store.add(createRect({ id: 'y' }), 'g');
}

function kids(id: string): readonly string[] {
  return store.require(id).children as readonly string[];
}

describe('reorderSelection', () => {
  it('steps a single layer forward and back', () => {
    seedRow();
    expect(
      store.transact('Bring forward', () => reorderSelection(store, ['b'], 'forward')),
    ).toEqual(['b']);
    expect(kids('f')).toEqual(['a', 'c', 'b', 'd']);
    store.transact('Send backward', () => reorderSelection(store, ['b'], 'backward'));
    expect(kids('f')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('moves a block forward as one unit, order kept', () => {
    seedRow();
    store.transact('Bring forward', () => reorderSelection(store, ['b', 'c'], 'forward'));
    expect(kids('f')).toEqual(['a', 'd', 'b', 'c']);
  });

  it('moves a block backward as one unit, order kept', () => {
    seedRow();
    store.transact('Send backward', () => reorderSelection(store, ['b', 'c'], 'backward'));
    expect(kids('f')).toEqual(['b', 'c', 'a', 'd']);
  });

  it('sends a block to the front and back, order kept', () => {
    seedRow();
    store.transact('Bring to front', () => reorderSelection(store, ['b', 'c'], 'front'));
    expect(kids('f')).toEqual(['a', 'd', 'b', 'c']);
    store.transact('Send to back', () => reorderSelection(store, ['b', 'c'], 'back'));
    expect(kids('f')).toEqual(['b', 'c', 'a', 'd']);
  });

  it('writes nothing at the edges, so no history appears', () => {
    seedRow();
    const depth = store.getHistory().depth;
    expect(store.transact('Bring forward', () => reorderSelection(store, ['d'], 'forward'))).toEqual(
      [],
    );
    expect(store.transact('Send backward', () => reorderSelection(store, ['a'], 'backward'))).toEqual(
      [],
    );
    expect(kids('f')).toEqual(['a', 'b', 'c', 'd']);
    expect(store.getHistory().depth).toBe(depth);
  });

  it('reorders each parent group on its own', () => {
    seedRow();
    store.transact('Bring to front', () => reorderSelection(store, ['a', 'x'], 'front'));
    expect(kids('f')).toEqual(['b', 'c', 'd', 'a']);
    expect(kids('g')).toEqual(['y', 'x']);
  });

  it('follows the roots for nested selections', () => {
    seedRow();
    // `a1` rides its root: only `a` steps, the child keeps its slot.
    store.transact('Bring forward', () => reorderSelection(store, ['a', 'a1'], 'forward'));
    expect(kids('f')).toEqual(['b', 'a', 'c', 'd']);
    expect(kids('a')).toEqual(['a1']);
  });

  it('skips missing ids and the parentless root', () => {
    seedRow();
    const moved = store.transact('Bring forward', () =>
      reorderSelection(store, ['missing', store.rootId, 'b'], 'forward'),
    );
    expect(moved).toEqual(['b']);
    expect(kids('f')).toEqual(['a', 'c', 'b', 'd']);
  });

  it('folds a multi-reorder into one history entry', () => {
    seedRow();
    const depth = store.getHistory().depth;
    store.transact('Bring to front', () => reorderSelection(store, ['a', 'b'], 'front'));
    expect(kids('f')).toEqual(['c', 'd', 'a', 'b']);
    expect(store.getHistory().depth).toBe(depth + 1);
    expect(store.undo()).toBe(true);
    expect(kids('f')).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('placeRows', () => {
  it('lands a block at the target index of the final list', () => {
    seedRow();
    const moved = store.transact('Reorder layers', () => placeRows(store, 'f', ['b', 'c'], 3));
    expect(kids('f')).toEqual(['a', 'd', 'b', 'c']);
    expect(moved).toEqual(['d']);
  });

  it('keeps document order when a same-parent selection arrives reversed', () => {
    seedRow();
    store.transact('Reorder layers', () => placeRows(store, 'f', ['c', 'b'], 0));
    expect(kids('f')).toEqual(['b', 'c', 'a', 'd']);
  });

  it('moves across parents, order kept', () => {
    seedRow();
    store.transact('Move into frame', () => placeRows(store, 'g', ['b', 'c'], 99));
    expect(kids('g')).toEqual(['x', 'y', 'b', 'c']);
    expect(kids('f')).toEqual(['a', 'd']);
  });

  it('skips cyclic, self and non-container targets without throwing', () => {
    seedRow();
    const depth = store.getHistory().depth;
    expect(store.transact('Reorder layers', () => placeRows(store, 'a', ['f'], 0))).toEqual([]);
    expect(store.transact('Reorder layers', () => placeRows(store, 'f', ['f'], 0))).toEqual([]);
    expect(store.transact('Reorder layers', () => placeRows(store, 'b', ['x'], 0))).toEqual([]);
    expect(kids('f')).toEqual(['a', 'b', 'c', 'd']);
    expect(kids('g')).toEqual(['x', 'y']);
    expect(store.getHistory().depth).toBe(depth);
  });

  it('folds a cross-parent drop into one history entry', () => {
    seedRow();
    const depth = store.getHistory().depth;
    store.transact('Move into frame', () => placeRows(store, 'g', ['c'], 0));
    expect(kids('g')).toEqual(['c', 'x', 'y']);
    expect(kids('f')).toEqual(['a', 'b', 'd']);
    expect(store.getHistory().depth).toBe(depth + 1);
    expect(store.undo()).toBe(true);
    expect(kids('g')).toEqual(['x', 'y']);
    expect(kids('f')).toEqual(['a', 'b', 'c', 'd']);
  });
});
