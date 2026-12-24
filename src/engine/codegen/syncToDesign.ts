import type { DocumentStore } from '../document/store';
import { createId, type NodeId } from '../scene/ids';
import { createFrame, createText } from '../scene/factory';
import type {
  DropShadowEffect,
  FrameNode,
  GradientPaint,
  GradientStop,
  LayoutCounterAlign,
  LayoutMode,
  LayoutPadding,
  LayoutPrimaryAlign,
  NodeEffects,
  Paint,
  SceneNode,
  Stroke,
  TextNode,
} from '../scene/node';
import {
  buildArtboardMotionTimelineFromEntries,
  extractMotionSpecsForElement,
  matchSimpleCssSelector,
  parseCssMotionCatalog,
  type ExtractedCssMotionSpec,
} from './extractMotionFromCode';
import { getMotionClips, normalizeMotionTimeline } from '../prototype/motion';
import {
  synthesizeEcoFlowFromCode,
  type SyncedElementBinding,
} from './extractFlowFromCode';

type TextAlign = TextNode['textAlign'];

export interface CapturedElementNode {
  readonly tag: string;
  /** Existing Design NodeId preserved via `data-node-id` when synced from Design. */
  readonly nodeId?: string;
  readonly name?: string;
  /** Leaf text content (when `isText` is true or element has pure leaf text). */
  readonly text?: string;
  readonly isText?: boolean;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly backgroundColor?: string;
  readonly backgroundOpacity?: number;
  readonly backgroundGradient?: GradientPaint;
  readonly borderColor?: string;
  readonly borderWidth?: number;
  readonly cornerRadius?: number;
  readonly opacity?: number;
  readonly clipsContent?: boolean;
  readonly shadow?: DropShadowEffect;
  readonly backdropBlur?: number;
  readonly fontFamily?: string;
  readonly fontSize?: number;
  readonly fontWeight?: number;
  readonly lineHeight?: number;
  readonly letterSpacing?: number;
  readonly textAlign?: TextAlign;
  readonly textColor?: string;
  readonly layoutMode?: LayoutMode;
  readonly layoutGap?: number;
  readonly layoutRowGap?: number;
  readonly layoutPadding?: LayoutPadding;
  readonly layoutPrimaryAlign?: LayoutPrimaryAlign;
  readonly layoutCounterAlign?: LayoutCounterAlign;
  readonly layoutReverse?: boolean;
  readonly isAbsolute?: boolean;
  readonly gridColumns?: number;
  readonly gridColumnSpan?: number;
  readonly gridRowSpan?: number;
  /** Lightweight DOM metadata for CSS -> EcoMotion and JS -> EcoFlow synthesis. */
  readonly domId?: string;
  readonly classList?: readonly string[];
  readonly dataAttrs?: Readonly<Record<string, string>>;
  readonly onclickAttr?: string;
  readonly inputType?: string;
  readonly placeholder?: string;
  readonly inputName?: string;
  readonly defaultValue?: string;
  readonly initiallyHidden?: boolean;
  readonly motionSpecs?: readonly ExtractedCssMotionSpec[];
  readonly children: readonly CapturedElementNode[];
}

export interface SyncToDesignOptions {
  /** `'sync'` updates the target artboard in-place (preserving EcoMotion/EcoFlow); `'new-artboard'` imports into a fresh artboard. */
  readonly mode?: 'sync' | 'new-artboard';
  readonly targetArtboardId?: NodeId | null;
  readonly artboardName?: string;
  /** When true (default in `'sync'` mode), removes child layers inside the synced artboard that were deleted in code. */
  readonly pruneRemoved?: boolean;
  /** Optional preview HTML (for extracting inline `<script>` behavior into EcoFlow). */
  readonly previewHtml?: string;
  /** Optional custom JS source (e.g. `script.js`) for synthesizing EcoFlow interactive graphs. */
  readonly scriptSource?: string;
}

export interface SyncToDesignResult {
  readonly artboardId: NodeId;
  readonly artboardName: string;
  readonly createdCount: number;
  readonly updatedCount: number;
  readonly removedCount: number;
  readonly totalLayers: number;
  readonly motionClipsCount: number;
  readonly flowNodesCount: number;
  readonly flowEdgesCount: number;
  readonly flowPattern: 'calculator' | 'counter' | 'login' | 'form' | 'chat' | 'events' | 'none';
}

const NAMED_HEX_COLORS: Readonly<Record<string, string>> = {
  white: '#FFFFFF',
  black: '#000000',
  red: '#EF4444',
  green: '#22C55E',
  blue: '#3B82F6',
  yellow: '#EAB308',
  cyan: '#06B6D4',
  magenta: '#D946EF',
  gray: '#6B7280',
  grey: '#6B7280',
  slate: '#64748B',
  indigo: '#6366F1',
  violet: '#8B5CF6',
  purple: '#A855F7',
  pink: '#EC4899',
  orange: '#F97316',
  amber: '#F59E0B',
  emerald: '#10B981',
  teal: '#14B8A6',
};

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 1;
  return Math.max(0, Math.min(1, n));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function toHexByte(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
}

/**
 * Parses CSS color strings (`#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`, named)
 * into a normalized `#RRGGBB` hex + alpha (0..1), or `null` if transparent/unparseable.
 */
export function parseCssColorToHex(
  raw: string | null | undefined,
): { readonly hex: string; readonly alpha: number } | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === 'transparent' || trimmed === 'none' || trimmed === 'initial' || trimmed === 'inherit') {
    return null;
  }

  if (NAMED_HEX_COLORS[trimmed]) {
    return { hex: NAMED_HEX_COLORS[trimmed]!, alpha: 1 };
  }

  if (trimmed.startsWith('#')) {
    const body = trimmed.slice(1);
    if (/^[0-9a-f]{3}$/.test(body)) {
      const hex = `#${body[0]}${body[0]}${body[1]}${body[1]}${body[2]}${body[2]}`.toUpperCase();
      return { hex, alpha: 1 };
    }
    if (/^[0-9a-f]{4}$/.test(body)) {
      const hex = `#${body[0]}${body[0]}${body[1]}${body[1]}${body[2]}${body[2]}`.toUpperCase();
      const alpha = parseInt(`${body[3]}${body[3]}`, 16) / 255;
      return alpha <= 0.002 ? null : { hex, alpha: round2(alpha) };
    }
    if (/^[0-9a-f]{6}$/.test(body)) {
      return { hex: `#${body.toUpperCase()}`, alpha: 1 };
    }
    if (/^[0-9a-f]{8}$/.test(body)) {
      const hex = `#${body.slice(0, 6).toUpperCase()}`;
      const alpha = parseInt(body.slice(6, 8), 16) / 255;
      return alpha <= 0.002 ? null : { hex, alpha: round2(alpha) };
    }
    return null;
  }

  const rgbMatch = /^rgba?\(\s*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)(?:\s*[,/]\s*([0-9.%]+))?\s*\)$/.exec(
    trimmed,
  );
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    let alpha = 1;
    if (rgbMatch[4] !== undefined) {
      alpha = rgbMatch[4].endsWith('%')
        ? Number(rgbMatch[4].slice(0, -1)) / 100
        : Number(rgbMatch[4]);
    }
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(alpha)) {
      return null;
    }
    if (alpha <= 0.002) return null;
    return {
      hex: `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`,
      alpha: round2(clamp01(alpha)),
    };
  }

  return null;
}

/**
 * Splits a CSS function argument list by top-level commas (ignoring commas inside `rgba(...)`).
 */
function splitCssArgs(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/**
 * Parses a CSS `linear-gradient(...)` expression into a Studio `GradientPaint`.
 */
export function parseLinearGradientCss(raw: string | null | undefined): GradientPaint | null {
  if (!raw) return null;
  const match = /linear-gradient\(([\s\S]+)\)/i.exec(raw.trim());
  if (!match) return null;
  const args = splitCssArgs(match[1]!);
  if (args.length < 2) return null;

  let angleDeg = 180;
  let stopStartIdx = 0;
  const first = args[0]!.toLowerCase();

  const degMatch = /^(-?[0-9.]+)deg$/.exec(first);
  if (degMatch) {
    angleDeg = Number(degMatch[1]);
    stopStartIdx = 1;
  } else if (first.startsWith('to ')) {
    if (first.includes('right') && first.includes('bottom')) angleDeg = 135;
    else if (first.includes('left') && first.includes('bottom')) angleDeg = 225;
    else if (first.includes('right') && first.includes('top')) angleDeg = 45;
    else if (first.includes('left') && first.includes('top')) angleDeg = 315;
    else if (first.includes('right')) angleDeg = 90;
    else if (first.includes('left')) angleDeg = 270;
    else if (first.includes('top')) angleDeg = 0;
    else angleDeg = 180;
    stopStartIdx = 1;
  }

  const rawStops = args.slice(stopStartIdx);
  if (rawStops.length < 2) return null;

  const stops: GradientStop[] = [];
  for (let i = 0; i < rawStops.length; i += 1) {
    const token = rawStops[i]!;
    const pctMatch = /\s+([0-9.]+)%\s*$/.exec(token);
    const colorPart = pctMatch ? token.slice(0, pctMatch.index).trim() : token.trim();
    const parsed = parseCssColorToHex(colorPart);
    if (!parsed) continue;
    const position = pctMatch
      ? clamp01(Number(pctMatch[1]) / 100)
      : rawStops.length > 1
        ? i / (rawStops.length - 1)
        : 0;
    stops.push({
      position: round2(position),
      color: parsed.hex,
      alpha: parsed.alpha,
    });
  }

  if (stops.length < 2) return null;

  const rad = ((angleDeg - 90) * Math.PI) / 180;
  const dx = Math.cos(rad) * 0.5;
  const dy = Math.sin(rad) * 0.5;

  return {
    type: 'gradient',
    opacity: 1,
    gradient: {
      type: 'linear',
      start: { x: round2(0.5 - dx), y: round2(0.5 - dy) },
      end: { x: round2(0.5 + dx), y: round2(0.5 + dy) },
    },
    stops,
  };
}

/**
 * Parses a CSS `box-shadow` value into a Studio `DropShadowEffect`.
 */
export function parseBoxShadowCss(raw: string | null | undefined): DropShadowEffect | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'none') return null;
  // Take first non-inset shadow
  const shadows = splitCssArgs(trimmed);
  const first = shadows.find((s) => !/\binset\b/i.test(s));
  if (!first) return null;

  // Extract rgb/rgba or hex color
  const colorMatch = /(rgba?\([^)]+\)|#[0-9a-fA-F]{3,8})/.exec(first);
  const parsedColor = parseCssColorToHex(colorMatch?.[1] ?? '#000000');
  const withoutColor = colorMatch ? first.replace(colorMatch[0], '').trim() : first;
  const lengths = withoutColor
    .split(/\s+/)
    .map((tok) => parseFloat(tok))
    .filter((n) => Number.isFinite(n));

  if (lengths.length < 2) return null;
  const x = round2(lengths[0] ?? 0);
  const y = round2(lengths[1] ?? 0);
  const blur = Math.max(0, round2(lengths[2] ?? 0));
  if (x === 0 && y === 0 && blur === 0) return null;

  return {
    color: parsedColor?.hex ?? '#000000',
    opacity: parsedColor?.alpha ?? 0.28,
    x,
    y,
    blur,
    visible: true,
  };
}

function buildFillsForCaptured(cap: CapturedElementNode): Paint[] {
  if (cap.backgroundGradient) {
    return [cap.backgroundGradient];
  }
  if (cap.backgroundColor) {
    const parsed = parseCssColorToHex(cap.backgroundColor);
    if (parsed) {
      const opacity = clamp01((cap.backgroundOpacity ?? 1) * parsed.alpha);
      if (opacity > 0.002) {
        return [{ type: 'solid', color: parsed.hex, opacity: round2(opacity) }];
      }
    }
  }
  return [];
}

function buildStrokesForCaptured(cap: CapturedElementNode): Stroke[] {
  if (!cap.borderColor || !cap.borderWidth || cap.borderWidth <= 0) return [];
  const parsed = parseCssColorToHex(cap.borderColor);
  if (!parsed) return [];
  return [{ color: parsed.hex, width: round2(cap.borderWidth), align: 'inside' }];
}

function deriveLayerName(cap: CapturedElementNode, fallback: string): string {
  if (cap.name && cap.name.trim().length > 0) {
    return cap.name.trim().slice(0, 64);
  }
  if (cap.isText && cap.text) {
    const snippet = cap.text.trim().replace(/\s+/g, ' ').slice(0, 36);
    if (snippet.length > 0) return snippet;
  }
  const tagMap: Record<string, string> = {
    button: 'Button',
    a: 'Link',
    header: 'Header',
    footer: 'Footer',
    nav: 'Nav',
    section: 'Section',
    article: 'Card',
    main: 'Main',
    h1: 'Heading 1',
    h2: 'Heading 2',
    h3: 'Heading 3',
    p: 'Paragraph',
    span: 'Text',
    input: 'Input',
    form: 'Form',
    div: 'Frame',
  };
  return tagMap[cap.tag.toLowerCase()] ?? fallback;
}

function collectDescendantIds(nodes: Readonly<Record<string, SceneNode>>, rootId: NodeId): Set<NodeId> {
  const out = new Set<NodeId>();
  const walk = (id: NodeId) => {
    const node = nodes[id];
    if (!node) return;
    for (const cid of node.children) {
      out.add(cid);
      walk(cid);
    }
  };
  walk(rootId);
  return out;
}

function findNextArtboardX(store: DocumentStore): number {
  const root = store.document.nodes[store.document.rootId];
  if (!root || root.children.length === 0) return 0;
  let maxRight = 0;
  for (const cid of root.children) {
    const child = store.document.nodes[cid];
    if (!child) continue;
    maxRight = Math.max(maxRight, child.position.x + child.size.width);
  }
  return Math.round(maxRight + 120);
}

/**
 * Reconciles a `CapturedElementNode` tree (extracted from EcoCode's Live Preview or HTML/JSX)
 * back into real, editable native `DesignDocument` nodes inside a single undoable transaction.
 *
 * - Matched `data-node-id` layers are updated in-place, preserving `motion` (EcoMotion),
 *   `interactions` (Prototype), `variableBindings`, and `EcoFlow` references.
 * - Newly written elements become native `FrameNode`s and `TextNode`s.
 */
export function applyCapturedTreeToDocument(
  store: DocumentStore,
  capturedRoot: CapturedElementNode,
  options: SyncToDesignOptions = {},
): SyncToDesignResult {
  const mode = options.mode ?? 'sync';
  const rootId = store.document.rootId;
  const docRoot = store.document.nodes[rootId];
  const existingArtboards = (docRoot?.children ?? [])
    .map((id) => store.document.nodes[id])
    .filter((n): n is FrameNode => n !== undefined && n.type === 'frame' && n.isArtboard && n.visible);

  let targetArtboard: FrameNode | null = null;
  if (mode === 'sync') {
    if (options.targetArtboardId && store.document.nodes[options.targetArtboardId]?.type === 'frame') {
      targetArtboard = store.document.nodes[options.targetArtboardId] as FrameNode;
    } else if (capturedRoot.nodeId && store.document.nodes[capturedRoot.nodeId]?.type === 'frame') {
      targetArtboard = store.document.nodes[capturedRoot.nodeId] as FrameNode;
    } else {
      targetArtboard =
        existingArtboards.find((b) => b.children.length > 0) ?? existingArtboards[0] ?? null;
    }
  }

  let createdCount = 0;
  let updatedCount = 0;
  let removedCount = 0;
  let totalLayers = 0;

  const syncedIds = new Set<NodeId>();
  const syncedBindings: SyncedElementBinding[] = [];
  const pendingMotionEntries: {
    readonly nodeId: NodeId;
    readonly specs: readonly ExtractedCssMotionSpec[];
  }[] = [];
  const existingDescendants = targetArtboard
    ? collectDescendantIds(store.document.nodes, targetArtboard.id)
    : new Set<NodeId>();

  store.beginTransaction(mode === 'new-artboard' ? 'Import EcoCode as Artboard' : 'Sync EcoCode to Design');
  try {
    let artboardId: NodeId;
    let artboardName: string;

    const rootW = Math.max(120, Math.round(capturedRoot.width || 1440));
    const rootH = Math.max(120, Math.round(capturedRoot.height || 900));
    const rootFills = buildFillsForCaptured(capturedRoot);
    const rootStrokes = buildStrokesForCaptured(capturedRoot);

    if (targetArtboard) {
      artboardId = targetArtboard.id;
      artboardName = options.artboardName ?? targetArtboard.name;
      syncedIds.add(artboardId);

      const artboardPatch: Record<string, unknown> = {
        size: { width: rootW, height: rootH },
        clipsContent: capturedRoot.clipsContent ?? targetArtboard.clipsContent,
        ...(options.artboardName && targetArtboard.children.length === 0
          ? { name: options.artboardName }
          : {}),
      };
      if (rootFills.length > 0) artboardPatch.fills = rootFills;
      if (rootStrokes.length > 0 || targetArtboard.strokes.length > 0) {
        artboardPatch.strokes = rootStrokes;
      }
      if (capturedRoot.cornerRadius !== undefined) {
        artboardPatch.cornerRadius = Math.max(0, round2(capturedRoot.cornerRadius));
      }
      if (capturedRoot.layoutMode && capturedRoot.layoutMode !== 'none') {
        artboardPatch.layoutMode = capturedRoot.layoutMode;
        artboardPatch.itemSpacing = round2(capturedRoot.layoutGap ?? 0);
        if (capturedRoot.layoutRowGap !== undefined) artboardPatch.counterAxisSpacing = round2(capturedRoot.layoutRowGap);
        if (capturedRoot.gridColumns !== undefined) artboardPatch.gridColumns = Math.max(1, Math.min(12, Math.round(capturedRoot.gridColumns)));
        artboardPatch.padding = capturedRoot.layoutPadding ?? [0, 0, 0, 0];
        artboardPatch.primaryAxisAlignItems = capturedRoot.layoutPrimaryAlign ?? 'start';
        artboardPatch.counterAxisAlignItems = capturedRoot.layoutCounterAlign ?? 'start';
        artboardPatch.layoutReverse = Boolean(capturedRoot.layoutReverse);
      } else {
        // Explicitly reset any stale Auto Layout from an earlier sync (e.g. horizontal flex body -> block card)
        artboardPatch.layoutMode = 'none';
        artboardPatch.itemSpacing = 0;
        artboardPatch.padding = [0, 0, 0, 0];
        artboardPatch.primaryAxisAlignItems = 'start';
        artboardPatch.counterAxisAlignItems = 'start';
        artboardPatch.layoutReverse = false;
      }
      store.update(artboardId, artboardPatch as Partial<FrameNode>, 'Sync Artboard');
      updatedCount += 1;
    } else {
      artboardId = createId('frame');
      artboardName = options.artboardName ?? deriveLayerName(capturedRoot, `EcoCode Artboard ${existingArtboards.length + 1}`);
      const nextX = findNextArtboardX(store);
      const newArtboard = createFrame({
        id: artboardId,
        name: artboardName,
        position: { x: nextX, y: 0 },
        size: { width: rootW, height: rootH },
        isArtboard: true,
        clipsContent: capturedRoot.clipsContent ?? true,
        fills: rootFills.length > 0 ? rootFills : [{ type: 'solid', color: '#0B0D14', opacity: 1 }],
        strokes: rootStrokes,
        cornerRadius: Math.max(0, round2(capturedRoot.cornerRadius ?? 0)),
        ...(capturedRoot.layoutMode && capturedRoot.layoutMode !== 'none'
          ? {
              layoutMode: capturedRoot.layoutMode,
              itemSpacing: round2(capturedRoot.layoutGap ?? 0),
              ...(capturedRoot.layoutRowGap !== undefined ? { counterAxisSpacing: round2(capturedRoot.layoutRowGap) } : {}),
              ...(capturedRoot.gridColumns !== undefined ? { gridColumns: Math.max(1, Math.min(12, Math.round(capturedRoot.gridColumns))) } : {}),
              ...(capturedRoot.layoutPadding ? { padding: capturedRoot.layoutPadding } : {}),
              ...(capturedRoot.layoutPrimaryAlign ? { primaryAxisAlignItems: capturedRoot.layoutPrimaryAlign } : {}),
              ...(capturedRoot.layoutCounterAlign ? { counterAxisAlignItems: capturedRoot.layoutCounterAlign } : {}),
              ...(capturedRoot.layoutReverse ? { layoutReverse: true } : {}),
            }
          : {}),
      });
      store.add(newArtboard, rootId, undefined, 'Create Artboard from EcoCode');
      syncedIds.add(artboardId);
      createdCount += 1;
    }

    const syncChildren = (
      parentId: NodeId,
      children: readonly CapturedElementNode[],
      parentUsesAutoLayout: boolean,
    ) => {
      for (const child of children) {
        totalLayers += 1;
        const w = Math.max(1, round2(child.width));
        const h = Math.max(1, round2(child.height));
        const pos = { x: round2(child.x), y: round2(child.y) };
        const isPureText = child.isText === true || (child.children.length === 0 && Boolean(child.text?.trim()) && buildFillsForCaptured(child).length === 0 && buildStrokesForCaptured(child).length === 0);

        const matchedExisting: SceneNode | null =
          mode === 'sync' &&
          child.nodeId &&
          existingDescendants.has(child.nodeId as NodeId) &&
          !syncedIds.has(child.nodeId as NodeId)
            ? store.document.nodes[child.nodeId] ?? null
            : null;

        if (isPureText) {
          const textValue = child.text ?? '';
          const parsedTextColor = parseCssColorToHex(child.textColor);
          const colorHex = parsedTextColor?.hex ?? '#FFFFFF';
          const fontSize = Math.max(8, round2(child.fontSize ?? 16));
          const fontWeight = Math.max(100, Math.min(900, Math.round(child.fontWeight ?? 400)));
          const lineHeight =
            child.lineHeight && child.lineHeight > 0.5 && child.lineHeight < 5
              ? round2(child.lineHeight)
              : 1.3;
          const letterSpacing = round2(child.letterSpacing ?? 0);
          const textAlign: TextAlign = child.textAlign ?? 'left';
          const fontFamily = child.fontFamily?.trim() || 'Plus Jakarta Sans, system-ui, sans-serif';
          const opacity = clamp01((child.opacity ?? 1) * (parsedTextColor?.alpha ?? 1));

          const isAbsText = Boolean(child.isAbsolute && parentUsesAutoLayout);
          let resolvedTextId: NodeId;
          if (matchedExisting && matchedExisting.type === 'text') {
            resolvedTextId = matchedExisting.id;
            syncedIds.add(matchedExisting.id);
            const wasAutoNamed =
              matchedExisting.name.trim() === matchedExisting.text.trim() ||
              matchedExisting.name.trim() === matchedExisting.text.trim().slice(0, 40);
            store.update(
              matchedExisting.id,
              {
                text: textValue,
                ...(wasAutoNamed && textValue.trim().length > 0
                  ? { name: textValue.trim().slice(0, 40) }
                  : {}),
                ...(!parentUsesAutoLayout || isAbsText ? { position: pos } : {}),
                ...(parentUsesAutoLayout ? { layoutPositioning: isAbsText ? 'absolute' : 'auto' } : {}),
                size: { width: Math.max(8, w), height: Math.max(10, h) },
                color: colorHex,
                fontSize,
                fontWeight,
                fontFamily,
                lineHeight,
                letterSpacing,
                textAlign,
                opacity: round2(opacity),
                visible: !child.initiallyHidden,
              } as Partial<TextNode>,
              'Sync Text Layer',
            );
            updatedCount += 1;
          } else {
            const newTextId = createId('text');
            resolvedTextId = newTextId;
            const newText = createText({
              id: newTextId,
              name: deriveLayerName(child, 'Text'),
              text: textValue,
              position: pos,
              size: { width: Math.max(8, w), height: Math.max(10, h) },
              ...(isAbsText ? { layoutPositioning: 'absolute' as const } : {}),
              autoSize: parentUsesAutoLayout && !isAbsText && !textValue.includes('\n') ? 'auto-width' : 'auto-height',
              ...(parentUsesAutoLayout ? { verticalAlign: 'middle' as const } : {}),
              color: colorHex,
              fontSize,
              fontWeight,
              fontFamily,
              lineHeight,
              letterSpacing,
              textAlign,
              opacity: round2(opacity),
              visible: !child.initiallyHidden,
            });
            store.add(newText, parentId, undefined, 'Add Text from EcoCode');
            syncedIds.add(newTextId);
            createdCount += 1;
          }
          syncedBindings.push({
            nodeId: resolvedTextId,
            parentNodeId: parentId,
            tag: child.tag,
            name: store.document.nodes[resolvedTextId]?.name ?? deriveLayerName(child, 'Text'),
            isText: true,
            text: textValue,
            ...(child.domId ? { domId: child.domId } : {}),
            classList: child.classList ?? [],
            dataAttrs: child.dataAttrs ?? {},
            ...(child.onclickAttr ? { onclickAttr: child.onclickAttr } : {}),
            ...(child.initiallyHidden ? { initiallyHidden: true } : {}),
            fontSize,
          });
          if (child.motionSpecs && child.motionSpecs.length > 0) {
            pendingMotionEntries.push({ nodeId: resolvedTextId, specs: child.motionSpecs });
          }
          continue;
        }

        // Container / Shape / Styled Button / Card -> FrameNode
        const fills = buildFillsForCaptured(child);
        const strokes = buildStrokesForCaptured(child);
        const cornerRadius = Math.max(0, round2(child.cornerRadius ?? 0));
        const opacity = clamp01(child.opacity ?? 1);
        const effects: NodeEffects | undefined =
          child.shadow || child.backdropBlur
            ? {
                ...(child.shadow ? { dropShadow: child.shadow } : {}),
                ...(child.backdropBlur
                  ? { backgroundBlur: { visible: true, radius: child.backdropBlur } }
                  : {}),
              }
            : undefined;
        const childLayoutMode: LayoutMode | undefined =
          child.layoutMode && child.layoutMode !== 'none' ? child.layoutMode : undefined;

        const isAbsChild = Boolean(child.isAbsolute && parentUsesAutoLayout);
        let containerId: NodeId;
        if (matchedExisting && matchedExisting.type !== 'text') {
          containerId = matchedExisting.id;
          syncedIds.add(containerId);
          const patch: Record<string, unknown> = {
            ...(!parentUsesAutoLayout || isAbsChild ? { position: pos } : {}),
            ...(parentUsesAutoLayout ? { layoutPositioning: isAbsChild ? 'absolute' : 'auto' } : {}),
            size: { width: w, height: h },
            fills,
            strokes,
            cornerRadius,
            opacity: round2(opacity),
            visible: !child.initiallyHidden,
          };
          if (effects) patch.effects = effects;
          if (matchedExisting.type === 'frame') {
            if (child.clipsContent !== undefined) patch.clipsContent = child.clipsContent;
            if (childLayoutMode) {
              patch.layoutMode = childLayoutMode;
              patch.itemSpacing = round2(child.layoutGap ?? 0);
              if (child.layoutRowGap !== undefined) patch.counterAxisSpacing = round2(child.layoutRowGap);
              if (child.gridColumns !== undefined) patch.gridColumns = Math.max(1, Math.min(12, Math.round(child.gridColumns)));
              patch.padding = child.layoutPadding ?? [0, 0, 0, 0];
              patch.primaryAxisAlignItems = child.layoutPrimaryAlign ?? 'start';
              patch.counterAxisAlignItems = child.layoutCounterAlign ?? 'start';
              patch.layoutReverse = Boolean(child.layoutReverse);
            } else {
              patch.layoutMode = 'none';
              patch.itemSpacing = 0;
              patch.padding = [0, 0, 0, 0];
              patch.primaryAxisAlignItems = 'start';
              patch.counterAxisAlignItems = 'start';
              patch.layoutReverse = false;
            }
          }
          if (child.gridColumnSpan && child.gridColumnSpan > 1) {
            patch.gridColumnSpan = Math.min(12, Math.round(child.gridColumnSpan));
          }
          if (child.gridRowSpan && child.gridRowSpan > 1) {
            patch.gridRowSpan = Math.min(12, Math.round(child.gridRowSpan));
          }
          store.update(containerId, patch as Partial<SceneNode>, 'Sync Layer');
          updatedCount += 1;
        } else {
          containerId = createId('frame');
          const newFrame = createFrame({
            id: containerId,
            name: deriveLayerName(child, 'Frame'),
            position: pos,
            size: { width: w, height: h },
            isArtboard: false,
            clipsContent: child.clipsContent ?? false,
            fills,
            strokes,
            cornerRadius,
            opacity: round2(opacity),
            visible: !child.initiallyHidden,
            ...(isAbsChild ? { layoutPositioning: 'absolute' as const } : {}),
            ...(effects ? { effects } : {}),
            ...(child.gridColumnSpan && child.gridColumnSpan > 1
              ? { gridColumnSpan: Math.min(12, Math.round(child.gridColumnSpan)) }
              : {}),
            ...(child.gridRowSpan && child.gridRowSpan > 1
              ? { gridRowSpan: Math.min(12, Math.round(child.gridRowSpan)) }
              : {}),
            ...(childLayoutMode
              ? {
                  layoutMode: childLayoutMode,
                  itemSpacing: round2(child.layoutGap ?? 0),
                  ...(child.layoutRowGap !== undefined ? { counterAxisSpacing: round2(child.layoutRowGap) } : {}),
                  ...(child.gridColumns !== undefined ? { gridColumns: Math.max(1, Math.min(12, Math.round(child.gridColumns))) } : {}),
                  ...(child.layoutPadding ? { padding: child.layoutPadding } : {}),
                  ...(child.layoutPrimaryAlign ? { primaryAxisAlignItems: child.layoutPrimaryAlign } : {}),
                  ...(child.layoutCounterAlign ? { counterAxisAlignItems: child.layoutCounterAlign } : {}),
                  ...(child.layoutReverse ? { layoutReverse: true } : {}),
                }
              : {}),
          });
          store.add(newFrame, parentId, undefined, 'Add Frame from EcoCode');
          syncedIds.add(containerId);
          createdCount += 1;
        }

        syncedBindings.push({
          nodeId: containerId,
          parentNodeId: parentId,
          tag: child.tag,
          name: store.document.nodes[containerId]?.name ?? deriveLayerName(child, 'Frame'),
          isText: false,
          text: child.text ?? '',
          ...(child.domId ? { domId: child.domId } : {}),
          classList: child.classList ?? [],
          dataAttrs: child.dataAttrs ?? {},
          ...(child.onclickAttr ? { onclickAttr: child.onclickAttr } : {}),
          ...(child.inputType ? { inputType: child.inputType } : {}),
          ...(child.placeholder ? { placeholder: child.placeholder } : {}),
          ...(child.inputName ? { inputName: child.inputName } : {}),
          ...(child.defaultValue ? { defaultValue: child.defaultValue } : {}),
          ...(child.initiallyHidden ? { initiallyHidden: true } : {}),
        });
        if (child.motionSpecs && child.motionSpecs.length > 0) {
          pendingMotionEntries.push({ nodeId: containerId, specs: child.motionSpecs });
        }

        // Recurse into children (only if container supports children)
        const resolvedContainer = store.document.nodes[containerId];
        if (resolvedContainer && (resolvedContainer.type === 'frame' || resolvedContainer.type === 'group')) {
          syncChildren(containerId, child.children, childLayoutMode !== undefined);
        }
      }
    };

    const rootUsesAutoLayout = Boolean(capturedRoot.layoutMode && capturedRoot.layoutMode !== 'none');
    if (capturedRoot.motionSpecs && capturedRoot.motionSpecs.length > 0) {
      pendingMotionEntries.push({ nodeId: artboardId, specs: capturedRoot.motionSpecs });
    }
    syncChildren(artboardId, capturedRoot.children, rootUsesAutoLayout);

    // Prune layers inside the target artboard that were deleted from the code
    const shouldPrune = mode === 'sync' && options.pruneRemoved !== false && targetArtboard !== null;
    if (shouldPrune) {
      for (const oldId of existingDescendants) {
        if (!syncedIds.has(oldId) && store.document.nodes[oldId]) {
          store.remove(oldId, 'Remove Deleted EcoCode Layer');
          removedCount += 1;
        }
      }
    }

    // Post-layout EcoMotion pass: attach CSS :hover, :active, and @keyframes clips onto
    // the artboard composition using settled Auto Layout / Grid coordinates so scaled/translated
    // animations never jump AND appear immediately inside the EcoMotion workspace timeline!
    let motionClipsCount = 0;
    const motionEntries: { readonly node: SceneNode; readonly specs: readonly ExtractedCssMotionSpec[] }[] = [];
    for (const entry of pendingMotionEntries) {
      const liveNode = store.document.nodes[entry.nodeId];
      if (!liveNode) continue;
      // Strip any legacy per-child code-synced clips so they never duplicate artboard clips
      if (liveNode.id !== artboardId && liveNode.motion) {
        const remaining = getMotionClips(liveNode.motion).filter((c) => !c.id.startsWith('clip-code-'));
        if (remaining.length !== getMotionClips(liveNode.motion).length) {
          store.update(
            liveNode.id,
            { motion: remaining.length > 0 ? normalizeMotionTimeline(remaining) : undefined } as Partial<SceneNode>,
            'Clean Legacy Child EcoMotion Clips',
          );
        }
      }
      motionEntries.push({ node: liveNode, specs: entry.specs });
    }
    const artboardNode = store.document.nodes[artboardId];
    if (artboardNode && motionEntries.length > 0) {
      const built = buildArtboardMotionTimelineFromEntries(motionEntries, artboardNode.motion);
      if (built) {
        store.update(
          artboardId,
          { motion: built.timeline } as Partial<SceneNode>,
          'Sync CSS Animation to EcoMotion',
        );
        motionClipsCount = built.addedClips;
      }
    }

    // Post-sync EcoFlow pass: synthesize interactive logic graphs (calculators, counters, DOM events)
    const flowRes = synthesizeEcoFlowFromCode(store, artboardId, syncedBindings, {
      ...(options.previewHtml ? { previewHtml: options.previewHtml } : {}),
      ...(options.scriptSource ? { scriptSource: options.scriptSource } : {}),
    });

    store.commitTransaction();

    return {
      artboardId,
      artboardName,
      createdCount,
      updatedCount,
      removedCount,
      totalLayers: totalLayers + 1,
      motionClipsCount,
      flowNodesCount: flowRes.nodesCreated,
      flowEdgesCount: flowRes.edgesCreated,
      flowPattern: flowRes.pattern,
    };
  } catch (err) {
    store.cancelTransaction();
    throw err;
  }
}

/* ============================================================================
   PURE STATIC FALLBACK PARSER (Headless Node / Unit Tests / SSR-Safe)
   Parses previewHtml (<style> rules + inline styles + HTML elements) when no
   browser DOM is available.
   ============================================================================ */

interface SimpleTagNode {
  readonly tag: string;
  readonly attrs: Record<string, string>;
  readonly children: (SimpleTagNode | string)[];
}

const VOID_HTML_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(raw)) !== null) {
    const key = m[1]!.toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
}

function parseSimpleHtmlTree(html: string): SimpleTagNode {
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const content = (bodyMatch ? bodyMatch[1]! : html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  const root: SimpleTagNode = { tag: 'body', attrs: {}, children: [] };
  const stack: SimpleTagNode[] = [root];
  const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(content)) !== null) {
    if (m[5] !== undefined) {
      const text = decodeHtmlEntities(m[5]);
      if (text.trim().length > 0) {
        stack[stack.length - 1]!.children.push(text);
      }
      continue;
    }
    const isClose = m[1] === '/';
    const tag = m[2]!.toLowerCase();
    const rawAttrs = m[3] ?? '';
    const isSelfClose = m[4] === '/' || VOID_HTML_TAGS.has(tag);

    if (isClose) {
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i]!.tag === tag) {
          stack.length = i;
          break;
        }
      }
    } else {
      const node: SimpleTagNode = {
        tag,
        attrs: parseAttributes(rawAttrs),
        children: [],
      };
      stack[stack.length - 1]!.children.push(node);
      if (!isSelfClose) {
        stack.push(node);
      }
    }
  }

  return root;
}

function parseCssClassRules(html: string): Map<string, Record<string, string>> {
  const map = new Map<string, Record<string, string>>();
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = styleRe.exec(html)) !== null) {
    const css = sm[1]!.replace(/\/\*[\s\S]*?\*\//g, '');
    const ruleRe = /([^{}@]+)\{([^{}]+)\}/g;
    let rm: RegExpExecArray | null;
    while ((rm = ruleRe.exec(css)) !== null) {
      const selectors = rm[1]!.split(',').map((s) => s.trim());
      const decls: Record<string, string> = {};
      for (const pair of rm[2]!.split(';')) {
        const idx = pair.indexOf(':');
        if (idx < 0) continue;
        const prop = pair.slice(0, idx).trim().toLowerCase();
        const val = pair.slice(idx + 1).trim();
        if (prop && val) decls[prop] = val;
      }
      for (const sel of selectors) {
        if (sel === 'body' || sel === 'html, body') {
          map.set('__body__', { ...(map.get('__body__') ?? {}), ...decls });
        } else if (sel.startsWith('.') && !sel.includes(' ') && !sel.includes(':')) {
          const className = sel.slice(1).replace(/\\(.)/g, '$1');
          map.set(className, { ...(map.get(className) ?? {}), ...decls });
        }
      }
    }
  }
  return map;
}

function parseInlineDecls(styleAttr: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!styleAttr) return out;
  for (const pair of styleAttr.split(';')) {
    const idx = pair.indexOf(':');
    if (idx < 0) continue;
    const prop = pair.slice(0, idx).trim().toLowerCase();
    const val = pair.slice(idx + 1).trim();
    if (prop && val) out[prop] = val;
  }
  return out;
}

function parsePx(val: string | undefined, fallback: number): number {
  if (!val) return fallback;
  const n = parseFloat(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Pure TypeScript fallback converter from `previewHtml` to `CapturedElementNode`
 * (used in headless Node tests or when DOM layout extraction is unavailable).
 */
export function parsePreviewHtmlFallback(
  previewHtml: string,
  fallbackSize: { readonly width: number; readonly height: number } = { width: 1440, height: 900 },
): CapturedElementNode | null {
  const cssRules = parseCssClassRules(previewHtml);
  const motionCatalog = parseCssMotionCatalog(previewHtml);
  const bodyNode = parseSimpleHtmlTree(previewHtml);

  // Unwrap `.ec-app` / `<main>` / active `.ec-screen` wrapper to reach the root artboard element
  const findArtboardTag = (node: SimpleTagNode): SimpleTagNode | null => {
    const elChildren = node.children.filter((c): c is SimpleTagNode => typeof c !== 'string');
    if (elChildren.length === 0) return null;
    for (const child of elChildren) {
      if (child.attrs.hidden !== undefined) continue;
      if (child.tag === 'main' || (child.attrs.class ?? '').includes('ec-app')) {
        const inner = findArtboardTag(child);
        if (inner) return inner;
        return child;
      }
      if ((child.attrs.class ?? '').includes('ec-screen')) {
        const inner = findArtboardTag(child);
        if (inner) return inner;
      }
      return child;
    }
    return elChildren[0] ?? null;
  };

  const artboardTag = findArtboardTag(bodyNode) ?? bodyNode;

  const resolveStyle = (node: SimpleTagNode): Record<string, string> => {
    const merged: Record<string, string> = {};
    const classes = (node.attrs.class ?? '').split(/\s+/).filter(Boolean);
    for (const cls of classes) {
      const rule = cssRules.get(cls);
      if (rule) Object.assign(merged, rule);
    }
    Object.assign(merged, parseInlineDecls(node.attrs.style));
    return merged;
  };

  const extractDataAttrs = (attrs: Record<string, string>): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('data-') && k !== 'data-node-id') {
        out[k.slice(5)] = v;
      }
    }
    return out;
  };

  const convert = (node: SimpleTagNode, isRoot: boolean, index: number): CapturedElementNode | null => {
    const classList = (node.attrs.class ?? '').split(/\s+/).filter(Boolean);
    const domId = node.attrs.id?.trim() || undefined;
    const style = resolveStyle(node);
    const isDynamicFallback =
      !isRoot &&
      !classList.includes('ec-screen') &&
      Boolean(
        node.attrs['data-initially-hidden'] === 'true' ||
          node.attrs['data-node-id'] ||
          (domId && /(error|err|alert|status|msg|message|feedback|result|success|welcome|dashboard|panel|banner|reply|output|hint|warning|toast|logged|profile|chat|transcript|list)/i.test(domId)) ||
          classList.some((c) => /^(error|err|alert|status|feedback|banner|toast|dashboard|success)$/i.test(c)),
      );
    const explicitlyHidden =
      node.attrs.hidden !== undefined ||
      node.attrs['data-initially-hidden'] === 'true' ||
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      classList.includes('hidden');
    if (explicitlyHidden && !isDynamicFallback) return null;

    const bodyBg = cssRules.get('__body__')?.background ?? cssRules.get('__body__')?.['background-color'];
    const rawBg = style['background-color'] ?? style.background ?? (isRoot ? bodyBg : undefined);
    const gradient = rawBg && rawBg.includes('linear-gradient') ? parseLinearGradientCss(rawBg) : null;
    const solidBg = !gradient ? parseCssColorToHex(rawBg) : null;

    const borderRaw = style.border ?? '';
    const borderWidth = parsePx(style['border-width'] ?? /(\d+(?:\.\d+)?)px/.exec(borderRaw)?.[1], 0);
    const borderColor = style['border-color'] ?? /(rgba?\([^)]+\)|#[0-9a-fA-F]{3,8})/.exec(borderRaw)?.[1];

    const cornerRadius = parsePx(style['border-radius'], 0);
    const opacity = style.opacity !== undefined ? clamp01(Number(style.opacity)) : 1;
    const shadow = parseBoxShadowCss(style['box-shadow']) ?? undefined;

    const dataAttrs = extractDataAttrs(node.attrs);
    const onclickAttr = node.attrs.onclick?.trim() || undefined;
    const motionSpecs = extractMotionSpecsForElement(
      (sel) => matchSimpleCssSelector(sel, { tag: node.tag, domId, classList }),
      { classList },
      motionCatalog,
    );

    const elChildren = node.children.filter((c): c is SimpleTagNode => typeof c !== 'string');
    const directText = node.children
      .filter((c): c is string => typeof c === 'string')
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' ');

    const isInputTag = node.tag === 'input' || node.tag === 'textarea';
    const rawInputType =
      node.tag === 'input'
        ? (node.attrs.type?.trim().toLowerCase() || 'text')
        : node.tag === 'textarea'
          ? 'textarea'
          : undefined;
    const rawPlaceholder = isInputTag ? (node.attrs.placeholder?.trim() || undefined) : undefined;
    const rawInputName = isInputTag ? (node.attrs.name?.trim() || undefined) : undefined;
    const rawDefaultValue = isInputTag ? (node.attrs.value?.trim() || undefined) : undefined;

    const width = parsePx(
      style.width ?? style['max-width'],
      isRoot ? fallbackSize.width : isInputTag ? 280 : Math.max(40, (directText || rawPlaceholder || '').length * 9 + 24),
    );
    const height = parsePx(style.height ?? style['min-height'], isRoot ? fallbackSize.height : isInputTag ? 42 : 36);
    const x = parsePx(style.left, isRoot ? 0 : 0);
    const y = parsePx(style.top, isRoot ? 0 : index * 44);

    const fontSize = parsePx(style['font-size'], 16);
    const fontWeight = parsePx(style['font-weight'], 400);
    const textColor = style.color;
    const textAlign =
      style['text-align'] === 'center' || style['text-align'] === 'right'
        ? style['text-align']
        : 'left';

    const hasBoxVisual = Boolean(solidBg || gradient || (borderWidth > 0 && borderColor));

    // Leaf pure text element (including empty dynamic status/error elements)
    const isLeafTextTag = node.tag === 'p' || node.tag === 'span' || node.tag === 'small' || node.tag === 'label' || /^h[1-6]$/.test(node.tag) || node.tag === 'div';
    if (
      !isRoot &&
      elChildren.length === 0 &&
      !hasBoxVisual &&
      !isInputTag &&
      (directText.length > 0 || (isDynamicFallback && isLeafTextTag))
    ) {
      return {
        tag: node.tag,
        ...(node.attrs['data-node-id'] ? { nodeId: node.attrs['data-node-id'] } : {}),
        ...(node.attrs['aria-label'] ? { name: node.attrs['aria-label'] } : {}),
        isText: true,
        text: directText,
        x,
        y,
        width,
        height,
        opacity,
        fontSize,
        fontWeight,
        ...(style['font-family'] ? { fontFamily: style['font-family'] } : {}),
        ...(textColor ? { textColor } : {}),
        textAlign,
        ...(domId ? { domId } : {}),
        ...(classList.length > 0 ? { classList } : {}),
        ...(Object.keys(dataAttrs).length > 0 ? { dataAttrs } : {}),
        ...(onclickAttr ? { onclickAttr } : {}),
        ...(explicitlyHidden ? { initiallyHidden: true } : {}),
        ...(motionSpecs.length > 0 ? { motionSpecs } : {}),
        children: [],
      };
    }

    const convertedChildren: CapturedElementNode[] = [];
    for (let i = 0; i < elChildren.length; i += 1) {
      const c = convert(elChildren[i]!, false, i);
      if (c) convertedChildren.push(c);
    }

    // Styled button/badge/input with direct text or placeholder -> add inner TextNode child
    const embeddedText = isInputTag ? (rawDefaultValue || rawPlaceholder || '') : directText;
    if (elChildren.length === 0 && embeddedText.length > 0 && (hasBoxVisual || isInputTag)) {
      convertedChildren.push({
        tag: 'span',
        isText: true,
        text: embeddedText,
        x: 12,
        y: Math.max(4, Math.round((height - fontSize * 1.2) / 2)),
        width: Math.max(24, width - 24),
        height: Math.max(18, Math.round(fontSize * 1.3)),
        fontSize,
        fontWeight,
        ...(style['font-family'] ? { fontFamily: style['font-family'] } : {}),
        textColor: textColor ?? '#FFFFFF',
        textAlign: node.tag === 'button' ? 'center' : 'left',
        opacity: isInputTag && !rawDefaultValue ? 0.55 : 1,
        children: [],
      });
    }

    let layoutMode: LayoutMode | undefined;
    if (style.display === 'flex' || style.display === 'inline-flex') {
      layoutMode = style['flex-direction'] === 'column' ? 'vertical' : 'horizontal';
    } else if (style.display === 'grid') {
      layoutMode = 'grid';
    }

    const inferredFallbackName =
      node.attrs['aria-label'] ||
      (isInputTag ? (rawPlaceholder || rawInputName || `${rawInputType ?? 'text'} Input`) : undefined);

    return {
      tag: node.tag,
      ...(node.attrs['data-node-id'] ? { nodeId: node.attrs['data-node-id'] } : {}),
      ...(inferredFallbackName ? { name: inferredFallbackName } : {}),
      x,
      y,
      width,
      height,
      ...(solidBg
        ? { backgroundColor: solidBg.hex, backgroundOpacity: solidBg.alpha }
        : isInputTag
          ? { backgroundColor: '#1E293B', backgroundOpacity: 1 }
          : {}),
      ...(gradient ? { backgroundGradient: gradient } : {}),
      ...(borderColor && borderWidth > 0 ? { borderColor, borderWidth } : {}),
      cornerRadius: cornerRadius || (isInputTag ? 8 : 0),
      opacity,
      clipsContent: style.overflow === 'hidden',
      ...(shadow ? { shadow } : {}),
      ...(layoutMode ? { layoutMode } : {}),
      ...(style.gap ? { layoutGap: parsePx(style.gap, 0) } : {}),
      ...(domId ? { domId } : {}),
      ...(classList.length > 0 ? { classList } : {}),
      ...(Object.keys(dataAttrs).length > 0 ? { dataAttrs } : {}),
      ...(onclickAttr ? { onclickAttr } : {}),
      ...(rawInputType ? { inputType: rawInputType } : {}),
      ...(rawPlaceholder ? { placeholder: rawPlaceholder } : {}),
      ...(rawInputName ? { inputName: rawInputName } : {}),
      ...(rawDefaultValue ? { defaultValue: rawDefaultValue } : {}),
      ...(explicitlyHidden ? { initiallyHidden: true } : {}),
      ...(motionSpecs.length > 0 ? { motionSpecs } : {}),
      children: convertedChildren,
    };
  };

  return convert(artboardTag, true, 0);
}
