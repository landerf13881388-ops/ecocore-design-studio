import { describe, expect, it } from 'vitest';
import { createFrame, createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import { DocumentStore } from './store';

/**
 * Undo/redo must refuse to run inside an open transaction: history images are
 * relative to committed documents, and applying one underneath unflushed
 * writes mixes two timelines and corrupts the parent/children links.
 */
describe('undo/redo during open transactions', () => {
  it('refuses both while a manual transaction is open, then works after commit', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    const rect = store.add(
      createRect({ position: { x: 10, y: 10 } }),
      store.rootId,
    );
    store.setPosition(rect.id, { x: 20, y: 20 });

    store.beginTransaction('Drag');
    store.setPosition(rect.id, { x: 30, y: 30 });

    // Both refused; the live document keeps the uncommitted write.
    expect(store.undo()).toBe(false);
    expect(store.redo()).toBe(false);
    expect(store.getNode(rect.id)?.position).toEqual({ x: 30, y: 30 });

    // Committing still yields exactly one entry, undoable as a unit.
    store.commitTransaction();
    expect(store.nodes[store.rootId]?.children).toContain(rect.id);
    expect(store.undo()).toBe(true);
    expect(store.getNode(rect.id)?.position).toEqual({ x: 20, y: 20 });
  });

  it('refuses both inside transact bodies', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    const rect = store.add(
      createRect({ position: { x: 0, y: 0 } }),
      store.rootId,
    );
    store.transact('Wrap', () => {
      expect(store.undo()).toBe(false);
      expect(store.redo()).toBe(false);
      store.setName(rect.id, 'inner');
    });
    expect(store.undo()).toBe(true);
    expect(store.getNode(rect.id)?.name).not.toBe('inner');
  });
});

describe('replaceDocument with an open transaction', () => {
  it('rolls the open transaction back before swapping, keeping undo alive', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    const rect = store.add(createRect({ position: { x: 10, y: 10 } }), store.rootId);
    store.setPosition(rect.id, { x: 20, y: 20 });

    // A drag is still open when a New Document / Open Project lands.
    store.beginTransaction('Drag');
    store.setPosition(rect.id, { x: 30, y: 30 });

    const fresh = new DocumentStore();
    const board = fresh.add(createFrame({ id: 'fresh-board', isArtboard: true }), fresh.rootId);
    store.replaceDocument(fresh.document, true);

    // The stale drag was rolled back, never carried across documents — an
    // orphaned transaction would keep undo queued forever.
    expect(store.hasOpenTransaction).toBe(false);
    expect(store.undo()).toBe(false);
    expect(store.canRedo).toBe(false);
    expect(store.nodes[store.rootId]?.children).toContain(board.id);

    // And the store still commits undoable work after the swap.
    const added = store.add(createRect({ position: { x: 1, y: 1 } }), store.rootId);
    expect(store.undo()).toBe(true);
    expect(store.getNode(added.id)).toBeUndefined();
  });
});
