import { describe, expect, it } from 'vitest';
import { DocumentStore, createFrame, createRect } from '../engine';
import { computeHistoryRestoredSelection } from './historySelection';

describe('computeHistoryRestoredSelection', () => {
  it('re-selects a created layer after Undo -> Redo', () => {
    const store = new DocumentStore();
    const rect = createRect({
      name: 'Rectangle',
      position: { x: 10, y: 10 },
      size: { width: 100, height: 80 },
    });
    store.add(rect, store.rootId);

    // Undo removes rect
    const beforeUndo = new Set(Object.keys(store.nodes));
    store.undo();
    expect(computeHistoryRestoredSelection(beforeUndo, store.nodes, store.rootId)).toBeNull();

    // Redo restores rect -> should return [rect.id]
    const beforeRedo = new Set(Object.keys(store.nodes));
    store.redo();
    expect(computeHistoryRestoredSelection(beforeRedo, store.nodes, store.rootId)).toEqual([
      rect.id,
    ]);
  });

  it('re-selects deleted layers when Undo restores them', () => {
    const store = new DocumentStore();
    const r1 = createRect({ name: 'R1', position: { x: 0, y: 0 }, size: { width: 50, height: 50 } });
    const r2 = createRect({ name: 'R2', position: { x: 60, y: 0 }, size: { width: 50, height: 50 } });
    store.transact('Add two', () => {
      store.add(r1, store.rootId);
      store.add(r2, store.rootId);
    });
    store.transact('Delete two', () => {
      store.remove(r1.id);
      store.remove(r2.id);
    });

    const beforeUndo = new Set(Object.keys(store.nodes));
    store.undo();
    expect(computeHistoryRestoredSelection(beforeUndo, store.nodes, store.rootId)).toEqual([
      r1.id,
      r2.id,
    ]);
  });

  it('selects only the top-most container when a Frame and its children are restored together', () => {
    const store = new DocumentStore();
    const frame = createFrame({ name: 'Card', position: { x: 0, y: 0 }, size: { width: 300, height: 200 } });
    const child = createRect({ name: 'Bg', position: { x: 10, y: 10 }, size: { width: 100, height: 60 } });
    store.transact('Add card', () => {
      store.add(frame, store.rootId);
      store.add(child, frame.id);
    });

    store.undo();
    const beforeRedo = new Set(Object.keys(store.nodes));
    store.redo();
    expect(computeHistoryRestoredSelection(beforeRedo, store.nodes, store.rootId)).toEqual([
      frame.id,
    ]);
  });

  it('returns null when Undo/Redo only mutates properties of existing nodes', () => {
    const store = new DocumentStore();
    const rect = createRect({ name: 'Box', position: { x: 0, y: 0 }, size: { width: 80, height: 80 } });
    store.add(rect, store.rootId);
    store.update(rect.id, { position: { x: 120, y: 40 } }, 'Move box');

    const beforeUndo = new Set(Object.keys(store.nodes));
    store.undo();
    expect(computeHistoryRestoredSelection(beforeUndo, store.nodes, store.rootId)).toBeNull();
  });
});
