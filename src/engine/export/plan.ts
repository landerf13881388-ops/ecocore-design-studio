import type { NodeId } from '../scene/ids';
import type { Rect } from '../math/rect';
import { topLevelIds, worldBoundsOfMany } from '../scene/scene';
import type { ExportSourceLike } from './bounds';
import { EXPORT_FORMAT_INFO, clampExportScale, exportPixelSize } from './types';
import type { ExportFormat } from './types';

/**
 * The Figma-standard export model: the current selection decides WHAT
 * exports — every selected top-level layer becomes its own file — and each
 * "export setting row" (format × size × suffix) produces one output per
 * layer. This module turns (selection, rows) into the concrete, named,
 * de-duplicated file plan the dialog previews and the writer executes.
 */

/** One Figma-style export setting row. */
export interface ExportRow {
  readonly format: ExportFormat;
  /** Size multiplier over document units (0.25–4 presets or derived from a custom width). */
  readonly scale: number;
  /** Filename chunk inserted between the layer name and the extension, e.g. "@2x". */
  readonly suffix: string;
  /**
   * Custom-size mode: the wanted output width in px. The scale then derives
   * per layer (height follows the aspect), matching Figma's custom size
   * being a per-layer multiplier rather than one global number.
   */
  readonly customWidthPx?: number | undefined;
}

/** A layer that will be exported, with the bounds that frame its output. */
export interface ExportTarget {
  readonly nodeId: NodeId;
  /** Layer name used for the output file name. */
  readonly name: string;
  readonly bounds: Rect;
}

/** One concrete output file: layer × row, fully named and de-duplicated. */
export interface PlannedExport {
  readonly target: ExportTarget;
  readonly row: ExportRow;
  readonly fileName: string;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly scale: number;
}

const TYPE_FALLBACK: Readonly<Record<string, string>> = Object.freeze({
  frame: 'Frame',
  group: 'Group',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  line: 'Line',
  text: 'Text',
  image: 'Image',
  path: 'Path',
  artboard: 'Frame',
});

function nodeExportName(name: string | undefined, type: string): string {
  const trimmed = (name ?? '').trim();
  if (trimmed.length > 0) return trimmed;
  return TYPE_FALLBACK[type] ?? 'Layer';
}

/**
 * Characters Windows forbids in file names (the export target is a real NTFS
 * path), plus the path separators so a layer name can never escape the
 * chosen folder. Mirrors the Rust-side sanitizer — the display plan and the
 * written file agree.
 */
const FORBIDDEN_FILE_CHARS = /[/\\:*?"<>|]/g;

export function sanitizeExportBase(raw: string): string {
  let base = raw.replace(FORBIDDEN_FILE_CHARS, '-').replace(/\s+/g, ' ').trim();
  base = base.replace(/[. ]+$/g, ''); // Windows: no trailing dots/spaces
  if (base.length > 120) base = base.slice(0, 120).replace(/[. ]+$/g, '');
  return base.length > 0 ? base : 'Layer';
}

/** Layers that will export for the current selection, Figma-style: one target per selected top-level root. */
export function collectExportTargets(source: ExportSourceLike): ExportTarget[] {
  const roots = topLevelIds(source.nodes, source.selection);
  const targets: ExportTarget[] = [];
  for (const nodeId of roots) {
    const node = source.nodes[nodeId];
    if (node === undefined) continue;
    const bounds = worldBoundsOfMany(source.nodes, [nodeId]);
    if (bounds === null || bounds.width <= 0 || bounds.height <= 0) continue;
    targets.push({ nodeId, name: nodeExportName(node.name, node.type), bounds });
  }
  return targets;
}

function rowScaleFor(bounds: Rect, row: ExportRow): number {
  if (row.customWidthPx !== undefined && row.customWidthPx > 0) {
    return clampExportScale(bounds, Math.max(0.01, row.customWidthPx / bounds.width));
  }
  return clampExportScale(bounds, Math.max(0.01, row.scale));
}

function plannedSize(bounds: Rect, scale: number): { pixelWidth: number; pixelHeight: number } {
  const size = exportPixelSize(bounds, scale);
  return { pixelWidth: size.width, pixelHeight: size.height };
}
/**
 * Builds the full output plan. File names follow Figma's rule —
 * `<Layer name><suffix>.<ext>` — and a batch never collides with itself:
 * a repeated name gets ` 2`, ` 3`… appended before the extension.
 */
export function planExports(targets: readonly ExportTarget[], rows: readonly ExportRow[]): PlannedExport[] {
  const used = new Map<string, number>();
  const planned: PlannedExport[] = [];
  for (const target of targets) {
    for (const row of rows) {
      const scale = rowScaleFor(target.bounds, row);
      const { pixelWidth, pixelHeight } = plannedSize(target.bounds, scale);
      // Figma concatenates the suffix directly: `<Layer><suffix>.<ext>`.
      // An empty suffix stays empty — sanitizeExportBase's 'Layer' fallback
      // is only for layer names.
      const trimmedSuffix = row.suffix.trim();
      const suffix = trimmedSuffix.length > 0 ? sanitizeExportBase(trimmedSuffix) : '';
      const extension = EXPORT_FORMAT_INFO[row.format].extension;
      const base = `${sanitizeExportBase(target.name)}${suffix}`;
      // Only a full file-name match collides on disk: the same base with a
      // different extension (Square.png / Square.svg) is fine. NTFS compares
      // case-insensitively, so the key lowercases too.
      const key = `${base}.${extension}`.toLowerCase();
      const seen = used.get(key) ?? 0;
      used.set(key, seen + 1);
      const fileName = `${seen === 0 ? base : `${base} ${seen + 1}`}.${extension}`;
      planned.push({ target, row, fileName, pixelWidth, pixelHeight, scale });
    }
  }
  return planned;
}

/** Figma keeps the suffix in sync with the size preset until the user edits it by hand. */
export function autoSuffixForScale(scale: number): string {
  const clean = Math.round(scale * 100) / 100;
  return `@${clean}x`;
}
