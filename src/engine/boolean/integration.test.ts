import { describe, expect, it } from 'vitest';
import { CommandRegistry, registerBooleanCommands, type BooleanCommandId } from '../command/registry';
import { loadDocument, saveDocument } from '../document/persistence';
import { DocumentStore } from '../document/store';
import { createEllipse, createFrame, createImage, createRect, createText } from '../scene/factory';
import { hitPath } from '../scene/path';
import type { PathNode } from '../scene/node';
import { buildDrawList, type PathCommand } from '../render/drawlist';
import { createCamera } from '../viewport/camera';

const BOOLEAN_CASES: readonly {
  readonly operation: 'union' | 'subtract' | 'intersect';
  readonly command: BooleanCommandId;
}[] = [
  { operation: 'union', command: 'boolean.union' },
  { operation: 'subtract', command: 'boolean.subtract' },
  { operation: 'intersect', command: 'boolean.intersect' },
];

function createOverlappingSelection(): {
  readonly store: DocumentStore;
  readonly selection: readonly ['base', 'overlay'];
  readonly registry: CommandRegistry<{
    readonly store: DocumentStore;
    readonly selection: readonly string[];
  }>;
} {
  const store = new DocumentStore();
  store.add(
    createRect({ id: 'base', size: { width: 100, height: 100 }, position: { x: 0, y: 0 } }),
    store.rootId,
  );
  store.add(
    createEllipse({ id: 'overlay', size: { width: 100, height: 100 }, position: { x: 25, y: 0 } }),
    store.rootId,
  );
  const registry = registerBooleanCommands(
    new CommandRegistry<{
      readonly store: DocumentStore;
      readonly selection: readonly string[];
    }>(),
  );
  return { store, selection: ['base', 'overlay'], registry };
}

describe('Boolean command-to-document integration', () => {
  it.each(BOOLEAN_CASES)('executes $operation and restores the exact replacement through undo/redo', ({ command }) => {
    const { store, selection, registry } = createOverlappingSelection();
    const before = store.document;
    const beforeDepth = store.getHistory().depth;

    const output = registry.execute<PathNode | null>(command, { store, selection });
    if (output === null) throw new Error(`expected ${command} to produce a PathNode`);

    expect(output.type).toBe('path');
    expect(output.contours.length).toBeGreaterThan(0);
    expect(output.size.width).toBeGreaterThan(0);
    expect(output.size.height).toBeGreaterThan(0);
    expect(store.getHistory().depth).toBe(beforeDepth + 1);
    const after = store.document;
    expect(store.getNode(output.id)).toEqual(output);

    expect(store.undo()).toBe(true);
    expect(store.document).toEqual(before);
    expect(store.getNode(output.id)).toBeUndefined();

    expect(store.redo()).toBe(true);
    expect(store.document).toEqual(after);
    expect(store.require(output.id).type).toBe('path');
  });

  it('executes Subtract through the registry and preserves a hole with hit-testable bounds', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'outer', size: { width: 100, height: 100 } }), store.rootId);
    store.add(
      createRect({ id: 'inner', size: { width: 40, height: 40 }, position: { x: 30, y: 30 } }),
      store.rootId,
    );
    const registry = registerBooleanCommands(
      new CommandRegistry<{
        readonly store: DocumentStore;
        readonly selection: readonly string[];
      }>(),
    );

    const output = registry.execute<PathNode | null>('boolean.subtract', {
      store,
      selection: ['outer', 'inner'],
    });
    if (output === null) throw new Error('expected a subtract result');

    expect(output.position).toEqual({ x: 0, y: 0 });
    expect(output.size).toEqual({ width: 100, height: 100 });
    expect(output.contours).toHaveLength(2);
    expect(hitPath(output, { x: 10, y: 10 })).toBe(true);
    expect(hitPath(output, { x: 50, y: 50 })).toBe(false);
  });

  it('round-trips a Boolean PathNode with multiple contours through persistence', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'outer', size: { width: 100, height: 100 } }), store.rootId);
    store.add(
      createRect({ id: 'inner', size: { width: 40, height: 40 }, position: { x: 30, y: 30 } }),
      store.rootId,
    );
    const output = store.applyBoolean(['outer', 'inner'], 'subtract');
    if (output === null) throw new Error('expected a persisted subtract result');

    const serialized = store.serialize();
    const loaded = loadDocument(serialized);
    const loadedOutput = loaded.nodes[output.id];
    if (loadedOutput?.type !== 'path') throw new Error('expected a persisted PathNode');

    expect(loadedOutput.contours).toHaveLength(2);
    expect(loadedOutput.points).toEqual(loadedOutput.contours[0]?.points);
    expect(hitPath(loadedOutput, { x: 10, y: 10 })).toBe(true);
    expect(hitPath(loadedOutput, { x: 50, y: 50 })).toBe(false);
    expect(saveDocument(loaded)).toBe(serialized);
  });

  it('round-trips a Rect/Ellipse Union result through save and load', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'save-rect', size: { width: 100, height: 100 } }), store.rootId);
    store.add(
      createEllipse({ id: 'save-ellipse', size: { width: 100, height: 100 }, position: { x: 25, y: 0 } }),
      store.rootId,
    );
    const output = store.applyBoolean(['save-rect', 'save-ellipse'], 'union');
    if (output === null) throw new Error('expected a union result to save');

    const serialized = store.serialize();
    const reopened = loadDocument(serialized);
    const reopenedOutput = reopened.nodes[output.id];
    if (reopenedOutput?.type !== 'path') throw new Error('expected a reopened PathNode');

    expect(reopenedOutput.size).toEqual(output.size);
    expect(reopenedOutput.contours).toEqual(output.contours);
    expect(saveDocument(reopened)).toBe(serialized);
  });

  it('emits the Boolean result unchanged into the artboard export draw list', () => {
    const store = new DocumentStore();
    const board = store.add(
      createFrame({ id: 'export-board', isArtboard: true, size: { width: 200, height: 200 } }),
      store.rootId,
    );
    store.add(createRect({ id: 'export-a', size: { width: 100, height: 100 } }), board.id);
    store.add(
      createEllipse({ id: 'export-b', size: { width: 100, height: 100 }, position: { x: 25, y: 0 } }),
      board.id,
    );
    const output = store.applyBoolean(['export-a', 'export-b'], 'union');
    if (output === null) throw new Error('expected an exportable Boolean result');

    const commands = buildDrawList(store.nodes, store.rootId, {
      camera: createCamera(),
      viewport: { width: 800, height: 600 },
      artboards: [board.id],
      exportArtboards: true,
      cull: false,
    });
    const command = commands.find(
      (candidate): candidate is PathCommand => candidate.kind === 'path' && candidate.nodeId === output.id,
    );
    if (command === undefined) throw new Error('expected the Boolean PathNode in the export draw list');

    expect(command.contours).toEqual(output.contours);
    expect(command.points).toEqual(output.points);
    expect(command.closed).toBe(output.closed);
  });

  it('rejects an empty Intersect before transaction with no document or history mutation', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'left', size: { width: 40, height: 40 } }), store.rootId);
    store.add(
      createRect({ id: 'right', size: { width: 40, height: 40 }, position: { x: 200, y: 0 } }),
      store.rootId,
    );
    const before = store.document;
    const beforeDepth = store.getHistory().depth;

    expect(() => store.applyBoolean(['left', 'right'], 'intersect')).toThrow(/empty result/);
    expect(store.document).toEqual(before);
    expect(store.getHistory().depth).toBe(beforeDepth);
    expect(store.require(store.rootId).children).toEqual(['left', 'right']);
  });

  it('rejects a locked source before transaction with no document or history mutation', () => {
    const { store, selection } = createOverlappingSelection();
    store.setLocked('overlay', true);
    const before = store.document;
    const beforeDepth = store.getHistory().depth;

    expect(() => store.applyBoolean(selection, 'union')).toThrow(/locked/);
    expect(store.document).toEqual(before);
    expect(store.getHistory().depth).toBe(beforeDepth);
    expect(store.require(store.rootId).children).toEqual(['base', 'overlay']);
  });

  it('rejects Image and Text inputs without mutation or a history entry', () => {
    const store = new DocumentStore();
    store.add(
      createImage({ id: 'image-input', src: 'data:image/png;base64,AA==', size: { width: 100, height: 100 } }),
      store.rootId,
    );
    store.add(createRect({ id: 'image-peer', position: { x: 20, y: 0 } }), store.rootId);
    store.add(createText({ id: 'text-input', text: 'Boolean is not text-to-path', position: { x: 0, y: 140 } }), store.rootId);
    store.add(createRect({ id: 'text-peer', position: { x: 20, y: 140 } }), store.rootId);
    const registry = registerBooleanCommands(new CommandRegistry<{
      readonly store: DocumentStore;
      readonly selection: readonly string[];
    }>());

    for (const selection of [
      ['image-input', 'image-peer'],
      ['text-input', 'text-peer'],
    ] as const) {
      const before = store.document;
      const beforeDepth = store.getHistory().depth;
      expect(registry.canExecute('boolean.union', { store, selection })).toBe(false);
      expect(() => registry.execute('boolean.union', { store, selection })).toThrow(/disabled/);
      expect(() => store.applyBoolean(selection, 'union')).toThrow(/does not support node type/);
      expect(store.document).toEqual(before);
      expect(store.getHistory().depth).toBe(beforeDepth);
    }
  });

  it('keeps rounded-corner geometry in a Union instead of treating the source as a sharp box', () => {
    const store = new DocumentStore();
    store.add(
      createRect({ id: 'rounded', size: { width: 120, height: 80 }, cornerRadius: 16 }),
      store.rootId,
    );
    store.add(
      createEllipse({ id: 'inside', size: { width: 20, height: 20 }, position: { x: 50, y: 30 } }),
      store.rootId,
    );

    const output = store.applyBoolean(['rounded', 'inside'], 'union');
    if (output === null) throw new Error('expected a rounded union result');

    expect(output.size).toEqual({ width: 120, height: 80 });
    expect(hitPath(output, { x: 2, y: 2 })).toBe(false);
    expect(hitPath(output, { x: 20, y: 2 })).toBe(true);
    expect(output.contours[0]?.points.length).toBeGreaterThan(8);
  });
});
