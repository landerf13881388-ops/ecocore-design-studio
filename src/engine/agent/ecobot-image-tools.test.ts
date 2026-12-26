import { describe, expect, it, vi } from 'vitest';
import { DocumentStore } from '../document/store';
import { createFrame, createImage } from '../scene/factory';
import { createId, type NodeId } from '../scene/ids';
import { createEcoBotToolRegistry, findRegisteredTool } from './tools';
import { buildEcoBotSystemPrompt } from './providers';
import type { EcoBotImageEditRequest, EcoBotImageEditResult, EcoBotWorkspaceBridge } from './types';

function seedDocWithImage(options?: { count?: number; locked?: boolean }) {
  const store = new DocumentStore();
  const rootId = store.document.rootId;
  const board = createFrame({
    name: 'Main',
    position: { x: 0, y: 0 },
    size: { width: 800, height: 600 },
  });
  store.add(board, rootId);

  const count = options?.count ?? 1;
  const ids: NodeId[] = [];
  for (let i = 0; i < count; i += 1) {
    const img = createImage({
      name: `Photo ${i + 1}`,
      position: { x: 40 + i * 240, y: 40 },
      size: { width: 400, height: 300 },
      assetId: createId('asset'),
      assetMetadata: {
        mime: 'image/jpeg',
        byteLength: 1024,
        width: 1200,
        height: 900,
      },
      ...(options?.locked ? { locked: true } : {}),
    });
    store.add(img, board.id);
    ids.push(img.id);
  }
  return { store, boardId: board.id, imageIds: ids };
}

function makeMockBridge(
  selectedIds: readonly NodeId[] = [],
  onEdit?: (req: EcoBotImageEditRequest) => Promise<EcoBotImageEditResult>,
): EcoBotWorkspaceBridge {
  return {
    getSelectedNodeIds: () => selectedIds,
    editImageLayer:
      onEdit ??
      vi.fn(async (req: EcoBotImageEditRequest): Promise<EcoBotImageEditResult> => ({
        ok: true,
        nodeId: req.nodeId,
        oldWidth: 1200,
        oldHeight: 900,
        width: 1200,
        height: 900,
        mime: req.outputFormat === 'jpeg' ? 'image/jpeg' : req.outputFormat === 'webp' ? 'image/webp' : 'image/png',
        format: req.outputFormat ?? 'png',
        byteLength: 2048,
        appliedAdjustments: req.state.adjustments,
      })),
  };
}

describe('EcoBot image editing tools', () => {
  it('registers list_images, remove_image_background, adjust_image_color, and crop_or_transform_image', () => {
    const registry = createEcoBotToolRegistry();
    expect(findRegisteredTool(registry, 'list_images')).toBeDefined();
    expect(findRegisteredTool(registry, 'remove_image_background')).toBeDefined();
    expect(findRegisteredTool(registry, 'adjust_image_color')).toBeDefined();
    expect(findRegisteredTool(registry, 'crop_or_transform_image')).toBeDefined();
    const prompt = buildEcoBotSystemPrompt('fa');
    expect(prompt).toContain('remove_image_background');
    expect(prompt).toContain('adjust_image_color');
    expect(prompt).toContain('crop_or_transform_image');
  });

  it('lists all image layers with metadata', async () => {
    const { store, imageIds } = seedDocWithImage({ count: 2 });
    const registry = createEcoBotToolRegistry();
    const tool = findRegisteredTool(registry, 'list_images')!;
    const res = await tool.execute({ store, bridge: makeMockBridge() }, {}, 'c1');
    expect(res.ok).toBe(true);
    expect(res.data?.count).toBe(2);
    const images = res.data?.images as Array<Record<string, unknown>>;
    expect(images.map((i) => i.id)).toEqual(imageIds);
    expect(images[0]?.naturalWidth).toBe(1200);
    expect(images[0]?.mime).toBe('image/jpeg');
  });

  it('removes background with Color Key or Smart Subject and forces PNG output', async () => {
    const { store, imageIds } = seedDocWithImage({ count: 1 });
    const captured: EcoBotImageEditRequest[] = [];
    const bridge = makeMockBridge([], async (req) => {
      captured.push(req);
      return { ok: true, nodeId: req.nodeId, width: 1200, height: 900, mime: 'image/png', format: 'png' };
    });
    const registry = createEcoBotToolRegistry();
    const tool = findRegisteredTool(registry, 'remove_image_background')!;
    expect(tool.declaration.timeoutMs).toBe(120_000);

    // Defaults to sole image layer + color engine
    const colorRes = await tool.execute({ store, bridge }, { tolerance: 32, defringe: 60 }, 'c2');
    expect(colorRes.ok).toBe(true);
    expect(captured[0]?.nodeId).toBe(imageIds[0]);
    expect(captured[0]?.useSmartBg).toBe(false);
    expect(captured[0]?.outputFormat).toBe('png');
    expect(captured[0]?.state.bgRemoval?.enabled).toBe(true);
    expect(captured[0]?.state.bgRemoval?.tolerance).toBe(32);
    expect(captured[0]?.state.bgRemoval?.defringe).toBe(60);

    // Smart Subject engine
    const smartRes = await tool.execute(
      { store, bridge },
      { nodeId: 'Photo 1', engine: 'smart' },
      'c3',
    );
    expect(smartRes.ok).toBe(true);
    expect(captured[1]?.useSmartBg).toBe(true);
    expect(captured[1]?.state.bgRemoval?.engine).toBe('smart');
  });

  it('handles multiple images cleanly by using selection or returning helpful error', async () => {
    const { store, imageIds } = seedDocWithImage({ count: 2 });
    const registry = createEcoBotToolRegistry();
    const tool = findRegisteredTool(registry, 'adjust_image_color')!;

    // No nodeId and no selection -> clear error listing available images
    const errRes = await tool.execute({ store, bridge: makeMockBridge([]) }, { auto: true }, 'c4');
    expect(errRes.ok).toBe(false);
    expect(errRes.error).toContain('Photo 1');
    expect(errRes.error).toContain('Photo 2');

    // Selection resolves target automatically
    const captured: EcoBotImageEditRequest[] = [];
    const bridge = makeMockBridge([imageIds[1]!], async (req) => {
      captured.push(req);
      return { ok: true, nodeId: req.nodeId, width: 1200, height: 900, format: 'png' };
    });
    const okRes = await tool.execute(
      { store, bridge },
      { auto: true, brightness: 0, filterId: 'cinematic', filterIntensity: 70 },
      'c5',
    );
    expect(okRes.ok).toBe(true);
    expect(captured[0]?.nodeId).toBe(imageIds[1]);
    expect(captured[0]?.autoAdjust).toBe(true);
    expect(captured[0]?.adjustmentOverrides).toEqual({ brightness: 0 });
    expect(captured[0]?.state.filterId).toBe('cinematic');
    expect(captured[0]?.state.filterIntensity).toBe(70);
  });

  it('rejects empty adjust_image_color calls and locked images', async () => {
    const { store } = seedDocWithImage({ count: 1 });
    const registry = createEcoBotToolRegistry();
    const tool = findRegisteredTool(registry, 'adjust_image_color')!;
    const empty = await tool.execute({ store, bridge: makeMockBridge() }, {}, 'c6');
    expect(empty.ok).toBe(false);

    const locked = seedDocWithImage({ count: 1, locked: true });
    const lockedRes = await tool.execute({ store: locked.store, bridge: makeMockBridge() }, { auto: true }, 'c7');
    expect(lockedRes.ok).toBe(false);
    expect(lockedRes.error).toMatch(/locked/i);
  });

  it('supports crop_or_transform_image with aspectRatio, explicit crop, rotate, flip, and cutouts', async () => {
    const { store, imageIds } = seedDocWithImage({ count: 1 });
    const captured: EcoBotImageEditRequest[] = [];
    const bridge = makeMockBridge([], async (req) => {
      captured.push(req);
      return { ok: true, nodeId: req.nodeId, oldWidth: 1200, oldHeight: 900, width: 900, height: 900, format: 'png' };
    });
    const registry = createEcoBotToolRegistry();
    const tool = findRegisteredTool(registry, 'crop_or_transform_image')!;

    // Centered aspectRatio crop
    const r1 = await tool.execute(
      { store, bridge },
      { aspectRatio: '1:1', rotate: 90, flipH: true, straighten: 2.5 },
      'c8',
    );
    expect(r1.ok).toBe(true);
    expect(captured[0]?.nodeId).toBe(imageIds[0]);
    expect(captured[0]?.aspectRatio).toBe('1:1');
    expect(captured[0]?.state.rotate).toBe(90);
    expect(captured[0]?.state.flipH).toBe(true);
    expect(captured[0]?.state.straighten).toBe(2.5);

    // Explicit crop rect + cutout overrides aspectRatio
    const r2 = await tool.execute(
      { store, bridge },
      {
        aspectRatio: '16:9',
        crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
        cutouts: [{ x: 0.2, y: 0.2, width: 0.15, height: 0.15 }],
      },
      'c9',
    );
    expect(r2.ok).toBe(true);
    expect(captured[1]?.aspectRatio).toBeUndefined();
    expect(captured[1]?.state.crop).toEqual({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 });
    expect(captured[1]?.state.cutouts).toHaveLength(1);
  });

  it('returns clear error when editImageLayer bridge is unavailable', async () => {
    const { store } = seedDocWithImage({ count: 1 });
    const registry = createEcoBotToolRegistry();
    const tool = findRegisteredTool(registry, 'remove_image_background')!;
    const res = await tool.execute({ store, bridge: {} }, { engine: 'color' }, 'c10');
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/unavailable/i);
  });
});
