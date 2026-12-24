/**
 * v52.12 — Diagnostics bundle export: the whole project's profiling story in
 * one small, chat-sendable JSON file, WITHOUT a single image byte.
 *
 * Why: the user's real heavy project (212 MB with embedded photos) cannot
 * travel through chat uploads, yet its paint cost (106–173 ms per frame at 5%
 * zoom, 165 layers, 12 artboards) can only be profiled against the real
 * content — which shadows/blurs/path complexity dominate. The bundle answers
 * exactly that: the full saveDocument() envelope (its canonical form is
 * asset-free by contract — image nodes carry assetId, never pixels), a
 * per-asset metadata table (mime, byteLength, intrinsic size), and paint-cost
 * statistics (nodes by type, artboards, path contour/point/segment totals,
 * heaviest paths, effect inventories, text volume) plus the device probe and
 * the last open trace. A deep sanitizer guarantees no data URL or binary
 * blob ever survives into the file, so even legacy/foreign documents cannot
 * inflate the bundle past a few megabytes.
 */
import type { DesignDocument } from '../engine/document/document';
import { saveDocument } from '../engine/document/persistence';
import { hasActiveEffects, type SceneNode } from '../engine/scene/node';
import { BENCH_APP_VERSION, collectDeviceInfo, type DeviceInfo } from './perf/bench-core';
import { getLastOpenTraceReports } from './open-trace';
import { timestampSlug } from './download';

export const DIAGNOSTICS_FORMAT = 'studio.diagnostics' as const;
export const DIAGNOSTICS_BUNDLE_VERSION = 1 as const;

/** Structural minimum the bundle needs from the asset store. */
export interface DiagnosticsAssetLookup {
  getMetadata(assetId: string): {
    assetId: string;
    mime: string;
    byteLength: number;
    width: number;
    height: number;
  } | null;
}

export interface DiagnosticsAssetMeta {
  readonly assetId: string;
  readonly mime: string;
  readonly byteLength: number;
  readonly width: number;
  readonly height: number;
}

/** One path node's geometry weight — the paint-cost story for vector work. */
export interface DiagnosticsPathStat {
  readonly nodeId: string;
  readonly nodeName?: string;
  readonly contours: number;
  readonly closedContours: number;
  readonly points: number;
  /** Adjacent point pairs + closing segments across every contour. */
  readonly segments: number;
}

export interface DiagnosticsDocStats {
  readonly totalNodes: number;
  readonly nodesByType: Readonly<Record<string, number>>;
  readonly artboards: number;
  readonly imageNodes: number;
  readonly imageNodesWithAsset: number;
  readonly imageNodesLegacySrc: number;
  readonly pathNodes: number;
  readonly pathContours: number;
  readonly pathPoints: number;
  readonly pathSegments: number;
  readonly textNodes: number;
  readonly textCharacters: number;
  readonly nodesWithEffects: number;
  readonly nodesWithDropShadow: number;
  readonly nodesWithLayerBlur: number;
  readonly nodesWithBackgroundBlur: number;
  /** Top 10 path nodes by segment count — the prime Path2D/cache suspects. */
  readonly heaviestPaths: readonly DiagnosticsPathStat[];
}

export interface DiagnosticsBundle {
  readonly format: typeof DIAGNOSTICS_FORMAT;
  readonly bundleVersion: typeof DIAGNOSTICS_BUNDLE_VERSION;
  readonly appVersion: string;
  readonly savedAtIso: string;
  readonly projectName: string;
  readonly device: DeviceInfo;
  /** The exact saveDocument() envelope, canonical (asset-free) form. */
  readonly document: unknown;
  readonly documentJsonBytes: number;
  readonly assets: readonly DiagnosticsAssetMeta[];
  /** Image asset ids referenced by nodes but unknown to the asset store. */
  readonly assetsMissingMetadata: readonly string[];
  readonly stats: DiagnosticsDocStats;
  /** The last open's stage timings + hydration report, when one happened. */
  readonly lastOpenTrace: { finish: unknown; hydration: unknown } | null;
}

export interface BuildDiagnosticsBundleInput {
  readonly document: DesignDocument;
  readonly assetStore: DiagnosticsAssetLookup;
  readonly projectName?: string;
  /** Tests inject stable values; production defaults are used otherwise. */
  readonly appVersion?: string;
  readonly device?: DeviceInfo;
  readonly savedAtIso?: string;
}

/**
 * Deep-walks a JSON-ready value and replaces anything that could smuggle
 * bulk bytes into the bundle: data URLs become a length marker, binary
 * views become a byte-count stub. Everything else passes through untouched.
 */
export function sanitizeForDiagnostics(value: unknown, depth = 0): unknown {
  if (depth > 24) return '[depth-limit]';
  if (typeof value === 'string') {
    if (value.startsWith('data:') && value.length > 256) {
      return `[stripped:data-url;len=${value.length}]`;
    }
    return value;
  }
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (value instanceof Uint8Array) return { stripped: 'binary', bytes: value.byteLength };
  if (value instanceof ArrayBuffer) return { stripped: 'binary', bytes: value.byteLength };
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeForDiagnostics(entry, depth + 1));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const sanitized = sanitizeForDiagnostics(entry, depth + 1);
      if (sanitized !== undefined) out[key] = sanitized;
    }
    return out;
  }
  return value;
}

/** Segments contributed by one contour: adjacent pairs plus the closing edge. */
function contourSegments(points: number, closed: boolean): number {
  return Math.max(0, points - 1) + (closed ? 1 : 0);
}

function isArtboardNode(node: SceneNode): boolean {
  return node.type === 'frame' && node.isArtboard === true;
}

export function buildDiagnosticsBundle(input: BuildDiagnosticsBundleInput): DiagnosticsBundle {
  const { document, assetStore } = input;

  const documentJson = saveDocument(document);
  const parsedDocument = JSON.parse(documentJson) as unknown;

  const nodesByType: Record<string, number> = {};
  const assetIds = new Set<string>();
  let artboards = 0;
  let imageNodes = 0;
  let imageNodesWithAsset = 0;
  let imageNodesLegacySrc = 0;
  let pathNodes = 0;
  let pathContours = 0;
  let pathPoints = 0;
  let pathSegments = 0;
  let textNodes = 0;
  let textCharacters = 0;
  let nodesWithEffects = 0;
  let nodesWithDropShadow = 0;
  let nodesWithLayerBlur = 0;
  let nodesWithBackgroundBlur = 0;
  const pathWeights: DiagnosticsPathStat[] = [];

  for (const node of Object.values(document.nodes) as readonly SceneNode[]) {
    nodesByType[node.type] = (nodesByType[node.type] ?? 0) + 1;
    if (isArtboardNode(node)) artboards += 1;

    if (node.type === 'image') {
      imageNodes += 1;
      if (node.assetId !== undefined) {
        imageNodesWithAsset += 1;
        assetIds.add(node.assetId);
      }
      if (typeof node.src === 'string' && node.src.length > 0) imageNodesLegacySrc += 1;
    }

    if (node.type === 'path') {
      pathNodes += 1;
      let nodePoints = 0;
      let nodeSegments = 0;
      let closedContours = 0;
      for (const contour of node.contours) {
        pathContours += 1;
        pathPoints += contour.points.length;
        nodePoints += contour.points.length;
        const segments = contourSegments(contour.points.length, contour.closed);
        pathSegments += segments;
        nodeSegments += segments;
        if (contour.closed) closedContours += 1;
      }
      pathWeights.push({
        nodeId: node.id,
        ...(node.name !== undefined && node.name.length > 0 ? { nodeName: node.name } : {}),
        contours: node.contours.length,
        closedContours,
        points: nodePoints,
        segments: nodeSegments,
      });
    }

    if (node.type === 'text') {
      textNodes += 1;
      textCharacters += node.text.length;
    }

    if (hasActiveEffects(node.effects)) {
      nodesWithEffects += 1;
      if (node.effects?.dropShadow?.visible === true) nodesWithDropShadow += 1;
      if (node.effects?.layerBlur?.visible === true) nodesWithLayerBlur += 1;
      if (node.effects?.backgroundBlur?.visible === true) nodesWithBackgroundBlur += 1;
    }
  }

  const heaviestPaths = [...pathWeights].sort((a, b) => b.segments - a.segments).slice(0, 10);

  const assets: DiagnosticsAssetMeta[] = [];
  const assetsMissingMetadata: string[] = [];
  for (const assetId of assetIds) {
    const metadata = assetStore.getMetadata(assetId);
    if (metadata === null) {
      assetsMissingMetadata.push(assetId);
      continue;
    }
    assets.push({
      assetId: metadata.assetId,
      mime: metadata.mime,
      byteLength: metadata.byteLength,
      width: metadata.width,
      height: metadata.height,
    });
  }
  assets.sort((a, b) => b.byteLength - a.byteLength);

  const bundle: DiagnosticsBundle = {
    format: DIAGNOSTICS_FORMAT,
    bundleVersion: DIAGNOSTICS_BUNDLE_VERSION,
    appVersion: input.appVersion ?? BENCH_APP_VERSION,
    savedAtIso: input.savedAtIso ?? new Date().toISOString(),
    projectName: input.projectName ?? document.name,
    device: input.device ?? collectDeviceInfo(),
    document: sanitizeForDiagnostics(parsedDocument),
    documentJsonBytes: documentJson.length,
    assets,
    assetsMissingMetadata,
    stats: {
      totalNodes: Object.keys(document.nodes).length,
      nodesByType,
      artboards,
      imageNodes,
      imageNodesWithAsset,
      imageNodesLegacySrc,
      pathNodes,
      pathContours,
      pathPoints,
      pathSegments,
      textNodes,
      textCharacters,
      nodesWithEffects,
      nodesWithDropShadow,
      nodesWithLayerBlur,
      nodesWithBackgroundBlur,
      heaviestPaths,
    },
    lastOpenTrace: getLastOpenTraceReports(),
  };

  // Belt and braces: the serialized bundle must stay image-free. The canonical
  // document form plus the sanitizer should make this unreachable; if a future
  // document field ever embeds a data URL, fail loudly instead of shipping it.
  const serialized = JSON.stringify(bundle);
  if (serialized.includes('"data:image')) {
    throw new Error('diagnostics bundle would contain image bytes — refusing to export');
  }
  return bundle;
}

/** File name for the export: studio-diagnostics-<project>-<stamp>.json */
export function diagnosticsFileName(projectName: string, now = new Date()): string {
  const slug = timestampSlug(now);
  const base = projectName.replace(/\.studio$/i, '').replace(/[\\/:*?"<>|]+/g, '-').trim();
  const safeBase = base.length > 0 ? base : 'project';
  return `studio-diagnostics-${safeBase}-${slug}.json`;
}
