import { describe, expect, it } from 'vitest';
import { DocumentStore } from '../document/store';
import { loadDocument, saveDocument } from '../document/persistence';
import { createFrame, createRect } from '../scene/factory';
import { worldBounds } from '../scene/scene';
import { artboardDropTarget, artboardOwner } from './artboard';
import type { NodeMap } from '../scene/scene';

function scene(): NodeMap {
  const root = createFrame({ id: 'root', size: { width: 1, height: 1 } });
  const left = createFrame({
    id: 'left-board',
    isArtboard: true,
    position: { x: 0, y: 0 },
    size: { width: 100, height: 100 },
  });
  const right = createFrame({
    id: 'right-board',
    isArtboard: true,
    position: { x: 150, y: 0 },
    size: { width: 100, height: 100 },
  });
  const item = createRect({ id: 'item', position: { x: 20, y: 20 }, size: { width: 20, height: 20 } });
  return {
    root: { ...root, type: 'group', children: ['left-board', 'right-board'] },
    'left-board': { ...left, parent: 'root', children: ['item'] },
    'right-board': { ...right, parent: 'root' },
    item: { ...item, parent: 'left-board' },
  } as NodeMap;
}

describe('artboard drop targeting', () => {
  it('uses positive bounding-box overlap without preferring the current owner', () => {
    const nodes = scene();
    expect(artboardOwner(nodes, 'item', ['left-board', 'right-board'])).toBe('left-board');
    expect(
      artboardDropTarget(
        nodes,
        ['left-board', 'right-board'],
        { x: 90, y: 20, width: 80, height: 20 },
      ),
    ).toBe('right-board');
  });

  it('chooses the greatest overlap when an outside object enters a board', () => {
    const nodes = scene();
    expect(
      artboardDropTarget(
        nodes,
        ['left-board', 'right-board'],
        { x: 80, y: 20, width: 100, height: 20 },
      ),
    ).toBe('right-board');
  });

  it('covers fully outside, partially outside, fully inside, and multi-board overlap', () => {
    const nodes = scene();
    expect(
      artboardDropTarget(nodes, ['left-board', 'right-board'], { x: 400, y: 20, width: 20, height: 20 }),
    ).toBeNull();
    expect(
      artboardDropTarget(nodes, ['left-board', 'right-board'], { x: 90, y: 20, width: 20, height: 20 }),
    ).toBe('left-board');
    expect(
      artboardDropTarget(nodes, ['left-board', 'right-board'], { x: 20, y: 20, width: 20, height: 20 }),
    ).toBe('left-board');
    // Left overlap is 20×20; right overlap is 30×20, so the right board wins
    // even though the current owner is left.
    expect(
      artboardDropTarget(
        nodes,
        ['left-board', 'right-board'],
        { x: 80, y: 20, width: 100, height: 20 },
      ),
    ).toBe('right-board');
  });

  it('keeps parent and world position together through one undoable drop', () => {
    const store = new DocumentStore();
    const board = createFrame({
      id: 'board',
      isArtboard: true,
      position: { x: 100, y: 50 },
      size: { width: 200, height: 200 },
    });
    const item = createRect({ id: 'drop-item', position: { x: 10, y: 20 }, size: { width: 40, height: 30 } });
    store.add(board, store.rootId);
    store.add(item, store.rootId);
    const beforeWorld = worldBounds(store.nodes, item.id);
    if (beforeWorld === null) throw new Error('item has no bounds');

    store.transact('Drop into artboard', () => {
      store.setPosition(item.id, { x: 120, y: 80 }, 'Drop into artboard');
      store.move(item.id, board.id, undefined, 'Drop into artboard');
    });
    expect(store.getNode(item.id)?.parent).toBe(board.id);
    expect(worldBounds(store.nodes, item.id)).toEqual({ x: 120, y: 80, width: 40, height: 30 });
    expect(store.undo()).toBe(true);
    expect(store.getNode(item.id)?.parent).toBe(store.rootId);
    expect(store.getNode(item.id)?.position).toEqual({ x: 10, y: 20 });
    expect(store.redo()).toBe(true);
    expect(store.getNode(item.id)?.parent).toBe(board.id);
    expect(worldBounds(store.nodes, item.id)).toEqual({ x: 120, y: 80, width: 40, height: 30 });

    const loaded = loadDocument(saveDocument(store.document));
    expect(loaded.nodes[item.id]?.parent).toBe(board.id);
    expect(worldBounds(loaded.nodes, item.id)).toEqual({ x: 120, y: 80, width: 40, height: 30 });
    expect(beforeWorld).toEqual({ x: 10, y: 20, width: 40, height: 30 });
  });

  it('allows Pasteboard component sources but blocks Instance creation and transfer', () => {
    const store = new DocumentStore();
    const first = store.add(
      createFrame({ id: 'first-board', isArtboard: true, size: { width: 240, height: 180 } }),
      store.rootId,
    );
    const second = store.add(
      createFrame({
        id: 'second-board',
        isArtboard: true,
        position: { x: 320, y: 0 },
        size: { width: 240, height: 180 },
      }),
      store.rootId,
    );
    const source = store.add(createRect({ id: 'pasteboard-source' }), store.rootId);
    const component = store.createComponent(source.id);
    expect(component.rootId).toBe(source.id);

    expect(() => store.createInstance(component.id, store.rootId)).toThrow(/inside an artboard/);
    const instanceId = store.createInstance(component.id, first.id, { x: 24, y: 30 });
    const original = store.require(instanceId);
    const beforeLabel = store.undoLabel;
    expect(original.instanceStructuralOverride).toBe(false);
    expect(() => store.move(instanceId, store.rootId)).toThrow(/inside an artboard/);
    expect(store.require(instanceId).parent).toBe(first.id);

    // Simulate the canvas drag transaction: the preview position changes, but
    // a cross-artboard release cancels the transaction and restores it.
    store.beginTransaction('Move');
    store.setPosition(instanceId, { x: 180, y: 70 }, 'Move');
    expect(() => store.move(instanceId, second.id, undefined, 'Move')).toThrow(/between artboards/);
    store.cancelTransaction();
    expect(store.require(instanceId).parent).toBe(first.id);
    expect(store.require(instanceId).position).toEqual(original.position);
    expect(store.require(instanceId).instanceStructuralOverride).toBe(false);
    expect(store.undoLabel).toBe(beforeLabel);
  });
});
