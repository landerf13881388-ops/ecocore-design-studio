import type { DocumentStore } from '../document/store';
import type { VariableId, VariableType } from '../document/variables';
import {
  advanceEcoFlowRuntime,
  composeSceneWithEcoFlow,
  createEcoFlowRuntimeState,
  createEmptyEcoFlowGraph,
  dispatchEcoFlowLayerEventFromHits,
  dispatchEcoFlowTextInputEvent,
  ECOFLOW_GROUP_COLORS,
  ECOFLOW_NODE_REGISTRY,
  isSafeEcoFlowFetchUrl,
  resolveEcoFlowFetchResult,
  validateEcoFlowEdge,
  type EcoFlowDispatchResult,
  type EcoFlowFetchCommand,
  type EcoFlowGroupColor,
  type EcoFlowNode,
  type EcoFlowNodeKind,
} from '../prototype/ecoflow';
import {
  auditEcoFlowGraph,
  findNonOverlappingNodeRectPosition,
  getDefaultColumnXForKind,
} from '../prototype/ecoflowLayout';
import { getMotionClips, type MotionPlaybackMode, type MotionTrigger } from '../prototype/motion';
import {
  MOTION_PRESET_IDS,
  type MotionPresetBlock,
  type MotionPresetId,
  type MotionPresetParams,
} from '../prototype/motionPresets';
import type { PrototypeEasing } from '../prototype/prototype';
import {
  createEllipse,
  createFrame,
  createImage,
  createLine,
  createRect,
  createText,
} from '../scene/factory';
import { createId, type NodeId } from '../scene/ids';
import type {
  LayoutCounterAlign,
  LayoutMode,
  LayoutPadding,
  LayoutPrimaryAlign,
  LayoutSizing,
  Paint,
  SceneNode,
  Stroke,
  TextNode,
} from '../scene/node';
import { descendantsOf } from '../scene/scene';
import {
  normalizeColorValue,
  parseBooleanValue,
  parseNumericValue,
  sanitizeToolCallArgs,
} from './argSanitizer';
import { generateCodeProject } from '../codegen/generator';
import { mergeCodeBundleWithOverrides, patchCodeContent } from '../codegen/overrides';
import { applyCapturedTreeToDocument } from '../codegen/syncToDesign';
import { extractCapturedTreeFromPreviewHtml } from '../codegen/domExtract';
import type { CodegenFormat } from '../codegen/types';
import {
  DEFAULT_ADJUSTMENTS,
  DEFAULT_BG_REMOVAL_STATE,
  DEFAULT_IMAGE_EDIT_STATE,
  FULL_CROP,
  IMAGE_FILTER_PRESETS,
  SMART_BG_MODEL_SIZE_MB,
  clamp,
  clampAdjustments,
  clampNormalizedRect,
  type BgRemovalEngine,
  type BgRemovalMode,
  type CropAspectId,
  type ImageAdjustments,
  type ImageEditState,
  type ImageFilterId,
  type ImageOutputFormat,
  type NormalizedRect,
} from '../image/image-editor';
import type {
  EcoBotCodeStateSnapshot,
  EcoBotJsonSchema,
  EcoBotToolCall,
  EcoBotToolDeclaration,
  EcoBotToolProgress,
  EcoBotToolResult,
  EcoBotWorkspaceBridge,
  EcoBotWorkspaceTab,
} from './types';
import { auditProject, type ProjectAuditDomain } from './projectAudit';

export interface EcoBotToolContext {
  readonly store: DocumentStore;
  readonly bridge: EcoBotWorkspaceBridge;
  readonly signal?: AbortSignal;
  readonly reportProgress?: (progress: EcoBotToolProgress) => void;
}

export interface EcoBotRegisteredTool {
  readonly declaration: EcoBotToolDeclaration;
  readonly isDestructive?: (ctx: EcoBotToolContext, args: Readonly<Record<string, unknown>>) => string | null;
  readonly execute: (
    ctx: EcoBotToolContext,
    args: Readonly<Record<string, unknown>>,
    callId: string,
  ) => Promise<EcoBotToolResult> | EcoBotToolResult;
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function asRawString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function asNumber(v: unknown): number | undefined {
  return parseNumericValue(v);
}

function asBool(v: unknown): boolean | undefined {
  return parseBooleanValue(v);
}

function asStringArray(v: unknown): readonly string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item) => item.length > 0);
}

function asRecord(v: unknown): Readonly<Record<string, unknown>> | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined;
  return v as Readonly<Record<string, unknown>>;
}

function parsePadding(v: unknown): LayoutPadding | undefined {
  const single = asNumber(v);
  if (single !== undefined) {
    const p = Math.max(0, single);
    return [p, p, p, p];
  }
  if (typeof v === 'string' && v.includes(',')) {
    const parts = v
      .split(',')
      .map((s) => asNumber(s))
      .filter((n): n is number => n !== undefined);
    if (parts.length === 2) {
      const [vert, horiz] = parts;
      return [Math.max(0, vert!), Math.max(0, horiz!), Math.max(0, vert!), Math.max(0, horiz!)];
    }
    if (parts.length === 4) {
      return [
        Math.max(0, parts[0]!),
        Math.max(0, parts[1]!),
        Math.max(0, parts[2]!),
        Math.max(0, parts[3]!),
      ];
    }
  }
  if (Array.isArray(v)) {
    const nums = v.map((n) => asNumber(n)).filter((n): n is number => n !== undefined);
    if (nums.length === 2) {
      return [Math.max(0, nums[0]!), Math.max(0, nums[1]!), Math.max(0, nums[0]!), Math.max(0, nums[1]!)];
    }
    if (nums.length === 4) {
      return [
        Math.max(0, nums[0]!),
        Math.max(0, nums[1]!),
        Math.max(0, nums[2]!),
        Math.max(0, nums[3]!),
      ];
    }
  }
  return undefined;
}

function parseSolidFill(color: unknown, opacity?: unknown): readonly Paint[] | undefined {
  const raw = asString(color);
  if (raw === undefined) return undefined;
  const lower = raw.toLowerCase();
  if (lower === 'transparent' || lower === 'none') {
    return [];
  }
  const normalized = normalizeColorValue(raw);
  const resolvedColor = normalized?.color ?? raw;
  const explicitOp = asNumber(opacity);
  const finalOp =
    explicitOp !== undefined
      ? Math.max(0, Math.min(1, explicitOp))
      : normalized?.alpha !== undefined
        ? Math.max(0, Math.min(1, normalized.alpha))
        : 1;
  return [{ type: 'solid', color: resolvedColor, opacity: finalOp }];
}

function parseStroke(color: unknown, width?: unknown): readonly Stroke[] | undefined {
  const raw = asString(color);
  if (raw === undefined) return undefined;
  const lower = raw.toLowerCase();
  if (lower === 'transparent' || lower === 'none') {
    return [];
  }
  const normalized = normalizeColorValue(raw);
  const resolvedColor = normalized?.color ?? raw;
  const w = Math.max(0.5, asNumber(width) ?? 2);
  return [{ color: resolvedColor, width: w, align: 'inside' }];
}

function parseColorHex(color: unknown, fallback?: string): string | undefined {
  const raw = asString(color);
  if (raw === undefined) return fallback;
  return normalizeColorValue(raw)?.color ?? raw;
}

function resolveSceneNodeId(
  store: DocumentStore,
  rawRef: unknown,
  options?: { readonly preferContainer?: boolean },
): NodeId | undefined {
  const ref = asString(rawRef);
  if (ref === undefined) return undefined;
  if (store.nodes[ref as NodeId] !== undefined) {
    return ref as NodeId;
  }
  const lower = ref.toLowerCase();
  const preferContainer = options?.preferContainer === true;
  let lastExactMatch: NodeId | undefined;
  let lastContainerMatch: NodeId | undefined;
  for (const node of Object.values(store.nodes)) {
    if (node.id === store.document.rootId) continue;
    if (node.name.trim().toLowerCase() === lower) {
      lastExactMatch = node.id;
      if (node.type === 'frame') {
        lastContainerMatch = node.id;
      }
    }
  }
  if (preferContainer && lastContainerMatch !== undefined) {
    return lastContainerMatch;
  }
  return lastExactMatch;
}

function listImageNodes(store: DocumentStore): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const node of Object.values(store.nodes)) {
    if (node.id === store.document.rootId || node.type !== 'image') continue;
    out.push({
      id: node.id,
      name: node.name,
      parentId: node.parent,
      visible: node.visible,
      locked: node.locked === true,
      width: Math.round(node.size.width),
      height: Math.round(node.size.height),
      naturalWidth: node.assetMetadata?.width ?? null,
      naturalHeight: node.assetMetadata?.height ?? null,
      mime: node.assetMetadata?.mime ?? null,
      hasAsset: Boolean(node.assetId || (typeof node.src === 'string' && node.src.length > 0)),
    });
  }
  return out;
}

function resolveImageTargetNodeId(
  store: DocumentStore,
  bridge: EcoBotWorkspaceBridge,
  rawRef: unknown,
): { readonly ok: true; readonly nodeId: NodeId } | { readonly ok: false; readonly error: string } {
  const ref = asString(rawRef);
  if (ref !== undefined) {
    const found = resolveSceneNodeId(store, ref);
    if (found === undefined) {
      const images = listImageNodes(store);
      const hint = images.length > 0
        ? ` Available image layers: ${images.map((i) => `${String(i.name)} (${String(i.id)})`).join(', ')}.`
        : ' There are currently no image layers in the project.';
      return { ok: false, error: `Image layer "${ref}" was not found.${hint}` };
    }
    const node = store.nodes[found];
    if (node === undefined || node.type !== 'image') {
      return { ok: false, error: `Layer "${node?.name ?? ref}" is type "${node?.type ?? 'unknown'}", not an image layer.` };
    }
    if (node.locked === true) {
      return { ok: false, error: `Image layer "${node.name}" is locked. Unlock it before editing.` };
    }
    return { ok: true, nodeId: found };
  }

  const selectedIds = bridge.getSelectedNodeIds?.() ?? [];
  for (const id of selectedIds) {
    const node = store.nodes[id];
    if (node !== undefined && node.type === 'image') {
      if (node.locked === true) {
        return { ok: false, error: `Selected image layer "${node.name}" is locked. Unlock it before editing.` };
      }
      return { ok: true, nodeId: node.id };
    }
  }

  const images = listImageNodes(store);
  if (images.length === 1) {
    const sole = images[0]!;
    if (sole.locked === true) {
      return { ok: false, error: `Image layer "${String(sole.name)}" is locked. Unlock it before editing.` };
    }
    return { ok: true, nodeId: sole.id as NodeId };
  }
  if (images.length === 0) {
    return { ok: false, error: 'There are no image layers in this project to edit.' };
  }
  return {
    ok: false,
    error: `Multiple image layers found — specify nodeId. Available: ${images.map((i) => `${String(i.name)} (${String(i.id)})`).join(', ')}.`,
  };
}

const VALID_FILTER_IDS = new Set<string>(IMAGE_FILTER_PRESETS.map((p) => p.id));
const VALID_ASPECT_RATIOS = new Set<string>(['free', '1:1', '4:3', '3:2', '16:9', '9:16', '4:5']);
const ADJUSTMENT_KEYS: readonly (keyof ImageAdjustments)[] = [
  'exposure',
  'brightness',
  'contrast',
  'highlights',
  'shadows',
  'saturation',
  'vibrance',
  'temperature',
  'tint',
  'sharpness',
  'blur',
  'vignette',
  'fade',
];

function parseNormalizedRectArg(raw: unknown): NormalizedRect | undefined {
  const rec = asRecord(raw);
  if (rec === undefined) return undefined;
  const x = asNumber(rec.x);
  const y = asNumber(rec.y);
  const width = asNumber(rec.width);
  const height = asNumber(rec.height);
  if (x === undefined || y === undefined || width === undefined || height === undefined) {
    return undefined;
  }
  return clampNormalizedRect({ x, y, width, height });
}

function isContainerNode(store: DocumentStore, nodeId: NodeId): boolean {
  if (nodeId === store.document.rootId) return true;
  const node = store.nodes[nodeId];
  return node !== undefined && node.type === 'frame';
}

function listAvailableContainers(store: DocumentStore, limit = 16): string {
  const containers = Object.values(store.nodes)
    .filter((n) => n.id !== store.document.rootId && n.type === 'frame')
    .slice(-limit)
    .map((n) => `${n.id} ("${n.name}")`);
  return containers.length > 0 ? containers.join(', ') : 'none (call create_artboard first)';
}

function resolveParentContainerId(
  store: DocumentStore,
  args: Readonly<Record<string, unknown>>,
): { readonly ok: true; readonly parentId: NodeId } | { readonly ok: false; readonly error: string } {
  const rawParent =
    asString(args.parentId) ??
    asString(args.parent) ??
    asString(args.parent_id) ??
    asString(args.containerId) ??
    asString(args.frameId) ??
    asString(args.artboardId);

  if (rawParent !== undefined) {
    const resolved = resolveSceneNodeId(store, rawParent, { preferContainer: true });
    if (resolved !== undefined) {
      if (isContainerNode(store, resolved)) {
        return { ok: true, parentId: resolved };
      }
      const leaf = store.nodes[resolved];
      if (leaf?.parent !== null && leaf?.parent !== undefined && isContainerNode(store, leaf.parent)) {
        return { ok: true, parentId: leaf.parent };
      }
    }
    return {
      ok: false,
      error: `Valid parentId is required (received "${rawParent}"). Available containers: ${listAvailableContainers(store)}.`,
    };
  }

  const allContainers = Object.values(store.nodes).filter(
    (n) => n.id !== store.document.rootId && n.type === 'frame',
  );
  if (allContainers.length === 1) {
    return { ok: true, parentId: allContainers[0]!.id };
  }

  return {
    ok: false,
    error: `Valid parentId is required. Available containers: ${listAvailableContainers(store)}.`,
  };
}

function resolveVariableId(store: DocumentStore, rawRef: unknown): VariableId | undefined {
  const ref = asString(rawRef);
  if (ref === undefined) return undefined;
  if (store.getVariable(ref as VariableId) !== undefined) {
    return ref as VariableId;
  }
  const lower = ref.toLowerCase();
  for (const variable of Object.values(store.document.variables)) {
    if (variable.name.trim().toLowerCase() === lower) {
      return variable.id;
    }
  }
  return undefined;
}

function resolveEcoFlowNodeId(store: DocumentStore, rawRef: unknown): string | undefined {
  const ref = asString(rawRef);
  if (ref === undefined) return undefined;
  const nodes = store.document.ecoFlow?.nodes ?? [];
  const exact = nodes.find((n) => n.id === ref);
  if (exact !== undefined) return exact.id;
  const lower = ref.toLowerCase();
  let match: string | undefined;
  for (const node of nodes) {
    const label = (node.label ?? ECOFLOW_NODE_REGISTRY[node.kind].title).trim().toLowerCase();
    if (label === lower) {
      match = node.id;
    }
  }
  return match;
}

function resolveMotionClipId(owner: SceneNode, rawRef: unknown): string | undefined {
  const ref = asString(rawRef);
  if (ref === undefined || owner.motion === undefined) return undefined;
  const clips = getMotionClips(owner.motion);
  const exact = clips.find((c) => c.id === ref);
  if (exact !== undefined) return exact.id;
  const lower = ref.toLowerCase();
  const byName = clips.find((c) => c.name.trim().toLowerCase() === lower);
  return byName?.id ?? ref;
}

function buildAncestorHitStack(
  nodes: Readonly<Record<NodeId, SceneNode>>,
  rootId: NodeId,
  startId: NodeId,
): readonly NodeId[] {
  const stack: NodeId[] = [];
  let cursor: NodeId | null = startId;
  let guard = 0;
  while (cursor !== null && cursor !== rootId && guard < 64) {
    const node: SceneNode | undefined = nodes[cursor];
    if (node === undefined) break;
    stack.push(cursor);
    cursor = node.parent;
    guard += 1;
  }
  return stack;
}

function okResult(
  callId: string,
  name: string,
  summary: string,
  data?: Readonly<Record<string, unknown>>,
): EcoBotToolResult {
  return data !== undefined
    ? { callId, name, ok: true, summary, data }
    : { callId, name, ok: true, summary };
}

function errResult(callId: string, name: string, error: string): EcoBotToolResult {
  return { callId, name, ok: false, summary: error, error };
}

function serializeNodeTree(
  nodes: Readonly<Record<NodeId, SceneNode>>,
  nodeId: NodeId,
  depth: number,
  maxDepth: number,
): Record<string, unknown> | null {
  const node = nodes[nodeId];
  if (node === undefined) return null;
  const primaryFill = node.fills[0];
  const fillInfo =
    primaryFill === undefined
      ? null
      : primaryFill.type === 'solid'
        ? { type: 'solid', color: primaryFill.color, opacity: primaryFill.opacity }
        : { type: 'gradient', gradientType: primaryFill.gradient.type, stops: primaryFill.stops.length };

  const base: Record<string, unknown> = {
    id: node.id,
    type: node.type,
    name: node.name,
    visible: node.visible,
    x: Math.round(node.position.x),
    y: Math.round(node.position.y),
    width: Math.round(node.size.width),
    height: Math.round(node.size.height),
    opacity: node.opacity,
    cornerRadius: node.cornerRadius,
    fill: fillInfo,
  };
  if (node.type === 'text') {
    base.text = node.text;
    base.fontSize = node.fontSize;
    base.fontWeight = node.fontWeight;
    base.color = node.color;
  }
  if (node.type === 'frame') {
    if (node.isArtboard) base.isArtboard = true;
    if (node.layoutMode && node.layoutMode !== 'none') {
      base.layoutMode = node.layoutMode;
      base.itemSpacing = node.itemSpacing ?? 0;
      if (node.padding) base.padding = node.padding;
      if (node.layoutMode === 'grid') base.gridColumns = node.gridColumns ?? 3;
    }
  }
  if (node.type === 'image') {
    base.isImage = true;
    base.hasAsset = Boolean(node.assetId || (typeof node.src === 'string' && node.src.length > 0));
    if (node.assetMetadata?.mime) base.mime = node.assetMetadata.mime;
    if (node.assetMetadata?.width) base.naturalWidth = node.assetMetadata.width;
    if (node.assetMetadata?.height) base.naturalHeight = node.assetMetadata.height;
  }
  if (node.motion !== undefined) {
    base.motionClips = getMotionClips(node.motion).map((c) => ({
      id: c.id,
      name: c.name,
      trigger: c.trigger,
      mode: c.mode,
    }));
  }
  if (node.children.length > 0) {
    if (depth < maxDepth) {
      base.children = node.children
        .map((cid) => serializeNodeTree(nodes, cid, depth + 1, maxDepth))
        .filter((c): c is Record<string, unknown> => c !== null);
    } else {
      base.childCount = node.children.length;
    }
  }
  return base;
}

const VALID_ECOFLOW_KINDS = Object.keys(ECOFLOW_NODE_REGISTRY) as readonly EcoFlowNodeKind[];

/**
 * Explicit typed properties for EcoFlow node `config` so strict schema providers
 * (especially Gemini `Type.OBJECT`, which rejects/strips empty object schemas)
 * reliably pass `artboardId`, `targetNodeId`, `text`, `fillColor`, etc.
 */
const ECOFLOW_CONFIG_SCHEMA: EcoBotJsonSchema = {
  type: 'object',
  description:
    'Kind-specific configuration object. Populate real scene IDs (`artboardId`, `targetNodeId`, `targetArtboardId`) and action values (`text`, `fillColor`, `event`, `intervalMs`, etc.).',
  properties: {
    artboardId: { type: 'string', description: 'Scene artboard ID (for `artboard`, `overlay`).' },
    targetArtboardId: { type: 'string', description: 'Destination artboard ID (for `navigate`).' },
    targetNodeId: {
      type: 'string',
      description: 'Target scene layer ID (for `layer-event`, `text-input`, `set-text`, `set-style`, `set-transform`, `set-visibility`).',
    },
    assetId: { type: 'string', description: 'Registered Motion Asset ID (for `ecomotion-card`).' },
    sourceNodeId: { type: 'string', description: 'Animated source layer/artboard ID (for `ecomotion-card`).' },
    clipId: { type: 'string', description: 'EcoMotion clip ID (for `ecomotion-card`).' },
    variableId: { type: 'string', description: 'Design variable ID (for `variable`, `text-input`, `list-ops`).' },
    event: {
      type: 'string',
      enum: ['click', 'hover', 'hover-end', 'press', 'release', 'key'],
      description: 'Trigger event for `layer-event`.',
    },
    key: { type: 'string', description: 'Keyboard key when `event` is `key`.' },
    placeholder: { type: 'string', description: 'Placeholder text (`text-input`).' },
    inputType: {
      type: 'string',
      enum: ['text', 'email', 'password', 'number'],
      description: 'HTML input type (`text-input`).',
    },
    initialValue: { type: 'string', description: 'Initial input value (`text-input`).' },
    multiline: { type: 'boolean', description: 'Render multiline textarea (`text-input`).' },
    submitOnEnter: { type: 'boolean', description: 'Trigger onSubmit when Enter is pressed (`text-input`).' },
    text: { type: 'string', description: 'Text string or template like `{value}°C` (for `set-text`).' },
    applyFill: { type: 'boolean', description: 'Apply fillColor in `set-style`.' },
    fillColor: { type: 'string', description: 'Hex fill color (for `set-style`).' },
    applyStroke: { type: 'boolean' },
    strokeColor: { type: 'string' },
    strokeWidth: { type: 'number' },
    applyOpacity: { type: 'boolean' },
    opacity: { type: 'number', description: 'Target opacity 0..1 (for `set-style`).' },
    applyCornerRadius: { type: 'boolean' },
    cornerRadius: { type: 'number' },
    applyBlur: { type: 'boolean' },
    blurRadius: { type: 'number' },
    relative: { type: 'boolean', description: 'Offset relative to current transform (`set-transform`).' },
    applyX: { type: 'boolean' },
    x: { type: 'number' },
    applyY: { type: 'boolean' },
    y: { type: 'number' },
    applyScale: { type: 'boolean' },
    scale: { type: 'number', description: 'Scale percentage, e.g. 110 (`set-transform`).' },
    applyRotation: { type: 'boolean' },
    rotation: { type: 'number', description: 'Rotation degrees (`set-transform`).' },
    applySize: { type: 'boolean' },
    width: { type: 'number' },
    height: { type: 'number' },
    mode: {
      type: 'string',
      description: 'Mode (`show`/`hide`/`toggle` for `set-visibility`; `navigate`/`back` for `navigate`; `open`/`close`/`toggle` for `overlay`; `stagger`/`step` for `sequence`).',
    },
    durationMs: { type: 'number', description: 'Transition/animation duration in ms.' },
    easing: { type: 'string', enum: ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'spring'] },
    transitionType: { type: 'string', description: 'Transition preset for `artboard` or `navigate`.' },
    isStart: { type: 'boolean', description: 'Mark this artboard as the starting screen (`artboard`).' },
    initialState: { type: 'string', enum: ['a', 'b'], description: 'Initial state for `state-switch`.' },
    initial: { type: 'number', description: 'Initial number for `counter`.' },
    step: { type: 'number', description: 'Step delta for `counter`.' },
    useMin: { type: 'boolean' },
    min: { type: 'number' },
    useMax: { type: 'boolean' },
    max: { type: 'number' },
    wrap: { type: 'boolean' },
    useTarget: { type: 'boolean' },
    target: { type: 'number' },
    intervalMs: { type: 'number', description: 'Tick interval in ms for `interval`.' },
    autoStart: { type: 'boolean', description: 'Auto-start timer on Present open (`interval`).' },
    maxTicks: { type: 'number', description: 'Optional max tick count (`0` = unlimited).' },
    delayMs: { type: 'number', description: 'Delay duration in ms (`delay` or `page-load`).' },
    op: {
      type: 'string',
      description: 'Operation (`math`, `condition`, `variable`, `string-ops`, or `list-ops`).',
    },
    value: { type: 'string', description: 'Literal value or token for `variable` node (e.g. "7", "+", "0").' },
    compareValue: { type: 'string', description: 'Comparison value (`condition`).' },
    a: { type: 'string', description: 'Operand A (numeric for `math`, or string input for `string-ops`).' },
    b: { type: 'string', description: 'Operand B (numeric for `math`, or search/pattern/operand string for `string-ops`).' },
    textA: { type: 'string', description: 'Alias for `string-ops` Text A.' },
    textB: { type: 'string', description: 'Alias for `string-ops` Text B.' },
    template: { type: 'string', description: 'Format template with `{a}` / `{b}` (`string-ops` template).' },
    replacement: { type: 'string', description: 'Replacement string (`string-ops` replace).' },
    caseSensitive: { type: 'boolean', description: 'Case-sensitive match (`string-ops`).' },
    minLength: { type: 'integer', description: 'Minimum string length (`string-ops` min-length).' },
    startIndex: { type: 'integer', description: 'Slice start index (`string-ops` slice).' },
    endIndex: { type: 'integer', description: 'Slice end index (`string-ops` slice).' },
    url: { type: 'string', description: 'HTTP request URL (`http-fetch`, e.g. `/api/login` or `https://...`).' },
    method: {
      type: 'string',
      enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      description: 'HTTP method (`http-fetch`).',
    },
    headersJson: { type: 'string', description: 'JSON object string of HTTP headers (`http-fetch`).' },
    bodyTemplate: {
      type: 'string',
      description: 'Request body template supporting `{body}` / `{bodyJson}` placeholders (`http-fetch`).',
    },
    timeoutMs: { type: 'number', description: 'Request timeout in milliseconds (`http-fetch`).' },
    path: { type: 'string', description: 'Dot/bracket JSON extraction path (`json-parse`, e.g. `user.name` or `items[0].text`).' },
    fallback: { type: 'string', description: 'Fallback value when JSON path is missing or invalid (`json-parse`).' },
    json: { type: 'string', description: 'Inline or fallback JSON payload string (`json-parse`).' },
    listKey: { type: 'string', description: 'Shared list storage key so multiple `list-ops` nodes share one array.' },
    initialItems: {
      type: 'array',
      items: { type: 'string' },
      description: 'Initial list items array (`list-ops`).',
    },
    item: { type: 'string', description: 'Default item text (`list-ops`).' },
    itemTemplate: { type: 'string', description: 'Per-item formatting template using `{item}` / `{index}` (`list-ops`).' },
    separator: { type: 'string', description: 'Join separator for `joined` output (`list-ops`, default `\\n`).' },
    index: { type: 'integer', description: 'Item index for `get-at` / `set-at` / `remove-at` (`list-ops`).' },
    allowEmpty: { type: 'boolean', description: 'Allow pushing empty items (`list-ops`).' },
    inMin: { type: 'number' },
    inMax: { type: 'number' },
    outMin: { type: 'number' },
    outMax: { type: 'number' },
    count: { type: 'integer', description: 'Number of states 2..4 (`multi-switch`).' },
    initialIndex: { type: 'integer' },
    staggerMs: { type: 'number' },
    loop: { type: 'boolean' },
    closeOnOutsideClick: { type: 'boolean' },
  },
};

const ECOFLOW_TOP_LEVEL_CONFIG_KEYS = new Set([
  'artboardId',
  'targetArtboardId',
  'targetNodeId',
  'assetId',
  'sourceNodeId',
  'clipId',
  'variableId',
  'event',
  'key',
  'placeholder',
  'inputType',
  'initialValue',
  'multiline',
  'submitOnEnter',
  'text',
  'applyFill',
  'fillColor',
  'applyStroke',
  'strokeColor',
  'strokeWidth',
  'applyOpacity',
  'opacity',
  'applyCornerRadius',
  'cornerRadius',
  'applyBlur',
  'blurRadius',
  'relative',
  'applyX',
  'applyY',
  'applyScale',
  'scale',
  'applyRotation',
  'rotation',
  'applySize',
  'mode',
  'durationMs',
  'easing',
  'transitionType',
  'isStart',
  'initialState',
  'initial',
  'step',
  'useMin',
  'min',
  'useMax',
  'max',
  'wrap',
  'useTarget',
  'target',
  'intervalMs',
  'autoStart',
  'maxTicks',
  'delayMs',
  'op',
  'value',
  'compareValue',
  'textA',
  'textB',
  'template',
  'replacement',
  'caseSensitive',
  'minLength',
  'startIndex',
  'endIndex',
  'url',
  'method',
  'headersJson',
  'bodyTemplate',
  'timeoutMs',
  'path',
  'fallback',
  'json',
  'listKey',
  'initialItems',
  'item',
  'itemTemplate',
  'separator',
  'index',
  'allowEmpty',
  'count',
  'initialIndex',
  'staggerMs',
  'loop',
  'closeOnOutsideClick',
]);

const ECOFLOW_NUMERIC_CONFIG_KEYS = new Set([
  'strokeWidth',
  'opacity',
  'cornerRadius',
  'blurRadius',
  'x',
  'y',
  'scale',
  'rotation',
  'width',
  'height',
  'durationMs',
  'initial',
  'step',
  'min',
  'max',
  'target',
  'intervalMs',
  'maxTicks',
  'delayMs',
  'inMin',
  'inMax',
  'outMin',
  'outMax',
  'count',
  'initialIndex',
  'staggerMs',
  'minLength',
  'startIndex',
  'endIndex',
  'timeoutMs',
  'index',
]);

const ECOFLOW_BOOL_CONFIG_KEYS = new Set([
  'applyFill',
  'applyStroke',
  'applyOpacity',
  'applyCornerRadius',
  'applyBlur',
  'relative',
  'applyX',
  'applyY',
  'applyScale',
  'applyRotation',
  'applySize',
  'isStart',
  'useMin',
  'useMax',
  'wrap',
  'useTarget',
  'autoStart',
  'loop',
  'closeOnOutsideClick',
  'multiline',
  'submitOnEnter',
  'caseSensitive',
  'allowEmpty',
]);

function normalizeEcoFlowConfig(
  store: DocumentStore,
  kind: EcoFlowNodeKind,
  rawConfig: Readonly<Record<string, unknown>> | undefined,
  allArgs: Readonly<Record<string, unknown>>,
): Record<string, unknown> | undefined {
  const merged: Record<string, unknown> = { ...(rawConfig ?? {}) };

  // Also absorb top-level config keys if the model passed them beside `kind`/`label`.
  for (const [k, v] of Object.entries(allArgs)) {
    if (v !== undefined && ECOFLOW_TOP_LEVEL_CONFIG_KEYS.has(k) && merged[k] === undefined) {
      merged[k] = v;
    }
  }

  // Coerce stringified numbers and booleans inside config.
  for (const [k, v] of Object.entries(merged)) {
    if (ECOFLOW_NUMERIC_CONFIG_KEYS.has(k)) {
      const n = asNumber(v);
      if (n !== undefined) merged[k] = n;
    } else if (ECOFLOW_BOOL_CONFIG_KEYS.has(k)) {
      const b = asBool(v);
      if (b !== undefined) merged[k] = b;
    }
  }

  if (kind === 'math') {
    const numA = asNumber(merged.a);
    if (numA !== undefined) merged.a = numA;
    const numB = asNumber(merged.b);
    if (numB !== undefined) merged.b = numB;
  } else if (kind === 'string-ops') {
    if (merged.textA !== undefined && merged.a === undefined) {
      merged.a = merged.textA;
      delete merged.textA;
    }
    if (merged.textB !== undefined && merged.b === undefined) {
      merged.b = merged.textB;
      delete merged.textB;
    }
    if (typeof merged.a === 'number') merged.a = String(merged.a);
    if (typeof merged.b === 'number') merged.b = String(merged.b);
    const rawStrOp = asString(merged.op);
    if (rawStrOp !== undefined) {
      const strOpToken = rawStrOp.toLowerCase().replace(/[\s_]+/g, '-');
      const strOpMap: Readonly<Record<string, string>> = {
        contains: 'contains',
        includes: 'contains',
        'notcontains': 'not-contains',
        'not-contains': 'not-contains',
        'startswith': 'starts-with',
        'starts-with': 'starts-with',
        'endswith': 'ends-with',
        'ends-with': 'ends-with',
        '=': 'equals',
        '==': 'equals',
        '===': 'equals',
        eq: 'equals',
        equals: 'equals',
        '!=': 'not-equals',
        '!==': 'not-equals',
        'notequals': 'not-equals',
        'not-equals': 'not-equals',
        'isempty': 'is-empty',
        'is-empty': 'is-empty',
        empty: 'is-empty',
        'notempty': 'not-empty',
        'not-empty': 'not-empty',
        'minlength': 'min-length',
        'min-length': 'min-length',
        len: 'length',
        length: 'length',
        concat: 'concat',
        join: 'concat',
        template: 'template',
        format: 'template',
        trim: 'trim',
        lower: 'lower',
        lowercase: 'lower',
        tolower: 'lower',
        upper: 'upper',
        uppercase: 'upper',
        toupper: 'upper',
        replace: 'replace',
        slice: 'slice',
        substring: 'slice',
        regex: 'regex-match',
        regexmatch: 'regex-match',
        'regex-match': 'regex-match',
        match: 'regex-match',
      };
      merged.op = strOpMap[strOpToken] ?? strOpMap[rawStrOp.toLowerCase().replace(/[^a-z]/g, '')] ?? strOpToken;
    }
  } else if (kind === 'set-text') {
    if (merged.text === undefined) {
      if (merged.template !== undefined) {
        merged.text = typeof merged.template === 'string' ? merged.template : String(merged.template);
        delete merged.template;
      } else if (merged.value !== undefined) {
        merged.text = typeof merged.value === 'string' ? merged.value : String(merged.value);
        delete merged.value;
      }
    }
  } else if (kind === 'http-fetch') {
    if (typeof merged.method === 'string') {
      const upper = merged.method.trim().toUpperCase();
      if (upper.length > 0) merged.method = upper;
    }
  } else if (kind === 'list-ops') {
    const rawListOp = asString(merged.op);
    if (rawListOp !== undefined) {
      const listOpToken = rawListOp.toLowerCase().replace(/[\s_]+/g, '-');
      const listOpMap: Readonly<Record<string, string>> = {
        push: 'push',
        append: 'push',
        add: 'push',
        prepend: 'prepend',
        unshift: 'prepend',
        pop: 'pop',
        removeat: 'remove-at',
        'remove-at': 'remove-at',
        setat: 'set-at',
        'set-at': 'set-at',
        getat: 'get-at',
        'get-at': 'get-at',
        clear: 'clear',
        reset: 'clear',
        loadjson: 'load-json',
        'load-json': 'load-json',
        reverse: 'reverse',
        unique: 'unique',
      };
      merged.op = listOpMap[listOpToken] ?? listOpMap[rawListOp.toLowerCase().replace(/[^a-z]/g, '')] ?? listOpToken;
    }
  }

  // Normalize common target aliases (`targetId`, `layerId`, `sceneNodeId`) and resolve layer names to IDs.
  const aliasTarget =
    asString(merged.targetNodeId) ??
    asString(merged.targetId) ??
    asString(merged.layerId) ??
    asString(merged.sceneNodeId);
  if (
    aliasTarget !== undefined &&
    (kind === 'layer-event' ||
      kind === 'text-input' ||
      kind === 'set-text' ||
      kind === 'set-style' ||
      kind === 'set-transform' ||
      kind === 'set-visibility')
  ) {
    merged.targetNodeId = resolveSceneNodeId(store, aliasTarget) ?? aliasTarget;
  }

  // Normalize variable references for `variable`, `text-input`, and `list-ops`.
  if (kind === 'variable' || kind === 'text-input' || kind === 'list-ops') {
    const varRef = asString(merged.variableId) ?? asString(merged.variableName);
    if (varRef !== undefined) {
      merged.variableId = resolveVariableId(store, varRef) ?? varRef;
    }
  }

  // Normalize artboard reference aliases across `artboard`, `overlay`, and `navigate`.
  if (kind === 'navigate') {
    const dest = asString(merged.targetArtboardId) ?? asString(merged.artboardId);
    if (dest !== undefined) {
      merged.targetArtboardId = resolveSceneNodeId(store, dest, { preferContainer: true }) ?? dest;
    }
  } else if (kind === 'artboard' || kind === 'overlay') {
    const ab =
      asString(merged.artboardId) ?? asString(merged.targetArtboardId) ?? aliasTarget;
    if (ab !== undefined) {
      merged.artboardId = resolveSceneNodeId(store, ab, { preferContainer: true }) ?? ab;
    }
  } else if (kind === 'variable') {
    if (merged.op === undefined && merged.value !== undefined) {
      merged.op = 'set';
    }
  } else if (kind === 'condition') {
    const rawOp = asString(merged.op)?.toLowerCase();
    if (rawOp !== undefined) {
      const opMap: Readonly<Record<string, string>> = {
        '=': 'equals',
        '==': 'equals',
        '===': 'equals',
        eq: 'equals',
        '!=': 'not-equals',
        '!==': 'not-equals',
        neq: 'not-equals',
        '>': 'gt',
        '>=': 'gte',
        '<': 'lt',
        '<=': 'lte',
      };
      if (opMap[rawOp] !== undefined) {
        merged.op = opMap[rawOp];
      }
    }
  } else if (kind === 'ecomotion-card') {
    const srcRef = asString(merged.sourceNodeId);
    if (srcRef !== undefined) {
      const resolvedSrc = resolveSceneNodeId(store, srcRef) ?? srcRef;
      merged.sourceNodeId = resolvedSrc;
      const srcNode = store.nodes[resolvedSrc as NodeId];
      if (srcNode !== undefined && merged.clipId !== undefined) {
        merged.clipId = resolveMotionClipId(srcNode, merged.clipId) ?? merged.clipId;
      }
    }
    const assetRef = asString(merged.assetId);
    if (assetRef !== undefined) {
      const assets = store.document.motionAssets ?? [];
      const exactAsset = assets.find((a) => a.id === assetRef);
      if (exactAsset === undefined) {
        const byName = assets.find((a) => a.name.trim().toLowerCase() === assetRef.toLowerCase());
        if (byName !== undefined) merged.assetId = byName.id;
      }
    }
  }

  // Normalize style colors and auto-enable `apply*` flags when explicit style/transform values are provided.
  if (kind === 'set-style') {
    const fillHex = parseColorHex(merged.fillColor ?? merged.fill ?? merged.backgroundColor);
    if (fillHex !== undefined) {
      merged.fillColor = fillHex;
      if (merged.applyFill === undefined) merged.applyFill = true;
    }
    const strokeHex = parseColorHex(merged.strokeColor);
    if (strokeHex !== undefined) {
      merged.strokeColor = strokeHex;
      if (merged.applyStroke === undefined) merged.applyStroke = true;
    }
    if (typeof merged.opacity === 'number' && merged.applyOpacity === undefined) {
      merged.applyOpacity = true;
    }
    if (typeof merged.cornerRadius === 'number' && merged.applyCornerRadius === undefined) {
      merged.applyCornerRadius = true;
    }
    if (typeof merged.blurRadius === 'number' && merged.applyBlur === undefined) {
      merged.applyBlur = true;
    }
  } else if (kind === 'set-transform') {
    if (typeof merged.x === 'number' && merged.applyX === undefined) merged.applyX = true;
    if (typeof merged.y === 'number' && merged.applyY === undefined) merged.applyY = true;
    if (typeof merged.scale === 'number' && merged.applyScale === undefined) merged.applyScale = true;
    if (typeof merged.rotation === 'number' && merged.applyRotation === undefined) {
      merged.applyRotation = true;
    }
    if (
      (typeof merged.width === 'number' || typeof merged.height === 'number') &&
      merged.applySize === undefined
    ) {
      merged.applySize = true;
    }
  }

  return Object.keys(merged).length > 0 ? merged : undefined;
}

function serializeEcoFlowPorts(kind: EcoFlowNodeKind) {
  const def = ECOFLOW_NODE_REGISTRY[kind];
  return {
    inputs: def.inputs.map((p) => ({ id: p.id, label: p.label, type: p.type })),
    outputs: def.outputs.map((p) => ({ id: p.id, label: p.label, type: p.type })),
  };
}

function serializeEcoFlowNodeInfo(node: EcoFlowNode): Record<string, unknown> {
  const ports = serializeEcoFlowPorts(node.kind);
  return {
    id: node.id,
    kind: node.kind,
    label: node.label ?? ECOFLOW_NODE_REGISTRY[node.kind].title,
    x: node.x,
    y: node.y,
    config: node.config,
    inputs: ports.inputs,
    outputs: ports.outputs,
  };
}

function normalizePortToken(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function resolveEcoFlowPortId(
  kind: EcoFlowNodeKind,
  rawPort: string,
  direction: 'in' | 'out',
): string {
  const def = ECOFLOW_NODE_REGISTRY[kind];
  const list = direction === 'out' ? def.outputs : def.inputs;

  // 1. Exact port ID
  const exact = list.find((p) => p.id === rawPort);
  if (exact !== undefined) return exact.id;

  // 2. Case-insensitive port ID
  const lower = rawPort.trim().toLowerCase();
  const ci = list.find((p) => p.id.toLowerCase() === lower);
  if (ci !== undefined) return ci.id;

  // 3. Normalized token against both port ID and visible label (e.g. "State A" -> "onA", "On Enter" -> "onEnter")
  const token = normalizePortToken(rawPort);
  const byToken = list.find(
    (p) => normalizePortToken(p.id) === token || normalizePortToken(p.label) === token,
  );
  if (byToken !== undefined) return byToken.id;

  // 4. Common semantic aliases per node kind / direction
  if (direction === 'out') {
    if (kind === 'state-switch') {
      if (token === 'a' || token === 'statea' || token === 'onstatea') return 'onA';
      if (token === 'b' || token === 'stateb' || token === 'onstateb') return 'onB';
    }
    if (kind === 'condition') {
      if (token === 'ontrue' || token === 'true' || token === 'yes' || token === 'pass') return 'ifTrue';
      if (token === 'onfalse' || token === 'false' || token === 'no' || token === 'fail') return 'ifFalse';
    }
    if ((kind === 'layer-event' || kind === 'page-load') && (token === 'out' || token === 'onclick' || token === 'click' || token === 'event' || token === 'signal')) {
      return 'trigger';
    }
    if (kind === 'variable') {
      if (token === 'onchange' || token === 'changed' || token === 'update' || token === 'onupdate' || token === 'trigger') {
        return 'done';
      }
      if (token === 'value' || token === 'text' || token === 'string' || token === 'out') {
        return 'textValue';
      }
      if (token === 'number' || token === 'num') return 'numValue';
      if (token === 'bool' || token === 'boolean') return 'boolValue';
      if (token === 'color') return 'colorValue';
    }
    if (kind === 'text-input') {
      if (token === 'change' || token === 'onchange' || token === 'input' || token === 'oninput' || token === 'trigger' || token === 'out') {
        return 'onChange';
      }
      if (token === 'submit' || token === 'onsubmit' || token === 'enter' || token === 'onenter') return 'onSubmit';
      if (token === 'focus' || token === 'onfocus') return 'onFocus';
      if (token === 'blur' || token === 'onblur') return 'onBlur';
      if (token === 'value' || token === 'val' || token === 'string') return 'text';
      if (token === 'len') return 'length';
      if (token === 'empty') return 'isEmpty';
    }
    if (kind === 'string-ops') {
      if (token === 'ontrue' || token === 'true' || token === 'yes' || token === 'pass' || token === 'valid') return 'ifTrue';
      if (token === 'onfalse' || token === 'false' || token === 'no' || token === 'fail' || token === 'invalid') return 'ifFalse';
      if (token === 'text' || token === 'value' || token === 'out' || token === 'output') return 'result';
      if (token === 'match' || token === 'ismatch' || token === 'bool') return 'matches';
      if (token === 'len') return 'length';
    }
    if (kind === 'http-fetch') {
      if (token === 'success' || token === 'onsuccess' || token === 'done' || token === 'then' || token === 'out') return 'onSuccess';
      if (token === 'onerror' || token === 'fail' || token === 'failed' || token === 'onfail' || token === 'catch') return 'onError';
      if (token === 'finally' || token === 'complete' || token === 'oncomplete') return 'onFinally';
      if (token === 'body' || token === 'data' || token === 'json' || token === 'text' || token === 'result') return 'response';
      if (token === 'code' || token === 'statuscode') return 'status';
      if (token === 'loading' || token === 'pending') return 'isLoading';
      if (token === 'err' || token === 'errormessage' || token === 'message') return 'error';
    }
    if (kind === 'json-parse') {
      if (token === 'out' || token === 'success' || token === 'onsuccess' || token === 'parsed') return 'done';
      if (token === 'error' || token === 'onerror' || token === 'fail' || token === 'failed') return 'onError';
      if (token === 'isvalid' || token === 'ok') return 'valid';
      if (token === 'text' || token === 'result' || token === 'str' || token === 'data') return 'value';
      if (token === 'num' || token === 'number') return 'numberValue';
      if (token === 'bool' || token === 'boolean') return 'boolValue';
      if (token === 'len' || token === 'length') return 'count';
    }
    if (kind === 'list-ops') {
      if (token === 'done' || token === 'change' || token === 'changed' || token === 'onchange' || token === 'trigger' || token === 'update' || token === 'onupdate' || token === 'out') {
        return 'onChange';
      }
      if (token === 'text' || token === 'string' || token === 'list' || token === 'messages' || token === 'value') return 'joined';
      if (token === 'at' || token === 'current' || token === 'item') return 'itemAt';
      if (token === 'last' || token === 'latest') return 'lastItem';
      if (token === 'length' || token === 'size' || token === 'len') return 'count';
      if (token === 'empty') return 'isEmpty';
    }
    if (kind === 'counter') {
      if (token === 'done' || token === 'change' || token === 'changed' || token === 'trigger' || token === 'out') {
        return 'onChange';
      }
      if (token === 'num' || token === 'count') return 'value';
    }
    if (token === 'out' || token === 'complete' || token === 'oncomplete') {
      const donePort = list.find((p) => p.id === 'done' || p.id === 'onComplete');
      if (donePort !== undefined) return donePort.id;
    }
    if (kind === 'math' && (token === 'out' || token === 'value' || token === 'output')) {
      return 'result';
    }
  } else {
    if (kind === 'ecomotion-card') {
      if (token === 'play' || token === 'start' || token === 'forward' || token === 'on' || token === 'run') {
        return 'playForward';
      }
      if (token === 'stop' || token === 'pause' || token === 'reverse' || token === 'off' || token === 'reset') {
        return 'playReverse';
      }
    }
    if (kind === 'text-input') {
      if (token === 'run' || token === 'update' || token === 'write') return 'set';
      if (token === 'reset' || token === 'empty') return 'clear';
      if (token === 'text' || token === 'input' || token === 'val') return 'value';
    }
    if (kind === 'string-ops') {
      if (token === 'text' || token === 'value' || token === 'input' || token === 'texta' || token === 'left') return 'a';
      if (token === 'pattern' || token === 'search' || token === 'query' || token === 'textb' || token === 'right') return 'b';
    }
    if (kind === 'http-fetch') {
      if (token === 'run' || token === 'fetch' || token === 'trigger' || token === 'exec' || token === 'execute' || token === 'call' || token === 'start' || token === 'in') {
        return 'send';
      }
      if (token === 'endpoint' || token === 'uri') return 'url';
      if (token === 'payload' || token === 'data' || token === 'json' || token === 'value') return 'body';
      if (token === 'hdrs') return 'headers';
    }
    if (kind === 'json-parse') {
      if (token === 'parse' || token === 'exec' || token === 'execute' || token === 'trigger' || token === 'in') return 'run';
      if (token === 'input' || token === 'data' || token === 'response' || token === 'text' || token === 'value' || token === 'body') return 'json';
    }
    if (kind === 'list-ops') {
      if (token === 'append' || token === 'add') return 'push';
      if (token === 'unshift') return 'prepend';
      if (token === 'reset' || token === 'empty') return 'clear';
      if (token === 'remove' || token === 'delete' || token === 'removeat') return 'removeAt';
      if (token === 'value' || token === 'text' || token === 'entry' || token === 'message') return 'item';
      if (token === 'idx' || token === 'at') return 'index';
    }
    if (kind === 'variable') {
      if (
        token === 'eval' ||
        token === 'evaluate' ||
        token === 'calc' ||
        token === 'calculate' ||
        token === 'equals' ||
        token === 'back' ||
        token === 'backspace' ||
        token === 'del' ||
        token === 'delete' ||
        token === 'reset' ||
        token === 'clear' ||
        token === 'ac' ||
        token === 'c' ||
        token === 'append' ||
        token === 'add' ||
        token === 'concat' ||
        token === 'push' ||
        token === 'set' ||
        token === 'toggle' ||
        token === 'inc' ||
        token === 'dec'
      ) {
        return 'run';
      }
    }
    if (kind === 'counter') {
      if (token === 'increment' || token === 'plus' || token === 'add') return 'inc';
      if (token === 'decrement' || token === 'minus' || token === 'sub') return 'dec';
    }
    if (token === 'in' || token === 'trigger' || token === 'exec' || token === 'execute' || token === 'start') {
      const runPort = list.find(
        (p) =>
          p.id === 'run' ||
          p.id === 'send' ||
          p.id === 'start' ||
          p.id === 'toggle' ||
          p.id === 'show' ||
          p.id === 'set' ||
          p.id === 'push',
      );
      if (runPort !== undefined) return runPort.id;
    }
  }

  return rawPort;
}

function formatPortListForError(kind: EcoFlowNodeKind, direction: 'in' | 'out'): string {
  const def = ECOFLOW_NODE_REGISTRY[kind];
  const list = direction === 'out' ? def.outputs : def.inputs;
  if (list.length === 0) return 'none';
  return list.map((p) => `${p.id} (${p.type})`).join(', ');
}

/**
 * Builds the complete, strictly typed registry of all EcoBot tools across
 * Design (Auto Layout & Vector), EcoMotion, EcoFlow, Variables, and Present.
 */
export function createEcoBotToolRegistry(): readonly EcoBotRegisteredTool[] {
  const rawTools: EcoBotRegisteredTool[] = [
    // -----------------------------------------------------------------------
    // 1. INSPECT & VISION
    // -----------------------------------------------------------------------
    {
      declaration: {
        name: 'get_workspace_summary',
        category: 'inspect',
        description:
          'Returns a compact summary of the current document: active tab, selected layers, artboards, variables, motion assets, and EcoFlow graph counts.',
        mutatesDocument: false,
        runningLabelFa: 'در حال بررسی ساختار پروژه...',
        runningLabelEn: 'Inspecting project summary...',
        parameters: { type: 'object', properties: {} },
      },
      execute: ({ store, bridge }, _args, callId) => {
        const doc = store.document;
        const root = doc.nodes[doc.rootId];
        const artboards = (root?.children ?? [])
          .map((id) => doc.nodes[id])
          .filter((n): n is SceneNode => n !== undefined)
          .map((n) => ({
            id: n.id,
            name: n.name,
            type: n.type,
            width: Math.round(n.size.width),
            height: Math.round(n.size.height),
            childCount: n.children.length,
          }));
        const selectedIds = bridge.getSelectedNodeIds?.() ?? [];
        const variables = Object.values(doc.variables).map((v) => ({
          id: v.id,
          name: v.name,
          type: v.type,
          value: v.value,
        }));
        const motionAssets = (doc.motionAssets ?? []).map((a) => ({
          id: a.id,
          name: a.name,
          sourceNodeId: a.sourceNodeId,
          clipId: a.clipId,
          trigger: a.trigger,
        }));
        const ecoFlow = {
          nodeCount: doc.ecoFlow?.nodes.length ?? 0,
          edgeCount: doc.ecoFlow?.edges.length ?? 0,
        };
        const projectInfo = bridge.getProjectInfo?.();
        const projectName =
          projectInfo?.name && projectInfo.name.trim().length > 0
            ? projectInfo.name.trim()
            : doc.name;
        const projectFileName = projectInfo?.fileName ?? `${doc.name}.studio`;
        return okResult(
          callId,
          'get_workspace_summary',
          `Project "${projectName}" (${projectFileName}) · ${artboards.length} artboard(s), ${ecoFlow.nodeCount} EcoFlow node(s)`,
          {
            projectName,
            projectFileName,
            documentName: doc.name,
            isDirty: projectInfo?.isDirty ?? false,
            isDesktopApp: projectInfo?.isDesktopApp ?? false,
            rootId: doc.rootId,
            activeTab: bridge.getActiveTab?.() ?? 'design',
            presentOpen: bridge.isPresentOpen?.() ?? false,
            selectedIds,
            artboards,
            variables,
            motionAssets,
            ecoFlow,
          },
        );
      },
    },
    {
      declaration: {
        name: 'list_projects',
        category: 'inspect',
        description:
          'Returns the currently open project name/file name plus the list of recent projects known to EcoCore Design Studio.',
        mutatesDocument: false,
        runningLabelFa: 'در حال دریافت لیست پروژه‌ها...',
        runningLabelEn: 'Listing studio projects...',
        parameters: { type: 'object', properties: {} },
      },
      execute: async ({ store, bridge }, _args, callId) => {
        const info = bridge.getProjectInfo?.();
        const current = {
          name: info?.name ?? store.document.name,
          fileName: info?.fileName ?? `${store.document.name}.studio`,
          documentName: store.document.name,
          isDirty: info?.isDirty ?? false,
          isDesktopApp: info?.isDesktopApp ?? false,
        };
        let recent: readonly {
          readonly id: string;
          readonly name: string;
          readonly fileName: string;
          readonly lastOpenedAt: number;
          readonly lastSavedAt: number | null;
          readonly state: string;
        }[] = [];
        try {
          recent = (await bridge.listRecentProjects?.()) ?? [];
        } catch {
          recent = [];
        }
        return okResult(
          callId,
          'list_projects',
          `Current project: "${current.name}" · ${recent.length} recent project(s)`,
          {
            currentProject: current,
            recentProjects: recent.slice(0, 25),
          },
        );
      },
    },
    {
      declaration: {
        name: 'export_project',
        category: 'present',
        description:
          'Exports the current project (all artboards, specific artboard(s), current selection, or multi-page frames PDF) to PNG, JPEG, SVG, or PDF. On the desktop app, pass outputDir (e.g. "Desktop", "Documents/Exports", or an absolute path like "C:\\\\Users\\\\Me\\\\Desktop\\\\Out") to save directly to that folder without a picker.',
        mutatesDocument: false,
        timeoutMs: 120_000,
        runningLabelFa: 'در حال خروجی گرفتن از پروژه...',
        runningLabelEn: 'Exporting project...',
        parameters: {
          type: 'object',
          properties: {
            scope: {
              type: 'string',
              enum: ['all-artboards', 'artboard', 'selection', 'frames-pdf'],
              description: 'What to export (default: all-artboards).',
            },
            artboardIds: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional artboard IDs when scope is "artboard" or "frames-pdf".',
            },
            format: {
              type: 'string',
              enum: ['png', 'jpeg', 'svg', 'pdf'],
              description: 'Output file format (default: png).',
            },
            scale: {
              type: 'number',
              description: 'Export scale multiplier (0.5–4, default: 1).',
            },
            quality: {
              type: 'number',
              description: 'JPEG quality 0.1–1.0 (default: 0.92).',
            },
            transparent: {
              type: 'boolean',
              description: 'Transparent background for PNG exports (default: false).',
            },
            fileName: {
              type: 'string',
              description: 'Optional custom base file name (defaults to project/artboard name).',
            },
            outputDir: {
              type: 'string',
              description: 'Target folder path on desktop (e.g. "Desktop", "Downloads/MyExports", or full absolute path). If omitted, opens folder picker on desktop or downloads in browser.',
            },
          },
        },
      },
      execute: async ({ bridge }, args, callId) => {
        if (!bridge.exportProject) {
          return errResult(
            callId,
            'export_project',
            'Export bridge is unavailable in this environment.',
          );
        }
        const rawScope = typeof args.scope === 'string' ? args.scope : 'all-artboards';
        const scope =
          rawScope === 'artboard' ||
          rawScope === 'selection' ||
          rawScope === 'frames-pdf' ||
          rawScope === 'all-artboards'
            ? rawScope
            : 'all-artboards';
        const rawFormat = typeof args.format === 'string' ? args.format.toLowerCase() : 'png';
        const format =
          rawFormat === 'jpeg' || rawFormat === 'svg' || rawFormat === 'pdf' || rawFormat === 'png'
            ? rawFormat
            : rawFormat === 'jpg'
              ? 'jpeg'
              : 'png';
        const scaleRaw = typeof args.scale === 'number' && Number.isFinite(args.scale) ? args.scale : 1;
        const scale = Math.min(4, Math.max(0.5, scaleRaw));
        const qualityRaw =
          typeof args.quality === 'number' && Number.isFinite(args.quality) ? args.quality : 0.92;
        const quality = Math.min(1, Math.max(0.1, qualityRaw));
        const transparent = args.transparent === true;
        const artboardIds = Array.isArray(args.artboardIds)
          ? args.artboardIds.filter((x): x is NodeId => typeof x === 'string' && x.length > 0)
          : undefined;
        const fileName =
          typeof args.fileName === 'string' && args.fileName.trim().length > 0
            ? args.fileName.trim()
            : undefined;
        const outputDir =
          typeof args.outputDir === 'string' && args.outputDir.trim().length > 0
            ? args.outputDir.trim()
            : undefined;

        try {
          const result = await bridge.exportProject({
            scope,
            ...(artboardIds && artboardIds.length > 0 ? { artboardIds } : {}),
            format,
            scale,
            quality,
            transparent,
            ...(fileName ? { fileName } : {}),
            ...(outputDir ? { outputDir } : {}),
          });
          if (!result.ok) {
            return errResult(
              callId,
              'export_project',
              result.error ?? 'Project export failed.',
            );
          }
          const summaryDir = result.outputDir ? ` to ${result.outputDir}` : '';
          return okResult(
            callId,
            'export_project',
            `Exported ${result.files.length} ${format.toUpperCase()} file(s)${summaryDir}`,
            {
              ok: true,
              mode: result.mode,
              outputDir: result.outputDir ?? null,
              format,
              scale,
              transparent,
              files: result.files,
            },
          );
        } catch (err) {
          return errResult(
            callId,
            'export_project',
            err instanceof Error ? err.message : String(err),
          );
        }
      },
    },
    {
      declaration: {
        name: 'inspect_node_tree',
        category: 'inspect',
        description:
          'Inspects the layer hierarchy, bounds, typography, fills, Auto Layout settings, and motion clips under a given artboard or node ID.',
        mutatesDocument: false,
        runningLabelFa: 'در حال خواندن درخت لایه‌ها...',
        runningLabelEn: 'Reading layer hierarchy...',
        parameters: {
          type: 'object',
          properties: {
            nodeId: { type: 'string', description: 'Node or artboard ID to inspect (defaults to document root).' },
            maxDepth: { type: 'integer', description: 'Maximum tree depth to return (1–8, default 4).' },
          },
        },
      },
      execute: ({ store }, args, callId) => {
        const rawTarget = asString(args.nodeId) ?? asString(args.artboardId);
        const targetId =
          rawTarget !== undefined
            ? (resolveSceneNodeId(store, rawTarget) ?? (rawTarget as NodeId))
            : store.document.rootId;
        const maxDepth = Math.max(1, Math.min(8, Math.round(asNumber(args.maxDepth) ?? 4)));
        const tree = serializeNodeTree(store.nodes, targetId, 0, maxDepth);
        if (tree === null) {
          return errResult(
            callId,
            'inspect_node_tree',
            `Node not found: ${targetId}. Available containers: ${listAvailableContainers(store)}.`,
          );
        }
        return okResult(callId, 'inspect_node_tree', `Inspected ${String(tree.name ?? targetId)}`, { tree });
      },
    },
    {
      declaration: {
        name: 'capture_artboard_snapshot',
        category: 'inspect',
        description:
          'Captures a visual image snapshot of an artboard so EcoBot can visually inspect layout alignment, contrast, spacing, and overflow.',
        mutatesDocument: false,
        runningLabelFa: 'در حال دیدن و بازبینی بصری طرح...',
        runningLabelEn: 'Capturing & reviewing visual layout...',
        parameters: {
          type: 'object',
          properties: {
            artboardId: { type: 'string', description: 'Artboard node ID to capture.' },
            maxWidth: { type: 'integer', description: 'Optional max snapshot width in px (default 720).' },
          },
          required: ['artboardId'],
        },
      },
      execute: async ({ store, bridge }, args, callId) => {
        const rawRef = asString(args.artboardId) ?? asString(args.nodeId);
        let artboardId = resolveSceneNodeId(store, rawRef, { preferContainer: true });
        if (artboardId === undefined && rawRef === undefined) {
          const rootChildren = store.nodes[store.document.rootId]?.children ?? [];
          if (rootChildren.length === 1) artboardId = rootChildren[0];
        }
        if (artboardId === undefined || store.nodes[artboardId] === undefined) {
          return errResult(
            callId,
            'capture_artboard_snapshot',
            `Valid artboardId is required. Available containers: ${listAvailableContainers(store)}.`,
          );
        }
        if (bridge.captureArtboardSnapshot === undefined) {
          return errResult(
            callId,
            'capture_artboard_snapshot',
            'Visual snapshot bridge is unavailable in this environment.',
          );
        }
        const maxWidth = asNumber(args.maxWidth);
        const image = await bridge.captureArtboardSnapshot(
          artboardId,
          maxWidth !== undefined ? { maxWidth: Math.max(240, Math.min(1440, Math.round(maxWidth))) } : undefined,
        );
        if (image === null) {
          return errResult(callId, 'capture_artboard_snapshot', `Could not capture snapshot for ${artboardId}.`);
        }
        return {
          callId,
          name: 'capture_artboard_snapshot',
          ok: true,
          summary: `Captured snapshot of ${store.nodes[artboardId]!.name}`,
          data: {
            artboardId,
            width: image.width ?? null,
            height: image.height ?? null,
            mimeType: image.mimeType,
          },
          image,
        };
      },
    },

    // -----------------------------------------------------------------------
    // 2. DESIGN & AUTO LAYOUT
    // -----------------------------------------------------------------------
    {
      declaration: {
        name: 'create_artboard',
        category: 'design',
        description:
          'Creates a top-level artboard frame on the canvas with optional Auto Layout and background fill. Automatically places next to existing artboards if x/y are omitted.',
        mutatesDocument: true,
        runningLabelFa: 'در حال ساخت آرت‌بورد جدید...',
        runningLabelEn: 'Creating artboard...',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Artboard name (e.g. HomeHub, EnergyScreen).' },
            width: { type: 'number', description: 'Width in px (default 1080).' },
            height: { type: 'number', description: 'Height in px (default 1920).' },
            x: { type: 'number', description: 'Optional X coordinate.' },
            y: { type: 'number', description: 'Optional Y coordinate.' },
            fillColor: { type: 'string', description: 'Background hex color (default #0F172A).' },
            layoutMode: { type: 'string', enum: ['none', 'vertical', 'horizontal', 'wrap', 'grid'] },
            itemSpacing: { type: 'number', description: 'Gap between children in px.' },
            padding: { type: 'number', description: 'Uniform padding in px.' },
            gridColumns: { type: 'integer' },
            primaryAxisAlignItems: { type: 'string', enum: ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'] },
            counterAxisAlignItems: { type: 'string', enum: ['start', 'center', 'end', 'stretch'] },
          },
          required: ['name'],
        },
      },
      execute: ({ store }, args, callId) => {
        const name = asString(args.name) ?? 'Artboard';
        const width = Math.max(100, asNumber(args.width) ?? 1080);
        const height = Math.max(100, asNumber(args.height) ?? 1920);
        let x = asNumber(args.x);
        const y = asNumber(args.y) ?? 0;
        if (x === undefined) {
          const root = store.nodes[store.document.rootId];
          let maxRight = -120;
          for (const cid of root?.children ?? []) {
            const child = store.nodes[cid];
            if (child !== undefined) {
              maxRight = Math.max(maxRight, child.position.x + child.size.width);
            }
          }
          x = maxRight < 0 ? 0 : Math.round(maxRight + 120);
        }
        const fills =
          parseSolidFill(args.fillColor ?? args.fill ?? args.backgroundColor ?? '#0F172A', args.fillOpacity) ?? [];
        const layoutMode = asString(args.layoutMode) as LayoutMode | undefined;
        const padding = parsePadding(args.padding);
        const spacing = asNumber(args.itemSpacing ?? args.gap);
        const gridColumns = asNumber(args.gridColumns);
        const primaryAlign = asString(args.primaryAxisAlignItems) as LayoutPrimaryAlign | undefined;
        const counterAlign = asString(args.counterAxisAlignItems) as LayoutCounterAlign | undefined;
        const frame = createFrame({
          name,
          isArtboard: true,
          position: { x, y },
          size: { width, height },
          fills,
          ...(layoutMode !== undefined ? { layoutMode } : {}),
          ...(padding !== undefined ? { padding } : {}),
          ...(spacing !== undefined ? { itemSpacing: spacing } : {}),
          ...(gridColumns !== undefined ? { gridColumns: Math.max(1, Math.min(12, Math.round(gridColumns))) } : {}),
          ...(primaryAlign !== undefined ? { primaryAxisAlignItems: primaryAlign } : {}),
          ...(counterAlign !== undefined ? { counterAxisAlignItems: counterAlign } : {}),
        });
        const added = store.add(frame, store.document.rootId, undefined, `EcoBot: Create ${name}`);
        return okResult(callId, 'create_artboard', `Created artboard "${added.name}" (${width}×${height})`, {
          nodeId: added.id,
          name: added.name,
          x: added.position.x,
          y: added.position.y,
          width: added.size.width,
          height: added.size.height,
        });
      },
    },
    {
      declaration: {
        name: 'create_frame',
        category: 'design',
        description:
          'Creates a frame or Auto Layout container inside a parent artboard or frame.',
        mutatesDocument: true,
        runningLabelFa: 'در حال ساخت فریم و چیدمان...',
        runningLabelEn: 'Drawing frame container...',
        parameters: {
          type: 'object',
          properties: {
            parentId: { type: 'string', description: 'Parent artboard or frame ID (or exact parent name).' },
            name: { type: 'string', description: 'Layer name.' },
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
            fillColor: { type: 'string', description: 'Optional solid fill hex color.' },
            fillOpacity: { type: 'number', description: 'Fill opacity 0..1.' },
            strokeColor: { type: 'string' },
            strokeWidth: { type: 'number' },
            cornerRadius: { type: 'number' },
            layoutMode: { type: 'string', enum: ['none', 'vertical', 'horizontal', 'wrap', 'grid'] },
            itemSpacing: { type: 'number' },
            padding: { type: 'number' },
            gridColumns: { type: 'integer' },
            primaryAxisAlignItems: { type: 'string', enum: ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'] },
            counterAxisAlignItems: { type: 'string', enum: ['start', 'center', 'end', 'stretch'] },
            layoutWidthSizing: { type: 'string', enum: ['fixed', 'hug', 'fill', 'percent'] },
            layoutHeightSizing: { type: 'string', enum: ['fixed', 'hug', 'fill', 'percent'] },
          },
          required: ['parentId', 'name'],
        },
      },
      execute: ({ store }, args, callId) => {
        const parentRes = resolveParentContainerId(store, args);
        if (!parentRes.ok) {
          return errResult(callId, 'create_frame', parentRes.error);
        }
        const parentId = parentRes.parentId;
        const name = asString(args.name) ?? 'Frame';
        const width = Math.max(1, asNumber(args.width) ?? 320);
        const height = Math.max(1, asNumber(args.height) ?? 160);
        const x = asNumber(args.x) ?? 0;
        const y = asNumber(args.y) ?? 0;
        const fills = parseSolidFill(args.fillColor ?? args.fill ?? args.backgroundColor, args.fillOpacity) ?? [];
        const strokes = parseStroke(args.strokeColor, args.strokeWidth) ?? [];
        const cornerRadius = Math.max(0, asNumber(args.cornerRadius ?? args.borderRadius ?? args.radius) ?? 0);
        const layoutMode = asString(args.layoutMode) as LayoutMode | undefined;
        const padding = parsePadding(args.padding);
        const spacing = asNumber(args.itemSpacing ?? args.gap);
        const gridColumns = asNumber(args.gridColumns);
        const primaryAlign = asString(args.primaryAxisAlignItems) as LayoutPrimaryAlign | undefined;
        const counterAlign = asString(args.counterAxisAlignItems) as LayoutCounterAlign | undefined;
        const wSizing = (asString(args.layoutSizingHorizontal) ?? asString(args.layoutWidthSizing)) as LayoutSizing | undefined;
        const hSizing = (asString(args.layoutSizingVertical) ?? asString(args.layoutHeightSizing)) as LayoutSizing | undefined;
        const frame = createFrame({
          name,
          isArtboard: false,
          position: { x, y },
          size: { width, height },
          fills,
          strokes,
          cornerRadius,
          ...(layoutMode !== undefined ? { layoutMode } : {}),
          ...(padding !== undefined ? { padding } : {}),
          ...(spacing !== undefined ? { itemSpacing: spacing } : {}),
          ...(gridColumns !== undefined ? { gridColumns: Math.max(1, Math.min(12, Math.round(gridColumns))) } : {}),
          ...(primaryAlign !== undefined ? { primaryAxisAlignItems: primaryAlign } : {}),
          ...(counterAlign !== undefined ? { counterAxisAlignItems: counterAlign } : {}),
          ...(wSizing !== undefined ? { layoutSizingHorizontal: wSizing } : {}),
          ...(hSizing !== undefined ? { layoutSizingVertical: hSizing } : {}),
        });
        const added = store.add(frame, parentId, undefined, `EcoBot: Create ${name}`);
        return okResult(callId, 'create_frame', `Created frame "${added.name}"`, {
          nodeId: added.id,
          parentId,
          name: added.name,
        });
      },
    },
    {
      declaration: {
        name: 'create_shape',
        category: 'design',
        description: 'Creates a vector shape (`rect`, `ellipse`, or `line`) inside a parent artboard or frame.',
        mutatesDocument: true,
        runningLabelFa: 'در حال کشیدن شکل وکتور...',
        runningLabelEn: 'Drawing shape...',
        parameters: {
          type: 'object',
          properties: {
            parentId: { type: 'string' },
            shape: { type: 'string', enum: ['rect', 'ellipse', 'line'] },
            name: { type: 'string' },
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
            fillColor: { type: 'string' },
            fillOpacity: { type: 'number' },
            strokeColor: { type: 'string' },
            strokeWidth: { type: 'number' },
            cornerRadius: { type: 'number' },
          },
          required: ['parentId', 'shape'],
        },
      },
      execute: ({ store }, args, callId) => {
        const parentRes = resolveParentContainerId(store, args);
        if (!parentRes.ok) {
          return errResult(callId, 'create_shape', parentRes.error);
        }
        const parentId = parentRes.parentId;
        const rawShape = (asString(args.shape) ?? 'rect').toLowerCase();
        const shape =
          rawShape === 'circle' || rawShape === 'oval' || rawShape === 'ellipse'
            ? 'ellipse'
            : rawShape === 'line' || rawShape === 'divider'
              ? 'line'
              : 'rect';
        const name = asString(args.name) ?? (shape === 'ellipse' ? 'Ellipse' : shape === 'line' ? 'Line' : 'Rectangle');
        const x = asNumber(args.x) ?? 0;
        const y = asNumber(args.y) ?? 0;
        const width = Math.max(1, asNumber(args.width) ?? 120);
        const height = Math.max(1, asNumber(args.height) ?? 120);
        const fills = parseSolidFill(args.fillColor ?? args.fill ?? args.backgroundColor, args.fillOpacity);
        const strokes = parseStroke(args.strokeColor, args.strokeWidth);
        const cornerRadius = Math.max(0, asNumber(args.cornerRadius ?? args.borderRadius ?? args.radius) ?? 0);

        let node: SceneNode;
        if (shape === 'ellipse') {
          node = createEllipse({
            name,
            position: { x, y },
            size: { width, height },
            ...(fills !== undefined ? { fills } : {}),
            ...(strokes !== undefined ? { strokes } : {}),
          });
        } else if (shape === 'line') {
          node = createLine({
            name,
            position: { x, y },
            size: { width, height: Math.max(1, asNumber(args.strokeWidth) ?? height) },
            ...(strokes !== undefined ? { strokes } : {}),
          });
        } else {
          node = createRect({
            name,
            position: { x, y },
            size: { width, height },
            cornerRadius,
            ...(fills !== undefined ? { fills } : {}),
            ...(strokes !== undefined ? { strokes } : {}),
          });
        }
        const added = store.add(node, parentId, undefined, `EcoBot: Create ${name}`);
        return okResult(callId, 'create_shape', `Created ${shape} "${added.name}"`, {
          nodeId: added.id,
          parentId,
          name: added.name,
        });
      },
    },
    {
      declaration: {
        name: 'create_text',
        category: 'design',
        description: 'Creates a text layer inside a parent artboard or frame.',
        mutatesDocument: true,
        runningLabelFa: 'در حال افزودن متن...',
        runningLabelEn: 'Adding text layer...',
        parameters: {
          type: 'object',
          properties: {
            parentId: { type: 'string' },
            name: { type: 'string' },
            text: { type: 'string' },
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
            fontSize: { type: 'number' },
            fontWeight: { type: 'number' },
            color: { type: 'string' },
            textAlign: { type: 'string', enum: ['left', 'center', 'right'] },
            fontFamily: { type: 'string' },
          },
          required: ['parentId', 'text'],
        },
      },
      execute: ({ store }, args, callId) => {
        const parentRes = resolveParentContainerId(store, args);
        if (!parentRes.ok) {
          return errResult(callId, 'create_text', parentRes.error);
        }
        const parentId = parentRes.parentId;
        const parentNode = store.nodes[parentId];
        const rawText =
          asRawString(args.text) ??
          asRawString(args.content) ??
          asRawString(args.value) ??
          (typeof args.text === 'number' ? String(args.text) : '');
        const text = rawText;
        const name = asString(args.name) ?? (text.slice(0, 28) || 'Text');
        const fontSize = Math.max(6, asNumber(args.fontSize) ?? 18);
        const fontWeight = Math.max(100, Math.min(900, Math.round(asNumber(args.fontWeight) ?? 500)));
        const color = parseColorHex(args.color ?? args.textColor ?? args.fillColor, '#F8FAFC') ?? '#F8FAFC';
        const rawAlign = asString(args.textAlign);
        const parentCenteredSingleLine =
          !text.includes('\n') &&
          parentNode?.type === 'frame' &&
          parentNode.primaryAxisAlignItems === 'center';
        const textAlign: TextNode['textAlign'] =
          rawAlign === 'center' || rawAlign === 'right' || rawAlign === 'left'
            ? rawAlign
            : parentCenteredSingleLine
              ? 'center'
              : 'left';
        const fontFamily = asString(args.fontFamily);

        let measuredWidth: number | undefined;
        if (typeof document !== 'undefined') {
          const measureCtx = document.createElement('canvas').getContext('2d');
          if (measureCtx !== null && typeof measureCtx.measureText === 'function') {
            measureCtx.font = `${fontWeight} ${fontSize}px ${fontFamily ?? 'Inter, system-ui, -apple-system, sans-serif'}`;
            const textLines = text.split('\n');
            measuredWidth = Math.ceil(
              textLines.reduce((maxW, line) => Math.max(maxW, measureCtx.measureText(line).width), 0),
            );
          }
        }
        const maxLineLen = text.split('\n').reduce((m, l) => Math.max(m, l.length), 0);
        const fallbackWidth = Math.round(Math.max(1, maxLineLen) * fontSize * 0.56 + 4);
        const estimatedWidth = Math.max(
          16,
          measuredWidth !== undefined ? measuredWidth + 4 : fallbackWidth,
        );
        const isCompactParent =
          parentNode?.type === 'frame' &&
          (parentNode.primaryAxisAlignItems === 'center' ||
            (parentNode.size.width > 24 && parentNode.size.width < 180));
        const shouldAutoWidth =
          args.width === undefined && !text.includes('\n') && isCompactParent;
        const maxAutoWidth =
          parentNode !== undefined && parentNode.size.width > 24 && parentNode.size.width < 140
            ? Math.max(24, Math.round(parentNode.size.width - 8))
            : estimatedWidth;
        const width = Math.max(16, asNumber(args.width) ?? Math.min(estimatedWidth, maxAutoWidth));
        const height = Math.max(16, asNumber(args.height) ?? Math.round(fontSize * 1.35));
        const node = createText({
          name,
          text,
          position: { x: asNumber(args.x) ?? 0, y: asNumber(args.y) ?? 0 },
          size: { width, height },
          ...(shouldAutoWidth ? { autoSize: 'auto-width' as const, layoutSizingHorizontal: 'hug' as const } : {}),
          fontSize,
          fontWeight,
          color,
          textAlign,
          ...(fontFamily !== undefined ? { fontFamily } : {}),
        });
        const added = store.add(node, parentId, undefined, `EcoBot: Create text "${name}"`);
        return okResult(callId, 'create_text', `Created text "${added.name}"`, {
          nodeId: added.id,
          parentId,
          text: added.type === 'text' ? added.text : text,
        });
      },
    },
    {
      declaration: {
        name: 'update_node',
        category: 'design',
        description:
          'Updates visual, layout, or typography properties of an existing scene node (position, size, fillColor, stroke, cornerRadius, opacity, visible, text, fontSize, fontWeight, textAlign, fontFamily, color).',
        mutatesDocument: true,
        runningLabelFa: 'در حال ویرایش ویژگی‌های لایه...',
        runningLabelEn: 'Updating layer properties...',
        parameters: {
          type: 'object',
          properties: {
            nodeId: { type: 'string' },
            name: { type: 'string' },
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
            opacity: { type: 'number' },
            visible: { type: 'boolean' },
            cornerRadius: { type: 'number' },
            fillColor: { type: 'string' },
            fillOpacity: { type: 'number' },
            strokeColor: { type: 'string' },
            strokeWidth: { type: 'number' },
            text: { type: 'string' },
            fontSize: { type: 'number' },
            fontWeight: { type: 'number' },
            textAlign: { type: 'string', enum: ['left', 'center', 'right'] },
            fontFamily: { type: 'string' },
            color: { type: 'string' },
          },
          required: ['nodeId'],
        },
      },
      execute: ({ store }, args, callId) => {
        const rawRef = args.nodeId ?? args.id ?? args.targetNodeId;
        const nodeId = resolveSceneNodeId(store, rawRef);
        const existing = nodeId !== undefined ? store.nodes[nodeId] : undefined;
        if (nodeId === undefined || existing === undefined) {
          return errResult(
            callId,
            'update_node',
            `Node not found: ${String(rawRef)}. Available containers: ${listAvailableContainers(store)}.`,
          );
        }
        const patch: Record<string, unknown> = {};
        const name = asString(args.name);
        if (name !== undefined) patch.name = name;
        const x = asNumber(args.x);
        const y = asNumber(args.y);
        if (x !== undefined || y !== undefined) {
          patch.position = { x: x ?? existing.position.x, y: y ?? existing.position.y };
        }
        const width = asNumber(args.width);
        const height = asNumber(args.height);
        if (width !== undefined || height !== undefined) {
          patch.size = {
            width: Math.max(1, width ?? existing.size.width),
            height: Math.max(1, height ?? existing.size.height),
          };
        }
        const opacity = asNumber(args.opacity);
        if (opacity !== undefined) patch.opacity = Math.max(0, Math.min(1, opacity));
        const visible = asBool(args.visible);
        if (visible !== undefined) patch.visible = visible;
        const cornerRadius = asNumber(args.cornerRadius ?? args.borderRadius ?? args.radius);
        if (cornerRadius !== undefined) patch.cornerRadius = Math.max(0, cornerRadius);
        const fills = parseSolidFill(args.fillColor ?? args.fill ?? args.backgroundColor, args.fillOpacity);
        if (fills !== undefined && existing.type !== 'text') patch.fills = fills;
        const strokes = parseStroke(args.strokeColor, args.strokeWidth);
        if (strokes !== undefined) patch.strokes = strokes;
        if (existing.type === 'text') {
          const text = asRawString(args.text);
          if (text !== undefined) patch.text = text;
          const fontSize = asNumber(args.fontSize);
          if (fontSize !== undefined) patch.fontSize = Math.max(6, fontSize);
          const fontWeight = asNumber(args.fontWeight);
          if (fontWeight !== undefined) patch.fontWeight = Math.max(100, Math.min(900, Math.round(fontWeight)));
          const rawAlign = asString(args.textAlign);
          if (rawAlign === 'left' || rawAlign === 'center' || rawAlign === 'right') {
            patch.textAlign = rawAlign;
          }
          const fontFamily = asString(args.fontFamily);
          if (fontFamily !== undefined) patch.fontFamily = fontFamily;
          const color = parseColorHex(args.color ?? args.textColor ?? args.fillColor);
          if (color !== undefined) patch.color = color;
        }
        const updated = store.update(nodeId, patch, `EcoBot: Update ${existing.name}`);
        return okResult(callId, 'update_node', `Updated "${updated.name}"`, { nodeId: updated.id });
      },
    },
    {
      declaration: {
        name: 'configure_auto_layout',
        category: 'design',
        description:
          'Configures Auto Layout on a frame (`vertical`, `horizontal`, `wrap`, `grid`, or `none`) or child sizing (`fixed`, `hug`, `fill`, `percent`).',
        mutatesDocument: true,
        runningLabelFa: 'در حال تنظیم Auto Layout...',
        runningLabelEn: 'Configuring Auto Layout...',
        parameters: {
          type: 'object',
          properties: {
            nodeId: { type: 'string' },
            layoutMode: { type: 'string', enum: ['none', 'vertical', 'horizontal', 'wrap', 'grid'] },
            itemSpacing: { type: 'number' },
            counterAxisSpacing: { type: 'number' },
            padding: { type: 'number' },
            gridColumns: { type: 'integer' },
            primaryAxisAlignItems: { type: 'string', enum: ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'] },
            counterAxisAlignItems: { type: 'string', enum: ['start', 'center', 'end', 'stretch'] },
            layoutWidthSizing: { type: 'string', enum: ['fixed', 'hug', 'fill', 'percent'] },
            layoutHeightSizing: { type: 'string', enum: ['fixed', 'hug', 'fill', 'percent'] },
            layoutWidthPercent: { type: 'number' },
            layoutHeightPercent: { type: 'number' },
            gridColumnSpan: { type: 'integer' },
            gridRowSpan: { type: 'integer' },
          },
          required: ['nodeId'],
        },
      },
      execute: ({ store }, args, callId) => {
        const rawRef = args.nodeId ?? args.id ?? args.frameId;
        const nodeId = resolveSceneNodeId(store, rawRef);
        const existing = nodeId !== undefined ? store.nodes[nodeId] : undefined;
        if (nodeId === undefined || existing === undefined) {
          return errResult(
            callId,
            'configure_auto_layout',
            `Node not found: ${String(rawRef)}. Available containers: ${listAvailableContainers(store)}.`,
          );
        }
        const patch: Record<string, unknown> = {};
        if (existing.type === 'frame') {
          const layoutMode = asString(args.layoutMode) as LayoutMode | undefined;
          if (layoutMode !== undefined) patch.layoutMode = layoutMode;
          const itemSpacing = asNumber(args.itemSpacing ?? args.gap);
          if (itemSpacing !== undefined) patch.itemSpacing = itemSpacing;
          const counterAxisSpacing = asNumber(args.counterAxisSpacing);
          if (counterAxisSpacing !== undefined) patch.counterAxisSpacing = counterAxisSpacing;
          const padding = parsePadding(args.padding);
          if (padding !== undefined) patch.padding = padding;
          const gridColumns = asNumber(args.gridColumns);
          if (gridColumns !== undefined) patch.gridColumns = Math.max(1, Math.min(12, Math.round(gridColumns)));
          const primaryAlign = asString(args.primaryAxisAlignItems) as LayoutPrimaryAlign | undefined;
          if (primaryAlign !== undefined) patch.primaryAxisAlignItems = primaryAlign;
          const counterAlign = asString(args.counterAxisAlignItems) as LayoutCounterAlign | undefined;
          if (counterAlign !== undefined) patch.counterAxisAlignItems = counterAlign;
        }
        const wSizing = (asString(args.layoutSizingHorizontal) ?? asString(args.layoutWidthSizing)) as LayoutSizing | undefined;
        if (wSizing !== undefined) patch.layoutSizingHorizontal = wSizing;
        const hSizing = (asString(args.layoutSizingVertical) ?? asString(args.layoutHeightSizing)) as LayoutSizing | undefined;
        if (hSizing !== undefined) patch.layoutSizingVertical = hSizing;
        const wPct = asNumber(args.layoutWidthPercent);
        if (wPct !== undefined) patch.layoutWidthPercent = Math.max(1, Math.min(100, wPct));
        const hPct = asNumber(args.layoutHeightPercent);
        if (hPct !== undefined) patch.layoutHeightPercent = Math.max(1, Math.min(100, hPct));
        const colSpan = asNumber(args.gridColumnSpan);
        if (colSpan !== undefined) patch.gridColumnSpan = Math.max(1, Math.min(12, Math.round(colSpan)));
        const rowSpan = asNumber(args.gridRowSpan);
        if (rowSpan !== undefined) patch.gridRowSpan = Math.max(1, Math.min(12, Math.round(rowSpan)));

        store.update(nodeId, patch, `EcoBot: Configure Auto Layout on ${existing.name}`);
        return okResult(callId, 'configure_auto_layout', `Updated Auto Layout on "${existing.name}"`, { nodeId });
      },
    },
    {
      declaration: {
        name: 'reparent_or_reorder_node',
        category: 'design',
        description: 'Moves a node to another parent frame or reorders it at a specific child index.',
        mutatesDocument: true,
        runningLabelFa: 'در حال مرتب‌سازی سلسله‌مراتب لایه...',
        runningLabelEn: 'Reordering layer hierarchy...',
        parameters: {
          type: 'object',
          properties: {
            nodeId: { type: 'string' },
            newParentId: { type: 'string' },
            index: { type: 'integer' },
          },
          required: ['nodeId'],
        },
      },
      execute: ({ store }, args, callId) => {
        const nodeId = resolveSceneNodeId(store, args.nodeId ?? args.id);
        const node = nodeId !== undefined ? store.nodes[nodeId] : undefined;
        if (nodeId === undefined || node === undefined) {
          return errResult(callId, 'reparent_or_reorder_node', `Node not found: ${String(args.nodeId)}`);
        }
        const rawNewParent = asString(args.newParentId) ?? asString(args.parentId);
        const newParentId =
          rawNewParent !== undefined
            ? resolveSceneNodeId(store, rawNewParent, { preferContainer: true })
            : undefined;
        const index = asNumber(args.index);
        if (rawNewParent !== undefined) {
          if (newParentId === undefined || !isContainerNode(store, newParentId)) {
            return errResult(
              callId,
              'reparent_or_reorder_node',
              `Parent container not found: ${rawNewParent}. Available containers: ${listAvailableContainers(store)}.`,
            );
          }
          if (newParentId !== node.parent) {
            store.move(nodeId, newParentId, index !== undefined ? Math.max(0, Math.round(index)) : undefined, `EcoBot: Move ${node.name}`);
          } else if (index !== undefined) {
            store.reorder(nodeId, Math.max(0, Math.round(index)), `EcoBot: Reorder ${node.name}`);
          }
        } else if (index !== undefined) {
          store.reorder(nodeId, Math.max(0, Math.round(index)), `EcoBot: Reorder ${node.name}`);
        }
        return okResult(callId, 'reparent_or_reorder_node', `Updated placement of "${node.name}"`, { nodeId });
      },
    },
    {
      declaration: {
        name: 'delete_node',
        category: 'design',
        description: 'Deletes a scene node and its descendants from the document.',
        mutatesDocument: true,
        runningLabelFa: 'در حال حذف لایه...',
        runningLabelEn: 'Deleting layer...',
        parameters: {
          type: 'object',
          properties: {
            nodeId: { type: 'string' },
          },
          required: ['nodeId'],
        },
      },
      isDestructive: ({ store }, args) => {
        const nodeId = resolveSceneNodeId(store, args.nodeId ?? args.id);
        if (nodeId === undefined) return null;
        const node = store.nodes[nodeId];
        if (node === undefined) return null;
        if (node.parent === store.document.rootId) {
          return `Delete entire artboard "${node.name}"`;
        }
        const desc = descendantsOf(store.nodes, nodeId, false);
        if (desc.length >= 5) {
          return `Delete "${node.name}" and ${desc.length} nested layers`;
        }
        return null;
      },
      execute: ({ store }, args, callId) => {
        const nodeId = resolveSceneNodeId(store, args.nodeId ?? args.id);
        const node = nodeId !== undefined ? store.nodes[nodeId] : undefined;
        if (nodeId === undefined || node === undefined || nodeId === store.document.rootId) {
          return errResult(callId, 'delete_node', `Cannot delete node: ${String(args.nodeId)}`);
        }
        store.remove(nodeId, `EcoBot: Delete ${node.name}`);
        return okResult(callId, 'delete_node', `Deleted "${node.name}"`, { nodeId });
      },
    },
    {
      declaration: {
        name: 'upsert_variable',
        category: 'design',
        description: 'Creates a new Design Token / Variable or updates an existing one by variableId or matching name.',
        mutatesDocument: true,
        runningLabelFa: 'در حال تنظیم متغیر طراحی...',
        runningLabelEn: 'Updating design variable...',
        parameters: {
          type: 'object',
          properties: {
            variableId: { type: 'string', description: 'Optional existing variable ID to update.' },
            name: { type: 'string' },
            type: { type: 'string', enum: ['color', 'number', 'string', 'boolean'] },
            value: { type: 'string', description: 'Value (string/hex, numeric string, or true/false).' },
          },
          required: ['name', 'type', 'value'],
        },
      },
      execute: ({ store }, args, callId) => {
        const name = asString(args.name);
        const rawType = asString(args.type);
        const VALID_VAR_TYPES: readonly VariableType[] = ['color', 'number', 'string', 'boolean'];
        if (name === undefined || rawType === undefined) {
          return errResult(callId, 'upsert_variable', 'name and type are required.');
        }
        if (name === '__proto__' || name === 'constructor' || name === 'prototype') {
          return errResult(callId, 'upsert_variable', `Reserved variable name is not allowed: "${name}".`);
        }
        if (!VALID_VAR_TYPES.includes(rawType as VariableType)) {
          return errResult(
            callId,
            'upsert_variable',
            `Unsupported variable type: "${rawType}". Valid types: ${VALID_VAR_TYPES.join(', ')}.`,
          );
        }
        const type = rawType as VariableType;
        let coerced: string | number | boolean;
        if (type === 'number') {
          const n = asNumber(args.value);
          if (n === undefined) return errResult(callId, 'upsert_variable', 'Invalid numeric variable value.');
          coerced = n;
        } else if (type === 'boolean') {
          coerced = asBool(args.value) ?? String(args.value) === 'true';
        } else if (type === 'color') {
          coerced = parseColorHex(args.value, String(args.value ?? '#000000')) ?? '#000000';
        } else {
          coerced = String(args.value ?? '');
        }
        const existingId = resolveVariableId(store, args.variableId) ?? resolveVariableId(store, name);
        if (existingId !== undefined && store.getVariable(existingId) !== undefined) {
          const updated = store.updateVariable(existingId, { name, type, value: coerced }, `EcoBot: Update variable ${name}`);
          return okResult(callId, 'upsert_variable', `Updated variable "${updated.name}"`, { variableId: updated.id });
        }
        const created = store.createVariable({ name, type, value: coerced }, `EcoBot: Create variable ${name}`);
        return okResult(callId, 'upsert_variable', `Created variable "${created.name}"`, { variableId: created.id });
      },
    },
    {
      declaration: {
        name: 'undo_last_action',
        category: 'design',
        description:
          'Undoes the last 1..20 committed canvas, EcoMotion, or EcoFlow actions safely so EcoBot can step back from a mistake without wiping earlier progress.',
        mutatesDocument: true,
        manageHistory: true,
        runningLabelFa: 'در حال بازگردانی آخرین تغییر...',
        runningLabelEn: 'Undoing previous action...',
        parameters: {
          type: 'object',
          properties: {
            steps: { type: 'integer', description: 'Number of committed steps to undo (1–20, default 1).' },
          },
        },
      },
      execute: ({ store }, args, callId) => {
        const requested = Math.max(1, Math.min(20, Math.round(asNumber(args.steps) ?? 1)));
        let undoneSteps = 0;
        for (let i = 0; i < requested; i += 1) {
          if (!store.undo()) break;
          undoneSteps += 1;
        }
        if (undoneSteps === 0) {
          return errResult(callId, 'undo_last_action', 'Nothing to undo in history.');
        }
        const root = store.nodes[store.document.rootId];
        return okResult(
          callId,
          'undo_last_action',
          `Undid ${undoneSteps} ${undoneSteps === 1 ? 'action' : 'actions'}`,
          {
            undoneSteps,
            canUndo: store.canUndo,
            canRedo: store.canRedo,
            artboardCount: root?.children.length ?? 0,
          },
        );
      },
    },
    {
      declaration: {
        name: 'redo_action',
        category: 'design',
        description: 'Redoes the last 1..20 undone canvas, EcoMotion, or EcoFlow actions.',
        mutatesDocument: true,
        manageHistory: true,
        runningLabelFa: 'در حال اعمال مجدد تغییر...',
        runningLabelEn: 'Redoing action...',
        parameters: {
          type: 'object',
          properties: {
            steps: { type: 'integer', description: 'Number of steps to redo (1–20, default 1).' },
          },
        },
      },
      execute: ({ store }, args, callId) => {
        const requested = Math.max(1, Math.min(20, Math.round(asNumber(args.steps) ?? 1)));
        let redoneSteps = 0;
        for (let i = 0; i < requested; i += 1) {
          if (!store.redo()) break;
          redoneSteps += 1;
        }
        if (redoneSteps === 0) {
          return errResult(callId, 'redo_action', 'Nothing to redo in history.');
        }
        return okResult(
          callId,
          'redo_action',
          `Redid ${redoneSteps} ${redoneSteps === 1 ? 'action' : 'actions'}`,
          {
            redoneSteps,
            canUndo: store.canUndo,
            canRedo: store.canRedo,
          },
        );
      },
    },

    // -----------------------------------------------------------------------
    // 3. ECOMOTION
    // -----------------------------------------------------------------------
    {
      declaration: {
        name: 'create_motion_clip',
        category: 'motion',
        description:
          'Creates or configures an EcoMotion animation clip on an artboard or layer (trigger: auto/click/hover/press, mode: once/loop/ping-pong/toggle).',
        mutatesDocument: true,
        runningLabelFa: 'در حال ساخت کلیپ EcoMotion...',
        runningLabelEn: 'Creating EcoMotion clip...',
        parameters: {
          type: 'object',
          properties: {
            ownerNodeId: { type: 'string', description: 'Artboard or layer ID owning the timeline.' },
            name: { type: 'string', description: 'Clip name (e.g. PurifierSpin).' },
            trigger: { type: 'string', enum: ['auto', 'click', 'hover', 'press'] },
            mode: { type: 'string', enum: ['toggle', 'once', 'loop', 'ping-pong'] },
            durationMs: { type: 'number', description: 'Clip duration in ms (default 1000).' },
          },
          required: ['ownerNodeId', 'name'],
        },
      },
      execute: ({ store }, args, callId) => {
        const rawOwner = args.ownerNodeId ?? args.artboardId ?? args.nodeId;
        const ownerId = resolveSceneNodeId(store, rawOwner, { preferContainer: true });
        const owner = ownerId !== undefined ? store.nodes[ownerId] : undefined;
        if (ownerId === undefined || owner === undefined) {
          return errResult(
            callId,
            'create_motion_clip',
            `Owner node not found: ${String(rawOwner)}. Available containers: ${listAvailableContainers(store)}.`,
          );
        }
        const name = asString(args.name) ?? 'Clip';
        const trigger = (asString(args.trigger) as MotionTrigger | undefined) ?? 'auto';
        const mode = (asString(args.mode) as MotionPlaybackMode | undefined) ?? (trigger === 'auto' ? 'loop' : 'toggle');
        const durationMs = Math.max(100, Math.min(10_000, Math.round(asNumber(args.durationMs) ?? 1000)));
        if (owner.motion === undefined) {
          store.createChannelMotionTimeline(ownerId);
        }
        const clip = store.addMotionClip(ownerId, {
          name,
          trigger,
          mode,
          durationMs,
          channelOnly: true,
        });
        return okResult(callId, 'create_motion_clip', `Created EcoMotion clip "${clip.name}" (${trigger} · ${mode})`, {
          ownerNodeId: ownerId,
          clipId: clip.id,
          name: clip.name,
        });
      },
    },
    {
      declaration: {
        name: 'apply_motion_preset',
        category: 'motion',
        description:
          'Applies a built-in EcoMotion preset block (`fade-in`, `fade-out`, `slide-up`, `slide-right`, `pop-in`, `bounce`, `spin-360`, `pulse-glow`, `auto-type`) to a target layer inside an owner clip.',
        mutatesDocument: true,
        runningLabelFa: 'در حال اعمال انیمیشن روی لایه...',
        runningLabelEn: 'Applying EcoMotion preset...',
        parameters: {
          type: 'object',
          properties: {
            ownerNodeId: { type: 'string', description: 'Artboard or timeline owner ID.' },
            targetNodeId: { type: 'string', description: 'Animated target layer ID.' },
            clipId: { type: 'string', description: 'Optional clip ID (defaults to active clip).' },
            presetId: { type: 'string', enum: [...MOTION_PRESET_IDS] },
            startMs: { type: 'number', description: 'Start time in ms (default 0).' },
            endMs: { type: 'number', description: 'End time in ms (default 1000).' },
            easing: { type: 'string', enum: ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'spring'] },
            degrees: { type: 'number' },
            distance: { type: 'number' },
            scale: { type: 'number' },
            glowColor: { type: 'string' },
          },
          required: ['ownerNodeId', 'targetNodeId', 'presetId'],
        },
      },
      execute: ({ store }, args, callId) => {
        const rawOwner = args.ownerNodeId ?? args.artboardId;
        const rawTarget = args.targetNodeId ?? args.nodeId;
        const ownerId = resolveSceneNodeId(store, rawOwner, { preferContainer: true });
        const targetId = resolveSceneNodeId(store, rawTarget);
        const presetId = asString(args.presetId) as MotionPresetId | undefined;
        if (ownerId === undefined || store.nodes[ownerId] === undefined) {
          return errResult(
            callId,
            'apply_motion_preset',
            `Owner node not found: ${String(rawOwner)}. Available containers: ${listAvailableContainers(store)}.`,
          );
        }
        if (targetId === undefined || store.nodes[targetId] === undefined) {
          return errResult(callId, 'apply_motion_preset', `Target node not found: ${String(rawTarget)}`);
        }
        if (presetId === undefined || !MOTION_PRESET_IDS.includes(presetId)) {
          return errResult(
            callId,
            'apply_motion_preset',
            `Invalid presetId: ${String(args.presetId)}. Valid presets: ${MOTION_PRESET_IDS.join(', ')}.`,
          );
        }
        if (store.nodes[ownerId]!.motion === undefined) {
          store.createChannelMotionTimeline(ownerId);
        }
        const resolvedClipId = resolveMotionClipId(store.nodes[ownerId]!, args.clipId);
        const startMs = Math.max(0, Math.round(asNumber(args.startMs) ?? 0));
        const endMs = Math.max(startMs + 50, Math.round(asNumber(args.endMs) ?? startMs + 1000));
        const easing = (asString(args.easing) as PrototypeEasing | undefined) ?? (presetId === 'spin-360' ? 'linear' : 'ease-out');
        const glowHex = parseColorHex(args.glowColor);
        const params: MotionPresetParams = {
          ...(asNumber(args.degrees) !== undefined ? { degrees: asNumber(args.degrees) } : {}),
          ...(asNumber(args.distance) !== undefined ? { distance: asNumber(args.distance) } : {}),
          ...(asNumber(args.scale) !== undefined ? { scale: asNumber(args.scale) } : {}),
          ...(glowHex !== undefined ? { glowColor: glowHex } : {}),
        };
        const block: MotionPresetBlock = {
          id: createId('mpb'),
          nodeId: targetId,
          presetId,
          startMs,
          endMs,
          easing,
          ...(Object.keys(params).length > 0 ? { params } : {}),
        };
        store.upsertMotionPresetBlock(ownerId, block, resolvedClipId, 'forward', {
          extendClipDuration: true,
        });
        return okResult(callId, 'apply_motion_preset', `Applied ${presetId} to "${store.nodes[targetId]!.name}"`, {
          blockId: block.id,
          ownerNodeId: ownerId,
          targetNodeId: targetId,
          presetId,
        });
      },
    },
    {
      declaration: {
        name: 'register_motion_asset',
        category: 'motion',
        description: 'Publishes an EcoMotion clip into the Motion Assets library so EcoFlow can trigger it.',
        mutatesDocument: true,
        runningLabelFa: 'در حال ثبت Motion Asset...',
        runningLabelEn: 'Registering Motion Asset...',
        parameters: {
          type: 'object',
          properties: {
            sourceNodeId: { type: 'string' },
            clipId: { type: 'string' },
            name: { type: 'string' },
          },
          required: ['sourceNodeId'],
        },
      },
      execute: ({ store }, args, callId) => {
        const rawSource = args.sourceNodeId ?? args.ownerNodeId ?? args.artboardId ?? args.nodeId;
        const sourceId = resolveSceneNodeId(store, rawSource, { preferContainer: true });
        const sourceNode = sourceId !== undefined ? store.nodes[sourceId] : undefined;
        if (sourceId === undefined || sourceNode === undefined) {
          return errResult(callId, 'register_motion_asset', `Source node not found: ${String(rawSource)}`);
        }
        const resolvedClipId = resolveMotionClipId(sourceNode, args.clipId);
        const asset = store.addOrUpdateMotionAsset(sourceId, resolvedClipId, asString(args.name));
        if (asset === null) {
          return errResult(
            callId,
            'register_motion_asset',
            'No motion clip found on sourceNodeId. Call create_motion_clip or apply_motion_preset first.',
          );
        }
        return okResult(callId, 'register_motion_asset', `Registered Motion Asset "${asset.name}"`, {
          assetId: asset.id,
          name: asset.name,
          clipId: asset.clipId,
        });
      },
    },

    // -----------------------------------------------------------------------
    // 4. ECOFLOW
    // -----------------------------------------------------------------------
    {
      declaration: {
        name: 'list_ecoflow_graph',
        category: 'ecoflow',
        description:
          'Lists all EcoFlow nodes (with their configs and exact input/output port IDs and types) and all connected edges.',
        mutatesDocument: false,
        runningLabelFa: 'در حال خواندن گراف EcoFlow...',
        runningLabelEn: 'Reading EcoFlow graph...',
        parameters: { type: 'object', properties: {} },
      },
      execute: ({ store }, _args, callId) => {
        const graph = store.document.ecoFlow ?? createEmptyEcoFlowGraph();
        const nodes = graph.nodes.map((n) => serializeEcoFlowNodeInfo(n));
        const edges = graph.edges.map((e) => ({
          id: e.id,
          fromNodeId: e.fromNodeId,
          fromPort: e.fromPort,
          toNodeId: e.toNodeId,
          toPort: e.toPort,
        }));
        const groups = (graph.groups ?? []).map((g) => ({
          id: g.id,
          title: g.title,
          color: g.color,
          x: g.x,
          y: g.y,
          width: g.width,
          height: g.height,
        }));
        const audit = auditEcoFlowGraph(graph);
        const issueNote = audit.issues.length > 0 ? ` — WARNING: ${audit.issues.join(' ')}` : '';
        return okResult(
          callId,
          'list_ecoflow_graph',
          `Graph has ${nodes.length} node(s), ${edges.length} edge(s), ${groups.length} group(s)${issueNote}`,
          {
            nodes,
            edges,
            groups,
            graphAudit: audit,
          },
        );
      },
    },
    {
      declaration: {
        name: 'add_ecoflow_node',
        category: 'ecoflow',
        description:
          'Adds a new node to the EcoFlow graph with automatic category-column non-overlapping positioning and typed config. Remember to wire every logic node with `connect_ecoflow_ports` using exact port IDs returned in `inputs`/`outputs`.',
        mutatesDocument: true,
        runningLabelFa: 'در حال افزودن نود EcoFlow...',
        runningLabelEn: 'Adding EcoFlow node...',
        parameters: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: [...VALID_ECOFLOW_KINDS] },
            label: { type: 'string' },
            x: { type: 'number' },
            y: { type: 'number' },
            config: ECOFLOW_CONFIG_SCHEMA,
          },
          required: ['kind'],
        },
      },
      execute: ({ store }, args, callId) => {
        const kind = asString(args.kind) as EcoFlowNodeKind | undefined;
        if (kind === undefined || !(kind in ECOFLOW_NODE_REGISTRY)) {
          return errResult(
            callId,
            'add_ecoflow_node',
            `Unsupported EcoFlow node kind: ${String(args.kind)}. Valid kinds: ${VALID_ECOFLOW_KINDS.join(', ')}.`,
          );
        }
        const existingNodes = store.document.ecoFlow?.nodes ?? [];
        const config = normalizeEcoFlowConfig(store, kind, asRecord(args.config), args);
        if (kind === 'http-fetch' && config !== undefined && typeof config.url === 'string' && config.url.trim().length > 0) {
          if (!isSafeEcoFlowFetchUrl(config.url)) {
            return errResult(
              callId,
              'add_ecoflow_node',
              `Blocked unsafe HTTP/Fetch URL: "${config.url}". Only public http(s) or relative /api paths are allowed.`,
            );
          }
        }
        const desiredX = asNumber(args.x) ?? getDefaultColumnXForKind(kind);
        const desiredY = asNumber(args.y) ?? 80;
        const pos = findNonOverlappingNodeRectPosition(
          existingNodes,
          kind,
          desiredX,
          desiredY,
          config ?? {},
        );
        const added = store.addEcoFlowNode(kind, pos.x, pos.y, config, asString(args.label));
        const ports = serializeEcoFlowPorts(added.kind);
        return okResult(callId, 'add_ecoflow_node', `Added EcoFlow ${kind} (${added.id})`, {
          nodeId: added.id,
          kind: added.kind,
          x: added.x,
          y: added.y,
          config: added.config,
          inputs: ports.inputs,
          outputs: ports.outputs,
        });
      },
    },
    {
      declaration: {
        name: 'update_ecoflow_node',
        category: 'ecoflow',
        description: 'Updates configuration, label, or coordinates of an existing EcoFlow node.',
        mutatesDocument: true,
        runningLabelFa: 'در حال تنظیم نود EcoFlow...',
        runningLabelEn: 'Updating EcoFlow node...',
        parameters: {
          type: 'object',
          properties: {
            nodeId: { type: 'string' },
            label: { type: 'string' },
            x: { type: 'number' },
            y: { type: 'number' },
            config: ECOFLOW_CONFIG_SCHEMA,
          },
          required: ['nodeId'],
        },
      },
      execute: ({ store }, args, callId) => {
        const nodeId = resolveEcoFlowNodeId(store, args.nodeId ?? args.id);
        if (nodeId === undefined) {
          const available =
            (store.document.ecoFlow?.nodes ?? []).map((n) => `${n.id} (${n.kind})`).join(', ') || 'none';
          return errResult(
            callId,
            'update_ecoflow_node',
            `EcoFlow node not found: ${String(args.nodeId)}. Available EcoFlow nodes: ${available}.`,
          );
        }
        const existing = store.document.ecoFlow?.nodes.find((n) => n.id === nodeId);
        if (existing === undefined) {
          return errResult(callId, 'update_ecoflow_node', `EcoFlow node not found: ${nodeId}`);
        }
        const config = normalizeEcoFlowConfig(store, existing.kind, asRecord(args.config), args);
        if (
          existing.kind === 'http-fetch' &&
          config !== undefined &&
          typeof config.url === 'string' &&
          config.url.trim().length > 0 &&
          !isSafeEcoFlowFetchUrl(config.url)
        ) {
          return errResult(
            callId,
            'update_ecoflow_node',
            `Blocked unsafe HTTP/Fetch URL: "${config.url}". Only public http(s) or relative /api paths are allowed.`,
          );
        }
        const x = asNumber(args.x);
        const y = asNumber(args.y);
        const label = asString(args.label);
        const updated = store.updateEcoFlowNode(nodeId, {
          ...(x !== undefined ? { x } : {}),
          ...(y !== undefined ? { y } : {}),
          ...(label !== undefined ? { label } : {}),
          ...(config !== undefined ? { config } : {}),
        });
        if (!updated) return errResult(callId, 'update_ecoflow_node', `EcoFlow node not found: ${nodeId}`);
        const fresh = store.document.ecoFlow?.nodes.find((n) => n.id === nodeId);
        const ports = serializeEcoFlowPorts(existing.kind);
        return okResult(callId, 'update_ecoflow_node', `Updated EcoFlow node ${nodeId}`, {
          nodeId,
          kind: existing.kind,
          config: fresh?.config ?? existing.config,
          inputs: ports.inputs,
          outputs: ports.outputs,
        });
      },
    },
    {
      declaration: {
        name: 'connect_ecoflow_ports',
        category: 'ecoflow',
        description:
          'Connects an output port on `fromNodeId` to an input port on `toNodeId` with full type-safety validation. Use exact port IDs returned in `outputs` and `inputs` of each node.',
        mutatesDocument: true,
        runningLabelFa: 'در حال سیم‌کشی نودهای EcoFlow...',
        runningLabelEn: 'Wiring EcoFlow nodes...',
        parameters: {
          type: 'object',
          properties: {
            fromNodeId: { type: 'string', description: 'Source EcoFlow node ID (provides output port).' },
            fromPort: { type: 'string', description: 'Output port ID on fromNodeId (e.g. trigger, onA, onB, onChange, tick, done).' },
            toNodeId: { type: 'string', description: 'Target EcoFlow node ID (provides input port).' },
            toPort: { type: 'string', description: 'Input port ID on toNodeId (e.g. toggle, run, inc, start, stop, value, show).' },
          },
          required: ['fromNodeId', 'fromPort', 'toNodeId', 'toPort'],
        },
      },
      execute: ({ store }, args, callId) => {
        const rawFromNode = asString(args.fromNodeId);
        const rawFromPort = asString(args.fromPort);
        const rawToNode = asString(args.toNodeId);
        const rawToPort = asString(args.toPort);
        if (!rawFromNode || !rawFromPort || !rawToNode || !rawToPort) {
          return errResult(callId, 'connect_ecoflow_ports', 'fromNodeId, fromPort, toNodeId, and toPort are required.');
        }
        const graph = store.document.ecoFlow;
        if (graph === undefined) {
          return errResult(callId, 'connect_ecoflow_ports', 'EcoFlow graph is empty.');
        }
        const fromNodeId = resolveEcoFlowNodeId(store, rawFromNode);
        const toNodeId = resolveEcoFlowNodeId(store, rawToNode);
        const fromNode = fromNodeId !== undefined ? graph.nodes.find((n) => n.id === fromNodeId) : undefined;
        const toNode = toNodeId !== undefined ? graph.nodes.find((n) => n.id === toNodeId) : undefined;
        if (fromNode === undefined || toNode === undefined || fromNodeId === undefined || toNodeId === undefined) {
          const available = graph.nodes.map((n) => `${n.id} ("${n.label ?? n.kind}", ${n.kind})`).join(', ') || 'none';
          return errResult(
            callId,
            'connect_ecoflow_ports',
            `Node not found (from="${rawFromNode}", to="${rawToNode}"). Available EcoFlow nodes: ${available}.`,
          );
        }

        const resolvedFromPort = resolveEcoFlowPortId(fromNode.kind, rawFromPort, 'out');
        const resolvedToPort = resolveEcoFlowPortId(toNode.kind, rawToPort, 'in');

        const validation = validateEcoFlowEdge(
          graph,
          fromNodeId,
          resolvedFromPort,
          toNodeId,
          resolvedToPort,
        );
        if (!validation.valid) {
          const fromPorts = formatPortListForError(fromNode.kind, 'out');
          const toPorts = formatPortListForError(toNode.kind, 'in');
          return errResult(
            callId,
            'connect_ecoflow_ports',
            `${validation.reason ?? 'Invalid EcoFlow connection.'} Valid outputs on ${fromNode.id} (${fromNode.kind}): [${fromPorts}]. Valid inputs on ${toNode.id} (${toNode.kind}): [${toPorts}].`,
          );
        }
        const edge = store.connectEcoFlow(fromNodeId, resolvedFromPort, toNodeId, resolvedToPort);
        if (edge === null) {
          return errResult(callId, 'connect_ecoflow_ports', 'Could not create EcoFlow wire.');
        }
        return okResult(
          callId,
          'connect_ecoflow_ports',
          `Connected ${fromNodeId}.${resolvedFromPort} → ${toNodeId}.${resolvedToPort}`,
          {
            edgeId: edge.id,
            fromNodeId,
            fromPort: resolvedFromPort,
            toNodeId,
            toPort: resolvedToPort,
          },
        );
      },
    },
    {
      declaration: {
        name: 'arrange_ecoflow_graph',
        category: 'ecoflow',
        description:
          'Automatically arranges all EcoFlow nodes into a clean left-to-right non-overlapping layout. Set `autoGroup: true` to also categorize and wrap nodes into labeled visual groups (Triggers & Events, Logic & State, Actions & Visuals, Live Preview).',
        mutatesDocument: true,
        runningLabelFa: 'در حال مرتب‌سازی و چیدمان نودهای EcoFlow...',
        runningLabelEn: 'Arranging EcoFlow graph...',
        parameters: {
          type: 'object',
          properties: {
            autoGroup: {
              type: 'boolean',
              description: 'When true, clusters nodes by role into labeled visual backdrop groups.',
            },
          },
        },
      },
      execute: ({ store }, args, callId) => {
        const autoGroup = asBool(args.autoGroup) ?? false;
        const arranged = store.arrangeEcoFlowGraph({ autoGroup });
        const audit = auditEcoFlowGraph(arranged);
        return okResult(
          callId,
          'arrange_ecoflow_graph',
          `Arranged ${arranged.nodes.length} EcoFlow node(s)${autoGroup ? ` into ${arranged.groups?.length ?? 0} group(s)` : ''}`,
          {
            nodeCount: arranged.nodes.length,
            groupCount: arranged.groups?.length ?? 0,
            overlappingPairCount: audit.overlappingPairCount,
            unwiredCount: audit.unwiredCount,
          },
        );
      },
    },
    {
      declaration: {
        name: 'group_ecoflow_nodes',
        category: 'ecoflow',
        description:
          'Creates a labeled, color-coded visual backdrop group around the specified EcoFlow node IDs so complex graphs stay cleanly organized.',
        mutatesDocument: true,
        runningLabelFa: 'در حال گروه‌بندی نودهای EcoFlow...',
        runningLabelEn: 'Grouping EcoFlow nodes...',
        parameters: {
          type: 'object',
          properties: {
            nodeIds: {
              type: 'array',
              items: { type: 'string' },
              description: 'EcoFlow node IDs to wrap inside the group frame.',
            },
            title: { type: 'string', description: 'Visible header label for the group.' },
            color: {
              type: 'string',
              enum: [...ECOFLOW_GROUP_COLORS],
              description: 'Accent tint for the group frame.',
            },
          },
          required: ['nodeIds', 'title'],
        },
      },
      execute: ({ store }, args, callId) => {
        const rawIds = asStringArray(args.nodeIds) ?? [];
        const nodeIds = rawIds
          .map((ref) => resolveEcoFlowNodeId(store, ref))
          .filter((id): id is string => id !== undefined);
        const title = asString(args.title) ?? 'Group';
        const rawColor = asString(args.color) as EcoFlowGroupColor | undefined;
        const color: EcoFlowGroupColor =
          rawColor !== undefined && (ECOFLOW_GROUP_COLORS as readonly string[]).includes(rawColor)
            ? rawColor
            : 'violet';
        if (nodeIds.length === 0) {
          return errResult(callId, 'group_ecoflow_nodes', 'nodeIds must contain at least one valid EcoFlow node ID or label.');
        }
        const group = store.groupEcoFlowNodes(nodeIds, title, color);
        if (group === null) {
          return errResult(callId, 'group_ecoflow_nodes', 'None of the specified nodeIds exist in the EcoFlow graph.');
        }
        return okResult(
          callId,
          'group_ecoflow_nodes',
          `Grouped ${nodeIds.length} node(s) into "${group.title}"`,
          {
            groupId: group.id,
            title: group.title,
            color: group.color,
            bounds: { x: group.x, y: group.y, width: group.width, height: group.height },
          },
        );
      },
    },
    {
      declaration: {
        name: 'remove_ecoflow_nodes',
        category: 'ecoflow',
        description: 'Removes one or more EcoFlow nodes and any attached wires.',
        mutatesDocument: true,
        runningLabelFa: 'در حال حذف نودهای EcoFlow...',
        runningLabelEn: 'Removing EcoFlow nodes...',
        parameters: {
          type: 'object',
          properties: {
            nodeIds: { type: 'array', items: { type: 'string' } },
          },
          required: ['nodeIds'],
        },
      },
      isDestructive: ({ store }, args) => {
        const ids = (asStringArray(args.nodeIds) ?? [])
          .map((ref) => resolveEcoFlowNodeId(store, ref))
          .filter((id): id is string => id !== undefined);
        if (ids.length >= 5) {
          return `Delete ${ids.length} EcoFlow nodes and their wires`;
        }
        return null;
      },
      execute: ({ store }, args, callId) => {
        const rawIds = asStringArray(args.nodeIds) ?? [];
        const ids = rawIds
          .map((ref) => resolveEcoFlowNodeId(store, ref))
          .filter((id): id is string => id !== undefined);
        if (ids.length === 0) {
          return errResult(callId, 'remove_ecoflow_nodes', 'No matching EcoFlow nodes found.');
        }
        const removed = store.removeEcoFlowNodes(ids);
        if (!removed) return errResult(callId, 'remove_ecoflow_nodes', 'No matching EcoFlow nodes found.');
        return okResult(callId, 'remove_ecoflow_nodes', `Removed ${ids.length} EcoFlow node(s)`, { nodeIds: ids });
      },
    },

    // -----------------------------------------------------------------------
    // 5. PRESENT & VERIFY
    // -----------------------------------------------------------------------
    {
      declaration: {
        name: 'switch_workspace_tab',
        category: 'present',
        description: 'Switches the active workspace tab between `design`, `ecomotion`, `ecoflow`, and `code`.',
        mutatesDocument: false,
        runningLabelFa: 'در حال جابه‌جایی تب کاری...',
        runningLabelEn: 'Switching workspace tab...',
        parameters: {
          type: 'object',
          properties: {
            tab: { type: 'string', enum: ['design', 'ecomotion', 'ecoflow', 'code'] },
          },
          required: ['tab'],
        },
      },
      execute: ({ bridge }, args, callId) => {
        const rawTab = asString(args.tab)?.toLowerCase();
        const tab = (
          rawTab === 'motion'
            ? 'ecomotion'
            : rawTab === 'flow' || rawTab === 'prototype'
              ? 'ecoflow'
              : rawTab === 'export' || rawTab === 'editor'
                ? 'code'
                : rawTab
        ) as EcoBotWorkspaceTab | undefined;
        if (tab !== 'design' && tab !== 'ecomotion' && tab !== 'ecoflow' && tab !== 'code') {
          return errResult(callId, 'switch_workspace_tab', 'tab must be design, ecomotion, ecoflow, or code.');
        }
        bridge.setActiveTab?.(tab);
        return okResult(callId, 'switch_workspace_tab', `Switched tab to ${tab}`, { tab });
      },
    },
    // -----------------------------------------------------------------------
    // 6. CODE WORKSPACE (READ / WRITE / PATCH / FORMAT / RESET)
    // -----------------------------------------------------------------------
    {
      declaration: {
        name: 'get_code_files',
        category: 'code',
        description:
          'Inspects files in the Code workspace (generated from Design/EcoMotion + any live edits). Optionally returns full contents for specified `paths` or all files when `includeContent` is true.',
        mutatesDocument: false,
        runningLabelFa: 'در حال بررسی فایل‌های کد...',
        runningLabelEn: 'Inspecting Code workspace files...',
        parameters: {
          type: 'object',
          properties: {
            paths: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional list of file paths (e.g. ["src/App.tsx", "src/styles/animations.css"]) whose full content should be returned.',
            },
            includeContent: {
              type: 'boolean',
              description: 'If true, returns full content for every file in the active Code bundle (truncated at 16k chars per file).',
            },
          },
        },
      },
      execute: ({ store, bridge }, args, callId) => {
        const snapshot: EcoBotCodeStateSnapshot =
          bridge.getCodeState?.() ??
          (() => {
            const generated = generateCodeProject(store.document, {
              format: 'react-tailwind',
            });
            return {
              format: generated.format,
              activeFilePath: generated.files[0]?.path ?? null,
              modifiedCount: 0,
              files: generated.files.map((f) => ({
                path: f.path,
                language: f.language,
                content: f.content,
                lineCount: f.lineCount,
                modified: false,
                added: false,
              })),
            };
          })();

        const requestedPaths = new Set((asStringArray(args.paths) ?? []).map((p) => p.trim()));
        const includeAll = asBool(args.includeContent) === true;
        const MAX_CHARS = 16_000;

        const filesPayload = snapshot.files.map((f) => {
          const wantContent = includeAll || requestedPaths.has(f.path);
          if (!wantContent) {
            return {
              path: f.path,
              language: f.language,
              lineCount: f.lineCount,
              modified: f.modified,
              added: f.added,
            };
          }
          const truncated = f.content.length > MAX_CHARS;
          return {
            path: f.path,
            language: f.language,
            lineCount: f.lineCount,
            modified: f.modified,
            added: f.added,
            truncated,
            content: truncated ? `${f.content.slice(0, MAX_CHARS)}\n/* ...truncated */` : f.content,
          };
        });

        return okResult(
          callId,
          'get_code_files',
          `Found ${snapshot.files.length} code file(s) (${snapshot.format}, ${snapshot.modifiedCount} modified)`,
          {
            format: snapshot.format,
            activeFilePath: snapshot.activeFilePath,
            modifiedCount: snapshot.modifiedCount,
            files: filesPayload,
          },
        );
      },
    },
    {
      declaration: {
        name: 'set_code_format',
        category: 'code',
        description:
          'Switches the Code workspace export/editor format between `react-tailwind` and `html-css-js`.',
        mutatesDocument: false,
        runningLabelFa: 'در حال تغییر فرمت کد...',
        runningLabelEn: 'Switching Code format...',
        parameters: {
          type: 'object',
          properties: {
            format: { type: 'string', enum: ['react-tailwind', 'html-css-js'] },
          },
          required: ['format'],
        },
      },
      execute: ({ bridge }, args, callId) => {
        const raw = asString(args.format)?.trim().toLowerCase();
        const format: CodegenFormat | null =
          raw === 'react-tailwind' || raw === 'react' || raw === 'tailwind'
            ? 'react-tailwind'
            : raw === 'html-css-js' || raw === 'html' || raw === 'vanilla'
              ? 'html-css-js'
              : null;
        if (!format) {
          return errResult(callId, 'set_code_format', 'format must be "react-tailwind" or "html-css-js".');
        }
        bridge.setCodeFormat?.(format);
        return okResult(callId, 'set_code_format', `Switched Code format to ${format}`, { format });
      },
    },
    {
      declaration: {
        name: 'write_code_file',
        category: 'code',
        description:
          'Creates or overwrites a file in the Code workspace (e.g. `src/App.tsx`, `styles.css`, `index.html`, `script.js`) and immediately updates the Live Preview.',
        mutatesDocument: false,
        runningLabelFa: 'در حال نوشتن کد...',
        runningLabelEn: 'Writing code file...',
        parameters: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Relative project file path, e.g. `src/App.tsx`, `styles.css`, `index.html`, or `script.js`.',
            },
            content: {
              type: 'string',
              description: 'Complete file content to write.',
            },
            openCodeTab: {
              type: 'boolean',
              description: 'If true, focuses the Code tab so the user sees the live code and preview immediately.',
            },
          },
          required: ['path', 'content'],
        },
      },
      execute: ({ bridge }, args, callId) => {
        const path = asString(args.path)?.trim().replace(/^\/+/, '');
        const content = typeof args.content === 'string' ? args.content : undefined;
        if (!path) return errResult(callId, 'write_code_file', 'path is required.');
        if (content === undefined) return errResult(callId, 'write_code_file', 'content string is required.');
        if (bridge.writeCodeFile === undefined) {
          return errResult(callId, 'write_code_file', 'Code workspace bridge is not connected.');
        }
        bridge.writeCodeFile(path, content, { focusFile: true });
        if (asBool(args.openCodeTab) === true) {
          bridge.setActiveTab?.('code');
        }
        const lineCount = content.length === 0 ? 1 : content.split('\n').length;
        return okResult(callId, 'write_code_file', `Wrote ${path} (${lineCount} lines)`, {
          path,
          lineCount,
        });
      },
    },
    {
      declaration: {
        name: 'patch_code_file',
        category: 'code',
        description:
          'Applies a surgical search-and-replace edit to an existing file in the Code workspace and immediately updates the Live Preview. Call `get_code_files` first to verify exact snippet text.',
        mutatesDocument: false,
        runningLabelFa: 'در حال ویرایش کد...',
        runningLabelEn: 'Patching code file...',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative path of the file to patch.' },
            search: { type: 'string', description: 'Exact existing snippet to replace.' },
            replace: { type: 'string', description: 'Replacement code snippet.' },
            openCodeTab: {
              type: 'boolean',
              description: 'If true, switches to the Code tab to show the updated code and preview.',
            },
          },
          required: ['path', 'search', 'replace'],
        },
      },
      execute: ({ store, bridge }, args, callId) => {
        const path = asString(args.path)?.trim().replace(/^\/+/, '');
        const search = typeof args.search === 'string' ? args.search : undefined;
        const replace = typeof args.replace === 'string' ? args.replace : undefined;
        if (!path) return errResult(callId, 'patch_code_file', 'path is required.');
        if (!search) return errResult(callId, 'patch_code_file', 'search snippet is required.');
        if (replace === undefined) return errResult(callId, 'patch_code_file', 'replace string is required.');
        if (bridge.writeCodeFile === undefined) {
          return errResult(callId, 'patch_code_file', 'Code workspace bridge is not connected.');
        }
        const snapshot = bridge.getCodeState?.();
        const existing =
          snapshot?.files.find((f) => f.path === path) ??
          generateCodeProject(store.document, { format: snapshot?.format ?? 'react-tailwind' }).files.find(
            (f) => f.path === path,
          );
        if (!existing) {
          return errResult(
            callId,
            'patch_code_file',
            `Code file not found: ${path}. Call get_code_files to inspect available paths or use write_code_file to create it.`,
          );
        }
        const patched = patchCodeContent(existing.content, search, replace);
        if (!patched.ok) {
          return errResult(callId, 'patch_code_file', patched.error);
        }
        bridge.writeCodeFile(path, patched.content, { focusFile: true });
        if (asBool(args.openCodeTab) === true) {
          bridge.setActiveTab?.('code');
        }
        return okResult(callId, 'patch_code_file', `Patched ${path}`, {
          path,
          lineCount: patched.content.split('\n').length,
        });
      },
    },
    {
      declaration: {
        name: 'reset_code_file',
        category: 'code',
        description:
          'Resets one edited code file (`path`) or all edited code files (`resetAll: true`) back to the live auto-generated output from Design/EcoMotion.',
        mutatesDocument: false,
        runningLabelFa: 'در حال بازگردانی فایل کد به طرح...',
        runningLabelEn: 'Resetting code file to Design...',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Optional file path to reset.' },
            resetAll: { type: 'boolean', description: 'If true, resets all manual/EcoBot code edits.' },
          },
        },
      },
      execute: ({ bridge }, args, callId) => {
        if (bridge.resetCodeFiles === undefined) {
          return errResult(callId, 'reset_code_file', 'Code workspace bridge is not connected.');
        }
        const resetAll = asBool(args.resetAll) === true;
        const path = asString(args.path)?.trim().replace(/^\/+/, '');
        if (!resetAll && !path) {
          return errResult(callId, 'reset_code_file', 'Provide either `path` or `resetAll: true`.');
        }
        bridge.resetCodeFiles(resetAll ? undefined : path);
        return okResult(
          callId,
          'reset_code_file',
          resetAll ? 'Reset all code files to Design sync' : `Reset ${path} to Design sync`,
          { resetAll, ...(path ? { path } : {}) },
        );
      },
    },
    {
      declaration: {
        name: 'sync_code_to_design',
        category: 'code',
        description:
          'Converts current EcoCode edits (HTML/CSS/JS or React+Tailwind) back into real editable Design layers AND automatically synthesizes CSS :hover/:active/@keyframes animations into native EcoMotion clips and interactive JS/keypad logic (calculators, counters, DOM events) into native EcoFlow nodes so the synced design works and animates natively in Present mode.',
        mutatesDocument: true,
        runningLabelFa: 'در حال انتقال طرح، انیمیشن و منطق به استودیو...',
        runningLabelEn: 'Syncing EcoCode to Design, EcoMotion & EcoFlow...',
        parameters: {
          type: 'object',
          properties: {
            mode: {
              type: 'string',
              enum: ['sync', 'new-artboard'],
              description:
                '`sync` (default) updates the target artboard in-place while preserving existing EcoMotion & EcoFlow bindings; `new-artboard` imports the rendered code into a fresh artboard.',
            },
            targetArtboardId: {
              type: 'string',
              description: 'Optional artboard ID to update when mode is `sync`.',
            },
            artboardName: {
              type: 'string',
              description: 'Optional name for the synced or newly created artboard.',
            },
            openDesignTab: {
              type: 'boolean',
              description: 'If true, switches back to the Design tab after syncing so the user sees the real canvas layers.',
            },
          },
        },
      },
      execute: async ({ store, bridge }, args, callId) => {
        const rawMode = asString(args.mode)?.trim().toLowerCase();
        let mode: 'sync' | 'new-artboard' = rawMode === 'new-artboard' ? 'new-artboard' : 'sync';
        let targetArtboardId = asString(args.targetArtboardId)?.trim() as NodeId | undefined;
        const artboardName = asString(args.artboardName)?.trim();
        const openDesignTab = asBool(args.openDesignTab) === true;

        // If the canvas only has a single completely empty default artboard, update & rename it
        // in-place instead of leaving an unused blank artboard beside the new EcoCode UI.
        if (mode === 'new-artboard' && !targetArtboardId) {
          const docRoot = store.document.nodes[store.document.rootId];
          const artboards = (docRoot?.children ?? [])
            .map((id) => store.document.nodes[id])
            .filter((n) => n !== undefined && n.type === 'frame' && n.isArtboard && n.visible);
          if (artboards.length === 1 && artboards[0]!.children.length === 0) {
            mode = 'sync';
            targetArtboardId = artboards[0]!.id;
          }
        }

        const formatSyncSummary = (res: {
          readonly artboardName: string;
          readonly totalLayers: number;
          readonly updatedCount: number;
          readonly createdCount: number;
          readonly removedCount: number;
          readonly motionClipsCount: number;
          readonly flowNodesCount: number;
          readonly flowEdgesCount: number;
          readonly flowPattern: string;
        }): string => {
          const extras: string[] = [];
          if (res.motionClipsCount > 0) extras.push(`${res.motionClipsCount} EcoMotion clips`);
          if (res.flowNodesCount > 0) {
            extras.push(
              `${res.flowNodesCount} EcoFlow nodes / ${res.flowEdgesCount} wires (${res.flowPattern})`,
            );
          }
          return `Synced EcoCode to "${res.artboardName}" (${res.totalLayers} layers: ${res.updatedCount} updated, ${res.createdCount} created, ${res.removedCount} removed${extras.length > 0 ? `; synthesized ${extras.join(' + ')}` : ''})`;
        };

        if (bridge.syncCodeToDesign) {
          const res = await bridge.syncCodeToDesign({
            mode,
            ...(targetArtboardId ? { targetArtboardId } : {}),
            ...(artboardName ? { artboardName } : {}),
            openDesignTab,
          });
          if (!res) {
            return errResult(
              callId,
              'sync_code_to_design',
              'Could not extract visible elements from the current EcoCode preview.',
            );
          }
          if (res.totalLayers <= 1) {
            return okResult(
              callId,
              'sync_code_to_design',
              `Warning: Synced "${res.artboardName}" but only 0 child layers were extracted (empty artboard). Make sure index.html/App.tsx contains visible DOM elements and call sync_code_to_design again.`,
              { ...res, warning: 'empty_artboard' },
            );
          }
          return okResult(callId, 'sync_code_to_design', formatSyncSummary(res), { ...res });
        }

        // Headless fallback (unit tests / non-DOM environments)
        const snap = bridge.getCodeState?.();
        const fmt: CodegenFormat = snap?.format ?? 'react-tailwind';
        const base = generateCodeProject(store.document, { format: fmt });
        const overrides: Record<string, string> = {};
        for (const f of snap?.files ?? []) {
          if (f.modified || f.added) overrides[f.path] = f.content;
        }
        const merged = mergeCodeBundleWithOverrides(base, overrides);
        const scriptSource = merged.files
          .filter((f) => /\.(tsx?|jsx?|m?js)$/i.test(f.path))
          .map((f) => f.content)
          .join('\n');
        const targetBoard = targetArtboardId ? store.document.nodes[targetArtboardId] : undefined;
        const viewport = {
          width: Math.round(targetBoard?.size.width ?? 1440),
          height: Math.round(targetBoard?.size.height ?? 900),
        };
        const captured = await extractCapturedTreeFromPreviewHtml(merged.previewHtml, viewport);
        if (!captured) {
          return errResult(
            callId,
            'sync_code_to_design',
            'Could not parse any visible elements from the current EcoCode preview.',
          );
        }
        const res = applyCapturedTreeToDocument(store, captured, {
          mode,
          ...(targetArtboardId ? { targetArtboardId } : {}),
          ...(artboardName ? { artboardName } : {}),
          previewHtml: merged.previewHtml,
          ...(scriptSource ? { scriptSource } : {}),
        });
        bridge.resetCodeFiles?.(undefined);
        bridge.setSelectedNodeIds?.([res.artboardId]);
        if (openDesignTab) bridge.setActiveTab?.('design');
        return okResult(callId, 'sync_code_to_design', formatSyncSummary(res), { ...res });
      },
    },
    {
      declaration: {
        name: 'select_nodes',
        category: 'present',
        description: 'Selects one or more scene layers on the canvas to focus user attention.',
        mutatesDocument: false,
        runningLabelFa: 'در حال انتخاب لایه روی بوم...',
        runningLabelEn: 'Selecting canvas layers...',
        parameters: {
          type: 'object',
          properties: {
            nodeIds: { type: 'array', items: { type: 'string' } },
          },
          required: ['nodeIds'],
        },
      },
      execute: ({ store, bridge }, args, callId) => {
        const ids = (asStringArray(args.nodeIds) ?? [])
          .map((ref) => resolveSceneNodeId(store, ref))
          .filter((id): id is NodeId => id !== undefined && store.nodes[id] !== undefined);
        bridge.setSelectedNodeIds?.(ids);
        return okResult(callId, 'select_nodes', `Selected ${ids.length} layer(s)`, { nodeIds: ids });
      },
    },
    {
      declaration: {
        name: 'control_present',
        category: 'present',
        description: 'Opens or closes Present preview mode (optionally starting on a specific artboard).',
        mutatesDocument: false,
        runningLabelFa: 'در حال باز کردن پیش‌نمایش Present...',
        runningLabelEn: 'Controlling Present preview...',
        parameters: {
          type: 'object',
          properties: {
            open: { type: 'boolean' },
            startArtboardId: { type: 'string' },
          },
          required: ['open'],
        },
      },
      execute: ({ store, bridge }, args, callId) => {
        const open = asBool(args.open);
        if (open === undefined) return errResult(callId, 'control_present', 'open boolean is required.');
        if (open) {
          const startId = resolveSceneNodeId(store, args.startArtboardId, { preferContainer: true });
          bridge.openPresent?.(startId);
          return okResult(callId, 'control_present', 'Opened Present preview', {
            open: true,
            ...(startId !== undefined ? { startArtboardId: startId } : {}),
          });
        }
        bridge.closePresent?.();
        return okResult(callId, 'control_present', 'Closed Present preview', { open: false });
      },
    },
    {
      declaration: {
        name: 'simulate_ecoflow_interaction',
        category: 'present',
        description:
          'Headlessly simulates clicks, typing/submitting into `text-input` layers, timed delays, and mocked HTTP fetches (`mockFetchResponses`) in the EcoFlow runtime, returning textInputs, lists, fetchStates, jsonResults, counters, variables, active artboard, and composed scene text/styles.',
        mutatesDocument: false,
        runningLabelFa: 'در حال تست خودکار تعاملات در Present...',
        runningLabelEn: 'Simulating Present interaction...',
        parameters: {
          type: 'object',
          properties: {
            startArtboardId: { type: 'string', description: 'Optional starting artboard ID.' },
            targetNodeIds: {
              type: 'array',
              items: { type: 'string' },
              description: 'Simple sequence of clicked layer IDs (shorthand when not using `steps`).',
            },
            steps: {
              type: 'array',
              description: 'Ordered sequence of interactive steps (`click`, `type`, `submit`, `focus`, `blur`, `advanceMs`).',
              items: {
                type: 'object',
                properties: {
                  kind: {
                    type: 'string',
                    enum: ['click', 'type', 'submit', 'focus', 'blur', 'advanceMs'],
                    description: 'Step type (default `click`).',
                  },
                  targetNodeId: { type: 'string', description: 'Target scene layer ID or name.' },
                  flowNodeId: { type: 'string', description: 'Direct EcoFlow node ID (for `text-input`).' },
                  text: { type: 'string', description: 'Text to type or submit into a `text-input`.' },
                  delayMs: { type: 'number', description: 'Milliseconds to advance runtime for `advanceMs`.' },
                },
              },
            },
            mockFetchResponses: {
              type: 'object',
              description: 'Optional map of URL substring, exact URL, or `http-fetch` node ID/label to `{ status, ok, body }` for offline testing.',
            },
            inspectNodeIds: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional layer IDs whose composed text/primaryFill should be reported back.',
            },
          },
          required: [],
        },
      },
      execute: ({ store }, args, callId) => {
        interface NormalizedSimStep {
          readonly kind: 'click' | 'type' | 'submit' | 'focus' | 'blur' | 'advanceMs';
          readonly targetNodeId?: string | undefined;
          readonly flowNodeId?: string | undefined;
          readonly text?: string | undefined;
          readonly delayMs?: number | undefined;
        }

        const rawStepsInput = Array.isArray(args.steps) ? args.steps : [];
        const rawTargets = asStringArray(args.targetNodeIds) ?? [];
        const normalizedSteps: NormalizedSimStep[] = [];

        for (const entry of rawStepsInput) {
          const rec = asRecord(entry);
          if (rec === undefined) continue;
          const rawKind = (asString(rec.kind) ?? 'click').toLowerCase();
          const stepKind: NormalizedSimStep['kind'] =
            rawKind === 'type' || rawKind === 'input'
              ? 'type'
              : rawKind === 'submit'
                ? 'submit'
                : rawKind === 'focus'
                  ? 'focus'
                  : rawKind === 'blur'
                    ? 'blur'
                    : rawKind === 'advancems' || rawKind === 'advance' || rawKind === 'wait'
                      ? 'advanceMs'
                      : 'click';
          normalizedSteps.push({
            kind: stepKind,
            ...(asString(rec.targetNodeId) ?? asString(rec.targetId) ?? asString(rec.layerId)
              ? { targetNodeId: asString(rec.targetNodeId) ?? asString(rec.targetId) ?? asString(rec.layerId) }
              : {}),
            ...(asString(rec.flowNodeId) ? { flowNodeId: asString(rec.flowNodeId) } : {}),
            ...(asRawString(rec.text) !== undefined
              ? { text: asRawString(rec.text) }
              : asRawString(rec.value) !== undefined
                ? { text: asRawString(rec.value) }
                : {}),
            ...(asNumber(rec.delayMs) !== undefined ? { delayMs: asNumber(rec.delayMs) } : {}),
          });
        }
        if (normalizedSteps.length === 0) {
          for (const rawTid of rawTargets) {
            normalizedSteps.push({ kind: 'click', targetNodeId: rawTid });
          }
        }
        if (normalizedSteps.length === 0) {
          return errResult(
            callId,
            'simulate_ecoflow_interaction',
            'Provide either `targetNodeIds` or `steps` with at least one interaction.',
          );
        }

        const doc = store.document;
        const graph = doc.ecoFlow ?? createEmptyEcoFlowGraph();
        const mockResponses = asRecord(args.mockFetchResponses);
        const startArtboardId = resolveSceneNodeId(store, args.startArtboardId, { preferContainer: true });
        let runtime = createEcoFlowRuntimeState(doc, undefined, startArtboardId);
        let nowMs = 100;
        const stepResults: Record<string, unknown>[] = [];
        const unresolvedTargets: string[] = [];
        const fetchRequests: Record<string, unknown>[] = [];

        const lookupMockResponse = (
          cmd: EcoFlowFetchCommand,
        ): { readonly status: number; readonly ok: boolean; readonly response: string; readonly error: string; readonly matched: boolean } => {
          if (mockResponses === undefined) {
            return { status: 200, ok: true, response: '{}', error: '', matched: false };
          }
          const fetchNode = graph.nodes.find((n) => n.id === cmd.nodeId);
          const fetchLabel = fetchNode?.label?.trim();
          let rawSpec: unknown =
            mockResponses[cmd.nodeId] ??
            (fetchLabel ? mockResponses[fetchLabel] : undefined) ??
            mockResponses[cmd.url];

          if (rawSpec === undefined) {
            const lowerUrl = cmd.url.toLowerCase();
            let bestLen = -1;
            for (const [pattern, val] of Object.entries(mockResponses)) {
              if (pattern === '*' || pattern === 'default') continue;
              const pLower = pattern.toLowerCase();
              if (pLower.length > bestLen && lowerUrl.includes(pLower)) {
                bestLen = pLower.length;
                rawSpec = val;
              }
            }
          }
          if (rawSpec === undefined) {
            rawSpec = mockResponses['*'] ?? mockResponses.default;
          }
          if (rawSpec === undefined) {
            return { status: 200, ok: true, response: '{}', error: '', matched: false };
          }
          const rec = asRecord(rawSpec);
          if (rec === undefined) {
            const response = typeof rawSpec === 'string' ? rawSpec : JSON.stringify(rawSpec);
            return { status: 200, ok: true, response, error: '', matched: true };
          }
          const okExplicit = asBool(rec.ok);
          const statusExplicit = asNumber(rec.status);
          const status = statusExplicit ?? (okExplicit === false ? 400 : 200);
          const ok = okExplicit ?? (status >= 200 && status < 300);
          const rawBody = rec.body !== undefined ? rec.body : rec.response !== undefined ? rec.response : {};
          const response = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody);
          const error = asRawString(rec.error) ?? (ok ? '' : response || `HTTP ${status}`);
          return { status, ok, response, error, matched: true };
        };

        const flushFetches = (initialRes: EcoFlowDispatchResult): number => {
          runtime = initialRes.state;
          let navCount = initialRes.navigationCommands.length;
          const queue: EcoFlowFetchCommand[] = [...(initialRes.fetchCommands ?? [])];
          let rounds = 0;
          while (queue.length > 0 && rounds < 12) {
            rounds += 1;
            const cmd = queue.shift()!;
            const mock = lookupMockResponse(cmd);
            nowMs += 40;
            const fRes = resolveEcoFlowFetchResult(
              doc,
              runtime,
              cmd.nodeId,
              { status: mock.status, ok: mock.ok, response: mock.response, error: mock.error },
              nowMs,
            );
            runtime = fRes.state;
            navCount += fRes.navigationCommands.length;
            fetchRequests.push({
              nodeId: cmd.nodeId,
              url: cmd.url,
              method: cmd.method,
              ...(cmd.body !== undefined ? { requestBody: cmd.body } : {}),
              status: mock.status,
              ok: mock.ok,
              response: mock.response,
              matchedMock: mock.matched,
            });
            if (fRes.fetchCommands && fRes.fetchCommands.length > 0) {
              queue.push(...fRes.fetchCommands);
            }
          }
          return navCount;
        };

        const resolveTextInputFlowNode = (step: NormalizedSimStep): EcoFlowNode | undefined => {
          if (step.flowNodeId !== undefined) {
            const fid = resolveEcoFlowNodeId(store, step.flowNodeId);
            if (fid !== undefined) {
              const found = graph.nodes.find((n) => n.id === fid && n.kind === 'text-input');
              if (found !== undefined) return found;
            }
          }
          if (step.targetNodeId !== undefined) {
            const layerId = resolveSceneNodeId(store, step.targetNodeId);
            if (layerId !== undefined) {
              const bound = graph.nodes.find(
                (n) => n.kind === 'text-input' && n.config.targetNodeId === layerId,
              );
              if (bound !== undefined) return bound;
            }
            const fid = resolveEcoFlowNodeId(store, step.targetNodeId);
            if (fid !== undefined) {
              const direct = graph.nodes.find((n) => n.id === fid && n.kind === 'text-input');
              if (direct !== undefined) return direct;
            }
          }
          return undefined;
        };

        for (const step of normalizedSteps) {
          if (step.kind === 'advanceMs') {
            const delta = Math.max(0, Math.round(step.delayMs ?? 100));
            nowMs += delta;
            const adv = advanceEcoFlowRuntime(doc, runtime, nowMs);
            const navCount = flushFetches(adv);
            stepResults.push({
              kind: 'advanceMs',
              delayMs: delta,
              handled: adv.handled,
              activeArtboardId: runtime.activeArtboardId,
              navigationCommands: navCount,
            });
            continue;
          }

          if (step.kind === 'type' || step.kind === 'submit' || step.kind === 'focus' || step.kind === 'blur') {
            const tiNode = resolveTextInputFlowNode(step);
            if (tiNode === undefined) {
              const refLabel = step.flowNodeId ?? step.targetNodeId ?? 'text-input';
              unresolvedTargets.push(refLabel);
              stepResults.push({
                kind: step.kind,
                targetNodeId: refLabel,
                handled: false,
                unresolved: true,
                activeArtboardId: runtime.activeArtboardId,
                navigationCommands: 0,
              });
              continue;
            }
            const eventKind =
              step.kind === 'type' ? 'change' : (step.kind as 'submit' | 'focus' | 'blur');
            const nextText = step.text ?? (step.kind === 'type' ? '' : undefined);
            const res = dispatchEcoFlowTextInputEvent(
              doc,
              runtime,
              tiNode.id,
              eventKind,
              nextText,
              nowMs,
            );
            const navCount = flushFetches(res);
            stepResults.push({
              kind: step.kind,
              flowNodeId: tiNode.id,
              targetNodeId: tiNode.config.targetNodeId ?? tiNode.id,
              text: runtime.textInputs[tiNode.id] ?? '',
              handled: res.handled,
              textUpdated: nextText !== undefined,
              activeArtboardId: runtime.activeArtboardId,
              navigationCommands: navCount,
            });
            nowMs += 150;
            continue;
          }

          const rawTid = step.targetNodeId ?? '';
          const resolvedId = resolveSceneNodeId(store, rawTid);
          if (resolvedId === undefined) {
            unresolvedTargets.push(rawTid);
            stepResults.push({
              kind: 'click',
              targetNodeId: rawTid,
              handled: false,
              unresolved: true,
              activeArtboardId: runtime.activeArtboardId,
              navigationCommands: 0,
            });
            continue;
          }
          const hitStack = buildAncestorHitStack(doc.nodes, doc.rootId, resolvedId);
          const res = dispatchEcoFlowLayerEventFromHits(doc, runtime, 'click', hitStack, nowMs);
          const navCount = flushFetches(res);
          stepResults.push({
            kind: 'click',
            targetNodeId: resolvedId,
            handled: res.handled,
            activeArtboardId: runtime.activeArtboardId,
            navigationCommands: navCount,
          });
          nowMs += 400;
        }

        const composed = composeSceneWithEcoFlow(doc.nodes, runtime, nowMs + 100);
        const rawInspectIds = asStringArray(args.inspectNodeIds) ?? [];
        const inspected: Record<string, unknown> = {};
        for (const rawIid of rawInspectIds) {
          const resolvedIid = resolveSceneNodeId(store, rawIid) ?? (rawIid as NodeId);
          const n = composed[resolvedIid];
          if (n === undefined) continue;
          const fill0 = n.fills[0];
          const entry = {
            nodeId: resolvedIid,
            name: n.name,
            visible: n.visible,
            ...(n.type === 'text' ? { text: n.text, color: n.color } : {}),
            ...(fill0?.type === 'solid' ? { fillColor: fill0.color, fillOpacity: fill0.opacity } : {}),
          };
          inspected[resolvedIid] = entry;
          if (rawIid !== resolvedIid) {
            inspected[rawIid] = entry;
          }
        }
        const audit = auditEcoFlowGraph(graph);
        const unhandledClickCount = stepResults.filter(
          (s) => s.kind === 'click' && s.handled !== true,
        ).length;
        const clickCount = stepResults.filter((s) => s.kind === 'click').length;
        const warnings: string[] = [...audit.issues];
        if (unresolvedTargets.length > 0) {
          warnings.push(`Unresolved target layers: ${unresolvedTargets.join(', ')}.`);
        }
        if (unhandledClickCount > 0) {
          warnings.push(
            `${unhandledClickCount} of ${clickCount} simulated click(s) returned handled: false — those button layers are missing a wired layer-event(click) trigger!`,
          );
        }
        const warnSuffix =
          warnings.length > 0
            ? ` — WARNING: ${warnings.join(' ')}`
            : ' — all interactions handled cleanly.';
        return okResult(
          callId,
          'simulate_ecoflow_interaction',
          `Simulated ${normalizedSteps.length} step(s); active artboard: ${runtime.activeArtboardId ?? 'none'}${warnSuffix}`,
          {
            steps: stepResults,
            unhandledClickCount,
            unresolvedTargets,
            fetchRequests,
            activeArtboardId: runtime.activeArtboardId,
            counters: runtime.counters,
            variables: runtime.variables,
            switchStates: runtime.switchStates,
            multiSwitchStates: runtime.multiSwitchStates,
            textInputs: runtime.textInputs,
            lists: runtime.lists,
            fetchStates: runtime.fetchStates,
            jsonResults: runtime.jsonResults,
            inspected,
            graphAudit: audit,
            warnings,
          },
        );
      },
    },
    {
      declaration: {
        name: 'list_images',
        category: 'inspect',
        description:
          'Lists all image layers in the project with their node IDs, names, display sizes, natural pixel dimensions, MIME types, and lock status.',
        mutatesDocument: false,
        runningLabelFa: 'در حال بررسی تصاویر پروژه…',
        runningLabelEn: 'Listing project images…',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
      execute: (ctx, _args, callId) => {
        const images = listImageNodes(ctx.store);
        const smartBgModelCached = ctx.bridge.isSmartBgModelCached?.() === true;
        return okResult(
          callId,
          'list_images',
          images.length === 0
            ? 'No image layers found in this project.'
            : `Found ${images.length} image layer(s). Smart Subject model is ${smartBgModelCached ? 'already cached locally' : `not downloaded yet (~${SMART_BG_MODEL_SIZE_MB} MB one-time download)`}.`,
          {
            count: images.length,
            images,
            smartBgModelCached,
            smartBgModelSizeMB: SMART_BG_MODEL_SIZE_MB,
          },
        );
      },
    },
    {
      declaration: {
        name: 'remove_image_background',
        category: 'design',
        description:
          'Removes the background from an image layer and outputs a transparent PNG (undoable). Two engines exist: "smart" (local neural segmentation for portraits, characters, products, and complex backgrounds — requires a one-time ~45 MB model download cached offline) and "color" (instant Lab Delta-E keying, zero download, best only for clean/solid uniform backgrounds). If engine is omitted and the Smart Subject model is already cached, "smart" is used automatically. If the Smart Subject model is NOT cached yet, this tool pauses and returns needsUserChoice/needsDownloadConsent so you can clearly explain both options and ask the user before downloading or degrading quality.',
        mutatesDocument: true,
        runningLabelFa: 'در حال حذف پس‌زمینه تصویر…',
        runningLabelEn: 'Removing image background…',
        timeoutMs: 240_000,
        parameters: {
          type: 'object',
          properties: {
            nodeId: {
              type: 'string',
              description:
                'Optional image layer ID or exact layer name. Defaults to the selected image layer, or the sole image layer if only one exists.',
            },
            engine: {
              type: 'string',
              enum: ['color', 'smart'],
              description:
                'Explicit engine choice. Omit if the user did not specify one so the tool uses Smart Subject when cached or prompts for choice/download when not cached.',
            },
            confirmModelDownload: {
              type: 'boolean',
              description:
                'Set to true ONLY after the user has explicitly agreed to download the one-time ~45 MB Smart Subject model.',
            },
            mode: {
              type: 'string',
              enum: ['connected', 'global'],
              description: 'For color engine: "connected" floods from edges (default), "global" removes matching colors everywhere.',
            },
            tolerance: {
              type: 'number',
              description: '0..100 color similarity tolerance (default 24).',
            },
            softness: {
              type: 'number',
              description: '0..100 soft transition width around edges (default 28).',
            },
            edgeShift: {
              type: 'number',
              description: '-4..4 px mask shrink/expand adjustment (default 0).',
            },
            feather: {
              type: 'number',
              description: '0..6 px alpha edge feather (default 0.5).',
            },
            defringe: {
              type: 'number',
              description: '0..100 halo color decontamination strength (default 45).',
            },
            removeInnerHoles: {
              type: 'boolean',
              description: 'In connected mode, also remove enclosed background islands matching edge colors.',
            },
            effect: {
              type: 'string',
              enum: ['cutout', 'keep-background', 'mask', 'blur-bg', 'bw-bg', 'sticker'],
              description:
                'Output effect derived from the subject mask: "cutout" (remove background, default), "keep-background" (remove subject and keep background only), "mask" (white silhouette alpha matte), "blur-bg" (portrait depth blur on background), "bw-bg" (color pop — B&W background), or "sticker" (cutout with colored die-cut outline border).',
            },
            bgBlur: {
              type: 'number',
              description: '0..100 blur strength when effect is "blur-bg" (default 55).',
            },
            outlineSize: {
              type: 'number',
              description: '2..28 px border thickness when effect is "sticker" (default 12).',
            },
            outlineColor: {
              type: 'string',
              description: 'Hex outline color when effect is "sticker" (default "#ffffff").',
            },
          },
        },
      },
      execute: async (ctx, args, callId) => {
        if (ctx.bridge.editImageLayer === undefined) {
          return errResult(callId, 'remove_image_background', 'Image editing bridge is unavailable in this environment.');
        }
        const target = resolveImageTargetNodeId(ctx.store, ctx.bridge, args.nodeId);
        if (!target.ok) return errResult(callId, 'remove_image_background', target.error);

        const rawEngine = asString(args.engine)?.toLowerCase();
        const explicitEngine: BgRemovalEngine | undefined =
          rawEngine === 'smart' ? 'smart' : rawEngine === 'color' ? 'color' : undefined;
        const smartCached = ctx.bridge.isSmartBgModelCached?.() === true;
        const confirmedDownload = asBool(args.confirmModelDownload) === true;

        if (explicitEngine === undefined && !smartCached) {
          const msg =
            `Background removal has two options and the Smart Subject model (~${SMART_BG_MODEL_SIZE_MB} MB one-time download) is not downloaded yet. ` +
            'Ask the user which option they prefer in their language before running: ' +
            '(1) Color Key — instant with no download, best only for clean solid/uniform backgrounds (can damage complex photos or characters); ' +
            `(2) Smart Subject — accurate local AI cutout for people, characters, products, and complex backgrounds, requires a one-time ~${SMART_BG_MODEL_SIZE_MB} MB download cached offline.`;
          return {
            callId,
            name: 'remove_image_background',
            ok: false,
            summary: msg,
            error: msg,
            data: {
              needsUserChoice: true,
              needsDownloadConsent: true,
              smartBgModelCached: false,
              modelSizeMB: SMART_BG_MODEL_SIZE_MB,
              availableEngines: ['color', 'smart'],
            },
          };
        }

        if (explicitEngine === 'smart' && !smartCached && !confirmedDownload) {
          const msg =
            `The Smart Subject model (~${SMART_BG_MODEL_SIZE_MB} MB one-time download, cached locally for offline use) is not downloaded yet. ` +
            'Ask the user for confirmation before downloading, and re-run with engine: "smart" and confirmModelDownload: true once they agree (or engine: "color" if they prefer no download).';
          return {
            callId,
            name: 'remove_image_background',
            ok: false,
            summary: msg,
            error: msg,
            data: {
              needsDownloadConsent: true,
              smartBgModelCached: false,
              modelSizeMB: SMART_BG_MODEL_SIZE_MB,
              availableEngines: ['color', 'smart'],
            },
          };
        }

        const engine: BgRemovalEngine = explicitEngine ?? 'smart';
        const rawMode = asString(args.mode)?.toLowerCase();
        const mode: BgRemovalMode = rawMode === 'global' ? 'global' : 'connected';
        const rawEffect = asString(args.effect)?.toLowerCase();
        const effect: 'cutout' | 'keep-background' | 'mask' | 'blur-bg' | 'bw-bg' | 'sticker' =
          rawEffect === 'keep-background' ||
          rawEffect === 'mask' ||
          rawEffect === 'blur-bg' ||
          rawEffect === 'bw-bg' ||
          rawEffect === 'sticker'
            ? rawEffect
            : 'cutout';
        const bgBlur = clamp(asNumber(args.bgBlur) ?? 55, 0, 100);
        const outlineSize = Math.round(clamp(asNumber(args.outlineSize) ?? 12, 2, 28));
        const rawOutlineColor = asString(args.outlineColor);
        const outlineColor =
          rawOutlineColor && /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(rawOutlineColor.trim())
            ? rawOutlineColor.trim()
            : '#ffffff';

        const state: ImageEditState = {
          ...DEFAULT_IMAGE_EDIT_STATE,
          bgRemoval: {
            ...DEFAULT_BG_REMOVAL_STATE,
            enabled: true,
            engine,
            mode,
            tolerance: clamp(asNumber(args.tolerance) ?? DEFAULT_BG_REMOVAL_STATE.tolerance, 0, 100),
            softness: clamp(asNumber(args.softness) ?? DEFAULT_BG_REMOVAL_STATE.softness, 0, 100),
            edgeShift: Math.round(clamp(asNumber(args.edgeShift) ?? DEFAULT_BG_REMOVAL_STATE.edgeShift, -4, 4)),
            feather: clamp(asNumber(args.feather) ?? DEFAULT_BG_REMOVAL_STATE.feather, 0, 6),
            defringe: clamp(asNumber(args.defringe) ?? DEFAULT_BG_REMOVAL_STATE.defringe, 0, 100),
            removeInnerHoles: asBool(args.removeInnerHoles) ?? false,
            effect,
            bgBlur,
            outlineSize,
            outlineColor,
          },
        };

        const effectLabel =
          effect === 'keep-background'
            ? 'Remove Subject'
            : effect === 'mask'
              ? 'Subject Mask'
              : effect === 'blur-bg'
                ? 'Blur Background'
                : effect === 'bw-bg'
                  ? 'B&W Background'
                  : effect === 'sticker'
                    ? 'Sticker Outline'
                    : 'Remove Background';

        const result = await ctx.bridge.editImageLayer({
          nodeId: target.nodeId,
          label: `EcoBot: ${effectLabel}${engine === 'smart' ? ' (Smart)' : ''}`,
          state,
          useSmartBg: engine === 'smart',
          outputFormat: 'png',
          ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
          ...(ctx.reportProgress !== undefined
            ? {
                onProgress: (p) => {
                  const pct = Math.max(0, Math.min(100, Math.round(p.percent)));
                  ctx.reportProgress?.({
                    phase: p.phase,
                    percent: pct,
                    label:
                      p.label ??
                      (p.phase === 'loading'
                        ? `Downloading Smart Subject model… ${pct}%`
                        : `Segmenting subject… ${pct}%`),
                  });
                },
              }
            : {}),
        });

        if (!result.ok) {
          return errResult(callId, 'remove_image_background', result.error ?? 'Background removal failed.');
        }
        const nodeName = ctx.store.nodes[target.nodeId]?.name ?? target.nodeId;
        return okResult(
          callId,
          'remove_image_background',
          `Applied ${effectLabel} to "${nodeName}" using ${engine === 'smart' ? 'Smart Subject' : 'Color Key'} (${result.width}×${result.height} PNG).`,
          {
            nodeId: target.nodeId,
            engine,
            mode,
            effect,
            width: result.width,
            height: result.height,
            mime: result.mime,
            format: result.format,
          },
        );
      },
    },
    {
      declaration: {
        name: 'adjust_image_color',
        category: 'design',
        description:
          'Applies scene-aware auto lighting/color correction, filter presets, and/or manual color grading sliders to an image layer (undoable). Pass auto: true to use EcoCore Auto Lighting v2 (center-weighted metering, highlight protection, skin & sunset warmth preservation). Any explicit slider values override Auto.',
        mutatesDocument: true,
        runningLabelFa: 'در حال اصلاح نور و رنگ تصویر…',
        runningLabelEn: 'Adjusting image lighting & color…',
        parameters: {
          type: 'object',
          properties: {
            nodeId: {
              type: 'string',
              description: 'Optional image layer ID or exact name. Defaults to selected or sole image layer.',
            },
            auto: {
              type: 'boolean',
              description: 'When true, computes optimal scene-aware lighting & color balance automatically.',
            },
            filterId: {
              type: 'string',
              enum: IMAGE_FILTER_PRESETS.map((p) => p.id),
              description: 'Optional color filter preset ID.',
            },
            filterIntensity: {
              type: 'number',
              description: '0..100 filter blend intensity (default 100).',
            },
            exposure: { type: 'number', description: '-100..100 exposure shift.' },
            brightness: { type: 'number', description: '-100..100 brightness shift.' },
            contrast: { type: 'number', description: '-100..100 contrast shift.' },
            highlights: { type: 'number', description: '-100..100 highlights recovery/boost.' },
            shadows: { type: 'number', description: '-100..100 shadows lift/deepen.' },
            saturation: { type: 'number', description: '-100..100 global saturation.' },
            vibrance: { type: 'number', description: '-100..100 skin-safe vibrance.' },
            temperature: { type: 'number', description: '-100..100 cool/warm white balance.' },
            tint: { type: 'number', description: '-100..100 green/magenta tint.' },
            sharpness: { type: 'number', description: '0..100 crispness/sharpening.' },
            blur: { type: 'number', description: '0..100 Gaussian blur.' },
            vignette: { type: 'number', description: '0..100 edge vignette darkening.' },
            fade: { type: 'number', description: '0..100 matte fade lift.' },
            outputFormat: {
              type: 'string',
              enum: ['png', 'webp', 'jpeg'],
              description: 'Optional output format (defaults to preserving transparency/format).',
            },
          },
        },
      },
      execute: async (ctx, args, callId) => {
        if (ctx.bridge.editImageLayer === undefined) {
          return errResult(callId, 'adjust_image_color', 'Image editing bridge is unavailable in this environment.');
        }
        const target = resolveImageTargetNodeId(ctx.store, ctx.bridge, args.nodeId);
        if (!target.ok) return errResult(callId, 'adjust_image_color', target.error);

        const autoAdjust = asBool(args.auto) === true;
        const rawFilter = asString(args.filterId)?.toLowerCase();
        const filterId: ImageFilterId =
          rawFilter !== undefined && VALID_FILTER_IDS.has(rawFilter)
            ? (rawFilter as ImageFilterId)
            : 'none';
        const filterIntensity = clamp(asNumber(args.filterIntensity) ?? 100, 0, 100);

        const overrides: Partial<ImageAdjustments> = {};
        for (const key of ADJUSTMENT_KEYS) {
          const val = asNumber(args[key]);
          if (val !== undefined) {
            (overrides as Record<string, number>)[key] = val;
          }
        }
        const hasOverrides = Object.keys(overrides).length > 0;
        if (!autoAdjust && filterId === 'none' && !hasOverrides) {
          return errResult(
            callId,
            'adjust_image_color',
            'Provide auto: true, a filterId, or at least one adjustment slider value.',
          );
        }

        const clampedFull = clampAdjustments(overrides);
        const sparseOverrides: Partial<ImageAdjustments> = {};
        for (const key of Object.keys(overrides) as Array<keyof ImageAdjustments>) {
          (sparseOverrides as Record<string, number>)[key] = clampedFull[key];
        }
        const mergedAdjustments: ImageAdjustments = { ...DEFAULT_ADJUSTMENTS, ...sparseOverrides };
        const rawFormat = asString(args.outputFormat)?.toLowerCase();
        const outputFormat: ImageOutputFormat | undefined =
          rawFormat === 'png' || rawFormat === 'webp' || rawFormat === 'jpeg' ? rawFormat : undefined;

        const state: ImageEditState = {
          ...DEFAULT_IMAGE_EDIT_STATE,
          adjustments: mergedAdjustments,
          filterId,
          filterIntensity,
        };

        const result = await ctx.bridge.editImageLayer({
          nodeId: target.nodeId,
          label: autoAdjust ? 'EcoBot: Auto Enhance' : 'EcoBot: Adjust Color',
          state,
          autoAdjust,
          ...(hasOverrides ? { adjustmentOverrides: sparseOverrides } : {}),
          ...(outputFormat !== undefined ? { outputFormat } : {}),
        });

        if (!result.ok) {
          return errResult(callId, 'adjust_image_color', result.error ?? 'Color adjustment failed.');
        }
        const nodeName = ctx.store.nodes[target.nodeId]?.name ?? target.nodeId;
        return okResult(
          callId,
          'adjust_image_color',
          `Adjusted "${nodeName}"${autoAdjust ? ' with Auto Lighting' : ''}${filterId !== 'none' ? ` + ${filterId} filter` : ''} (${result.width}×${result.height} ${(result.format ?? 'png').toUpperCase()}).`,
          {
            nodeId: target.nodeId,
            auto: autoAdjust,
            filterId,
            filterIntensity,
            appliedAdjustments: result.appliedAdjustments ?? mergedAdjustments,
            width: result.width,
            height: result.height,
            format: result.format,
          },
        );
      },
    },
    {
      declaration: {
        name: 'crop_or_transform_image',
        category: 'design',
        description:
          'Crops, rotates, straightens, flips, or adds transparent cutout regions to an image layer and proportionally resizes the node (undoable). Pass either aspectRatio (centered crop) or a normalized crop rect ({ x, y, width, height } in 0..1).',
        mutatesDocument: true,
        runningLabelFa: 'در حال برش و چرخش تصویر…',
        runningLabelEn: 'Cropping & transforming image…',
        parameters: {
          type: 'object',
          properties: {
            nodeId: {
              type: 'string',
              description: 'Optional image layer ID or exact name. Defaults to selected or sole image layer.',
            },
            aspectRatio: {
              type: 'string',
              enum: ['free', '1:1', '4:3', '3:2', '16:9', '9:16', '4:5'],
              description: 'Preset aspect ratio for a centered crop (ignored if explicit crop rect is provided).',
            },
            crop: {
              type: 'object',
              description: 'Normalized crop rect { x, y, width, height } in [0..1] of the oriented image.',
              properties: {
                x: { type: 'number' },
                y: { type: 'number' },
                width: { type: 'number' },
                height: { type: 'number' },
              },
            },
            trimTransparent: {
              type: 'boolean',
              description:
                'When true, tightly crops the image to the exact bounding box of its non-transparent character/subject pixels. Use ONLY when the user explicitly asks to crop/trim tightly to the subject.',
            },
            trimPaddingPercent: {
              type: 'number',
              description: 'Optional breathing padding percentage around trimmed subject bounds (0..20, default 2).',
            },
            rotate: {
              type: 'number',
              enum: [0, 90, 180, 270],
              description: 'Clockwise 90-degree rotation step.',
            },
            straighten: {
              type: 'number',
              description: 'Fine straightening angle in degrees (-45..45).',
            },
            flipH: { type: 'boolean', description: 'Flip horizontally.' },
            flipV: { type: 'boolean', description: 'Flip vertically.' },
            cutouts: {
              type: 'array',
              description: 'Optional transparent cutout rectangles in cropped image space [0..1].',
              items: {
                type: 'object',
                properties: {
                  x: { type: 'number' },
                  y: { type: 'number' },
                  width: { type: 'number' },
                  height: { type: 'number' },
                },
              },
            },
            outputFormat: {
              type: 'string',
              enum: ['png', 'webp', 'jpeg'],
              description: 'Optional output format.',
            },
          },
        },
      },
      execute: async (ctx, args, callId) => {
        if (ctx.bridge.editImageLayer === undefined) {
          return errResult(callId, 'crop_or_transform_image', 'Image editing bridge is unavailable in this environment.');
        }
        const target = resolveImageTargetNodeId(ctx.store, ctx.bridge, args.nodeId);
        if (!target.ok) return errResult(callId, 'crop_or_transform_image', target.error);

        const rawRotate = asNumber(args.rotate);
        const rotate: 0 | 90 | 180 | 270 =
          rawRotate === 90 || rawRotate === 180 || rawRotate === 270 ? rawRotate : 0;
        const straighten = clamp(asNumber(args.straighten) ?? 0, -45, 45);
        const flipH = asBool(args.flipH) === true;
        const flipV = asBool(args.flipV) === true;
        const trimTransparent = asBool(args.trimTransparent) === true;
        const trimPaddingPercent = clamp(asNumber(args.trimPaddingPercent) ?? 2, 0, 20);
        const explicitCrop = parseNormalizedRectArg(args.crop);
        const rawAspect = asString(args.aspectRatio);
        const aspectRatio: CropAspectId | undefined =
          rawAspect !== undefined && VALID_ASPECT_RATIOS.has(rawAspect)
            ? (rawAspect as CropAspectId)
            : undefined;
        const cutouts: NormalizedRect[] = Array.isArray(args.cutouts)
          ? args.cutouts
              .map((item) => parseNormalizedRectArg(item))
              .filter((r): r is NormalizedRect => r !== undefined)
          : [];

        const rawFormat = asString(args.outputFormat)?.toLowerCase();
        const outputFormat: ImageOutputFormat | undefined =
          rawFormat === 'png' || rawFormat === 'webp' || rawFormat === 'jpeg' ? rawFormat : undefined;

        const state: ImageEditState = {
          ...DEFAULT_IMAGE_EDIT_STATE,
          rotate,
          straighten,
          flipH,
          flipV,
          crop: explicitCrop ?? FULL_CROP,
          cutouts,
        };

        const resolvedAspect = !trimTransparent && explicitCrop === undefined ? aspectRatio : undefined;
        const result = await ctx.bridge.editImageLayer({
          nodeId: target.nodeId,
          label: trimTransparent ? 'EcoBot: Crop Tight to Subject' : 'EcoBot: Crop / Transform Image',
          state,
          ...(trimTransparent ? { trimTransparent: true, trimPaddingPercent } : {}),
          ...(resolvedAspect !== undefined ? { aspectRatio: resolvedAspect } : {}),
          ...(outputFormat !== undefined ? { outputFormat } : {}),
        });

        if (!result.ok) {
          return errResult(callId, 'crop_or_transform_image', result.error ?? 'Crop/transform failed.');
        }
        const nodeName = ctx.store.nodes[target.nodeId]?.name ?? target.nodeId;
        return okResult(
          callId,
          'crop_or_transform_image',
          `Transformed "${nodeName}" from ${result.oldWidth}×${result.oldHeight} to ${result.width}×${result.height}${result.trimmedToSubject ? ' (tight-cropped to subject bounds)' : ''}.`,
          {
            nodeId: target.nodeId,
            oldWidth: result.oldWidth,
            oldHeight: result.oldHeight,
            width: result.width,
            height: result.height,
            rotate,
            straighten,
            flipH,
            flipV,
            trimmedToSubject: result.trimmedToSubject === true,
            aspectRatio: resolvedAspect,
            cutoutCount: cutouts.length,
            format: result.format,
          },
        );
      },
    },
    {
      declaration: {
        name: 'fit_and_center_in_artboard',
        category: 'design',
        description:
          'Deterministically scales and aligns any layer (especially images) inside its owning artboard or a specified artboard using exact math (undoable). Always use this instead of guessing x/y coordinates when asked to center, enlarge, fit, or align a layer inside an artboard.',
        mutatesDocument: true,
        runningLabelFa: 'در حال تنظیم اندازه و چیدمان وسط آرت‌بورد…',
        runningLabelEn: 'Fitting & aligning layer in artboard…',
        parameters: {
          type: 'object',
          properties: {
            nodeId: {
              type: 'string',
              description: 'Optional layer ID or exact name. Defaults to the selected layer or sole image layer.',
            },
            artboardId: {
              type: 'string',
              description: 'Optional target artboard/frame ID or exact name. Defaults to the node parent artboard or first artboard.',
            },
            fit: {
              type: 'string',
              enum: ['contain', 'cover', 'none'],
              description: 'Scaling mode keeping aspect ratio: "contain" (default when fillRatio is set), "cover", or "none".',
            },
            fillRatio: {
              type: 'number',
              description: 'Target fraction of the artboard (0.1..1.0, e.g. 0.78 to make the subject prominently fill 78% of the artboard).',
            },
            alignX: {
              type: 'string',
              enum: ['left', 'center', 'right'],
              description: 'Horizontal alignment inside the artboard (default "center").',
            },
            alignY: {
              type: 'string',
              enum: ['top', 'center', 'bottom'],
              description: 'Vertical alignment inside the artboard (default "center").',
            },
            padding: {
              type: 'number',
              description: 'Edge margin in pixels when aligned to left/right/top/bottom (default 0).',
            },
          },
        },
      },
      execute: (ctx, args, callId) => {
        const rawRef = asString(args.nodeId);
        let nodeId: NodeId | undefined;
        if (rawRef !== undefined) {
          nodeId = resolveSceneNodeId(ctx.store, rawRef);
          if (nodeId === undefined) {
            return errResult(callId, 'fit_and_center_in_artboard', `Layer "${rawRef}" was not found.`);
          }
        } else {
          const selected = ctx.bridge.getSelectedNodeIds?.() ?? [];
          nodeId = selected.find((id) => ctx.store.nodes[id] !== undefined);
          if (nodeId === undefined) {
            const imgs = listImageNodes(ctx.store);
            if (imgs.length === 1) {
              nodeId = imgs[0]!.id as NodeId;
            }
          }
        }
        if (nodeId === undefined) {
          return errResult(
            callId,
            'fit_and_center_in_artboard',
            'Specify nodeId (or select a layer) to fit and align inside an artboard.',
          );
        }
        const node = ctx.store.nodes[nodeId];
        if (node === undefined) {
          return errResult(callId, 'fit_and_center_in_artboard', 'Target layer does not exist.');
        }
        if (node.locked === true) {
          return errResult(callId, 'fit_and_center_in_artboard', `Layer "${node.name}" is locked.`);
        }

        // Resolve target artboard/container
        let containerId: NodeId | undefined;
        const artboardRef = asString(args.artboardId);
        if (artboardRef !== undefined) {
          containerId = resolveSceneNodeId(ctx.store, artboardRef, { preferContainer: true });
          if (containerId === undefined) {
            return errResult(callId, 'fit_and_center_in_artboard', `Artboard "${artboardRef}" was not found.`);
          }
        } else if (node.parent !== null && node.parent !== ctx.store.document.rootId) {
          containerId = node.parent;
        } else {
          const root = ctx.store.nodes[ctx.store.document.rootId];
          containerId = root?.children.find((cid) => {
            const c = ctx.store.nodes[cid];
            return c !== undefined && c.type === 'frame' && c.isArtboard;
          }) ?? root?.children.find((cid) => ctx.store.nodes[cid]?.type === 'frame');
        }

        const container = containerId !== undefined ? ctx.store.nodes[containerId] : undefined;
        if (container === undefined) {
          return errResult(callId, 'fit_and_center_in_artboard', 'No artboard or parent frame found to align inside.');
        }

        const containerW = Math.max(1, container.size.width);
        const containerH = Math.max(1, container.size.height);
        const curW = Math.max(1, node.size.width);
        const curH = Math.max(1, node.size.height);

        const rawRatio = asNumber(args.fillRatio);
        const rawFit = asString(args.fit)?.toLowerCase();
        const fitMode: 'contain' | 'cover' | 'none' =
          rawFit === 'contain' || rawFit === 'cover' || rawFit === 'none'
            ? rawFit
            : rawRatio !== undefined
              ? 'contain'
              : 'none';
        const fillRatio = clamp(rawRatio ?? 0.8, 0.1, 1);
        const padding = Math.max(0, asNumber(args.padding) ?? 0);

        let nextW = curW;
        let nextH = curH;
        if (fitMode !== 'none') {
          const availW = Math.max(1, (containerW - padding * 2) * fillRatio);
          const availH = Math.max(1, (containerH - padding * 2) * fillRatio);
          const scaleX = availW / curW;
          const scaleY = availH / curH;
          const scale = fitMode === 'cover' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
          nextW = Math.max(1, Math.round(curW * scale));
          nextH = Math.max(1, Math.round(curH * scale));
        }

        const rawAlignX = asString(args.alignX)?.toLowerCase();
        const alignX: 'left' | 'center' | 'right' =
          rawAlignX === 'left' || rawAlignX === 'right' ? rawAlignX : 'center';
        const rawAlignY = asString(args.alignY)?.toLowerCase();
        const alignY: 'top' | 'bottom' | 'center' =
          rawAlignY === 'top' || rawAlignY === 'bottom' ? rawAlignY : 'center';

        const localX =
          alignX === 'left'
            ? padding
            : alignX === 'right'
              ? containerW - nextW - padding
              : (containerW - nextW) / 2;
        const localY =
          alignY === 'top'
            ? padding
            : alignY === 'bottom'
              ? containerH - nextH - padding
              : (containerH - nextH) / 2;

        // Compute coordinates in the node's own parent space
        const isDirectChild = node.parent === container.id;
        const nextX = Math.round(isDirectChild ? localX : container.position.x + localX);
        const nextY = Math.round(isDirectChild ? localY : container.position.y + localY);

        const before = {
          x: Math.round(node.position.x),
          y: Math.round(node.position.y),
          width: Math.round(curW),
          height: Math.round(curH),
        };

        ctx.store.update(
          node.id,
          {
            position: { x: nextX, y: nextY },
            size: { width: nextW, height: nextH },
          },
          'EcoBot: Fit & Center in Artboard',
        );

        return okResult(
          callId,
          'fit_and_center_in_artboard',
          `Positioned "${node.name}" inside "${container.name}" (${containerW}×${containerH}) at (${nextX}, ${nextY}) with size ${nextW}×${nextH} [${alignX}/${alignY}, fit: ${fitMode}].`,
          {
            nodeId: node.id,
            artboardId: container.id,
            artboardName: container.name,
            artboardWidth: Math.round(containerW),
            artboardHeight: Math.round(containerH),
            fit: fitMode,
            fillRatio: fitMode === 'none' ? null : fillRatio,
            alignX,
            alignY,
            before,
            after: { x: nextX, y: nextY, width: nextW, height: nextH },
          },
        );
      },
    },
    {
      declaration: {
        name: 'audit_project',
        category: 'inspect',
        description:
          'Runs a fast deterministic audit across Design (empty artboards, invalid sizes, missing image assets, text clipping, outside-bounds layers, duplicate siblings), EcoMotion (deleted track/preset/hit targets, invalid duration, empty clips, duplicate channels, nested click conflicts, invisible triggers), EcoFlow (unwired nodes, overlapping cards, dangling edges, invalid ports, deleted targets/variables/clips, duplicate motion cards, immediate feedback cycles), and EcoCode (balanced JS/TS/CSS syntax, HTML tag sanity, missing ./assets/ or stale blob: URLs, duplicate data-node-id). Use before finalizing complex work or to diagnose project bugs.',
        mutatesDocument: false,
        runningLabelFa: 'در حال بررسی کامل پروژه…',
        runningLabelEn: 'Auditing project…',
        parameters: {
          type: 'object',
          properties: {
            domains: {
              type: 'array',
              description: 'Optional subset of domains to audit: design, ecomotion, ecoflow, ecocode.',
              items: {
                type: 'string',
                enum: ['design', 'ecomotion', 'ecoflow', 'ecocode'],
              },
            },
            focus_node_id: {
              type: 'string',
              description: 'Optional node/artboard ID to scope Design and EcoMotion checks.',
            },
            max_issues: {
              type: 'integer',
              description: 'Maximum number of issues returned (default 40, max 200).',
            },
          },
        },
      },
      execute: (ctx, args, callId) => {
        const rawDomains = asStringArray(args.domains);
        const validDomains = new Set<ProjectAuditDomain>(['design', 'ecomotion', 'ecoflow', 'ecocode']);
        const domains = rawDomains
          ? rawDomains.filter((d): d is ProjectAuditDomain => validDomains.has(d as ProjectAuditDomain))
          : undefined;
        const focusNodeId = asString(args.focus_node_id);
        const maxIssuesRaw = asNumber(args.max_issues);
        const maxIssues =
          maxIssuesRaw !== undefined ? Math.max(1, Math.min(200, Math.round(maxIssuesRaw))) : 40;
        const codeState = ctx.bridge.getCodeState?.();
        const report = auditProject(ctx.store.document, {
          ...(domains !== undefined && domains.length > 0 ? { domains } : {}),
          ...(focusNodeId !== undefined ? { focusNodeId } : {}),
          maxIssues,
          ...(ctx.bridge.hasAsset !== undefined ? { hasAsset: ctx.bridge.hasAsset } : {}),
          ...(codeState !== undefined ? { codeFiles: codeState.files } : {}),
        });
        return okResult(callId, 'audit_project', report.summary, {
          ok: report.ok,
          counts: report.counts,
          byDomain: report.byDomain,
          truncated: report.truncated,
          issues: report.issues,
        });
      },
    },
    {
      declaration: {
        name: 'render_code_asset',
        category: 'design',
        description:
          'Renders procedural SVG or sandboxed HTML/Canvas code into a crisp PNG asset (ideal for rich visuals hard to hand-build with simple shapes, such as realistic night skies, moons, aurora borealis, starfields, atmospheric gradients, or procedural textures). Automatically saves the PNG into the existing Assets panel (document library) and optionally places it as an image layer on an artboard.',
        mutatesDocument: true,
        runningLabelFa: 'در حال ساخت تصویر با کد و ذخیره در Assets…',
        runningLabelEn: 'Rendering visual asset to Assets…',
        timeoutMs: 30000,
        parameters: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Friendly asset & layer name (e.g. "Aurora Night Sky").',
            },
            mode: {
              type: 'string',
              enum: ['svg', 'html'],
              description: 'Use "svg" for crisp vector/gradient/filter scenes (no scripts execute) or "html" for Canvas 2D/procedural scenes rendered in a strict sandbox.',
            },
            code: {
              type: 'string',
              description: 'Complete SVG markup (for mode="svg") or HTML/script containing a <canvas> (for mode="html").',
            },
            width: {
              type: 'integer',
              description: 'Logical width in pixels (16–2048). Defaults to target artboard width or 800.',
            },
            height: {
              type: 'integer',
              description: 'Logical height in pixels (16–2048). Defaults to target artboard height or 600.',
            },
            scale: {
              type: 'number',
              description: 'Pixel density scale factor between 1 and 2 (default 2).',
            },
            background_color: {
              type: 'string',
              description: 'Optional fallback background color (hex/css color). Omit for transparent PNG.',
            },
            placement: {
              type: 'string',
              enum: ['background', 'center', 'library-only'],
              description: 'Where to place the rendered PNG: "background" (back of artboard, full size), "center" (centered on artboard), or "library-only" (save in Assets panel without placing). Default: "center".',
            },
            artboard_id: {
              type: 'string',
              description: 'Optional target artboard ID for placement and default sizing.',
            },
          },
          required: ['name', 'mode', 'code'],
        },
      },
      execute: async (ctx, args, callId) => {
        if (ctx.bridge.renderCodeAsset === undefined) {
          return errResult(
            callId,
            'render_code_asset',
            'Code-to-PNG asset rendering is not available in this environment.',
          );
        }
        const name = asString(args.name) ?? 'Generated Asset';
        const modeRaw = asString(args.mode)?.toLowerCase();
        if (modeRaw !== 'svg' && modeRaw !== 'html') {
          return errResult(callId, 'render_code_asset', 'mode must be "svg" or "html".');
        }
        const code = asRawString(args.code)?.trim() ?? '';
        if (code.length === 0) {
          return errResult(callId, 'render_code_asset', 'code must be a non-empty SVG or HTML string.');
        }

        const placementRaw = asString(args.placement)?.toLowerCase() ?? 'center';
        const placement: 'background' | 'center' | 'library-only' =
          placementRaw === 'background' || placementRaw === 'library-only'
            ? placementRaw
            : 'center';

        const doc = ctx.store.document;
        const rootNode = doc.nodes[doc.rootId];
        const requestedArtboardId = asString(args.artboard_id);
        let targetArtboard: SceneNode | undefined;
        if (requestedArtboardId !== undefined) {
          const candidate = doc.nodes[requestedArtboardId as NodeId];
          if (candidate === undefined || candidate.type !== 'frame') {
            return errResult(
              callId,
              'render_code_asset',
              `Target artboard "${requestedArtboardId}" was not found.`,
            );
          }
          targetArtboard = candidate;
        } else if (rootNode !== undefined) {
          for (const childId of rootNode.children) {
            const child = doc.nodes[childId];
            if (child !== undefined && child.type === 'frame') {
              targetArtboard = child;
              break;
            }
          }
        }

        const defaultW = targetArtboard ? Math.round(targetArtboard.size.width) : 800;
        const defaultH = targetArtboard ? Math.round(targetArtboard.size.height) : 600;
        const width = Math.max(16, Math.min(2048, Math.round(asNumber(args.width) ?? defaultW)));
        const height = Math.max(16, Math.min(2048, Math.round(asNumber(args.height) ?? defaultH)));
        const scale = Math.max(1, Math.min(2, Number(asNumber(args.scale) ?? 2)));
        const backgroundColor = asString(args.background_color);

        const rendered = await ctx.bridge.renderCodeAsset({
          name,
          mode: modeRaw,
          code,
          width,
          height,
          scale,
          ...(backgroundColor !== undefined ? { backgroundColor } : {}),
        });

        if (!rendered.ok || !rendered.assetId) {
          return errResult(
            callId,
            'render_code_asset',
            rendered.error ?? 'Failed to render code asset into PNG.',
          );
        }

        let placedNodeId: NodeId | null = null;
        if (placement !== 'library-only') {
          if (targetArtboard === undefined) {
            return okResult(
              callId,
              'render_code_asset',
              `Rendered "${name}" (${rendered.width ?? width}×${rendered.height ?? height} PNG) and saved it to Assets. No artboard exists yet to place it on.`,
              {
                assetId: rendered.assetId,
                name: rendered.name ?? name,
                width: rendered.width ?? width,
                height: rendered.height ?? height,
                byteLength: rendered.byteLength ?? 0,
                addedToLibrary: rendered.addedToLibrary ?? true,
                placement: 'library-only',
                placedNodeId: null,
              },
            );
          }

          const boardW = targetArtboard.size.width;
          const boardH = targetArtboard.size.height;
          const isBg = placement === 'background';
          const fitScale = isBg
            ? 1
            : Math.min(1, (boardW * 0.9) / width, (boardH * 0.9) / height);
          const layerW = isBg ? boardW : Math.max(1, Math.round(width * fitScale));
          const layerH = isBg ? boardH : Math.max(1, Math.round(height * fitScale));
          const layerX = isBg ? 0 : Math.round((boardW - layerW) / 2);
          const layerY = isBg ? 0 : Math.round((boardH - layerH) / 2);

          const imgNode = createImage({
            name,
            assetId: rendered.assetId,
            assetMetadata: {
              mime: rendered.mime ?? 'image/png',
              byteLength: rendered.byteLength ?? 0,
              width: rendered.width ?? width,
              height: rendered.height ?? height,
            },
            fit: isBg ? 'cover' : 'contain',
            position: { x: layerX, y: layerY },
            size: { width: layerW, height: layerH },
          });

          const added = ctx.store.add(
            imgNode,
            targetArtboard.id,
            isBg ? 0 : undefined,
            `EcoBot: Render asset "${name}"`,
          );
          placedNodeId = added.id;
        }

        return okResult(
          callId,
          'render_code_asset',
          placedNodeId !== null
            ? `Rendered "${name}" (${rendered.width ?? width}×${rendered.height ?? height} PNG), saved to Assets, and placed on "${targetArtboard!.name}" (${placement}).`
            : `Rendered "${name}" (${rendered.width ?? width}×${rendered.height ?? height} PNG) and saved to Assets.`,
          {
            assetId: rendered.assetId,
            name: rendered.name ?? name,
            width: rendered.width ?? width,
            height: rendered.height ?? height,
            byteLength: rendered.byteLength ?? 0,
            addedToLibrary: rendered.addedToLibrary ?? true,
            placement,
            placedNodeId,
            artboardId: targetArtboard?.id ?? null,
          },
        );
      },
    },
  ];

  // Wrap every tool so even direct/local invocations get automatic argument sanitization.
  return rawTools.map((tool) => ({
    declaration: tool.declaration,
    ...(tool.isDestructive !== undefined
      ? {
          isDestructive: (ctx, args) => tool.isDestructive!(ctx, sanitizeToolCallArgs(args)),
        }
      : {}),
    execute: (ctx, args, callId) => tool.execute(ctx, sanitizeToolCallArgs(args), callId),
  }));
}

export function findRegisteredTool(
  registry: readonly EcoBotRegisteredTool[],
  name: string,
): EcoBotRegisteredTool | undefined {
  return registry.find((t) => t.declaration.name === name);
}

export function checkDestructiveReason(
  registry: readonly EcoBotRegisteredTool[],
  ctx: EcoBotToolContext,
  call: EcoBotToolCall,
): string | null {
  const tool = findRegisteredTool(registry, call.name);
  if (tool?.isDestructive === undefined) return null;
  return tool.isDestructive(ctx, sanitizeToolCallArgs(call.args));
}
