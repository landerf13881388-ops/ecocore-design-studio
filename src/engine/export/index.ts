import { buildExportSvg } from './svg';
import { renderExportToCanvas } from './raster';
import { resolveExportRegion, ExportRegionError } from './bounds';
import { EXPORT_FORMAT_INFO, exportPixelSize } from './types';
import type { ExportFormat, ExportPayload, ExportSettings } from './types';
import type { ExportSourceLike, ResolvedExportRegion } from './bounds';
import { buildSinglePagePdf, buildMultiPagePdf } from './pdf';
import type { PdfPageImage } from './pdf';
import type { NodeId } from '../scene/ids';
import { worldBoundsOfMany } from '../scene/scene';
import type { NodeMap } from '../scene/scene';
import type { VariableMap } from '../document/variables';
import { ensureImageSourcesReady } from '../render/painter';

export { resolveExportRegion, ExportRegionError } from './bounds';
export type { ExportSourceLike, ResolvedExportRegion } from './bounds';
export { renderExportToCanvas } from './raster';
export { buildExportSvg } from './svg';
export { buildSinglePagePdf, buildMultiPagePdf } from './pdf';
export type { MultiPagePdfParams, PdfPageImage, SinglePagePdfParams } from './pdf';
export {
  autoSuffixForScale,
  collectExportTargets,
  planExports,
  sanitizeExportBase,
} from './plan';
export type { ExportRow, ExportTarget, PlannedExport } from './plan';
export {
  EXPORT_FORMAT_INFO,
  clampExportScale,
  exportPixelSize,
  MAX_EXPORT_SIDE_PX,
} from './types';
export type {
  ExportFormat,
  ExportPayload,
  ExportScope,
  ExportSettings,
} from './types';

export interface ExportRunOptions {
  readonly variables?: VariableMap | undefined;
  readonly resolveImageSource?: ((assetId: string) => string | null) | undefined;
  /** Scene background used when the output is not transparent. */
  readonly background?: string | undefined;
  /** Optional wrap-parity measurement for SVG text. */
  readonly measureText?: ((text: string, font: string) => number) | undefined;
  /** Document name for the PDF metadata title. */
  readonly title?: string | undefined;
  /** Pinged when a lazy image becomes ready mid-render; callers may retry. */
  readonly onAssetChange?: (() => void) | undefined;
  /** Maximum time to wait for cold/decoding export images before rendering. */
  readonly imageLoadTimeoutMs?: number | undefined;
}

/**
 * Collects every unique non-empty image source URL referenced by visible image
 * nodes inside the export region (supporting both asset-backed and legacy src nodes).
 */
export function collectRegionImageSources(
  nodes: NodeMap,
  rootId: NodeId,
  region: ResolvedExportRegion,
  resolveImageSource?: ((assetId: string) => string | null) | undefined,
): string[] {
  const startIds =
    region.includeRoots !== undefined && region.includeRoots.length > 0
      ? region.includeRoots
      : region.scope === 'artboard' && region.artboards.length > 0
        ? region.artboards
        : [rootId];
  const seen = new Set<string>();
  const visited = new Set<NodeId>();
  const visit = (id: NodeId): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = nodes[id];
    if (node === undefined || !node.visible) return;
    if (node.type === 'image') {
      const resolved =
        node.assetId === undefined
          ? node.src
          : (resolveImageSource?.(node.assetId) ?? node.src);
      if (typeof resolved === 'string' && resolved.length > 0) seen.add(resolved);
    }
    for (const childId of node.children) visit(childId);
  };
  for (const id of startIds) visit(id);
  return [...seen];
}

async function canvasToBytes(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob(resolve, mime, quality);
    } catch {
      resolve(null);
    }
  });
  if (blob === null) throw new Error('The export render could not be encoded.');
  return new Uint8Array(await blob.arrayBuffer());
}

/** Browser default: re-fetch any blob/object URL and re-encode as data URL. */
async function defaultToDataUrl(src: string): Promise<string | null> {
  if (src.startsWith('data:')) return src;
  if (typeof fetch !== 'function') return null;
  const response = await fetch(src);
  if (!response.ok) return null;
  const blob = await response.blob();
  if (typeof FileReader === 'undefined') return null;
  return await new Promise<string | null>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

function withExtension(fileName: string, format: ExportFormat): string {
  const extension = EXPORT_FORMAT_INFO[format].extension;
  const trimmed = fileName.trim().length > 0 ? fileName.trim() : 'export';
  const withoutExt = trimmed.replace(/\.[A-Za-z0-9]+$/, '');
  return `${withoutExt.length > 0 ? withoutExt : trimmed}.${extension}`;
}

/**
 * Produces the final export payload for the requested settings. Throws
 * `ExportRegionError` for user-fixable problems (empty selection, no
 * artboard) and plain `Error` for encode failures.
 */
export async function buildExportPayload(
  source: ExportSourceLike,
  settings: ExportSettings,
  options: ExportRunOptions = {},
): Promise<ExportPayload> {
  const region = resolveExportRegion(source, settings.scope);
  const format = settings.format;
  const info = EXPORT_FORMAT_INFO[format];
  const fileName = withExtension(settings.fileName, format);
  const background = options.background ?? '#ffffff';

  if (format === 'svg') {
    const svg = await buildExportSvg({
      nodes: source.nodes,
      rootId: source.rootId,
      bounds: region.bounds,
      scale: settings.scale,
      artboards: region.artboards,
      includeRoots: region.includeRoots,
      variables: options.variables,
      resolveImageSource: options.resolveImageSource,
      toDataUrl: defaultToDataUrl,
      measureText: options.measureText,
      title: options.title ?? fileName,
    });
    return { bytes: new TextEncoder().encode(svg), mime: info.mime, fileName };
  }

  const imageSources = collectRegionImageSources(
    source.nodes,
    source.rootId,
    region,
    options.resolveImageSource,
  );
  if (imageSources.length > 0) {
    await ensureImageSourcesReady(imageSources, options.imageLoadTimeoutMs);
  }

  const transparent = format === 'png' && settings.transparent;
  const canvas = renderExportToCanvas({
    nodes: source.nodes,
    rootId: source.rootId,
    region,
    scale: settings.scale,
    transparent,
    background,
    variables: options.variables,
    resolveImageSource: options.resolveImageSource,
    onAssetChange: options.onAssetChange,
  });
  if (canvas === null) throw new Error('Rendering is unavailable in this environment.');

  if (format === 'png') {
    return { bytes: await canvasToBytes(canvas, info.mime), mime: info.mime, fileName };
  }
  if (format === 'jpeg') {
    const quality = Math.min(1, Math.max(0.1, settings.quality));
    return {
      bytes: await canvasToBytes(canvas, info.mime, quality),
      mime: info.mime,
      fileName,
    };
  }
  // PDF: a fixed page wrapping a high-resolution flattened render.
  const size = exportPixelSize(region.bounds, settings.scale);
  const jpeg = await canvasToBytes(canvas, 'image/jpeg', 0.92);
  const pdf = buildSinglePagePdf({
    jpeg,
    widthPx: size.width,
    heightPx: size.height,
    title: options.title ?? fileName,
  });
  return { bytes: pdf, mime: info.mime, fileName };
}

/**
 * Figma's "Export frames to PDF": every top-level artboard becomes one PDF
 * page, in document order, at 1x (96 dpi page box). The board's own fill
 * comes along through the artboard-scope render path used by the editor.
 */
export async function buildFramesToPdfPayload(
  source: ExportSourceLike,
  boardIds: readonly NodeId[],
  options: ExportRunOptions & { readonly fileName: string },
): Promise<ExportPayload & { readonly pages: number }> {
  const boards = boardIds.filter((id) => {
    const node = source.nodes[id];
    return node !== undefined && node.type === 'frame' && node.isArtboard === true;
  });
  if (boards.length === 0) {
    throw new ExportRegionError('There is no artboard to export yet.');
  }
  const fileName = withExtension(options.fileName, 'pdf');
  const pages: PdfPageImage[] = [];
  for (const boardId of boards) {
    const bounds = worldBoundsOfMany(source.nodes, [boardId]);
    if (bounds === null || bounds.width <= 0 || bounds.height <= 0) continue;
    const region: ResolvedExportRegion = {
      scope: 'artboard',
      bounds,
      artboards: [boardId],
    };
    const imageSources = collectRegionImageSources(
      source.nodes,
      source.rootId,
      region,
      options.resolveImageSource,
    );
    if (imageSources.length > 0) {
      await ensureImageSourcesReady(imageSources, options.imageLoadTimeoutMs);
    }
    const canvas = renderExportToCanvas({
      nodes: source.nodes,
      rootId: source.rootId,
      region,
      scale: 1,
      transparent: false,
      background: options.background ?? '#ffffff',
      variables: options.variables,
      resolveImageSource: options.resolveImageSource,
      onAssetChange: options.onAssetChange,
    });
    if (canvas === null) throw new Error('Rendering is unavailable in this environment.');
    const size = exportPixelSize(bounds, 1);
    pages.push({
      jpeg: await canvasToBytes(canvas, 'image/jpeg', 0.92),
      widthPx: size.width,
      heightPx: size.height,
    });
  }
  if (pages.length === 0) {
    throw new ExportRegionError('The artboards have no renderable bounds.');
  }
  const pdf = buildMultiPagePdf({ pages, title: options.title ?? fileName });
  return { bytes: pdf, mime: EXPORT_FORMAT_INFO.pdf.mime, fileName, pages: pages.length };
}
