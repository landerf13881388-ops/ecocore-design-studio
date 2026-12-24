import { describe, expect, it } from 'vitest';
import {
  buildDrawList,
  createCamera,
  descendantsOf,
  IDENTITY,
  matrixEquals,
  multiply,
  worldMatrix,
  type Matrix,
} from '../engine';
import { createDemoStore } from './demo';

/**
 * The demo document is the first thing every user touches: it must be born
 * structurally consistent, and every node's parent-chain matrix (the one the
 * selection overlay uses) must equal the matrix the user actually sees — each
 * draw command composed with its open clip stack, exactly like the painter
 * executes it. Any divergence here means selection outlines are detached
 * from their fills from the first frame.
 */
describe('demo document invariants', () => {
  it('has consistent parent/children links', () => {
    const { store } = createDemoStore();
    const { nodes } = store;
    expect(store.canUndo).toBe(false);
    const ids = Object.keys(nodes);
    expect(ids.length).toBeGreaterThan(5);

    const root = nodes[store.rootId];
    expect(root).toBeDefined();
    expect(root?.parent).toBeNull();

    for (const id of ids) {
      const node = nodes[id];
      if (node === undefined) throw new Error(`missing node ${id}`);
      if (id === store.rootId) continue;
      expect(node.parent, `${id} has a parent`).not.toBeNull();
      const parent = node.parent === null ? undefined : nodes[node.parent];
      expect(parent, `${id} parent resolves`).toBeDefined();
      expect(parent?.children, `${id} listed in parent`).toContain(id);
    }
    // Connected: everything reachable from the root through children.
    expect(descendantsOf(nodes, store.rootId, true)).toHaveLength(ids.length);
  });

  it('agrees between parent-chain matrices and effective drawlist matrices', () => {
    const { store } = createDemoStore();
    const { nodes } = store;
    const list = buildDrawList(nodes, store.rootId, {
      camera: createCamera(),
      viewport: { width: 1280, height: 800 },
      cull: false,
    });
    expect(list.length).toBeGreaterThan(5);
    // Simulate the painter's clip stack: commands inside a clip carry matrices
    // relative to the innermost open clip, so what the user sees is each
    // command composed with its open clips. That effective matrix must equal
    // the overlay's parent-chain matrix for every single command.
    const stack: Matrix[] = [{ ...IDENTITY }];
    const top = (): Matrix => stack[stack.length - 1] as Matrix;
    for (const command of list) {
      if (command.kind === 'unclip') {
        stack.pop();
        continue;
      }
      const effective = multiply(top(), command.matrix);
      expect(
        matrixEquals(effective, worldMatrix(nodes, command.nodeId)),
        `${command.nodeId} effective drawlist matrix equals overlay matrix`,
      ).toBe(true);
      if (command.kind === 'clip') stack.push(effective);
    }
    expect(stack).toHaveLength(1);
  });
});
