import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DocumentStore, type NodePatch } from './document/store';
import { Emitter } from './events/emitter';
import { History } from './history/history';
import { matrixEquals } from './math/matrix';
import { buildDrawList } from './render/drawlist';
import { createFrame, createGroup, createRect, createText } from './scene/factory';
import { createId, resetIdCounter } from './scene/ids';
import { descendantsOf, worldMatrix, type NodeMap } from './scene/scene';
import { createCamera } from './viewport/camera';

const HERE = dirname(fileURLToPath(import.meta.url));

function engineSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...engineSources(full));
    else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) out.push(full);
  }
  return out;
}

describe('engine purity', () => {
  it('imports nothing from outside the engine: no react, no DOM, and polygon-clipping only in the adapter', () => {
    const files = engineSources(HERE);
    expect(files.length).toBeGreaterThan(10);
    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      const relative = file.slice(HERE.length + 1).replaceAll('\\', '/');
      // Only match actual import/export declarations at statement boundaries or dynamic import(...)
      // Ignore generated template/string contents inside codegen/motionExport emitters.
      const lines = source.split(/\r?\n/);
      let inTemplate = false;
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) continue;
        // Skip template-string body lines emitted into exported files
        const tickCount = (line.match(/(?<!\\)`/g) ?? []).length;
        if (inTemplate) {
          if (tickCount % 2 === 1) inTemplate = false;
          continue;
        }
        if (/^['"`]/.test(line)) {
          if (tickCount % 2 === 1) inTemplate = true;
          continue;
        }
        const patterns = [
          /^(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/,
          /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/,
        ];
        for (const pattern of patterns) {
          const match = pattern.exec(line);
          if (match !== null) {
            const specifier = match[1] ?? '';
            if (!specifier.startsWith('.') && !specifier.startsWith('node:')) {
              const isBooleanAdapterDependency =
                relative === 'boolean/adapter.ts' && specifier === 'polygon-clipping';
              if (!isBooleanAdapterDependency) offenders.push(`${file}: ${specifier}`);
            }
          }
        }
        if (tickCount % 2 === 1) inTemplate = true;
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('structural integrity', () => {
  it('rejects parent/children keys in patches, at runtime as well as in types', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'a' }), store.rootId);
    const evil = { parent: store.rootId } as unknown as NodePatch;
    expect(() => store.update('a', evil)).toThrow(/not patchable/);
    expect(store.require('a').parent).toBe(store.rootId);
    expect(store.getHistory().depth).toBe(1);
  });

  it('forbids removing or moving the root', () => {
    const store = new DocumentStore();
    expect(() => store.remove(store.rootId)).toThrow(/root node cannot be removed/);
    expect(() => store.move(store.rootId, store.rootId)).toThrow(/root node cannot be moved/);
  });

  it('terminates traversal on cyclic maps instead of overflowing the stack', () => {
    const a = createGroup({ id: 'a' });
    const b = createGroup({ id: 'b' });
    const nodes: NodeMap = {
      a: { ...a, parent: null, children: ['b'] },
      b: { ...b, parent: 'a', children: ['a'] }, // corrupt: cycles back to a
    };
    expect(descendantsOf(nodes, 'a', true)).toEqual(['a', 'b']);
  });
});

describe('numeric validation', () => {
  it('rejects NaN and Infinity instead of poisoning the document', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'a' }), store.rootId);
    expect(() => store.setPosition('a', { x: NaN, y: 0 })).toThrow(RangeError);
    expect(() => store.setSize('a', { width: 10, height: Infinity })).toThrow(RangeError);
    expect(() => store.setRotation('a', NaN)).toThrow(RangeError);
    expect(() => store.setOpacity('a', NaN)).toThrow(RangeError);
    // Validation runs before any mutation, so the document is untouched.
    expect(store.require('a').position).toEqual({ x: 0, y: 0 });
    expect(store.getHistory().depth).toBe(1);
  });

  it('rejects negative sizes and clamps corner radii to the smaller half-side', () => {
    const store = new DocumentStore();
    store.add(
      createRect({ id: 'a', size: { width: 100, height: 40 }, cornerRadius: 10 }),
      store.rootId,
    );
    expect(() => store.setSize('a', { width: -5, height: 10 })).toThrow(/non-negative/);
    store.update('a', { cornerRadius: -8 });
    expect(store.require('a').cornerRadius).toBe(0);
    store.update('a', { cornerRadius: 999 });
    expect(store.require('a').cornerRadius).toBe(20);
    store.setSize('a', { width: 30, height: 12 });
    expect(store.require('a').cornerRadius).toBe(6);
  });

  it('clamps independent corner radii on resize and collapses back to uniform', () => {
    const store = new DocumentStore();
    store.add(
      createRect({ id: 'a', size: { width: 200, height: 100 }, cornerRadius: 10 }),
      store.rootId,
    );
    store.update('a', { cornerRadii: [40, 20, 0, 10] });
    expect(store.require('a').cornerRadii).toEqual([40, 20, 0, 10]);
    // Shrinking the box re-clamps every corner against the new half-side.
    store.setSize('a', { width: 60, height: 30 });
    expect(store.require('a').cornerRadii).toEqual([15, 15, 0, 10]);
    // An explicit undefined collapses to the uniform radius.
    store.update('a', { cornerRadius: 8, cornerRadii: undefined });
    const collapsed = store.require('a');
    expect(collapsed.cornerRadius).toBe(8);
    expect(collapsed.cornerRadii).toBeUndefined();
    // Non-finite entries are rejected before any mutation.
    expect(() => store.update('a', { cornerRadii: [1, NaN, 0, 0] })).toThrow(TypeError);
  });
});

describe('no-op updates', () => {
  it('drops patches that change nothing: no commit, no history, no notify', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'a', position: { x: 1, y: 2 } }), store.rootId);
    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });
    const depth = store.getHistory().depth;
    const before = store.require('a');
    const result = store.update('a', { position: { x: 1, y: 2 }, name: 'Rectangle' });
    expect(result).toBe(before);
    expect(store.getHistory().depth).toBe(depth);
    expect(notifications).toBe(0);
  });
});

describe('atomic transactions', () => {
  it('rolls back every mutation when the body throws', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'a', position: { x: 1, y: 1 } }), store.rootId);
    const snapshot = store.document;
    const depth = store.getHistory().depth;
    const labels: string[] = [];
    store.subscribe((change) => labels.push(change.label));

    expect(() =>
      store.transact('Doomed', () => {
        store.setPosition('a', { x: 99, y: 99 });
        store.add(createRect({ id: 'b' }), store.rootId);
        throw new Error('boom');
      }),
    ).toThrow(/boom/);

    expect(store.document.nodes).toEqual(snapshot.nodes);
    expect(store.getNode('b')).toBeUndefined();
    expect(store.require('a').position).toEqual({ x: 1, y: 1 });
    expect(store.getHistory().depth).toBe(depth);
    expect(labels.at(-1)).toBe('Rollback Doomed');
  });

  it('rolls back nested transactions as one unit', () => {
    const store = new DocumentStore();
    store.add(createRect({ id: 'a' }), store.rootId);
    const depth = store.getHistory().depth;
    expect(() =>
      store.transact('Outer', () => {
        store.transact('Inner', () => {
          store.setPosition('a', { x: 5, y: 5 });
        });
        throw new Error('boom');
      }),
    ).toThrow(/boom/);
    expect(store.require('a').position).toEqual({ x: 0, y: 0 });
    expect(store.getHistory().depth).toBe(depth);
  });
});

describe('id reservation', () => {
  it('advances the counter past explicit ids on add', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    store.add(createRect({ id: 'rect500' }), store.rootId);
    expect(createId('rect')).toBe('rect501');
  });

  it('advances the counter past stored ids on replaceDocument', () => {
    resetIdCounter(0);
    const store = new DocumentStore();
    const other = new DocumentStore();
    other.add(createRect({ id: 'rect900' }), other.rootId);
    store.replaceDocument(other.document);
    expect(createId('rect')).toBe('rect901');
  });
});

describe('emitter resilience', () => {
  it('notifies every listener even when one throws, then rethrows', () => {
    const emitter = new Emitter<string>();
    const seen: string[] = [];
    emitter.subscribe(() => {
      seen.push('first');
    });
    emitter.subscribe(() => {
      throw new Error('listener boom');
    });
    emitter.subscribe(() => {
      seen.push('third');
    });
    expect(() => emitter.emit('ping')).toThrow(/listener boom/);
    expect(seen).toEqual(['first', 'third']);
  });

  it('aggregates several listener failures', () => {
    const emitter = new Emitter<string>();
    emitter.subscribe(() => {
      throw new Error('one');
    });
    emitter.subscribe(() => {
      throw new Error('two');
    });
    try {
      emitter.emit('ping');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AggregateError);
      expect((error as AggregateError).errors).toHaveLength(2);
    }
  });
});

describe('history edge cases', () => {
  it('treats a degenerate limit as 1 instead of discarding everything', () => {
    const history = new History(0);
    history.push({ label: 'a', before: {}, after: {} });
    history.push({ label: 'b', before: {}, after: {} });
    expect(history.depth).toBe(1);
    expect(history.undoLabel).toBe('b');
    expect(history.undo()).not.toBeNull();
    expect(history.canUndo).toBe(false);
  });

  it('hands out copies from snapshot(), never the live stack', () => {
    const history = new History();
    history.push({ label: 'a', before: {}, after: {} });
    const snap = history.snapshot();
    history.push({ label: 'b', before: {}, after: {} });
    expect(snap.entries).toHaveLength(1);
    expect(history.depth).toBe(2);
  });
});

describe('camera construction', () => {
  it('falls back to defaults for degenerate inputs', () => {
    expect(createCamera({ x: NaN, y: Infinity, zoom: -2 })).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(createCamera({ zoom: 0 })).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(createCamera({ zoom: Infinity })).toEqual({ x: 0, y: 0, zoom: 1 });
  });

  it('passes valid values through untouched', () => {
    expect(createCamera({ x: 30, y: -12, zoom: 2.5 })).toEqual({ x: 30, y: -12, zoom: 2.5 });
  });
});

describe('draw-list matrices', () => {
  it('threads the same world matrices worldMatrix() computes', () => {
    const store = new DocumentStore();
    store.add(
      createFrame({
        id: 'f',
        position: { x: 100, y: 50 },
        rotation: Math.PI / 6,
        size: { width: 400, height: 300 },
        clipsContent: false,
      }),
      store.rootId,
    );
    store.add(createRect({ id: 'box', position: { x: 10, y: 20 } }), 'f');
    const commands = buildDrawList(store.nodes, store.rootId, {
      camera: createCamera(),
      viewport: { width: 2000, height: 2000 },
    });
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) {
      if (command.kind === 'rect' || command.kind === 'clip') {
        expect(matrixEquals(command.matrix, worldMatrix(store.nodes, command.nodeId))).toBe(true);
      }
    }
  });

  it('carries letterSpacing through to text commands', () => {
    const store = new DocumentStore();
    store.add(createText({ id: 't', letterSpacing: 3 }), store.rootId);
    const commands = buildDrawList(store.nodes, store.rootId, {
      camera: createCamera(),
      viewport: { width: 2000, height: 2000 },
    });
    const text = commands.find((c) => c.kind === 'text');
    expect(text).toMatchObject({ letterSpacing: 3 });
  });
});
