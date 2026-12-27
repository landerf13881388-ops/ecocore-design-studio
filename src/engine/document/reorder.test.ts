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

describe('cross-artboard coordinate transfer', () => {
  function seedArtboards(): void {
    const root = store.rootId;
    store.add(
      createFrame({
        id: 'desk',
        name: 'Desktop',
        isArtboard: true,
        position: { x: 0, y: 0 },
        size: { width: 1440, height: 900 },
      }),
      root,
    );
    store.add(
      createFrame({
        id: 'mob',
        name: 'Mobile',
        isArtboard: true,
        position: { x: 1600, y: 0 },
        size: { width: 390, height: 844 },
      }),
      root,
    );
  }

  it('keeps relative offset when it fits inside the destination artboard', () => {
    seedArtboards();
    store.add(
      createRect({ id: 'btn', position: { x: 50, y: 60 }, size: { width: 120, height: 48 } }),
      'desk',
    );
    store.transact('Move into Mobile', () =>
      placeRows(store, 'mob', ['btn'], 0, 'Move into Mobile', { transferAcrossArtboards: true }),
    );
    expect(store.require('btn').parent).toBe('mob');
    expect(store.require('btn').position).toEqual({ x: 50, y: 60 });
  });

  it('clamps coordinates inside destination artboard when moving from a larger artboard', () => {
    seedArtboards();
    store.add(
      createRect({ id: 'card', position: { x: 900, y: 100 }, size: { width: 200, height: 120 } }),
      'desk',
    );
    const depth = store.getHistory().depth;
    store.transact('Move into Mobile', () =>
      placeRows(store, 'mob', ['card'], 0, 'Move into Mobile', { transferAcrossArtboards: true }),
    );
    expect(store.require('card').parent).toBe('mob');
    expect(store.require('card').position).toEqual({ x: 190, y: 100 });
    expect(store.getHistory().depth).toBe(depth + 1);
    expect(store.undo()).toBe(true);
    expect(store.require('card').parent).toBe('desk');
    expect(store.require('card').position).toEqual({ x: 900, y: 100 });
  });

  it('centers far-away pasteboard objects inside the destination artboard', () => {
    seedArtboards();
    store.add(
      createRect({ id: 'loose', position: { x: 5000, y: 5000 }, size: { width: 100, height: 80 } }),
      store.rootId,
    );
    store.transact('Move into Mobile', () =>
      placeRows(store, 'mob', ['loose'], 0, 'Move into Mobile', { transferAcrossArtboards: true }),
    );
    expect(store.require('loose').parent).toBe('mob');
    expect(store.require('loose').position).toEqual({ x: 145, y: 382 });
  });

  it('keeps multi-select relative spacing when transferring a group of layers', () => {
    seedArtboards();
    store.add(
      createRect({ id: 'r1', position: { x: 800, y: 100 }, size: { width: 100, height: 50 } }),
      'desk',
    );
    store.add(
      createRect({ id: 'r2', position: { x: 920, y: 130 }, size: { width: 100, height: 50 } }),
      'desk',
    );
    store.transact('Move into Mobile', () =>
      placeRows(store, 'mob', ['r1', 'r2'], 0, 'Move into Mobile', {
        transferAcrossArtboards: true,
      }),
    );
    const p1 = store.require('r1').position;
    const p2 = store.require('r2').position;
    expect(p1).toEqual({ x: 170, y: 100 });
    expect(p2).toEqual({ x: 290, y: 130 });
  });

  it('keeps world position when moving between containers inside the same artboard', () => {
    seedArtboards();
    store.add(
      createFrame({ id: 'inner', position: { x: 200, y: 150 }, size: { width: 400, height: 300 } }),
      'desk',
    );
    store.add(
      createRect({ id: 'item', position: { x: 240, y: 190 }, size: { width: 80, height: 40 } }),
      'desk',
    );
    store.transact('Move into inner', () =>
      placeRows(store, 'inner', ['item'], 0, 'Move into inner', { transferAcrossArtboards: true }),
    );
    expect(store.require('item').parent).toBe('inner');
    expect(store.require('item').position).toEqual({ x: 40, y: 40 });
  });
});
