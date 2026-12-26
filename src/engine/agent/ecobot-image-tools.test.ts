import { describe, expect, it, vi } from 'vitest';
import { DocumentStore } from '../document/store';
import { createFrame, createImage } from '../scene/factory';
import { createId, type NodeId } from '../scene/ids';
import { createEcoBotToolRegistry, findRegisteredTool } from './tools';
import { buildEcoBotSystemPrompt } from './providers';
import type { EcoBotImageEditRequest, EcoBotImageEditResult, EcoBotWorkspaceBridge } from './types';

function seedDocWithImage(options?: { count?: number; locked?: boolean; atRoot?: boolean }) {
  const store = new DocumentStore();
  const rootId = store.document.rootId;
  const board = createFrame({
    name: 'Main',
    position: { x: 100, y: 200 },
    size: { width: 1000, height: 800 },
    isArtboard: true,
  });
  store.add(board, rootId);

  const count = options?.count ?? 1;
  const ids: NodeId[] = [];
  for (let i = 0; i < count; i += 1) {
    const img = createImage({
      name: `Photo ${i + 1}`,
      position: { x: 20 + i * 240, y: 30 },
      size: { width: 200, height: 100 },
      assetId: createId('asset'),
      assetMetadata: {
        mime: 'image/jpeg',
        byteLength: 1024,
        width: 1200,
        height: 600,
      },
      ...(options?.locked ? { locked: true } : {}),
    });
    store.add(img, options?.atRoot ? rootId : board.id);
    ids.push(img.id);
  }
  return { store, boardId: board.id, imageIds: ids };
}

function makeMockBridge(
  selectedIds: readonly NodeId[] = [],
  onEdit?: (req: EcoBotImageEditRequest) => Promise<EcoBotImageEditResult>,
  smartCached = true,
): EcoBotWorkspaceBridge {
  return {
    getSelectedNodeIds: () => selectedIds,
    isSmartBgModelCached: () => smartCached,
    editImageLayer:
      onEdit ??
      vi.fn(async (req: EcoBotImageEditRequest): Promise<EcoBotImageEditResult> => ({
        ok: true,
        nodeId: req.nodeId,
        oldWidth: 1200,
        oldHeight: 600,
        width: req.trimTransparent ? 420 : 1200,
        height: req.trimTransparent ? 510 : 600,
        mime: req.outputFormat === 'jpeg' ? 'image/jpeg' : req.outputFormat === 'webp' ? 'image/webp' : 'image/png',
        format: req.outputFormat ?? 'png',
        byteLength: 2048,
        trimmedToSubject: req.trimTransparent === true,
        appliedAdjustments: req.state.adjustments,
      })),
  };
}

describe('EcoBot image editing tools', () => {
  it('registers all image editing & artboard placement tools and documents them in system prompt', () => {
    const registry = createEcoBotToolRegistry();
    expect(findRegisteredTool(registry, 'list_images')).toBeDefined();
    expect(findRegisteredTool(registry, 'remove_image_background')).toBeDefined();
    expect(findRegisteredTool(registry, 'adjust_image_color')).toBeDefined();
    expect(findRegisteredTool(registry, 'crop_or_transform_image')).toBeDefined();
    expect(findRegisteredTool(registry, 'fit_and_center_in_artboard')).toBeDefined();
    const prompt = buildEcoBotSystemPrompt('fa');
    expect(prompt).toContain('remove_image_background');
    expect(prompt).toContain('trimTransparent');
    expect(prompt).toContain('fit_and_center_in_artboard');
    expect(prompt).toContain('confirmModelDownload');
    expect(prompt).toContain('Do NOT chain unrequested edits');
    expect(prompt).not.toContain('fillRatio: 0.78');
  });

  it('lists all image layers with metadata and Smart Subject cache status', async () => {
    const { store, imageIds } = seedDocWithImage({ count: 2 });
    const registry = createEcoBotToolRegistry();
    const tool = findRegisteredTool(registry, 'list_images')!;
    const res = await tool.execute({ store, bridge: makeMockBridge([], undefined, false) }, {}, 'c1');
    expect(res.ok).toBe(true);
    expect(res.data?.count).toBe(2);
    expect(res.data?.smartBgModelCached).toBe(false);
    expect(res.data?.smartBgModelSizeMB).toBe(45);
    const images = res.data?.images as Array<Record<string, unknown>>;
    expect(images.map((i) => i.id)).toEqual(imageIds);
    expect(images[0]?.naturalWidth).toBe(1200);
    expect(images[0]?.mime).toBe('image/jpeg');
  });

  it('asks for user choice/consent when Smart Subject model is not downloaded yet', async () => {
    const { store } = seedDocWithImage({ count: 1 });
    const onEdit = vi.fn(async (req: EcoBotImageEditRequest): Promise<EcoBotImageEditResult> => ({
      ok: true,
      nodeId: req.nodeId,
      width: 1200,
      height: 600,
      mime: 'image/png',
      format: 'png',
    }));
    const uncachedBridge = makeMockBridge([], onEdit, false);
    const registry = createEcoBotToolRegistry();
    const tool = findRegisteredTool(registry, 'remove_image_background')!;

    // Omitted engine when model is uncached must NOT silently run Color Key
    const omitted = await tool.execute({ store, bridge: uncachedBridge }, {}, 'c2a');
    expect(omitted.ok).toBe(false);
    expect(omitted.data?.needsUserChoice).toBe(true);
    expect(omitted.data?.needsDownloadConsent).toBe(true);
    expect(omitted.data?.modelSizeMB).toBe(45);
    expect(onEdit).not.toHaveBeenCalled();

    // Explicit smart without confirmModelDownload pauses for consent
    const unconfirmed = await tool.execute({ store, bridge: uncachedBridge }, { engine: 'smart' }, 'c2b');
    expect(unconfirmed.ok).toBe(false);
    expect(unconfirmed.data?.needsDownloadConsent).toBe(true);
    expect(onEdit).not.toHaveBeenCalled();

    // Explicit smart WITH confirmModelDownload proceeds
    const confirmed = await tool.execute(
      { store, bridge: uncachedBridge },
      { engine: 'smart', confirmModelDownload: true },
      'c2c',
    );
    expect(confirmed.ok).toBe(true);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit.mock.calls[0]?.[0].useSmartBg).toBe(true);

    // Explicit color proceeds immediately without download
    const color = await tool.execute(
      { store, bridge: uncachedBridge },
      { engine: 'color', tolerance: 30 },
      'c2d',
    );
    expect(color.ok).toBe(true);
    expect(onEdit.mock.calls[1]?.[0].useSmartBg).toBe(false);
  });

  it('defaults to Smart Subject automatically when the model is already cached', async () => {
    const { store, imageIds } = seedDocWithImage({ count: 1 });
    const captured: EcoBotImageEditRequest[] = [];
    const bridge = makeMockBridge([], async (req) => {
      captured.push(req);
      return { ok: true, nodeId: req.nodeId, width: 1200, height: 600, mime: 'image/png', format: 'png' };
    }, true);
    const registry = createEcoBotToolRegistry();
    const tool = findRegisteredTool(registry, 'remove_image_background')!;
    expect(tool.declaration.timeoutMs).toBe(240_000);

    const res = await tool.execute({ store, bridge }, {}, 'c3');
    expect(res.ok).toBe(true);
    expect(captured[0]?.nodeId).toBe(imageIds[0]);
    expect(captured[0]?.useSmartBg).toBe(true);
    expect(captured[0]?.outputFormat).toBe('png');
    expect(captured[0]?.state.bgRemoval?.engine).toBe('smart');
  });

  it('forwards AbortSignal and live downloading/segmenting progress from remove_image_background', async () => {
    const { store } = seedDocWithImage({ count: 1 });
    const controller = new AbortController();
    const receivedProgress: Array<{ phase: 'loading' | 'processing'; percent: number; label?: string }> = [];
    let seenSignal: AbortSignal | undefined;

    const bridge = makeMockBridge([], async (req) => {
      seenSignal = req.signal;
      req.onProgress?.({ phase: 'loading', percent: 42.4 });
      req.onProgress?.({ phase: 'processing', percent: 118 });
      return { ok: true, nodeId: req.nodeId, width: 1200, height: 600, mime: 'image/png', format: 'png' };
    }, true);

    const registry = createEcoBotToolRegistry();
    const tool = findRegisteredTool(registry, 'remove_image_background')!;
    const res = await tool.execute(
      {
        store,
        bridge,
        signal: controller.signal,
        reportProgress: (p) => receivedProgress.push(p),
      },
      { engine: 'smart' },
      'c3-progress',
    );
    expect(res.ok).toBe(true);
    expect(seenSignal).toBe(controller.signal);
    expect(receivedProgress).toEqual([
      { phase: 'loading', percent: 42, label: 'Downloading Smart Subject model… 42%' },
      { phase: 'processing', percent: 100, label: 'Segmenting subject… 100%' },
    ]);
  });

  it('handles multiple images cleanly by using selection or returning helpful error', async () => {
    const { store, imageIds } = seedDocWithImage({ count: 2 });
    const registry = createEcoBotToolRegistry();
    const tool = findRegisteredTool(registry, 'adjust_image_color')!;

    const errRes = await tool.execute({ store, bridge: makeMockBridge([]) }, { auto: true }, 'c4');
    expect(errRes.ok).toBe(false);
    expect(errRes.error).toContain('Photo 1');
    expect(errRes.error).toContain('Photo 2');

    const captured: EcoBotImageEditRequest[] = [];
    const bridge = makeMockBridge([imageIds[1]!], async (req) => {
      captured.push(req);
      return { ok: true, nodeId: req.nodeId, width: 1200, height: 600, format: 'png' };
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

  it('supports crop_or_transform_image with trimTransparent, aspectRatio, explicit crop, rotate, flip, and cutouts', async () => {
    const { store, imageIds } = seedDocWithImage({ count: 1 });
    const captured: EcoBotImageEditRequest[] = [];
    const bridge = makeMockBridge([], async (req) => {
      captured.push(req);
      return {
        ok: true,
        nodeId: req.nodeId,
        oldWidth: 1200,
        oldHeight: 600,
        width: req.trimTransparent ? 420 : 600,
        height: req.trimTransparent ? 510 : 600,
        format: 'png',
        trimmedToSubject: req.trimTransparent === true,
      };
    });
    const registry = createEcoBotToolRegistry();
    const tool = findRegisteredTool(registry, 'crop_or_transform_image')!;

    // Tight transparent crop around subject
    const trimRes = await tool.execute(
      { store, bridge },
      { trimTransparent: true, trimPaddingPercent: 4, aspectRatio: '16:9' },
      'c8a',
    );
    expect(trimRes.ok).toBe(true);
    expect(trimRes.data?.trimmedToSubject).toBe(true);
    expect(captured[0]?.trimTransparent).toBe(true);
    expect(captured[0]?.trimPaddingPercent).toBe(4);
    expect(captured[0]?.aspectRatio).toBeUndefined();

    // Centered aspectRatio crop
    const r1 = await tool.execute(
      { store, bridge },
      { aspectRatio: '1:1', rotate: 90, flipH: true, straighten: 2.5 },
      'c8b',
    );
    expect(r1.ok).toBe(true);
    expect(captured[1]?.nodeId).toBe(imageIds[0]);
    expect(captured[1]?.aspectRatio).toBe('1:1');
    expect(captured[1]?.state.rotate).toBe(90);
    expect(captured[1]?.state.flipH).toBe(true);
    expect(captured[1]?.state.straighten).toBe(2.5);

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
    expect(captured[2]?.aspectRatio).toBeUndefined();
    expect(captured[2]?.state.crop).toEqual({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 });
    expect(captured[2]?.state.cutouts).toHaveLength(1);
  });

  it('scales and centers a layer mathematically inside its owning or target artboard', async () => {
    const registry = createEcoBotToolRegistry();
    const fitTool = findRegisteredTool(registry, 'fit_and_center_in_artboard')!;

    // Direct child inside 1000x800 artboard, original 200x100 (2:1)
    const direct = seedDocWithImage({ count: 1, atRoot: false });
    const res1 = await fitTool.execute(
      { store: direct.store, bridge: makeMockBridge([]) },
      { fillRatio: 0.8, fit: 'contain', alignX: 'center', alignY: 'center' },
      'f1',
    );
    expect(res1.ok).toBe(true);
    const node1 = direct.store.nodes[direct.imageIds[0]!]!;
    // 80% of 1000 = 800w x 400h -> centered at (100, 200) local coordinates!
    expect(node1.size).toEqual({ width: 800, height: 400 });
    expect(node1.position).toEqual({ x: 100, y: 200 });

    // Root-level layer aligned relative to artboard positioned at (100, 200)
    const rootDoc = seedDocWithImage({ count: 1, atRoot: true });
    const res2 = await fitTool.execute(
      { store: rootDoc.store, bridge: makeMockBridge([]) },
      { fillRatio: 0.8, alignX: 'center', alignY: 'center' },
      'f2',
    );
    expect(res2.ok).toBe(true);
    const node2 = rootDoc.store.nodes[rootDoc.imageIds[0]!]!;
    expect(node2.size).toEqual({ width: 800, height: 400 });
    // World position = artboard (100, 200) + local (100, 200) = (200, 400)
    expect(node2.position).toEqual({ x: 200, y: 400 });
  });

  it('rejects empty adjust_image_color calls, locked images, and missing bridge', async () => {
    const { store } = seedDocWithImage({ count: 1 });
    const registry = createEcoBotToolRegistry();
    const adjTool = findRegisteredTool(registry, 'adjust_image_color')!;
    const empty = await adjTool.execute({ store, bridge: makeMockBridge() }, {}, 'c6');
    expect(empty.ok).toBe(false);

    const locked = seedDocWithImage({ count: 1, locked: true });
    const lockedRes = await adjTool.execute({ store: locked.store, bridge: makeMockBridge() }, { auto: true }, 'c7');
    expect(lockedRes.ok).toBe(false);
    expect(lockedRes.error).toMatch(/locked/i);

    const rmTool = findRegisteredTool(registry, 'remove_image_background')!;
    const missing = await rmTool.execute({ store, bridge: {} }, { engine: 'color' }, 'c10');
    expect(missing.ok).toBe(false);
    expect(missing.error).toMatch(/unavailable/i);
  });
});
