import { describe, expect, it } from 'vitest';
import { loadDocument, saveDocument } from './persistence';
import { DocumentStore } from './store';
import {
  createDocumentWithArtboard,
  DOCUMENT_PRESETS,
  isValidArtboardSize,
  MAX_ARTBOARD_DIMENSION,
} from './templates';

function specFor(width: number, height: number) {
  return {
    documentName: 'Untitled',
    artboardName: 'Custom',
    width,
    height,
  } as const;
}

describe('new document templates and lifecycle savepoints', () => {
  it('creates every preset with one selected artboard and round-trips it', () => {
    for (const preset of DOCUMENT_PRESETS) {
      const result = createDocumentWithArtboard({
        documentName: preset.id === 'blank' ? 'Untitled' : preset.name,
        artboardName: preset.name,
        width: preset.width,
        height: preset.height,
      });
      const root = result.document.nodes[result.document.rootId];
      const artboard = result.document.nodes[result.artboardId];
      if (root === undefined || artboard === undefined) throw new Error('template node missing');

      expect(root.children).toEqual([result.artboardId]);
      expect(artboard.parent).toBe(root.id);
      expect(artboard.type).toBe('frame');
      expect(artboard.size).toEqual({ width: preset.width, height: preset.height });
      expect(loadDocument(saveDocument(result.document))).toEqual(result.document);
    }
  });

  it('validates custom dimensions as positive whole numbers up to the hard limit', () => {
    expect(isValidArtboardSize(1, 1)).toBe(true);
    expect(isValidArtboardSize(MAX_ARTBOARD_DIMENSION, MAX_ARTBOARD_DIMENSION)).toBe(true);
    expect(isValidArtboardSize(0, 100)).toBe(false);
    expect(isValidArtboardSize(100.5, 100)).toBe(false);
    expect(isValidArtboardSize(MAX_ARTBOARD_DIMENSION + 1, 100)).toBe(false);
    expect(() => createDocumentWithArtboard(specFor(-1, 100))).toThrow(/positive integers/);
  });

  it('starts clean, becomes dirty on commit, and returns clean when undo reaches the savepoint', () => {
    const result = createDocumentWithArtboard(specFor(1920, 1080));
    const store = new DocumentStore({ document: result.document });

    expect(store.isDirty).toBe(false);
    store.setName(result.artboardId, 'Renamed artboard');
    expect(store.isDirty).toBe(true);
    expect(store.undo()).toBe(true);
    expect(store.isDirty).toBe(false);
    expect(store.redo()).toBe(true);
    expect(store.isDirty).toBe(true);

    store.markSaved();
    expect(store.isDirty).toBe(false);
    store.setOpacity(result.artboardId, 0.8);
    expect(store.isDirty).toBe(true);
    store.undo();
    expect(store.isDirty).toBe(false);
  });

  it('loads a new document through the normal store path as a clean document', () => {
    const result = createDocumentWithArtboard({
      documentName: 'Desktop',
      artboardName: 'Desktop',
      width: 1920,
      height: 1080,
    });
    const store = new DocumentStore();
    store.loadSerialized(saveDocument(result.document));

    expect(store.isDirty).toBe(false);
    expect(store.document).toEqual(result.document);
    expect(store.getHistory().depth).toBe(0);
  });
});
