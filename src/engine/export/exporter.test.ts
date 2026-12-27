import { describe, expect, it, vi } from 'vitest';
import { createRect, createEllipse, createFrame, createGroup, createImage, createText } from '../scene/factory';
import type { NodeMap } from '../scene/scene';
import type { NodeId } from '../scene/ids';
import { buildDrawList } from '../render/drawlist';
import {
  clearImageCache,
  expireImageResampleGestureForTests,
  markImageResampleGesture,
} from '../render/painter';
import { resolveExportRegion, ExportRegionError } from './bounds';
import { buildExportPayload, collectRegionImageSources } from './index';
import { buildSinglePagePdf, buildMultiPagePdf } from './pdf';
import { autoSuffixForScale, collectExportTargets, planExports, sanitizeExportBase } from './plan';
import { buildExportSvg } from './svg';
import { renderExportToCanvas } from './raster';
import { clampExportScale, exportPixelSize, MAX_EXPORT_SIDE_PX } from './types';

const ROOT = 'root' as NodeId;
const BOARD = 'board' as NodeId;
const SQUARE = 'square' as NodeId;
const CIRCLE = 'circle' as NodeId;
const LABEL = 'label' as NodeId;

function buildDoc(): { nodes: NodeMap; rootId: NodeId; artboards: NodeId[] } {
  const board = createFrame({
    id: BOARD,
    name: 'Board',
    isArtboard: true,
    size: { width: 800, height: 600 },
    position: { x: 0, y: 0 },
    parent: ROOT,
    children: [SQUARE, CIRCLE, LABEL],
  });
  const square = createRect({
    id: SQUARE,
    name: 'Square',
    parent: BOARD,
    position: { x: 40, y: 40 },
    size: { width: 200, height: 200 },
    fills: [{ type: 'solid', color: '#ff0000', opacity: 1 }],
  });
  const circle = createEllipse({
    id: CIRCLE,
    name: 'Circle',
    parent: BOARD,
    position: { x: 500, y: 300 },
    size: { width: 100, height: 100 },
    fills: [{ type: 'solid', color: '#00ff00', opacity: 0.5 }],
  });
  const label = createText({
    id: LABEL,
    name: 'Label',
    parent: BOARD,
    position: { x: 40, y: 300 },
    size: { width: 160, height: 24 },
    text: 'Hello',
  });
  const root = createGroup({ id: ROOT, name: 'Root', children: [BOARD] });
  const nodes = { [ROOT]: root, [BOARD]: board, [SQUARE]: square, [CIRCLE]: circle, [LABEL]: label };
  return { nodes: nodes as unknown as NodeMap, rootId: ROOT, artboards: [BOARD] };
}

describe('export bounds', () => {
  it('resolves the selection to the union of selected roots and an include mask', () => {
    const doc = buildDoc();
    const region = resolveExportRegion({ ...doc, selection: [SQUARE, CIRCLE] }, 'selection');
    expect(region.includeRoots).toEqual([SQUARE, CIRCLE]);
    expect(region.bounds).toEqual({ x: 40, y: 40, width: 560, height: 360 });
    expect(region.artboards).toEqual([]);
  });

  it('resolves the current artboard from the selection, then the first board', () => {
    const doc = buildDoc();
    const fromSelection = resolveExportRegion({ ...doc, selection: [CIRCLE] }, 'artboard');
    expect(fromSelection.artboards).toEqual([BOARD]);
    expect(fromSelection.bounds).toEqual({ x: 0, y: 0, width: 800, height: 600 });
    const fallback = resolveExportRegion({ ...doc, selection: [] }, 'artboard');
    expect(fallback.artboards).toEqual([BOARD]);
  });

  it('rejects an empty selection and a boardless document', () => {
    const doc = buildDoc();
    expect(() => resolveExportRegion({ ...doc, selection: [] }, 'selection')).toThrow(ExportRegionError);
    const boardless = { ...doc, artboards: [] as NodeId[] };
    expect(() => resolveExportRegion({ ...boardless, selection: [] }, 'artboard')).toThrow(ExportRegionError);
  });
});

describe('export size clamping', () => {
  it('keeps sane scales untouched and clamps huge outputs', () => {
    expect(exportPixelSize({ x: 0, y: 0, width: 100, height: 50 }, 2)).toEqual({
      width: 200,
      height: 100,
      scale: 2,
    });
    const clamped = clampExportScale({ x: 0, y: 0, width: 100000, height: 50000 }, 1);
    const size = exportPixelSize({ x: 0, y: 0, width: 100000, height: 50000 }, 1);
    expect(size.width).toBeLessThanOrEqual(MAX_EXPORT_SIDE_PX);
    expect(size.height).toBeLessThanOrEqual(MAX_EXPORT_SIDE_PX);
    expect(clamped).toBeLessThan(1);
  });
});

describe('pdf builder', () => {
  it('produces a structurally valid single-page pdf with an image xobject', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
    const bytes = buildSinglePagePdf({ jpeg, widthPx: 800, heightPx: 600, title: 'Board' });
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    // Every xref offset must point exactly at its "N 0 obj" line.
    const xrefStart = Number(/startxref\n(\d+)\n%%EOF/.exec(text)![1]);
    const xrefBlock = text.slice(xrefStart);
    const offsets = [...xrefBlock.matchAll(/^(\d{10}) 00000 n /gm)].map((match) => Number(match[1]));
    expect(offsets).toHaveLength(6);
    offsets.forEach((offset, index) => {
      expect(text.slice(offset).startsWith(`${index + 1} 0 obj\n`)).toBe(true);
    });
    expect(text).toContain('/MediaBox [0 0 600 450]');
    expect(text).toContain('/Filter /DCTDecode');
    expect(text).toContain('/Width 800');
  });

  it('rejects empty jpeg payloads', () => {
    expect(() => buildSinglePagePdf({ jpeg: new Uint8Array(0), widthPx: 10, heightPx: 10 })).toThrow(RangeError);
  });
});

describe('svg exporter', () => {
  it('serialises shapes, text and the camera window into vector elements', async () => {
    const doc = buildDoc();
    const svg = await buildExportSvg({
      nodes: doc.nodes,
      rootId: doc.rootId,
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      scale: 1,
      artboards: doc.artboards,
      title: 'Board',
    });
    expect(
      svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">'),
    ).toBe(true);
    expect(svg).toContain('<title>Board</title>');
    expect(svg).toContain('rx="0"');
    expect(svg).toContain('fill="#ff0000"');
    expect(svg).toContain('fill-opacity="0.5"');
    expect(svg).toContain('<ellipse cx="50" cy="50" rx="50" ry="50"');
    expect(svg).toContain('dominant-baseline="alphabetic"');
    expect(svg).toContain('>Hello</tspan>');
    expect(svg).toContain('transform="scale(1) translate(0 0)"');
  });

  it('scales the canvas window through the root transform', async () => {
    const doc = buildDoc();
    const svg = await buildExportSvg({
      nodes: doc.nodes,
      rootId: doc.rootId,
      bounds: { x: 40, y: 40, width: 400, height: 300 },
      scale: 2,
      artboards: doc.artboards,
    });
    expect(
      svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">'),
    ).toBe(true);
    expect(svg).toContain('scale(2) translate(-40 -40)');
  });

  it('clips fixed-size text in SVG just like the canvas frame', async () => {
    const doc = buildDoc();
    const label = createText({
      id: LABEL,
      name: 'Label',
      parent: BOARD,
      position: { x: 40, y: 300 },
      size: { width: 40, height: 24 },
      text: 'aa bb cc',
      autoSize: 'fixed',
    });
    const nodes = { ...doc.nodes, [LABEL]: label } as NodeMap;
    const svg = await buildExportSvg({
      nodes,
      rootId: doc.rootId,
      bounds: { x: 40, y: 300, width: 40, height: 24 },
      scale: 1,
      artboards: [],
      includeRoots: [LABEL],
      measureText: (text) => text.length * 10,
    });
    expect(svg).toContain('<clipPath id="text-clip-');
    expect(svg).toContain('clip-path="url(#text-clip-');
    expect(svg).toContain('>aa</tspan>');
    expect(svg).toContain('>bb</tspan>');
    expect(svg).toContain('>cc</tspan>');
  });

  it('masks a selection export to the include roots only', async () => {
    const doc = buildDoc();
    const svg = await buildExportSvg({
      nodes: doc.nodes,
      rootId: doc.rootId,
      bounds: { x: 40, y: 40, width: 200, height: 200 },
      scale: 1,
      artboards: [],
      includeRoots: [SQUARE],
    });
    expect(svg).toContain('#ff0000');
    expect(svg).not.toContain('#00ff00');
    expect(svg).not.toContain('Hello');
  });

  it('writes uniform corners as rx and mixed corners as a per-corner path', async () => {
    const doc = buildDoc();
    const nodes = { ...doc.nodes } as Record<NodeId, ReturnType<typeof createRect>>;
    nodes[SQUARE] = createRect({
      id: SQUARE,
      name: 'Square',
      parent: BOARD,
      position: { x: 40, y: 40 },
      size: { width: 200, height: 200 },
      cornerRadius: 16,
      fills: [{ type: 'solid', color: '#ff0000', opacity: 1 }],
    });
    const uniform = await buildExportSvg({
      nodes: nodes as unknown as NodeMap,
      rootId: doc.rootId,
      bounds: { x: 40, y: 40, width: 200, height: 200 },
      scale: 1,
      artboards: [],
      includeRoots: [SQUARE],
    });
    expect(uniform).toContain('rx="16"');

    nodes[SQUARE] = createRect({
      id: SQUARE,
      name: 'Square',
      parent: BOARD,
      position: { x: 40, y: 40 },
      size: { width: 200, height: 200 },
      cornerRadius: 16,
      cornerRadii: [16, 8, 0, 12],
      fills: [{ type: 'solid', color: '#ff0000', opacity: 1 }],
    });
    const mixed = await buildExportSvg({
      nodes: nodes as unknown as NodeMap,
      rootId: doc.rootId,
      bounds: { x: 40, y: 40, width: 200, height: 200 },
      scale: 1,
      artboards: [],
      includeRoots: [SQUARE],
    });
    // A <rect> only carries one rx pair, so mixed corners become a path:
    // M (tl) → L (w-tr) → A tr → L (w, h-br) → A br → L (bl) → A bl → L 0 tl → A tl.
    expect(mixed).not.toContain('rx=');
    expect(mixed).toContain('M 16 0 L 192 0 A 8 8 0 0 1 200 8');
    expect(mixed).toContain('L 200 200 L 12 200 A 12 12 0 0 1 0 188 L 0 16 A 16 16 0 0 1 16 0');
  });

  it('falls back to the placeholder pattern when an image cannot be embedded', async () => {
    const board = createFrame({
      id: 'board2' as NodeId,
      isArtboard: true,
      parent: ROOT,
      size: { width: 100, height: 100 },
      children: ['img' as NodeId],
    });
    const image = {
      ...createRect({ id: 'img' as NodeId, parent: board.id }),
      type: 'image' as const,
      src: 'blob:missing',
      fit: 'cover' as const,
      assetId: 'asset-1',
    };
    const root = createGroup({ id: ROOT, name: 'Root', children: [board.id] });
    const imageId = 'img' as NodeId;
    const nodes = { [ROOT]: root, [board.id]: board, [imageId]: image };
    const svg = await buildExportSvg({
      nodes: nodes as unknown as NodeMap,
      rootId: ROOT,
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      scale: 1,
      artboards: [board.id],
      resolveImageSource: () => 'blob:resolved',
      toDataUrl: async () => null,
    });
    expect(svg).toContain('fill="#27303d"');
  });
});

describe('draw list include mask', () => {
  it('paints only masked subtrees and threads ancestor transforms', () => {
    const board = createFrame({
      id: 'board3' as NodeId,
      isArtboard: true,
      parent: ROOT,
      size: { width: 400, height: 400 },
      rotation: 0.1,
      children: ['inner' as NodeId],
    });
    const inner = createRect({
      id: 'inner' as NodeId,
      parent: board.id,
      position: { x: 10, y: 10 },
      size: { width: 50, height: 50 },
      fills: [{ type: 'solid', color: '#123456', opacity: 1 }],
    });
    const stray = createRect({
      id: 'stray' as NodeId,
      parent: ROOT,
      position: { x: 0, y: 0 },
      size: { width: 20, height: 20 },
      fills: [{ type: 'solid', color: '#654321', opacity: 1 }],
    });
    const root = createGroup({ id: ROOT, name: 'Root', children: [board.id, stray.id] });
    const nodes = {
      [ROOT]: root,
      [board.id]: board,
      [inner.id]: inner,
      [stray.id]: stray,
    } as unknown as NodeMap;
    const commands = buildDrawList(nodes, ROOT, {
      camera: { x: 0, y: 0, zoom: 1 },
      viewport: { width: 4000, height: 4000 },
      cull: false,
      includeRoots: ['inner' as NodeId],
    });
    expect(commands.some((command) => command.kind === 'rect' && command.nodeId === inner.id)).toBe(true);
    expect(commands.some((command) => command.kind === 'rect' && command.nodeId === stray.id)).toBe(false);
    // The artboard itself paints nothing under the mask; it only threads
    // its rotation into the child's emission matrix.
    expect(commands.some((command) => command.nodeId === board.id)).toBe(false);
    const emitted = commands.find((command) => command.kind === 'rect' && command.nodeId === inner.id);
    if (emitted === undefined || emitted.kind !== 'rect') throw new Error('inner rect was not emitted');
    expect(emitted.matrix.b).toBeCloseTo(Math.sin(0.1), 5);
    expect(emitted.matrix.a).toBeCloseTo(Math.cos(0.1), 5);
  });
});

describe('figma export plan', () => {
  it('collects one target per selected top-level root with layer names', () => {
    const doc = buildDoc();
    const targets = collectExportTargets({ ...doc, selection: [SQUARE, CIRCLE] });
    expect(targets.map((target) => target.nodeId)).toEqual([SQUARE, CIRCLE]);
    expect(targets.map((target) => target.name)).toEqual(['Square', 'Circle']);
    expect(targets[0]!.bounds).toMatchObject({ width: 200, height: 200 });
  });

  it('plans one file per layer per row with figma naming', () => {
    const doc = buildDoc();
    const targets = collectExportTargets({ ...doc, selection: [SQUARE, CIRCLE] });
    const planned = planExports(targets, [
      { format: 'png', scale: 1, suffix: '' },
      { format: 'png', scale: 2, suffix: '@2x' },
      { format: 'svg', scale: 1, suffix: '' },
    ]);
    expect(planned.map((item) => item.fileName)).toEqual([
      'Square.png',
      'Square@2x.png',
      'Square.svg',
      'Circle.png',
      'Circle@2x.png',
      'Circle.svg',
    ]);
    expect(planned[1]!.pixelWidth).toBe(400);
    expect(planned[1]!.pixelHeight).toBe(400);
    expect(planned[2]!.pixelWidth).toBe(200);
  });

  it('keeps a batch collision-free by numbering repeats', () => {
    const doc = buildDoc();
    const targets = collectExportTargets({ ...doc, selection: [SQUARE] });
    const planned = planExports(targets, [
      { format: 'png', scale: 1, suffix: '' },
      { format: 'png', scale: 1, suffix: '' },
      { format: 'png', scale: 1, suffix: '' },
    ]);
    expect(planned.map((item) => item.fileName)).toEqual([
      'Square.png',
      'Square 2.png',
      'Square 3.png',
    ]);
  });

  it('derives the custom-width multiplier per layer', () => {
    const doc = buildDoc();
    const targets = collectExportTargets({ ...doc, selection: [SQUARE, CIRCLE] });
    const planned = planExports(targets, [
      { format: 'png', scale: 1, suffix: '', customWidthPx: 400 },
    ]);
    // Square is 200 document units wide → 2x; Circle is 100 → 4x. Both land
    // at the requested 400px width with their own aspect-true height.
    expect(planned[0]!.pixelWidth).toBe(400);
    expect(planned[0]!.pixelHeight).toBe(400);
    expect(planned[1]!.pixelWidth).toBe(400);
    expect(planned[1]!.pixelHeight).toBe(400);
  });

  it('sanitizes planned names and auto-fills figma suffixes', () => {
    expect(sanitizeExportBase('Hero: Final?')).toBe('Hero- Final-');
    expect(autoSuffixForScale(1)).toBe('@1x');
    expect(autoSuffixForScale(0.25)).toBe('@0.25x');
  });
});

describe('multi-page pdf builder', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);

  it('emits one page per frame with an exact xref', () => {
    const bytes = buildMultiPagePdf({
      pages: [
        { jpeg, widthPx: 800, heightPx: 600 },
        { jpeg, widthPx: 390, heightPx: 780 },
      ],
      title: 'Boards',
    });
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('/Count 2');
    expect(text).toContain('/Kids [3 0 R 6 0 R]');
    const xrefStart = Number(/startxref\n(\d+)\n%%EOF/.exec(text)![1]);
    const xrefBlock = text.slice(xrefStart);
    const offsets = [...xrefBlock.matchAll(/^(\d{10}) 00000 n /gm)].map((match) =>
      Number(match[1]),
    );
    // catalog + pages tree + 2 × (page, image, content) + info
    expect(offsets).toHaveLength(9);
    offsets.forEach((offset, index) => {
      expect(text.slice(offset).startsWith(`${index + 1} 0 obj\n`)).toBe(true);
    });
  });

  it('rejects an empty page list and empty page payloads', () => {
    expect(() => buildMultiPagePdf({ pages: [] })).toThrow(RangeError);
    expect(() =>
      buildMultiPagePdf({ pages: [{ jpeg: new Uint8Array(0), widthPx: 10, heightPx: 10 }] }),
    ).toThrow(RangeError);
  });
});

/**
 * Records the painter's 2D calls well enough to assert what an export render
 * actually painted: every `fill()` captures the fillStyle in force, and the
 * background `fillRect` arguments are kept verbatim.
 */
function createRecordingExportContext() {
  const fills: string[] = [];
  const fillRects: unknown[][] = [];
  const record = (): () => void => () => {};
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineJoin: 'miter',
    lineCap: 'butt',
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    setTransform: record(),
    transform: record(),
    clearRect: record(),
    fillRect: (...args: unknown[]) => {
      fillRects.push(args);
    },
    save: record(),
    restore: record(),
    beginPath: record(),
    closePath: record(),
    moveTo: record(),
    lineTo: record(),
    arcTo: record(),
    arc: record(),
    ellipse: record(),
    rect: record(),
    clip: record(),
    fill: () => {
      fills.push(String(ctx.fillStyle));
    },
    stroke: record(),
    fillText: record(),
    strokeText: record(),
  };
  return { ctx, fills, fillRects };
}

describe('export raster rendering', () => {
  // Regression for the @2x/@3x/@4x content loss: the raster exporter used to
  // pass the viewport in scene units, so the draw list derived the visible
  // world as `bounds / scale` and culled everything outside the top-left
  // 1/scale² corner. A tall board with content near the bottom exposes it.
  function buildTallBoard(): { nodes: NodeMap; rootId: NodeId; artboards: NodeId[] } {
    const board = createFrame({
      id: BOARD,
      name: 'Board',
      isArtboard: true,
      size: { width: 800, height: 1200 },
      position: { x: 0, y: 0 },
      parent: ROOT,
      children: ['top-rect' as NodeId, 'bottom-rect' as NodeId],
    });
    const top = createRect({
      id: 'top-rect' as NodeId,
      name: 'Top',
      parent: BOARD,
      position: { x: 40, y: 40 },
      size: { width: 200, height: 200 },
      fills: [{ type: 'solid', color: '#ff0000', opacity: 1 }],
    });
    const bottom = createRect({
      id: 'bottom-rect' as NodeId,
      name: 'Bottom',
      parent: BOARD,
      position: { x: 40, y: 900 },
      size: { width: 200, height: 200 },
      fills: [{ type: 'solid', color: '#0000ff', opacity: 1 }],
    });
    const root = createGroup({ id: ROOT, name: 'Root', children: [BOARD] });
    const nodes = {
      [ROOT]: root,
      [BOARD]: board,
      ['top-rect' as NodeId]: top,
      ['bottom-rect' as NodeId]: bottom,
    } as unknown as NodeMap;
    return { nodes, rootId: ROOT, artboards: [BOARD] };
  }

  it('paints content across the whole region at 1x, 2x and 4x', () => {
    for (const scale of [1, 2, 4] as const) {
      const doc = buildTallBoard();
      const { ctx, fills, fillRects } = createRecordingExportContext();
      vi.stubGlobal('document', {
        createElement: (tag: string) =>
          tag === 'canvas'
            ? { width: 0, height: 0, getContext: () => ctx }
            : null,
      });
      try {
        const canvas = renderExportToCanvas({
          nodes: doc.nodes,
          rootId: doc.rootId,
          region: {
            scope: 'artboard',
            bounds: { x: 0, y: 0, width: 800, height: 1200 },
            artboards: [BOARD],
          },
          scale,
          transparent: false,
          background: '#ffffff',
        });
        expect(canvas).not.toBeNull();
        expect(canvas!.width).toBe(800 * scale);
        expect(canvas!.height).toBe(1200 * scale);
        expect(fills).toContain('#ff0000'); // top content
        expect(fills).toContain('#0000ff'); // bottom content — was culled past 1x
      } finally {
        vi.unstubAllGlobals();
      }
    }
  });

  it('covers the full canvas with the background, not just the 1x area', () => {
    const doc = buildTallBoard();
    const { ctx, fillRects } = createRecordingExportContext();
    vi.stubGlobal('document', {
      createElement: (tag: string) =>
        tag === 'canvas' ? { width: 0, height: 0, getContext: () => ctx } : null,
    });
    try {
      renderExportToCanvas({
        nodes: doc.nodes,
        rootId: doc.rootId,
        region: {
          scope: 'artboard',
          bounds: { x: 0, y: 0, width: 800, height: 1200 },
          artboards: [BOARD],
        },
        scale: 2,
        transparent: false,
        background: '#ffffff',
      });
      // The background fill must span the whole device canvas; the old
      // scene-unit viewport only painted the top-left quarter.
      expect(fillRects[0]).toEqual([0, 0, 1600, 2400]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('collects only visible images inside the target export region', () => {
    const boardA = createFrame({
      id: 'boardA' as NodeId,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 400 },
      isArtboard: true,
      children: ['imgVisible' as NodeId, 'imgHidden' as NodeId, 'imgLegacy' as NodeId],
    });
    const boardB = createFrame({
      id: 'boardB' as NodeId,
      position: { x: 500, y: 0 },
      size: { width: 400, height: 400 },
      isArtboard: true,
      children: ['imgOther' as NodeId],
    });
    const nodes: NodeMap = {
      [ROOT]: createFrame({
        id: ROOT,
        position: { x: 0, y: 0 },
        size: { width: 1200, height: 600 },
        children: ['boardA' as NodeId, 'boardB' as NodeId],
      }),
      boardA,
      boardB,
      imgVisible: {
        ...createImage({ id: 'imgVisible' as NodeId, src: '', position: { x: 0, y: 0 }, size: { width: 100, height: 100 } }),
        parent: 'boardA' as NodeId,
        assetId: 'a1',
      },
      imgHidden: {
        ...createImage({ id: 'imgHidden' as NodeId, src: '', position: { x: 0, y: 0 }, size: { width: 100, height: 100 } }),
        parent: 'boardA' as NodeId,
        assetId: 'a2',
        visible: false,
      },
      imgLegacy: {
        ...createImage({ id: 'imgLegacy' as NodeId, src: 'data:image/png;base64,abc', position: { x: 0, y: 0 }, size: { width: 100, height: 100 } }),
        parent: 'boardA' as NodeId,
      },
      imgOther: {
        ...createImage({ id: 'imgOther' as NodeId, src: '', position: { x: 0, y: 0 }, size: { width: 100, height: 100 } }),
        parent: 'boardB' as NodeId,
        assetId: 'b1',
      },
    };
    const sources = collectRegionImageSources(
      nodes,
      ROOT,
      {
        scope: 'selection',
        bounds: { x: 0, y: 0, width: 400, height: 400 },
        artboards: ['boardA' as NodeId],
        includeRoots: ['boardA' as NodeId],
      },
      (assetId) => `blob:${assetId}`,
    );
    expect(sources).toEqual(['blob:a1', 'data:image/png;base64,abc']);
  });

  it('buildExportPayload waits for cold images even during an active gesture before painting', async () => {
    clearImageCache();
    const drawImages: unknown[][] = [];
    const { ctx } = createRecordingExportContext();
    (ctx as unknown as { drawImage: (...args: unknown[]) => void }).drawImage = (...args) => {
      drawImages.push(args);
    };
    const createdImages: Array<{
      src: string;
      naturalWidth: number;
      naturalHeight: number;
      width: number;
      height: number;
      onload: (() => void) | null;
      onerror: (() => void) | null;
    }> = [];
    class DeferredImage {
      src = '';
      naturalWidth = 400;
      naturalHeight = 300;
      width = 400;
      height = 300;
      decoding = 'async';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        createdImages.push(this);
        globalThis.setTimeout(() => this.onload?.(), 10);
      }
    }
    vi.stubGlobal('Image', DeferredImage);
    vi.stubGlobal('document', {
      createElement: (tag: string) =>
        tag === 'canvas'
          ? {
              width: 0,
              height: 0,
              getContext: () => ctx,
              toBlob: (cb: (blob: Blob | null) => void) => {
                cb(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
              },
            }
          : null,
    });
    const board = {
      ...createFrame({
        id: BOARD,
        position: { x: 0, y: 0 },
        size: { width: 400, height: 300 },
        isArtboard: true,
        children: ['img1' as NodeId],
      }),
      parent: ROOT,
    };
    const nodes: NodeMap = {
      [ROOT]: createFrame({
        id: ROOT,
        position: { x: 0, y: 0 },
        size: { width: 400, height: 300 },
        children: [BOARD],
      }),
      [BOARD]: board,
      img1: {
        ...createImage({
          id: 'img1' as NodeId,
          src: '',
          position: { x: 0, y: 0 },
          size: { width: 400, height: 300 },
        }),
        parent: BOARD,
        assetId: 'asset-cold',
        assetMetadata: { width: 1600, height: 1200, mime: 'image/png', byteLength: 1024 },
      },
    };
    try {
      markImageResampleGesture(5_000);
      const payload = await buildExportPayload(
        { nodes, rootId: ROOT, artboards: [BOARD], selection: [BOARD] },
        {
          scope: 'selection',
          format: 'png',
          scale: 1,
          quality: 0.92,
          transparent: true,
          fileName: 'board',
        },
        {
          resolveImageSource: () => 'blob:asset-cold',
          imageLoadTimeoutMs: 2_000,
        },
      );
      expect(payload.bytes.length).toBeGreaterThan(0);
      expect(createdImages).toHaveLength(1);
      // Must have drawn the decoded image instead of dropping it or drawing a placeholder.
      expect(drawImages).toHaveLength(1);
    } finally {
      expireImageResampleGestureForTests();
      clearImageCache();
      vi.unstubAllGlobals();
    }
  });
});
