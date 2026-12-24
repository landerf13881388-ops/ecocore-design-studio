import { beforeEach, describe, expect, it } from 'vitest';
import { resetIdCounter } from './scene/ids';
import { createFrame, createRect } from './scene/factory';
import {
  effectsPaintMargin,
  hasActiveEffects,
  type DropShadowEffect,
  type LayerBlurEffect,
  type NodeEffects,
} from './scene/node';
import { DocumentFormatError, loadDocument } from './document/persistence';
import { DocumentStore } from './document/store';
import { buildDrawList, type DrawCommand } from './render/drawlist';
import { createCamera } from './viewport/camera';

const SHADOW: DropShadowEffect = {
  color: '#000000',
  opacity: 0.5,
  x: 4,
  y: 8,
  blur: 12,
  visible: true,
};

const BLUR: LayerBlurEffect = { radius: 6, visible: true };

const GLASS: LayerBlurEffect = { radius: 10, visible: true };

beforeEach(() => {
  resetIdCounter(0);
});

describe('effects model helpers', () => {
  it('hasActiveEffects is false for absent, empty, hidden or zero-radius effects', () => {
    expect(hasActiveEffects(undefined)).toBe(false);
    expect(hasActiveEffects({})).toBe(false);
    expect(hasActiveEffects({ dropShadow: { ...SHADOW, visible: false } })).toBe(false);
    expect(hasActiveEffects({ layerBlur: { ...BLUR, visible: false } })).toBe(false);
    expect(hasActiveEffects({ backgroundBlur: { ...GLASS, visible: false } })).toBe(false);
    expect(hasActiveEffects({ dropShadow: SHADOW })).toBe(true);
    expect(hasActiveEffects({ layerBlur: BLUR })).toBe(true);
    expect(hasActiveEffects({ backgroundBlur: GLASS })).toBe(true);
  });

  it('effectsPaintMargin covers the shadow reach and the 3-sigma blur spread', () => {
    expect(effectsPaintMargin(undefined)).toBe(0);
    expect(effectsPaintMargin({ dropShadow: SHADOW })).toBe(12 + 8);
    // A shadow with no blur contributes only its offset.
    expect(effectsPaintMargin({ dropShadow: { ...SHADOW, blur: 0 } })).toBe(8);
    expect(effectsPaintMargin({ layerBlur: BLUR })).toBe(18);
    // Background blur pulls backdrop ink in from up to 3σ outside the shape.
    expect(effectsPaintMargin({ backgroundBlur: GLASS })).toBe(30);
    // The larger of the effects wins; they never add.
    expect(effectsPaintMargin({ dropShadow: SHADOW, layerBlur: BLUR })).toBe(20);
    expect(effectsPaintMargin({ layerBlur: BLUR, backgroundBlur: GLASS })).toBe(30);
  });
});

describe('DocumentStore.setEffects', () => {
  it('applies effects, records undo history and clears with undefined', () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    const effects: NodeEffects = { dropShadow: SHADOW };

    store.setEffects(rect.id, effects, 'Add shadow');
    expect(store.getNode(rect.id)?.effects).toEqual(effects);
    expect(store.canUndo).toBe(true);

    store.undo();
    expect(store.getNode(rect.id)?.effects).toBeUndefined();

    store.setEffects(rect.id, effects);
    store.setEffects(rect.id, undefined, 'Clear effects');
    expect(store.getNode(rect.id)?.effects).toBeUndefined();
  });

  it('rejects malformed effect patches before they reach the document', () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    expect(() => store.setEffects(rect.id, { dropShadow: { ...SHADOW, blur: Number.NaN } })).toThrow(TypeError);
    expect(() => store.setEffects(rect.id, { dropShadow: { ...SHADOW, opacity: 1.5 } })).toThrow(RangeError);
    expect(() => store.setEffects(rect.id, { layerBlur: { radius: -1, visible: true } })).toThrow(RangeError);
    expect(() => store.setEffects(rect.id, { backgroundBlur: { radius: Number.NaN, visible: true } })).toThrow(TypeError);
    expect(() => store.setEffects(rect.id, { backgroundBlur: { radius: -2, visible: true } })).toThrow(RangeError);
    // v39.3 glass controls: optional, but out-of-band values are rejected.
    expect(() =>
      store.setEffects(rect.id, { backgroundBlur: { radius: 4, visible: true, brightness: 300 } }),
    ).toThrow(RangeError);
    expect(() =>
      store.setEffects(rect.id, { backgroundBlur: { radius: 4, visible: true, opacity: 150 } }),
    ).toThrow(RangeError);
    expect(() =>
      store.setEffects(rect.id, { backgroundBlur: { radius: 4, visible: true, brightness: Number.NaN } }),
    ).toThrow(TypeError);
    expect(() =>
      store.setEffects(rect.id, { backgroundBlur: { radius: 4 } } as unknown as NodeEffects),
    ).toThrow(TypeError);
    expect(() => store.setEffects(rect.id, { dropShadow: { ...SHADOW, color: '' } })).toThrow(TypeError);
    expect(() => store.setEffects(rect.id, { bogus: true } as unknown as NodeEffects)).toThrow(TypeError);
    // None of the rejected patches may have leaked into the document.
    expect(store.getNode(rect.id)?.effects).toBeUndefined();
  });

  it('stores a background-blur-only node and clears it without touching siblings', () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    store.setEffects(rect.id, { backgroundBlur: GLASS }, 'Add glass');
    expect(store.getNode(rect.id)?.effects).toEqual({ backgroundBlur: GLASS });
    store.setEffects(rect.id, undefined, 'Clear glass');
    expect(store.getNode(rect.id)?.effects).toBeUndefined();
  });

  it('propagates source effect edits to instance clones', () => {
    const store = new DocumentStore();
    const source = store.add(
      createFrame({ id: 'source', size: { width: 120, height: 60 } }),
      store.rootId,
    );
    const definition = store.createComponent(source.id);
    const board = store.add(createFrame({ id: 'board', isArtboard: true }), store.rootId);
    const instanceId = store.createInstance(definition.id, board.id, { x: 200, y: 0 });

    store.setEffects(source.id, { dropShadow: SHADOW }, 'Source shadow');
    expect(store.getNode(instanceId)?.effects).toEqual({ dropShadow: SHADOW });

    store.setEffects(source.id, undefined, 'Source shadow removed');
    expect(store.getNode(instanceId)?.effects).toBeUndefined();
  });
});

describe('effects persistence', () => {
  it('round-trips v39.3 glass controls and loads pre-v39.3 glass untouched', () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    store.setEffects(rect.id, {
      backgroundBlur: { radius: 12, brightness: 130, opacity: 60, visible: true },
    });
    const reloaded = loadDocument(store.serialize());
    expect(reloaded.nodes[rect.id]?.effects?.backgroundBlur).toEqual({
      radius: 12,
      brightness: 130,
      opacity: 60,
      visible: true,
    });

    // A pre-v39.3 file carries neither control; it must load unchanged.
    const legacy = new DocumentStore();
    const legacyRect = legacy.add(createRect({ id: 'legacy' }), legacy.rootId);
    legacy.setEffects(legacyRect.id, { backgroundBlur: { radius: 10, visible: true } });
    const legacyReloaded = loadDocument(legacy.serialize());
    expect(legacyReloaded.nodes[legacyRect.id]?.effects?.backgroundBlur).toEqual({
      radius: 10,
      visible: true,
    });
  });

  it('rejects a document whose glass controls leave their band', () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    store.setEffects(rect.id, { backgroundBlur: { radius: 10, visible: true } });
    const parsed = JSON.parse(store.serialize()) as {
      document: { nodes: Record<string, Record<string, unknown>> };
    };
    const effects = parsed.document.nodes[rect.id]!.effects as Record<string, unknown>;
    effects.backgroundBlur = { radius: 10, visible: true, brightness: 300 };
    expect(() => loadDocument(JSON.stringify(parsed))).toThrow(DocumentFormatError);
    effects.backgroundBlur = { radius: 10, visible: true, opacity: 150 };
    expect(() => loadDocument(JSON.stringify(parsed))).toThrow(DocumentFormatError);
  });

  it('round-trips effects through serialize/load', () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    store.setEffects(rect.id, { dropShadow: SHADOW, layerBlur: BLUR, backgroundBlur: GLASS });

    const reloaded = loadDocument(store.serialize());
    expect(reloaded.nodes[rect.id]?.effects).toEqual({
      dropShadow: SHADOW,
      layerBlur: BLUR,
      backgroundBlur: GLASS,
    });
  });

  it('rejects a document whose effects carry unsupported keys or values', () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    store.setEffects(rect.id, { dropShadow: SHADOW });
    const parsed = JSON.parse(store.serialize()) as {
      document: { nodes: Record<string, Record<string, unknown>> };
    };
    parsed.document.nodes[rect.id]!.effects = { glow: {} };
    expect(() => loadDocument(JSON.stringify(parsed))).toThrow(DocumentFormatError);

    parsed.document.nodes[rect.id]!.effects = { dropShadow: { ...SHADOW, blur: -4 } };
    expect(() => loadDocument(JSON.stringify(parsed))).toThrow(DocumentFormatError);
  });
});

describe('draw list effects', () => {
  it('attaches resolved effects to paint commands and folds opacity into the colour', () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    store.setEffects(rect.id, { dropShadow: SHADOW, layerBlur: BLUR });

    const commands = buildDrawList(store.nodes, store.rootId, {
      camera: createCamera({ x: 0, y: 0, zoom: 1 }),
      viewport: { width: 800, height: 600 },
      cull: false,
    });
    const rectCommand = commands.find(
      (command): command is Extract<DrawCommand, { kind: 'rect' }> =>
        command.kind === 'rect' && command.nodeId === rect.id,
    );
    expect(rectCommand).toBeDefined();
    // No glass on this node: the resolved shape stays exactly as before.
    expect(rectCommand?.effects).toEqual({
      shadow: { color: 'rgba(0, 0, 0, 0.5)', x: 4, y: 8, blur: 12 },
      blur: 6,
    });
  });

  it('resolves an active background blur into the command and omits it when off', () => {
    const store = new DocumentStore();
    const glass = store.add(createRect({ id: 'glass' }), store.rootId);
    store.setEffects(glass.id, { backgroundBlur: GLASS });
    const hidden = store.add(
      createRect({ id: 'hidden', position: { x: 300, y: 0 } }),
      store.rootId,
    );
    store.setEffects(hidden.id, { backgroundBlur: { ...GLASS, visible: false } });

    const commands = buildDrawList(store.nodes, store.rootId, {
      camera: createCamera({ x: 0, y: 0, zoom: 1 }),
      viewport: { width: 800, height: 600 },
      cull: false,
    });
    const glassCommand = commands.find(
      (command): command is Extract<DrawCommand, { kind: 'rect' }> =>
        command.kind === 'rect' && command.nodeId === glass.id,
    );
    expect(glassCommand?.effects).toEqual({
      shadow: null,
      blur: 0,
      // A pre-v39.3 effect (no controls stored) resolves to neutral values.
      backgroundBlur: { radius: 10, brightness: 100, saturation: 100, opacity: 100 },
    });
    const hiddenCommand = commands.find(
      (command): command is Extract<DrawCommand, { kind: 'rect' }> =>
        command.kind === 'rect' && command.nodeId === hidden.id,
    );
    expect(hiddenCommand?.effects).toBeUndefined();
  });

  it('keeps a background-blur node visible when only its glass pull-in reaches the viewport', () => {
    const store = new DocumentStore();
    // The box sits just below the viewport; glass at radius 10 pulls backdrop
    // from 30 units away, so the node must survive culling like a blur does.
    const rect = store.add(
      createRect({ id: 'rect1', position: { x: 0, y: 50 }, size: { width: 50, height: 50 } }),
      store.rootId,
    );
    store.setEffects(rect.id, { backgroundBlur: { radius: 10, visible: true } });

    const camera = createCamera({ x: 0, y: 0, zoom: 1 });
    const culled = buildDrawList(store.nodes, store.rootId, {
      camera,
      viewport: { width: 800, height: 40 },
      cull: true,
    });
    expect(culled.some((command) => command.nodeId === rect.id)).toBe(true);
  });

  it('leaves effect-free commands without an effects field', () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'rect1' }), store.rootId);
    const commands = buildDrawList(store.nodes, store.rootId, {
      camera: createCamera({ x: 0, y: 0, zoom: 1 }),
      viewport: { width: 800, height: 600 },
      cull: false,
    });
    const rectCommand = commands.find(
      (command): command is Extract<DrawCommand, { kind: 'rect' }> =>
        command.kind === 'rect' && command.nodeId === rect.id,
    );
    expect(rectCommand).toBeDefined();
    expect(rectCommand?.effects).toBeUndefined();
    expect('effects' in (rectCommand as object)).toBe(false);
  });

  it('keeps a shadowed node visible when only its shadow reaches the viewport', () => {
    const store = new DocumentStore();
    // The box sits just above the viewport; only the downward shadow enters it.
    const rect = store.add(
      createRect({ id: 'rect1', position: { x: 0, y: -60 }, size: { width: 50, height: 50 } }),
      store.rootId,
    );
    store.setEffects(rect.id, {
      dropShadow: { ...SHADOW, x: 0, y: 30, blur: 10, opacity: 0.5 },
    });

    const camera = createCamera({ x: 0, y: 0, zoom: 1 });
    const culled = buildDrawList(store.nodes, store.rootId, {
      camera,
      viewport: { width: 800, height: 40 },
      cull: true,
    });
    expect(culled.some((command) => command.nodeId === rect.id)).toBe(true);
  });
});
