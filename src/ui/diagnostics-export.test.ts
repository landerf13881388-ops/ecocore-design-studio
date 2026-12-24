import { describe, expect, it, vi, afterEach } from 'vitest';
import { AssetStore } from '../engine/assets/asset-store';
import { createDocument, type DesignDocument } from '../engine/document/document';
import { loadDocument } from '../engine/document/persistence';
import {
  createFrame,
  createImage,
  createPath,
  createRect,
  createText,
} from '../engine/scene/factory';
import type { GroupNode, SceneNode } from '../engine/scene/node';
import { createOpenTrace } from './open-trace';
import {
  buildDiagnosticsBundle,
  diagnosticsFileName,
  sanitizeForDiagnostics,
  DIAGNOSTICS_FORMAT,
} from './diagnostics-export';

const DEVICE = {
  userAgent: 'test-agent',
  platform: 'test',
  threads: 8,
  deviceMemoryGB: 16,
  devicePixelRatio: 1.25,
  screen: '100×100',
  viewport: '80×80',
  gpu: 'test-gpu',
  runtime: 'Browser tab',
};

/** Assembles a structurally valid document: every node parented to the root. */
function docWith(nodes: readonly SceneNode[]): DesignDocument {
  const base = createDocument('DiagTest');
  const root = base.nodes[base.rootId];
  const map: Record<string, SceneNode> = { ...base.nodes };
  map[base.rootId] = { ...root, children: nodes.map((node) => node.id) } as GroupNode;
  for (const node of nodes) map[node.id] = { ...node, parent: base.rootId } as SceneNode;
  return { ...base, nodes: map as DesignDocument['nodes'] };
}

describe('diagnostics bundle (v52.12)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('profiles the scene and round-trips the canonical document', () => {
    const store = new AssetStore();
    const meta = store.registerBytes(new Uint8Array(2048).fill(7), {
      mime: 'image/png',
      width: 2048,
      height: 1024,
    });
    const board = createFrame({ isArtboard: true, name: 'Board' });
    const path = createPath({
      name: 'Zigzag',
      contours: [
        { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 5 }], closed: false },
        { points: [{ x: 0, y: 9 }, { x: 9, y: 9 }], closed: true },
      ],
    });
    const image = createImage({ name: 'Photo', assetId: meta.assetId });
    const text = createText({ text: 'hello' });
    const shadowed = createRect({
      name: 'Card',
      effects: {
        dropShadow: { color: '#000000', opacity: 0.4, x: 0, y: 4, blur: 12, visible: true },
      },
    });
    const doc = docWith([board, path, image, text, shadowed]);

    const bundle = buildDiagnosticsBundle({
      document: doc,
      assetStore: store,
      appVersion: 'test',
      device: DEVICE,
      savedAtIso: '2026-11-05T00:00:00.000Z',
      projectName: 'Proj.studio',
    });

    expect(bundle.format).toBe(DIAGNOSTICS_FORMAT);
    expect(bundle.appVersion).toBe('test');
    expect(bundle.projectName).toBe('Proj.studio');
    expect(bundle.device).toEqual(DEVICE);
    expect(bundle.documentJsonBytes).toBeGreaterThan(0);

    const stats = bundle.stats;
    // 5 created nodes + the document root group.
    expect(stats.totalNodes).toBe(6);
    expect(stats.artboards).toBe(1);
    expect(stats.nodesByType.path).toBe(1);
    // Contour 1: 3 points open → 2 segments; contour 2: 2 points closed → 2.
    expect(stats.pathContours).toBe(2);
    expect(stats.pathPoints).toBe(5);
    expect(stats.pathSegments).toBe(4);
    expect(stats.imageNodes).toBe(1);
    expect(stats.imageNodesWithAsset).toBe(1);
    expect(stats.textCharacters).toBe(5);
    expect(stats.nodesWithEffects).toBe(1);
    expect(stats.nodesWithDropShadow).toBe(1);
    expect(stats.heaviestPaths).toHaveLength(1);
    expect(stats.heaviestPaths[0]?.nodeId).toBe(path.id);
    expect(stats.heaviestPaths[0]?.segments).toBe(4);

    expect(bundle.assets).toHaveLength(1);
    expect(bundle.assets[0]).toMatchObject({
      assetId: meta.assetId,
      byteLength: 2048,
      width: 2048,
      height: 1024,
    });
    expect(bundle.assetsMissingMetadata).toEqual([]);

    // The embedded document is the exact save envelope: re-loadable, and the
    // image node carries its assetId — never a pixel.
    const reparsed = loadDocument(JSON.stringify(bundle.document));
    expect(Object.keys(reparsed.nodes)).toHaveLength(Object.keys(doc.nodes).length);
    const reparsedImage = reparsed.nodes[image.id];
    expect(reparsedImage?.type).toBe('image');
    expect((reparsedImage as { src?: string }).src).toBeUndefined();
    expect((reparsedImage as { assetId?: string }).assetId).toBe(meta.assetId);
  });

  it('never carries image bytes into the bundle', () => {
    const store = new AssetStore();
    const payload = new Uint8Array(96 * 1024);
    for (let i = 0; i < payload.length; i += 1) payload[i] = i % 251;
    const meta = store.registerBytes(payload, { mime: 'image/jpeg', width: 4000, height: 3000 });
    const image = createImage({ assetId: meta.assetId });

    const bundle = buildDiagnosticsBundle({
      document: docWith([image]),
      assetStore: store,
      appVersion: 'test',
      device: DEVICE,
    });
    const json = JSON.stringify(bundle);

    expect(json).not.toContain('data:image');
    // The 96 KB payload must not leak: the whole bundle stays tiny.
    expect(json.length).toBeLessThan(20_000);
    expect(bundle.assets[0]?.byteLength).toBe(payload.byteLength);
  });

  it('lists image assets the store does not know', () => {
    const ghost = `sha256:${'a'.repeat(64)}`;
    const image = createImage({ assetId: ghost });

    const bundle = buildDiagnosticsBundle({
      document: docWith([image]),
      assetStore: new AssetStore(),
      appVersion: 'test',
      device: DEVICE,
    });

    expect(bundle.assets).toHaveLength(0);
    expect(bundle.assetsMissingMetadata).toEqual([ghost]);
    expect(bundle.stats.imageNodesWithAsset).toBe(1);
  });

  it('strips data URLs and binary views through the sanitizer', () => {
    const out = sanitizeForDiagnostics({
      a: `data:image/png;base64,${'A'.repeat(600)}`,
      b: new Uint8Array(10),
      nested: { c: `data:font/woff2;base64,${'B'.repeat(300)}` },
      small: 'data:tiny',
      keep: 'plain text',
    }) as Record<string, unknown>;

    expect(out.a).toContain('stripped:data-url');
    expect(out.a).toContain('len=');
    expect(out.b).toEqual({ stripped: 'binary', bytes: 10 });
    expect((out.nested as Record<string, unknown>).c).toContain('stripped:data-url');
    expect(out.small).toBe('data:tiny');
    expect(out.keep).toBe('plain text');
  });

  it('embeds the last open trace reports', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const trace = createOpenTrace();
    trace.begin('read');
    trace.end('read');
    trace.hydration({ assets: 3, hydrated: 3, failed: 0, bytes: 123, durationMs: 4.5 });
    trace.finish('Heavy.studio');

    const bundle = buildDiagnosticsBundle({
      document: docWith([]),
      assetStore: new AssetStore(),
      appVersion: 'test',
      device: DEVICE,
    });

    expect(bundle.lastOpenTrace).not.toBeNull();
    const finish = bundle.lastOpenTrace?.finish as { file: string };
    expect(finish.file).toBe('Heavy.studio');
    const hydration = bundle.lastOpenTrace?.hydration as { assets: number };
    expect(hydration.assets).toBe(3);
    expect(info).toHaveBeenCalled();
  });

  it('builds a chat-sendable file name', () => {
    const name = diagnosticsFileName('My: Project "*.studio"', new Date(2026, 10, 5, 17, 48, 9));
    expect(name.startsWith('studio-diagnostics-')).toBe(true);
    expect(name.endsWith('-20261105-174809.json')).toBe(true);
    expect(/[\\/:*?"<>|]/.test(name)).toBe(false);
  });
});
