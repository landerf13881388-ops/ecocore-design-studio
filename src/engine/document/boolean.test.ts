import { describe, expect, it } from 'vitest';
import { createRect } from '../scene/factory';
import { DocumentStore } from './store';

describe('DocumentStore Boolean transaction', () => {
  it('replaces selected siblings in place and restores them through undo/redo', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'a', size: { width: 100, height: 80 } }), store.rootId);
    store.add(createRect({ id: 'middle', position: { x: 250, y: 0 } }), store.rootId);
    store.add(createRect({ id: 'b', size: { width: 100, height: 80 }, position: { x: 50, y: 0 } }), store.rootId);
    const beforeDepth = store.getHistory().depth;

    const output = store.applyBoolean(['a', 'b'], 'union', { outputName: 'Merged' });
    if (output === null) throw new Error('expected a Boolean output');

    expect(output.name).toBe('Merged');
    expect(output.parent).toBe(store.rootId);
    expect(store.require(store.rootId).children).toEqual([output.id, 'middle']);
    expect(store.getNode('a')).toBeUndefined();
    expect(store.getNode('b')).toBeUndefined();
    const storedOutput = store.require(output.id);
    expect(storedOutput.type).toBe('path');
    if (storedOutput.type !== 'path') throw new Error('expected a stored PathNode');
    expect(storedOutput.points).toBe(storedOutput.contours[0]?.points);
    expect(store.getHistory().depth).toBe(beforeDepth + 1);

    expect(store.undo()).toBe(true);
    expect(store.require(store.rootId).children).toEqual(['a', 'middle', 'b']);
    expect(store.getNode(output.id)).toBeUndefined();
    expect(store.redo()).toBe(true);
    expect(store.require(store.rootId).children).toEqual([output.id, 'middle']);
  });

  it('commits an empty destructive result without leaving a phantom PathNode', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'a', size: { width: 100, height: 100 } }), store.rootId);
    store.add(createRect({ id: 'b', size: { width: 100, height: 100 } }), store.rootId);

    const output = store.applyBoolean(['a', 'b'], 'subtract');

    expect(output).toBeNull();
    expect(store.require(store.rootId).children).toEqual([]);
    expect(store.getNode('a')).toBeUndefined();
    expect(store.getNode('b')).toBeUndefined();
    expect(store.undo()).toBe(true);
    expect(store.require(store.rootId).children).toEqual(['a', 'b']);
  });

  it('rejects component and instance topology before removing anything', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'shape', size: { width: 100, height: 100 } }), store.rootId);
    store.add(createRect({ id: 'other', position: { x: 20, y: 20 } }), store.rootId);
    store.createComponent('shape', 'Shape component');
    const before = store.document;
    const depth = store.getHistory().depth;

    expect(() => store.applyBoolean(['shape', 'other'], 'union')).toThrow(/component or instance/);
    expect(store.document.nodes).toEqual(before.nodes);
    expect(store.getHistory().depth).toBe(depth);
  });
});
