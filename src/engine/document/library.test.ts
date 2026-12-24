import { beforeEach, describe, expect, it } from 'vitest';
import { AssetStore } from '../assets/asset-store';
import { createImage } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import { createDocument, type LibraryEntry } from './document';
import { DocumentFormatError, loadDocument, saveDocument } from './persistence';
import { DocumentStore } from './store';
import { openStudioContainer } from './container';

beforeEach(() => {
  resetIdCounter(0);
});

const PNG_BYTES = new Uint8Array([0, 1, 2, 3, 250, 251, 252]);

function entry(partial: Partial<LibraryEntry> & { assetId: string }): LibraryEntry {
  return {
    name: 'asset',
    mime: 'image/png',
    width: 2,
    height: 3,
    byteLength: PNG_BYTES.byteLength,
    ...partial,
  };
}

async function storeWithLibraryAsset(): Promise<{ store: DocumentStore; assetId: string }> {
  const assets = new AssetStore();
  const metadata = await assets.register(new Blob([PNG_BYTES], { type: 'image/png' }), {
    width: 2,
    height: 3,
  });
  const store = new DocumentStore({ assetStore: assets, document: createDocument() });
  store.addToLibrary([
    entry({ assetId: metadata.assetId, mime: metadata.mime, byteLength: metadata.byteLength }),
  ]);
  return { store, assetId: metadata.assetId };
}

describe('v47 document library through the store', () => {
  it('adds entries, emits, and marks the document dirty', () => {
    const store = new DocumentStore({ document: createDocument() });
    const events: string[] = [];
    const release = store.subscribe((change) => events.push(change.label));
    const revisionBefore = store.isDirty;

    const fresh = store.addToLibrary([entry({ assetId: 'sha256:aaa' })]);

    expect(fresh).toHaveLength(1);
    expect(store.library.map((item) => item.assetId)).toEqual(['sha256:aaa']);
    expect(events).toContain('Add to assets');
    expect(revisionBefore).toBe(false);
    expect(store.isDirty).toBe(true);
    release();
  });

  it('deduplicates by content address — importing the same file twice keeps one entry', () => {
    const store = new DocumentStore({ document: createDocument() });
    store.addToLibrary([entry({ assetId: 'sha256:aaa', name: 'first' })]);
    const second = store.addToLibrary([entry({ assetId: 'sha256:aaa', name: 'second' })]);
    expect(second).toHaveLength(0);
    expect(store.library).toHaveLength(1);
    expect(store.library[0]?.name).toBe('first');
  });

  it('returns nothing when every entry is already present (no dirtying no-op)', () => {
    const store = new DocumentStore({ document: createDocument() });
    store.addToLibrary([entry({ assetId: 'sha256:aaa' })]);
    const before = store.document;
    expect(store.addToLibrary([entry({ assetId: 'sha256:aaa' })])).toHaveLength(0);
    expect(store.document).toBe(before);
  });

  it('removes entries and lets the AssetStore collect bytes that lost their last reference', async () => {
    const { store, assetId } = await storeWithLibraryAsset();
    expect(store.assetStore.has(assetId)).toBe(true);

    const removed = store.removeFromLibrary([assetId, 'sha256:unknown']);

    expect(removed.map((item) => item.assetId)).toEqual([assetId]);
    expect(store.library).toHaveLength(0);
    // The library 'document' retain was the only reference — release must
    // hand the bytes back to the runtime LRU accounting.
    expect(store.assetStore.has(assetId)).toBe(false);
  });

  it('keeps bytes alive while a placed image still references a removed entry', async () => {
    const { store, assetId } = await storeWithLibraryAsset();
    store.add(
      createImage({
        id: 'placed',
        src: '',
        assetId,
        size: { width: 2, height: 3 },
      }),
      store.rootId,
    );

    store.removeFromLibrary([assetId]);

    // The node's own 'document' retain now holds the bytes.
    expect(store.assetStore.has(assetId)).toBe(true);
  });

  it('keeps library entries outside undo history', async () => {
    const { store } = await storeWithLibraryAsset();
    const depthBefore = store.getHistory().depth;

    store.addToLibrary([entry({ assetId: 'sha256:zzz' })]);
    expect(store.getHistory().depth).toBe(depthBefore);
    expect(store.undo()).toBe(false);
    expect(store.library.map((item) => item.assetId)).toEqual(
      expect.arrayContaining(['sha256:zzz']),
    );
  });

  it('v50: renames an entry, marks dirty, emits, and stays out of undo', async () => {
    const { store, assetId } = await storeWithLibraryAsset();
    store.markSaved(); // clean slate — only the rename may dirty it
    const events: string[] = [];
    const release = store.subscribe((change) => events.push(change.label));

    expect(store.renameLibraryEntry(assetId, 'hero shot')).toBe(true);
    expect(store.library[0]?.name).toBe('hero shot');
    expect(store.isDirty).toBe(true);
    expect(events).toContain('Rename asset');
    expect(store.undo()).toBe(false);
    expect(store.library[0]?.name).toBe('hero shot');

    // A no-op rename (same name, blanks, or unknown id) changes nothing.
    expect(store.renameLibraryEntry(assetId, 'hero shot')).toBe(false);
    expect(store.renameLibraryEntry(assetId, '   ')).toBe(false);
    expect(store.renameLibraryEntry('sha256:nope', 'x')).toBe(false);
    expect(store.library[0]?.name).toBe('hero shot');

    release();
  });
});

describe('v47 library persistence', () => {
  it('round-trips library entries through saveDocument/loadDocument', () => {
    const doc = createDocument();
    const withLibrary = { ...doc, library: [entry({ assetId: 'sha256:round' })] };
    const restored = loadDocument(saveDocument(withLibrary));
    expect(restored.library).toHaveLength(1);
    expect(restored.library[0]).toEqual(entry({ assetId: 'sha256:round' }));
  });

  it('loads an older document without a library field as an empty library', () => {
    const doc = createDocument();
    const parsed: unknown = JSON.parse(saveDocument(doc));
    const stripped = parsed as { document: Record<string, unknown> };
    delete stripped.document.library;
    const restored = loadDocument(JSON.stringify(stripped));
    expect(restored.library).toEqual([]);
  });

  it.each([
    ['non-array library', { library: { assetId: 'x' } }],
    [
      'entry with negative width',
      { library: [{ assetId: 'sha256:a', name: 'n', mime: 'image/png', width: -1, height: 2, byteLength: 3 }] },
    ],
    [
      'entry missing byteLength',
      { library: [{ assetId: 'sha256:a', name: 'n', mime: 'image/png', width: 1, height: 2 }] },
    ],
    [
      'entry with empty assetId',
      { library: [{ assetId: '', name: 'n', mime: 'image/png', width: 1, height: 2, byteLength: 0 }] },
    ],
  ])('rejects a malformed persisted library: %s', (_name, library) => {
    const doc = createDocument();
    const parsed: unknown = JSON.parse(saveDocument(doc));
    const target = parsed as { document: Record<string, unknown> };
    target.document.library = library;
    expect(() => loadDocument(JSON.stringify(parsed))).toThrow(DocumentFormatError);
  });

  it('prunes library entries whose bytes did not survive a JSON round trip', () => {
    const doc = createDocument();
    const withLibrary = { ...doc, library: [entry({ assetId: 'sha256:ghost' })] };
    const store = new DocumentStore();
    store.loadSerialized(JSON.stringify(withLibrary));
    // No AssetStore bytes exist for 'sha256:ghost' — the entry is dead weight.
    expect(store.library).toEqual([]);
  });

  it('keeps library entries whose bytes are present after a load', async () => {
    const { store, assetId } = await storeWithLibraryAsset();
    const serialized = JSON.stringify(store.document);
    const reopened = new DocumentStore({ assetStore: store.assetStore });
    reopened.loadSerialized(serialized);
    expect(reopened.library.map((item) => item.assetId)).toEqual([assetId]);
  });
});

describe('v47 library inside the .studio container', () => {
  it('embeds library-only asset bytes and restores the entries on open', async () => {
    const { store, assetId } = await storeWithLibraryAsset();
    const blob = await store.serializeContainer();

    const reopened = new DocumentStore();
    await reopened.loadContainer(blob);

    expect(reopened.library.map((item) => item.assetId)).toEqual([assetId]);
    expect(reopened.assetStore.has(assetId)).toBe(true);
    const source = await reopened.assetStore.getSource(assetId);
    expect(source).not.toBeNull();
    expect(new Uint8Array(await (source as Blob).arrayBuffer())).toEqual(PNG_BYTES);
  });

  it('shares one manifest entry when an asset is both placed and in the library', async () => {
    const assets = new AssetStore();
    const metadata = await assets.register(new Blob([PNG_BYTES], { type: 'image/png' }), {
      width: 2,
      height: 3,
    });
    const store = new DocumentStore({ assetStore: assets, document: createDocument() });
    store.addToLibrary([
      entry({ assetId: metadata.assetId, mime: metadata.mime, byteLength: metadata.byteLength }),
    ]);
    store.add(
      createImage({ id: 'placed', src: '', assetId: metadata.assetId, size: { width: 2, height: 3 } }),
      store.rootId,
    );

    const blob = await store.serializeContainer();
    const reopened = new DocumentStore();
    await reopened.loadContainer(blob);

    expect(reopened.library.map((item) => item.assetId)).toEqual([metadata.assetId]);
    expect(reopened.require('placed').type).toBe('image');
  });

  it('refuses to save a library entry whose bytes are gone', async () => {
    // A library entry that no AssetStore can back (e.g. a hand-edited file)
    // must fail the save loudly instead of writing a manifest entry whose
    // bytes do not exist.
    const stripped = new DocumentStore({ document: createDocument() });
    stripped.addToLibrary([entry({ assetId: 'sha256:ghost' })]);
    await expect(stripped.serializeContainer()).rejects.toThrow(/ghost/);
  });

  it('restores library entries through openStudioContainer directly', async () => {
    const { store, assetId } = await storeWithLibraryAsset();
    const blob = await store.serializeContainer();
    const opened = await openStudioContainer(blob, new AssetStore());
    expect(opened.document.library.map((item) => item.assetId)).toEqual([assetId]);
    expect(opened.assetIds).toContain(assetId);
  });
});
