import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFrame, createImage, createLine, createPath, createRect, createText } from '../scene/factory';
import { idOrdinal, resetIdCounter } from '../scene/ids';
import type { DesignDocument } from './document';
import { DocumentStore } from './store';
import {
  CURRENT_SCHEMA_VERSION,
  DOCUMENT_FORMAT,
  DocumentFormatError,
  UnsupportedDocumentVersionError,
  loadDocument,
  migrateDocument,
  migrateDocumentWithReport,
  saveDocument,
} from './persistence';

const LEGACY_M5_FIXTURE = readFileSync(
  new URL('./fixtures/legacy-m5-component-instance.json', import.meta.url),
  'utf8',
);

beforeEach(() => {
  resetIdCounter(0);
});

function createLinkedDocumentStore(): DocumentStore {
  const store = new DocumentStore();
  const source = store.add(
    createFrame({ id: 'source', name: 'Card', size: { width: 240, height: 120 } }),
    store.rootId,
  );
  store.add(createRect({ id: 'source-child', name: 'Body' }), source.id);
  const definition = store.createComponent(source.id);
  store.add(createFrame({ id: 'instance-board', isArtboard: true }), store.rootId);
  const instanceId = store.createInstance(definition.id, 'instance-board', { x: 320, y: 40 });
  store.setName(instanceId, 'Local card');
  return store;
}

describe('versioned document persistence', () => {
  it('round-trips component, instance and override metadata without loss', () => {
    const source = createLinkedDocumentStore();
    const serialized = saveDocument(source.document);
    const envelope = JSON.parse(serialized) as {
      format: string;
      schemaVersion: number;
      document: unknown;
    };

    expect(envelope.format).toBe(DOCUMENT_FORMAT);
    expect(envelope.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(loadDocument(serialized)).toEqual(source.document);
    expect(saveDocument(loadDocument(serialized))).toBe(serialized);
  });

  it('round-trips valid instance parents and rejects an artboard-invalid parent', () => {
    const store = new DocumentStore();
    const board = store.add(
      createFrame({ id: 'containment-board', isArtboard: true, size: { width: 300, height: 200 } }),
      store.rootId,
    );
    const source = store.add(createRect({ id: 'containment-source' }), store.rootId);
    const component = store.createComponent(source.id);
    const instanceId = store.createInstance(component.id, board.id, { x: 40, y: 50 });
    const serialized = store.serialize();
    const loaded = loadDocument(serialized);
    expect(loaded.nodes[instanceId]?.parent).toBe(board.id);

    const invalid = structuredClone(store.document) as unknown as DesignDocument;
    const mutable = invalid as unknown as {
      rootId: string;
      nodes: Record<string, { parent: string | null; children: string[] }>;
    };
    const root = mutable.nodes[mutable.rootId];
    const invalidBoard = mutable.nodes[board.id];
    const invalidInstance = mutable.nodes[instanceId];
    if (root === undefined || invalidBoard === undefined || invalidInstance === undefined) {
      throw new Error('expected containment nodes');
    }
    invalidBoard.children = invalidBoard.children.filter((id) => id !== instanceId);
    root.children = [...root.children, instanceId];
    invalidInstance.parent = invalid.rootId;
    const invalidFile = JSON.stringify({
      format: DOCUMENT_FORMAT,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      document: invalid,
    });
    expect(() => loadDocument(invalidFile)).toThrow(/inside an artboard/);
    expect(() => saveDocument(invalid)).toThrow(/inside an artboard/);
  });

  it('loads a captured pre-envelope M5 file with component and instance data', () => {
    const loaded = loadDocument(LEGACY_M5_FIXTURE);
    const instance = Object.values(loaded.nodes).find((node) => node.instanceOf !== undefined);

    const component = Object.values(loaded.components)[0];
    expect(component?.structureVersion).toBe(0);
    expect(Object.keys(loaded.components)).toHaveLength(1);
    expect(instance?.instanceId).toBeDefined();
    expect(instance?.instanceSourceId).toBe('source-card');
    expect(instance?.instanceStructureVersion).toBe(0);
    expect(instance?.instanceStructuralOverride).toBe(false);
    expect(instance?.instanceOverrideKeys).toEqual(['name']);
  });

  it('migrates a legacy raw document by adding the missing component table', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'legacy-rect' }), store.rootId);
    const { components: _components, ...legacyDocument } = store.document;

    const loaded = loadDocument(JSON.stringify(legacyDocument));

    expect(loaded.components).toEqual({});
    expect(loaded.nodes).toEqual(store.document.nodes);
  });

  it('reports legacy Instance relocation and emits a load-time warning', () => {
    const store = new DocumentStore();
    const source = store.add(createFrame({ id: 'legacy-source' }), store.rootId);
    const board = store.add(
      createFrame({ id: 'legacy-board', isArtboard: true }),
      store.rootId,
    );
    const component = store.createComponent(source.id);
    const instance = store.createInstance(component.id, board.id);
    const legacy = structuredClone(store.document) as unknown as {
      rootId: string;
      nodes: Record<string, { parent: string | null; children: string[]; isArtboard?: boolean }>;
    };
    const root = legacy.nodes[legacy.rootId];
    const legacySource = legacy.nodes[source.id];
    const legacyBoard = legacy.nodes[board.id];
    const legacyInstance = legacy.nodes[instance];
    if (root === undefined || legacySource === undefined || legacyBoard === undefined || legacyInstance === undefined) {
      throw new Error('expected legacy containment nodes');
    }
    // Pre-v5 root-level frames were inferred as Artboards. The Instance is
    // deliberately put back at the document root to exercise deterministic
    // repair into the first available Artboard.
    delete legacySource.isArtboard;
    delete legacyBoard.isArtboard;
    legacyBoard.children = legacyBoard.children.filter((id) => id !== instance);
    root.children = [...root.children, instance];
    legacyInstance.parent = legacy.rootId;

    const report = migrateDocumentWithReport(legacy);
    expect(report.repairs).toEqual([
      `Instance ${instance} moved from the document root into Artboard ${source.id}.`,
    ]);
    expect(report.document.nodes[instance]?.parent).toBe(source.id);

    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const loaded = loadDocument(JSON.stringify(legacy));
      expect(loaded.nodes[instance]?.parent).toBe(source.id);
      expect(warning).toHaveBeenCalledWith(
        `[Studio] Legacy document repair: Instance ${instance} moved from the document root into Artboard ${source.id}.`,
      );
    } finally {
      warning.mockRestore();
    }
  });

  it('accepts an explicitly enveloped version zero document', () => {
    const store = new DocumentStore();
    const { components: _components, ...legacyDocument } = store.document;
    const serialized = JSON.stringify({
      format: DOCUMENT_FORMAT,
      schemaVersion: 0,
      document: legacyDocument,
    });

    expect(loadDocument(serialized)).toEqual(store.document);
  });

  it('allows an empty text node while the inline editor is active', () => {
    const store = new DocumentStore();
    const text = store.add(createText({ id: 'empty-text', text: '' }), store.rootId);

    expect(store.serialize()).toContain('"text": ""');
    expect(loadDocument(store.serialize()).nodes[text.id]).toEqual(text);
  });

  it('round-trips an imported image source, fit mode and corner radius', () => {
    const store = new DocumentStore();
    const image = store.add(
      createImage({
        id: 'photo',
        src: 'data:image/png;base64,AA==',
        fit: 'contain',
        size: { width: 240, height: 160 },
        cornerRadius: 20,
      }),
      store.rootId,
    );

    const loaded = loadDocument(store.serialize());
    expect(loaded.nodes[image.id]).toEqual(image);
    expect(saveDocument(loaded)).toBe(store.serialize());
  });

  it('round-trips independent corner radii and rejects malformed arrays', () => {
    const store = new DocumentStore();
    const box = store.add(
      createRect({
        id: 'mixed-corners',
        size: { width: 200, height: 120 },
        cornerRadius: 16,
        cornerRadii: [16, 8, 0, 12],
      }),
      store.rootId,
    );

    const loaded = loadDocument(store.serialize());
    expect(loaded.nodes[box.id]?.cornerRadii).toEqual([16, 8, 0, 12]);
    expect(saveDocument(loaded)).toBe(store.serialize());

    // Malformed radii arrays fail validation with a precise path.
    const envelope = JSON.parse(store.serialize()) as { document: { nodes: Record<string, unknown> } };
    envelope.document.nodes['mixed-corners'] = {
      ...(envelope.document.nodes['mixed-corners'] as Record<string, unknown>),
      cornerRadii: [1, 2, 3],
    };
    expect(() => loadDocument(JSON.stringify(envelope))).toThrow(/cornerRadii/);
  });

  it('persists an asset-backed image without writing a legacy source', () => {
    const store = new DocumentStore();
    const image = store.add(
      createImage({
        id: 'asset-photo',
        src: '',
        assetId: 'sha256:asset-photo',
        assetMetadata: {
          mime: 'image/jpeg',
          byteLength: 1234,
          width: 1920,
          height: 1080,
        },
      }),
      store.rootId,
    );

    const serialized = store.serialize();
    const parsed = JSON.parse(serialized) as { document: { nodes: Record<string, Record<string, unknown>> } };
    expect(parsed.document.nodes[image.id]?.assetId).toBe('sha256:asset-photo');
    expect(parsed.document.nodes[image.id]).not.toHaveProperty('src');

    const loaded = loadDocument(serialized);
    const loadedImage = loaded.nodes[image.id];
    expect(loadedImage?.type).toBe('image');
    if (loadedImage?.type === 'image') {
      expect(loadedImage.assetId).toBe('sha256:asset-photo');
      expect(loadedImage.src).toBeUndefined();
    }
  });

  it('round-trips multi-contour paths and migrates legacy single-contour paths', () => {
    const store = new DocumentStore();
    const path = store.add(
      createPath({
        id: 'multi-contour',
        contours: [
          {
            points: [
              { x: 0, y: 0 },
              { x: 100, y: 0 },
              { x: 100, y: 100 },
              { x: 0, y: 100 },
            ],
            closed: true,
          },
          {
            points: [
              { x: 25, y: 25 },
              { x: 25, y: 75 },
              { x: 75, y: 75 },
              { x: 75, y: 25 },
            ],
            closed: true,
          },
        ],
        fills: [{ type: 'solid', color: '#123456', opacity: 1 }],
        strokes: [],
      }),
      store.rootId,
    );

    const serialized = store.serialize();
    const loaded = loadDocument(serialized);
    const loadedPath = loaded.nodes[path.id];
    if (loadedPath?.type !== 'path') throw new Error('expected a multi-contour path');
    expect(loadedPath.contours).toHaveLength(2);
    expect(loadedPath.points).toEqual(loadedPath.contours[0]?.points);
    expect(saveDocument(loaded)).toBe(serialized);

    const legacy = JSON.parse(serialized) as {
      format: string;
      schemaVersion: number;
      document: { nodes: Record<string, Record<string, unknown>> };
    };
    legacy.schemaVersion = CURRENT_SCHEMA_VERSION - 1;
    const legacyPath = legacy.document.nodes[path.id];
    if (legacyPath === undefined || path.type !== 'path') throw new Error('expected legacy path');
    legacyPath.points = path.points;
    legacyPath.closed = path.closed;
    delete legacyPath.contours;
    const migrated = loadDocument(JSON.stringify(legacy));
    const migratedPath = migrated.nodes[path.id];
    if (migratedPath?.type !== 'path') throw new Error('expected migrated path');
    expect(migratedPath.contours).toEqual([
      { points: migratedPath.points, closed: migratedPath.closed },
    ]);
  });

  it('round-trips the v36.8 shapeKind marker and rejects unknown kinds', () => {
    const store = new DocumentStore();
    const star = store.add(
      createPath({
        id: 'shape-star',
        shapeKind: 'star',
        contours: [
          {
            points: [
              { x: 0, y: 0 },
              { x: 100, y: 50 },
              { x: 0, y: 100 },
            ],
            closed: true,
          },
        ],
        fills: [{ type: 'solid', color: '#D9D9D9', opacity: 1 }],
        strokes: [],
      }),
      store.rootId,
    );

    const serialized = store.serialize();
    const loaded = loadDocument(serialized);
    const loadedStar = loaded.nodes[star.id];
    if (loadedStar?.type !== 'path') throw new Error('expected a path node');
    expect(loadedStar.shapeKind).toBe('star');
    expect(saveDocument(loaded)).toBe(serialized);

    // Hand-edited or older-hopeful files cannot smuggle an unknown kind in.
    const broken = JSON.parse(serialized) as {
      document: { nodes: Record<string, Record<string, unknown>> };
    };
    const node = broken.document.nodes[star.id];
    if (node === undefined) throw new Error('node missing');
    node.shapeKind = 'not-a-shape';
    expect(() => loadDocument(JSON.stringify(broken))).toThrow(/shapeKind/);
  });

  it('rejects a current path without contours or with malformed contour points', () => {
    const store = new DocumentStore();
    const path = store.add(createPath({ id: 'path-to-break' }), store.rootId);
    const parsed = JSON.parse(store.serialize()) as {
      format: string;
      schemaVersion: number;
      document: { nodes: Record<string, Record<string, unknown>> };
    };
    delete parsed.document.nodes[path.id]?.contours;
    expect(() => loadDocument(JSON.stringify(parsed))).toThrow(/contours/);

    const malformed = JSON.parse(store.serialize()) as {
      document: { nodes: Record<string, { contours: Array<{ points: unknown[]; closed: boolean }> }> };
    };
    const contours = malformed.document.nodes[path.id]?.contours;
    if (contours === undefined) throw new Error('expected path contours');
    contours[0]!.points = [{ x: 0, y: Number.NaN }];
    expect(() => loadDocument(JSON.stringify(malformed))).toThrow(/at least two points/);
  });

  it('round-trips typed variables, aliases and node bindings', () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'token-card' }), store.rootId);
    const base = store.createVariable({ name: 'Brand', type: 'color', value: '#123456' });
    const alias = store.createToken({
      name: 'Surface',
      type: 'color',
      value: '#000000',
      aliasOf: base.id,
    });
    store.bindVariable(rect.id, 'fill.color', alias.id);

    const serialized = store.serialize();
    const loaded = loadDocument(serialized);

    expect(loaded.variables).toEqual(store.variables);
    expect(loaded.nodes[rect.id]?.variableBindings?.['fill.color']).toBe(alias.id);
    expect(saveDocument(loaded)).toBe(serialized);
  });

  it('migrates a v2 envelope without variables to v4 with an empty variable table', () => {
    const store = new DocumentStore();
    const legacy = structuredClone(store.document) as unknown as Record<string, unknown>;
    delete legacy.variables;

    const loaded = loadDocument(
      JSON.stringify({
        format: DOCUMENT_FORMAT,
        schemaVersion: 2,
        document: legacy,
      }),
    );

    expect(loaded.variables).toEqual({});
  });

  it('migrates a v1 envelope to v4 without making a valid instance stale', () => {
    const loaded = loadDocument(
      JSON.stringify({
        format: DOCUMENT_FORMAT,
        schemaVersion: 1,
        document: JSON.parse(LEGACY_M5_FIXTURE) as unknown,
      }),
    );
    const instance = Object.values(loaded.nodes).find((node) => node.instanceOf !== undefined);

    expect(instance?.instanceStructureVersion).toBe(0);
    expect(instance?.instanceStructuralOverride).toBe(false);
  });

  it('rejects malformed JSON, broken links and future schema versions', () => {
    expect(() => loadDocument('{not json')).toThrow(DocumentFormatError);
    expect(() =>
      loadDocument(
        JSON.stringify({
          format: DOCUMENT_FORMAT,
          schemaVersion: CURRENT_SCHEMA_VERSION + 1,
          document: {},
        }),
      ),
    ).toThrow(UnsupportedDocumentVersionError);

    const store = new DocumentStore();
    const broken = structuredClone(store.document) as unknown as {
      rootId: string;
      nodes: Record<string, { children: string[] }>;
    };
    const brokenRoot = broken.nodes[broken.rootId];
    if (brokenRoot === undefined) throw new Error('expected a document root');
    brokenRoot.children = ['missing-child'];
    expect(() => loadDocument(JSON.stringify(broken))).toThrow(DocumentFormatError);
  });

  it('leaves the live document unchanged when a future schema version is rejected', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'future-version-guard' }), store.rootId);
    store.markSaved();
    const before = store.serialize();

    expect(() =>
      store.loadSerialized(
        JSON.stringify({
          format: DOCUMENT_FORMAT,
          schemaVersion: CURRENT_SCHEMA_VERSION + 1,
          document: {},
        }),
      ),
    ).toThrow(UnsupportedDocumentVersionError);

    expect(store.serialize()).toBe(before);
    expect(store.getNode('future-version-guard')).toBeDefined();
    expect(store.isDirty).toBe(false);
  });

  it('rejects non-finite and invalid numeric values', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'numeric' }), store.rootId);

    const negativeSize = structuredClone(store.document) as unknown as {
      nodes: Record<string, { size: { width: number; height: number } }>;
    };
    const negativeNode = negativeSize.nodes.numeric;
    if (negativeNode === undefined) throw new Error('expected numeric node');
    negativeNode.size.width = -1;
    expect(() => loadDocument(JSON.stringify(negativeSize))).toThrow(/width/);

    const invalidOpacity = structuredClone(store.document) as unknown as {
      nodes: Record<string, { opacity: number }>;
    };
    const opacityNode = invalidOpacity.nodes.numeric;
    if (opacityNode === undefined) throw new Error('expected numeric node');
    opacityNode.opacity = 2;
    expect(() => loadDocument(JSON.stringify(invalidOpacity))).toThrow(/opacity/);

    const nonFinite = structuredClone(store.document) as unknown as {
      nodes: Record<string, { position: { x: number; y: number } }>;
    };
    const nonFiniteNode = nonFinite.nodes.numeric;
    if (nonFiniteNode === undefined) throw new Error('expected numeric node');
    nonFiniteNode.position.x = Number.NaN;
    expect(() => migrateDocument(nonFinite)).toThrow(/position.x/);
    nonFiniteNode.position.x = Number.POSITIVE_INFINITY;
    expect(() => migrateDocument(nonFinite)).toThrow(/position.x/);
  });

  it('rejects parent cycles and dangling instance component references', () => {
    const cycleStore = new DocumentStore();
    cycleStore.add(createFrame({ id: 'cycle-a' }), cycleStore.rootId);
    cycleStore.add(createFrame({ id: 'cycle-b' }), cycleStore.rootId);
    const cycle = structuredClone(cycleStore.document) as unknown as {
      rootId: string;
      nodes: Record<string, { parent: string | null; children: string[] }>;
    };
    const cycleRoot = cycle.nodes[cycle.rootId];
    const cycleA = cycle.nodes['cycle-a'];
    const cycleB = cycle.nodes['cycle-b'];
    if (cycleRoot === undefined || cycleA === undefined || cycleB === undefined) {
      throw new Error('expected cycle nodes');
    }
    cycleRoot.children = [];
    cycleA.parent = 'cycle-b';
    cycleA.children = ['cycle-b'];
    cycleB.parent = 'cycle-a';
    cycleB.children = ['cycle-a'];
    expect(() => loadDocument(JSON.stringify(cycle))).toThrow(/cycle/);

    const linked = createLinkedDocumentStore();
    const dangling = structuredClone(linked.document) as unknown as {
      components: Record<string, unknown>;
    };
    const componentId = Object.keys(dangling.components)[0];
    if (componentId === undefined) throw new Error('expected a component');
    delete dangling.components[componentId];
    expect(() => loadDocument(JSON.stringify(dangling))).toThrow(/missing component/);
  });

  it('clears history on load and reserves ids for nodes created afterwards', () => {
    const source = createLinkedDocumentStore();
    const serialized = source.serialize();
    resetIdCounter(0);

    const target = new DocumentStore();
    target.add(createRect({ id: 'temporary' }), target.rootId);
    target.loadSerialized(serialized);

    expect(target.getHistory().depth).toBe(0);
    expect(target.document).toEqual(source.document);

    target.setPosition('source', { x: 24, y: 18 });
    expect(target.undo()).toBe(true);
    expect(target.require('source').position).toEqual({ x: 0, y: 0 });
    expect(target.undo()).toBe(false);

    const added = target.add(createRect(), target.rootId);
    expect(target.getNode(added.id)).toBeDefined();
    expect(Object.keys(target.nodes)).toContain(added.id);
    expect(added.id).not.toBe('rect1');
  });

  it('starts generated ids above the largest id in a loaded file', () => {
    const source = new DocumentStore();
    source.add(createRect({ id: 'rect9000' }), source.rootId);
    const serialized = source.serialize();
    resetIdCounter(0);

    const target = new DocumentStore();
    target.loadSerialized(serialized);
    const added = target.add(createRect(), target.rootId);

    expect(idOrdinal(added.id)).toBeGreaterThan(9000);
  });
});

describe('line cap persistence', () => {
  it('round-trips capStyle and rejects unknown values', () => {
    const store = new DocumentStore();
    store.add(
      createLine({ id: 'cap-line', capStyle: 'projecting', size: { width: 120, height: 2 } }),
      store.rootId,
    );
    const serialized = saveDocument(store.document);
    const loaded = loadDocument(serialized);
    expect((loaded.nodes['cap-line'] as { capStyle?: string }).capStyle).toBe('projecting');
    expect(saveDocument(loaded)).toBe(serialized);

    const broken = JSON.parse(serialized) as {
      document: { nodes: Record<string, { capStyle?: unknown }> };
    };
    const brokenLine = broken.document.nodes['cap-line'];
    if (brokenLine === undefined) throw new Error('cap-line missing from serialized document');
    brokenLine.capStyle = 'angled';
    expect(() => loadDocument(JSON.stringify(broken))).toThrow(DocumentFormatError);
  });
});
