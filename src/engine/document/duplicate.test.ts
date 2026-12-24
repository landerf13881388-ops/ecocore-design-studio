import { beforeEach, describe, expect, it } from 'vitest';
import { createFrame, createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import {
  ARTBOARD_DUPLICATE_GAP,
  cloneSubtree,
  duplicateNodesInPlace,
  duplicateRoots,
  nextUniqueSiblingName,
} from './duplicate';
import { topLevelIds } from '../scene/scene';
import { DocumentStore } from './store';

let store: DocumentStore;

beforeEach(() => {
  resetIdCounter(0);
  store = new DocumentStore();
});

function seedFrame(): { frame: string; child: string; other: string } {
  const root = store.rootId;
  store.add(createFrame({ id: 'f', position: { x: 10, y: 20 }, children: [] }), root);
  store.add(createRect({ id: 'a', position: { x: 5, y: 5 } }), 'f');
  store.add(createRect({ id: 'b', position: { x: 200, y: 20 } }), root);
  return { frame: 'f', child: 'a', other: 'b' };
}

describe('topLevelIds', () => {
  it('keeps roots and drops nested or missing ids', () => {
    seedFrame();
    expect(topLevelIds(store.nodes, ['f', 'a', 'b'])).toEqual(['f', 'b']);
    expect(topLevelIds(store.nodes, ['a', 'b'])).toEqual(['a', 'b']);
    expect(topLevelIds(store.nodes, ['missing', 'b'])).toEqual(['b']);
    expect(topLevelIds(store.nodes, [])).toEqual([]);
  });
});

describe('cloneSubtree', () => {
  it('remaps ids and links while preserving geometry', () => {
    seedFrame();
    const clone = cloneSubtree(store.nodes, 'f');
    if (clone === null) throw new Error('expected a clone');
    expect(clone.node.id).not.toBe('f');
    expect(clone.node.position).toEqual({ x: 10, y: 20 });
    expect(clone.node.parent).toBeNull();
    expect(clone.descendants).toHaveLength(1);
    const child = clone.descendants[0];
    if (child === undefined) throw new Error('expected the cloned child');
    expect(child.id).not.toBe('a');
    expect(child.position).toEqual({ x: 5, y: 5 });
    expect(child.parent).toBe(clone.node.id);
    expect(clone.node.children).toEqual([child.id]);
  });

  it('returns null for unknown ids', () => {
    seedFrame();
    expect(cloneSubtree(store.nodes, 'missing')).toBeNull();
  });
});

describe('duplicateRoots', () => {
  it('places offset copies above their originals in one history entry', () => {
    seedFrame();
    const depth = store.getHistory().depth;
    const copies = store.transact('Duplicate', () =>
      duplicateRoots(store, ['f', 'b'], { x: 16, y: 16 }),
    );
    expect(copies).toHaveLength(2);
    expect(new Set(copies).size).toBe(2);
    // Each copy lands directly above its source: [f, f2, b, b2].
    const kids = store.require(store.rootId).children;
    expect(kids).toHaveLength(4);
    expect(kids[0]).toBe('f');
    expect(kids[1]).toBe(copies[0]);
    expect(kids[2]).toBe('b');
    expect(kids[3]).toBe(copies[1]);
    // Offset hits roots only; the cloned child keeps its relative box.
    const frameCopy = store.require(copies[0] as string);
    expect(frameCopy.position).toEqual({ x: 26, y: 36 });
    expect(frameCopy.children).toHaveLength(1);
    const childCopy = store.require(frameCopy.children[0] as string);
    expect(childCopy.position).toEqual({ x: 5, y: 5 });
    expect(childCopy.parent).toBe(frameCopy.id);
    const otherCopy = store.require(copies[1] as string);
    expect(otherCopy.position).toEqual({ x: 216, y: 36 });
    // One entry: a single undo removes every copy.
    expect(store.getHistory().depth).toBe(depth + 1);
    expect(store.undo()).toBe(true);
    expect(store.require(store.rootId).children).toEqual(['f', 'b']);
    expect(store.getNode(copies[0] as string)).toBeUndefined();
  });

  it('clones a nested selection once, following the roots', () => {
    seedFrame();
    const before = Object.keys(store.nodes).length;
    const copies = store.transact('Duplicate', () => duplicateRoots(store, ['f', 'a'], { x: 0, y: 0 }));
    expect(copies).toHaveLength(1);
    expect(Object.keys(store.nodes).length).toBe(before + 2);
  });

  it('skips missing ids and the parentless root', () => {
    seedFrame();
    const copies = store.transact('Duplicate', () =>
      duplicateRoots(store, ['missing', store.rootId, 'b'], { x: 0, y: 0 }),
    );
    expect(copies).toHaveLength(1);
    expect(store.getNode(copies[0] as string)?.parent).toBe(store.rootId);
  });
});

describe('duplicate placement', () => {
  it('places a duplicated artboard exactly beside the original with a fixed gap', () => {
    const board = store.add(
      createFrame({
        id: 'board',
        isArtboard: true,
        position: { x: 0, y: 0 },
        size: { width: 800, height: 600 },
        children: [],
      }),
      store.rootId,
    );
    const copies = store.transact('Duplicate', () => duplicateRoots(store, [board.id]));
    expect(copies).toHaveLength(1);
    const copy = store.require(copies[0] as string);
    // Same row: y untouched, x exactly one artboard width + the fixed gap.
    expect(copy.position).toEqual({ x: 800 + ARTBOARD_DUPLICATE_GAP, y: 0 });
    expect(copy.size).toEqual({ width: 800, height: 600 });
    expect(copy.type).toBe('frame');
    expect((copy as { isArtboard?: boolean }).isArtboard).toBe(true);
  });

  it('keeps the classic +16 offset for non-artboard roots when no offset is given', () => {
    seedFrame();
    const copies = store.transact('Duplicate', () => duplicateRoots(store, ['b']));
    const copy = store.require(copies[0] as string);
    expect(copy.position).toEqual({ x: 216, y: 36 });
  });

  it('duplicates a nested row in place without climbing to the top-level root', () => {
    seedFrame();
    const copies = store.transact('Duplicate', () => duplicateNodesInPlace(store, ['a']));
    expect(copies).toHaveLength(1);
    const copy = store.require(copies[0] as string);
    // Same parent — the layers-panel Duplicate copies the exact row.
    expect(copy.parent).toBe('f');
    expect(copy.position).toEqual({ x: 21, y: 21 });
    expect(store.require('f').children).toHaveLength(2);
  });
});

describe('artboard duplicate makes room (v51.9)', () => {
  function seedRowOfBoards(): [string, string, string, string] {
    const ids: string[] = [];
    store.transact('Seed boards', () => {
      for (let index = 0; index < 4; index += 1) {
        const board = store.add(
          createFrame({
            id: `board-${index + 1}`,
            name: `Board ${index + 1}`,
            isArtboard: true,
            position: { x: index * 900, y: 0 },
            size: { width: 800, height: 600 },
            children: [],
          }),
          store.rootId,
        );
        ids.push(board.id);
      }
    });
    return ids as [string, string, string, string];
  }

  it('duplicating board 2 of 4 shifts boards 3 and 4 right and lands in a free slot', () => {
    const [b1, b2, b3, b4] = seedRowOfBoards();
    const copies = store.transact('Duplicate', () => duplicateRoots(store, [b2]));
    expect(copies).toHaveLength(1);

    const copy = store.require(copies[0] as string);
    // The copy sits exactly one slot right of its original…
    expect(copy.position).toEqual({ x: 900 + 800 + ARTBOARD_DUPLICATE_GAP, y: 0 });
    // …and the slot is genuinely free: no overlap with the shifted neighbours.
    const copyRight = copy.position.x + copy.size.width;
    expect(copyRight).toBeLessThan(store.require(b3).position.x);
    expect(store.require(b3).position.x).toBe(2 * 900 + 800 + ARTBOARD_DUPLICATE_GAP);
    expect(store.require(b4).position.x).toBe(3 * 900 + 800 + ARTBOARD_DUPLICATE_GAP);
    // The untouched left neighbour never moves.
    expect(store.require(b1).position.x).toBe(0);
  });

  it('boards on a different row stay put', () => {
    seedRowOfBoards();
    // A board on its own row far below the duplicate's row.
    store.add(
      createFrame({
        id: 'board-lower',
        name: 'Lower',
        isArtboard: true,
        position: { x: 900, y: 5000 },
        size: { width: 800, height: 600 },
        children: [],
      }),
      store.rootId,
    );
    store.transact('Duplicate', () => duplicateRoots(store, ['board-2']));
    expect(store.require('board-lower').position.x).toBe(900);
  });

  it('an explicit offset (Alt+drag live copy) does not shift the neighbours', () => {
    const [, b2, b3] = seedRowOfBoards();
    store.transact('Duplicate', () => duplicateRoots(store, [b2], { x: 0, y: 0 }));
    // Alt+drag copies follow the pointer; the row stays as it was.
    expect(store.require(b3).position.x).toBe(2 * 900);
  });

  it('assigns unique sequential sibling names on repeated duplication (v67.1)', () => {
    expect(nextUniqueSiblingName('Card', new Set(['Card']))).toBe('Card 2');
    expect(nextUniqueSiblingName('Card 2', new Set(['Card', 'Card 2']))).toBe('Card 3');
    expect(nextUniqueSiblingName('Card 2', new Set(['Card', 'Card 2', 'Card 3']))).toBe('Card 4');

    const root = store.rootId;
    const orig = store.add(createRect({ id: 'hero', name: 'Hero Card', position: { x: 10, y: 10 } }), root);
    const copy1 = store.transact('Dup 1', () => duplicateRoots(store, [orig.id]))[0]!;
    const copy2 = store.transact('Dup 2', () => duplicateRoots(store, [copy1]))[0]!;
    const copy3 = store.transact('Dup 3', () => duplicateRoots(store, [orig.id]))[0]!;
    expect(store.require(orig.id).name).toBe('Hero Card');
    expect(store.require(copy1).name).toBe('Hero Card 2');
    expect(store.require(copy2).name).toBe('Hero Card 3');
    expect(store.require(copy3).name).toBe('Hero Card 4');
  });
});

