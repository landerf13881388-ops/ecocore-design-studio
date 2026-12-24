import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AssetStore } from '../assets/asset-store';
import { matrixEquals } from '../math/matrix';
import { createFrame, createImage, createLine, createRect, createText } from '../scene/factory';
import { createDocument } from './document';
import { resetIdCounter } from '../scene/ids';
import { worldMatrix } from '../scene/scene';
import { DocumentStore, type StoreChange } from './store';

let store: DocumentStore;

beforeEach(() => {
  resetIdCounter(0);
  store = new DocumentStore();
});

const root = () => store.rootId;
const children = () => store.require(store.rootId).children;

describe('document bootstrap', () => {
  it('starts with a single empty root', () => {
    const rootNode = store.require(store.rootId);
    expect(rootNode.children).toEqual([]);
    expect(rootNode.parent).toBeNull();
    expect(store.canUndo).toBe(false);
    expect(store.canRedo).toBe(false);
  });

  it('deep-freezes development snapshots and keeps previous snapshots unchanged', () => {
    const frozen = new DocumentStore({ freezeSnapshots: true });
    const before = frozen.document;
    const rootNode = frozen.require(frozen.rootId);

    expect(Object.isFrozen(before)).toBe(true);
    expect(Object.isFrozen(before.nodes)).toBe(true);
    expect(Object.isFrozen(rootNode)).toBe(true);
    expect(Object.isFrozen(rootNode.children)).toBe(true);
    expect(() => (rootNode.children as string[]).push('illegal')).toThrow(TypeError);

    frozen.add(createRect({ id: 'snapshot-rect' }), frozen.rootId);
    expect(before.nodes[before.rootId]?.children).toEqual([]);
    expect(frozen.document).not.toBe(before);
  });
});

describe('v52.14 panel pause', () => {
  it('counts nested pauses and emits one release notification for paused writes', () => {
    const rect = store.add(createRect({ id: 'pause-rect' }), root());
    expect(store.isPanelPaused()).toBe(false);

    const changes: StoreChange[] = [];
    const unsubscribe = store.subscribe((change) => changes.push(change));

    store.beginPanelPause();
    expect(store.isPanelPaused()).toBe(true);

    // The commit itself still emits — the stage keeps painting from it; only
    // panel-side observers consult isPanelPaused() and hold their re-render.
    store.setPosition(rect.id, { x: 10, y: 0 }, 'Drag');
    expect(changes.length).toBe(1);

    // Nested pauses count: ending one of two keeps the hold, silently.
    store.beginPanelPause();
    store.endPanelPause();
    expect(changes.length).toBe(1);
    expect(store.isPanelPaused()).toBe(true);

    store.endPanelPause();
    expect(store.isPanelPaused()).toBe(false);
    const releases = changes.filter((change) => change.label === 'Gesture end');
    expect(releases.length).toBe(1);
    expect(releases[0]?.document).toBe(store.document);

    // A quiet pause (no writes) releases without a notification.
    store.beginPanelPause();
    store.endPanelPause();
    expect(changes.filter((change) => change.label === 'Gesture end').length).toBe(1);
    unsubscribe();
  });
});

describe('dirty revision', () => {
  it('keeps isDirty O(1) during a drag and restores the saved state through undo/cancel', () => {
    store.add(createRect({ id: 'dirty-rect' }), root());
    store.markSaved();
    const serialize = vi.spyOn(store, 'serialize');

    expect(store.isDirty).toBe(false);
    expect(serialize).not.toHaveBeenCalled();

    store.beginTransaction('Drag');
    store.setPosition('dirty-rect', { x: 10, y: 20 }, 'Drag');
    expect(store.isDirty).toBe(true);
    expect(serialize).not.toHaveBeenCalled();
    store.cancelTransaction();

    expect(store.isDirty).toBe(false);
    expect(store.require('dirty-rect').position).toEqual({ x: 0, y: 0 });
    expect(serialize).not.toHaveBeenCalled();

    store.setPosition('dirty-rect', { x: 30, y: 40 });
    expect(store.isDirty).toBe(true);
    expect(store.undo()).toBe(true);
    expect(store.isDirty).toBe(false);
    expect(serialize).not.toHaveBeenCalled();
    expect(store.redo()).toBe(true);
    expect(store.isDirty).toBe(true);
    expect(serialize).not.toHaveBeenCalled();
  });
});

function largeStrings(value: unknown, path = '$', seen = new WeakSet<object>()): string[] {
  if (typeof value === 'string') {
    // This threshold is deliberately measured in UTF-16 code units via
    // String.length, not encoded bytes. The contract documents that choice.
    return value.startsWith('data:') || value.length > 16 * 1024 ? [`${path} (${value.length} chars)`] : [];
  }
  if (value === null || typeof value !== 'object' || seen.has(value)) return [];
  seen.add(value);
  return Object.entries(value).flatMap(([key, child]) => largeStrings(child, `${path}.${key}`, seen));
}

function importLargeImageAndUndo() {
  const source = `data:image/jpeg;base64,${'!'.repeat(2_000_000)}`;
  store.add(
    createImage({
      id: 'large-history-image',
      src: source,
      size: { width: 5120, height: 2880 },
    }),
    root(),
  );
  store.markSaved();
  expect(store.undo()).toBe(true);
  return { source, snapshot: store.getHistory().snapshot() };
}

describe('P1 asset history contract', () => {
  it('proves the large-image import and undo preconditions before the history contract', () => {
    const { snapshot } = importLargeImageAndUndo();

    expect(snapshot.entries.length).toBeGreaterThan(0);
    expect(snapshot.entries.some((entry) => 'large-history-image' in entry.after)).toBe(true);
  });

  it('terminates the recursive scan on a cyclic history-shaped object', () => {
    const entry: Record<string, unknown> = {
      before: { label: 'small' },
      after: { payload: 'data:image/jpeg;base64,small' },
    };
    entry.self = entry;

    const violations = largeStrings(entry);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('$.after.payload');
  });

  it('does not retain large source strings anywhere in history after import and undo', () => {
    const { source, snapshot } = importLargeImageAndUndo();
    const entries = snapshot.entries;

    expect(entries.length).toBeGreaterThan(0);
    const imageEntry = entries.find((entry) => 'large-history-image' in entry.after);
    expect(imageEntry).toBeDefined();
    const historyImage = imageEntry?.after['large-history-image'];
    expect(historyImage?.type).toBe('image');
    if (historyImage?.type === 'image') {
      expect('src' in historyImage).toBe(false);
      expect(historyImage.assetId).toMatch(/^history-asset-/);
      expect(historyImage.assetMetadata.sourceChars).toBe(source.length);
    }

    // The whole entry is scanned, not only ImageNode.src, so a future
    // implementation cannot move the data URL into another field or cache.
    expect(largeStrings(entries)).toEqual([]);

    // The reference must still resolve losslessly for both time-travel
    // directions even though the HistoryEntry itself has no source string.
    expect(store.redo()).toBe(true);
    const restored = store.require('large-history-image');
    expect(restored.type).toBe('image');
    if (restored.type === 'image') expect(restored.src).toBe(source);
    expect(store.undo()).toBe(true);
    expect(store.getNode('large-history-image')).toBeUndefined();
  });

  it('canonicalizes a valid legacy data URL in history through AssetStore', () => {
    const assets = new AssetStore();
    const assetStore = new DocumentStore({ assetStore: assets });
    const source = 'data:image/png;base64,aGVsbG8=';
    const image = assetStore.add(
      createImage({
        id: 'legacy-canonical-image',
        src: source,
        size: { width: 2, height: 3 },
      }),
      assetStore.rootId,
    );

    const entry = assetStore.getHistory().snapshot().entries[0];
    const historyImage = entry?.after[image.id];
    expect(historyImage?.type).toBe('image');
    if (historyImage?.type === 'image') {
      expect(historyImage.assetId).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(historyImage.assetMetadata).toMatchObject({
        mime: 'image/png',
        sourceChars: source.length,
        byteLength: 5,
        width: 2,
        height: 3,
      });
    }
    expect(assets.stats()).toMatchObject({ compressedBytes: 5, entries: 1 });

    expect(assetStore.undo()).toBe(true);
    expect(assetStore.redo()).toBe(true);
    const restored = assetStore.require(image.id);
    expect(restored.type).toBe('image');
    if (restored.type === 'image') {
      expect(restored.assetId).toBe(historyImage?.type === 'image' ? historyImage.assetId : undefined);
      expect(restored.src).toBeUndefined();
    }
  });

  it('keeps asset identity through undo and redo without copying source bytes into history', async () => {
    const assets = new AssetStore();
    const metadata = await assets.register(new Blob(['asset bytes'], { type: 'image/png' }), {
      width: 2,
      height: 2,
    });
    const assetStore = new DocumentStore({ assetStore: assets });
    const image = assetStore.add(
      createImage({
        id: 'asset-history-image',
        src: '',
        assetId: metadata.assetId,
        assetMetadata: metadata,
        size: { width: metadata.width, height: metadata.height },
      }),
      assetStore.rootId,
    );

    const entry = assetStore.getHistory().snapshot().entries[0];
    expect(entry).toBeDefined();
    expect(largeStrings(entry)).toEqual([]);
    const historyImage = entry?.after[image.id];
    expect(historyImage?.type).toBe('image');
    if (historyImage?.type === 'image') {
      expect(historyImage.assetId).toBe(metadata.assetId);
      expect('src' in historyImage).toBe(false);
    }

    expect(assetStore.undo()).toBe(true);
    expect(assetStore.redo()).toBe(true);
    const restored = assetStore.require(image.id);
    expect(restored.type).toBe('image');
    if (restored.type === 'image') {
      expect(restored.assetId).toBe(metadata.assetId);
      expect(restored.src).toBeUndefined();
      expect(restored.assetMetadata).toMatchObject({
        mime: metadata.mime,
        byteLength: metadata.byteLength,
        width: metadata.width,
        height: metadata.height,
      });
    }
  });

  it('retains an asset through undo and collects it after the document and history release it', async () => {
    const assets = new AssetStore();
    const metadata = await assets.register(new Blob(['retained'], { type: 'image/png' }), {
      width: 1,
      height: 1,
    });
    const assetStore = new DocumentStore({ assetStore: assets });
    assetStore.add(
      createImage({
        id: 'retained-image',
        src: '',
        assetId: metadata.assetId,
        assetMetadata: metadata,
        size: { width: 1, height: 1 },
      }),
      assetStore.rootId,
    );
    expect(assets.has(metadata.assetId)).toBe(true);
    expect(assetStore.undo()).toBe(true);
    expect(assets.has(metadata.assetId)).toBe(true); // history still owns it
    expect(assetStore.redo()).toBe(true);
    assetStore.remove('retained-image');
    expect(assets.has(metadata.assetId)).toBe(true); // delete is undoable
    assetStore.replaceDocument(createDocument());
    expect(assets.has(metadata.assetId)).toBe(false);
  });

  it('bounds history at the configured entry limit', () => {
    const limited = new DocumentStore({ historyLimit: 200 });
    for (let index = 0; index < 250; index += 1) {
      limited.add(createRect({ id: `history-cap-${index}` }), limited.rootId);
    }

    const snapshot = limited.getHistory().snapshot();
    expect(snapshot.entries).toHaveLength(200);
    expect(snapshot.cursor).toBe(199);
  });

  // Regression for the reported bug: after loading a document, the FIRST edit
  // that removed an image asset (replace photo / delete) released its last
  // 'document' retain inside the transaction commit — before the history
  // entry that captures the old state existed and could grant its 'history'
  // retain. The asset bytes were collected on the spot, so undoing back to
  // the loaded state restored nodes whose pictures rendered as empty
  // placeholders (three of four cards in the reporter's session).
  function loadedImageStore(assets: AssetStore, metadata: Awaited<ReturnType<AssetStore['register']>>, id: string): DocumentStore {
    const assetStore = new DocumentStore({ assetStore: assets });
    assetStore.add(
      createImage({
        id,
        src: '',
        assetId: metadata.assetId,
        assetMetadata: metadata,
        size: { width: metadata.width, height: metadata.height },
      }),
      assetStore.rootId,
    );
    // A load resets history: from here the image exists with document
    // retention only — no history entry owns its asset yet.
    assetStore.replaceDocument(assetStore.document, true);
    return assetStore;
  }

  it('keeps a loaded asset alive when the first edit replaces it, so full undo restores the picture', async () => {
    const assets = new AssetStore();
    const original = await assets.register(new Blob(['original photo bytes'], { type: 'image/png' }), {
      width: 2,
      height: 2,
    });
    const replacement = await assets.register(new Blob(['replacement photo bytes'], { type: 'image/png' }), {
      width: 2,
      height: 2,
    });
    const third = await assets.register(new Blob(['third photo bytes'], { type: 'image/png' }), {
      width: 2,
      height: 2,
    });
    const assetStore = loadedImageStore(assets, original, 'card-photo');

    // The user's session: several edits, the first of which swaps the photo.
    assetStore.update('card-photo', { assetId: replacement.assetId, assetMetadata: replacement }, 'Replace image');
    expect(assets.has(original.assetId)).toBe(true); // ← was collected on the spot before the fix
    assetStore.setPosition('card-photo', { x: 12, y: 30 });
    assetStore.update('card-photo', { assetId: third.assetId, assetMetadata: third }, 'Replace image');

    // Undo everything back to the loaded state.
    while (assetStore.undo()) {
      // drain the stack
    }
    const restored = assetStore.require('card-photo');
    expect(restored.type).toBe('image');
    if (restored.type === 'image') {
      expect(restored.assetId).toBe(original.assetId);
    }
    // The picture must still resolve — bytes present and a live object URL.
    expect(assets.has(original.assetId)).toBe(true);
    expect(assets.getObjectUrl(original.assetId)).not.toBeNull();
  });

  it('keeps a loaded asset alive when the first edit deletes it, so undo brings the picture back', async () => {
    const assets = new AssetStore();
    const original = await assets.register(new Blob(['deleted photo bytes'], { type: 'image/png' }), {
      width: 2,
      height: 2,
    });
    const assetStore = loadedImageStore(assets, original, 'card-photo');

    assetStore.remove('card-photo');
    expect(assets.has(original.assetId)).toBe(true); // ← was collected before the fix

    expect(assetStore.undo()).toBe(true);
    const restored = assetStore.require('card-photo');
    expect(restored.type).toBe('image');
    if (restored.type === 'image') {
      expect(restored.assetId).toBe(original.assetId);
    }
    expect(assets.getObjectUrl(original.assetId)).not.toBeNull();
  });
});

describe('add', () => {
  it('places a node under its parent and records one history entry', () => {
    store.add(createRect({ id: 'a' }), root());
    expect(children()).toEqual(['a']);
    expect(store.require('a').parent).toBe(root());
    expect(store.getHistory().depth).toBe(1);
    expect(store.undoLabel).toBe('Add');
  });

  it('honours an explicit child index', () => {
    store.add(createRect({ id: 'a' }), root());
    store.add(createRect({ id: 'b' }), root());
    store.add(createRect({ id: 'c' }), root(), 1);
    expect(children()).toEqual(['a', 'c', 'b']);
  });

  it('rejects duplicate ids', () => {
    store.add(createRect({ id: 'a' }), root());
    expect(() => store.add(createRect({ id: 'a' }), root())).toThrow(/Duplicate node id/);
  });

  it('rejects adding into a non-container node', () => {
    store.add(createRect({ id: 'shape' }), root());
    expect(() => store.add(createRect({ id: 'nested' }), 'shape')).toThrow(/cannot contain children/);
  });
});

describe('update', () => {
  beforeEach(() => {
    store.add(createRect({ id: 'a', position: { x: 1, y: 1 } }), root());
  });

  it('merges the patch without touching other fields', () => {
    store.setPosition('a', { x: 5, y: 7 });
    const node = store.require('a');
    expect(node.position).toEqual({ x: 5, y: 7 });
    expect(node.name).toBe('Rectangle');
    expect(node.size).toEqual({ width: 100, height: 100 });
  });

  it('returns a fresh snapshot instead of mutating in place', () => {
    const before = store.require('a');
    store.setPosition('a', { x: 5, y: 7 });
    const after = store.require('a');
    expect(after).not.toBe(before);
    expect(before.position).toEqual({ x: 1, y: 1 });
  });

  it('clamps opacity into 0..1', () => {
    store.setOpacity('a', 5);
    expect(store.require('a').opacity).toBe(1);
    store.setOpacity('a', -3);
    expect(store.require('a').opacity).toBe(0);
  });

  it('validates text typography patches before committing a snapshot', () => {
    const text = store.add(createText({ id: 'text' }), root());
    expect(() => store.update(text.id, { fontSize: 0 })).toThrow(/fontSize/);
    expect(() => store.update(text.id, { lineHeight: Number.NaN })).toThrow(/lineHeight/);
    expect(() => store.update(text.id, { fontFamily: '   ' })).toThrow(/fontFamily/);

    store.update(text.id, {
      fontSize: 24,
      fontWeight: 700,
      lineHeight: 1.5,
      letterSpacing: -0.5,
      textAlign: 'center',
    });
    expect(store.require(text.id)).toMatchObject({
      fontSize: 24,
      fontWeight: 700,
      lineHeight: 1.5,
      letterSpacing: -0.5,
      textAlign: 'center',
    });
  });
});

describe('remove', () => {
  it('deletes the node, its descendants and detaches it from its parent', () => {
    store.add(createFrame({ id: 'f' }), root());
    store.add(createRect({ id: 'child' }), 'f');
    store.remove('f');
    expect(store.getNode('f')).toBeUndefined();
    expect(store.getNode('child')).toBeUndefined();
    expect(children()).toEqual([]);
  });
});

describe('move and reorder', () => {
  beforeEach(() => {
    store.add(createFrame({ id: 'f1' }), root());
    store.add(createFrame({ id: 'f2' }), root());
    store.add(createRect({ id: 'r' }), 'f1');
  });

  it('reparents a node', () => {
    store.move('r', 'f2');
    expect(store.require('f1').children).toEqual([]);
    expect(store.require('f2').children).toEqual(['r']);
    expect(store.require('r').parent).toBe('f2');
  });

  it('reorders within the same parent', () => {
    store.add(createRect({ id: 'a' }), root());
    store.add(createRect({ id: 'b' }), root());
    store.reorder('b', 0);
    expect(children()).toEqual(['b', 'f1', 'f2', 'a']);
  });

  it('refuses to move a node inside its own descendant', () => {
    store.add(createFrame({ id: 'inner' }), 'f1');
    expect(() => store.move('f1', 'inner')).toThrow(/Cannot move/);
  });

  it('refuses to reorder the root', () => {
    expect(() => store.reorder(root(), 0)).toThrow(/root node cannot be reordered/);
  });
});

describe('undo and redo', () => {
  it('walks the full stack back and forth', () => {
    store.add(createRect({ id: 'a', position: { x: 1, y: 1 } }), root());
    store.setPosition('a', { x: 9, y: 9 });

    expect(store.undo()).toBe(true);
    expect(store.require('a').position).toEqual({ x: 1, y: 1 });

    expect(store.undo()).toBe(true);
    expect(store.getNode('a')).toBeUndefined();
    expect(children()).toEqual([]);
    expect(store.canUndo).toBe(false);
    expect(store.undo()).toBe(false);

    expect(store.redo()).toBe(true);
    expect(store.require('a').position).toEqual({ x: 1, y: 1 });
    expect(store.redo()).toBe(true);
    expect(store.require('a').position).toEqual({ x: 9, y: 9 });
    expect(store.canRedo).toBe(false);
  });

  it('restores deletions with their children intact', () => {
    store.add(createFrame({ id: 'f' }), root());
    store.add(createRect({ id: 'c' }), 'f');
    store.remove('f');
    store.undo();
    expect(store.require('f').children).toEqual(['c']);
    expect(store.require('c').parent).toBe('f');
  });

  it('discards the redo branch once a new action lands', () => {
    store.add(createRect({ id: 'a' }), root());
    store.undo();
    expect(store.canRedo).toBe(true);
    store.add(createRect({ id: 'b' }), root());
    expect(store.canRedo).toBe(false);
    expect(children()).toEqual(['b']);
  });

  it('reports labels for the next undo and redo', () => {
    store.add(createRect({ id: 'a' }), root(), undefined, 'Create Rectangle');
    expect(store.undoLabel).toBe('Create Rectangle');
    store.undo();
    expect(store.undoLabel).toBeNull();
    expect(store.redoLabel).toBe('Create Rectangle');
  });
});

describe('transactions', () => {
  it('collapses many mutations into a single undo step', () => {
    store.add(createRect({ id: 'a' }), root());
    const base = store.getHistory().depth;

    store.transact('Nudge', () => {
      store.setPosition('a', { x: 1, y: 1 });
      store.setPosition('a', { x: 2, y: 2 });
      store.setPosition('a', { x: 3, y: 3 });
    });

    expect(store.getHistory().depth).toBe(base + 1);
    expect(store.undoLabel).toBe('Nudge');
    store.undo();
    expect(store.require('a').position).toEqual({ x: 0, y: 0 });
    store.redo();
    expect(store.require('a').position).toEqual({ x: 3, y: 3 });
  });

  it('joins nested transactions into the outermost one', () => {
    store.add(createRect({ id: 'a' }), root());
    const base = store.getHistory().depth;
    store.transact('Outer', () => {
      store.transact('Inner', () => {
        store.setPosition('a', { x: 4, y: 4 });
      });
      store.setLocked('a', true);
    });
    expect(store.getHistory().depth).toBe(base + 1);
    store.undo();
    expect(store.require('a').position).toEqual({ x: 0, y: 0 });
    expect(store.require('a').locked).toBe(false);
  });

  it('produces no history entry when nothing changed', () => {
    const base = store.getHistory().depth;
    store.transact('Noop', () => undefined);
    expect(store.getHistory().depth).toBe(base);
  });
});

describe('history limits', () => {
  it('trims the oldest entries beyond the limit', () => {
    const limited = new DocumentStore({ historyLimit: 3 });
    for (let i = 0; i < 5; i += 1) limited.add(createRect(), limited.rootId);
    expect(limited.getHistory().depth).toBe(3);
    expect(limited.undo()).toBe(true);
    expect(limited.undo()).toBe(true);
    expect(limited.undo()).toBe(true);
    expect(limited.undo()).toBe(false);
  });
});

describe('subscriptions', () => {
  it('notifies subscribers with the affected ids', () => {
    const events: StoreChange[] = [];
    const unsubscribe = store.subscribe((change) => events.push(change));

    store.add(createRect({ id: 'a' }), root());
    store.setPosition('a', { x: 2, y: 2 });
    store.remove('a');

    expect(events.map((e) => e.label)).toEqual(['Add', 'Move', 'Delete']);
    expect(events[0]?.affected).toEqual(['a', root()]);
    expect(events[1]?.affected).toEqual(['a']);
    expect(events[2]?.affected).toEqual([root(), 'a']);

    unsubscribe();
    store.add(createRect({ id: 'b' }), root());
    expect(events).toHaveLength(3);
  });

  it('allows a listener to unsubscribe during dispatch', () => {
    const seen: string[] = [];
    const unsubscribe = store.subscribe(() => {
      seen.push('hit');
      unsubscribe();
    });
    store.add(createRect({ id: 'a' }), root());
    store.add(createRect({ id: 'b' }), root());
    expect(seen).toEqual(['hit']);
  });
});

describe('document level operations', () => {
  it('clears history when a document is replaced', () => {
    store.add(createRect({ id: 'a' }), root());
    const other = new DocumentStore();
    store.replaceDocument(other.document);
    expect(store.canUndo).toBe(false);
    expect(store.rootId).toBe(other.rootId);
  });

  it('emits a change when the document is renamed', () => {
    const labels: string[] = [];
    store.subscribe((c) => labels.push(c.label));
    store.renameDocument('Landing page');
    expect(store.document.name).toBe('Landing page');
    expect(labels).toEqual(['Rename document']);
  });
});

describe('manual transactions', () => {
  it('queues a UI undo request until the open transaction commits', () => {
    store.add(createRect({ id: 'a', position: { x: 0, y: 0 } }), root());
    store.beginTransaction('Drag');
    store.setPosition('a', { x: 12, y: 18 });

    expect(store.undoWhenReady()).toBe(false);
    expect(store.require('a').position).toEqual({ x: 12, y: 18 });

    store.commitTransaction();
    expect(store.require('a').position).toEqual({ x: 0, y: 0 });
    expect(store.canUndo).toBe(true);
    expect(store.undoLabel).toBe('Add');
    expect(store.canRedo).toBe(true);
    expect(store.redoLabel).toBe('Drag');
  });

  it('folds mutations across event turns into a single undo step', () => {
    store.add(createRect({ id: 'a' }), root());
    const base = store.getHistory().depth;

    store.beginTransaction('Drag');
    store.setPosition('a', { x: 1, y: 1 });
    store.setPosition('a', { x: 2, y: 2 });
    store.setPosition('a', { x: 3, y: 3 });
    store.commitTransaction();

    expect(store.getHistory().depth).toBe(base + 1);
    expect(store.undoLabel).toBe('Drag');
    store.undo();
    expect(store.require('a').position).toEqual({ x: 0, y: 0 });
  });

  it('moves many nodes atomically and undoes them together', () => {
    store.add(createRect({ id: 'a', position: { x: 0, y: 0 } }), root());
    store.add(createRect({ id: 'b', position: { x: 10, y: 10 } }), root());
    const base = store.getHistory().depth;

    store.beginTransaction('Move');
    store.setPosition('a', { x: 5, y: 5 });
    store.setPosition('b', { x: 15, y: 15 });
    store.commitTransaction();

    expect(store.getHistory().depth).toBe(base + 1);
    store.undo();
    expect(store.require('a').position).toEqual({ x: 0, y: 0 });
    expect(store.require('b').position).toEqual({ x: 10, y: 10 });
  });

  it('rolls everything back on cancel', () => {
    store.add(createRect({ id: 'a' }), root());
    const base = store.getHistory().depth;

    store.beginTransaction('Drag');
    store.setPosition('a', { x: 9, y: 9 });
    store.add(createRect({ id: 'b' }), root());
    store.cancelTransaction();

    expect(store.getNode('b')).toBeUndefined();
    expect(store.require('a').position).toEqual({ x: 0, y: 0 });
    expect(store.getHistory().depth).toBe(base);
  });

  it('throws on unbalanced commit and cancel', () => {
    expect(() => store.commitTransaction()).toThrow(/matching beginTransaction/);
    expect(() => store.cancelTransaction()).toThrow(/matching beginTransaction/);
  });

  it('renames the open transaction for history', () => {
    store.add(createRect({ id: 'a' }), root());
    store.beginTransaction('Move');
    store.setPosition('a', { x: 5, y: 5 });
    store.relabelTransaction('Duplicate');
    store.commitTransaction();
    expect(store.undoLabel).toBe('Duplicate');
    expect(() => store.relabelTransaction('X')).toThrow(/matching beginTransaction/);
  });
});

describe('move', () => {
  beforeEach(() => {
    store.add(createFrame({ id: 'f', position: { x: 100, y: 0 } }), root());
    store.add(createFrame({ id: 'g', position: { x: 0, y: 50 } }), root());
    store.add(createRect({ id: 'b', position: { x: 10, y: 10 } }), 'f');
  });

  it('keeps the world position when crossing translated parents', () => {
    store.move('b', 'g');
    const node = store.require('b');
    expect(node.parent).toBe('g');
    // World (110, 10) re-expressed in g's space (offset 0, 50).
    expect(node.position).toEqual({ x: 110, y: -40 });
    expect(node.rotation).toBe(0);
  });

  it('keeps the full world matrix when crossing rotated parents', () => {
    store.add(createFrame({ id: 'r', rotation: Math.PI / 2 }), root());
    const before = store.nodes;
    store.move('b', 'r');
    const after = store.nodes;
    expect(store.require('b').parent).toBe('r');
    expect(matrixEquals(worldMatrix(after, 'b'), worldMatrix(before, 'b'), 1e-9)).toBe(true);
  });

  it('leaves position and rotation byte-identical on same-parent reorder', () => {
    store.add(createRect({ id: 'c', position: { x: 30, y: 40 }, rotation: 0.7 }), 'f');
    const before = store.require('b');
    store.move('b', 'f', 1);
    const after = store.require('b');
    expect(store.require('f').children).toEqual(['c', 'b']);
    expect(after.position).toEqual(before.position);
    expect(after.rotation).toBe(before.rotation);
  });

  it('folds a preserving reparent into one undoable entry', () => {
    const depth = store.getHistory().depth;
    store.move('b', 'g');
    expect(store.getHistory().depth).toBe(depth + 1);
    expect(store.undo()).toBe(true);
    expect(store.require('b').parent).toBe('f');
    expect(store.require('b').position).toEqual({ x: 10, y: 10 });
  });
});

describe('line cap patches', () => {
  it('accepts the three cap styles and rejects anything else', () => {
    const line = store.add(createLine({ id: 'cap-line' }), root());
    store.update(line.id, { capStyle: 'round' }, 'Change line cap');
    store.update(line.id, { capStyle: 'projecting' }, 'Change line cap');
    store.update(line.id, { capStyle: 'butt' }, 'Change line cap');
    expect((store.require('cap-line') as { capStyle?: string }).capStyle).toBe('butt');
    expect(() =>
      store.update(line.id, { capStyle: 'angled' } as never, 'Change line cap'),
    ).toThrow(/capStyle/);
  });
});

describe('DocumentStore.add invariants', () => {
  it('rejects unsaveable node payloads without poisoning doc.nodes', () => {
    const before = Object.keys(store.nodes).length;
    expect(() => store.add(createRect({ id: 'bad-name', name: '   ' }), root())).toThrow(RangeError);
    expect(() =>
      store.add(createRect({ id: 'bad-pos', position: { x: Number.NaN, y: 0 } }), root()),
    ).toThrow(RangeError);
    expect(() =>
      store.add(createRect({ id: 'bad-size', size: { width: -10, height: 20 } }), root()),
    ).toThrow(RangeError);
    expect(() => store.add(createRect({ id: 'bad-rot', rotation: Number.POSITIVE_INFINITY }), root())).toThrow(
      RangeError,
    );
    expect(() => store.add(createRect({ id: 'bad-op', opacity: 1.5 }), root())).toThrow(RangeError);
    expect(() => store.add(createText({ id: 'bad-fs', fontSize: 0 }), root())).toThrow(RangeError);
    expect(Object.keys(store.nodes)).toHaveLength(before);
  });
});
