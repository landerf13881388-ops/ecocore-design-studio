import { describe, expect, it } from 'vitest';
import { DocumentStore } from './document/store';
import { createFrame, createGroup, createRect } from './scene/factory';
import { resetIdCounter, type NodeId } from './scene/ids';
import { isContainer } from './scene/node';
import { canReparent, descendantsOf, type NodeMap } from './scene/scene';

/**
 * Torture test: thousands of randomized operations (including undo, redo and
 * manual transaction cancel) must never break the store's structural
 * invariants. Deterministic seeds keep failures reproducible.
 *
 * Regression note: this test once caught undo-during-open-transaction
 * corrupting the parent/children links (selection outlines detached from
 * their nodes). `undo`/`redo` now refuse to run inside open transactions.
 */

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function checkInvariants(nodes: NodeMap, rootId: NodeId): void {
  const ids = Object.keys(nodes);
  const root = nodes[rootId];
  expect(root, 'root exists').toBeDefined();
  expect(root?.parent, 'root has no parent').toBeNull();

  for (const id of ids) {
    const node = nodes[id];
    if (node === undefined) throw new Error(`missing node ${id}`);
    if (id === rootId) continue;
    expect(node.parent, `${id} has a parent`).not.toBeNull();
    const parent = node.parent === null ? undefined : nodes[node.parent];
    expect(parent, `${id} parent resolves`).toBeDefined();
    expect(parent?.children, `${id} listed in parent`).toContain(id);
    for (const childId of node.children) {
      const child = nodes[childId];
      expect(child, `${id} child ${childId} resolves`).toBeDefined();
      expect(child?.parent, `${childId} points back`).toBe(id);
    }
  }

  // Acyclic: every parent chain reaches the root.
  for (const id of ids) {
    const seen = new Set<NodeId>();
    let current: NodeId | null = id;
    while (current !== null) {
      expect(seen.has(current), `cycle through ${current}`).toBe(false);
      seen.add(current);
      current = nodes[current]?.parent ?? null;
    }
    expect(seen.has(rootId), `${id} reaches root`).toBe(true);
  }

  // Connected: everything is reachable from the root through children.
  expect(descendantsOf(nodes, rootId, true)).toHaveLength(ids.length);
}

function randomOp(store: DocumentStore, rand: () => number, txn: { open: boolean }): void {
  const nodes = store.nodes;
  const ids = Object.keys(nodes);
  const containers = ids.filter((id) => {
    const node = nodes[id];
    return node !== undefined && isContainer(node);
  });
  const pick = <T>(list: readonly T[]): T | undefined =>
    list.length === 0 ? undefined : list[Math.floor(rand() * list.length)];

  const roll = rand();
  if (roll < 0.22) {
    const parent = pick(containers) ?? store.rootId;
    const kind = rand();
    const node =
      kind < 0.5
        ? createRect({ position: { x: rand() * 400, y: rand() * 400 } })
        : kind < 0.75
          ? createFrame({ position: { x: rand() * 400, y: rand() * 400 } })
          : createGroup({ position: { x: rand() * 400, y: rand() * 400 } });
    store.add(node, parent, rand() < 0.3 ? Math.floor(rand() * 4) : undefined);
  } else if (roll < 0.42) {
    const id = pick(ids);
    if (id === undefined) return;
    const field = rand();
    if (field < 0.3) store.setPosition(id, { x: rand() * 500, y: rand() * 500 });
    else if (field < 0.45)
      store.setSize(id, { width: rand() * 300, height: rand() * 300 });
    else if (field < 0.55) store.setRotation(id, rand() * Math.PI * 2);
    else if (field < 0.65) store.setOpacity(id, rand() * 1.4 - 0.2);
    else if (field < 0.75) store.setName(id, `n${Math.floor(rand() * 1000)}`);
    else if (field < 0.85) store.setVisible(id, rand() < 0.5);
    else store.setLocked(id, rand() < 0.5);
  } else if (roll < 0.52) {
    const id = pick(ids.filter((candidate) => candidate !== store.rootId));
    if (id !== undefined) store.remove(id);
  } else if (roll < 0.62) {
    const id = pick(ids.filter((candidate) => candidate !== store.rootId));
    const parent = pick(containers);
    if (id !== undefined && parent !== undefined && canReparent(nodes, id, parent)) {
      store.move(id, parent, rand() < 0.3 ? Math.floor(rand() * 4) : undefined);
    }
  } else if (roll < 0.68) {
    const id = pick(ids);
    if (id !== undefined && id !== store.rootId) {
      store.reorder(id, Math.floor(rand() * 4));
    }
  } else if (roll < 0.78) {
    store.undo();
  } else if (roll < 0.86) {
    store.redo();
  } else if (roll < 0.93 && !txn.open) {
    store.beginTransaction('Fuzz');
    txn.open = true;
  } else if (txn.open) {
    if (rand() < 0.7) store.commitTransaction();
    else store.cancelTransaction();
    txn.open = false;
  }
}

describe('store invariants under torture', () => {
  for (const seed of [1, 7, 42, 1337, 9001]) {
    it(`holds for seed ${seed}`, () => {
      resetIdCounter(0);
      const store = new DocumentStore();
      const rand = mulberry32(seed);
      const txn = { open: false };
      for (let step = 0; step < 2000; step += 1) {
        randomOp(store, rand, txn);
        checkInvariants(store.nodes, store.rootId);
        if (step % 250 === 249 && store.canUndo && !txn.open) {
          const before = store.nodes;
          expect(store.undo()).toBe(true);
          expect(store.redo()).toBe(true);
          expect(store.nodes).toEqual(before);
        }
      }
      if (txn.open) store.commitTransaction();
      checkInvariants(store.nodes, store.rootId);
    }, 15_000);
  }
});
