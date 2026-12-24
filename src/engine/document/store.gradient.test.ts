import { beforeEach, describe, expect, it } from 'vitest';
import { createFrame, createRect } from '../scene/factory';
import { duplicateNodesInPlace } from './duplicate';
import { resetIdCounter } from '../scene/ids';
import { DocumentStore } from './store';

beforeEach(() => {
  resetIdCounter(0);
});

const GRADIENT = {
  type: 'gradient' as const,
  opacity: 1,
  gradient: { type: 'linear' as const, start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } },
  stops: [
    { position: 0, color: '#FF0000', alpha: 1 },
    { position: 1, color: '#0000FF', alpha: 1 },
  ],
};

function freshStore(): DocumentStore {
  const store = new DocumentStore();
  store.add(createRect({ id: 'rect', size: { width: 100, height: 60 } }), store.rootId);
  return store;
}

describe('gradient fills through the store', () => {
  it('applies a gradient patch, undoes and redoes it losslessly', () => {
    const store = freshStore();
    store.update('rect', { fills: [GRADIENT] }, 'Gradient fill');
    expect(store.require('rect').fills[0]).toEqual(GRADIENT);

    expect(store.undo()).toBe(true);
    expect(store.require('rect').fills[0]?.type).toBe('solid');

    expect(store.redo()).toBe(true);
    expect(store.require('rect').fills[0]).toEqual(GRADIENT);
  });

  it.each([
    ['NaN stop position', {
      type: 'gradient',
      opacity: 1,
      gradient: { type: 'linear', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } },
      stops: [{ position: Number.NaN, color: '#000000', alpha: 1 }],
    }],
    ['non-finite gradient endpoint', {
      type: 'gradient',
      opacity: 1,
      gradient: { type: 'linear', start: { x: Number.POSITIVE_INFINITY, y: 0 }, end: { x: 1, y: 0 } },
      stops: [{ position: 0, color: '#000000', alpha: 1 }],
    }],
    ['unknown gradient type', { type: 'gradient', opacity: 1, gradient: { type: 'conic' }, stops: [{ position: 0, color: '#000000', alpha: 1 }] }],
    ['negative radial radius', {
      type: 'gradient',
      opacity: 1,
      gradient: { type: 'radial', center: { x: 0.5, y: 0.5 }, radius: -1 },
      stops: [{ position: 0, color: '#000000', alpha: 1 }],
    }],
    ['stop without stops array', { type: 'gradient', opacity: 1, gradient: { type: 'radial', center: { x: 0.5, y: 0.5 }, radius: 1 } }],
  ])('rejects a malformed gradient patch: %s', (_name, fill) => {
    const store = freshStore();
    expect(() => store.update('rect', { fills: [fill] as never }, 'Bad fill')).toThrow();
    // The node keeps its previous paint — a rejected patch changes nothing.
    expect(store.require('rect').fills[0]?.type).toBe('solid');
  });

  it('propagates a gradient fill edit from the main component into instances', () => {
    const store = new DocumentStore();
    store.add(
      createFrame({ id: 'board', name: 'Board', isArtboard: true }),
      store.rootId,
    );
    store.add(
      createFrame({ id: 'source', name: 'Card', size: { width: 240, height: 120 } }),
      store.rootId,
    );
    const definition = store.createComponent('source', 'Card');
    const instanceId = store.createInstance(definition.id, 'board', { x: 40, y: 40 });
    expect(instanceId).toBeDefined();

    store.update('source', { fills: [GRADIENT] }, 'Main fill');
    const instanceNode = Object.values(store.nodes).find(
      (node) => node.instanceOf === definition.id,
    );
    expect(instanceNode?.fills[0]).toEqual(GRADIENT);

    // An explicit fill override on the instance survives source edits.
    store.update(instanceNode!.id, { fills: [{ type: 'solid', color: '#00FF00', opacity: 1 }] }, 'Override');
    store.update('source', { fills: [{ type: 'solid', color: '#0000FF', opacity: 1 }] }, 'Main fill 2');
    expect(store.require(instanceNode!.id).fills[0]).toEqual({ type: 'solid', color: '#00FF00', opacity: 1 });
  });

  it('carries gradient fills through duplication', () => {
    const store = freshStore();
    store.update('rect', { fills: [GRADIENT] }, 'Gradient fill');
    const clones = duplicateNodesInPlace(store, ['rect']);
    expect(clones).toHaveLength(1);
    expect(store.require(clones[0]!).fills[0]).toEqual(GRADIENT);
  });
});
