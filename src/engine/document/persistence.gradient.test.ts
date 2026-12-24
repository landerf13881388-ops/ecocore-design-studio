import { beforeEach, describe, expect, it } from 'vitest';
import { createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import { DocumentStore } from '../document/store';
import { DocumentFormatError, loadDocument, saveDocument } from './persistence';

beforeEach(() => {
  resetIdCounter(0);
});

const LINEAR_GRADIENT_FILL = {
  type: 'gradient' as const,
  opacity: 0.9,
  gradient: { type: 'linear' as const, start: { x: 0, y: 0 }, end: { x: 1, y: 1 } },
  stops: [
    { position: 0, color: '#FF0000', alpha: 1 },
    { position: 0.5, color: '#00FF00', alpha: 0.4 },
    { position: 1, color: '#0000FF', alpha: 1 },
  ],
};

const RADIAL_GRADIENT_FILL = {
  type: 'gradient' as const,
  opacity: 1,
  gradient: { type: 'radial' as const, center: { x: 0.5, y: 0.5 }, radius: 0.75 },
  stops: [
    { position: 0, color: '#FFFFFF', alpha: 1 },
    { position: 1, color: '#000000', alpha: 0 },
  ],
};

function storeWithFill(fill: unknown): DocumentStore {
  const store = new DocumentStore();
  store.add(createRect({ id: 'rect', size: { width: 120, height: 80 } }), store.rootId);
  store.update('rect', { fills: [fill] as never }, 'Set fill');
  return store;
}

describe('gradient persistence', () => {
  it('round-trips a linear gradient through save and load', () => {
    const store = storeWithFill(LINEAR_GRADIENT_FILL);
    const file = JSON.parse(saveDocument(store.document));
    const loaded = loadDocument(JSON.stringify(file));
    const node = loaded.nodes['rect'];
    expect(node?.fills[0]).toEqual(LINEAR_GRADIENT_FILL);
  });

  it('round-trips a radial gradient with beyond-edge geometry', () => {
    const store = storeWithFill(RADIAL_GRADIENT_FILL);
    const file = JSON.parse(saveDocument(store.document));
    const loaded = loadDocument(JSON.stringify(file));
    expect(loaded.nodes['rect']?.fills[0]).toEqual(RADIAL_GRADIENT_FILL);
  });

  it('keeps legacy solid-only files loading exactly as before', () => {
    const store = storeWithFill({ type: 'solid', color: '#123456', opacity: 1 });
    const file = JSON.parse(saveDocument(store.document));
    const loaded = loadDocument(JSON.stringify(file));
    expect(loaded.nodes['rect']?.fills[0]).toEqual({ type: 'solid', color: '#123456', opacity: 1 });
  });

  it.each([
    ['unknown gradient type', { type: 'gradient', opacity: 1, gradient: { type: 'angular' }, stops: [] }],
    ['non-finite stop position', {
      type: 'gradient',
      opacity: 1,
      gradient: { type: 'linear', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } },
      stops: [{ position: 'NaN', color: '#000000', alpha: 1 }],
    }],
    ['empty stops', {
      type: 'gradient',
      opacity: 1,
      gradient: { type: 'linear', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } },
      stops: [],
    }],
    ['stop alpha out of range', {
      type: 'gradient',
      opacity: 1,
      gradient: { type: 'linear', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } },
      stops: [{ position: 0, color: '#000000', alpha: 2 }],
    }],
    ['zero radial radius', {
      type: 'gradient',
      opacity: 1,
      gradient: { type: 'radial', center: { x: 0.5, y: 0.5 }, radius: 0 },
      stops: [{ position: 0, color: '#000000', alpha: 1 }],
    }],
    ['paint opacity out of range', {
      type: 'gradient',
      opacity: 1.5,
      gradient: { type: 'linear', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } },
      stops: [{ position: 0, color: '#000000', alpha: 1 }],
    }],
  ])('rejects a corrupt file: %s', (_name, fill) => {
    const store = storeWithFill({ type: 'solid', color: '#123456', opacity: 1 });
    const file = JSON.parse(saveDocument(store.document)) as Record<string, unknown>;
    const nodes = file.document as Record<string, unknown>;
    const rect = (nodes.nodes as Record<string, unknown>)['rect'] as Record<string, unknown>;
    rect.fills = [fill];
    expect(() => loadDocument(JSON.stringify(file))).toThrow(DocumentFormatError);
  });
});
