import { Emitter } from '../events/emitter';
import { History, type HistoryEntry } from '../history/history';
import { AssetStore } from '../assets/asset-store';
import {
  buildStudioContainerWrite,
  openStudioContainer,
  openStudioContainerRanged,
  type ContainerByteReader,
  type RangedOpenOptions,
  type StudioContainerLayout,
  type StudioContainerWrite,
} from './container';
import type { SaveTrace } from './save-trace';
import { saveLegacyDocument } from './legacy';
import { HistoryAssetRegistry } from '../history/assets';
import {
  captureHistoryDelta,
  restoreHistoryDelta,
} from '../history/payload';
import type { NodeId, VariableId } from '../scene/ids';
import { createId, idOrdinal, reserveIdCounter } from '../scene/ids';
import {
  connectEcoFlowEdge,
  createEcoFlowNode,
  createEmptyEcoFlowGraph,
  createMotionAssetFromNode,
  type EcoFlowCamera,
  type EcoFlowEdge,
  type EcoFlowGraph,
  type EcoFlowGroup,
  type EcoFlowGroupColor,
  type EcoFlowNode,
  type EcoFlowNodeKind,
  type MotionAsset,
} from '../prototype/ecoflow';
import {
  autoLayoutEcoFlowGraph,
  computeEcoFlowGroupBounds,
  createEcoFlowGroup,
} from '../prototype/ecoflowLayout';
import {
  isAutoLayoutFrame,
  isContainer,
  withPathMirrors,
  type FrameNode,
  type LayoutMode,
  type NodeEffects,
  type PathContour,
  type PathNode,
  type PathPoint,
  type SceneNode,
  type Size,
} from '../scene/node';
import { assertValidPaint } from '../scene/paint';
import type { ShapeKind } from '../scene/shapes';
import { shapeContours } from '../scene/shapes';
import { createFrame, createPath } from '../scene/factory';
import {
  ancestorsOf,
  canReparent,
  descendantsOf,
  localMatrix,
  requireNode,
  topLevelIds,
  worldMatrix,
  type NodeMap,
} from '../scene/scene';
import { commonParentForSelection, groupSelection, scaleGroupToSize } from './group';
import {
  childLayoutBounds,
  collectAffectedAutoLayoutFrames,
  collectConstraintResizeWrites,
  inferAutoLayoutForFrame,
  inferAutoLayoutFromChildren,
  syncAutoLayoutFrames,
  type AutoLayoutTextMeasure,
  type LayoutSeed,
} from '../layout/autolayout';
import type { Vec2 } from '../math/vec2';
import { applyToPoint, applyToVector, IDENTITY, rotation as rotationMatrix, toInversePoint } from '../math/matrix';
import {
  applyComponentDelta,
  applyComponentWrites,
  applyDelta,
  applyFlowDelta,
  applyFlowWrites,
  applyVariableDelta,
  applyVariableWrites,
  applyWrites,
  mergeComponentsInto,
  mergeFlowsInto,
  mergeInto,
  mergeVariablesInto,
  type MutableComponentDelta,
  type MutableDelta,
  type MutableFlowDelta,
  type MutableVariableDelta,
} from './delta';
import {
  createPrototypeFlow,
  createPrototypeInteraction,
  normalizePrototypeSettings,
  type PrototypeEasing,
  type PrototypeFlow,
  type PrototypeFlowMap,
  type PrototypeInteraction,
  type PrototypeSettings,
} from '../prototype/prototype';
import {
  captureMotionSnapshot,
  clipDurationMs,
  cloneMotionSnapshotMap,
  cloneNodeForMotionSnapshot,
  createChannelMotionClip,
  createChannelMotionTimeline,
  createDefaultMotionTimeline,
  createDefaultReverseTrackForKeyframes,
  createMotionClipFromSnapshot,
  evaluateMotionAtTime,
  getMotionClip,
  getMotionClips,
  getMotionTrackKeyframes,
  motionDurationMs,
  normalizeMotionTimeline,
  resolveEffectiveLayerBar,
  sortMotionKeyframes,
  type MotionClip,
  trimUnusedChannelTracks,
  type MotionKeyframe,
  type MotionLayerBar,
  type MotionPlaybackMode,
  type MotionTimeline,
  type MotionTrackKind,
  type MotionTrigger,
  type MotionWorkArea,
} from '../prototype/motion';
import {
  buildPresetBlockKeyframes,
  type MotionPresetBlock,
} from '../prototype/motionPresets';
import {
  extractChannelValue,
  removeChannelKeyframe as removeChannelKeyframeFromTracks,
  removeChannelKeyframes as removeChannelKeyframesFromTracks,
  shiftChannelKeyframes as shiftChannelKeyframesInTracks,
  updateChannelKeyframe as updateChannelKeyframeInTracks,
  upsertChannelKeyframe as upsertChannelKeyframeInTracks,
  type ChannelDiffEntry,
  type MotionChannelTrack,
  type MotionChannelValue,
  type MotionPropertyChannel,
  type MotionSpringConfig,
} from '../prototype/channelMotion';
import {
  componentForRoot,
  type ComponentDefinition,
  type ComponentId,
} from './component';
import {
  createDocument,
  type DesignDocument,
  type LibraryEntry,
} from './document';
import { DOCUMENT_FORMAT, loadDocument, saveDocument } from './persistence';
import {
  applyGroupBoundsWrite,
  collectAffectedGroups,
  computeGroupBoundsWrite,
} from './group-bounds';
import {
  assertVariableValue,
  isVariableBindingKey,
  isVariableType,
  resolveVariable,
  variableTypeForBinding,
  type CreateVariableInput,
  type VariableBindingKey,
  type VariableDefinition,
  type VariablePatch,
  type VariablePrimitive,
  type VariableType,
} from './variables';
import {
  compareInstanceStructure,
  type InstanceStructureStatus,
  type InstanceStructureSyncResult,
  type StructuralConflictPolicy,
  type StructuralSyncConflict,
} from './structure';
import { cloneSubtree, DUPLICATE_OFFSET } from './duplicate';
import { runDestructiveBoolean, type BooleanOperation } from '../boolean/adapter';
import type { AdaptiveFlattenOptions } from '../boolean/geometry';

type QueuedHistoryAction = 'undo' | 'redo';

/** `Partial<A | B>` distributes over a union only via a distributive helper. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * A property patch for any node. `id` and `type` are intentionally immutable —
 * changing a node's type means replacing the node, not mutating it.
 *
 * `parent` and `children` are excluded on purpose: the flat map and the
 * parent/children links must always be written together, and only `add`,
 * `move`, `remove` and `reorder` know how to do that. Letting a patch rewrite
 * one side of the relationship would silently corrupt the tree (dangling ids,
 * orphans, cycles), so `update` rejects those keys at runtime as well.
 */
export type NodePatch = Partial<DistributiveOmit<SceneNode, 'id' | 'type' | 'parent' | 'children'>>;

export interface StoreBooleanOptions extends AdaptiveFlattenOptions {
  readonly outputName?: string;
}

export interface StoreChange {
  readonly label: string;
  readonly document: DesignDocument;
  /** Ids created, updated or removed by this change (for render invalidation). */
  readonly affected: readonly NodeId[];
  /** Optional map of nodeId -> patch keys explicitly written by update/updateMany/setPositions. */
  readonly writtenFields?: Readonly<Record<NodeId, readonly string[]>>;
}

export interface DocumentStoreOptions {
  document?: DesignDocument;
  historyLimit?: number;
  /** Runtime asset source/decode owner; injectable for tests and shell adapters. */
  assetStore?: AssetStore;
  /** Deep-freeze snapshots to expose accidental mutation during development/tests. */
  freezeSnapshots?: boolean;
  /** Optional browser font metrics for Auto Layout text wrapping. */
  textMeasure?: AutoLayoutTextMeasure;
}

export type DocumentStorageKind = 'memory' | 'legacy-json' | 'studio-json' | 'studio-container';
export type DocumentSavePayload = string | Blob;

export interface AssetHydrationFailure {
  readonly nodeId: NodeId;
  readonly message: string;
}

export interface AssetHydrationReport {
  readonly hydrated: readonly NodeId[];
  readonly failures: readonly AssetHydrationFailure[];
}

function copyArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function dataUrlToBlob(source: string): Blob {
  const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i.exec(source);
  if (match === null) throw new Error('legacy image source is not a valid data URL');
  const mime = match[1] || 'application/octet-stream';
  const payload = match[3] ?? '';
  if (match[2] !== undefined) {
    try {
      const binary = globalThis.atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      return new Blob([copyArrayBuffer(bytes)], { type: mime });
    } catch (error) {
      const detail = error instanceof Error ? `: ${error.message}` : '';
      throw new Error(`legacy image source has an invalid data URL payload${detail}`);
    }
  }
  try {
    return new Blob([decodeURIComponent(payload)], { type: mime });
  } catch (error) {
    const detail = error instanceof Error ? `: ${error.message}` : '';
    throw new Error(`legacy image source has an invalid data URL payload${detail}`);
  }
}

function dataUrlMime(source: string): string {
  return /^data:([^;,]+)/i.exec(source)?.[1] ?? 'application/octet-stream';
}

/** Folds radians into (-π, π] so reparented rotations stay inspector-sane. */
function normalizeAngle(radians: number): number {
  const tau = Math.PI * 2;
  return ((((radians + Math.PI) % tau) + tau) % tau) - Math.PI;
}

function insertAt<T>(items: readonly T[], value: T, index?: number): T[] {
  const copy = items.slice();
  const at =
    index === undefined ? copy.length : Math.max(0, Math.min(Math.trunc(index), copy.length));
  copy.splice(at, 0, value);
  return copy;
}

function assertFinite(value: number, what: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${what} must be a finite number, got ${value}`);
  }
}

function validatePathPoints(value: readonly PathPoint[], what = 'points'): void {
  if (value.length < 2) throw new RangeError(`${what} must contain at least two points`);
  value.forEach((point, index) => {
    assertFinite(point.x, `${what}[${index}].x`);
    assertFinite(point.y, `${what}[${index}].y`);
    if (point.handleIn !== undefined) {
      assertFinite(point.handleIn.x, `${what}[${index}].handleIn.x`);
      assertFinite(point.handleIn.y, `${what}[${index}].handleIn.y`);
    }
    if (point.handleOut !== undefined) {
      assertFinite(point.handleOut.x, `${what}[${index}].handleOut.x`);
      assertFinite(point.handleOut.y, `${what}[${index}].handleOut.y`);
    }
  });
}

function validatePathContours(value: readonly PathContour[], what = 'contours'): void {
  if (value.length === 0) throw new RangeError(`${what} must contain at least one contour`);
  value.forEach((contour, index) => {
    validatePathPoints(contour.points, `${what}[${index}].points`);
    if (typeof contour.closed !== 'boolean') {
      throw new TypeError(`${what}[${index}].closed must be a boolean`);
    }
  });
}

/** Returns the nearest artboard ancestor, or null for the Pasteboard. */
function artboardOwnerInStore(nodes: NodeMap, id: NodeId): NodeId | null {
  const node = nodes[id];
  if (node?.type === 'frame' && node.isArtboard === true) return id;
  for (const ancestor of ancestorsOf(nodes, id)) {
    const candidate = nodes[ancestor];
    if (candidate?.type === 'frame' && candidate.isArtboard === true) return ancestor;
  }
  return null;
}

/**
 * Instance placement is an invariant, not merely a canvas affordance: every
 * new or duplicated instance member must stay within one artboard, and a
 * member clone must remain linked under its own instance root.
 */
function assertValidInstancePlacement(
  nodes: NodeMap,
  node: SceneNode,
  parentId: NodeId,
): void {
  if (node.instanceId === undefined) return;
  if (node.instanceOf === undefined && nodes[parentId]?.instanceId !== node.instanceId) {
    throw new Error(`Instance member ${node.id} must remain under its instance root`);
  }
  const targetOwner = artboardOwnerInStore(nodes, parentId);
  if (targetOwner === null) {
    throw new Error(`Instance ${node.id} must be placed inside an artboard`);
  }
  if (node.parent !== null) {
    const currentOwner = artboardOwnerInStore(nodes, node.parent);
    if (currentOwner !== null && currentOwner !== targetOwner) {
      throw new Error(`Instance ${node.id} cannot move between artboards`);
    }
  }
}

/** Moving a container must not smuggle an Instance across an Artboard boundary. */
function assertValidInstanceSubtreeMove(
  nodes: NodeMap,
  id: NodeId,
  parentId: NodeId,
): void {
  const members = descendantsOf(nodes, id, true).filter(
    (memberId) => nodes[memberId]?.instanceId !== undefined,
  );
  if (members.length === 0) return;
  const targetOwner = artboardOwnerInStore(nodes, parentId);
  const member = nodes[members[0] as NodeId];
  if (targetOwner === null) {
    throw new Error(`Instance ${member?.id ?? id} must be placed inside an artboard`);
  }
  for (const memberId of members) {
    const instanceMember = nodes[memberId];
    const currentOwner =
      instanceMember?.parent === null || instanceMember?.parent === undefined
        ? null
        : artboardOwnerInStore(nodes, instanceMember.parent);
    if (currentOwner === null || currentOwner !== targetOwner) {
      throw new Error(`Instance ${instanceMember?.id ?? memberId} cannot move between artboards`);
    }
  }
}

/**
 * Axis-aligned bounds of the contour POINTS in node-local units, handles
 * excluded — the recovery heuristics only need to know whether the ink still
 * spans a live area or has collapsed onto a line/point.
 */
function pathContourBounds(contours: readonly PathContour[]): Size {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const contour of contours) {
    for (const point of contour.points) {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return { width: 0, height: 0 };
  return { width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

/** Below this span (local units) a contour axis counts as collapsed. */
const CONTOUR_RECOVERY_EPSILON = 0.01;

/**
 * Validates the numeric fields of a patch and normalises the ones with a
 * well-defined canonical form (opacity clamps to 0..1, negative corner radii
 * clamp to 0). Non-finite numbers are rejected loudly: a single NaN would
 * otherwise poison every matrix, bounds check and cull test downstream.
 */
function sanitizePatch(patch: NodePatch): NodePatch {
  if ('parent' in patch || 'children' in patch) {
    throw new Error(
      'Structural fields are not patchable: use add/move/remove/reorder to change parent or children',
    );
  }
  if (patch.variableBindings !== undefined) {
    for (const [key, variableId] of Object.entries(patch.variableBindings)) {
      if (!isVariableBindingKey(key) || typeof variableId !== 'string' || variableId.length === 0) {
        throw new TypeError(`Invalid variable binding: ${key}`);
      }
    }
  }

  const { position, size, rotation, opacity, cornerRadius } = patch;
  const textPatch = patch as Partial<{
    text: unknown;
    autoSize: unknown;
    fontFamily: unknown;
    fontSize: unknown;
    fontWeight: unknown;
    fontStyle: unknown;
    lineHeight: unknown;
    letterSpacing: unknown;
    paragraphSpacing: unknown;
    textAlign: unknown;
    verticalAlign: unknown;
    verticalTrim: unknown;
    textDecoration: unknown;
    textTransform: unknown;
    textDirection: unknown;
    color: unknown;
  }>;
  if (textPatch.text !== undefined && typeof textPatch.text !== 'string') {
    throw new TypeError('text must be a string');
  }
  if (
    textPatch.fontFamily !== undefined &&
    (typeof textPatch.fontFamily !== 'string' || textPatch.fontFamily.trim().length === 0)
  ) {
    throw new TypeError('fontFamily must be a non-empty string');
  }
  for (const [key, value] of [
    ['fontSize', textPatch.fontSize],
    ['fontWeight', textPatch.fontWeight],
    ['lineHeight', textPatch.lineHeight],
  ] as const) {
    if (value === undefined) continue;
    assertFinite(value as number, key);
    if ((value as number) <= 0) throw new RangeError(`${key} must be greater than zero`);
  }
  if (textPatch.letterSpacing !== undefined) assertFinite(textPatch.letterSpacing as number, 'letterSpacing');
  if (textPatch.paragraphSpacing !== undefined) {
    assertFinite(textPatch.paragraphSpacing as number, 'paragraphSpacing');
    if ((textPatch.paragraphSpacing as number) < 0) {
      throw new RangeError('paragraphSpacing must be non-negative');
    }
  }
  if (
    textPatch.autoSize !== undefined &&
    !['auto-width', 'auto-height', 'fixed'].includes(textPatch.autoSize as string)
  ) {
    throw new TypeError('autoSize has an unsupported value');
  }
  if (
    textPatch.fontStyle !== undefined &&
    !['normal', 'italic'].includes(textPatch.fontStyle as string)
  ) {
    throw new TypeError('fontStyle has an unsupported value');
  }
  if (
    textPatch.textAlign !== undefined &&
    !['left', 'center', 'right'].includes(textPatch.textAlign as string)
  ) {
    throw new TypeError('textAlign has an unsupported value');
  }
  if (
    textPatch.verticalAlign !== undefined &&
    !['top', 'middle', 'bottom'].includes(textPatch.verticalAlign as string)
  ) {
    throw new TypeError('verticalAlign has an unsupported value');
  }
  if (
    textPatch.verticalTrim !== undefined &&
    !['none', 'cap'].includes(textPatch.verticalTrim as string)
  ) {
    throw new TypeError('verticalTrim has an unsupported value');
  }
  if (
    textPatch.textDecoration !== undefined &&
    !['none', 'underline', 'line-through'].includes(textPatch.textDecoration as string)
  ) {
    throw new TypeError('textDecoration has an unsupported value');
  }
  if (
    textPatch.textTransform !== undefined &&
    !['none', 'uppercase', 'lowercase', 'capitalize'].includes(textPatch.textTransform as string)
  ) {
    throw new TypeError('textTransform has an unsupported value');
  }
  if (
    textPatch.textDirection !== undefined &&
    !['auto', 'ltr', 'rtl'].includes(textPatch.textDirection as string)
  ) {
    throw new TypeError('textDirection has an unsupported value');
  }
  if (
    textPatch.color !== undefined &&
    (typeof textPatch.color !== 'string' || textPatch.color.trim().length === 0)
  ) {
    throw new TypeError('color must be a non-empty string');
  }
  const pathPatch = patch as Partial<{
    points: readonly PathPoint[];
    closed: boolean;
    contours: readonly PathContour[];
  }>;
  if (pathPatch.points !== undefined) validatePathPoints(pathPatch.points, 'points');
  if (pathPatch.contours !== undefined) validatePathContours(pathPatch.contours);
  if (pathPatch.closed !== undefined && typeof pathPatch.closed !== 'boolean') {
    throw new TypeError('closed must be a boolean');
  }
  if (
    (patch as Partial<{ capStyle: unknown }>).capStyle !== undefined &&
    !['butt', 'round', 'projecting'].includes(
      (patch as Partial<{ capStyle: unknown }>).capStyle as string,
    )
  ) {
    throw new TypeError('capStyle has an unsupported value');
  }
  if (patch.effects !== undefined) {
    validateEffectsPatch(patch.effects);
  }
  if (patch.fills !== undefined) {
    if (!Array.isArray(patch.fills)) {
      throw new TypeError('fills must be an array of paints');
    }
    // Every paint is structurally validated — solid or gradient — so a NaN
    // stop position or an unknown gradient type dies here, never in the
    // renderer's gradient arithmetic.
    patch.fills.forEach((paint, index) => assertValidPaint(paint, `fills[${index}]`));
  }
  if (position !== undefined) {
    assertFinite(position.x, 'position.x');
    assertFinite(position.y, 'position.y');
  }
  if (size !== undefined) {
    assertFinite(size.width, 'size.width');
    assertFinite(size.height, 'size.height');
    if (size.width < 0 || size.height < 0) {
      throw new RangeError(
        `size must be non-negative, got ${size.width}x${size.height}`,
      );
    }
  }
  if (rotation !== undefined) assertFinite(rotation, 'rotation');
  if (opacity !== undefined) assertFinite(opacity, 'opacity');
  if (cornerRadius !== undefined) assertFinite(cornerRadius, 'cornerRadius');
  if (patch.cornerRadii !== undefined) {
    const radii = patch.cornerRadii;
    if (!Array.isArray(radii) || radii.length !== 4) {
      throw new TypeError('cornerRadii must be an array of four numbers');
    }
    radii.forEach((radius, index) => {
      if (typeof radius !== 'number' || !Number.isFinite(radius)) {
        throw new TypeError(`cornerRadii[${index}] must be a finite number`);
      }
    });
  }

  const layoutPatch = patch as Partial<{
    layoutMode: unknown;
    gridColumns: unknown;
    gridRows: unknown;
    primaryAxisAlignItems: unknown;
    counterAxisAlignItems: unknown;
    counterAxisAlignContent: unknown;
    layoutReverse: unknown;
    itemSpacing: unknown;
    counterAxisSpacing: unknown;
    padding: unknown;
    layoutSizingHorizontal: unknown;
    layoutSizingVertical: unknown;
    layoutWidthPercent: unknown;
    layoutHeightPercent: unknown;
    gridColumnSpan: unknown;
    gridRowSpan: unknown;
    layoutPositioning: unknown;
    layoutAlignSelf: unknown;
    layoutGrow: unknown;
    minWidth: unknown;
    maxWidth: unknown;
    minHeight: unknown;
    maxHeight: unknown;
    layoutBaseSize: unknown;
    constraints: unknown;
  }>;
  if (
    layoutPatch.layoutMode !== undefined &&
    !['none', 'horizontal', 'vertical', 'wrap', 'grid'].includes(layoutPatch.layoutMode as string)
  ) {
    throw new TypeError('layoutMode has an unsupported value');
  }
  if (layoutPatch.gridColumns !== undefined) {
    assertFinite(layoutPatch.gridColumns as number, 'gridColumns');
    const gc = layoutPatch.gridColumns as number;
    if (!Number.isInteger(gc) || gc < 1 || gc > 12) {
      throw new RangeError(`gridColumns must be an integer between 1 and 12, got ${gc}`);
    }
  }
  if (layoutPatch.gridRows !== undefined) {
    assertFinite(layoutPatch.gridRows as number, 'gridRows');
    const gr = layoutPatch.gridRows as number;
    if (!Number.isInteger(gr) || gr < 1) {
      throw new RangeError(`gridRows must be a positive integer, got ${gr}`);
    }
  }
  if (layoutPatch.layoutWidthPercent !== undefined) {
    assertFinite(layoutPatch.layoutWidthPercent as number, 'layoutWidthPercent');
    const pct = layoutPatch.layoutWidthPercent as number;
    if (pct <= 0 || pct > 100) {
      throw new RangeError(`layoutWidthPercent must be in (0, 100], got ${pct}`);
    }
  }
  if (layoutPatch.layoutHeightPercent !== undefined) {
    assertFinite(layoutPatch.layoutHeightPercent as number, 'layoutHeightPercent');
    const pct = layoutPatch.layoutHeightPercent as number;
    if (pct <= 0 || pct > 100) {
      throw new RangeError(`layoutHeightPercent must be in (0, 100], got ${pct}`);
    }
  }
  if (layoutPatch.gridColumnSpan !== undefined) {
    assertFinite(layoutPatch.gridColumnSpan as number, 'gridColumnSpan');
    const cs = layoutPatch.gridColumnSpan as number;
    if (!Number.isInteger(cs) || cs < 1) {
      throw new RangeError(`gridColumnSpan must be a positive integer, got ${cs}`);
    }
  }
  if (layoutPatch.gridRowSpan !== undefined) {
    assertFinite(layoutPatch.gridRowSpan as number, 'gridRowSpan');
    const rs = layoutPatch.gridRowSpan as number;
    if (!Number.isInteger(rs) || rs < 1) {
      throw new RangeError(`gridRowSpan must be a positive integer, got ${rs}`);
    }
  }
  if (
    layoutPatch.primaryAxisAlignItems !== undefined &&
    !['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'].includes(
      layoutPatch.primaryAxisAlignItems as string,
    )
  ) {
    throw new TypeError('primaryAxisAlignItems has an unsupported value');
  }
  if (
    layoutPatch.counterAxisAlignItems !== undefined &&
    !['start', 'center', 'end', 'stretch'].includes(
      layoutPatch.counterAxisAlignItems as string,
    )
  ) {
    throw new TypeError('counterAxisAlignItems has an unsupported value');
  }
  if (
    layoutPatch.counterAxisAlignContent !== undefined &&
    !['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'].includes(
      layoutPatch.counterAxisAlignContent as string,
    )
  ) {
    throw new TypeError('counterAxisAlignContent has an unsupported value');
  }
  if (layoutPatch.layoutReverse !== undefined && typeof layoutPatch.layoutReverse !== 'boolean') {
    throw new TypeError('layoutReverse must be a boolean');
  }
  if (
    layoutPatch.layoutAlignSelf !== undefined &&
    !['auto', 'start', 'center', 'end', 'stretch'].includes(
      layoutPatch.layoutAlignSelf as string,
    )
  ) {
    throw new TypeError('layoutAlignSelf has an unsupported value');
  }
  if (layoutPatch.layoutGrow !== undefined) {
    assertFinite(layoutPatch.layoutGrow as number, 'layoutGrow');
    if ((layoutPatch.layoutGrow as number) <= 0) {
      throw new RangeError(`layoutGrow must be positive, got ${layoutPatch.layoutGrow as number}`);
    }
  }
  if (layoutPatch.itemSpacing !== undefined) {
    assertFinite(layoutPatch.itemSpacing as number, 'itemSpacing');
  }
  if (layoutPatch.counterAxisSpacing !== undefined) {
    assertFinite(layoutPatch.counterAxisSpacing as number, 'counterAxisSpacing');
  }
  for (const [key, value] of [
    ['minWidth', layoutPatch.minWidth],
    ['maxWidth', layoutPatch.maxWidth],
    ['minHeight', layoutPatch.minHeight],
    ['maxHeight', layoutPatch.maxHeight],
  ] as const) {
    if (value === undefined) continue;
    assertFinite(value as number, key);
    if ((value as number) < 0) {
      throw new RangeError(`${key} must be non-negative, got ${value as number}`);
    }
  }
  if (
    layoutPatch.minWidth !== undefined &&
    layoutPatch.maxWidth !== undefined &&
    (layoutPatch.maxWidth as number) > 0 &&
    (layoutPatch.minWidth as number) > (layoutPatch.maxWidth as number)
  ) {
    throw new RangeError(
      `minWidth (${layoutPatch.minWidth as number}) cannot exceed maxWidth (${layoutPatch.maxWidth as number})`,
    );
  }
  if (
    layoutPatch.minHeight !== undefined &&
    layoutPatch.maxHeight !== undefined &&
    (layoutPatch.maxHeight as number) > 0 &&
    (layoutPatch.minHeight as number) > (layoutPatch.maxHeight as number)
  ) {
    throw new RangeError(
      `minHeight (${layoutPatch.minHeight as number}) cannot exceed maxHeight (${layoutPatch.maxHeight as number})`,
    );
  }
  if (layoutPatch.layoutBaseSize !== undefined) {
    if (
      typeof layoutPatch.layoutBaseSize !== 'object' ||
      layoutPatch.layoutBaseSize === null ||
      Array.isArray(layoutPatch.layoutBaseSize)
    ) {
      throw new TypeError('layoutBaseSize must be an object');
    }
    const lbs = layoutPatch.layoutBaseSize as Record<string, unknown>;
    if (lbs.width !== undefined) {
      assertFinite(lbs.width as number, 'layoutBaseSize.width');
      if ((lbs.width as number) < 0) {
        throw new RangeError('layoutBaseSize.width must be non-negative');
      }
    }
    if (lbs.height !== undefined) {
      assertFinite(lbs.height as number, 'layoutBaseSize.height');
      if ((lbs.height as number) < 0) {
        throw new RangeError('layoutBaseSize.height must be non-negative');
      }
    }
  }
  if (layoutPatch.padding !== undefined) {
    const pad = layoutPatch.padding;
    if (!Array.isArray(pad) || pad.length !== 4) {
      throw new TypeError('padding must be an array of four numbers');
    }
    pad.forEach((p, index) => {
      if (typeof p !== 'number' || !Number.isFinite(p)) {
        throw new TypeError(`padding[${index}] must be a finite number`);
      }
    });
  }
  if (
    layoutPatch.layoutSizingHorizontal !== undefined &&
    !['fixed', 'hug', 'fill', 'percent'].includes(layoutPatch.layoutSizingHorizontal as string)
  ) {
    throw new TypeError('layoutSizingHorizontal has an unsupported value');
  }
  if (
    layoutPatch.layoutSizingVertical !== undefined &&
    !['fixed', 'hug', 'fill', 'percent'].includes(layoutPatch.layoutSizingVertical as string)
  ) {
    throw new TypeError('layoutSizingVertical has an unsupported value');
  }
  if (
    layoutPatch.layoutPositioning !== undefined &&
    !['auto', 'absolute'].includes(layoutPatch.layoutPositioning as string)
  ) {
    throw new TypeError('layoutPositioning has an unsupported value');
  }
  if (layoutPatch.constraints !== undefined) {
    if (
      typeof layoutPatch.constraints !== 'object' ||
      layoutPatch.constraints === null ||
      Array.isArray(layoutPatch.constraints)
    ) {
      throw new TypeError('constraints must be an object');
    }
    const c = layoutPatch.constraints as Record<string, unknown>;
    if (!['left', 'right', 'left-right', 'center', 'scale'].includes(c.horizontal as string)) {
      throw new TypeError('constraints.horizontal has an unsupported value');
    }
    if (!['top', 'bottom', 'top-bottom', 'center', 'scale'].includes(c.vertical as string)) {
      throw new TypeError('constraints.vertical has an unsupported value');
    }
  }

  return {
    ...patch,
    ...(opacity === undefined ? null : { opacity: Math.max(0, Math.min(1, opacity)) }),
    ...(cornerRadius === undefined || cornerRadius >= 0 ? null : { cornerRadius: 0 }),
    ...(patch.cornerRadii === undefined
      ? null
      : {
          cornerRadii: patch.cornerRadii.map((radius) => Math.max(0, radius)) as [
            number,
            number,
            number,
            number,
          ],
        }),
    ...(layoutPatch.counterAxisSpacing === undefined
      ? null
      : { counterAxisSpacing: Math.max(0, layoutPatch.counterAxisSpacing as number) }),
    ...(layoutPatch.padding === undefined
      ? null
      : {
          padding: (layoutPatch.padding as readonly number[]).map((p) => Math.max(0, p)) as [
            number,
            number,
            number,
            number,
          ],
        }),
  };
}

/**
 * Applies the same layout invariants used by patch updates to a complete
 * SceneNode before it enters the live document. `add()` historically accepted
 * malformed min/max/base-size fields and only `saveDocument()` rejected them,
 * leaving an invalid in-memory document that the solver could still consume.
 */
function validateNodeLayoutFields(node: SceneNode): void {
  const frame = node.type === 'frame' ? node : undefined;
  const patch: NodePatch = {
    ...(frame?.layoutMode !== undefined ? { layoutMode: frame.layoutMode } : {}),
    ...(frame?.gridColumns !== undefined ? { gridColumns: frame.gridColumns } : {}),
    ...(frame?.gridRows !== undefined ? { gridRows: frame.gridRows } : {}),
    ...(frame?.primaryAxisAlignItems !== undefined
      ? { primaryAxisAlignItems: frame.primaryAxisAlignItems }
      : {}),
    ...(frame?.counterAxisAlignItems !== undefined
      ? { counterAxisAlignItems: frame.counterAxisAlignItems }
      : {}),
    ...(frame?.counterAxisAlignContent !== undefined
      ? { counterAxisAlignContent: frame.counterAxisAlignContent }
      : {}),
    ...(frame?.layoutReverse !== undefined ? { layoutReverse: frame.layoutReverse } : {}),
    ...(frame?.itemSpacing !== undefined ? { itemSpacing: frame.itemSpacing } : {}),
    ...(frame?.counterAxisSpacing !== undefined
      ? { counterAxisSpacing: frame.counterAxisSpacing }
      : {}),
    ...(frame?.padding !== undefined ? { padding: frame.padding } : {}),
    ...(node.layoutSizingHorizontal !== undefined
      ? { layoutSizingHorizontal: node.layoutSizingHorizontal }
      : {}),
    ...(node.layoutSizingVertical !== undefined
      ? { layoutSizingVertical: node.layoutSizingVertical }
      : {}),
    ...(node.layoutWidthPercent !== undefined
      ? { layoutWidthPercent: node.layoutWidthPercent }
      : {}),
    ...(node.layoutHeightPercent !== undefined
      ? { layoutHeightPercent: node.layoutHeightPercent }
      : {}),
    ...(node.gridColumnSpan !== undefined ? { gridColumnSpan: node.gridColumnSpan } : {}),
    ...(node.gridRowSpan !== undefined ? { gridRowSpan: node.gridRowSpan } : {}),
    ...(node.layoutPositioning !== undefined
      ? { layoutPositioning: node.layoutPositioning }
      : {}),
    ...(node.layoutAlignSelf !== undefined ? { layoutAlignSelf: node.layoutAlignSelf } : {}),
    ...(node.layoutGrow !== undefined ? { layoutGrow: node.layoutGrow } : {}),
    ...(node.minWidth !== undefined ? { minWidth: node.minWidth } : {}),
    ...(node.maxWidth !== undefined ? { maxWidth: node.maxWidth } : {}),
    ...(node.minHeight !== undefined ? { minHeight: node.minHeight } : {}),
    ...(node.maxHeight !== undefined ? { maxHeight: node.maxHeight } : {}),
    ...(node.layoutBaseSize !== undefined ? { layoutBaseSize: node.layoutBaseSize } : {}),
    ...(node.constraints !== undefined ? { constraints: node.constraints } : {}),
  };
  sanitizePatch(patch);
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  // Small value objects (position, size) are replaced wholesale by callers, so a
  // fresh-but-identical object must still count as "unchanged". Arrays (fills,
  // strokes) compare by reference: replacing one is always a real change.
  if (
    typeof a === 'object' &&
    a !== null &&
    typeof b === 'object' &&
    b !== null &&
    !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every((k) => Object.is(left[k], right[k]));
  }
  return false;
}

/** True when every patched field already holds an equal value. */
function isNoopPatch(current: SceneNode, patch: NodePatch): boolean {
  const record = current as unknown as Record<string, unknown>;
  return Object.entries(patch).every(([key, value]) => valuesEqual(record[key], value));
}

/**
 * Validates an `effects` patch value. `undefined` clears every effect; a
 * present object may carry either effect; each field is range-checked so a
 * NaN radius can never poison the renderer's padding arithmetic.
 */
function validateEffectsPatch(effects: unknown): void {
  if (effects === undefined) return;
  if (typeof effects !== 'object' || effects === null || Array.isArray(effects)) {
    throw new TypeError('effects must be an object or undefined');
  }
  const record = effects as Record<string, unknown>;
  const unknownKeys = Object.keys(record).filter(
    (key) => key !== 'dropShadow' && key !== 'layerBlur' && key !== 'backgroundBlur',
  );
  if (unknownKeys.length > 0) {
    throw new TypeError(`effects has unsupported keys: ${unknownKeys.join(', ')}`);
  }
  if (record.dropShadow !== undefined) {
    if (typeof record.dropShadow !== 'object' || record.dropShadow === null) {
      throw new TypeError('effects.dropShadow must be an object');
    }
    const shadow = record.dropShadow as Record<string, unknown>;
    if (typeof shadow.color !== 'string' || shadow.color.trim().length === 0) {
      throw new TypeError('effects.dropShadow.color must be a non-empty string');
    }
    for (const key of ['opacity', 'x', 'y', 'blur'] as const) {
      if (typeof shadow[key] !== 'number' || !Number.isFinite(shadow[key])) {
        throw new TypeError(`effects.dropShadow.${key} must be a finite number`);
      }
    }
    if ((shadow.opacity as number) < 0 || (shadow.opacity as number) > 1) {
      throw new RangeError('effects.dropShadow.opacity must be between 0 and 1');
    }
    if ((shadow.blur as number) < 0) {
      throw new RangeError('effects.dropShadow.blur must be non-negative');
    }
    if (typeof shadow.visible !== 'boolean') {
      throw new TypeError('effects.dropShadow.visible must be a boolean');
    }
  }
  if (record.layerBlur !== undefined) {
    if (typeof record.layerBlur !== 'object' || record.layerBlur === null) {
      throw new TypeError('effects.layerBlur must be an object');
    }
    const blur = record.layerBlur as Record<string, unknown>;
    if (typeof blur.radius !== 'number' || !Number.isFinite(blur.radius)) {
      throw new TypeError('effects.layerBlur.radius must be a finite number');
    }
    if ((blur.radius as number) < 0) {
      throw new RangeError('effects.layerBlur.radius must be non-negative');
    }
    if (typeof blur.visible !== 'boolean') {
      throw new TypeError('effects.layerBlur.visible must be a boolean');
    }
  }
  if (record.backgroundBlur !== undefined) {
    if (typeof record.backgroundBlur !== 'object' || record.backgroundBlur === null) {
      throw new TypeError('effects.backgroundBlur must be an object');
    }
    const blur = record.backgroundBlur as Record<string, unknown>;
    if (typeof blur.radius !== 'number' || !Number.isFinite(blur.radius)) {
      throw new TypeError('effects.backgroundBlur.radius must be a finite number');
    }
    if ((blur.radius as number) < 0) {
      throw new RangeError('effects.backgroundBlur.radius must be non-negative');
    }
    if (typeof blur.visible !== 'boolean') {
      throw new TypeError('effects.backgroundBlur.visible must be a boolean');
    }
    // v39.3 controls: optional (pre-v39.3 callers omit them), but when
    // present they must be finite and inside their band.
    if (blur.brightness !== undefined) {
      if (typeof blur.brightness !== 'number' || !Number.isFinite(blur.brightness)) {
        throw new TypeError('effects.backgroundBlur.brightness must be a finite number');
      }
      if ((blur.brightness as number) < 0 || (blur.brightness as number) > 200) {
        throw new RangeError('effects.backgroundBlur.brightness must be between 0 and 200');
      }
    }
    if (blur.opacity !== undefined) {
      if (typeof blur.opacity !== 'number' || !Number.isFinite(blur.opacity)) {
        throw new TypeError('effects.backgroundBlur.opacity must be a finite number');
      }
      if ((blur.opacity as number) < 0 || (blur.opacity as number) > 100) {
        throw new RangeError('effects.backgroundBlur.opacity must be between 0 and 100');
      }
    }
    // v39.4 control: optional (pre-v39.4 callers omit it), but when present
    // it must be finite and inside its band.
    if (blur.saturation !== undefined) {
      if (typeof blur.saturation !== 'number' || !Number.isFinite(blur.saturation)) {
        throw new TypeError('effects.backgroundBlur.saturation must be a finite number');
      }
      if ((blur.saturation as number) < 0 || (blur.saturation as number) > 200) {
        throw new RangeError('effects.backgroundBlur.saturation must be between 0 and 200');
      }
    }
  }
}

const INSTANCE_METADATA_KEYS = new Set([
  'instanceOf',
  'instanceId',
  'instanceSourceId',
  'instanceOverrideKeys',
  'instanceStructureVersion',
  'instanceStructuralOverride',
]);

function isInstanceMetadataKey(key: string): boolean {
  return INSTANCE_METADATA_KEYS.has(key);
}

function sortedOverrideKeys(keys: Iterable<string>): readonly string[] {
  return [...new Set(keys)].sort();
}

function reserveDocumentIds(document: DesignDocument): void {
  let maxOrdinal = 0;
  const bump = (id: string | undefined): void => {
    if (id === undefined) return;
    const ordinal = idOrdinal(id);
    if (ordinal > maxOrdinal) maxOrdinal = ordinal;
  };
  bump(document.id);
  bump(document.rootId);
  for (const id of Object.keys(document.components ?? {})) bump(id);
  for (const id of Object.keys(document.variables ?? {})) bump(id);
  for (const flow of Object.values(document.flows ?? {})) bump(flow.id);
  for (const asset of document.motionAssets ?? []) bump(asset.id);
  for (const efNode of document.ecoFlow?.nodes ?? []) bump(efNode.id);
  for (const efEdge of document.ecoFlow?.edges ?? []) bump(efEdge.id);
  for (const efGroup of document.ecoFlow?.groups ?? []) bump(efGroup.id);
  for (const [id, node] of Object.entries(document.nodes)) {
    bump(id);
    for (const inter of node.interactions ?? []) bump(inter.id);
    const tl = node.motion;
    if (tl !== undefined) {
      for (const kf of tl.keyframes) bump(kf.id);
      for (const kf of tl.reverseKeyframes ?? []) bump(kf.id);
      for (const clip of tl.clips ?? []) {
        bump(clip.id);
        for (const kf of clip.keyframes) bump(kf.id);
        for (const kf of clip.reverseKeyframes ?? []) bump(kf.id);
        for (const tr of clip.channelTracks ?? []) {
          bump(tr.id);
          for (const kf of tr.keyframes) bump(kf.id);
        }
        for (const tr of clip.reverseChannelTracks ?? []) {
          bump(tr.id);
          for (const kf of tr.keyframes) bump(kf.id);
        }
      }
    }
  }
  reserveIdCounter(maxOrdinal);
}

function deepFreeze<T>(value: T, seen = new Set<object>()): T {
  if (typeof value !== 'object' || value === null) return value;
  // v43 performance: a frozen object was deep-frozen with its whole subtree by
  // an earlier pass — every freeze flows through here — so the walk can skip
  // it entirely. A commit only creates fresh objects for the written delta,
  // which turns an O(document) freeze per pointer-move write into O(delta).
  if (Object.isFrozen(value)) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value as Record<string, unknown>)) {
    deepFreeze(child, seen);
  }
  return Object.freeze(value) as T;
}

function normalizePathMirrors(
  document: DesignDocument,
  changedIds?: ReadonlySet<NodeId>,
): DesignDocument {
  // v43 performance: full-map rebuild (O(document)) only when the caller cannot
  // name what changed — document load and the constructor. Every write path
  // passes the touched ids, so a pointer-move drag only normalizes the written
  // nodes instead of rebuilding a 1500-entry map per pixel.
  if (changedIds !== undefined) {
    let nodes: Record<NodeId, SceneNode> | null = null;
    for (const id of changedIds) {
      const node = document.nodes[id];
      if (node === undefined || node.type !== 'path') continue;
      if (Object.getOwnPropertyDescriptor(node, 'points')?.get !== undefined) continue;
      nodes ??= { ...document.nodes };
      nodes[id] = withPathMirrors(node);
    }
    if (nodes === null) return document;
    return { ...document, nodes };
  }
  const nodes = Object.fromEntries(
    Object.entries(document.nodes).map(([id, node]) => [
      id,
      node.type === 'path' ? withPathMirrors(node) : node,
    ]),
  ) as DesignDocument['nodes'];
  return { ...document, nodes };
}

/**
 * Structural node subset read by the delta helpers (`syncWriteAssetRetention`,
 * `indexInstanceDelta`). Both live `SceneNode`s and the lighter nodes restored
 * from history satisfy it, so undo/redo deltas flow through the same
 * O(writes) path without conversion.
 */
type DeltaNode = Pick<SceneNode, 'type'> & {
  readonly assetId?: string | undefined;
  readonly instanceSourceId?: string | undefined;
};

/**
 * The single source of truth for a design file.
 *
 * Every mutation flows through `commit`, which:
 *   1. builds the before/after delta,
 *   2. swaps in a new immutable document snapshot,
 *   3. folds the delta into the open transaction and notifies subscribers.
 *
 * Because no mutation ever touches a node in place, subscribers can hold on to
 * previous snapshots safely — that is what makes cheap undo/redo and future
 * multiplayer reconciliation possible.
 */
export class DocumentStore {
  private doc: DesignDocument;
  private readonly assets: AssetStore;
  private readonly historyAssets = new HistoryAssetRegistry();
  private readonly historyAssetRefCounts = new Map<string, number>();
  private readonly retainedHistoryAssets = new Set<string>();
  private readonly assetDiagnostics = new Map<NodeId, string>();
  private readonly history: History;
  private storageKind: DocumentStorageKind = 'memory';
  private readonly emitter = new Emitter<StoreChange>();
  /**
   * v52.14 — panel pause. While a mutating pointer gesture streams positions
   * into the open transaction (a 1-photo drag writes ONE node per coalesced
   * frame — far below the ≥24-node bulk bar), the shell, Inspector and TopBar
   * re-rendered on every commit for work none of them shows at drag speed.
   * The stage pauses panel notifications for the gesture's lifetime; commits
   * still run, only the panel-side observers hold back (see useDocumentForPanel).
   * The release emits once if writes landed, and the transaction's own close
   * always notifies again — the final document always reaches the panels.
   */
  private panelPauseDepth = 0;
  private panelPauseDirty = false;
  private readonly historyEmitter = new Emitter<void>();
  private readonly freezeSnapshots: boolean;
  private readonly textMeasure: AutoLayoutTextMeasure | undefined;
  /** Current document-state revision token; undo/redo restore prior tokens. */
  private revision = 0;
  /**
   * Monotonic counter bumped ONLY when layer-tree structure or row-visible
   * metadata changes (add/remove/move/reorder/reparent/rename/visible/locked/
   * type/isArtboard/layoutMode/component). Pure 60Hz geometry/style drags keep
   * this unchanged so the Layers panel stays 100% reactive yet zero-cost on drag.
   */
  private _structureVersion = 0;
  /** Revision token captured by the last successful save/load point. */
  private savedRevision = 0;
  /** v50: on-disk layout of the last container opened via loadContainer. */
  private lastContainerLayout: StudioContainerLayout | null = null;
  private readonly structureCache = new WeakMap<
    DesignDocument,
    Map<NodeId, InstanceStructureStatus | undefined>
  >();
  private pending: {
    label: string;
    before: MutableDelta;
    after: MutableDelta;
    componentsBefore: MutableComponentDelta;
    componentsAfter: MutableComponentDelta;
    variablesBefore: MutableVariableDelta;
    variablesAfter: MutableVariableDelta;
    flowsBefore: MutableFlowDelta;
    flowsAfter: MutableFlowDelta;
    prototypeSettingsBefore?: PrototypeSettings | null;
    prototypeSettingsAfter?: PrototypeSettings | null;
    motionAssetsBefore?: readonly MotionAsset[] | null;
    motionAssetsAfter?: readonly MotionAsset[] | null;
    ecoFlowBefore?: EcoFlowGraph | null;
    ecoFlowAfter?: EcoFlowGraph | null;
    revisionBefore: number;
  } | null = null;
  private depth = 0;
  /** A UI undo/redo request made during a live drag or editor transaction. */
  private queuedHistoryAction: QueuedHistoryAction | null = null;
  /** When true, the next flushed entry will never coalesce into the previous history step. */
  private coalesceSealed = true;
  /** Continuous slider/scrub/drag updates on identical target+properties within this window coalesce into one Undo step. */
  private readonly coalesceWindowMs = 750;
  /**
   * v44 performance: instance nodes grouped by their source id, kept current
   * by the same delta that `commit`/`rollback`/`undo`/`redo` already apply.
   * `propagateSourcePatch` used to scan the whole node map on every write to
   * find instances of a source — O(document) per pointer-move pixel. The index
   * turns that into O(instances of that source), and the common case (no
   * instances at all) into an O(1) early-out.
   */
  private instanceIndex = new Map<NodeId, Set<NodeId>>();
  private instanceCount = 0;

  constructor(options: DocumentStoreOptions = {}) {
    const document = options.document;
    this.freezeSnapshots = options.freezeSnapshots === true;
    this.textMeasure = options.textMeasure;
    const initial =
      document === undefined
        ? createDocument()
        : {
            ...document,
            components: document.components ?? {},
            variables: document.variables ?? {},
            flows: document.flows ?? {},
          };
    for (const node of Object.values(initial.nodes)) {
      validateNodeLayoutFields(node);
    }
    this.doc = this.snapshot(initial);
    reserveDocumentIds(this.doc);
    this.rebuildInstanceIndex();
    this.assets = options.assetStore ?? new AssetStore();
    this.syncDocumentAssetRetention({ ...this.doc, nodes: {} }, this.doc);
    this.history = new History(options.historyLimit, () => {
      this.historyAssetRefCounts.clear();
      this.historyAssets.clear();
      this.releaseOrphanedHistoryRetains();
    });
  }

  private snapshot(document: DesignDocument, changedIds?: ReadonlySet<NodeId>): DesignDocument {
    const normalized = normalizePathMirrors(document, changedIds);
    return this.freezeSnapshots ? deepFreeze(normalized) : normalized;
  }

  // ---------------------------------------------------------------- reading

  get document(): DesignDocument {
    return this.doc;
  }

  /** True when the current document differs from the last successful save/load point. */
  get isDirty(): boolean {
    // This getter runs on every App render, including every pointer-move update.
    // It must remain O(1): serializing the document here makes embedded image
    // data URLs part of the interaction hot path.
    return this.revision !== this.savedRevision;
  }

  get nodes(): NodeMap {
    return this.doc.nodes;
  }

  get rootId(): NodeId {
    return this.doc.rootId;
  }

  get components(): Readonly<Record<ComponentId, ComponentDefinition>> {
    return this.doc.components;
  }

  get variables(): Readonly<Record<VariableId, VariableDefinition>> {
    return this.doc.variables;
  }

  getComponent(id: ComponentId): ComponentDefinition | undefined {
    return this.doc.components[id];
  }

  getVariable(id: VariableId): VariableDefinition | undefined {
    return this.doc.variables[id];
  }

  getComponentForRoot(rootId: NodeId): ComponentDefinition | undefined {
    return componentForRoot(this.doc.components, rootId);
  }

  get flows(): PrototypeFlowMap {
    return this.doc.flows ?? {};
  }

  getFlow(id: string): PrototypeFlow | undefined {
    return this.doc.flows?.[id];
  }

  getFlowForFrame(frameId: NodeId): PrototypeFlow | undefined {
    return Object.values(this.doc.flows ?? {}).find((flow) => flow.startFrameId === frameId);
  }

  get motionAssets(): readonly MotionAsset[] {
    return this.doc.motionAssets ?? [];
  }

  get ecoFlow(): EcoFlowGraph {
    return this.doc.ecoFlow ?? createEmptyEcoFlowGraph();
  }

  get canUndo(): boolean {
    return this.history.canUndo;
  }

  get canRedo(): boolean {
    return this.history.canRedo;
  }

  /** True while a pointer/editor transaction is waiting to be committed. */
  get hasOpenTransaction(): boolean {
    return this.depth > 0;
  }

  /**
   * v46: number of distinct nodes the open transaction has written so far
   * (0 when no transaction is open). Panels use this to freeze themselves
   * while a huge gesture (a hundreds-layer drag or a bulk import) streams
   * per-frame writes: the transaction's close always notifies subscribers
   * once more, so the final document lands immediately after the gesture.
   */
  get openTransactionNodeCount(): number {
    return this.pending === null ? 0 : Object.keys(this.pending.after).length;
  }

  get undoLabel(): string | null {
    return this.history.undoLabel;
  }

  get redoLabel(): string | null {
    return this.history.redoLabel;
  }

  getNode(id: NodeId): SceneNode | undefined {
    return this.doc.nodes[id];
  }

  require(id: NodeId): SceneNode {
    return requireNode(this.doc.nodes, id);
  }

  getHistory(): History {
    return this.history;
  }

  get assetStore(): AssetStore {
    return this.assets;
  }

  /** v47: the document-level asset library (Assets panel), in insertion order. */
  get library(): readonly LibraryEntry[] {
    return this.doc.library;
  }

  get documentStorageKind(): DocumentStorageKind {
    return this.storageKind;
  }

  getAssetDiagnostic(id: NodeId): string | undefined {
    return this.assetDiagnostics.get(id);
  }

  private assetCounts(document: DesignDocument): Map<string, number> {
    const counts = new Map<string, number>();
    for (const node of Object.values(document.nodes)) {
      if (node.type !== 'image' || node.assetId === undefined) continue;
      counts.set(node.assetId, (counts.get(node.assetId) ?? 0) + 1);
    }
    return counts;
  }

  /** v47: asset ids the document library contributes (independent of nodes). */
  private libraryAssetIds(document: DesignDocument): Set<string> {
    return new Set(document.library.map((entry) => entry.assetId));
  }

  /**
   * v47: applies the 'document' retention delta between two library
   * snapshots. Library retains are fully independent of the node-reference
   * counts in `syncDocumentAssetRetention` — the same asset can be counted
   * by both (placed on canvas AND kept in the library) without interference.
   * Only registered assets participate: entries whose bytes were never (or
   * no longer) available are bookkeeping ghosts and neither retain nor
   * release.
   */
  private syncLibraryRetention(previous: DesignDocument, next: DesignDocument): void {
    const before = this.libraryAssetIds(previous);
    const after = this.libraryAssetIds(next);
    for (const assetId of before) {
      if (after.has(assetId) || !this.assets.has(assetId)) continue;
      this.assets.release(assetId, 'document');
    }
    for (const assetId of after) {
      if (before.has(assetId) || !this.assets.has(assetId)) continue;
      this.assets.retain(assetId, 'document');
    }
  }

  private syncDocumentAssetRetention(previous: DesignDocument, next: DesignDocument): void {
    const before = this.assetCounts(previous);
    const after = this.assetCounts(next);
    const ids = new Set([...before.keys(), ...after.keys()]);
    for (const assetId of ids) {
      if (!this.assets.has(assetId)) continue;
      const delta = (after.get(assetId) ?? 0) - (before.get(assetId) ?? 0);
      if (delta > 0) {
        for (let index = 0; index < delta; index += 1) this.assets.retain(assetId, 'document');
      } else {
        for (let index = 0; index < -delta; index += 1) {
          // Bridge the commit→flush window. The outgoing asset is about to be
          // captured into the open transaction's history entry, but its last
          // 'document' retain is released HERE — before that entry exists and
          // `syncHistoryAssetRetention` grants its 'history' retain. An asset
          // with no other retain was collected on the spot, so the very first
          // edit that removed it (replace image, delete) left the undo entry
          // pointing at a dead asset: Ctrl+Z brought the node back while its
          // picture rendered as an empty placeholder. Pre-grant the 'history'
          // retain the entry will adopt at flush; a rolled-back transaction
          // simply releases it again at the next sync (the asset is either
          // back in the document or truly unreachable).
          if (this.pending !== null && !this.retainedHistoryAssets.has(assetId)) {
            this.assets.retain(assetId, 'history');
            this.retainedHistoryAssets.add(assetId);
          }
          this.assets.release(assetId, 'document');
        }
      }
    }
  }

  /** The node's image-asset reference, when it contributes one to the count. */
  private static imageAssetRef(node: DeltaNode | null | undefined): string | undefined {
    return node !== null && node !== undefined && node.type === 'image' && node.assetId !== undefined
      ? node.assetId
      : undefined;
  }

  /**
   * v44: delta twin of `syncDocumentAssetRetention`. A reference count can
   * only move when a written node is added, removed, or switches assetId —
   * everything else (a position drag, a recolour) leaves counts untouched,
   * so the commit path no longer walks the whole document per write.
   */
  private syncWriteAssetRetention(
    writes: Iterable<readonly [string, DeltaNode | null]>,
    previousNodes: NodeMap,
  ): void {
    const deltas = new Map<string, number>();
    for (const [id, after] of writes) {
      const beforeId = DocumentStore.imageAssetRef(previousNodes[id]);
      const afterId = DocumentStore.imageAssetRef(after);
      if (beforeId === afterId) continue;
      if (beforeId !== undefined) deltas.set(beforeId, (deltas.get(beforeId) ?? 0) - 1);
      if (afterId !== undefined) deltas.set(afterId, (deltas.get(afterId) ?? 0) + 1);
    }
    for (const [assetId, delta] of deltas) {
      const step: 1 | -1 = delta > 0 ? 1 : -1;
      for (let index = 0; index < Math.abs(delta); index += 1) {
        if (!this.assets.has(assetId)) continue;
        if (step > 0) {
          this.assets.retain(assetId, 'document');
          continue;
        }
        // Bridge the commit→flush window (see syncDocumentAssetRetention).
        if (this.pending !== null && !this.retainedHistoryAssets.has(assetId)) {
          this.assets.retain(assetId, 'history');
          this.retainedHistoryAssets.add(assetId);
        }
        this.assets.release(assetId, 'document');
      }
    }
  }

  /** Folds one before/after node pair into the instance index. */
  private indexInstanceDelta(
    writes: Iterable<readonly [string, DeltaNode | null]>,
    previousNodes: NodeMap,
  ): void {
    for (const [id, after] of writes) {
      const before = previousNodes[id];
      const beforeSource = before?.instanceSourceId;
      const afterSource = after?.instanceSourceId;
      if (beforeSource === afterSource) continue;
      if (beforeSource !== undefined) {
        const set = this.instanceIndex.get(beforeSource);
        if (set !== undefined) {
          set.delete(id);
          if (set.size === 0) this.instanceIndex.delete(beforeSource);
        }
        this.instanceCount -= 1;
      }
      if (afterSource !== undefined) {
        let set = this.instanceIndex.get(afterSource);
        if (set === undefined) {
          set = new Set<NodeId>();
          this.instanceIndex.set(afterSource, set);
        }
        set.add(id);
        this.instanceCount += 1;
      }
    }
  }

  /** Rebuilds the instance index from scratch (constructor, document load). */
  private rebuildInstanceIndex(): void {
    this.instanceIndex = new Map();
    this.instanceCount = 0;
    for (const [id, node] of Object.entries(this.doc.nodes)) {
      if (node.instanceSourceId === undefined) continue;
      let set = this.instanceIndex.get(node.instanceSourceId);
      if (set === undefined) {
        set = new Set<NodeId>();
        this.instanceIndex.set(node.instanceSourceId, set);
      }
      set.add(id as NodeId);
      this.instanceCount += 1;
    }
  }

  private collectEntryAssetIds(
    before: Readonly<Record<string, { readonly type: string; readonly assetId?: string } | null>>,
    after: Readonly<Record<string, { readonly type: string; readonly assetId?: string } | null>>,
  ): readonly string[] {
    let ids: Set<string> | null = null;
    for (const delta of [before, after]) {
      for (const node of Object.values(delta)) {
        if (node?.type === 'image' && node.assetId !== undefined) {
          if (ids === null) ids = new Set<string>();
          ids.add(node.assetId);
        }
      }
    }
    return ids === null ? [] : [...ids];
  }

  private releaseOrphanedHistoryRetains(): void {
    for (const assetId of [...this.retainedHistoryAssets]) {
      if (this.historyAssetRefCounts.has(assetId)) continue;
      this.assets.release(assetId, 'history');
      this.retainedHistoryAssets.delete(assetId);
    }
  }

  private applyHistoryAssetDelta(
    addedIds: readonly string[],
    discardedEntries: readonly HistoryEntry[],
  ): void {
    for (const assetId of addedIds) {
      const prev = this.historyAssetRefCounts.get(assetId) ?? 0;
      this.historyAssetRefCounts.set(assetId, prev + 1);
      if (prev === 0 && !this.retainedHistoryAssets.has(assetId) && this.assets.has(assetId)) {
        this.assets.retain(assetId, 'history');
        this.retainedHistoryAssets.add(assetId);
      }
    }
    for (const entry of discardedEntries) {
      const entryIds =
        entry.assetIds ?? this.collectEntryAssetIds(entry.before, entry.after);
      for (const assetId of entryIds) {
        const next = (this.historyAssetRefCounts.get(assetId) ?? 0) - 1;
        if (next <= 0) {
          this.historyAssetRefCounts.delete(assetId);
          this.historyAssets.remove(assetId);
          if (this.retainedHistoryAssets.has(assetId)) {
            this.assets.release(assetId, 'history');
            this.retainedHistoryAssets.delete(assetId);
          }
        } else {
          this.historyAssetRefCounts.set(assetId, next);
        }
      }
    }
    if (this.retainedHistoryAssets.size > this.historyAssetRefCounts.size) {
      this.releaseOrphanedHistoryRetains();
    }
  }

  subscribe(listener: (change: StoreChange) => void): () => void {
    return this.emitter.subscribe(listener);
  }

  /** Monotonic version for layer-tree structure and row-visible metadata. */
  get structureVersion(): number {
    return this._structureVersion;
  }

  /** Subscribe to history cursor changes without adding a document mutation. */
  subscribeHistory(listener: () => void): () => void {
    return this.historyEmitter.subscribe(listener);
  }

  /** v52.14 — see the field docs. Pauses panel-side notifications only. */
  beginPanelPause(): void {
    this.panelPauseDepth += 1;
  }

  /**
   * v52.14 — ends one panel pause. If any commits landed while paused, emits
   * once so every panel converges to the latest snapshot immediately (the
   * closing transaction notification usually follows right after).
   */
  endPanelPause(): void {
    this.panelPauseDepth = Math.max(0, this.panelPauseDepth - 1);
    if (this.panelPauseDepth === 0 && this.panelPauseDirty) {
      this.panelPauseDirty = false;
      this.emitter.emit({ label: 'Gesture end', document: this.doc, affected: [] });
    }
  }

  /** v52.14 — true while at least one pointer gesture paused the panels. */
  isPanelPaused(): boolean {
    return this.panelPauseDepth > 0;
  }

  // ------------------------------------------------------------ transactions

  /**
   * Groups every mutation inside `fn` into a single history entry.
   *
   * Nested calls join the outermost transaction, so a drag operation can wrap
   * many `setPosition` calls without polluting the undo stack.
   *
   * Transactions are atomic: if `fn` throws, every mutation it already applied
   * is rolled back, nothing is pushed to history, and subscribers are notified
   * once so they converge back to the pre-transaction document.
   */
  transact<T>(label: string, fn: () => T): T {
    this.beginTransaction(label);
    try {
      const result = fn();
      this.commitTransaction();
      return result;
    } catch (error) {
      this.cancelTransaction();
      throw error;
    }
  }

  /**
   * Opens a transaction that spans several event-loop turns — pointer drags,
   * slider scrubbing — where a scoped `transact` cannot reach.
   *
   * Every mutation until `commitTransaction` folds into a single history entry;
   * `cancelTransaction` rolls everything back instead (Escape mid-drag). Calls
   * must pair 1:1 and must not interleave with `transact`: only the outermost
   * commit flushes and only the outermost cancel rolls back.
   */
  beginTransaction(label: string): void {
    if (this.depth === 0) {
      this.pending = {
        label,
        before: {},
        after: {},
        componentsBefore: {},
        componentsAfter: {},
        variablesBefore: {},
        variablesAfter: {},
        flowsBefore: {},
        flowsAfter: {},
        revisionBefore: this.revision,
      };
    }
    this.depth += 1;
  }

  /** Closes an open transaction, flushing one history entry at the outermost level. */
  commitTransaction(): void {
    if (this.depth === 0) {
      throw new Error('commitTransaction without a matching beginTransaction');
    }
    this.depth -= 1;
    if (this.depth === 0) {
      // Group boxes are derived state: before the transaction becomes one
      // history entry, every affected group's stored box is rewritten to hug
      // its content (children compensated, nothing moves on screen). The
      // rewrite folds into the same pending delta — one undo step, one
      // consistent savepoint. The finally guarantees the flush: if the group
      // rewrite ever throws, losing the cosmetic sync must never orphan the
      // pending delta — an unflushed transaction at depth 0 would silently
      // swallow every later entry and permanently kill undo/redo.
      try {
        this.syncGroupBoundsForPending();
      } finally {
        this.flush();
      }
    }
  }

  /** Aborts an open transaction, rolling everything back at the outermost level. */
  cancelTransaction(): void {
    if (this.depth === 0) {
      throw new Error('cancelTransaction without a matching beginTransaction');
    }
    this.depth -= 1;
    if (this.depth === 0) this.rollback();
  }

  /**
   * Renames the open transaction — an Alt-toggled move drag commits as
   * 'Duplicate' instead of 'Move'. Throws without an open transaction,
   * mirroring commit/cancel.
   */
  relabelTransaction(label: string): void {
    if (this.depth === 0 || this.pending === null) {
      throw new Error('relabelTransaction without a matching beginTransaction');
    }
    this.pending.label = label;
  }

  /**
   * Seals the current top history entry so the next edit always starts a fresh
   * undo step. Called by the UI on `pointerup` / `blur` so two separate slider
   * drags never merge, while a single continuous drag (e.g. Opacity 100→0%)
   * collapses into ONE clean Undo/Redo step across Design and EcoMotion.
   */
  sealHistoryCoalesce(): void {
    this.coalesceSealed = true;
  }

  private computeHistoryCoalesceKey(
    label: string,
    before: MutableDelta,
    after: MutableDelta,
    hasAuxiliaryChanges: boolean,
  ): string | undefined {
    if (hasAuxiliaryChanges) return undefined;
    // Never coalesce structural, preset, discrete programmatic, or destructive commands.
    if (
      label === 'Add' ||
      label === 'Delete' ||
      label === 'Duplicate' ||
      label === 'Paste' ||
      label === 'Group' ||
      label === 'Ungroup' ||
      label === 'Reorder' ||
      label === 'Reparent' ||
      label === 'Update' ||
      label === 'Rotate' ||
      label === 'Layout' ||
      label === 'Apply Motion Preset' ||
      label === 'Key Transform' ||
      label === 'Delete Channel Keyframe' ||
      label === 'Delete Channel Keyframes' ||
      label === 'Delete Channel Track' ||
      label === 'Clear Layer Animation' ||
      label === 'Add Motion Clip' ||
      label === 'Duplicate Motion Clip' ||
      label === 'Remove Motion Clip' ||
      label === 'Initialize EcoMotion Timeline' ||
      label === 'Remove Keyframe Motion'
    ) {
      return undefined;
    }
    const DISCRETE_LAYOUT_KEYS = new Set([
      'layoutMode',
      'padding',
      'layoutPadding',
      'primaryAxisAlignItems',
      'counterAxisAlignItems',
      'layoutAlignContent',
      'layoutSizingHorizontal',
      'layoutSizingVertical',
      'layoutWidthPercent',
      'layoutHeightPercent',
      'layoutPositioning',
      'layoutAlignSelf',
      'gridColumns',
      'gridRows',
      'layoutReverse',
      'minWidth',
      'maxWidth',
      'minHeight',
      'maxHeight',
      'itemSpacing',
      'counterAxisSpacing',
    ]);
    const ids = Object.keys(after);
    if (ids.length === 0) return undefined;
    const changedKeys = new Set<string>();
    for (const id of ids) {
      const prev = before[id];
      const next = after[id];
      // Creation or deletion is always structural — never coalesce.
      if (prev === null || prev === undefined || next === null || next === undefined) {
        return undefined;
      }
      if (prev.parent !== next.parent) return undefined;
      if (prev.children.length !== next.children.length) return undefined;
      for (let i = 0; i < prev.children.length; i += 1) {
        if (prev.children[i] !== next.children[i]) return undefined;
      }
      const prevRec = prev as unknown as Record<string, unknown>;
      const nextRec = next as unknown as Record<string, unknown>;
      const allKeys = new Set([...Object.keys(prevRec), ...Object.keys(nextRec)]);
      for (const k of allKeys) {
        if (k === 'parent' || k === 'children') continue;
        if (prevRec[k] !== nextRec[k]) {
          if (DISCRETE_LAYOUT_KEYS.has(k)) return undefined;
          changedKeys.add(k);
        }
      }
    }
    if (changedKeys.size === 0) return undefined;
    const sortedIds = [...ids].sort().join(',');
    const sortedKeys = [...changedKeys].sort().join(',');
    return `${label}|${sortedIds}|${sortedKeys}`;
  }

  private flush(): void {
    const pending = this.pending;
    this.pending = null;
    if (
      pending !== null &&
      (Object.keys(pending.after).length > 0 ||
        Object.keys(pending.componentsAfter).length > 0 ||
        Object.keys(pending.variablesAfter).length > 0 ||
        Object.keys(pending.flowsAfter).length > 0 ||
        pending.prototypeSettingsAfter !== undefined ||
        pending.motionAssetsAfter !== undefined ||
        pending.ecoFlowAfter !== undefined)
    ) {
      const componentsBefore =
        Object.keys(pending.componentsBefore).length === 0 ? undefined : pending.componentsBefore;
      const componentsAfter =
        Object.keys(pending.componentsAfter).length === 0 ? undefined : pending.componentsAfter;
      const variablesBefore =
        Object.keys(pending.variablesBefore).length === 0 ? undefined : pending.variablesBefore;
      const variablesAfter =
        Object.keys(pending.variablesAfter).length === 0 ? undefined : pending.variablesAfter;
      const flowsBefore =
        Object.keys(pending.flowsBefore).length === 0 ? undefined : pending.flowsBefore;
      const flowsAfter =
        Object.keys(pending.flowsAfter).length === 0 ? undefined : pending.flowsAfter;
      const hasAuxiliaryChanges =
        componentsBefore !== undefined ||
        componentsAfter !== undefined ||
        variablesBefore !== undefined ||
        variablesAfter !== undefined ||
        flowsBefore !== undefined ||
        flowsAfter !== undefined ||
        pending.prototypeSettingsBefore !== undefined ||
        pending.prototypeSettingsAfter !== undefined ||
        pending.motionAssetsBefore !== undefined ||
        pending.motionAssetsAfter !== undefined ||
        pending.ecoFlowBefore !== undefined ||
        pending.ecoFlowAfter !== undefined;

      const capturedBefore = captureHistoryDelta(pending.before, this.historyAssets, this.assets);
      const capturedAfter = captureHistoryDelta(pending.after, this.historyAssets, this.assets);
      const now = Date.now();
      const coalesceKey = this.computeHistoryCoalesceKey(
        pending.label,
        pending.before,
        pending.after,
        hasAuxiliaryChanges,
      );
      const top = this.history.peekTop();
      const canCoalesce =
        !this.coalesceSealed &&
        coalesceKey !== undefined &&
        top !== null &&
        top.coalesceKey === coalesceKey &&
        now - (top.timestamp ?? 0) <= this.coalesceWindowMs;

      if (canCoalesce && top !== null) {
        const mergedBefore: Record<NodeId, (typeof top.before)[NodeId]> = { ...top.before };
        for (const [id, node] of Object.entries(capturedBefore)) {
          if (!(id in mergedBefore)) {
            mergedBefore[id] = node;
          }
        }
        const mergedAfter: Record<NodeId, (typeof top.after)[NodeId]> = {
          ...top.after,
          ...capturedAfter,
        };
        const mergedAssetIds = this.collectEntryAssetIds(mergedBefore, mergedAfter);
        const mergedEntry: HistoryEntry = {
          label: top.label,
          before: mergedBefore,
          after: mergedAfter,
          ...(mergedAssetIds.length === 0 ? {} : { assetIds: mergedAssetIds }),
          ...(top.revisionBefore === undefined ? {} : { revisionBefore: top.revisionBefore }),
          revisionAfter: this.revision,
          coalesceKey,
          timestamp: now,
        };
        const replaced = this.history.replaceTop(mergedEntry);
        this.applyHistoryAssetDelta(mergedAssetIds, replaced !== null ? [replaced] : []);
        this.coalesceSealed = false;
        this.historyEmitter.emit();
      } else {
        const entryAssetIds = this.collectEntryAssetIds(capturedBefore, capturedAfter);
        const discarded = this.history.push({
          label: pending.label,
          before: capturedBefore,
          after: capturedAfter,
          ...(entryAssetIds.length === 0 ? {} : { assetIds: entryAssetIds }),
          ...(componentsBefore === undefined ? {} : { componentsBefore }),
          ...(componentsAfter === undefined ? {} : { componentsAfter }),
          ...(variablesBefore === undefined ? {} : { variablesBefore }),
          ...(variablesAfter === undefined ? {} : { variablesAfter }),
          ...(flowsBefore === undefined ? {} : { flowsBefore }),
          ...(flowsAfter === undefined ? {} : { flowsAfter }),
          ...(pending.prototypeSettingsBefore === undefined
            ? {}
            : { prototypeSettingsBefore: pending.prototypeSettingsBefore }),
          ...(pending.prototypeSettingsAfter === undefined
            ? {}
            : { prototypeSettingsAfter: pending.prototypeSettingsAfter }),
          ...(pending.motionAssetsBefore === undefined
            ? {}
            : { motionAssetsBefore: pending.motionAssetsBefore }),
          ...(pending.motionAssetsAfter === undefined
            ? {}
            : { motionAssetsAfter: pending.motionAssetsAfter }),
          ...(pending.ecoFlowBefore === undefined
            ? {}
            : { ecoFlowBefore: pending.ecoFlowBefore }),
          ...(pending.ecoFlowAfter === undefined
            ? {}
            : { ecoFlowAfter: pending.ecoFlowAfter }),
          revisionBefore: pending.revisionBefore,
          revisionAfter: this.revision,
          ...(coalesceKey === undefined ? {} : { coalesceKey, timestamp: now }),
        });
        this.applyHistoryAssetDelta(entryAssetIds, discarded);
        this.coalesceSealed = coalesceKey === undefined;
        this.historyEmitter.emit();
      }
    } else if (this.retainedHistoryAssets.size > this.historyAssetRefCounts.size) {
      this.releaseOrphanedHistoryRetains();
    }
    this.runQueuedHistoryAction();
  }

  private rollback(): void {
    const pending = this.pending;
    this.pending = null;
    if (
      pending !== null &&
      (Object.keys(pending.before).length > 0 ||
        Object.keys(pending.componentsBefore).length > 0 ||
        Object.keys(pending.variablesBefore).length > 0 ||
        Object.keys(pending.flowsBefore).length > 0 ||
        pending.prototypeSettingsBefore !== undefined ||
        pending.motionAssetsBefore !== undefined ||
        pending.ecoFlowBefore !== undefined)
    ) {
      const previous = this.doc;
      const previousNodes = previous.nodes;
      const restored: Record<NodeId, SceneNode | null> = pending.before;
      const nextProtoSettings =
        pending.prototypeSettingsBefore === undefined
          ? this.doc.prototypeSettings
          : pending.prototypeSettingsBefore === null
            ? undefined
            : pending.prototypeSettingsBefore;
      const nextMotionAssets =
        pending.motionAssetsBefore === undefined
          ? this.doc.motionAssets
          : pending.motionAssetsBefore === null
            ? undefined
            : pending.motionAssetsBefore;
      const nextEcoFlow =
        pending.ecoFlowBefore === undefined
          ? this.doc.ecoFlow
          : pending.ecoFlowBefore === null
            ? undefined
            : pending.ecoFlowBefore;
      const nextDoc: DesignDocument = {
        ...this.doc,
        nodes: applyDelta(this.doc.nodes, pending.before),
        components: applyComponentDelta(this.doc.components, pending.componentsBefore),
        variables: applyVariableDelta(this.doc.variables, pending.variablesBefore),
        flows: applyFlowDelta(this.doc.flows, pending.flowsBefore),
        ...(nextProtoSettings === undefined ? {} : { prototypeSettings: nextProtoSettings }),
        ...(nextMotionAssets === undefined ? {} : { motionAssets: nextMotionAssets }),
        ...(nextEcoFlow === undefined ? {} : { ecoFlow: nextEcoFlow }),
      };
      if (nextProtoSettings === undefined && 'prototypeSettings' in nextDoc) {
        delete (nextDoc as { prototypeSettings?: PrototypeSettings }).prototypeSettings;
      }
      if (nextMotionAssets === undefined && 'motionAssets' in nextDoc) {
        delete (nextDoc as { motionAssets?: readonly MotionAsset[] }).motionAssets;
      }
      if (nextEcoFlow === undefined && 'ecoFlow' in nextDoc) {
        delete (nextDoc as { ecoFlow?: EcoFlowGraph }).ecoFlow;
      }
      this.doc = this.snapshot(nextDoc, new Set(Object.keys(pending.before)));
      this.syncWriteAssetRetention(Object.entries(restored), previousNodes);
      for (const [id, node] of Object.entries(restored)) {
        if (node === null) this.assetDiagnostics.delete(id);
      }
      this.releaseOrphanedHistoryRetains();
      this.indexInstanceDelta(Object.entries(restored), previousNodes);
      if (
        Object.keys(pending.componentsBefore).length > 0 ||
        Object.entries(restored).some(([id, node]) =>
          this.isStructuralNodeChange(previousNodes[id], node),
        )
      ) {
        this._structureVersion += 1;
      }
      this.revision = pending.revisionBefore;
      this.emitter.emit({
        label: `Rollback ${pending.label}`,
        document: this.doc,
        affected: Object.keys(pending.before),
      });
    } else if (this.retainedHistoryAssets.size > this.historyAssetRefCounts.size) {
      this.releaseOrphanedHistoryRetains();
    }
    this.runQueuedHistoryAction();
  }

  private runQueuedHistoryAction(): void {
    const action = this.queuedHistoryAction;
    this.queuedHistoryAction = null;
    if (action === 'undo') this.undo();
    else if (action === 'redo') this.redo();
  }

  /**
   * Rewrites the stored box of the given groups (deepest first) to hug their
   * content. Reads go through a mutable overlay view so nested groups see
   * the fresh boxes computed earlier in the same pass, and everything lands
   * in a single commit — inside an open transaction it joins the pending
   * delta; on load it is a plain, history-free repair.
   */
  private applyGroupBoundsSync(orderedGroupIds: readonly NodeId[]): void {
    if (orderedGroupIds.length === 0) return;
    const view = { ...this.doc.nodes } as Record<NodeId, SceneNode>;
    const writes = new Map<NodeId, SceneNode | null>();
    for (const groupId of orderedGroupIds) {
      const write = computeGroupBoundsWrite(view, groupId);
      if (write === null) continue;
      for (const [id, node] of applyGroupBoundsWrite(view, write)) {
        writes.set(id, node);
      }
    }
    if (writes.size > 0) this.commit('Group bounds', writes);
  }

  /** Returns true when a node write alters layer-tree topology or row-visible metadata. */
  private isStructuralNodeChange(
    before: SceneNode | undefined,
    after: SceneNode | null,
  ): boolean {
    if (before === undefined || after === null) return true;
    if (
      before.type !== after.type ||
      before.parent !== after.parent ||
      before.name !== after.name ||
      before.visible !== after.visible ||
      before.locked !== after.locked ||
      before.instanceOf !== after.instanceOf ||
      before.instanceId !== after.instanceId ||
      before.children.length !== after.children.length
    ) {
      return true;
    }
    for (let i = 0; i < before.children.length; i += 1) {
      if (before.children[i] !== after.children[i]) return true;
    }
    if (before.type === 'frame' && after.type === 'frame') {
      if (before.isArtboard !== after.isArtboard || before.layoutMode !== after.layoutMode) {
        return true;
      }
    }
    return false;
  }

  /**
   * Dissolves any affected non-root Group that HAD children before the current
   * transaction and now has zero children (e.g. its last child was deleted,
   * cut, or dragged out). Cascades bottom-up for nested empty groups inside
   * the same Undo transaction so Undo restores both group and children.
   *
   * Intentionally preserves freshly created empty groups (`before === null`) so
   * callers constructing a group before populating it are never disrupted.
   */
  private dissolveEmptiedGroups(orderedGroupIds: readonly NodeId[]): Set<NodeId> {
    const pending = this.pending;
    const dissolved = new Set<NodeId>();
    if (pending === null || orderedGroupIds.length === 0) return dissolved;

    const view = { ...this.doc.nodes } as Record<NodeId, SceneNode | null>;
    const writes = new Map<NodeId, SceneNode | null>();

    for (const groupId of orderedGroupIds) {
      const current = view[groupId];
      if (
        current === undefined ||
        current === null ||
        current.type !== 'group' ||
        current.parent === null ||
        current.children.length > 0
      ) {
        continue;
      }
      // Only dissolve groups that actually lost their last child during this
      // transaction — never freshly created empty groups (`pending.before` is null).
      const originalGroup =
        groupId in pending.before ? pending.before[groupId] : this.doc.nodes[groupId];
      if (originalGroup === undefined || originalGroup === null || originalGroup.children.length === 0) {
        continue;
      }
      const parentId = current.parent;
      const parent = view[parentId];
      if (parent !== undefined && parent !== null) {
        const nextParent = {
          ...parent,
          children: parent.children.filter((cid) => cid !== groupId),
        } as SceneNode;
        view[parentId] = nextParent;
        writes.set(parentId, nextParent);
      }
      view[groupId] = null;
      writes.set(groupId, null);
      dissolved.add(groupId);
    }

    if (writes.size > 0) {
      this.commit('Dissolve empty group', writes);
      // Prune component definitions or interactions that pointed at dissolved groups.
      const componentWrites = new Map<ComponentId, ComponentDefinition | null>();
      for (const definition of Object.values(this.doc.components)) {
        if (dissolved.has(definition.rootId)) componentWrites.set(definition.id, null);
      }
      this.commitComponents('Dissolve empty group', componentWrites);
    }
    return dissolved;
  }

  /** Resyncs the group ancestors (and any affected Auto Layout containers) of everything the open transaction changed. */
  private syncGroupBoundsForPending(): void {
    const pending = this.pending;
    if (pending === null || Object.keys(pending.after).length === 0) return;
    const seeds = Object.entries(pending.after).map(([id, after]) => ({
      id: id as NodeId,
      // A removed node's group parent must resync; its live record is gone,
      // so fall back to the transaction's before-state.
      parentId:
        (after !== null ? after.parent : null) ??
        this.doc.nodes[id as NodeId]?.parent ??
        pending.before[id as NodeId]?.parent ??
        null,
    }));
    const affectedGroups = collectAffectedGroups(this.doc.nodes, seeds);
    if (affectedGroups.length > 0) {
      const dissolved = this.dissolveEmptiedGroups(affectedGroups);
      const survivingGroups =
        dissolved.size === 0
          ? affectedGroups
          : affectedGroups.filter((gid) => !dissolved.has(gid) && this.doc.nodes[gid] !== undefined);
      if (survivingGroups.length > 0) {
        this.applyGroupBoundsSync(survivingGroups);
      }
      const autoLayoutSeeds = [
        ...survivingGroups.map((gid) => ({
          id: gid,
          parentId: this.doc.nodes[gid]?.parent ?? null,
        })),
        ...[...dissolved].map((gid) => ({
          id: gid,
          parentId: pending.before[gid]?.parent ?? null,
        })),
      ];
      if (autoLayoutSeeds.length > 0) {
        // If a group inside an Auto Layout frame changed bounds or dissolved, resync its Auto Layout ancestors.
        this.syncAutoLayoutForSeeds(autoLayoutSeeds, 'Auto layout');
      }
    }
  }

  /** Incrementally evaluates affected Auto Layout frames for the given seeds and commits any layout adjustments. */
  private syncAutoLayoutForSeeds(seeds: readonly LayoutSeed[], label: string): void {
    if (seeds.length === 0) return;
    const affectedFrames = collectAffectedAutoLayoutFrames(this.doc.nodes, seeds);
    if (affectedFrames.length === 0) return;
    const view = { ...this.doc.nodes } as Record<NodeId, SceneNode>;
    const layoutWrites = syncAutoLayoutFrames(
      view,
      affectedFrames,
      this.doc.variables,
      this.textMeasure,
    );
    if (layoutWrites.size > 0) {
      this.commit(label, layoutWrites);
    }
  }

  /** Distance from the root — used to sync nested groups deepest first. */
  private groupDepth(id: NodeId): number {
    let depth = 0;
    let current = this.doc.nodes[id]?.parent ?? null;
    while (current !== null) {
      depth += 1;
      current = this.doc.nodes[current]?.parent ?? null;
    }
    return depth;
  }

  private commit(
    label: string,
    writes: ReadonlyMap<NodeId, SceneNode | null>,
    writtenFields?: Readonly<Record<NodeId, readonly string[]>>,
  ): void {
    if (writes.size === 0) return;

    const before: MutableDelta = {};
    for (const id of writes.keys()) before[id] = this.doc.nodes[id] ?? null;

    const previous = this.doc;
    const previousNodes = previous.nodes;
    this.doc = this.snapshot(
      { ...this.doc, nodes: applyWrites(this.doc.nodes, writes) },
      new Set(writes.keys()),
    );
    // v44: retention + instance index read the written delta, not the document.
    this.syncWriteAssetRetention(writes, previousNodes);
    for (const [id, node] of writes) {
      if (node === null) this.assetDiagnostics.delete(id);
    }
    this.indexInstanceDelta(writes, previousNodes);
    for (const [id, node] of writes) {
      if (this.isStructuralNodeChange(previousNodes[id], node)) {
        this._structureVersion += 1;
        break;
      }
    }
    this.revision += 1;

    const after: MutableDelta = {};
    for (const [id, node] of writes) after[id] = node;

    if (this.pending !== null) {
      mergeInto(this.pending.before, before, 'first');
      mergeInto(this.pending.after, after, 'last');
    }

    if (this.panelPauseDepth > 0) this.panelPauseDirty = true;
    this.emitter.emit({
      label,
      document: this.doc,
      affected: [...writes.keys()],
      ...(writtenFields === undefined ? {} : { writtenFields }),
    });
  }

  private commitComponents(
    label: string,
    writes: ReadonlyMap<ComponentId, ComponentDefinition | null>,
  ): void {
    if (writes.size === 0) return;

    const before: MutableComponentDelta = {};
    for (const id of writes.keys()) before[id] = this.doc.components[id] ?? null;
    this.doc = this.snapshot(
      {
        ...this.doc,
        components: applyComponentWrites(this.doc.components, writes),
      },
      new Set<NodeId>(),
    );
    this._structureVersion += 1;
    this.revision += 1;
    const after: MutableComponentDelta = {};
    for (const [id, definition] of writes) after[id] = definition;

    if (this.pending !== null) {
      mergeComponentsInto(this.pending.componentsBefore, before, 'first');
      mergeComponentsInto(this.pending.componentsAfter, after, 'last');
    }
    this.emitter.emit({ label, document: this.doc, affected: [] });
  }

  private commitVariables(
    label: string,
    writes: ReadonlyMap<VariableId, VariableDefinition | null>,
  ): void {
    if (writes.size === 0) return;

    const before: MutableVariableDelta = {};
    for (const id of writes.keys()) before[id] = this.doc.variables[id] ?? null;
    this.doc = this.snapshot(
      {
        ...this.doc,
        variables: applyVariableWrites(this.doc.variables, writes),
      },
      new Set<NodeId>(),
    );
    this.revision += 1;
    const after: MutableVariableDelta = {};
    for (const [id, variable] of writes) after[id] = variable;

    if (this.pending !== null) {
      mergeVariablesInto(this.pending.variablesBefore, before, 'first');
      mergeVariablesInto(this.pending.variablesAfter, after, 'last');
    }
    this.emitter.emit({ label, document: this.doc, affected: [] });
  }

  private commitFlows(
    label: string,
    writes: ReadonlyMap<string, PrototypeFlow | null>,
  ): void {
    if (writes.size === 0) return;
    const before: MutableFlowDelta = {};
    const currentFlows = this.doc.flows ?? {};
    for (const id of writes.keys()) before[id] = currentFlows[id] ?? null;
    this.doc = this.snapshot(
      {
        ...this.doc,
        flows: applyFlowWrites(currentFlows, writes),
      },
      new Set<NodeId>(),
    );
    this.revision += 1;
    const after: MutableFlowDelta = {};
    for (const [id, flow] of writes) after[id] = flow;
    if (this.pending !== null) {
      mergeFlowsInto(this.pending.flowsBefore, before, 'first');
      mergeFlowsInto(this.pending.flowsAfter, after, 'last');
    }
    this.emitter.emit({ label, document: this.doc, affected: [] });
  }

  private componentIdsContainingNode(nodeId: NodeId): ComponentId[] {
    const result: ComponentId[] = [];
    for (const definition of Object.values(this.doc.components)) {
      if (descendantsOf(this.doc.nodes, definition.rootId, true).includes(nodeId)) {
        result.push(definition.id);
      }
    }
    return result;
  }

  private bumpComponentStructureVersions(ids: Iterable<ComponentId>, label: string): void {
    const writes = new Map<ComponentId, ComponentDefinition | null>();
    for (const id of new Set(ids)) {
      const definition = this.doc.components[id];
      if (definition === undefined) continue;
      writes.set(id, { ...definition, structureVersion: definition.structureVersion + 1 });
    }
    this.commitComponents(label, writes);
  }

  private instanceRootForNode(id: NodeId): NodeId | undefined {
    const node = this.doc.nodes[id];
    if (node?.instanceId === undefined) return undefined;
    return Object.values(this.doc.nodes).find(
      (candidate) => candidate.instanceId === node.instanceId && candidate.instanceOf !== undefined,
    )?.id;
  }

  private markInstanceStructuralOverride(id: NodeId, label: string): void {
    const rootId = this.instanceRootForNode(id);
    if (rootId === undefined) return;
    const root = this.doc.nodes[rootId];
    if (root === undefined || root.instanceStructuralOverride === true) return;
    this.commit(
      label,
      new Map<NodeId, SceneNode | null>([
        [rootId, { ...root, instanceStructuralOverride: true } as SceneNode],
      ]),
    );
  }

  private isInternalInstanceClone(node: SceneNode, parentId: NodeId): boolean {
    const parent = this.doc.nodes[parentId];
    return (
      node.instanceId !== undefined &&
      node.instanceSourceId !== undefined &&
      parent?.instanceId === node.instanceId
    );
  }

  private trackAddedStructure(parentId: NodeId, node: SceneNode, label: string): void {
    if (this.isInternalInstanceClone(node, parentId)) return;
    const parent = this.doc.nodes[parentId];
    if (parent?.instanceId !== undefined) {
      this.markInstanceStructuralOverride(parent.id, label);
      return;
    }
    this.bumpComponentStructureVersions(this.componentIdsContainingNode(parentId), label);
  }

  private trackRemovedStructure(node: SceneNode, label: string): void {
    if (node.instanceId !== undefined) {
      // Removing the root deletes the whole instance; that is not a local
      // structural override. Removing a descendant is one.
      if (node.instanceOf === undefined) this.markInstanceStructuralOverride(node.id, label);
      return;
    }
    this.bumpComponentStructureVersions(
      this.componentIdsContainingNode(node.id).filter(
        (componentId) => this.doc.components[componentId]?.rootId !== node.id,
      ),
      label,
    );
  }

  private trackMovedStructure(node: SceneNode, newParentId: NodeId, label: string): void {
    if (node.instanceId !== undefined) {
      // Moving an instance root changes placement, not component topology.
      if (node.instanceOf === undefined) this.markInstanceStructuralOverride(node.id, label);
      return;
    }
    this.bumpComponentStructureVersions(
      [
        ...this.componentIdsContainingNode(node.id),
        ...this.componentIdsContainingNode(newParentId),
      ].filter((componentId) => this.doc.components[componentId]?.rootId !== node.id),
      label,
    );
  }

  /**
   * Applies source-node edits to every non-overridden node in its instances.
   *
   * The root position is an implicit placement offset: moving/resizing the
   * source from its top/left edge must move the instance by the same source
   * delta, while the instance's own placement offset remains intact. Once a
   * user moves an instance root, `position` is an explicit local override and
   * is left untouched by later source edits.
   */
  private propagateSourcePatch(
    sourceId: NodeId,
    patch: NodePatch,
    label: string,
    previousSource: SceneNode,
  ): void {
    const source = this.doc.nodes[sourceId];
    if (source === undefined || source.instanceId !== undefined) return;
    // v44 performance: the instance index replaces a full scan of the node map
    // per write. Documents without instances pay a single map lookup here.
    const instances = this.instanceIndex.get(sourceId);
    if (instances === undefined || instances.size === 0) return;
    const writes = new Map<NodeId, SceneNode | null>();
    for (const instanceId of instances) {
      const node = this.doc.nodes[instanceId];
      if (node === undefined || node.instanceId === undefined) continue;
      const overridden = new Set(node.instanceOverrideKeys ?? []);
      const inherited: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(patch)) {
        if (isInstanceMetadataKey(key) || overridden.has(key)) continue;
        if (
          node.instanceOf !== undefined &&
          key === 'position' &&
          value !== undefined &&
          previousSource.position !== undefined &&
          source.position !== undefined
        ) {
          // Preserve the instance's placement offset while translating the
          // corresponding source anchor. This is essential for top/left
          // resizes, where source position and size change together.
          inherited.position = {
            x: node.position.x + (source.position.x - previousSource.position.x),
            y: node.position.y + (source.position.y - previousSource.position.y),
          };
          continue;
        }
        inherited[key] = value;
      }
      if (Object.keys(inherited).length === 0) continue;
      const next = { ...node, ...inherited } as SceneNode;
      writes.set(node.id, next.type === 'path' ? withPathMirrors(next) : next);
    }
    this.expandLayoutAndConstraintWrites(writes, this.doc.nodes);
    this.commit(label, writes);
  }

  // -------------------------------------------------------------- mutations

  /** Inserts `node` under `parentId`, optionally at a specific child index. */
  add(node: SceneNode, parentId: NodeId, index?: number, label = 'Add'): SceneNode {
    return this.transact(label, () => {
      const parent = this.require(parentId);
      if (!isContainer(parent)) {
        throw new Error(`Node ${parentId} (${parent.type}) cannot contain children`);
      }
      assertValidInstancePlacement(this.doc.nodes, node, parentId);
      if (this.doc.nodes[node.id] !== undefined) {
        throw new Error(`Duplicate node id: ${node.id}`);
      }
      validateNodeLayoutFields(node);
      if (typeof node.name !== 'string' || node.name.trim().length === 0) {
        throw new RangeError('Node name must be a non-empty string');
      }
      if (!Number.isFinite(node.position.x) || !Number.isFinite(node.position.y)) {
        throw new RangeError('Node position must be finite numbers');
      }
      if (
        !Number.isFinite(node.size.width) ||
        !Number.isFinite(node.size.height) ||
        node.size.width < 0 ||
        node.size.height < 0
      ) {
        throw new RangeError('Node size must be finite and non-negative');
      }
      if (!Number.isFinite(node.rotation)) {
        throw new RangeError('Node rotation must be a finite number');
      }
      if (!Number.isFinite(node.opacity) || node.opacity < 0 || node.opacity > 1) {
        throw new RangeError('Node opacity must be between 0 and 1');
      }
      if (node.type === 'text' && (!Number.isFinite(node.fontSize) || node.fontSize <= 0)) {
        throw new RangeError('Text fontSize must be a finite number greater than zero');
      }
      // Imported nodes may carry explicit ids (rect42, ...). Advancing the
      // counter past them keeps future generated ids collision-free.
      reserveIdCounter(idOrdinal(node.id));

      const placedRaw = { ...node, parent: parentId } as SceneNode;
      const placed =
        placedRaw.type === 'path' ? withPathMirrors(placedRaw) : placedRaw;
      const writes = new Map<NodeId, SceneNode | null>();
      writes.set(node.id, placed);
      writes.set(
        parentId,
        { ...parent, children: insertAt(parent.children, node.id, index) } as SceneNode,
      );
      this.commit(label, writes);
      this.trackAddedStructure(parentId, placed, label);
      this.syncAutoLayoutForSeeds([{ id: node.id, parentId }], label);
      return this.doc.nodes[node.id] ?? placed;
    });
  }

  /**
   * Registers an existing scene node as a main component. The source stays in
   * place and remains an ordinary renderable node; the separate definition is
   * what future instance creation will reference.
   */
  createComponent(rootId: NodeId, name?: string): ComponentDefinition {
    return this.transact('Create component', () => {
      const root = this.require(rootId);
      const existing = this.getComponentForRoot(rootId);
      if (existing !== undefined) return existing;
      const trimmed = name?.trim();
      const definition: ComponentDefinition = {
        id: createId('component'),
        name: trimmed === undefined || trimmed.length === 0 ? root.name : trimmed,
        rootId,
        structureVersion: 0,
      };
      this.commitComponents(
        'Create component',
        new Map<ComponentId, ComponentDefinition | null>([[definition.id, definition]]),
      );
      return definition;
    });
  }

  /** Creates a persistent typed variable/token in one history entry. */
  createVariable(input: CreateVariableInput, label = 'Create variable'): VariableDefinition {
    return this.transact(label, () => {
      const name = input.name.trim();
      if (name.length === 0) throw new TypeError('Variable name cannot be empty');
      if (!isVariableType(input.type)) throw new TypeError(`Unsupported variable type: ${input.type}`);
      if (Object.values(this.doc.variables).some((variable) => variable.name === name)) {
        throw new Error(`Variable name already exists: ${name}`);
      }
      assertVariableValue(input.value, input.type, 'variable.value');
      const id = createId('variable');
      const definition = {
        id,
        name,
        type: input.type,
        value: input.value,
        ...(input.aliasOf === undefined ? {} : { aliasOf: input.aliasOf }),
        ...(input.description === undefined ? {} : { description: input.description }),
      } as VariableDefinition;
      this.validateVariableAlias(definition);
      this.commitVariables(label, new Map<VariableId, VariableDefinition | null>([[id, definition]]));
      return definition;
    });
  }

  /** Token is an intentionally explicit alias for the variable API. */
  createToken(input: CreateVariableInput, label = 'Create token'): VariableDefinition {
    return this.createVariable(input, label);
  }

  updateVariable(id: VariableId, patch: VariablePatch, label = 'Update variable'): VariableDefinition {
    return this.transact(label, () => {
      const current = this.doc.variables[id];
      if (current === undefined) throw new Error(`Unknown variable ${id}`);
      const nextType = patch.type ?? current.type;
      if (!isVariableType(nextType)) throw new TypeError(`Unsupported variable type: ${nextType}`);
      const nextValue = patch.value === undefined ? current.value : patch.value;
      assertVariableValue(nextValue, nextType, `variables.${id}.value`);
      const nextName = patch.name === undefined ? current.name : patch.name.trim();
      if (nextName.length === 0) throw new TypeError('Variable name cannot be empty');
      if (
        Object.values(this.doc.variables).some(
          (variable) => variable.id !== id && variable.name === nextName,
        )
      ) {
        throw new Error(`Variable name already exists: ${nextName}`);
      }
      const aliasOf = patch.aliasOf === null ? undefined : patch.aliasOf ?? current.aliasOf;
      const next = {
        id,
        name: nextName,
        type: nextType,
        value: nextValue,
        ...(aliasOf === undefined ? {} : { aliasOf }),
        ...(patch.description === undefined
          ? current.description === undefined
            ? {}
            : { description: current.description }
          : { description: patch.description }),
      } as VariableDefinition;
      this.validateVariableAlias(next);
      if (nextType !== current.type) {
        if (Object.values(this.doc.variables).some((variable) => variable.id !== id && variable.aliasOf === id)) {
          throw new Error(`Variable ${id} cannot change type while aliases reference it`);
        }
        for (const node of Object.values(this.doc.nodes)) {
          for (const [key, variableId] of Object.entries(node.variableBindings ?? {})) {
            if (variableId === id && variableTypeForBinding(key as VariableBindingKey) !== nextType) {
              throw new Error(`Variable ${id} is bound to incompatible property ${key}`);
            }
          }
        }
      }
      if (
        current.name === next.name &&
        current.type === next.type &&
        Object.is(current.value, next.value) &&
        current.aliasOf === next.aliasOf &&
        current.description === next.description
      ) {
        return current;
      }
      this.commitVariables(label, new Map<VariableId, VariableDefinition | null>([[id, next]]));
      if (next.type === 'number') {
        const boundFrameSeeds: LayoutSeed[] = [];
        for (const node of Object.values(this.doc.nodes)) {
          if (
            node.variableBindings !== undefined &&
            Object.values(node.variableBindings).includes(id)
          ) {
            boundFrameSeeds.push({ id: node.id, parentId: node.parent });
          }
        }
        if (boundFrameSeeds.length > 0) {
          this.syncAutoLayoutForSeeds(boundFrameSeeds, label);
        }
      }
      return next;
    });
  }

  updateToken(id: VariableId, patch: VariablePatch, label = 'Update token'): VariableDefinition {
    return this.updateVariable(id, patch, label);
  }

  removeVariable(id: VariableId, label = 'Delete variable'): boolean {
    return this.transact(label, () => {
      if (this.doc.variables[id] === undefined) return false;
      const referencedByNode = Object.values(this.doc.nodes).some((node) =>
        Object.values(node.variableBindings ?? {}).includes(id),
      );
      const referencedByAlias = Object.values(this.doc.variables).some(
        (variable) => variable.aliasOf === id,
      );
      if (referencedByNode || referencedByAlias) {
        throw new Error(`Variable ${id} is still referenced`);
      }
      this.commitVariables(label, new Map<VariableId, VariableDefinition | null>([[id, null]]));
      return true;
    });
  }

  removeToken(id: VariableId, label = 'Delete token'): boolean {
    return this.removeVariable(id, label);
  }

  bindVariable(
    nodeId: NodeId,
    key: VariableBindingKey,
    variableId: VariableId,
    label = 'Bind variable',
  ): SceneNode {
    if (!isVariableBindingKey(key)) throw new TypeError(`Unsupported variable binding: ${key}`);
    const variable = resolveVariable(this.doc.variables, variableId);
    if (variable === undefined) throw new Error(`Unknown variable ${variableId}`);
    if (variable.type !== variableTypeForBinding(key)) {
      throw new TypeError(`${variable.type} variable cannot bind to ${key}`);
    }
    const node = this.require(nodeId);
    const bindings = { ...(node.variableBindings ?? {}), [key]: variableId };
    return this.update(nodeId, { variableBindings: bindings }, label);
  }

  unbindVariable(nodeId: NodeId, key: VariableBindingKey, label = 'Unbind variable'): SceneNode {
    const node = this.require(nodeId);
    if (node.variableBindings?.[key] === undefined) return node;
    const bindings = { ...(node.variableBindings ?? {}) };
    delete bindings[key];
    return this.update(
      nodeId,
      { variableBindings: bindings },
      label,
    );
  }

  getVariableBinding(nodeId: NodeId, key: VariableBindingKey): VariableId | undefined {
    return this.require(nodeId).variableBindings?.[key];
  }

  private validateVariableAlias(variable: VariableDefinition): void {
    if (variable.aliasOf === undefined) return;
    if (variable.aliasOf === variable.id) throw new Error(`Variable ${variable.id} cannot alias itself`);
    const target = this.doc.variables[variable.aliasOf];
    if (target === undefined) throw new Error(`Unknown variable alias ${variable.aliasOf}`);
    if (target.type !== variable.type) {
      throw new TypeError(
        `Variable ${variable.id} has an incompatible alias: ${target.type} cannot be used as ${variable.type}`,
      );
    }
    const candidateMap = { ...this.doc.variables, [variable.id]: variable };
    if (resolveVariable(candidateMap, variable.id) === undefined) {
      throw new Error(`Variable alias cycle detected at ${variable.id}`);
    }
  }

  /**
   * Creates a detached scene clone linked back to a component definition.
   * Every cloned node remembers its source node so later source edits can flow
   * into the instance until that property is locally overridden.
   */
  createInstance(
    componentId: ComponentId,
    parentId: NodeId,
    position?: Vec2,
    label = 'Create instance',
  ): NodeId {
    // Reject an invalid Pasteboard target before opening a transaction. The UI
    // can surface the same invariant without producing a silent no-op or an
    // empty history entry.
    const preflightDefinition = this.getComponent(componentId);
    if (preflightDefinition === undefined) throw new Error(`Unknown component ${componentId}`);
    const preflightParent = this.require(parentId);
    if (!isContainer(preflightParent)) {
      throw new Error(`Node ${parentId} (${preflightParent.type}) cannot contain children`);
    }
    if (artboardOwnerInStore(this.doc.nodes, parentId) === null) {
      throw new Error(`Instance must be placed inside an artboard; target ${parentId} is on the Pasteboard`);
    }

    return this.transact(label, () => {
      const definition = this.getComponent(componentId);
      if (definition === undefined) throw new Error(`Unknown component ${componentId}`);
      const parent = this.require(parentId);
      if (!isContainer(parent)) {
        throw new Error(`Node ${parentId} (${parent.type}) cannot contain children`);
      }
      const clone = cloneSubtree(this.doc.nodes, definition.rootId);
      if (clone === null) throw new Error(`Component source ${definition.rootId} is missing`);
      const sourceIds = descendantsOf(this.doc.nodes, definition.rootId, true);
      const clonedNodes = [clone.node, ...clone.descendants];
      if (sourceIds.length !== clonedNodes.length) {
        throw new Error(`Component ${componentId} source tree could not be cloned`);
      }
      const instanceId = createId('instance');
      const clean = (node: SceneNode): SceneNode => {
        const {
          instanceOf: _instanceOf,
          instanceId: _instanceId,
          instanceSourceId: _instanceSourceId,
          instanceOverrideKeys: _instanceOverrideKeys,
          instanceStructureVersion: _instanceStructureVersion,
          instanceStructuralOverride: _instanceStructuralOverride,
          ...withoutInstanceMetadata
        } = node;
        return withoutInstanceMetadata as SceneNode;
      };
      const decorate = (node: SceneNode, sourceId: NodeId, isRoot: boolean): SceneNode => ({
        ...clean(node),
        ...(isRoot
          ? {
              instanceOf: componentId,
              instanceStructureVersion: definition.structureVersion,
              instanceStructuralOverride: false,
            }
          : {}),
        instanceId,
        instanceSourceId: sourceId,
        instanceOverrideKeys: [],
      });
      const root = decorate(clonedNodes[0] as SceneNode, sourceIds[0] as NodeId, true);
      const placedRoot = this.add(
        {
          ...root,
          parent: null,
          children: [],
          position: position ?? {
            x: root.position.x + DUPLICATE_OFFSET.x,
            y: root.position.y + DUPLICATE_OFFSET.y,
          },
        } as SceneNode,
        parentId,
        undefined,
        label,
      );
      for (let index = 1; index < clonedNodes.length; index += 1) {
        const sourceId = sourceIds[index];
        const cloned = clonedNodes[index];
        if (sourceId === undefined || cloned === undefined) continue;
        this.add(
          { ...decorate(cloned, sourceId, false), children: [] },
          cloned.parent ?? placedRoot.id,
          undefined,
          label,
        );
      }
      return placedRoot.id;
    });
  }

  getInstanceOverrideKeys(id: NodeId): readonly string[] {
    return [...(this.require(id).instanceOverrideKeys ?? [])];
  }

  getInstanceRootId(id: NodeId): NodeId | undefined {
    this.require(id);
    return this.instanceRootForNode(id);
  }

  getInstanceStructureStatus(id: NodeId): InstanceStructureStatus | undefined {
    this.require(id);
    const rootId = this.instanceRootForNode(id);
    if (rootId === undefined) return undefined;
    let snapshotCache = this.structureCache.get(this.doc);
    if (snapshotCache === undefined) {
      snapshotCache = new Map<NodeId, InstanceStructureStatus | undefined>();
      this.structureCache.set(this.doc, snapshotCache);
    }
    if (!snapshotCache.has(rootId)) {
      snapshotCache.set(rootId, compareInstanceStructure(this.doc.nodes, this.doc.components, rootId));
    }
    return snapshotCache.get(rootId);
  }

  syncInstanceStructure(
    id: NodeId,
    policy: StructuralConflictPolicy = 'cancel',
    label = 'Sync instance structure',
  ): InstanceStructureSyncResult {
    this.require(id);
    const rootId = this.instanceRootForNode(id);
    if (rootId === undefined) {
      return Object.freeze({
        applied: false,
        policy,
        conflicts: Object.freeze([]),
        discardedOverrideKeys: Object.freeze([]),
        before: undefined,
        after: undefined,
      });
    }

    const before = this.getInstanceStructureStatus(rootId);
    if (before === undefined || before.status === 'in-sync') {
      return Object.freeze({
        applied: false,
        policy,
        conflicts: Object.freeze([]),
        discardedOverrideKeys: Object.freeze([]),
        before,
        after: before,
      });
    }

    const root = this.require(rootId);
    const componentId = root.instanceOf;
    const component = componentId === undefined ? undefined : this.doc.components[componentId];
    const sourceRoot = component === undefined ? undefined : this.doc.nodes[component.rootId];
    if (component === undefined || sourceRoot === undefined) {
      return Object.freeze({
        applied: false,
        policy,
        conflicts: Object.freeze([]),
        discardedOverrideKeys: Object.freeze([]),
        before,
        after: before,
      });
    }

    const sourceIds = descendantsOf(this.doc.nodes, component.rootId, true);
    const sourceSet = new Set(sourceIds);
    const members = Object.values(this.doc.nodes).filter(
      (node) => node.instanceId === root.instanceId,
    );
    const mapping = new Map<NodeId, SceneNode>();
    mapping.set(component.rootId, root);
    const orphanIds = new Set<NodeId>();
    for (const member of members) {
      if (member.id === root.id) continue;
      const sourceId = member.instanceSourceId;
      if (
        sourceId === undefined ||
        !sourceSet.has(sourceId) ||
        mapping.has(sourceId)
      ) {
        orphanIds.add(member.id);
        continue;
      }
      mapping.set(sourceId, member);
    }

    const conflicts: StructuralSyncConflict[] = [];
    if (root.instanceStructuralOverride === true) {
      conflicts.push({
        type: 'local-structural-override',
        instanceNodeId: root.id,
        overrideKeys: [],
      });
    }
    const discardedOverrideKeys = new Set<string>();
    for (const member of members) {
      if (!orphanIds.has(member.id)) continue;
      const keys = [...(member.instanceOverrideKeys ?? [])];
      if (keys.length === 0) continue;
      keys.forEach((key) => discardedOverrideKeys.add(key));
      conflicts.push({
        type: 'removed-overridden-node',
        instanceNodeId: member.id,
        ...(member.instanceSourceId === undefined
          ? {}
          : { sourceId: member.instanceSourceId }),
        overrideKeys: Object.freeze(keys),
      });
    }

    if (policy === 'cancel') {
      return Object.freeze({
        applied: false,
        policy,
        conflicts: Object.freeze(conflicts),
        discardedOverrideKeys: Object.freeze([...discardedOverrideKeys].sort()),
        before,
        after: before,
      });
    }

    const orphanRoots = members.filter(
      (member) =>
        orphanIds.has(member.id) &&
        (member.parent === null || !orphanIds.has(member.parent)),
    );
    const localStructureRoots: SceneNode[] = [];
    const collectLocalRoots = (parentId: NodeId): void => {
      const parent = this.doc.nodes[parentId];
      if (parent === undefined) return;
      for (const childId of parent.children) {
        const child = this.doc.nodes[childId];
        if (child === undefined) continue;
        const isMappedMember =
          child.instanceId === root.instanceId &&
          child.instanceSourceId !== undefined &&
          sourceSet.has(child.instanceSourceId) &&
          !orphanIds.has(child.id);
        if (isMappedMember) collectLocalRoots(child.id);
        else if (child.instanceId !== root.instanceId || child.instanceSourceId === undefined) {
          localStructureRoots.push(child);
        }
      }
    };
    collectLocalRoots(root.id);

    const stripInstanceMetadata = (node: SceneNode): SceneNode => {
      const {
        instanceOf: _instanceOf,
        instanceId: _instanceId,
        instanceSourceId: _instanceSourceId,
        instanceOverrideKeys: _instanceOverrideKeys,
        instanceStructureVersion: _instanceStructureVersion,
        instanceStructuralOverride: _instanceStructuralOverride,
        ...withoutInstanceMetadata
      } = node;
      return withoutInstanceMetadata as SceneNode;
    };

    if (policy === 'keep-local') {
      this.transact(label, () => {
        const writes = new Map<NodeId, SceneNode | null>();
        for (const orphanRoot of orphanRoots) {
          for (const doomedId of descendantsOf(this.doc.nodes, orphanRoot.id, true)) {
            const doomed = this.doc.nodes[doomedId];
            if (doomed !== undefined) writes.set(doomedId, stripInstanceMetadata(doomed));
          }
        }
        const currentRoot = this.require(rootId);
        if (
          currentRoot.instanceStructureVersion !== component.structureVersion ||
          currentRoot.instanceStructuralOverride !== true
        ) {
          writes.set(rootId, {
            ...currentRoot,
            instanceStructureVersion: component.structureVersion,
            instanceStructuralOverride: true,
          } as SceneNode);
        }
        this.commit(label, writes);
      });
      const after = this.getInstanceStructureStatus(rootId);
      return Object.freeze({
        applied: after !== before,
        policy,
        conflicts: Object.freeze(conflicts),
        discardedOverrideKeys: Object.freeze([]),
        before,
        after,
      });
    }

    // `remove-source-match` is the explicit destructive path: it rebuilds the
    // instance topology from source and drops orphan/local structural nodes.
    const currentNodes = this.doc.nodes;
    const doomed = new Set<NodeId>();
    for (const doomedRoot of [...orphanRoots, ...localStructureRoots]) {
      for (const doomedId of descendantsOf(currentNodes, doomedRoot.id, true)) {
        doomed.add(doomedId);
      }
    }
    const sourceToClone = new Map<NodeId, SceneNode>(mapping);
    const newCloneIds = new Set<NodeId>();
    for (const sourceId of sourceIds) {
      if (sourceToClone.has(sourceId)) continue;
      const source = currentNodes[sourceId];
      if (source === undefined) continue;
      const idForClone = createId(source.type);
      sourceToClone.set(sourceId, {
        ...stripInstanceMetadata(source),
        id: idForClone,
        parent: null,
        children: [],
      } as SceneNode);
      newCloneIds.add(idForClone);
    }

    const writes = new Map<NodeId, SceneNode | null>();
    for (const doomedId of doomed) writes.set(doomedId, null);

    for (const sourceId of sourceIds) {
      const source = currentNodes[sourceId];
      const clone = sourceToClone.get(sourceId);
      if (source === undefined || clone === undefined) continue;
      const existing = newCloneIds.has(clone.id) ? undefined : currentNodes[clone.id];
      const isRoot: boolean = sourceId === component.rootId;
      const expectedParent: NodeId | null | undefined = isRoot
        ? root.parent
        : source.parent === null
          ? root.id
          : sourceToClone.get(source.parent)?.id;
      if (expectedParent === undefined) {
        throw new Error(`Cannot sync instance ${root.id}: source parent ${source.parent} is unmapped`);
      }

      const overrideKeys = new Set(existing?.instanceOverrideKeys ?? []);
      let position = existing?.position ?? source.position;
      let rotation = existing?.rotation ?? source.rotation;
      if (!isRoot && existing !== undefined && existing.parent !== expectedParent) {
        if (!overrideKeys.has('position')) {
          position = source.position;
        } else if (
          existing.parent !== null &&
          expectedParent !== null &&
          currentNodes[expectedParent] !== undefined
        ) {
          const fromSpace = worldMatrix(currentNodes, existing.parent);
          const toSpace = worldMatrix(currentNodes, expectedParent);
          const half = { x: existing.size.width / 2, y: existing.size.height / 2 };
          const centre = {
            x: existing.position.x + half.x,
            y: existing.position.y + half.y,
          };
          const mapped = toInversePoint(toSpace, applyToPoint(fromSpace, centre));
          if (mapped !== null) {
            position = { x: mapped.x - half.x, y: mapped.y - half.y };
          }
        }
        if (!overrideKeys.has('rotation')) {
          rotation = source.rotation;
        } else if (
          existing.parent !== null &&
          expectedParent !== null &&
          currentNodes[expectedParent] !== undefined
        ) {
          const fromSpace = worldMatrix(currentNodes, existing.parent);
          const toSpace = worldMatrix(currentNodes, expectedParent);
          rotation = normalizeAngle(
            Math.atan2(fromSpace.b, fromSpace.a) +
              existing.rotation -
              Math.atan2(toSpace.b, toSpace.a),
          );
        }
      }

      const base = stripInstanceMetadata(existing ?? clone);
      const children = source.children.map((childSourceId) => {
        const childClone = sourceToClone.get(childSourceId);
        if (childClone === undefined) {
          throw new Error(`Cannot sync instance ${root.id}: child ${childSourceId} is unmapped`);
        }
        return childClone.id;
      });
      const next = {
        ...base,
        parent: expectedParent,
        children,
        position,
        rotation,
        instanceId: root.instanceId,
        instanceSourceId: sourceId,
        instanceOverrideKeys: existing === undefined ? [] : [...(existing.instanceOverrideKeys ?? [])],
        ...(isRoot
          ? {
              instanceOf: component.id,
              instanceStructureVersion: component.structureVersion,
              instanceStructuralOverride: false,
            }
          : {}),
      } as SceneNode;
      writes.set(next.id, next);
    }

    this.transact(label, () => {
      this.commit(label, writes);
    });
    const after = this.getInstanceStructureStatus(rootId);
    return Object.freeze({
      applied: true,
      policy,
      conflicts: Object.freeze(conflicts),
      discardedOverrideKeys: Object.freeze([...discardedOverrideKeys].sort()),
      before,
      after,
    });
  }

  getInstanceOverrideCount(id: NodeId): number {
    const node = this.require(id);
    if (node.instanceId === undefined) return 0;
    return Object.values(this.doc.nodes)
      .filter((candidate) => candidate.instanceId === node.instanceId)
      .reduce((total, candidate) => total + (candidate.instanceOverrideKeys?.length ?? 0), 0);
  }

  /** Restores all locally overridden properties in an instance from its source. */
  resetInstanceOverrides(id: NodeId, label = 'Reset instance overrides'): void {
    this.transact(label, () => {
      const node = this.require(id);
      if (node.instanceId === undefined) return;
      const writes = new Map<NodeId, SceneNode | null>();
      for (const clone of Object.values(this.doc.nodes)) {
        if (clone.instanceId !== node.instanceId || clone.instanceSourceId === undefined) continue;
        const keys = clone.instanceOverrideKeys ?? [];
        if (keys.length === 0) continue;
        const source = this.doc.nodes[clone.instanceSourceId];
        if (source === undefined) continue;
        const restored: Record<string, unknown> = {};
        const sourceRecord = source as unknown as Record<string, unknown>;
        for (const key of keys) {
          if (key in sourceRecord && !isInstanceMetadataKey(key)) restored[key] = sourceRecord[key];
        }
        writes.set(
          clone.id,
          { ...clone, ...restored, instanceOverrideKeys: [] } as SceneNode,
        );
      }
      this.commit(label, writes);
    });
  }

  /** Removes a component definition while leaving its source node untouched. */
  detachComponent(rootId: NodeId, label = 'Detach component'): boolean {
    return this.transact(label, () => {
      const definition = this.getComponentForRoot(rootId);
      if (definition === undefined) return false;
      this.commitComponents(
        label,
        new Map<ComponentId, ComponentDefinition | null>([[definition.id, null]]),
      );
      return true;
    });
  }

  /**
   * Shallow-merges `patch` into the node identified by `id`.
   *
   * The patch is validated first (see `sanitizePatch`), and patches that change
   * nothing are dropped silently — no commit, no history entry, no notification.
   * That keeps drag loops and repeated setter calls from spamming the undo stack
   * and subscribers with no-op entries.
   */
  /**
   * Folds responsive child constraints and incremental Auto Layout evaluation
   * directly into `writes` so `update` and `updateMany` land in one atomic commit.
   */
  private expandLayoutAndConstraintWrites(
    writes: Map<NodeId, SceneNode | null>,
    previousNodes: NodeMap,
  ): void {
    let view: Record<NodeId, SceneNode> | null = null;
    const ensureView = (): Record<NodeId, SceneNode> => {
      if (view === null) {
        view = { ...previousNodes } as Record<NodeId, SceneNode>;
        for (const [wid, wnode] of writes) {
          if (wnode !== null) view[wid] = wnode;
        }
      }
      return view;
    };

    // 1. Responsive Constraints on resized frames
    for (const [id, nextNode] of [...writes.entries()]) {
      if (nextNode === null || nextNode.type !== 'frame') continue;
      const prevNode = previousNodes[id];
      if (prevNode === undefined || prevNode.type !== 'frame') continue;
      if (
        Math.abs(nextNode.size.width - prevNode.size.width) > 1e-4 ||
        Math.abs(nextNode.size.height - prevNode.size.height) > 1e-4
      ) {
        if (nextNode.children.length > 0) {
          const v = ensureView();
          for (const [cid, cnode] of collectConstraintResizeWrites(
            v,
            id,
            prevNode.size,
            nextNode.size,
          )) {
            writes.set(cid, cnode);
          }
        }
      }
    }

    // 1.5. Smart direction-switch adaptation when an Auto Layout frame switches
    // between horizontal (Row/Wrap), vertical (Col), and 2D Grid so existing
    // percentage column-splits don't leave half the frame empty or shrink cells.
    for (const [id, nextNode] of [...writes.entries()]) {
      if (nextNode === null || nextNode.type !== 'frame') continue;
      const prevNode = previousNodes[id];
      if (prevNode === undefined || prevNode.type !== 'frame') continue;
      const prevMode = prevNode.layoutMode ?? 'none';
      const nextMode = nextNode.layoutMode ?? 'none';
      if (prevMode === 'none' || nextMode === 'none' || prevMode === nextMode) continue;

      const v = ensureView();
      const prevWasHoriz = prevMode === 'horizontal' || prevMode === 'wrap' || prevMode === 'grid';
      const nextIsVert = nextMode === 'vertical';
      const nextIsGrid = nextMode === 'grid';
      const prevWasVert = prevMode === 'vertical';
      const nextIsHoriz = nextMode === 'horizontal' || nextMode === 'wrap' || nextMode === 'grid';

      for (const childId of nextNode.children) {
        const child = v[childId];
        if (child === undefined || (child.layoutPositioning ?? 'auto') === 'absolute') continue;
        let patchedChild: SceneNode | null = null;
        if (prevWasHoriz && nextIsVert && child.layoutSizingHorizontal === 'percent') {
          patchedChild = { ...child, layoutSizingHorizontal: 'fill' };
        } else if (nextIsGrid && child.layoutSizingHorizontal === 'percent') {
          patchedChild = { ...child, layoutSizingHorizontal: 'fill' };
        } else if (prevWasVert && nextIsHoriz && child.layoutSizingVertical === 'percent') {
          patchedChild = { ...child, layoutSizingVertical: 'fixed' };
        }
        if (patchedChild !== null) {
          v[childId] = patchedChild;
          writes.set(childId, patchedChild);
        }
      }
    }

    // 2. Auto Layout incremental evaluation (O(depth) fast exit when no Auto Layout is touched)
    const seeds: LayoutSeed[] = [];
    for (const [id, nextNode] of writes) {
      seeds.push({
        id,
        parentId: nextNode?.parent ?? previousNodes[id]?.parent ?? null,
      });
    }
    const v = ensureView();
    const affectedFrames = collectAffectedAutoLayoutFrames(v, seeds);
    if (affectedFrames.length > 0) {
      for (const [lid, lnode] of syncAutoLayoutFrames(v, affectedFrames, this.doc.variables, this.textMeasure)) {
        writes.set(lid, lnode);
      }
    }
  }

  update(id: NodeId, patch: NodePatch, label = 'Update'): SceneNode {
    const clean = sanitizePatch(patch);
    return this.transact(label, () => {
      const current = this.require(id);
      const write = this.computeNodeWrite(current, clean);
      if (write === null) return current;
      const writes = new Map<NodeId, SceneNode | null>([[id, write.node]]);
      const writtenFields: Record<NodeId, readonly string[]> = {
        [id]: Object.keys(write.patch),
      };
      this.expandLayoutAndConstraintWrites(writes, this.doc.nodes);
      this.commit(label, writes, writtenFields);
      this.propagateSourcePatch(id, write.patch, label, current);
      return this.doc.nodes[id] ?? write.node;
    });
  }

  /**
   * v44 performance: batched sibling of `update` for multi-node gestures.
   * Validates and normalises every patch, then lands them in ONE commit —
   * a 120-shape drag used to pay the full commit price (map spread, freeze
   * walk, retention, instance scan, subscriber fan-out) once per node per
   * pointer-move; now the whole frame is a single write and a single
   * notification. Atomic: if any patch is invalid the transaction rolls back
   * and nothing lands. No-op patches are skipped exactly like `update`.
   */
  updateMany(
    updates: ReadonlyArray<{ id: NodeId; patch: NodePatch }>,
    label = 'Update',
  ): void {
    if (updates.length === 0) return;
    this.transact(label, () => {
      const writes = new Map<NodeId, SceneNode | null>();
      const writtenFields: Record<NodeId, readonly string[]> = {};
      const propagated: Array<{ id: NodeId; patch: NodePatch; previous: SceneNode }> = [];
      for (const { id, patch } of updates) {
        const clean = sanitizePatch(patch);
        const current = this.require(id);
        const write = this.computeNodeWrite(current, clean);
        if (write === null) continue;
        writes.set(id, write.node);
        writtenFields[id] = Object.keys(write.patch);
        propagated.push({ id, patch: write.patch, previous: current });
      }
      if (writes.size === 0) return;
      this.expandLayoutAndConstraintWrites(writes, this.doc.nodes);
      this.commit(label, writes, writtenFields);
      for (const item of propagated) {
        this.propagateSourcePatch(item.id, item.patch, label, item.previous);
      }
    });
  }

  /** Batched position writes — the hot path of multi-select drags. */
  setPositions(
    entries: ReadonlyArray<readonly [NodeId, Vec2]>,
    label = 'Move',
    options?: { readonly skipAutoLayout?: boolean },
  ): void {
    if (entries.length === 0) return;
    if (options?.skipAutoLayout === true) {
      this.transact(label, () => {
        const writes = new Map<NodeId, SceneNode | null>();
        const writtenFields: Record<NodeId, readonly string[]> = {};
        const propagated: Array<{ id: NodeId; patch: NodePatch; previous: SceneNode }> = [];
        for (const [id, position] of entries) {
          const clean = sanitizePatch({ position });
          const current = this.require(id);
          const write = this.computeNodeWrite(current, clean);
          if (write === null) continue;
          writes.set(id, write.node);
          writtenFields[id] = Object.keys(write.patch);
          propagated.push({ id, patch: write.patch, previous: current });
        }
        if (writes.size === 0) return;
        this.commit(label, writes, writtenFields);
        for (const item of propagated) {
          this.propagateSourcePatch(item.id, item.patch, label, item.previous);
        }
      });
      return;
    }
    this.updateMany(
      entries.map(([id, position]) => ({ id, patch: { position } as NodePatch })),
      label,
    );
  }

  /** Forces an immediate Auto Layout pass on `frameId` (e.g. snapping a dragged child back to its slot on release). */
  reflowAutoLayout(frameId: NodeId, label = 'Auto layout'): void {
    const node = this.doc.nodes[frameId];
    if (node === undefined) return;
    this.syncAutoLayoutForSeeds([{ id: frameId, parentId: node.parent }], label);
  }

  /**
   * Pure: normalises `clean` against `current` (corner clamps, path contour
   * scaling, instance override bookkeeping) and returns the next node plus
   * the patch worth propagating to instances — or null when the patch would
   * change nothing. Extracted verbatim from `update` so `updateMany` shares
   * one code path for validation and normalisation.
   */
  private computeNodeWrite(
    current: SceneNode,
    clean: NodePatch,
  ): { node: SceneNode; patch: NodePatch } | null {
    const nextSize = clean.size ?? current.size;
    const supportsCornerRadius =
      current.type === 'rect' || current.type === 'frame' || current.type === 'image';
    const radiusLimit = supportsCornerRadius
      ? Math.max(0, Math.min(nextSize.width, nextSize.height) / 2)
      : 0;
    const requestedRadius = clean.cornerRadius ?? current.cornerRadius;
    const normalizedRadius = Math.max(0, Math.min(radiusLimit, requestedRadius));
    // Independent corners re-clamp against the next size exactly like the
    // uniform radius: shrinking a box pulls every corner back into range.
    // An explicit `cornerRadii: undefined` in the patch means "collapse to
    // uniform" and must win over the current array.
    const patchClearsRadii = 'cornerRadii' in clean && clean.cornerRadii === undefined;
    const existingRadii = supportsCornerRadius
      ? (clean.cornerRadii ?? (patchClearsRadii ? undefined : current.cornerRadii))
      : undefined;
    const nextRadii =
      existingRadii === undefined
        ? undefined
        : ([
            0,
            1,
            2,
            3,
          ].map((index) =>
            Math.max(
              0,
              Math.min(
                radiusLimit,
                Number.isFinite(existingRadii[index] ?? 0) ? (existingRadii[index] ?? 0) : 0,
              ),
            ),
          ) as [number, number, number, number]);
    let normalized: NodePatch =
      clean.cornerRadius !== undefined ||
      (clean.size !== undefined && normalizedRadius !== current.cornerRadius)
        ? { ...clean, cornerRadius: normalizedRadius }
        : clean;
    if (nextRadii !== undefined) {
      const unchanged =
        current.cornerRadii !== undefined &&
        nextRadii.every(
          (radius, index) => radius === (current.cornerRadii as readonly number[])[index],
        );
      if (!unchanged) normalized = { ...normalized, cornerRadii: nextRadii };
    } else if (clean.cornerRadii !== undefined && !supportsCornerRadius) {
      // Corner radii only exist on boxy nodes; strip them elsewhere.
      const { cornerRadii: _stripped, ...rest } = normalized;
      normalized = rest;
    }
    // Path contours live in the node's local box. Generic resize handles
    // must scale every contour with that box, otherwise a path would visibly
    // shear away from the selection bounds while rects and ellipses resize.
    if (current.type === 'path') {
      const pathPatch = normalized as Partial<{
        points: readonly PathPoint[];
        closed: boolean;
        contours: readonly PathContour[];
      }>;
      const touchedPathGeometry =
        pathPatch.contours !== undefined ||
        pathPatch.points !== undefined ||
        pathPatch.closed !== undefined ||
        clean.size !== undefined;
      if (touchedPathGeometry) {
        let contours = current.contours;
        if (pathPatch.contours !== undefined) {
          contours = pathPatch.contours;
        } else if (pathPatch.points !== undefined || pathPatch.closed !== undefined) {
          const first = contours[0];
          if (first !== undefined) {
            contours = [
              {
                points: pathPatch.points ?? first.points,
                closed: pathPatch.closed ?? first.closed,
              },
              ...contours.slice(1),
            ];
          }
        } else if (clean.size !== undefined) {
          // Scaling source: the node's own size when it is alive, otherwise the
          // contour's actual bounds. A size that collapsed to zero must never
          // force scale 1 — that is exactly what bricked a shape squeezed to a
          // sliver: every later resize wrote a bigger box while the contour
          // points stayed collapsed at zero width forever.
          const bounds = pathContourBounds(current.contours);
          const sourceWidth = current.size.width > CONTOUR_RECOVERY_EPSILON
            ? current.size.width
            : bounds.width;
          const sourceHeight = current.size.height > CONTOUR_RECOVERY_EPSILON
            ? current.size.height
            : bounds.height;
          const collapsed =
            (sourceWidth <= CONTOUR_RECOVERY_EPSILON || sourceHeight <= CONTOUR_RECOVERY_EPSILON);
          const shapeKind = current.shapeKind;
          if (
            collapsed &&
            shapeKind !== undefined &&
            clean.size.width >= 1 &&
            clean.size.height >= 1
          ) {
            // A fully collapsed parametric shape self-heals: re-derive the
            // contour from its ShapeKind at the requested size, restoring the
            // geometry that zero-scaling destroyed (the speech-bubble freeze).
            try {
              contours = shapeContours(shapeKind, clean.size.width, clean.size.height);
            } catch {
              contours = current.contours;
            }
          } else {
            const scaleX = sourceWidth > CONTOUR_RECOVERY_EPSILON
              ? clean.size.width / sourceWidth
              : 1;
            const scaleY = sourceHeight > CONTOUR_RECOVERY_EPSILON
              ? clean.size.height / sourceHeight
              : 1;
            contours = contours.map((contour) => ({
              ...contour,
              points: contour.points.map((point) => ({
                ...point,
                x: point.x * scaleX,
                y: point.y * scaleY,
                ...(point.handleIn === undefined
                  ? {}
                  : { handleIn: { x: point.handleIn.x * scaleX, y: point.handleIn.y * scaleY } }),
                ...(point.handleOut === undefined
                  ? {}
                  : { handleOut: { x: point.handleOut.x * scaleX, y: point.handleOut.y * scaleY } }),
              })),
            }));
          }
        }
        const first = contours[0];
        if (first !== undefined) {
          normalized = {
            ...normalized,
            contours,
            points: first.points,
            closed: first.closed,
          };
        }
      }
    }
    if (current.type === 'frame') {
      const framePatch = normalized as Partial<{
        padding: readonly [number, number, number, number];
        layoutSizingHorizontal: string;
        layoutSizingVertical: string;
      }>;
      if (framePatch.padding !== undefined && current.padding !== undefined) {
        const samePadding = framePatch.padding.every((p, idx) => p === current.padding?.[idx]);
        if (samePadding) {
          const { padding: _samePad, ...rest } = normalized as Record<string, unknown>;
          normalized = rest as NodePatch;
        }
      }
      if (clean.size !== undefined && isAutoLayoutFrame(current)) {
        if (
          Math.abs(clean.size.width - current.size.width) > 1e-4 &&
          current.layoutSizingHorizontal === 'hug' &&
          framePatch.layoutSizingHorizontal === undefined
        ) {
          normalized = { ...normalized, layoutSizingHorizontal: 'fixed' };
        }
        if (
          Math.abs(clean.size.height - current.size.height) > 1e-4 &&
          current.layoutSizingVertical === 'hug' &&
          framePatch.layoutSizingVertical === undefined
        ) {
          normalized = { ...normalized, layoutSizingVertical: 'fixed' };
        }
      }
    }
    if (
      clean.size !== undefined &&
      current.type !== 'text' &&
      current.parent !== null &&
      isAutoLayoutFrame(this.doc.nodes[current.parent]) &&
      (current.layoutPositioning ?? 'auto') !== 'absolute'
    ) {
      const parentFrame = this.doc.nodes[current.parent] as FrameNode;
      const parentMode = parentFrame.layoutMode ?? 'none';
      const wChanged = Math.abs(clean.size.width - current.size.width) > 1e-4;
      const hChanged = Math.abs(clean.size.height - current.size.height) > 1e-4;
      const sizingPatch = normalized as Partial<{
        layoutSizingHorizontal: string;
        layoutSizingVertical: string;
      }>;
      if (
        wChanged &&
        (current.layoutSizingHorizontal === 'fill' || current.layoutSizingHorizontal === 'percent') &&
        sizingPatch.layoutSizingHorizontal === undefined
      ) {
        normalized = { ...normalized, layoutSizingHorizontal: 'fixed' };
      }
      if (
        hChanged &&
        (current.layoutSizingVertical === 'fill' || current.layoutSizingVertical === 'percent') &&
        sizingPatch.layoutSizingVertical === undefined
      ) {
        normalized = { ...normalized, layoutSizingVertical: 'fixed' };
      }
      const parentStretch = (parentFrame.counterAxisAlignItems ?? 'start') === 'stretch';
      const childSelf = current.layoutAlignSelf ?? 'auto';
      const isStretchedCounter =
        childSelf === 'stretch' || (childSelf === 'auto' && parentStretch);
      const editedStretchedCounterAxis =
        ((parentMode === 'horizontal' || parentMode === 'wrap') && hChanged) ||
        (parentMode === 'vertical' && wChanged) ||
        (parentMode === 'grid' && hChanged);
      if (
        isStretchedCounter &&
        editedStretchedCounterAxis &&
        !('layoutAlignSelf' in clean)
      ) {
        normalized = { ...normalized, layoutAlignSelf: 'start' };
      }
    }
    const effMinW = 'minWidth' in clean ? clean.minWidth : current.minWidth;
    const effMaxW = 'maxWidth' in clean ? clean.maxWidth : current.maxWidth;
    if (effMinW !== undefined && effMaxW !== undefined && effMaxW > 0 && effMinW > effMaxW) {
      throw new RangeError(`minWidth (${effMinW}) cannot exceed maxWidth (${effMaxW})`);
    }
    const effMinH = 'minHeight' in clean ? clean.minHeight : current.minHeight;
    const effMaxH = 'maxHeight' in clean ? clean.maxHeight : current.maxHeight;
    if (effMinH !== undefined && effMaxH !== undefined && effMaxH > 0 && effMinH > effMaxH) {
      throw new RangeError(`minHeight (${effMinH}) cannot exceed maxHeight (${effMaxH})`);
    }
    if (
      'layoutBaseSize' in clean &&
      clean.layoutBaseSize !== undefined &&
      current.layoutBaseSize !== undefined
    ) {
      normalized = {
        ...normalized,
        layoutBaseSize: {
          ...(current.layoutBaseSize.width !== undefined
            ? { width: current.layoutBaseSize.width }
            : {}),
          ...(current.layoutBaseSize.height !== undefined
            ? { height: current.layoutBaseSize.height }
            : {}),
          ...(clean.layoutBaseSize.width !== undefined
            ? { width: clean.layoutBaseSize.width }
            : {}),
          ...(clean.layoutBaseSize.height !== undefined
            ? { height: clean.layoutBaseSize.height }
            : {}),
        },
      };
    } else if (
      !('layoutBaseSize' in clean) &&
      current.layoutBaseSize !== undefined
    ) {
      const sizingPatch = normalized as Partial<{
        layoutSizingHorizontal: string;
        layoutSizingVertical: string;
      }>;
      const effH =
        sizingPatch.layoutSizingHorizontal ?? current.layoutSizingHorizontal ?? 'fixed';
      const effV =
        sizingPatch.layoutSizingVertical ?? current.layoutSizingVertical ?? 'fixed';
      const explicitFixedH =
        sizingPatch.layoutSizingHorizontal === 'fixed' &&
        current.layoutSizingHorizontal !== 'fixed';
      const explicitFixedV =
        sizingPatch.layoutSizingVertical === 'fixed' &&
        current.layoutSizingVertical !== 'fixed';
      const widthChanged =
        clean.size !== undefined && Math.abs(clean.size.width - current.size.width) > 1e-4;
      const heightChanged =
        clean.size !== undefined && Math.abs(clean.size.height - current.size.height) > 1e-4;
      const nextBaseW =
        widthChanged &&
        effH !== 'fill' &&
        effH !== 'percent' &&
        current.layoutBaseSize.width !== undefined
          ? clean.size!.width
          : explicitFixedH
            ? undefined
            : current.layoutBaseSize.width;
      const nextBaseH =
        heightChanged &&
        effV !== 'fill' &&
        effV !== 'percent' &&
        current.layoutBaseSize.height !== undefined
          ? clean.size!.height
          : explicitFixedV
            ? undefined
            : current.layoutBaseSize.height;
      if (
        nextBaseW !== current.layoutBaseSize.width ||
        nextBaseH !== current.layoutBaseSize.height
      ) {
        normalized = {
          ...normalized,
          layoutBaseSize:
            nextBaseW !== undefined || nextBaseH !== undefined
              ? {
                  ...(nextBaseW !== undefined ? { width: nextBaseW } : {}),
                  ...(nextBaseH !== undefined ? { height: nextBaseH } : {}),
                }
              : undefined,
        };
      }
    }
    if (isNoopPatch(current, normalized)) return null;
    let nextPatch: NodePatch = normalized;
    if (current.instanceId !== undefined && current.instanceSourceId !== undefined) {
      const changed = Object.keys(normalized).filter((key) => !isInstanceMetadataKey(key));
      if (changed.length > 0) {
        nextPatch = {
          ...normalized,
          instanceOverrideKeys: sortedOverrideKeys([
            ...(current.instanceOverrideKeys ?? []),
            ...changed,
          ]),
        };
      }
    }
    const nextRaw = { ...current, ...nextPatch } as SceneNode;
    const next = nextRaw.type === 'path' ? withPathMirrors(nextRaw) : nextRaw;
    return { node: next, patch: nextPatch };
  }

  setPosition(id: NodeId, position: Vec2, label = 'Move'): void {
    this.update(id, { position }, label);
  }

  setSize(id: NodeId, size: Size, label = 'Resize'): void {
    const node = this.doc.nodes[id];
    if (node?.type === 'group' && node.parent !== null && node.children.length > 0) {
      if (scaleGroupToSize(this, id, size, label)) return;
    }
    this.update(id, { size }, label);
  }

  setPathPoints(id: NodeId, points: readonly PathPoint[], label = 'Edit path'): void {
    const node = this.require(id);
    if (node.type !== 'path') throw new Error(`Node ${id} is not a path`);
    const first = node.contours[0];
    if (first === undefined) throw new Error(`Path ${id} has no contour`);
    this.update(
      id,
      {
        points,
        contours: [{ ...first, points }, ...node.contours.slice(1)],
      },
      label,
    );
  }

  setPathClosed(id: NodeId, closed: boolean, label = 'Close path'): void {
    const node = this.require(id);
    if (node.type !== 'path') throw new Error(`Node ${id} is not a path`);
    const first = node.contours[0];
    if (first === undefined) throw new Error(`Path ${id} has no contour`);
    this.update(
      id,
      {
        closed,
        contours: [{ ...first, closed }, ...node.contours.slice(1)],
      },
      label,
    );
  }

  setRotation(id: NodeId, rotation: number, label = 'Rotate'): void {
    this.update(id, { rotation }, label);
  }

  setVisible(id: NodeId, visible: boolean, label = 'Toggle visibility'): void {
    this.update(id, { visible }, label);
  }

  setLocked(id: NodeId, locked: boolean, label = 'Toggle lock'): void {
    this.update(id, { locked }, label);
  }

  /**
   * Replaces the node's whole effects object. `undefined` strips every
   * effect (also removing the field from serialised documents); callers
   * edit one effect by spreading the current value first.
   */
  setEffects(id: NodeId, effects: NodeEffects | undefined, label = 'Change effects'): void {
    this.update(id, { effects }, label);
  }

  setName(id: NodeId, name: string, label = 'Rename'): void {
    this.transact(label, () => {
      const current = this.require(id);
      this.update(id, { name }, label);
      const definition = this.getComponentForRoot(id);
      if (
        name !== current.name &&
        definition !== undefined &&
        definition.name === current.name
      ) {
        this.commitComponents(
          label,
          new Map<ComponentId, ComponentDefinition | null>([
            [definition.id, { ...definition, name }],
          ]),
        );
      }
    });
  }

  setOpacity(id: NodeId, opacity: number, label = 'Set opacity'): void {
    // Validation and clamping live in sanitizePatch: one code path for all writes.
    this.update(id, { opacity }, label);
  }

  /**
   * Applies a destructive Boolean as one Store transaction. The geometry layer
   * stays pure; this method owns removal, insertion order, history and the
   * parent/children invariant.
   */
  applyBoolean(
    sourceIds: readonly NodeId[],
    operation: BooleanOperation,
    options: StoreBooleanOptions = {},
  ): PathNode | null {
    const label = `Boolean ${operation}`;

    // Reject non-destructive preflight failures before opening a transaction.
    // Besides keeping history clean, this means a cancelled/invalid Boolean
    // cannot consume an output id or briefly publish a document snapshot.
    for (const id of sourceIds) {
      const source = this.require(id);
      if (source.locked) {
        throw new Error(`Boolean cannot operate on locked node ${id}`);
      }
      if (
        source.instanceId !== undefined ||
        source.instanceOf !== undefined ||
        source.instanceSourceId !== undefined ||
        this.getComponentForRoot(id) !== undefined
      ) {
        throw new Error('Boolean cannot destructively replace component or instance nodes');
      }
    }

    const plan = runDestructiveBoolean({
      nodes: this.doc.nodes,
      sourceIds,
      operation,
      ...(options.tolerance === undefined ? {} : { tolerance: options.tolerance }),
      ...(options.maxDepth === undefined ? {} : { maxDepth: options.maxDepth }),
      ...(options.outputName === undefined ? {} : { outputName: options.outputName }),
    });

    // An empty intersection is a rejected operation, not a destructive delete.
    // Empty difference remains destructive by contract, but an intersection
    // with no area must leave both the document and history untouched.
    if (operation === 'intersect' && plan.output === null) {
      throw new Error('Boolean intersect produced an empty result; document was not changed');
    }
    if (plan.output !== null && this.doc.nodes[plan.output.id] !== undefined) {
      throw new Error(`Boolean output id already exists: ${plan.output.id}`);
    }

    return this.transact(label, () => {
      const targetParent = this.require(plan.parentId);
      const sourceSet = new Set(plan.removeIds);
      const affectedParentIds = new Set<NodeId>([plan.parentId]);
      const targetParentIndexes: number[] = [];

      // Re-check topology at the mutation boundary as a defensive guard if a
      // future caller ever makes Store execution observable between preflight
      // and transaction start.
      for (const id of plan.removeIds) {
        const source = this.require(id);
        if (source.parent === null) {
          throw new Error(`Boolean source ${id} must have a parent`);
        }
        const sourceParent = this.require(source.parent);
        const index = sourceParent.children.indexOf(id);
        if (index < 0) throw new Error(`Boolean source ${id} is not a child of ${sourceParent.id}`);
        affectedParentIds.add(sourceParent.id);
        if (sourceParent.id === targetParent.id) {
          targetParentIndexes.push(index);
        }
        if (
          source.locked ||
          source.instanceId !== undefined ||
          source.instanceOf !== undefined ||
          source.instanceSourceId !== undefined ||
          this.getComponentForRoot(id) !== undefined
        ) {
          throw new Error('Boolean cannot destructively replace locked, component or instance nodes');
        }
      }

      // A replacement changes component source topology once, even when more
      // than one selected sibling belongs to the same component definition.
      this.bumpComponentStructureVersions(
        new Set([
          ...[...affectedParentIds].flatMap((pid) => this.componentIdsContainingNode(pid)),
          ...plan.removeIds.flatMap((id) => this.componentIdsContainingNode(id)),
        ]),
        label,
      );

      const writes = new Map<NodeId, SceneNode | null>();
      for (const pid of affectedParentIds) {
        const parentNode = this.require(pid);
        const nextChildren = parentNode.children.filter((id) => !sourceSet.has(id));
        if (pid === targetParent.id && plan.output !== null) {
          const insertionIndex =
            targetParentIndexes.length > 0
              ? Math.min(...targetParentIndexes, nextChildren.length)
              : nextChildren.length;
          nextChildren.splice(insertionIndex, 0, plan.output.id);
        }
        writes.set(pid, { ...parentNode, children: nextChildren } as SceneNode);
      }
      for (const id of plan.removeIds) writes.set(id, null);
      if (plan.output !== null) writes.set(plan.output.id, plan.output);
      this.commit(label, writes);

      return plan.output === null
        ? null
        : (this.doc.nodes[plan.output.id] as PathNode | undefined) ?? null;
    });
  }

  /**
   * v37: converts a parametric rect/ellipse into a closed vector path IN
   * PLACE — same id, same parent slot, same position/size/rotation/styles —
   * so the canvas can hand the result straight to the node editor. The
   * contours come from the pure geometry helpers (roundedRectContour /
   * bezierEllipseContour); this method owns the guards, history and the
   * optional identity marker that keeps the pre-edit object recognisable in
   * the Inspector until its first real edit.
   *
   * Corner radius is NOT carried as a field: it is baked into the contours by
   * the caller, because path nodes have no corner-radius semantics.
   */
  convertToPath(
    id: NodeId,
    contours: readonly PathContour[],
    options: { shapeKind?: ShapeKind; label?: string } = {},
  ): PathNode {
    const label = options.label ?? 'Convert to vector';
    const source = this.require(id);
    if (source.type !== 'rect' && source.type !== 'ellipse') {
      throw new Error(`Convert to path expects a rect or ellipse node, got ${source.type}`);
    }
    if (source.locked) {
      throw new Error(`Convert to path cannot replace locked node ${id}`);
    }
    if (
      source.instanceId !== undefined ||
      source.instanceOf !== undefined ||
      source.instanceSourceId !== undefined ||
      this.getComponentForRoot(id) !== undefined
    ) {
      throw new Error('Convert to path cannot replace component or instance nodes');
    }
    validatePathContours(contours, 'convertToPath contours');
    return this.transact(label, () => {
      const path = createPath({
        id,
        name: source.name,
        parent: source.parent,
        position: source.position,
        size: source.size,
        rotation: source.rotation,
        opacity: source.opacity,
        visible: source.visible,
        locked: source.locked,
        fills: source.fills,
        strokes: source.strokes,
        ...(source.effects !== undefined ? { effects: source.effects } : {}),
        ...(source.variableBindings !== undefined
          ? { variableBindings: source.variableBindings }
          : {}),
        ...(source.motion !== undefined ? { motion: source.motion } : {}),
        ...(source.interactions !== undefined ? { interactions: source.interactions } : {}),
        ...(source.prototypeFixed !== undefined ? { prototypeFixed: source.prototypeFixed } : {}),
        ...(source.scrollBehavior !== undefined ? { scrollBehavior: source.scrollBehavior } : {}),
        ...(source.stickyOffset !== undefined ? { stickyOffset: source.stickyOffset } : {}),
        ...(source.constraints !== undefined ? { constraints: source.constraints } : {}),
        ...(source.layoutPositioning !== undefined
          ? { layoutPositioning: source.layoutPositioning }
          : {}),
        ...(source.layoutSizingHorizontal !== undefined
          ? { layoutSizingHorizontal: source.layoutSizingHorizontal }
          : {}),
        ...(source.layoutSizingVertical !== undefined
          ? { layoutSizingVertical: source.layoutSizingVertical }
          : {}),
        ...(source.layoutAlignSelf !== undefined
          ? { layoutAlignSelf: source.layoutAlignSelf }
          : {}),
        ...(source.layoutGrow !== undefined ? { layoutGrow: source.layoutGrow } : {}),
        ...(source.layoutBaseSize !== undefined ? { layoutBaseSize: source.layoutBaseSize } : {}),
        ...(source.minWidth !== undefined ? { minWidth: source.minWidth } : {}),
        ...(source.maxWidth !== undefined ? { maxWidth: source.maxWidth } : {}),
        ...(source.minHeight !== undefined ? { minHeight: source.minHeight } : {}),
        ...(source.maxHeight !== undefined ? { maxHeight: source.maxHeight } : {}),
        contours: contours.map((contour) => ({
          ...contour,
          points: contour.points.map((point) => ({ ...point })),
        })),
        ...(options.shapeKind !== undefined ? { shapeKind: options.shapeKind } : {}),
      });
      // The node's type changed inside any component source it belongs to —
      // live instances must flag the structural override, exactly like a
      // destructive Boolean replacement does.
      this.bumpComponentStructureVersions(new Set(this.componentIdsContainingNode(id)), label);
      this.commit(label, new Map<NodeId, SceneNode>([[id, path]]));
      const stored = this.doc.nodes[id];
      if (stored === undefined || stored.type !== 'path') {
        throw new Error(`Convert to path failed for node ${id}`);
      }
      return stored;
    });
  }

  /**
   * v37: sets or clears the flyout-shape identity marker. v37.1: the stage no
   * longer clears it on vertex edits — a shape keeps its Shape identity no
   * matter how much its points move, so the Inspector never offers the
   * pen-style Open/Close path toggle for shapes. The setter stays for future
   * callers and for tests that exercise the marker directly.
   */
  setShapeKind(id: NodeId, shapeKind: ShapeKind | undefined, label = 'Edit path'): void {
    const node = this.require(id);
    if (node.type !== 'path') throw new Error(`Node ${id} is not a path`);
    if (node.shapeKind === shapeKind) return;
    this.update(id, { shapeKind } as NodePatch, label);
  }

  /** Deletes a node together with all of its descendants. */
  remove(id: NodeId, label = 'Delete'): void {
    if (id === this.doc.rootId) throw new Error('The root node cannot be removed');
    this.transact(label, () => {
      const node = this.require(id);
      const doomed = descendantsOf(this.doc.nodes, id, true);
      this.trackRemovedStructure(node, label);
      const writes = new Map<NodeId, SceneNode | null>();

      if (node.parent !== null) {
        const parent = this.doc.nodes[node.parent];
        if (parent !== undefined) {
          writes.set(
            parent.id,
            { ...parent, children: parent.children.filter((childId) => childId !== id) } as SceneNode,
          );
        }
      }
      for (const doomedId of doomed) writes.set(doomedId, null);
      this.commit(label, writes);
      if (node.parent !== null) {
        this.syncAutoLayoutForSeeds(
          [{ id: node.parent, parentId: this.doc.nodes[node.parent]?.parent ?? null }],
          label,
        );
      }
      const doomedSet = new Set(doomed);
      const componentWrites = new Map<ComponentId, ComponentDefinition | null>();
      for (const definition of Object.values(this.doc.components)) {
        if (doomedSet.has(definition.rootId)) componentWrites.set(definition.id, null);
      }
      this.commitComponents(label, componentWrites);

      // v55: prune Prototype flows starting on deleted frames and interactions targeting deleted nodes.
      const flowWrites = new Map<string, PrototypeFlow | null>();
      for (const flow of Object.values(this.doc.flows ?? {})) {
        if (doomedSet.has(flow.startFrameId)) flowWrites.set(flow.id, null);
      }
      this.commitFlows(label, flowWrites);

      const survivingCleanup = new Map<NodeId, SceneNode | null>();
      for (const surviving of Object.values(this.doc.nodes)) {
        let nextNode: SceneNode = surviving;
        let changed = false;

        const list = surviving.interactions;
        if (list !== undefined && list.length > 0) {
          const filtered = list.filter(
            (item) => item.targetId === undefined || !doomedSet.has(item.targetId),
          );
          if (filtered.length !== list.length) {
            nextNode = {
              ...nextNode,
              interactions: filtered.length > 0 ? filtered : undefined,
            } as SceneNode;
            changed = true;
          }
        }

        // v66.3: prune EcoMotion channelTracks / reverseChannelTracks referencing deleted nodes
        // so Graph Editor, Timeline, and Export never show orphaned "Layer" ghost tracks
        // (and Ctrl+Z atomically restores both the node and its animation curves).
        const motion = surviving.motion;
        if (motion !== undefined) {
          const clips = getMotionClips(motion);
          let motionChanged = false;
          const nextClips = clips.map((clip) => {
            let clipChanged = false;
            let nextFwd = clip.channelTracks;
            if (nextFwd !== undefined && nextFwd.some((tr) => doomedSet.has(tr.nodeId))) {
              nextFwd = nextFwd.filter((tr) => !doomedSet.has(tr.nodeId));
              clipChanged = true;
            }
            let nextRev = clip.reverseChannelTracks;
            if (nextRev !== undefined && nextRev.some((tr) => doomedSet.has(tr.nodeId))) {
              nextRev = nextRev.filter((tr) => !doomedSet.has(tr.nodeId));
              clipChanged = true;
            }
            let nextBlocks = clip.presetBlocks;
            if (nextBlocks !== undefined && nextBlocks.some((b) => doomedSet.has(b.nodeId))) {
              nextBlocks = nextBlocks.filter((b) => !doomedSet.has(b.nodeId));
              clipChanged = true;
            }
            let nextRevBlocks = clip.reversePresetBlocks;
            if (
              nextRevBlocks !== undefined &&
              nextRevBlocks.some((b) => doomedSet.has(b.nodeId))
            ) {
              nextRevBlocks = nextRevBlocks.filter((b) => !doomedSet.has(b.nodeId));
              clipChanged = true;
            }
            let nextHitTarget = clip.hitTargetNodeId;
            if (nextHitTarget !== undefined && doomedSet.has(nextHitTarget)) {
              nextHitTarget = undefined;
              clipChanged = true;
            }
            let nextLayerBars = clip.layerBars;
            if (
              nextLayerBars !== undefined &&
              Object.keys(nextLayerBars).some((lid) => doomedSet.has(lid))
            ) {
              const pruned: Record<NodeId, MotionLayerBar> = {};
              for (const [lid, bar] of Object.entries(nextLayerBars)) {
                if (!doomedSet.has(lid)) pruned[lid] = bar;
              }
              nextLayerBars = Object.keys(pruned).length > 0 ? pruned : undefined;
              clipChanged = true;
            }
            if (!clipChanged) return clip;
            motionChanged = true;
            const {
              hitTargetNodeId: _dropHit,
              layerBars: _dropBars,
              ...clipRest
            } = clip;
            return {
              ...clipRest,
              ...(nextFwd !== undefined ? { channelTracks: nextFwd } : {}),
              ...(nextRev !== undefined ? { reverseChannelTracks: nextRev } : {}),
              ...(nextBlocks !== undefined ? { presetBlocks: nextBlocks } : {}),
              ...(nextRevBlocks !== undefined ? { reversePresetBlocks: nextRevBlocks } : {}),
              ...(nextHitTarget !== undefined ? { hitTargetNodeId: nextHitTarget } : {}),
              ...(nextLayerBars !== undefined ? { layerBars: nextLayerBars } : {}),
            };
          });
          if (motionChanged) {
            nextNode = {
              ...nextNode,
              motion: normalizeMotionTimeline(nextClips),
            } as SceneNode;
            changed = true;
          }
        }

        if (changed) {
          survivingCleanup.set(surviving.id, nextNode);
        }
      }
      if (survivingCleanup.size > 0) this.commit(label, survivingCleanup);
    });
  }

  /**
   * Reparents `id` under `newParentId` at an optional index.
   *
   * Cross-parent moves keep the node visually in place: its local position
   * and rotation are rewritten so the world transform is unchanged (the
   * same thing Figma does when layers cross frames). Same-parent reorders
   * skip the math entirely, so order-only drags can't drift a subpixel.
   */
  move(id: NodeId, newParentId: NodeId, index?: number, label = 'Move'): void {
    if (id === this.doc.rootId) throw new Error('The root node cannot be moved');
    this.transact(label, () => {
      const node = this.require(id);
      const newParent = this.require(newParentId);
      assertValidInstanceSubtreeMove(this.doc.nodes, id, newParentId);
      if (!canReparent(this.doc.nodes, id, newParentId)) {
        throw new Error(`Cannot move ${id} into ${newParentId}`);
      }

      const writes = new Map<NodeId, SceneNode | null>();
      let moved: SceneNode = { ...node, parent: newParentId } as SceneNode;
      let oldParent: SceneNode | undefined;

      if (node.parent !== null && node.parent !== newParentId) {
        // World-preserving reparent, computed from pre-move state: reorder
        // churn never disturbs parent transforms, so these stay valid even
        // when placeRows fixes a whole block through repeated moves.
        const fromSpace = worldMatrix(this.doc.nodes, node.parent);
        const toSpace = worldMatrix(this.doc.nodes, newParentId);
        // The centre is the stable reference: rotation happens about it, so
        // mapping it (rather than the position corner) keeps the full world
        // matrix exact even when rotated frames are involved.
        const half = { x: node.size.width / 2, y: node.size.height / 2 };
        const centre = { x: node.position.x + half.x, y: node.position.y + half.y };
        const mapped = toInversePoint(toSpace, applyToPoint(fromSpace, centre));
        const kept =
          mapped === null
            ? { ...node.position }
            : { x: mapped.x - half.x, y: mapped.y - half.y };
        const keptRotation = normalizeAngle(
          Math.atan2(fromSpace.b, fromSpace.a) +
            node.rotation -
            Math.atan2(toSpace.b, toSpace.a),
        );
        moved = { ...moved, position: kept, rotation: keptRotation };
        oldParent = this.require(node.parent);
      }

      this.trackMovedStructure(node, newParentId, label);
      if (oldParent !== undefined) {
        const currentOldParent = this.require(oldParent.id);
        writes.set(
          currentOldParent.id,
          { ...currentOldParent, children: currentOldParent.children.filter((c) => c !== id) } as SceneNode,
        );
      }
      const currentNewParent = this.require(newParentId);
      const siblings = currentNewParent.children.filter((c) => c !== id);
      writes.set(id, moved);
      writes.set(
        newParentId,
        { ...currentNewParent, children: insertAt(siblings, id, index) } as SceneNode,
      );
      this.commit(label, writes);
      const moveSeeds: LayoutSeed[] = [{ id, parentId: newParentId }];
      if (oldParent !== undefined) {
        moveSeeds.push({ id: oldParent.id, parentId: oldParent.parent });
      }
      this.syncAutoLayoutForSeeds(moveSeeds, label);
    });
  }

  reorder(id: NodeId, index: number, label = 'Reorder'): void {
    const node = this.require(id);
    if (node.parent === null) throw new Error('The root node cannot be reordered');
    this.move(id, node.parent, index, label);
  }

  /**
   * Enables Auto Layout on a selected frame, or wraps a selection of layers
   * into a new Auto Layout frame (Shift+A in Figma).
   * Automatically infers direction (`horizontal` vs `vertical`), child visual
   * order, gap (`itemSpacing`), and padding from the existing layout.
   */
  enableAutoLayout(
    target: NodeId | readonly NodeId[],
    options:
      | Exclude<LayoutMode, 'none'>
      | {
          layoutMode?: Exclude<LayoutMode, 'none'>;
          inferPadding?: boolean;
          padding?: readonly [number, number, number, number];
          label?: string;
        } = {},
    maybeLabel?: string,
  ): NodeId | null {
    const selection: readonly NodeId[] = typeof target === 'string' ? [target] : target;
    const opts =
      typeof options === 'string'
        ? { layoutMode: options, ...(maybeLabel === undefined ? {} : { label: maybeLabel }) }
        : options;
    const label = opts.label ?? maybeLabel ?? 'Add auto layout';
    const roots = topLevelIds(this.doc.nodes, selection).filter((id) => id !== this.doc.rootId);
    if (roots.length === 0) return null;

    return this.transact(label, () => {
      if (roots.length === 1) {
        const onlyId = roots[0]!;
        const onlyNode = this.require(onlyId);
        if (onlyNode.type === 'frame') {
          const inferred =
            inferAutoLayoutForFrame(this.doc.nodes, onlyId) ??
            inferAutoLayoutFromChildren(this.doc.nodes, onlyNode.children, onlyNode.size);
          const mode = opts.layoutMode ?? inferred.layoutMode;
          for (const [idx, childId] of inferred.orderedChildIds.entries()) {
            const currentParent = this.require(onlyId);
            if (currentParent.children[idx] !== childId) {
              this.reorder(childId, idx, label);
            }
          }
          const hasInFlowChildren = onlyNode.children.some((cid) => {
            const c = this.doc.nodes[cid];
            return c !== undefined && c.visible && (c.layoutPositioning ?? 'auto') !== 'absolute';
          });
          const defaultPadding: [number, number, number, number] = [16, 16, 16, 16];
          let smartPadding: [number, number, number, number] = defaultPadding;
          if (hasInFlowChildren && opts.inferPadding !== false) {
            const [pTop, pRight, pBottom, pLeft] = inferred.padding;
            // Preserve the children's real inset margins, but never bake huge
            // trailing empty canvas space on right/bottom into padding (which
            // would cripple center / space-between alignment inside a Fixed frame).
            const smartRight =
              opts.inferPadding === true
                ? pRight
                : pRight > Math.max(64, pLeft * 2.5)
                  ? pLeft
                  : pRight;
            const smartBottom =
              opts.inferPadding === true
                ? pBottom
                : pBottom > Math.max(64, pTop * 2.5)
                  ? pTop
                  : pBottom;
            smartPadding = [pTop, smartRight, smartBottom, pLeft];
          }
          const chosenPadding = opts.padding ?? onlyNode.padding ?? smartPadding;
          this.update(
            onlyId,
            {
              layoutMode: mode,
              ...(mode === 'grid' && onlyNode.gridColumns === undefined ? { gridColumns: 3 } : {}),
              primaryAxisAlignItems: onlyNode.primaryAxisAlignItems ?? 'start',
              counterAxisAlignItems: onlyNode.counterAxisAlignItems ?? inferred.counterAxisAlignItems,
              itemSpacing: onlyNode.itemSpacing ?? inferred.itemSpacing,
              counterAxisSpacing: onlyNode.counterAxisSpacing ?? inferred.counterAxisSpacing,
              padding: chosenPadding,
              layoutSizingHorizontal: onlyNode.layoutSizingHorizontal ?? 'fixed',
              layoutSizingVertical: onlyNode.layoutSizingVertical ?? 'fixed',
            },
            label,
          );
          return onlyId;
        }
        if (onlyNode.type === 'group' && onlyNode.parent !== null) {
          const groupParent = this.require(onlyNode.parent);
          const groupIndex = groupParent.children.indexOf(onlyId);
          const groupChildren = [...onlyNode.children];
          const inferred = inferAutoLayoutFromChildren(this.doc.nodes, groupChildren, undefined, {
            snapSpacing: false,
          });
          const mode = opts.layoutMode ?? inferred.layoutMode;
          const padding: [number, number, number, number] = opts.padding
            ? [...opts.padding]
            : [0, 0, 0, 0];

          const inFlowGroupChildren = groupChildren.filter((cid) => {
            const cn = this.doc.nodes[cid];
            return (
              cn !== undefined &&
              cn.visible &&
              (cn.layoutPositioning ?? 'auto') !== 'absolute'
            );
          });
          const boundsSourceIds =
            inFlowGroupChildren.length > 0 ? inFlowGroupChildren : groupChildren;

          let localMinX = Number.POSITIVE_INFINITY;
          let localMinY = Number.POSITIVE_INFINITY;
          let localMaxX = Number.NEGATIVE_INFINITY;
          let localMaxY = Number.NEGATIVE_INFINITY;
          for (const cid of boundsSourceIds) {
            const cn = this.doc.nodes[cid];
            if (cn === undefined) continue;
            const b = childLayoutBounds(cn);
            localMinX = Math.min(localMinX, b.left);
            localMinY = Math.min(localMinY, b.top);
            localMaxX = Math.max(localMaxX, b.right);
            localMaxY = Math.max(localMaxY, b.bottom);
          }
          if (!Number.isFinite(localMinX) || !Number.isFinite(localMinY)) {
            localMinX = 0;
            localMinY = 0;
            localMaxX = onlyNode.size.width;
            localMaxY = onlyNode.size.height;
          }

          // Capture every direct child's world centre before the group is
          // dissolved. Auto Layout can represent a regular row/column without
          // movement, but a freeform/staggered Group cannot. In that case the
          // outlying child is promoted to Ignore Auto Layout below instead of
          // silently jumping to the inferred line.
          const groupWorldMatrix = worldMatrix(this.doc.nodes, onlyId);
          const desiredWorldCenters = new Map<NodeId, Vec2>();
          const originalFlowIds = new Set<NodeId>();
          for (const cid of groupChildren) {
            const cn = this.doc.nodes[cid];
            if (cn === undefined) continue;
            desiredWorldCenters.set(
              cid,
              applyToPoint(groupWorldMatrix, {
                x: cn.position.x + cn.size.width / 2,
                y: cn.position.y + cn.size.height / 2,
              }),
            );
            if (cn.visible && (cn.layoutPositioning ?? 'auto') !== 'absolute') {
              originalFlowIds.add(cid);
            }
          }

          const origGroupSnapshotNodes: NodeMap = { ...this.doc.nodes };
          const origGroupMatrix = localMatrix(onlyNode);
          const origChildBounds = new Map<
            NodeId,
            { left: number; top: number; right: number; bottom: number }
          >();
          for (const cid of groupChildren) {
            const cn = origGroupSnapshotNodes[cid];
            if (cn !== undefined) {
              origChildBounds.set(cid, childLayoutBounds(cn));
            }
          }

          let targetContentOriginInParent = applyToPoint(origGroupMatrix, {
            x: localMinX,
            y: localMinY,
          });
          const initW = Math.max(1, localMaxX - localMinX + padding[1] + padding[3]);
          const initH = Math.max(1, localMaxY - localMinY + padding[0] + padding[2]);
          const initCx = initW / 2;
          const initCy = initH / 2;
          const initRotOffset = applyToVector(rotationMatrix(onlyNode.rotation), {
            x: padding[3] - initCx,
            y: padding[0] - initCy,
          });
          const wrapper = this.add(
            createFrame({
              name: onlyNode.name === 'Group' ? 'Container' : onlyNode.name,
              position: {
                x: targetContentOriginInParent.x - initCx - initRotOffset.x,
                y: targetContentOriginInParent.y - initCy - initRotOffset.y,
              },
              size: {
                width: initW,
                height: initH,
              },
              rotation: onlyNode.rotation,
              fills: [],
              strokes: [],
              clipsContent: false,
              layoutMode: mode,
              primaryAxisAlignItems: 'start',
              counterAxisAlignItems: inferred.counterAxisAlignItems,
              itemSpacing: inferred.itemSpacing,
              counterAxisSpacing: inferred.counterAxisSpacing,
              padding,
              layoutSizingHorizontal: 'hug',
              layoutSizingVertical: 'hug',
            }),
            onlyNode.parent,
            groupIndex >= 0 ? groupIndex : undefined,
            label,
          );
          for (const [idx, childId] of inferred.orderedChildIds.entries()) {
            this.move(childId, wrapper.id, idx, label);
          }
          this.remove(onlyId, label);
          const alignWrapperOrigin = (): void => {
            const currentWrapper = this.require(wrapper.id);
            const finalCx = currentWrapper.size.width / 2;
            const finalCy = currentWrapper.size.height / 2;
            const finalRotOffset = applyToVector(rotationMatrix(currentWrapper.rotation), {
              x: padding[3] - finalCx,
              y: padding[0] - finalCy,
            });
            const alignedPos = {
              x: targetContentOriginInParent.x - finalCx - finalRotOffset.x,
              y: targetContentOriginInParent.y - finalCy - finalRotOffset.y,
            };
            if (
              Math.abs(alignedPos.x - currentWrapper.position.x) > 1e-6 ||
              Math.abs(alignedPos.y - currentWrapper.position.y) > 1e-6
            ) {
              this.setPosition(wrapper.id, alignedPos, label);
            }
          };
          alignWrapperOrigin();
          const centreDriftDistance = (id: NodeId, desired: Vec2): number => {
            const node = this.doc.nodes[id];
            if (node === undefined) return 0;
            const current = applyToPoint(worldMatrix(this.doc.nodes, id), {
              x: node.size.width / 2,
              y: node.size.height / 2,
            });
            return Math.hypot(current.x - desired.x, current.y - desired.y);
          };
          const centreDrifted = (id: NodeId, desired: Vec2): boolean =>
            centreDriftDistance(id, desired) > 1e-3;

          const subsetLineFitError = (subsetIds: readonly NodeId[]): number => {
            if (subsetIds.length <= 1) return 0;
            const isHoriz = mode !== 'vertical';
            const boxes = subsetIds
              .map((id) => origChildBounds.get(id))
              .filter(
                (b): b is { left: number; top: number; right: number; bottom: number } =>
                  b !== undefined,
              )
              .sort((a, b) => (isHoriz ? a.left - b.left : a.top - b.top));
            if (boxes.length <= 1) return 0;
            const starts = boxes.map((b) => (isHoriz ? b.top : b.left));
            const centers = boxes.map((b) =>
              isHoriz ? (b.top + b.bottom) / 2 : (b.left + b.right) / 2,
            );
            const ends = boxes.map((b) => (isHoriz ? b.bottom : b.right));
            const spread = (vals: readonly number[]): number =>
              Math.max(...vals) - Math.min(...vals);
            const crossErr = Math.min(spread(starts), spread(centers), spread(ends));
            const gaps: number[] = [];
            let overlapPenalty = 0;
            for (let i = 0; i < boxes.length - 1; i += 1) {
              const prev = boxes[i]!;
              const next = boxes[i + 1]!;
              const gap = isHoriz ? next.left - prev.right : next.top - prev.bottom;
              if (gap < -1e-3) {
                overlapPenalty += Math.abs(gap) * 1000;
              }
              gaps.push(gap);
            }
            const gapSpread = gaps.length > 1 ? spread(gaps) : 0;
            return crossErr * 10 + gapSpread + overlapPenalty;
          };

          // Preserve a regular row/column as real in-flow Auto Layout. If an
          // outlier child skews the inferred spacing or origin of a 3+ child
          // group, promote the worst outlier one by one, re-inferring spacing
          // and origin from the remaining in-flow children so compatible siblings
          // stay in flow while outliers become absolute with zero world drift.
          for (let pass = 0; pass <= originalFlowIds.size; pass += 1) {
            const activeFlowIds = [...originalFlowIds].filter((id) => {
              const node = this.doc.nodes[id];
              return node !== undefined && (node.layoutPositioning ?? 'auto') !== 'absolute';
            });
            const drifted = activeFlowIds.filter((id) => {
              const desired = desiredWorldCenters.get(id);
              return desired !== undefined && centreDrifted(id, desired);
            });
            if (drifted.length === 0) break;

            let toPromote: NodeId[];
            if (activeFlowIds.length >= 3) {
              let bestCandidate = drifted[drifted.length - 1]!;
              let bestRemainingError = Number.POSITIVE_INFINITY;
              let bestCandidateDrift = -1;
              for (const candId of activeFlowIds) {
                const rest = activeFlowIds.filter((id) => id !== candId);
                const err = subsetLineFitError(rest);
                const candDrift = centreDriftDistance(
                  candId,
                  desiredWorldCenters.get(candId) ?? { x: 0, y: 0 },
                );
                if (
                  err < bestRemainingError - 1e-6 ||
                  (Math.abs(err - bestRemainingError) <= 1e-6 && candDrift > bestCandidateDrift)
                ) {
                  bestRemainingError = err;
                  bestCandidateDrift = candDrift;
                  bestCandidate = candId;
                }
              }
              toPromote = [bestCandidate];
            } else {
              toPromote = drifted;
            }

            this.updateMany(
              toPromote.map((id) => ({
                id,
                patch: { layoutPositioning: 'absolute' as const },
              })),
              label,
            );

            const remainingFlowIds = activeFlowIds.filter((id) => !toPromote.includes(id));
            if (remainingFlowIds.length > 0) {
              let remMinX = Number.POSITIVE_INFINITY;
              let remMinY = Number.POSITIVE_INFINITY;
              for (const cid of remainingFlowIds) {
                const b = origChildBounds.get(cid);
                if (b === undefined) continue;
                remMinX = Math.min(remMinX, b.left);
                remMinY = Math.min(remMinY, b.top);
              }
              if (Number.isFinite(remMinX) && Number.isFinite(remMinY)) {
                targetContentOriginInParent = applyToPoint(origGroupMatrix, {
                  x: remMinX,
                  y: remMinY,
                });
              }
              if (remainingFlowIds.length >= 2) {
                const reInferred = inferAutoLayoutFromChildren(
                  origGroupSnapshotNodes,
                  remainingFlowIds,
                  undefined,
                  { snapSpacing: false },
                );
                this.update(
                  wrapper.id,
                  {
                    itemSpacing: reInferred.itemSpacing,
                    counterAxisSpacing: reInferred.counterAxisSpacing,
                    counterAxisAlignItems: reInferred.counterAxisAlignItems,
                  },
                  label,
                );
              }
            }
            alignWrapperOrigin();
          }

          const finalWrapperWorld = worldMatrix(this.doc.nodes, wrapper.id);
          const absolutePositionWrites: Array<readonly [NodeId, Vec2]> = [];
          for (const [childId, desiredWorldCenter] of desiredWorldCenters) {
            const child = this.doc.nodes[childId];
            if (child === undefined || (child.layoutPositioning ?? 'auto') !== 'absolute') continue;
            const localCenter = toInversePoint(finalWrapperWorld, desiredWorldCenter);
            if (localCenter !== null) {
              absolutePositionWrites.push([
                childId,
                {
                  x: localCenter.x - child.size.width / 2,
                  y: localCenter.y - child.size.height / 2,
                },
              ]);
            }
          }
          if (absolutePositionWrites.length > 0) {
            this.setPositions(absolutePositionWrites, label, { skipAutoLayout: true });
          }
          return wrapper.id;
        }
      }

      const parentId = commonParentForSelection(this.doc.nodes, roots);
      if (parentId === null) return null;
      const parent = this.require(parentId);
      const inferred = inferAutoLayoutFromChildren(this.doc.nodes, roots);
      const mode = opts.layoutMode ?? inferred.layoutMode;

      const inFlowRoots = roots.filter((id) => {
        const n = this.doc.nodes[id];
        return n !== undefined && n.visible && (n.layoutPositioning ?? 'auto') !== 'absolute';
      });
      const boundsRoots = inFlowRoots.length > 0 ? inFlowRoots : roots;

      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (const id of boundsRoots) {
        const n = this.doc.nodes[id];
        if (n === undefined) continue;
        const b = childLayoutBounds(n);
        minX = Math.min(minX, b.left);
        minY = Math.min(minY, b.top);
        maxX = Math.max(maxX, b.right);
        maxY = Math.max(maxY, b.bottom);
      }
      if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
        minX = 0;
        minY = 0;
        maxX = 100;
        maxY = 100;
      }

      const padding: [number, number, number, number] = opts.padding
        ? [...opts.padding]
        : [0, 0, 0, 0];
      const childIndexes = roots
        .map((id) => parent.children.indexOf(id))
        .filter((i) => i >= 0);
      const insertIndex =
        childIndexes.length > 0 ? Math.min(...childIndexes) : parent.children.length;

      const wrapper = this.add(
        createFrame({
          name: 'Container',
          position: { x: minX - padding[3], y: minY - padding[0] },
          size: {
            width: Math.max(1, maxX - minX + padding[1] + padding[3]),
            height: Math.max(1, maxY - minY + padding[0] + padding[2]),
          },
          // Figma-style wrap: a bare frame with no fill/stroke so wrapping
          // never covers the scene behind it (v53.1 review P2).
          fills: [],
          strokes: [],
          clipsContent: false,
          layoutMode: mode,
          primaryAxisAlignItems: 'start',
          counterAxisAlignItems: inferred.counterAxisAlignItems,
          itemSpacing: inferred.itemSpacing,
          counterAxisSpacing: inferred.counterAxisSpacing,
          padding,
          layoutSizingHorizontal: 'hug',
          layoutSizingVertical: 'hug',
        }),
        parentId,
        insertIndex,
        label,
      );

      for (const [idx, childId] of inferred.orderedChildIds.entries()) {
        this.move(childId, wrapper.id, idx, label);
      }
      return wrapper.id;
    });
  }

  /**
   * Figma-style `Shift + A` wrapper: enables Auto Layout on a selected Frame,
   * or wraps 1+ selected layers into a new Auto Layout Frame.
   */
  wrapInAutoLayout(ids: readonly NodeId[], label = 'Add auto layout'): NodeId | null {
    return this.enableAutoLayout(ids, { label });
  }

  /** Disables Auto Layout on a frame while keeping its children at their laid-out coordinates. */
  removeAutoLayout(id: NodeId, label = 'Remove auto layout'): void {
    const node = this.require(id);
    if (node.type !== 'frame' || (node.layoutMode ?? 'none') === 'none') return;
    this.update(
      id,
      {
        layoutMode: 'none',
        ...(node.layoutSizingHorizontal === 'hug' ? { layoutSizingHorizontal: 'fixed' } : {}),
        ...(node.layoutSizingVertical === 'hug' ? { layoutSizingVertical: 'fixed' } : {}),
      },
      label,
    );
  }

  renameDocument(name: string): void {
    if (name === this.doc.name) return;
    this.revision += 1;
    this.doc = this.snapshot({ ...this.doc, name }, new Set<NodeId>());
    this.emitter.emit({ label: 'Rename document', document: this.doc, affected: [] });
  }

  // --------------------------------------------------------- v55 prototype

  /** Appends a new interactive prototype trigger/action to `nodeId`. */
  addInteraction(
    nodeId: NodeId,
    input: Partial<PrototypeInteraction> = {},
    label = 'Add interaction',
  ): PrototypeInteraction {
    return this.transact(label, () => {
      const node = this.require(nodeId);
      const created = createPrototypeInteraction(input);
      const nextList = [...(node.interactions ?? []), created];
      this.update(nodeId, { interactions: nextList } as NodePatch, label);
      return created;
    });
  }

  /** Updates an existing prototype interaction on `nodeId` by id. */
  updateInteraction(
    nodeId: NodeId,
    interactionId: string,
    patch: Partial<PrototypeInteraction>,
    label = 'Edit interaction',
  ): PrototypeInteraction | null {
    return this.transact(label, () => {
      const node = this.require(nodeId);
      const list = node.interactions ?? [];
      const index = list.findIndex((item) => item.id === interactionId);
      if (index < 0) return null;
      const current = list[index]!;
      const updated = createPrototypeInteraction({
        ...current,
        ...patch,
        id: current.id,
        transition:
          patch.transition === undefined
            ? current.transition
            : { ...current.transition, ...patch.transition },
      });
      const nextList = list.slice();
      nextList[index] = updated;
      this.update(nodeId, { interactions: nextList } as NodePatch, label);
      return updated;
    });
  }

  /** Removes a prototype interaction from `nodeId`. */
  removeInteraction(
    nodeId: NodeId,
    interactionId: string,
    label = 'Remove interaction',
  ): boolean {
    return this.transact(label, () => {
      const node = this.require(nodeId);
      const list = node.interactions ?? [];
      const filtered = list.filter((item) => item.id !== interactionId);
      if (filtered.length === list.length) return false;
      this.update(
        nodeId,
        { interactions: filtered.length > 0 ? filtered : undefined } as NodePatch,
        label,
      );
      return true;
    });
  }

  /** Marks `startFrameId` as a Prototype Flow starting point (or returns existing flow). */
  addFlow(
    startFrameId: NodeId,
    name?: string,
    label = 'Add flow starting point',
  ): PrototypeFlow {
    return this.transact(label, () => {
      const frame = this.require(startFrameId);
      if (frame.type !== 'frame') {
        throw new Error(`Flow starting point ${startFrameId} must be a frame`);
      }
      const existing = this.getFlowForFrame(startFrameId);
      if (existing !== undefined) return existing;
      const count = Object.keys(this.doc.flows ?? {}).length;
      const flow = createPrototypeFlow(startFrameId, name ?? `Flow ${count + 1}`);
      this.commitFlows(label, new Map<string, PrototypeFlow | null>([[flow.id, flow]]));
      return flow;
    });
  }

  /** Updates a Prototype Flow's name, start frame, or description. */
  updateFlow(
    flowId: string,
    patch: Partial<Pick<PrototypeFlow, 'name' | 'startFrameId' | 'description'>>,
    label = 'Edit flow',
  ): PrototypeFlow | null {
    return this.transact(label, () => {
      const current = this.doc.flows?.[flowId];
      if (current === undefined) return null;
      const nextStart = patch.startFrameId ?? current.startFrameId;
      if (this.doc.nodes[nextStart]?.type !== 'frame') {
        throw new Error(`Flow starting point ${nextStart} must be a frame`);
      }
      const updated = createPrototypeFlow(
        nextStart,
        patch.name ?? current.name,
        current.id,
        patch.description === undefined ? current.description : patch.description,
      );
      this.commitFlows(label, new Map<string, PrototypeFlow | null>([[flowId, updated]]));
      return updated;
    });
  }

  /** Removes a Prototype Flow starting point by flow id. */
  removeFlow(flowId: string, label = 'Remove flow starting point'): boolean {
    return this.transact(label, () => {
      if (this.doc.flows?.[flowId] === undefined) return false;
      this.commitFlows(label, new Map<string, PrototypeFlow | null>([[flowId, null]]));
      return true;
    });
  }

  /** Toggles a frame as a Flow starting point. Returns the created flow or `null` if removed. */
  toggleFlowStart(frameId: NodeId): PrototypeFlow | null {
    const existing = this.getFlowForFrame(frameId);
    if (existing !== undefined) {
      this.removeFlow(existing.id);
      return null;
    }
    return this.addFlow(frameId);
  }

  /** Updates persisted document-level Prototype presentation settings (device, scale, backdrop). */
  setPrototypeSettings(
    patch: Partial<PrototypeSettings>,
    label = 'Edit prototype settings',
  ): PrototypeSettings {
    return this.transact(label, () => {
      const prev = this.doc.prototypeSettings ?? null;
      const base = normalizePrototypeSettings(this.doc.prototypeSettings);
      const next = normalizePrototypeSettings({
        ...base,
        ...patch,
      });
      this.doc = this.snapshot(
        {
          ...this.doc,
          prototypeSettings: next,
        },
        new Set<NodeId>(),
      );
      this.revision += 1;
      if (this.pending !== null) {
        if (this.pending.prototypeSettingsBefore === undefined) {
          this.pending.prototypeSettingsBefore = prev;
        }
        this.pending.prototypeSettingsAfter = next;
      }
      this.emitter.emit({ label, document: this.doc, affected: [] });
      return next;
    });
  }

  // ---------------------------------------------------------------- Motion Assets Library (v69.0)

  private commitMotionAssets(
    nextAssets: readonly MotionAsset[],
    label: string,
  ): readonly MotionAsset[] {
    return this.transact(label, () => {
      const prev = this.doc.motionAssets ?? null;
      const next = [...nextAssets];
      this.doc = this.snapshot(
        {
          ...this.doc,
          motionAssets: next,
        },
        new Set<NodeId>(),
      );
      this.revision += 1;
      if (this.pending !== null) {
        if (this.pending.motionAssetsBefore === undefined) {
          this.pending.motionAssetsBefore = prev;
        }
        this.pending.motionAssetsAfter = next;
      }
      this.emitter.emit({ label, document: this.doc, affected: [] });
      return next;
    });
  }

  /**
   * Saves (or updates if already registered for the same sourceNodeId + clipId) an animated
   * EcoMotion element into the document's Motion Assets library.
   */
  addOrUpdateMotionAsset(
    sourceNodeId: NodeId,
    clipId?: string,
    customName?: string,
  ): MotionAsset | null {
    const built = createMotionAssetFromNode(this.doc, sourceNodeId, clipId, customName);
    if (built === null) return null;
    const current = this.doc.motionAssets ?? [];
    const existingIdx = current.findIndex(
      (a) => a.sourceNodeId === built.sourceNodeId && a.clipId === built.clipId,
    );
    if (existingIdx >= 0) {
      const existing = current[existingIdx]!;
      const updated: MotionAsset = {
        ...built,
        id: existing.id,
        name: customName && customName.trim().length > 0 ? customName.trim() : existing.name,
        createdAt: existing.createdAt,
      };
      const next = [...current];
      next[existingIdx] = updated;
      this.commitMotionAssets(next, `Update Motion Asset "${updated.name}"`);
      return updated;
    }
    this.commitMotionAssets([...current, built], `Add Motion Asset "${built.name}"`);
    return built;
  }

  renameMotionAsset(assetId: string, nextName: string): boolean {
    const trimmed = nextName.trim();
    if (trimmed.length === 0) return false;
    const current = this.doc.motionAssets ?? [];
    const idx = current.findIndex((a) => a.id === assetId);
    if (idx < 0) return false;
    const next = [...current];
    next[idx] = { ...current[idx]!, name: trimmed };
    this.commitMotionAssets(next, `Rename Motion Asset "${trimmed}"`);
    return true;
  }

  removeMotionAsset(assetId: string): boolean {
    const current = this.doc.motionAssets ?? [];
    const next = current.filter((a) => a.id !== assetId);
    if (next.length === current.length) return false;
    this.commitMotionAssets(next, 'Remove Motion Asset');
    return true;
  }

  // ---------------------------------------------------------------- EcoFlow Node Graph (v69.0)

  setEcoFlowGraph(nextGraph: EcoFlowGraph, label = 'Update EcoFlow'): EcoFlowGraph {
    return this.transact(label, () => {
      const prev = this.doc.ecoFlow ?? null;
      const normalized: EcoFlowGraph = {
        nodes: [...nextGraph.nodes],
        edges: [...nextGraph.edges],
        ...(nextGraph.groups === undefined ? {} : { groups: [...nextGraph.groups] }),
        ...(nextGraph.camera === undefined ? {} : { camera: { ...nextGraph.camera } }),
      };
      this.doc = this.snapshot(
        {
          ...this.doc,
          ecoFlow: normalized,
        },
        new Set<NodeId>(),
      );
      this.revision += 1;
      if (this.pending !== null) {
        if (this.pending.ecoFlowBefore === undefined) {
          this.pending.ecoFlowBefore = prev;
        }
        this.pending.ecoFlowAfter = normalized;
      }
      this.emitter.emit({ label, document: this.doc, affected: [] });
      return normalized;
    });
  }

  addEcoFlowNode(
    kind: EcoFlowNodeKind,
    x: number,
    y: number,
    configOverride?: Readonly<Record<string, unknown>>,
    label?: string,
  ): EcoFlowNode {
    const current = this.doc.ecoFlow ?? createEmptyEcoFlowGraph();
    const node = createEcoFlowNode(kind, x, y, configOverride, label);
    this.setEcoFlowGraph(
      { ...current, nodes: [...current.nodes, node] },
      `Add EcoFlow ${kind}`,
    );
    return node;
  }

  updateEcoFlowNode(
    nodeId: string,
    patch: {
      readonly x?: number;
      readonly y?: number;
      readonly label?: string | undefined;
      readonly config?: Readonly<Record<string, unknown>>;
    },
    label = 'Edit EcoFlow node',
  ): boolean {
    const current = this.doc.ecoFlow ?? createEmptyEcoFlowGraph();
    const idx = current.nodes.findIndex((n) => n.id === nodeId);
    if (idx < 0) return false;
    const prev = current.nodes[idx]!;
    const updated: EcoFlowNode = {
      ...prev,
      ...(patch.x === undefined ? {} : { x: Math.round(patch.x) }),
      ...(patch.y === undefined ? {} : { y: Math.round(patch.y) }),
      ...(patch.label === undefined ? {} : { label: patch.label }),
      ...(patch.config === undefined ? {} : { config: { ...prev.config, ...patch.config } }),
    };
    const nextNodes = [...current.nodes];
    nextNodes[idx] = updated;
    this.setEcoFlowGraph({ ...current, nodes: nextNodes }, label);
    return true;
  }

  moveEcoFlowNodes(
    positions: Readonly<Record<string, { readonly x: number; readonly y: number }>>,
    label = 'Move EcoFlow nodes',
  ): boolean {
    const current = this.doc.ecoFlow ?? createEmptyEcoFlowGraph();
    let changed = false;
    const nextNodes = current.nodes.map((n) => {
      const pos = positions[n.id];
      if (pos === undefined) return n;
      const nx = Math.round(pos.x);
      const ny = Math.round(pos.y);
      if (nx === n.x && ny === n.y) return n;
      changed = true;
      return { ...n, x: nx, y: ny };
    });
    if (!changed) return false;
    this.setEcoFlowGraph({ ...current, nodes: nextNodes }, label);
    return true;
  }

  removeEcoFlowNodes(nodeIds: readonly string[]): boolean {
    if (nodeIds.length === 0) return false;
    const idSet = new Set(nodeIds);
    const current = this.doc.ecoFlow ?? createEmptyEcoFlowGraph();
    const nextNodes = current.nodes.filter((n) => !idSet.has(n.id));
    if (nextNodes.length === current.nodes.length) return false;
    const nextEdges = current.edges.filter(
      (e) => !idSet.has(e.fromNodeId) && !idSet.has(e.toNodeId),
    );
    this.setEcoFlowGraph(
      { ...current, nodes: nextNodes, edges: nextEdges },
      nodeIds.length === 1 ? 'Delete EcoFlow node' : `Delete ${nodeIds.length} EcoFlow nodes`,
    );
    return true;
  }

  connectEcoFlow(
    fromNodeId: string,
    fromPort: string,
    toNodeId: string,
    toPort: string,
  ): EcoFlowEdge | null {
    const current = this.doc.ecoFlow ?? createEmptyEcoFlowGraph();
    const result = connectEcoFlowEdge(current, fromNodeId, fromPort, toNodeId, toPort);
    if (result.edge === null) return null;
    this.setEcoFlowGraph(result.graph, 'Connect EcoFlow wire');
    return result.edge;
  }

  disconnectEcoFlowEdge(edgeId: string): boolean {
    const current = this.doc.ecoFlow ?? createEmptyEcoFlowGraph();
    const nextEdges = current.edges.filter((e) => e.id !== edgeId);
    if (nextEdges.length === current.edges.length) return false;
    this.setEcoFlowGraph({ ...current, edges: nextEdges }, 'Disconnect EcoFlow wire');
    return true;
  }

  addEcoFlowGroup(
    title: string,
    color: EcoFlowGroupColor,
    bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  ): EcoFlowGroup {
    const current = this.doc.ecoFlow ?? createEmptyEcoFlowGraph();
    const group = createEcoFlowGroup(title, color, bounds);
    this.setEcoFlowGraph(
      { ...current, groups: [...(current.groups ?? []), group] },
      `Create EcoFlow group "${group.title}"`,
    );
    return group;
  }

  groupEcoFlowNodes(
    nodeIds: readonly string[],
    title = 'Group',
    color: EcoFlowGroupColor = 'violet',
  ): EcoFlowGroup | null {
    const current = this.doc.ecoFlow ?? createEmptyEcoFlowGraph();
    const idSet = new Set(nodeIds);
    const members = current.nodes.filter((n) => idSet.has(n.id));
    if (members.length === 0) return null;
    const bounds = computeEcoFlowGroupBounds(members);
    return this.addEcoFlowGroup(title, color, bounds);
  }

  updateEcoFlowGroup(
    groupId: string,
    patch: {
      readonly title?: string;
      readonly color?: EcoFlowGroupColor;
      readonly x?: number;
      readonly y?: number;
      readonly width?: number;
      readonly height?: number;
    },
    label = 'Edit EcoFlow group',
  ): boolean {
    const current = this.doc.ecoFlow ?? createEmptyEcoFlowGraph();
    const groups = current.groups ?? [];
    const idx = groups.findIndex((g) => g.id === groupId);
    if (idx < 0) return false;
    const prev = groups[idx]!;
    const updated: EcoFlowGroup = {
      ...prev,
      ...(patch.title === undefined ? {} : { title: patch.title.trim() || prev.title }),
      ...(patch.color === undefined ? {} : { color: patch.color }),
      ...(patch.x === undefined ? {} : { x: Math.round(patch.x) }),
      ...(patch.y === undefined ? {} : { y: Math.round(patch.y) }),
      ...(patch.width === undefined ? {} : { width: Math.max(200, Math.round(patch.width)) }),
      ...(patch.height === undefined ? {} : { height: Math.max(120, Math.round(patch.height)) }),
    };
    const nextGroups = [...groups];
    nextGroups[idx] = updated;
    this.setEcoFlowGraph({ ...current, groups: nextGroups }, label);
    return true;
  }

  /** Moves a visual group frame together with all enclosed EcoFlow nodes atomically. */
  moveEcoFlowGroupWithNodes(
    groupId: string,
    dx: number,
    dy: number,
    memberNodeIds: readonly string[],
  ): boolean {
    const rdx = Math.round(dx);
    const rdy = Math.round(dy);
    if (rdx === 0 && rdy === 0) return false;
    const current = this.doc.ecoFlow ?? createEmptyEcoFlowGraph();
    const groups = current.groups ?? [];
    const idx = groups.findIndex((g) => g.id === groupId);
    if (idx < 0) return false;
    const nextGroups = groups.map((g) =>
      g.id === groupId ? { ...g, x: g.x + rdx, y: g.y + rdy } : g,
    );
    const memberSet = new Set(memberNodeIds);
    const nextNodes = current.nodes.map((n) =>
      memberSet.has(n.id) ? { ...n, x: n.x + rdx, y: n.y + rdy } : n,
    );
    this.setEcoFlowGraph(
      { ...current, nodes: nextNodes, groups: nextGroups },
      'Move EcoFlow group',
    );
    return true;
  }

  /** Removes only the visual group frame — never deletes enclosed nodes. */
  removeEcoFlowGroup(groupId: string): boolean {
    const current = this.doc.ecoFlow ?? createEmptyEcoFlowGraph();
    const groups = current.groups ?? [];
    const nextGroups = groups.filter((g) => g.id !== groupId);
    if (nextGroups.length === groups.length) return false;
    this.setEcoFlowGraph({ ...current, groups: nextGroups }, 'Ungroup EcoFlow nodes');
    return true;
  }

  /** Auto-arranges all EcoFlow nodes cleanly left-to-right (and optionally auto-groups by role). */
  arrangeEcoFlowGraph(options: { readonly autoGroup?: boolean } = {}): EcoFlowGraph {
    const current = this.doc.ecoFlow ?? createEmptyEcoFlowGraph();
    const arranged = autoLayoutEcoFlowGraph(current, options);
    return this.setEcoFlowGraph(
      arranged,
      options.autoGroup === true ? 'Auto-group & arrange EcoFlow' : 'Auto-arrange EcoFlow',
    );
  }

  /** Updates EcoFlow camera without polluting undo history. */
  setEcoFlowCamera(camera: EcoFlowCamera): void {
    const current = this.doc.ecoFlow ?? createEmptyEcoFlowGraph();
    this.doc = this.snapshot(
      {
        ...this.doc,
        ecoFlow: {
          ...current,
          camera: {
            panX: Math.round(camera.panX * 10) / 10,
            panY: Math.round(camera.panY * 10) / 10,
            zoom: Math.max(0.25, Math.min(2.2, Math.round(camera.zoom * 1000) / 1000)),
          },
        },
      },
      new Set<NodeId>(),
    );
    this.emitter.emit({ label: 'EcoFlow camera', document: this.doc, affected: [] });
  }

  /** Deep-clones `sourceId` (and all descendants) into `targetParentId` with fresh node ids. */
  private cloneSubtreeInto(
    sourceId: NodeId,
    targetParentId: NodeId,
    rootOverrides?: Partial<SceneNode>,
  ): SceneNode {
    const cloneRec = (id: NodeId, parentId: NodeId, isRoot: boolean): SceneNode => {
      const src = this.require(id);
      const nextId = createId();
      const base: Record<string, unknown> = {
        ...src,
        ...(isRoot && rootOverrides !== undefined ? rootOverrides : {}),
        id: nextId,
        parent: parentId,
        children: [],
      };
      // Strip legacy instance metadata on fresh variant clones so they stay editable.
      delete base.instanceOf;
      delete base.instanceId;
      delete base.instanceSourceId;
      delete base.instanceOverrideKeys;
      delete base.instanceStructureVersion;
      delete base.instanceStructuralOverride;
      const createdNode =
        src.type === 'path'
          ? withPathMirrors(base as unknown as PathNode)
          : (base as unknown as SceneNode);
      const added = this.add(createdNode, parentId);
      for (const childId of src.children) {
        cloneRec(childId, added.id, false);
      }
      return this.require(added.id);
    };
    return cloneRec(sourceId, targetParentId, true);
  }

  /**
   * Creates an Interactive Variant Set (`isVariantSet: true`) from 1 or more selected nodes.
   * - If 2+ frames are selected, groups them inside a neat Auto Layout Variant Set container.
   * - If 1 frame is selected, wraps it as `State 1` and automatically duplicates `State 2` next to it.
   * - If 1 non-frame shape/group is selected, wraps it inside a `State 1` frame and duplicates `State 2`.
   */
  createVariantSet(sourceIds: readonly NodeId[], name = 'Variant Set'): {
    readonly variantSetId: NodeId;
    readonly variantIds: readonly NodeId[];
  } {
    return this.transact('Create Variant Set', () => {
      const validIds = sourceIds.filter((id) => this.doc.nodes[id] !== undefined && id !== this.rootId);
      if (validIds.length === 0) {
        throw new Error('Select at least one layer or frame to create a Variant Set');
      }
      const first = this.require(validIds[0]!);
      const wmFirst = worldMatrix(this.doc.nodes, first.id);
      let setX = Math.round(wmFirst.e);
      let setY = Math.round(wmFirst.f);

      // If created from layers inside an artboard, place the master Variant Set cleanly
      // on the pasteboard to the right of existing top-level artboards/variant sets so it
      // never sits visually on top of the active design artboard.
      const rootNode = this.doc.nodes[this.rootId];
      if (first.parent !== this.rootId && rootNode !== undefined) {
        let maxRight = -Infinity;
        let anchorY = setY;
        for (const cid of rootNode.children) {
          const sibling = this.doc.nodes[cid];
          if (sibling === undefined || sibling.type !== 'frame') continue;
          const right = sibling.position.x + sibling.size.width;
          if (right > maxRight) {
            maxRight = right;
            anchorY = sibling.position.y;
          }
        }
        if (Number.isFinite(maxRight)) {
          setX = Math.round(maxRight + 100);
          setY = Math.round(anchorY);
        }
      }

      const setFrame = this.add(
        createFrame({
          name,
          isArtboard: false,
          clipsContent: false,
          isVariantSet: true,
          position: { x: setX, y: setY },
          size: { width: Math.max(240, first.size.width * 2 + 96), height: Math.max(120, first.size.height + 48) },
          fills: [{ type: 'solid', color: '#A855F7', opacity: 0.04 }],
          strokes: [{ color: '#A855F7', width: 1.5, align: 'inside' }],
          cornerRadius: 12,
          layoutMode: 'horizontal',
          primaryAxisAlignItems: 'start',
          counterAxisAlignItems: 'center',
          itemSpacing: 48,
          padding: [24, 24, 24, 24],
          layoutSizingHorizontal: 'hug',
          layoutSizingVertical: 'hug',
        }),
        this.rootId,
      );

      const variantIds: NodeId[] = [];
      if (validIds.length >= 2 && validIds.every((id) => this.doc.nodes[id]?.type === 'frame')) {
        for (const fid of validIds) {
          this.update(fid, { isArtboard: false } as NodePatch, 'Create Variant Set');
          this.move(fid, setFrame.id);
          variantIds.push(fid);
        }
      } else if (validIds.length === 1 && first.type === 'frame') {
        this.update(
          first.id,
          { isArtboard: false, name: first.name || 'State 1' } as NodePatch,
          'Create Variant Set',
        );
        this.move(first.id, setFrame.id);
        variantIds.push(first.id);
        const state2 = this.cloneSubtreeInto(first.id, setFrame.id, {
          name: 'State 2',
          interactions: undefined,
        });
        variantIds.push(state2.id);
      } else {
        // Wrap arbitrary shape/selection inside State 1 frame, then duplicate State 2.
        const pad = 16;
        const state1 = this.add(
          createFrame({
            name: 'State 1',
            isArtboard: false,
            clipsContent: false,
            position: { x: 0, y: 0 },
            size: {
              width: Math.max(64, first.size.width + pad * 2),
              height: Math.max(40, first.size.height + pad * 2),
            },
            fills: [{ type: 'solid', color: '#FFFFFF', opacity: 0 }],
          }),
          setFrame.id,
        );
        for (const nid of validIds) {
          this.move(nid, state1.id);
          this.update(nid, { position: { x: pad, y: pad } } as NodePatch, 'Create Variant Set');
        }
        variantIds.push(state1.id);
        const state2 = this.cloneSubtreeInto(state1.id, setFrame.id, {
          name: 'State 2',
          interactions: undefined,
        });
        variantIds.push(state2.id);
      }

      return { variantSetId: setFrame.id, variantIds };
    });
  }

  /** Duplicates an existing variant inside `variantSetId` to create a new state (e.g. `Mid` / `On`). */
  addVariantState(
    variantSetId: NodeId,
    sourceVariantId?: NodeId,
    name?: string,
  ): NodeId {
    return this.transact('Add Variant State', () => {
      const setNode = this.require(variantSetId);
      if (setNode.type !== 'frame' || setNode.isVariantSet !== true) {
        throw new Error(`Node ${variantSetId} is not a Variant Set`);
      }
      const existingFrames = setNode.children.filter((cid) => this.doc.nodes[cid]?.type === 'frame');
      const templateId =
        sourceVariantId !== undefined && existingFrames.includes(sourceVariantId)
          ? sourceVariantId
          : existingFrames[existingFrames.length - 1];
      const nextName = name ?? `State ${existingFrames.length + 1}`;
      if (templateId !== undefined) {
        const cloned = this.cloneSubtreeInto(templateId, variantSetId, {
          name: nextName,
          interactions: undefined,
        });
        return cloned.id;
      }
      const blank = this.add(
        createFrame({
          name: nextName,
          isArtboard: false,
          size: { width: 120, height: 56 },
          fills: [{ type: 'solid', color: '#E2E8F0', opacity: 1 }],
          cornerRadius: 28,
        }),
        variantSetId,
      );
      return blank.id;
    });
  }

  /**
   * Places a live Interactive Variant Instance onto `targetParentId` (defaulting to the first
   * regular artboard, or document root). In Present mode, clicking/hovering/pressing this instance
   * animates it independently in-place via `Change to` interactions without leaving the screen!
   */
  placeVariantInstance(
    variantSetId: NodeId,
    targetParentId?: NodeId,
    position?: Vec2,
  ): NodeId {
    return this.transact('Place Interactive Instance', () => {
      const setNode = this.require(variantSetId);
      if (setNode.type !== 'frame' || setNode.isVariantSet !== true) {
        throw new Error(`Node ${variantSetId} is not a Variant Set`);
      }
      const firstVariantId = setNode.children.find((cid) => this.doc.nodes[cid]?.type === 'frame');
      if (firstVariantId === undefined) {
        throw new Error(`Variant Set ${variantSetId} has no variant states`);
      }
      const firstVariant = this.require(firstVariantId);
      const parentId =
        targetParentId !== undefined && this.doc.nodes[targetParentId] !== undefined
          ? targetParentId
          : (this.doc.nodes[this.rootId]?.children.find((cid) => {
              const n = this.doc.nodes[cid];
              return n?.type === 'frame' && n.isVariantSet !== true;
            }) ?? this.rootId);
      const parentNode = this.doc.nodes[parentId];
      const existingCount =
        parentNode?.children.filter((cid) => {
          const n = this.doc.nodes[cid];
          return n?.type === 'frame' && n.variantSetId === variantSetId;
        }).length ?? 0;
      const defaultPos: Vec2 =
        position ??
        (parentId === this.rootId
          ? { x: setNode.position.x, y: setNode.position.y + setNode.size.height + 40 }
          : {
              x: Math.max(24, Math.round(((parentNode?.size.width ?? 360) - firstVariant.size.width) / 2)),
              y: 80 + existingCount * (firstVariant.size.height + 24),
            });

      const placed = this.cloneSubtreeInto(firstVariantId, parentId, {
        name: `${setNode.name} Instance`,
        isArtboard: false,
        isVariantSet: undefined,
        variantSetId,
        activeVariantId: firstVariantId,
        position: defaultPos,
        interactions: undefined,
      } as Partial<SceneNode>);
      return placed.id;
    });
  }

  // --------------------------------------------------- v57.0 Keyframe Motion Timeline

  /**
   * Attaches a new In-Place Keyframe Motion Timeline directly onto `nodeId`
   * (with `Start @ 0ms` and `End @ 300ms` keyframes captured from the live subtree).
   */
  createMotionTimeline(nodeId: NodeId): MotionTimeline {
    return this.transact('Add Keyframe Motion', () => {
      const target = this.require(nodeId);
      if (target.id === this.rootId) {
        throw new Error('Cannot attach Keyframe Motion to document root');
      }
      if (target.motion !== undefined) return target.motion;
      const timeline = createDefaultMotionTimeline(this.doc.nodes, nodeId);
      this.update(nodeId, { motion: timeline } as NodePatch, 'Add Keyframe Motion');
      return timeline;
    });
  }

  /**
   * EcoMotion Phase 3: Attaches a pure non-destructive Property-Channel Motion Timeline
   * (`channelTracks: []`, `keyframes: []`) with ZERO stale Design snapshots.
   */
  createChannelMotionTimeline(nodeId: NodeId): MotionTimeline {
    return this.transact('Initialize EcoMotion Timeline', () => {
      const target = this.require(nodeId);
      if (target.id === this.rootId) {
        throw new Error('Cannot attach EcoMotion timeline to document root');
      }
      if (target.motion !== undefined) return target.motion;
      const timeline = createChannelMotionTimeline();
      this.update(nodeId, { motion: timeline } as NodePatch, 'Initialize EcoMotion Timeline');
      return timeline;
    });
  }

  /**
   * One-click helper for creating Keyframe Motion from a single node OR a multi-selection
   * (e.g. selecting a capsule Rectangle + knob Ellipse together automatically groups them
   * in-place and attaches the Motion Timeline in a single atomic Undo step).
   */
  createMotionTimelineForSelection(
    selectionIds: readonly NodeId[],
    groupName = 'Animated Component',
  ): { readonly nodeId: NodeId; readonly timeline: MotionTimeline } {
    return this.transact('Create Keyframe Motion', () => {
      const valid = topLevelIds(
        this.doc.nodes,
        selectionIds.filter((id) => this.doc.nodes[id] !== undefined && id !== this.rootId),
      );
      if (valid.length === 0) {
        throw new Error('Select at least one layer to create Keyframe Motion');
      }
      let targetId = valid[0]!;
      if (valid.length >= 2) {
        const groupedId = groupSelection(this, valid, groupName);
        if (groupedId !== null) {
          this.applyGroupBoundsSync([groupedId]);
          targetId = groupedId;
        }
      }
      const timeline = this.createMotionTimeline(targetId);
      return { nodeId: targetId, timeline };
    });
  }

  /** Removes the In-Place Keyframe Motion Timeline from `nodeId` (restoring KF 1 first). */
  removeMotionTimeline(nodeId: NodeId): void {
    this.transact('Remove Keyframe Motion', () => {
      const target = this.require(nodeId);
      if (target.motion === undefined) return;
      const firstKf = target.motion.keyframes[0];
      if (firstKf !== undefined) {
        this.restoreMotionKeyframeInsideTransaction(nodeId, firstKf, target.motion.keyframes[0]);
      }
      this.update(nodeId, { motion: undefined } as NodePatch, 'Remove Keyframe Motion');
    });
  }

  /** Updates trigger, playback mode, name, durationMs, or optional hitTargetNodeId on a clip. */
  updateMotionSettings(
    nodeId: NodeId,
    patch: Partial<Pick<MotionClip, 'trigger' | 'mode' | 'name' | 'durationMs' | 'playbackRate'>> & {
      readonly scaleKeyframes?: boolean;
      readonly hitTargetNodeId?: NodeId | null;
      readonly track?: MotionTrackKind;
    },
    clipId?: string,
  ): void {
    this.transact('Update Motion Settings', () => {
      const target = this.require(nodeId);
      const timeline = target.motion;
      if (timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const targetClip = getMotionClip(timeline, clipId);

      const isAutoDefaultClipName = (name: string): boolean =>
        /^(Click Motion|Click|Hover|Press|Auto Loop|Auto Play|Auto Once|Auto Ping-Pong|Auto Toggle)(\s+\d+)?$/i.test(
          name.trim(),
        );
      const buildDefaultName = (
        trigger: MotionTrigger,
        mode: MotionPlaybackMode,
        otherClips: readonly MotionClip[],
      ): string => {
        const base =
          trigger === 'hover'
            ? 'Hover'
            : trigger === 'press'
              ? 'Press'
              : trigger === 'auto'
                ? mode === 'loop'
                  ? 'Auto Loop'
                  : mode === 'ping-pong'
                    ? 'Auto Ping-Pong'
                    : mode === 'once'
                      ? 'Auto Once'
                      : 'Auto Play'
                : 'Click Motion';
        const used = new Set(otherClips.map((c) => c.name.trim().toLowerCase()));
        if (!used.has(base.toLowerCase())) return base;
        let idx = 2;
        while (used.has(`${base} ${idx}`.toLowerCase())) idx += 1;
        return `${base} ${idx}`;
      };

      const rescaleChannelTracks = (
        tracks: readonly MotionChannelTrack[] | undefined,
        prevDur: number,
        nextDur: number,
        scale: boolean,
      ): readonly MotionChannelTrack[] | undefined => {
        if (tracks === undefined || tracks.length === 0) return tracks;
        const ratio = prevDur > 0 ? nextDur / prevDur : 1;
        return tracks.map((tr) => ({
          ...tr,
          keyframes: tr.keyframes
            .map((kf) => {
              if (kf.timeMs <= 0) return kf;
              const nextMs = scale
                ? Math.min(nextDur, Math.max(0, Math.round((kf.timeMs * ratio) / 5) * 5))
                : Math.min(nextDur, kf.timeMs);
              return nextMs === kf.timeMs ? kf : { ...kf, timeMs: nextMs };
            })
            .sort((a, b) => a.timeMs - b.timeMs),
        }));
      };

      const rescaleLegacyKeyframes = (
        kfs: readonly MotionKeyframe[] | undefined,
        prevDur: number,
        nextDur: number,
        scale: boolean,
      ): readonly MotionKeyframe[] | undefined => {
        if (kfs === undefined || kfs.length < 2) return kfs;
        const ratio = prevDur > 0 ? nextDur / prevDur : 1;
        return sortMotionKeyframes(
          kfs.map((kf, idx) => {
            if (idx === 0 && kf.timeMs <= 0) return kf;
            const nextMs = scale
              ? Math.min(nextDur, Math.max(0, Math.round((kf.timeMs * ratio) / 5) * 5))
              : Math.min(nextDur, kf.timeMs);
            return nextMs === kf.timeMs ? kf : { ...kf, timeMs: nextMs };
          }),
        );
      };

      const nextClips = clips.map((clip) => {
        if (clip.id !== targetClip.id) return clip;
        const nextTrigger = patch.trigger ?? clip.trigger;
        const nextMode = patch.mode ?? clip.mode;
        let nextName = patch.name ?? clip.name;
        if (
          patch.name === undefined &&
          (patch.trigger !== undefined || patch.mode !== undefined) &&
          isAutoDefaultClipName(clip.name)
        ) {
          nextName = buildDefaultName(
            nextTrigger,
            nextMode,
            clips.filter((c) => c.id !== clip.id),
          );
        }

        const { hitTargetNodeId: prevHitTarget, ...clipWithoutHit } = clip;
        const resolvedHitTarget =
          patch.hitTargetNodeId === null
            ? undefined
            : patch.hitTargetNodeId !== undefined
              ? patch.hitTargetNodeId
              : prevHitTarget;

        const nextPlaybackRate =
          patch.playbackRate !== undefined
            ? Math.max(0.1, Math.min(5, Number.isFinite(patch.playbackRate) ? patch.playbackRate : 1))
            : clipWithoutHit.playbackRate;

        let updated: MotionClip = {
          ...clipWithoutHit,
          name: nextName,
          trigger: nextTrigger,
          mode: nextMode,
          ...(resolvedHitTarget !== undefined ? { hitTargetNodeId: resolvedHitTarget } : {}),
          ...(nextPlaybackRate !== undefined ? { playbackRate: nextPlaybackRate } : {}),
        };

        if (patch.durationMs !== undefined) {
          const nextDur = Math.max(50, Math.round(patch.durationMs));
          const shouldScale = patch.scaleKeyframes !== false;
          const rescalePresetBlocks = (
            blocks: readonly MotionPresetBlock[] | undefined,
            prevDur: number,
            targetDur: number,
            scale: boolean,
          ): readonly MotionPresetBlock[] | undefined => {
            if (blocks === undefined || blocks.length === 0) return blocks;
            const ratio = prevDur > 0 ? targetDur / prevDur : 1;
            return blocks.map((b) => {
              if (!scale) {
                const clampedEnd = Math.min(targetDur, b.endMs);
                const clampedStart = Math.min(Math.max(0, clampedEnd - 50), b.startMs);
                return clampedStart === b.startMs && clampedEnd === b.endMs
                  ? b
                  : { ...b, startMs: clampedStart, endMs: Math.max(clampedStart + 50, clampedEnd) };
              }
              const s = Math.max(0, Math.min(targetDur - 50, Math.round((b.startMs * ratio) / 5) * 5));
              const e = Math.max(s + 50, Math.min(targetDur, Math.round((b.endMs * ratio) / 5) * 5));
              return { ...b, startMs: s, endMs: e };
            });
          };
          if (patch.track === 'reverse') {
            const prevRevDur = clipDurationMs(clip, 'reverse');
            const nextRevTracks = rescaleChannelTracks(
              clip.reverseChannelTracks,
              prevRevDur,
              nextDur,
              shouldScale,
            );
            const nextRevBlocks = rescalePresetBlocks(
              clip.reversePresetBlocks,
              prevRevDur,
              nextDur,
              shouldScale,
            );
            const nextRevKfs = rescaleLegacyKeyframes(
              clip.reverseKeyframes,
              prevRevDur,
              nextDur,
              shouldScale,
            );
            updated = {
              ...updated,
              reverseDurationMs: nextDur,
              ...(nextRevTracks !== undefined ? { reverseChannelTracks: nextRevTracks } : {}),
              ...(nextRevBlocks !== undefined ? { reversePresetBlocks: nextRevBlocks } : {}),
              ...(nextRevKfs !== undefined ? { reverseKeyframes: nextRevKfs } : {}),
            };
          } else {
            const prevFwdDur = clipDurationMs(clip, 'forward');
            const nextFwdTracks = rescaleChannelTracks(
              clip.channelTracks,
              prevFwdDur,
              nextDur,
              shouldScale,
            );
            const nextRevTracks =
              clip.reverseDurationMs === undefined
                ? rescaleChannelTracks(
                    clip.reverseChannelTracks,
                    clipDurationMs(clip, 'reverse'),
                    nextDur,
                    shouldScale,
                  )
                : clip.reverseChannelTracks;
            const nextFwdBlocks = rescalePresetBlocks(
              clip.presetBlocks,
              prevFwdDur,
              nextDur,
              shouldScale,
            );
            const nextRevBlocks =
              clip.reverseDurationMs === undefined
                ? rescalePresetBlocks(
                    clip.reversePresetBlocks,
                    clipDurationMs(clip, 'reverse'),
                    nextDur,
                    shouldScale,
                  )
                : clip.reversePresetBlocks;
            const nextFwdKfs = rescaleLegacyKeyframes(
              clip.keyframes,
              prevFwdDur,
              nextDur,
              shouldScale,
            );
            const nextRevKfs =
              clip.reverseDurationMs === undefined
                ? rescaleLegacyKeyframes(
                    clip.reverseKeyframes,
                    clipDurationMs(clip, 'reverse'),
                    nextDur,
                    shouldScale,
                  )
                : clip.reverseKeyframes;
            const nextLayerBars: Readonly<Record<NodeId, MotionLayerBar>> | undefined = (() => {
              if (clip.layerBars === undefined) return undefined;
              const entries = Object.entries(clip.layerBars);
              if (entries.length === 0) return clip.layerBars;
              const ratio = prevFwdDur > 0 ? nextDur / prevFwdDur : 1;
              const out: Record<NodeId, MotionLayerBar> = {};
              for (const [lid, bar] of entries) {
                if (shouldScale) {
                  const sIn = Math.max(0, Math.min(nextDur - 20, Math.round((bar.inMs * ratio) / 5) * 5));
                  const sOut = Math.max(sIn + 20, Math.min(nextDur, Math.round((bar.outMs * ratio) / 5) * 5));
                  out[lid] = { ...bar, inMs: sIn, outMs: sOut };
                } else if (nextDur > prevFwdDur && bar.inMs === 0 && Math.abs(bar.outMs - prevFwdDur) <= 5) {
                  // Full-span bar (e.g. materialized via color tag or Eye/Solo switch) follows clip growth
                  out[lid] = { ...bar, outMs: nextDur };
                } else if (nextDur < bar.outMs) {
                  const clampedOut = Math.max(20, Math.min(nextDur, bar.outMs));
                  const clampedIn = Math.max(0, Math.min(clampedOut - 20, bar.inMs));
                  out[lid] = { ...bar, inMs: clampedIn, outMs: clampedOut };
                } else {
                  out[lid] = bar;
                }
              }
              return out;
            })();
            updated = {
              ...updated,
              durationMs: nextDur,
              ...(nextFwdTracks !== undefined ? { channelTracks: nextFwdTracks } : {}),
              ...(nextRevTracks !== undefined ? { reverseChannelTracks: nextRevTracks } : {}),
              ...(nextFwdBlocks !== undefined ? { presetBlocks: nextFwdBlocks } : {}),
              ...(nextRevBlocks !== undefined ? { reversePresetBlocks: nextRevBlocks } : {}),
              ...(nextFwdKfs !== undefined ? { keyframes: nextFwdKfs } : {}),
              ...(nextRevKfs !== undefined ? { reverseKeyframes: nextRevKfs } : {}),
              ...(nextLayerBars !== undefined ? { layerBars: nextLayerBars } : {}),
            };
          }
        }
        return updated;
      });
      this.update(
        nodeId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Update Motion Settings',
      );
    });
  }

  /**
   * v58.0: Adds a new independent named animation clip to `nodeId`
   * (e.g. "Hover", "Press", "Click 2", "Auto Loop") in a single atomic Undo step.
   */
  addMotionClip(
    nodeId: NodeId,
    options: {
      readonly name?: string;
      readonly trigger?: MotionTrigger;
      readonly mode?: MotionPlaybackMode;
      readonly durationMs?: number;
      /**
       * Which pose seeds the new clip's `Start` & `End`:
       * - `'base'`: component's resting Start (0ms) pose from clip 0 (default — ideal for Hover/Press)
       * - `'end'`: final keyframe of `sourceClipId` (ideal for chaining multi-step Click clips!)
       * - `'current'`: current live scene nodes
       */
      readonly startFrom?: 'base' | 'end' | 'current';
      readonly sourceClipId?: string;
      /** When true, creates a pure non-destructive channel clip (`channelTracks: []`, no stale snapshots). */
      readonly channelOnly?: boolean;
    } = {},
  ): MotionClip {
    return this.transact('Add Motion Clip', () => {
      const target = this.require(nodeId);
      const timeline = target.motion;
      if (timeline === undefined) {
        throw new Error(`Node ${nodeId} has no Keyframe Motion timeline`);
      }
      const clips = getMotionClips(timeline);
      const trigger: MotionTrigger = options.trigger ?? 'hover';
      const defaultMode: MotionPlaybackMode =
        trigger === 'auto' ? 'loop' : 'toggle';
      const mode: MotionPlaybackMode = options.mode ?? defaultMode;
      const startFrom = options.startFrom ?? 'base';

      const defaultName =
        trigger === 'hover'
          ? 'Hover'
          : trigger === 'press'
            ? 'Press'
            : trigger === 'auto'
              ? 'Auto Loop'
              : `Click ${clips.length + 1}`;
      const existingNames = new Set(clips.map((c) => c.name.toLowerCase()));
      let finalName = options.name ?? defaultName;
      if (options.name === undefined && existingNames.has(finalName.toLowerCase())) {
        let suffix = 2;
        while (existingNames.has(`${defaultName} ${suffix}`.toLowerCase())) suffix += 1;
        finalName = `${defaultName} ${suffix}`;
      }

      const clipDuration = options.durationMs ?? (trigger === 'hover' || trigger === 'press' ? 180 : 300);
      let created: MotionClip;
      if (options.channelOnly === true) {
        created = createChannelMotionClip({
          name: finalName,
          trigger,
          mode,
          durationMs: clipDuration,
        });
      } else {
        let seedSnap: Readonly<Record<NodeId, SceneNode>>;
        if (startFrom === 'end') {
          const src = getMotionClip(timeline, options.sourceClipId);
          const lastKf = src.keyframes[src.keyframes.length - 1] ?? src.keyframes[0];
          seedSnap = lastKf !== undefined ? lastKf.nodes : captureMotionSnapshot(this.doc.nodes, nodeId);
        } else if (startFrom === 'current') {
          seedSnap = captureMotionSnapshot(this.doc.nodes, nodeId);
        } else {
          const baseKf = timeline.keyframes[0];
          seedSnap = baseKf !== undefined ? baseKf.nodes : captureMotionSnapshot(this.doc.nodes, nodeId);
        }
        created = createMotionClipFromSnapshot(seedSnap, {
          name: finalName,
          trigger,
          mode,
          durationMs: clipDuration,
        });
      }
      const nextClips = [...clips, created];
      this.update(
        nodeId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Add Motion Clip',
      );
      return created;
    });
  }

  /** Duplicates an existing clip on `nodeId` with fresh clip and keyframe IDs. */
  duplicateMotionClip(nodeId: NodeId, clipId: string): MotionClip | null {
    return this.transact('Duplicate Motion Clip', () => {
      const target = this.require(nodeId);
      const timeline = target.motion;
      if (timeline === undefined) return null;
      const clips = getMotionClips(timeline);
      const source = clips.find((c) => c.id === clipId);
      if (source === undefined) return null;
      const cloneKfList = (list: readonly MotionKeyframe[]): readonly MotionKeyframe[] =>
        list.map((kf) => ({
          ...kf,
          id: createId('kf'),
          nodes: cloneMotionSnapshotMap(kf.nodes),
        }));
      const copy: MotionClip = {
        ...source,
        id: createId('clip'),
        name: `${source.name} copy`,
        keyframes: cloneKfList(source.keyframes),
        ...(source.reverseKeyframes !== undefined
          ? { reverseKeyframes: cloneKfList(source.reverseKeyframes) }
          : {}),
        ...(source.markers !== undefined && source.markers.length > 0
          ? { markers: source.markers.map((m) => ({ ...m, id: createId('mkr') })) }
          : {}),
      };
      this.update(
        nodeId,
        { motion: normalizeMotionTimeline([...clips, copy]) } as NodePatch,
        'Duplicate Motion Clip',
      );
      return copy;
    });
  }

  /** Removes a clip from `nodeId` (requires at least 1 clip to remain). */
  removeMotionClip(nodeId: NodeId, clipId: string): boolean {
    return this.transact('Remove Motion Clip', () => {
      const target = this.require(nodeId);
      const timeline = target.motion;
      if (timeline === undefined) return false;
      const clips = getMotionClips(timeline);
      if (clips.length <= 1) return false;
      const remaining = clips.filter((c) => c.id !== clipId);
      if (remaining.length === clips.length) return false;
      this.update(
        nodeId,
        { motion: normalizeMotionTimeline(remaining) } as NodePatch,
        'Remove Motion Clip',
      );
      return true;
    });
  }

  /**
   * Adds a new keyframe onto `track` (`forward` or custom `reverse`) of `clipId`.
   * By default captures the exact smoothly interpolated pose at `timeMs` so inserting a midpoint
   * (e.g. a 150ms droplet between Start and End) lands right in the middle of the motion instead of
   * snapping back to Start. Pass `copyFromKeyframeId` to duplicate an existing keyframe cleanly.
   */
  addMotionKeyframe(
    nodeId: NodeId,
    options: {
      readonly clipId?: string;
      readonly track?: MotionTrackKind;
      readonly timeMs?: number;
      readonly name?: string;
      readonly easing?: PrototypeEasing;
      readonly captureInterpolated?: boolean;
      readonly linearInterpolation?: boolean;
      readonly fromKeyframeId?: string;
      readonly copyFromKeyframeId?: string;
    } = {},
  ): MotionKeyframe {
    return this.transact('Add Keyframe', () => {
      const target = this.require(nodeId);
      const timeline = target.motion;
      if (timeline === undefined) {
        throw new Error(`Node ${nodeId} has no Keyframe Motion timeline`);
      }
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, options.clipId);
      const track: MotionTrackKind = options.track ?? 'forward';
      const existing = getMotionTrackKeyframes(timeline, track, clip.id);
      const lastTime = motionDurationMs(existing);
      const timeMs = Math.max(0, Math.round(options.timeMs ?? lastTime + 150));

      let capturedNodes: Readonly<Record<NodeId, SceneNode>>;
      const copySource =
        options.copyFromKeyframeId !== undefined
          ? existing.find((k) => k.id === options.copyFromKeyframeId)
          : undefined;
      if (copySource !== undefined) {
        capturedNodes = cloneMotionSnapshotMap(copySource.nodes);
      } else if (options.captureInterpolated !== false && existing.length >= 2) {
        const shownKf =
          options.fromKeyframeId !== undefined
            ? existing.find((k) => k.id === options.fromKeyframeId)
            : undefined;
        const evaluated = evaluateMotionAtTime(
          this.doc.nodes,
          nodeId,
          existing,
          timeMs,
          timeline.keyframes[0],
          shownKf,
          options.linearInterpolation === true,
        );
        capturedNodes = captureMotionSnapshot(evaluated, nodeId);
      } else {
        capturedNodes = captureMotionSnapshot(this.doc.nodes, nodeId);
      }

      const nextKf: MotionKeyframe = {
        id: createId('kf'),
        name: options.name ?? `KF ${existing.length + 1}`,
        timeMs,
        easing: options.easing ?? 'ease-in-out',
        nodes: capturedNodes,
      };
      const sorted = sortMotionKeyframes([...existing, nextKf]);
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reverseKeyframes: sorted }
          : { ...entry, keyframes: sorted };
      });
      this.update(
        nodeId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Add Keyframe',
      );
      return nextKf;
    });
  }

  /** Updates a keyframe's name, timestamp, easing, or recaptures its node snapshot. */
  updateMotionKeyframe(
    nodeId: NodeId,
    keyframeId: string,
    patch: {
      readonly name?: string;
      readonly timeMs?: number;
      readonly easing?: PrototypeEasing;
      readonly captureScene?: boolean;
    },
    track: MotionTrackKind = 'forward',
    clipId?: string,
  ): void {
    this.transact('Update Keyframe', () => {
      const target = this.require(nodeId);
      const timeline = target.motion;
      if (timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const list = getMotionTrackKeyframes(timeline, track, clip.id);
      if (!list.some((kf) => kf.id === keyframeId)) return;
      const updated = sortMotionKeyframes(
        list.map((kf) => {
          if (kf.id !== keyframeId) return kf;
          return {
            ...kf,
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.timeMs !== undefined ? { timeMs: Math.max(0, Math.round(patch.timeMs)) } : {}),
            ...(patch.easing !== undefined ? { easing: patch.easing } : {}),
            ...(patch.captureScene === true
              ? { nodes: captureMotionSnapshot(this.doc.nodes, nodeId) }
              : {}),
          };
        }),
      );
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reverseKeyframes: updated }
          : { ...entry, keyframes: updated };
      });
      this.update(
        nodeId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Update Keyframe',
      );
    });
  }

  /** Removes a keyframe (requires at least 2 keyframes to remain on the track). */
  removeMotionKeyframe(
    nodeId: NodeId,
    keyframeId: string,
    track: MotionTrackKind = 'forward',
    clipId?: string,
  ): boolean {
    return this.transact('Remove Keyframe', () => {
      const target = this.require(nodeId);
      const timeline = target.motion;
      if (timeline === undefined) return false;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const list = getMotionTrackKeyframes(timeline, track, clip.id);
      if (list.length <= 2) return false;
      const remaining = list.filter((kf) => kf.id !== keyframeId);
      if (remaining.length === list.length) return false;
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reverseKeyframes: remaining }
          : { ...entry, keyframes: remaining };
      });
      this.update(
        nodeId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Remove Keyframe',
      );
      return true;
    });
  }

  /** Enables a custom asymmetric Return track (initialized from End -> Start) on `clipId`. */
  createReverseMotionTrack(nodeId: NodeId, clipId?: string): void {
    this.transact('Enable Custom Return Track', () => {
      const target = this.require(nodeId);
      const timeline = target.motion;
      if (timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      if (clip.channelTracks !== undefined) {
        if (clip.reverseChannelTracks !== undefined) return;
        const nextClips = clips.map((entry) =>
          entry.id === clip.id ? { ...entry, reverseChannelTracks: [] } : entry,
        );
        this.update(
          nodeId,
          { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
          'Enable Custom Return Track',
        );
        return;
      }
      if (clip.reverseKeyframes !== undefined && clip.reverseKeyframes.length >= 2) return;
      const reverseKeyframes = createDefaultReverseTrackForKeyframes(clip.keyframes);
      const nextClips = clips.map((entry) =>
        entry.id === clip.id ? { ...entry, reverseKeyframes } : entry,
      );
      this.update(
        nodeId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Enable Custom Return Track',
      );
    });
  }

  /** Mirrors forward channel tracks & preset blocks in reverse time onto the custom Return track. */
  mirrorForwardToReverseMotionTrack(nodeId: NodeId, clipId?: string): void {
    this.transact('Mirror Forward to Return Track', () => {
      const target = this.require(nodeId);
      const timeline = target.motion;
      if (timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const fwdTracks = clip.channelTracks ?? [];
      const fwdBlocks = clip.presetBlocks ?? [];
      const dur = clipDurationMs(clip, 'forward');
      const mirrored: MotionChannelTrack[] = fwdTracks.map((tr) => ({
        id: createId('trk'),
        nodeId: tr.nodeId,
        channel: tr.channel,
        ...(tr.muted !== undefined ? { muted: tr.muted } : {}),
        keyframes: [...tr.keyframes]
          .map((kf) => ({
            ...kf,
            id: createId('ckf'),
            timeMs: Math.max(0, Math.round(dur - kf.timeMs)),
          }))
          .sort((a, b) => a.timeMs - b.timeMs),
      }));
      const mirroredBlocks: MotionPresetBlock[] = fwdBlocks.map((b) => {
        const revStart = Math.max(0, Math.round(dur - b.endMs));
        const revEnd = Math.max(revStart + 50, Math.round(dur - b.startMs));
        return {
          ...b,
          id: createId('pblk'),
          startMs: revStart,
          endMs: revEnd,
        };
      });
      const nextClips = clips.map((entry) =>
        entry.id === clip.id
          ? {
              ...entry,
              reverseDurationMs: dur,
              reverseChannelTracks: mirrored,
              ...(fwdBlocks.length > 0 || entry.reversePresetBlocks !== undefined
                ? { reversePresetBlocks: mirroredBlocks }
                : {}),
            }
          : entry,
      );
      this.update(
        nodeId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Mirror Forward to Return Track',
      );
    });
  }

  /** Removes the custom Return track on `clipId` (falls back to automatic smooth reverse). */
  removeReverseMotionTrack(nodeId: NodeId, clipId?: string): void {
    this.transact('Remove Custom Return Track', () => {
      const target = this.require(nodeId);
      const timeline = target.motion;
      if (timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      if (
        clip.reverseKeyframes === undefined &&
        clip.reverseChannelTracks === undefined &&
        clip.reversePresetBlocks === undefined &&
        clip.reverseDurationMs === undefined
      ) {
        return;
      }
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        const {
          reverseKeyframes: _droppedKf,
          reverseChannelTracks: _droppedCh,
          reversePresetBlocks: _droppedBlk,
          reverseDurationMs: _droppedDur,
          ...rest
        } = entry;
        return rest;
      });
      this.update(
        nodeId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Remove Custom Return Track',
      );
    });
  }

  private buildKeyframeRestoreNodes(
    nodeId: NodeId,
    keyframe: MotionKeyframe,
    baseKeyframe: MotionKeyframe | undefined,
    fromKeyframe?: MotionKeyframe,
  ): Record<NodeId, SceneNode> {
    const liveRoot = this.doc.nodes[nodeId];
    if (liveRoot === undefined) return { ...this.doc.nodes };
    const nextNodes: Record<NodeId, SceneNode> = { ...this.doc.nodes };
    const refRoot = baseKeyframe?.nodes[nodeId];
    const fromRoot = fromKeyframe?.nodes[nodeId] ?? refRoot;
    const restingRootPos: Vec2 =
      refRoot !== undefined && fromRoot !== undefined
        ? {
            x: liveRoot.position.x - (fromRoot.position.x - refRoot.position.x),
            y: liveRoot.position.y - (fromRoot.position.y - refRoot.position.y),
          }
        : liveRoot.position;
    const subtreeIds = descendantsOf(this.doc.nodes, nodeId, true);

    const byName = new Map<string, SceneNode>();
    for (const snap of Object.values(keyframe.nodes)) {
      if (!byName.has(snap.name)) byName.set(snap.name, snap);
    }

    for (const id of subtreeIds) {
      const liveNode = this.doc.nodes[id];
      if (liveNode === undefined) continue;
      const snap = keyframe.nodes[id] ?? byName.get(liveNode.name);
      if (snap === undefined) continue;
      const cloned = cloneNodeForMotionSnapshot(snap);
      let finalPos = cloned.position;
      if (id === nodeId && refRoot !== undefined) {
        finalPos = {
          x: restingRootPos.x + (cloned.position.x - refRoot.position.x),
          y: restingRootPos.y + (cloned.position.y - refRoot.position.y),
        };
      }
      const restored = {
        ...cloned,
        id: liveNode.id,
        parent: liveNode.parent,
        children: liveNode.children,
        position: finalPos,
        ...(liveNode.motion !== undefined ? { motion: liveNode.motion } : {}),
        ...(liveNode.interactions !== undefined ? { interactions: liveNode.interactions } : {}),
        ...(liveNode.prototypeFixed !== undefined
          ? { prototypeFixed: liveNode.prototypeFixed }
          : {}),
        ...(liveNode.scrollBehavior !== undefined
          ? { scrollBehavior: liveNode.scrollBehavior }
          : {}),
        ...(liveNode.stickyOffset !== undefined
          ? { stickyOffset: liveNode.stickyOffset }
          : {}),
      };
      nextNodes[id] =
        restored.type === 'path'
          ? withPathMirrors(restored as Omit<PathNode, 'points' | 'closed'>)
          : (restored as SceneNode);
    }
    return nextNodes;
  }

  private restoreMotionKeyframeInsideTransaction(
    nodeId: NodeId,
    keyframe: MotionKeyframe,
    baseKeyframe: MotionKeyframe | undefined,
  ): void {
    const restoredNodes = this.buildKeyframeRestoreNodes(nodeId, keyframe, baseKeyframe);
    const writes = new Map<NodeId, SceneNode>();
    for (const id of descendantsOf(this.doc.nodes, nodeId, true)) {
      const next = restoredNodes[id];
      if (next !== undefined) writes.set(id, next);
    }
    if (writes.size > 0) {
      this.commit('Restore Motion Keyframe', writes);
    }
  }

  /**
   * Displays `keyframeId` directly onto the live scene nodes for native in-place editing
   * (Move, Fill, Gradient, Shadow, Text, AND Enter Node Edit / Ellipse -> Path!).
   * Deliberately non-history so clicking between keyframes/clips never pollutes the Undo stack.
   */
  applyMotionKeyframeToScene(
    nodeId: NodeId,
    keyframeId: string,
    track: MotionTrackKind = 'forward',
    fromKeyframeId?: string,
    fromTrack?: MotionTrackKind,
    clipId?: string,
    fromClipId?: string,
  ): boolean {
    const target = this.doc.nodes[nodeId];
    const timeline = target?.motion;
    if (timeline === undefined) return false;
    const list = getMotionTrackKeyframes(timeline, track, clipId);
    const kf = list.find((entry) => entry.id === keyframeId);
    if (kf === undefined) return false;
    const fromList =
      fromKeyframeId !== undefined
        ? getMotionTrackKeyframes(timeline, fromTrack ?? track, fromClipId ?? clipId)
        : undefined;
    const fromKf = fromList?.find((entry) => entry.id === fromKeyframeId);
    const nextNodes = this.buildKeyframeRestoreNodes(nodeId, kf, timeline.keyframes[0], fromKf);
    this.doc = this.snapshot({ ...this.doc, nodes: nextNodes });
    this.revision += 1;
    this.emitter.emit({
      label: 'Select Motion Keyframe',
      document: this.doc,
      affected: descendantsOf(this.doc.nodes, nodeId, true),
    });
    return true;
  }

  /**
   * Silently updates `keyframeId`'s stored snapshot from the current live subtree nodes.
   * Called automatically while editing a keyframe so Move / Color / Node-Edit changes save
   * straight into the active clip & keyframe without adding redundant Undo entries.
   */
  syncActiveMotionKeyframe(
    nodeId: NodeId,
    keyframeId: string,
    track: MotionTrackKind = 'forward',
    clipId?: string,
  ): boolean {
    const target = this.doc.nodes[nodeId];
    const timeline = target?.motion;
    if (timeline === undefined) return false;
    const clips = getMotionClips(timeline);
    const clip = getMotionClip(timeline, clipId);
    const list = getMotionTrackKeyframes(timeline, track, clip.id);
    if (!list.some((entry) => entry.id === keyframeId)) return false;
    const freshSnap = captureMotionSnapshot(this.doc.nodes, nodeId);
    const nextList = list.map((entry) =>
      entry.id === keyframeId ? { ...entry, nodes: freshSnap } : entry,
    );
    const nextClips = clips.map((entry) => {
      if (entry.id !== clip.id) return entry;
      return track === 'reverse'
        ? { ...entry, reverseKeyframes: nextList }
        : { ...entry, keyframes: nextList };
    });
    const nextTarget = { ...target, motion: normalizeMotionTimeline(nextClips) } as SceneNode;
    const nextNodes: Record<NodeId, SceneNode> = {
      ...this.doc.nodes,
      [nodeId]: nextTarget,
    };
    this.doc = this.snapshot({ ...this.doc, nodes: nextNodes });
    this.revision += 1;
    this.emitter.emit({
      label: 'Sync Motion Keyframe',
      document: this.doc,
      affected: [nodeId],
    });
    return true;
  }

  // ------------------------------------------------ Phase 3 EcoMotion Channel Tracks

  /**
   * Inserts or updates a non-destructive Property-Channel keyframe on `(targetNodeId, channel)`
   * inside `rootId`'s motion clip. Automatically seeds a `0ms` base keyframe from the live
   * Design value when adding the first keyframe at `timeMs > 0`.
   */
  upsertMotionChannelKeyframe(
    rootId: NodeId,
    params: {
      readonly targetNodeId: NodeId;
      readonly channel: MotionPropertyChannel;
      readonly timeMs: number;
      readonly value?: MotionChannelValue;
      readonly seedBaseValue?: MotionChannelValue;
      readonly easing?: PrototypeEasing;
      readonly bezier?: readonly [number, number, number, number];
      readonly spring?: MotionSpringConfig;
      readonly spatialIn?: { readonly x: number; readonly y: number };
      readonly spatialOut?: { readonly x: number; readonly y: number };
      readonly hold?: boolean;
    },
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): string | null {
    return this.transact('Set Channel Keyframe', () => {
      const rootNode = this.doc.nodes[rootId];
      if (rootNode === undefined) return null;
      const timeline = rootNode.motion ?? createDefaultMotionTimeline(this.doc.nodes, rootId);
      const targetNode = this.doc.nodes[params.targetNodeId];
      if (targetNode === undefined) return null;
      const resolvedValue =
        params.value !== undefined ? params.value : extractChannelValue(targetNode, params.channel);
      if (resolvedValue === null) return null;
      const seedVal =
        params.seedBaseValue !== undefined
          ? params.seedBaseValue
          : (extractChannelValue(targetNode, params.channel) ?? resolvedValue);

      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const existingTracks: readonly MotionChannelTrack[] =
        track === 'reverse' ? (clip.reverseChannelTracks ?? []) : (clip.channelTracks ?? []);
      let latestNodeTime = -1;
      for (const tr of existingTracks) {
        if (tr.nodeId !== params.targetNodeId) continue;
        for (const kf of tr.keyframes) {
          if (kf.timeMs > latestNodeTime) latestNodeTime = kf.timeMs;
        }
      }
      const { tracks: nextTracks, keyframeId } = upsertChannelKeyframeInTracks(existingTracks, {
        nodeId: params.targetNodeId,
        channel: params.channel,
        timeMs: params.timeMs,
        value: resolvedValue,
        seedBaseValue: seedVal,
        ...(params.timeMs > 0 && latestNodeTime > params.timeMs + 5
          ? { seedReturnTimeMs: latestNodeTime }
          : {}),
        ...(params.easing !== undefined ? { easing: params.easing } : {}),
        ...(params.bezier !== undefined ? { bezier: params.bezier } : {}),
        ...(params.spring !== undefined ? { spring: params.spring } : {}),
        ...(params.spatialIn !== undefined ? { spatialIn: params.spatialIn } : {}),
        ...(params.spatialOut !== undefined ? { spatialOut: params.spatialOut } : {}),
        ...(params.hold !== undefined ? { hold: params.hold } : {}),
      });
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reverseChannelTracks: nextTracks }
          : { ...entry, channelTracks: nextTracks };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Set Channel Keyframe',
      );
      return keyframeId;
    });
  }

  /** Toggles Hold (step) interpolation on a single Property-Channel keyframe. */
  setMotionKeyframeHold(
    rootId: NodeId,
    trackId: string,
    keyframeId: string,
    hold: boolean,
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): void {
    this.transact(hold ? 'Enable Hold Keyframe' : 'Disable Hold Keyframe', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const list = track === 'reverse' ? (clip.reverseChannelTracks ?? []) : (clip.channelTracks ?? []);
      const nextTracks = list.map((tr) => {
        if (tr.id !== trackId) return tr;
        return {
          ...tr,
          keyframes: tr.keyframes.map((kf) => {
            if (kf.id !== keyframeId) return kf;
            if (hold) return { ...kf, hold: true };
            const { hold: _removed, ...rest } = kf;
            return rest;
          }),
        };
      });
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reverseChannelTracks: nextTracks }
          : { ...entry, channelTracks: nextTracks };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        hold ? 'Enable Hold Keyframe' : 'Disable Hold Keyframe',
      );
    });
  }

  /** Adds a named cue marker pinned to a timestamp on a clip ruler. */
  addMotionMarker(
    rootId: NodeId,
    marker: { readonly timeMs: number; readonly label: string; readonly color?: string },
    clipId?: string,
  ): string | null {
    return this.transact('Add Motion Marker', () => {
      const rootNode = this.doc.nodes[rootId];
      if (rootNode === undefined) return null;
      const timeline = rootNode.motion ?? createDefaultMotionTimeline(this.doc.nodes, rootId);
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const id = createId('mkr');
      const nextMarker = {
        id,
        timeMs: Math.max(0, Math.round(marker.timeMs)),
        label: marker.label.trim() || 'Marker',
        ...(marker.color !== undefined ? { color: marker.color } : {}),
      };
      const nextMarkers = [...(clip.markers ?? []), nextMarker].sort((a, b) => a.timeMs - b.timeMs);
      const nextClips = clips.map((entry) =>
        entry.id === clip.id ? { ...entry, markers: nextMarkers } : entry,
      );
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Add Motion Marker',
      );
      return id;
    });
  }

  /** Updates a marker's timestamp, label, or color. */
  updateMotionMarker(
    rootId: NodeId,
    markerId: string,
    patch: { readonly timeMs?: number; readonly label?: string; readonly color?: string },
    clipId?: string,
  ): void {
    this.transact('Update Motion Marker', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const existing = clip.markers ?? [];
      if (!existing.some((m) => m.id === markerId)) return;
      const nextMarkers = existing
        .map((m) => {
          if (m.id !== markerId) return m;
          const label = patch.label !== undefined ? patch.label.trim() || m.label : m.label;
          const timeMs =
            patch.timeMs !== undefined ? Math.max(0, Math.round(patch.timeMs)) : m.timeMs;
          const color = patch.color !== undefined ? patch.color : m.color;
          return {
            id: m.id,
            timeMs,
            label,
            ...(color !== undefined ? { color } : {}),
          };
        })
        .sort((a, b) => a.timeMs - b.timeMs);
      const nextClips = clips.map((entry) =>
        entry.id === clip.id ? { ...entry, markers: nextMarkers } : entry,
      );
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Update Motion Marker',
      );
    });
  }

  /** Removes a cue marker from a clip ruler. */
  removeMotionMarker(rootId: NodeId, markerId: string, clipId?: string): void {
    this.transact('Delete Motion Marker', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const nextMarkers = (clip.markers ?? []).filter((m) => m.id !== markerId);
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        if (nextMarkers.length === 0) {
          const { markers: _removed, ...rest } = entry;
          return rest;
        }
        return { ...entry, markers: nextMarkers };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Delete Motion Marker',
      );
    });
  }

  /** Removes a single Property-Channel keyframe (and drops the channel track if empty). */
  removeMotionChannelKeyframe(
    rootId: NodeId,
    trackId: string,
    keyframeId: string,
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): void {
    this.transact('Delete Channel Keyframe', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const existingTracks =
        track === 'reverse' ? (clip.reverseChannelTracks ?? []) : (clip.channelTracks ?? []);
      const nextTracks = removeChannelKeyframeFromTracks(existingTracks, trackId, keyframeId);
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reverseChannelTracks: nextTracks }
          : { ...entry, channelTracks: nextTracks };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Delete Channel Keyframe',
      );
    });
  }

  /** Removes a multi-selected batch of keyframes atomically in a single Undo step. */
  removeMotionChannelKeyframes(
    rootId: NodeId,
    items: readonly { readonly trackId: string; readonly keyframeId: string }[],
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): void {
    if (items.length === 0) return;
    this.transact('Delete Channel Keyframes', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const existingTracks =
        track === 'reverse' ? (clip.reverseChannelTracks ?? []) : (clip.channelTracks ?? []);
      const nextTracks = removeChannelKeyframesFromTracks(existingTracks, items);
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reverseChannelTracks: nextTracks }
          : { ...entry, channelTracks: nextTracks };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Delete Channel Keyframes',
      );
    });
  }

  /**
   * Trims flat or single-keyframe channel tracks (whose value never changes across the clip)
   * in a single atomic Undo step — ideal after `Key All Transform`. Returns count removed.
   */
  trimUnusedMotionChannels(
    rootId: NodeId,
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): number {
    let removed = 0;
    this.transact('Trim Unused Channels', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const existingTracks =
        track === 'reverse' ? (clip.reverseChannelTracks ?? []) : (clip.channelTracks ?? []);
      const nextTracks = trimUnusedChannelTracks(existingTracks);
      removed = existingTracks.length - nextTracks.length;
      if (removed <= 0) return;
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reverseChannelTracks: nextTracks }
          : { ...entry, channelTracks: nextTracks };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Trim Unused Channels',
      );
    });
    return removed;
  }

  /** Retimes a multi-selected batch of keyframes (`baseTimes` keyed by `${trackId}::${keyframeId}`) together. */
  shiftMotionChannelKeyframes(
    rootId: NodeId,
    baseTimes: Readonly<Record<string, number>>,
    deltaMs: number,
    clipId?: string,
    track: MotionTrackKind = 'forward',
    snapStep = 10,
  ): void {
    if (Object.keys(baseTimes).length === 0) return;
    this.transact('Retime Channel Keyframes', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const existingTracks =
        track === 'reverse' ? (clip.reverseChannelTracks ?? []) : (clip.channelTracks ?? []);
      const nextTracks = shiftChannelKeyframesInTracks(existingTracks, baseTimes, deltaMs, snapStep);
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reverseChannelTracks: nextTracks }
          : { ...entry, channelTracks: nextTracks };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Retime Channel Keyframes',
      );
    });
  }

  /** Updates timestamp, value, or Graph Editor curve (`easing` / `bezier` / `spring`) on a channel keyframe. */
  updateMotionChannelKeyframe(
    rootId: NodeId,
    trackId: string,
    keyframeId: string,
    patch: {
      readonly timeMs?: number;
      readonly value?: MotionChannelValue;
      readonly easing?: PrototypeEasing;
      readonly bezier?: readonly [number, number, number, number] | null;
      readonly spring?: MotionSpringConfig | null;
    },
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): void {
    this.transact('Update Channel Keyframe', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const existingTracks =
        track === 'reverse' ? (clip.reverseChannelTracks ?? []) : (clip.channelTracks ?? []);
      const nextTracks = updateChannelKeyframeInTracks(existingTracks, trackId, keyframeId, patch);
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reverseChannelTracks: nextTracks }
          : { ...entry, channelTracks: nextTracks };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Update Channel Keyframe',
      );
    });
  }

  /** Mutes or unmutes a single Property-Channel track without deleting its keyframes. */
  toggleMotionChannelMute(
    rootId: NodeId,
    trackId: string,
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): void {
    this.transact('Toggle Channel Mute', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const existingTracks =
        track === 'reverse' ? (clip.reverseChannelTracks ?? []) : (clip.channelTracks ?? []);
      const nextTracks = existingTracks.map((t) =>
        t.id === trackId ? { ...t, muted: !(t.muted === true) } : t,
      );
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reverseChannelTracks: nextTracks }
          : { ...entry, channelTracks: nextTracks };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Toggle Channel Mute',
      );
    });
  }

  /** Removes an entire Property-Channel track cleanly in one undo step. */
  removeMotionChannelTrack(
    rootId: NodeId,
    trackId: string,
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): void {
    this.transact('Delete Channel Track', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const existingTracks =
        track === 'reverse' ? (clip.reverseChannelTracks ?? []) : (clip.channelTracks ?? []);
      const nextTracks = existingTracks.filter((t) => t.id !== trackId);
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reverseChannelTracks: nextTracks }
          : { ...entry, channelTracks: nextTracks };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Delete Channel Track',
      );
    });
  }

  /** Clears all Property-Channel tracks, preset blocks, and orphaned layer bar belonging to `targetNodeId` in the active clip. */
  clearNodeMotionChannels(
    rootId: NodeId,
    targetNodeId: NodeId,
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): void {
    this.transact('Clear Layer Animation', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const existingTracks =
        track === 'reverse' ? (clip.reverseChannelTracks ?? []) : (clip.channelTracks ?? []);
      const existingBlocks =
        track === 'reverse' ? (clip.reversePresetBlocks ?? []) : (clip.presetBlocks ?? []);
      const nextTracks = existingTracks.filter((t) => t.nodeId !== targetNodeId);
      const nextBlocks = existingBlocks.filter((b) => b.nodeId !== targetNodeId);
      const otherTracks =
        track === 'reverse' ? (clip.channelTracks ?? []) : (clip.reverseChannelTracks ?? []);
      const otherBlocks =
        track === 'reverse' ? (clip.presetBlocks ?? []) : (clip.reversePresetBlocks ?? []);
      const hasAnimationOnOtherTrack =
        otherTracks.some((t) => t.nodeId === targetNodeId) ||
        otherBlocks.some((b) => b.nodeId === targetNodeId);

      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        let nextLayerBars = entry.layerBars;
        if (
          !hasAnimationOnOtherTrack &&
          entry.layerBars !== undefined &&
          entry.layerBars[targetNodeId] !== undefined
        ) {
          const { [targetNodeId]: _droppedBar, ...restBars } = entry.layerBars;
          nextLayerBars = Object.keys(restBars).length > 0 ? restBars : undefined;
        }
        const { layerBars: _prevBars, ...entryWithoutBars } = entry;
        return track === 'reverse'
          ? {
              ...entryWithoutBars,
              reverseChannelTracks: nextTracks,
              ...(entry.reversePresetBlocks !== undefined ? { reversePresetBlocks: nextBlocks } : {}),
              ...(nextLayerBars !== undefined ? { layerBars: nextLayerBars } : {}),
            }
          : {
              ...entryWithoutBars,
              channelTracks: nextTracks,
              ...(entry.presetBlocks !== undefined ? { presetBlocks: nextBlocks } : {}),
              ...(nextLayerBars !== undefined ? { layerBars: nextLayerBars } : {}),
            };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Clear Layer Animation',
      );
    });
  }

  /** Inserts or replaces a DaVinci Resolve-style `MotionPresetBlock` on `rootId`'s active clip. */
  upsertMotionPresetBlock(
    rootId: NodeId,
    block: MotionPresetBlock,
    clipId?: string,
    track: MotionTrackKind = 'forward',
    options?: { readonly extendClipDuration?: boolean },
  ): void {
    this.transact('Add Preset Clip', () => {
      const rootNode = this.doc.nodes[rootId];
      if (rootNode === undefined) return;
      const timeline = rootNode.motion ?? createChannelMotionTimeline();
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const existing =
        track === 'reverse' ? (clip.reversePresetBlocks ?? []) : (clip.presetBlocks ?? []);
      const startMs = Math.max(0, Math.min(9_900, Math.round(block.startMs)));
      const endMs = Math.max(startMs + 50, Math.min(10_000, Math.round(block.endMs)));
      const cleanBlock: MotionPresetBlock = { ...block, startMs, endMs };
      const existsIdx = existing.findIndex((b) => b.id === cleanBlock.id);
      const nextBlocks =
        existsIdx >= 0
          ? existing.map((b, i) => (i === existsIdx ? cleanBlock : b))
          : [...existing, cleanBlock];
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        const currentTrackDur = clipDurationMs(entry, track);
        const shouldExtend = options?.extendClipDuration === true && endMs > currentTrackDur;
        let nextLayerBars = entry.layerBars;
        const existingBar = entry.layerBars?.[cleanBlock.nodeId];
        if (
          track === 'forward' &&
          existingBar !== undefined &&
          (existingBar.outMs < endMs || existingBar.inMs > startMs)
        ) {
          nextLayerBars = {
            ...entry.layerBars,
            [cleanBlock.nodeId]: {
              ...existingBar,
              inMs: Math.min(existingBar.inMs, startMs),
              outMs: Math.max(existingBar.outMs, endMs),
            },
          };
        }
        const nextRevDur =
          track === 'reverse'
            ? Math.max(entry.reverseDurationMs ?? currentTrackDur, shouldExtend ? endMs : currentTrackDur)
            : entry.reverseDurationMs;
        return {
          ...entry,
          ...(track === 'forward' && shouldExtend ? { durationMs: endMs } : {}),
          ...(track === 'reverse' && nextRevDur !== undefined ? { reverseDurationMs: nextRevDur } : {}),
          ...(nextLayerBars !== undefined ? { layerBars: nextLayerBars } : {}),
          ...(track === 'reverse'
            ? { reversePresetBlocks: nextBlocks }
            : { presetBlocks: nextBlocks }),
        };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Add Preset Clip',
      );
    });
  }

  /** Updates span (`startMs`/`endMs`), curve (`easing`/`bezier`/`spring`), `params`, or `muted` on a `MotionPresetBlock`. */
  updateMotionPresetBlock(
    rootId: NodeId,
    blockId: string,
    patch: {
      readonly startMs?: number;
      readonly endMs?: number;
      readonly easing?: PrototypeEasing;
      readonly bezier?: readonly [number, number, number, number] | null;
      readonly spring?: MotionSpringConfig | null;
      readonly muted?: boolean;
      readonly params?: MotionPresetBlock['params'] | null;
    },
    clipId?: string,
    track: MotionTrackKind = 'forward',
    options?: { readonly extendClipDuration?: boolean },
  ): void {
    this.transact('Update Preset Clip', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const existing =
        track === 'reverse' ? (clip.reversePresetBlocks ?? []) : (clip.presetBlocks ?? []);
      let maxEnd = 0;
      let changed = false;
      const nextBlocks = existing.map((b) => {
        if (b.id !== blockId) return b;
        changed = true;
        const nextStart =
          patch.startMs !== undefined
            ? Math.max(0, Math.min(9_900, Math.round(patch.startMs)))
            : b.startMs;
        const nextEnd =
          patch.endMs !== undefined
            ? Math.max(nextStart + 50, Math.min(10_000, Math.round(patch.endMs)))
            : Math.max(nextStart + 50, b.endMs);
        maxEnd = Math.max(maxEnd, nextEnd);
        const {
          bezier: prevBezier,
          spring: prevSpring,
          muted: prevMuted,
          params: prevParams,
          ...rest
        } = b;
        const nextBezier =
          patch.bezier === null
            ? undefined
            : patch.bezier !== undefined
              ? patch.bezier
              : prevBezier;
        const nextSpring =
          patch.spring === null
            ? undefined
            : patch.spring !== undefined
              ? patch.spring
              : prevSpring;
        const nextMuted = patch.muted !== undefined ? patch.muted : prevMuted;
        let nextParams = prevParams;
        if (patch.params === null) {
          nextParams = undefined;
        } else if (patch.params !== undefined) {
          const merged = { ...(prevParams ?? {}), ...patch.params };
          const cleaned: Record<string, string | number> = {};
          for (const [k, v] of Object.entries(merged)) {
            if (v !== undefined) cleaned[k] = v;
          }
          nextParams =
            Object.keys(cleaned).length > 0 ? (cleaned as MotionPresetBlock['params']) : undefined;
        }
        return {
          ...rest,
          startMs: nextStart,
          endMs: nextEnd,
          easing: patch.easing ?? b.easing,
          ...(nextBezier !== undefined ? { bezier: nextBezier } : {}),
          ...(nextSpring !== undefined ? { spring: nextSpring } : {}),
          ...(nextMuted === true ? { muted: true } : {}),
          ...(nextParams !== undefined ? { params: nextParams } : {}),
        };
      });
      if (!changed) return;
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        const shouldExtend =
          options?.extendClipDuration === true && maxEnd > clipDurationMs(entry, track);
        return {
          ...entry,
          ...(track === 'forward' && shouldExtend ? { durationMs: maxEnd } : {}),
          ...(track === 'reverse' && shouldExtend ? { reverseDurationMs: maxEnd } : {}),
          ...(track === 'reverse'
            ? { reversePresetBlocks: nextBlocks }
            : { presetBlocks: nextBlocks }),
        };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Update Preset Clip',
      );
    });
  }

  /** Removes a `MotionPresetBlock` from `rootId`'s active clip. */
  removeMotionPresetBlock(
    rootId: NodeId,
    blockId: string,
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): void {
    this.transact('Delete Preset Clip', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const existing =
        track === 'reverse' ? (clip.reversePresetBlocks ?? []) : (clip.presetBlocks ?? []);
      const nextBlocks = existing.filter((b) => b.id !== blockId);
      if (nextBlocks.length === existing.length) return;
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reversePresetBlocks: nextBlocks }
          : { ...entry, presetBlocks: nextBlocks };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Delete Preset Clip',
      );
    });
  }

  /**
   * Atomically converts ("Bakes") a DaVinci `MotionPresetBlock` into editable raw property
   * channel keyframes preserving its exact sculpted Bezier/Spring curve in 1 Undo step.
   */
  bakeMotionPresetBlock(
    rootId: NodeId,
    blockId: string,
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): boolean {
    let baked = false;
    this.transact('Bake Preset to Keys', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clip = getMotionClip(timeline, clipId);
      const existing =
        track === 'reverse' ? (clip.reversePresetBlocks ?? []) : (clip.presetBlocks ?? []);
      const block = existing.find((b) => b.id === blockId);
      if (block === undefined) return;
      const baseNode = this.doc.nodes[block.nodeId];
      if (baseNode === undefined) return;

      const specs = buildPresetBlockKeyframes(block, baseNode, clip.trigger);
      this.removeMotionPresetBlock(rootId, blockId, clip.id, track);
      for (const spec of specs) {
        this.upsertMotionChannelKeyframe(
          rootId,
          {
            targetNodeId: block.nodeId,
            channel: spec.channel,
            timeMs: spec.timeMs,
            value: spec.value,
            ...(spec.seedBaseValue !== undefined ? { seedBaseValue: spec.seedBaseValue } : {}),
            ...(spec.easing !== undefined ? { easing: spec.easing } : {}),
            ...(spec.bezier !== undefined ? { bezier: spec.bezier } : {}),
            ...(spec.spring !== undefined ? { spring: spec.spring } : {}),
          },
          clip.id,
          track,
        );
      }
      baked = true;
    });
    return baked;
  }

  /** Shifts all keyframes in a channel track by `deltaMs` (clamped to >= 0ms), used when dragging a span bar. */
  shiftMotionChannelTrack(
    rootId: NodeId,
    trackId: string,
    baseTimes: Readonly<Record<string, number>>,
    deltaMs: number,
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): void {
    this.transact('Retime Channel Track', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const existingTracks =
        track === 'reverse' ? (clip.reverseChannelTracks ?? []) : (clip.channelTracks ?? []);
      const nextTracks = existingTracks.map((tr) => {
        if (tr.id !== trackId) return tr;
        const minBase = tr.keyframes.reduce(
          (min, kf) => Math.min(min, baseTimes[kf.id] ?? kf.timeMs),
          Infinity,
        );
        const clampedDelta = Math.max(-minBase, Math.round(deltaMs / 10) * 10);
        const nextKfs = tr.keyframes
          .map((kf) => ({
            ...kf,
            timeMs: Math.max(0, Math.round((baseTimes[kf.id] ?? kf.timeMs) + clampedDelta)),
          }))
          .sort((a, b) => a.timeMs - b.timeMs);
        return { ...tr, keyframes: nextKfs };
      });
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reverseChannelTracks: nextTracks }
          : { ...entry, channelTracks: nextTracks };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Retime Channel Track',
      );
    });
  }

  /**
   * Updates or initializes an After Effects `MotionLayerBar` (`inMs`, `outMs`, `colorTag`,
   * `hidden`, `solo`, `locked`) for `layerId` inside `clipId` in 1 atomic Undo step.
   */
  setMotionLayerBar(
    rootId: NodeId,
    layerId: NodeId,
    patch: Partial<MotionLayerBar>,
    clipId?: string,
  ): void {
    this.transact('Update Layer Timing Bar', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const layerNode = this.doc.nodes[layerId];
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const dur = clipDurationMs(clip, 'forward');
      const current = resolveEffectiveLayerBar(
        clip,
        layerId,
        layerNode?.type ?? 'rect',
        dur,
      );
      const nextIn = Math.max(0, Math.round(patch.inMs ?? current.inMs));
      const nextOut = Math.max(nextIn + 10, Math.round(patch.outMs ?? current.outMs));
      const nextBar: MotionLayerBar = {
        inMs: nextIn,
        outMs: nextOut,
        colorTag: patch.colorTag ?? current.colorTag,
        ...(patch.hidden !== undefined
          ? patch.hidden
            ? { hidden: true }
            : {}
          : current.hidden
            ? { hidden: true }
            : {}),
        ...(patch.solo !== undefined
          ? patch.solo
            ? { solo: true }
            : {}
          : current.solo
            ? { solo: true }
            : {}),
        ...(patch.locked !== undefined
          ? patch.locked
            ? { locked: true }
            : {}
          : current.locked
            ? { locked: true }
            : {}),
        ...(patch.anchorPoint !== undefined
          ? { anchorPoint: patch.anchorPoint }
          : current.anchorPoint !== undefined
            ? { anchorPoint: current.anchorPoint }
            : {}),
        ...(patch.autoOrient !== undefined
          ? patch.autoOrient
            ? { autoOrient: true }
            : {}
          : current.autoOrient
            ? { autoOrient: true }
            : {}),
      };
      const nextLayerBars: Record<NodeId, MotionLayerBar> = {
        ...(clip.layerBars ?? {}),
        [layerId]: nextBar,
      };
      const nextDuration = Math.max(clip.durationMs ?? dur, nextOut);
      const nextClips = clips.map((entry) =>
        entry.id === clip.id
          ? { ...entry, layerBars: nextLayerBars, durationMs: nextDuration }
          : entry,
      );
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Update Layer Timing Bar',
      );
    });
  }

  /**
   * Atomically shifts an entire layer in time (its `layerBar` `[inMs, outMs]`, ALL channel
   * keyframes across all animated properties, and ALL DaVinci `presetBlocks` on that layer)
   * by the same clamped `deltaMs` in 1 Undo step — identical to sliding an After Effects layer bar.
   */
  shiftMotionLayerInTime(
    rootId: NodeId,
    layerId: NodeId,
    deltaMs: number,
    clipId?: string,
    track: MotionTrackKind = 'forward',
    base?: {
      readonly inMs: number;
      readonly outMs: number;
      readonly keyframeTimes: Readonly<Record<string, number>>;
      readonly presetRanges: Readonly<Record<string, { readonly startMs: number; readonly endMs: number }>>;
    },
  ): void {
    this.transact('Slide Layer in Time', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const layerNode = this.doc.nodes[layerId];
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const dur = clipDurationMs(clip, track);
      const curBar = resolveEffectiveLayerBar(clip, layerId, layerNode?.type ?? 'rect', dur);
      const baseIn = base?.inMs ?? curBar.inMs;
      const baseOut = base?.outMs ?? curBar.outMs;

      const tracks =
        track === 'reverse' ? (clip.reverseChannelTracks ?? []) : (clip.channelTracks ?? []);
      const blocks =
        track === 'reverse' ? (clip.reversePresetBlocks ?? []) : (clip.presetBlocks ?? []);

      // Clamp delta so neither the layer bar nor any keyframe/preset block falls below 0ms.
      let minAnchor = baseIn;
      for (const tr of tracks) {
        if (tr.nodeId !== layerId) continue;
        for (const kf of tr.keyframes) {
          const t = base?.keyframeTimes[kf.id] ?? kf.timeMs;
          if (t < minAnchor) minAnchor = t;
        }
      }
      for (const blk of blocks) {
        if (blk.nodeId !== layerId) continue;
        const t = base?.presetRanges[blk.id]?.startMs ?? blk.startMs;
        if (t < minAnchor) minAnchor = t;
      }
      const clampedDelta = Math.max(-minAnchor, Math.round(deltaMs / 10) * 10);

      let maxEnd = baseOut + clampedDelta;
      const nextTracks = tracks.map((tr) => {
        if (tr.nodeId !== layerId) return tr;
        const nextKfs = tr.keyframes
          .map((kf) => {
            const nextT = Math.max(0, Math.round((base?.keyframeTimes[kf.id] ?? kf.timeMs) + clampedDelta));
            if (nextT > maxEnd) maxEnd = nextT;
            return { ...kf, timeMs: nextT };
          })
          .sort((a, b) => a.timeMs - b.timeMs);
        return { ...tr, keyframes: nextKfs };
      });
      const nextBlocks = blocks.map((blk) => {
        if (blk.nodeId !== layerId) return blk;
        const ref = base?.presetRanges[blk.id] ?? { startMs: blk.startMs, endMs: blk.endMs };
        const span = Math.max(20, ref.endMs - ref.startMs);
        const nextStart = Math.max(0, Math.round(ref.startMs + clampedDelta));
        const nextEnd = nextStart + span;
        if (nextEnd > maxEnd) maxEnd = nextEnd;
        return { ...blk, startMs: nextStart, endMs: nextEnd };
      });

      const nextBar: MotionLayerBar = {
        inMs: Math.max(0, Math.round(baseIn + clampedDelta)),
        outMs: Math.max(10, Math.round(baseOut + clampedDelta)),
        colorTag: curBar.colorTag,
        ...(curBar.hidden ? { hidden: true } : {}),
        ...(curBar.solo ? { solo: true } : {}),
        ...(curBar.locked ? { locked: true } : {}),
      };
      const nextLayerBars: Record<NodeId, MotionLayerBar> = {
        ...(clip.layerBars ?? {}),
        [layerId]: nextBar,
      };
      const nextDuration = Math.max(clip.durationMs ?? dur, maxEnd);
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return {
          ...entry,
          durationMs: nextDuration,
          layerBars: nextLayerBars,
          ...(track === 'reverse'
            ? { reverseChannelTracks: nextTracks, reversePresetBlocks: nextBlocks }
            : { channelTracks: nextTracks, presetBlocks: nextBlocks }),
        };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Slide Layer in Time',
      );
    });
  }

  /** Sets or clears the After Effects Work Area (`[startMs, endMs]`) on `clipId`. */
  setMotionClipWorkArea(
    rootId: NodeId,
    workArea: MotionWorkArea | null,
    clipId?: string,
  ): void {
    this.transact('Update Work Area', () => {
      const rootNode = this.doc.nodes[rootId];
      const timeline = rootNode?.motion;
      if (rootNode === undefined || timeline === undefined) return;
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        if (workArea === null) {
          const { workArea: _drop, ...rest } = entry;
          return rest;
        }
        const startMs = Math.max(0, Math.round(workArea.startMs));
        const endMs = Math.max(startMs + 20, Math.round(workArea.endMs));
        return { ...entry, workArea: { startMs, endMs } };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Update Work Area',
      );
    });
  }

  /**
   * One-click After Effects Easy Ease (`F9`), Easy Ease In (`Shift+F9`), or Easy Ease Out
   * (`Ctrl+Shift+F9`) applied atomically to a batch of keyframes.
   */
  applyEasyEaseToMotionKeyframes(
    rootId: NodeId,
    targets: readonly { readonly trackId: string; readonly keyframeId: string }[],
    mode: 'easy-ease' | 'ease-in' | 'ease-out' = 'easy-ease',
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): void {
    if (targets.length === 0) return;
    const bezier: readonly [number, number, number, number] =
      mode === 'ease-in'
        ? [0.42, 0, 1, 1]
        : mode === 'ease-out'
          ? [0, 0, 0.58, 1]
          : [0.33, 0, 0.67, 1];
    const easing: PrototypeEasing =
      mode === 'ease-in' ? 'ease-in' : mode === 'ease-out' ? 'ease-out' : 'ease-in-out';
    this.transact('Apply Easy Ease', () => {
      for (const t of targets) {
        this.updateMotionChannelKeyframe(
          rootId,
          t.trackId,
          t.keyframeId,
          { easing, bezier, spring: null },
          clipId,
          track,
        );
      }
    });
  }

  /**
   * Pastes a batch of copied channel keyframes aligned relative to `targetTimeMs` in 1 Undo step.
   */
  pasteMotionChannelKeyframes(
    rootId: NodeId,
    entries: readonly {
      readonly nodeId: NodeId;
      readonly channel: MotionPropertyChannel;
      readonly offsetMs: number;
      readonly value: MotionChannelValue;
      readonly easing: PrototypeEasing;
      readonly bezier?: readonly [number, number, number, number] | undefined;
      readonly spring?: MotionSpringConfig | undefined;
    }[],
    targetTimeMs: number,
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): void {
    if (entries.length === 0) return;
    this.transact('Paste Keyframes', () => {
      for (const item of entries) {
        this.upsertMotionChannelKeyframe(
          rootId,
          {
            targetNodeId: item.nodeId,
            channel: item.channel,
            timeMs: Math.max(0, Math.round(targetTimeMs + item.offsetMs)),
            value: item.value,
            easing: item.easing,
            ...(item.bezier !== undefined ? { bezier: item.bezier } : {}),
            ...(item.spring !== undefined ? { spring: item.spring } : {}),
          },
          clipId,
          track,
        );
      }
    });
  }

  /** Records a batch of Auto-Key diffs atomically into `rootId`'s active clip at `timeMs`. */
  recordAutoKeyChannelDiffs(
    rootId: NodeId,
    diffs: readonly ChannelDiffEntry[],
    timeMs: number,
    clipId?: string,
    track: MotionTrackKind = 'forward',
  ): void {
    if (diffs.length === 0) return;
    this.transact('Auto-Key Record', () => {
      const rootNode = this.doc.nodes[rootId];
      if (rootNode === undefined) return;
      const timeline = rootNode.motion ?? createDefaultMotionTimeline(this.doc.nodes, rootId);
      const clips = getMotionClips(timeline);
      const clip = getMotionClip(timeline, clipId);
      let workingTracks: readonly MotionChannelTrack[] =
        track === 'reverse' ? (clip.reverseChannelTracks ?? []) : (clip.channelTracks ?? []);
      // Capture each layer's latest existing keyframe time BEFORE inserting new channels, so
      // editing a brand-new property mid-clip (e.g. morphing a circle into a droplet at 220ms
      // while Position X already ends at 300ms) automatically returns cleanly to its base shape at 300ms!
      const latestExistingByNode = new Map<NodeId, number>();
      for (const tr of workingTracks) {
        for (const kf of tr.keyframes) {
          const prev = latestExistingByNode.get(tr.nodeId) ?? -1;
          if (kf.timeMs > prev) latestExistingByNode.set(tr.nodeId, kf.timeMs);
        }
      }
      const revClipDurMs = track === 'reverse' ? clipDurationMs(clip, 'reverse') : 0;
      for (const diff of diffs) {
        const latestForNode = latestExistingByNode.get(diff.nodeId) ?? -1;
        const seedReturnTimeMs =
          timeMs > 0 && latestForNode > timeMs + 5
            ? latestForNode
            : track === 'reverse' && timeMs <= 0
              ? Math.max(50, latestForNode > 5 ? latestForNode : revClipDurMs)
              : undefined;
        workingTracks = upsertChannelKeyframeInTracks(workingTracks, {
          nodeId: diff.nodeId,
          channel: diff.channel,
          timeMs,
          value: diff.afterValue,
          seedBaseValue: diff.beforeValue,
          ...(seedReturnTimeMs !== undefined ? { seedReturnTimeMs } : {}),
        }).tracks;
      }
      const nextClips = clips.map((entry) => {
        if (entry.id !== clip.id) return entry;
        return track === 'reverse'
          ? { ...entry, reverseChannelTracks: workingTracks }
          : { ...entry, channelTracks: workingTracks };
      });
      this.update(
        rootId,
        { motion: normalizeMotionTimeline(nextClips) } as NodePatch,
        'Auto-Key Record',
      );
    });
  }

  // ------------------------------------------------------------ v47 library

  /**
   * Adds imported files to the document-level asset library (the Assets
   * panel). Entries are deduplicated by their content address — importing
   * the same file twice yields one entry. Library changes are deliberately
   * OUTSIDE undo history (placing a canvas node must not undo the import
   * that filled the panel); they do mark the document dirty so save and
   * autosave pick them up. Returns the entries that were actually added.
   */
  addToLibrary(
    entries: readonly LibraryEntry[],
    label = 'Add to assets',
  ): readonly LibraryEntry[] {
    if (entries.length === 0) return [];
    const known = this.libraryAssetIds(this.doc);
    const fresh: LibraryEntry[] = [];
    for (const entry of entries) {
      if (known.has(entry.assetId)) continue;
      known.add(entry.assetId);
      fresh.push(entry);
    }
    if (fresh.length === 0) return [];
    const previous = this.doc;
    this.doc = this.snapshot({ ...this.doc, library: [...previous.library, ...fresh] });
    this.syncLibraryRetention(previous, this.doc);
    this.revision += 1;
    this.emitter.emit({ label, document: this.doc, affected: [] });
    return fresh;
  }

  /**
   * Removes entries by asset id (unknown ids are ignored). Bytes whose last
   * reference just disappeared are freed by the AssetStore's normal
   * retention accounting. Returns the removed entries.
   */
  removeFromLibrary(assetIds: readonly string[], label = 'Remove from assets'): readonly LibraryEntry[] {
    if (assetIds.length === 0) return [];
    const remove = new Set(assetIds);
    const kept: LibraryEntry[] = [];
    const removed: LibraryEntry[] = [];
    for (const entry of this.doc.library) {
      (remove.has(entry.assetId) ? removed : kept).push(entry);
    }
    if (removed.length === 0) return [];
    const previous = this.doc;
    this.doc = this.snapshot({ ...this.doc, library: kept });
    this.syncLibraryRetention(previous, this.doc);
    this.revision += 1;
    this.emitter.emit({ label, document: this.doc, affected: [] });
    return removed;
  }

  /**
   * v50: renames one library entry (the Assets panel's Rename command). Like
   * add/remove it stays outside undo history — the name is panel bookkeeping,
   * not an edit gesture — while still marking the document dirty so container
   * saves pick the new name up. Returns false when nothing changed.
   */
  renameLibraryEntry(assetId: string, name: string, label = 'Rename asset'): boolean {
    const trimmed = name.trim();
    if (trimmed.length === 0) return false;
    const index = this.doc.library.findIndex((entry) => entry.assetId === assetId);
    if (index < 0) return false;
    const current = this.doc.library[index]!;
    if (current.name === trimmed) return false;
    const library = this.doc.library.slice();
    library[index] = { ...current, name: trimmed };
    const previous = this.doc;
    this.doc = this.snapshot({ ...this.doc, library });
    this.syncLibraryRetention(previous, this.doc);
    this.revision += 1;
    this.emitter.emit({ label, document: this.doc, affected: [] });
    return true;
  }

  replaceDocument(doc: DesignDocument, resetHistory = true): void {
    // A load must never race an open gesture/editor transaction: the stale
    // pending delta still holds OLD-document snapshots, so committing it
    // after the swap would push a cross-document entry whose undo injects
    // dead nodes — and until then every undo stays queued forever. Roll the
    // open transaction back (restoring the old document) before replacing.
    while (this.depth > 0) this.cancelTransaction();
    // Advance the id counter past every stored id so nodes created after a load
    // can never collide with nodes that came from disk.
    reserveDocumentIds(doc);
    const previous = this.doc;
    this.revision += 1;
    this.doc = this.snapshot({
      ...doc,
      components: doc.components ?? {},
      variables: doc.variables ?? {},
      flows: doc.flows ?? {},
    });
    // v47: library entries whose bytes did not survive the round trip (a
    // legacy JSON save carries entry metadata but no byte payload) are dead
    // weight — the panel cannot render them and a container save would fail
    // their manifest check. Prune before retention so ghosts neither retain
    // nor leak into the fresh savepoint.
    if (this.doc.library.length > 0) {
      const kept = this.doc.library.filter((entry) => this.assets.has(entry.assetId));
      if (kept.length !== this.doc.library.length) {
        this.doc = this.snapshot({ ...this.doc, library: kept });
      }
    }
    this.rebuildInstanceIndex();
    this.syncDocumentAssetRetention(previous, this.doc);
    this.syncLibraryRetention(previous, this.doc);
    this.assetDiagnostics.clear();
    this.storageKind = 'memory';
    this.queuedHistoryAction = null;
    // Older documents may carry factory placeholder boxes on their groups.
    // Heal them once at load, before the clean savepoint is taken, so the
    // rotate pivot, Inspector and cross-frame moves are correct immediately.
    const loadedGroups = Object.values(this.doc.nodes)
      .filter((node) => node.type === 'group')
      .map((node) => node.id)
      .sort((a, b) => this.groupDepth(b) - this.groupDepth(a));
    this.applyGroupBoundsSync(loadedGroups);
    const loadedAutoFrames = Object.values(this.doc.nodes)
      .filter((node) => isAutoLayoutFrame(node))
      .map((node) => ({ id: node.id, parentId: node.parent }));
    if (loadedAutoFrames.length > 0) {
      this.syncAutoLayoutForSeeds(loadedAutoFrames, 'Load auto layout');
    }
    if (resetHistory) {
      this.history.clear();
      this.historyEmitter.emit();
    }
    // Loading establishes a new clean savepoint. The explicit serialization
    // remains a validation step, but is never part of the render-time getter.
    this.serialize();
    this.savedRevision = this.revision;
    this._structureVersion += 1;
    this.emitter.emit({ label: 'Load document', document: this.doc, affected: Object.keys(doc.nodes) });
  }

  /** Serialises the current document using the versioned Studio file format. */
  serialize(): string {
    return saveDocument(this.doc);
  }

  /** Marks the current snapshot as saved after a successful external write. */
  markSaved(): void {
    this.serialize();
    this.savedRevision = this.revision;
  }

  /** Loads a versioned or legacy JSON file and clears history by default. */
  loadSerialized(serialized: string, resetHistory = true): DesignDocument {
    const document = loadDocument(serialized);
    this.replaceDocument(document, resetHistory);
    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized) as unknown;
    } catch {
      parsed = undefined;
    }
    this.storageKind =
      typeof parsed === 'object' && parsed !== null && (parsed as { format?: unknown }).format === DOCUMENT_FORMAT
        ? 'studio-json'
        : 'legacy-json';
    return this.doc;
  }

  /** Loads JSON and then hydrates legacy data URLs into the runtime AssetStore. */
  async loadSerializedAndHydrate(
    serialized: string,
    resetHistory = true,
  ): Promise<AssetHydrationReport> {
    this.loadSerialized(serialized, resetHistory);
    return this.hydrateAssets();
  }

  /**
   * Registers legacy data URLs without putting their bytes into document
   * history. Successful hydration removes the legacy source from the live node;
   * malformed sources remain available for diagnostics and compatibility.
   */
  async hydrateAssets(): Promise<AssetHydrationReport> {
    const candidates = Object.values(this.doc.nodes).filter(
      (node): node is Extract<SceneNode, { type: 'image' }> =>
        node.type === 'image' &&
        node.src !== undefined &&
        node.src.startsWith('data:'),
    );
    const hydrated: NodeId[] = [];
    const failures: AssetHydrationFailure[] = [];
    const updates = new Map<NodeId, SceneNode>();
    const pendingAssets: string[] = [];

    await Promise.all(
      candidates.map(async (node) => {
        try {
          const source = dataUrlToBlob(node.src as string);
          const metadata = await this.assets.register(source, {
            mime: dataUrlMime(node.src as string),
            width: node.size.width,
            height: node.size.height,
          });
          this.assets.retain(metadata.assetId, 'pending-save');
          pendingAssets.push(metadata.assetId);
          if (node.assetId !== undefined && node.assetId !== metadata.assetId) {
            throw new Error(`content identity ${metadata.assetId} does not match ${node.assetId}`);
          }
          const { src: _legacySource, ...withoutLegacySource } = node;
          updates.set(node.id, {
            ...withoutLegacySource,
            assetId: metadata.assetId,
            assetMetadata: {
              mime: metadata.mime,
              byteLength: metadata.byteLength,
              width: metadata.width || node.size.width,
              height: metadata.height || node.size.height,
            },
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : 'asset hydration failed';
          this.assetDiagnostics.set(node.id, message);
          failures.push({ nodeId: node.id, message });
        }
      }),
    );

    try {
      // Hydration is an atomic document transition: if one legacy image cannot
      // be registered, every node keeps its legacy fallback and the caller can
      // surface one actionable diagnostic instead of a partially migrated file.
      if (failures.length === 0 && updates.size > 0) {
        const previous = this.doc;
        const previousNodes = previous.nodes;
        const nodes = { ...this.doc.nodes };
        for (const [id, node] of updates) {
          nodes[id] = node;
          this.assetDiagnostics.delete(id);
        }
        this.doc = this.snapshot({ ...this.doc, nodes }, new Set(updates.keys()));
        this.syncWriteAssetRetention(updates, previousNodes);
        this.indexInstanceDelta(updates, previousNodes);
        for (const candidate of candidates) {
          if (updates.has(candidate.id)) hydrated.push(candidate.id);
        }
        this.emitter.emit({ label: 'Hydrate image assets', document: this.doc, affected: [...updates.keys()] });
      }
      return { hydrated, failures };
    } finally {
      for (const assetId of pendingAssets) this.assets.release(assetId, 'pending-save');
    }
  }

  /** Every asset id the document can lose bytes without: nodes + library. */
  private retainedDocumentAssetIds(): string[] {
    const ids = [...this.assetCounts(this.doc).keys(), ...this.libraryAssetIds(this.doc)];
    return ids.filter((assetId, index, all) => all.indexOf(assetId) === index);
  }

  /** Serialises a legacy JSON save without mutating this document or its path. */
  async serializeLegacy(): Promise<string> {
    const pending = this.retainedDocumentAssetIds().filter((assetId) => this.assets.has(assetId));
    for (const assetId of pending) this.assets.retain(assetId, 'pending-save');
    try {
      return await saveLegacyDocument(this.doc, this.assets);
    } finally {
      for (const assetId of pending) this.assets.release(assetId, 'pending-save');
    }
  }

  /** Chooses the non-destructive payload for the document's current backing kind. */
  async serializeForSave(): Promise<DocumentSavePayload> {
    return this.storageKind === 'legacy-json' || this.storageKind === 'studio-json' || this.storageKind === 'memory'
      ? this.storageKind === 'legacy-json'
        ? this.serializeLegacy()
        : this.serialize()
      : this.serializeContainer();
  }

  /** Builds a ZIP-based `.studio` Save As/update payload from AssetStore bytes. */
  async serializeContainer(trace?: SaveTrace): Promise<Blob> {
    return (await this.serializeContainerWrite(trace)).toBlob();
  }

  /**
   * v49: the Save payload as ordered ZIP segments. The browser Save path
   * streams these straight into the FileSystemWritableFileStream (no archive
   * assembly copy in the JS heap); every other consumer takes `toBlob()`.
   */
  async serializeContainerWrite(trace?: SaveTrace): Promise<StudioContainerWrite> {
    const hydration = await this.hydrateAssets();
    if (hydration.failures.length > 0) {
      throw new Error(`Cannot save container: ${hydration.failures[0]?.message ?? 'asset hydration failed'}`);
    }
    const pending = this.retainedDocumentAssetIds().filter((assetId) => this.assets.has(assetId));
    for (const assetId of pending) this.assets.retain(assetId, 'pending-save');
    try {
      return await buildStudioContainerWrite(this.doc, this.assets, trace);
    } finally {
      for (const assetId of pending) this.assets.release(assetId, 'pending-save');
    }
  }

  /** Call only after the shell has atomically committed a successful container write. */
  markContainerSaved(): void {
    this.storageKind = 'studio-container';
    this.savedRevision = this.revision;
  }

  /** Opens a ZIP-based `.studio` container and registers its asset bytes. */
  async loadContainer(input: Blob | ArrayBuffer | Uint8Array, resetHistory = true): Promise<DesignDocument> {
    const opened = await openStudioContainer(input, this.assets);
    this.replaceDocument(opened.document, resetHistory);
    this.storageKind = 'studio-container';
    // v50: the Blob reader reconstructs the on-disk layout so the shell can
    // prime the incremental-save machinery — the FIRST save after an Open
    // can then be tail-only instead of a full rewrite.
    this.lastContainerLayout = opened.layout;
    return this.doc;
  }

  /**
   * v51.6: ranged open — the byte-window counterpart of `loadContainer` for
   * the native path. Identical outputs (document, deferred asset entries,
   * on-disk layout for tail-only saves) with only the directory + JSON
   * entries crossing the bridge; asset payloads hydrate from byte ranges.
   */
  async loadContainerRanged(
    reader: ContainerByteReader,
    resetHistory = true,
    options?: RangedOpenOptions,
  ): Promise<DesignDocument> {
    const opened = await openStudioContainerRanged(reader, this.assets, options);
    this.replaceDocument(opened.document, resetHistory);
    this.storageKind = 'studio-container';
    this.lastContainerLayout = opened.layout;
    return this.doc;
  }

  /**
   * v50: the on-disk layout of the container `loadContainer` opened most
   * recently, when it could be reconstructed (Blob reads only). The shell
   * pairs this with the file handle to enable tail-only saves.
   */
  get openedContainerLayout(): StudioContainerLayout | null {
    return this.lastContainerLayout;
  }

  // ----------------------------------------------------------- time travel

  /**
   * UI-facing undo: if a pointer/editor transaction is still open, remember
   * the request and apply it immediately after that transaction commits or
   * rolls back. The low-level `undo()` guard remains strict for engine code.
   */
  undoWhenReady(): boolean {
    if (this.depth > 0) {
      this.queuedHistoryAction = 'undo';
      return false;
    }
    this.queuedHistoryAction = null;
    return this.undo();
  }

  /** UI-facing redo counterpart to `undoWhenReady()`. */
  redoWhenReady(): boolean {
    if (this.depth > 0) {
      this.queuedHistoryAction = 'redo';
      return false;
    }
    this.queuedHistoryAction = null;
    return this.redo();
  }

  /**
   * Restores the previous history entry. Refused (returns false) while a
   * transaction is open: history images are relative to committed documents,
   * and applying one underneath unflushed writes would mix two timelines and
   * corrupt the parent/children links. Callers should finish or cancel the
   * open transaction first — in the UI that means undo is a no-op mid-drag
   * (the drag keeps going), exactly like Figma.
   */
  undo(): boolean {
    if (this.depth > 0) return false;
    this.coalesceSealed = true;
    const entry = this.history.undo();
    if (entry === null) return false;
    const previous = this.doc;
    const previousNodes = previous.nodes;
    const nextUndoSettings =
      entry.prototypeSettingsBefore === undefined
        ? this.doc.prototypeSettings
        : entry.prototypeSettingsBefore === null
          ? undefined
          : entry.prototypeSettingsBefore;
    const nextUndoMotionAssets =
      entry.motionAssetsBefore === undefined
        ? this.doc.motionAssets
        : entry.motionAssetsBefore === null
          ? undefined
          : entry.motionAssetsBefore;
    const nextUndoEcoFlow =
      entry.ecoFlowBefore === undefined
        ? this.doc.ecoFlow
        : entry.ecoFlowBefore === null
          ? undefined
          : entry.ecoFlowBefore;
    const undoDoc: DesignDocument = {
      ...this.doc,
      nodes: restoreHistoryDelta(this.doc.nodes, entry.before, this.historyAssets),
      components:
        entry.componentsBefore === undefined
          ? this.doc.components
          : applyComponentDelta(this.doc.components, entry.componentsBefore),
      variables:
        entry.variablesBefore === undefined
          ? this.doc.variables
          : applyVariableDelta(this.doc.variables, entry.variablesBefore),
      flows:
        entry.flowsBefore === undefined
          ? this.doc.flows
          : applyFlowDelta(this.doc.flows, entry.flowsBefore),
      ...(nextUndoSettings === undefined ? {} : { prototypeSettings: nextUndoSettings }),
      ...(nextUndoMotionAssets === undefined ? {} : { motionAssets: nextUndoMotionAssets }),
      ...(nextUndoEcoFlow === undefined ? {} : { ecoFlow: nextUndoEcoFlow }),
    };
    if (nextUndoSettings === undefined && 'prototypeSettings' in undoDoc) {
      delete (undoDoc as { prototypeSettings?: PrototypeSettings }).prototypeSettings;
    }
    if (nextUndoMotionAssets === undefined && 'motionAssets' in undoDoc) {
      delete (undoDoc as { motionAssets?: readonly MotionAsset[] }).motionAssets;
    }
    if (nextUndoEcoFlow === undefined && 'ecoFlow' in undoDoc) {
      delete (undoDoc as { ecoFlow?: EcoFlowGraph }).ecoFlow;
    }
    this.doc = this.snapshot(undoDoc, new Set(Object.keys(entry.before)));
    this.syncWriteAssetRetention(Object.entries(entry.before), previousNodes);
    this.indexInstanceDelta(Object.entries(entry.before), previousNodes);
    if (
      (entry.componentsBefore !== undefined && Object.keys(entry.componentsBefore).length > 0) ||
      Object.keys(entry.before).some((id) =>
        this.isStructuralNodeChange(previousNodes[id], this.doc.nodes[id] ?? null),
      )
    ) {
      this._structureVersion += 1;
    }
    if (entry.revisionBefore !== undefined) this.revision = entry.revisionBefore;
    this.emitter.emit({
      label: `Undo ${entry.label}`,
      document: this.doc,
      affected: Object.keys(entry.before),
    });
    this.historyEmitter.emit();
    return true;
  }

  redo(): boolean {
    if (this.depth > 0) return false;
    this.coalesceSealed = true;
    const entry = this.history.redo();
    if (entry === null) return false;
    const previous = this.doc;
    const previousNodes = previous.nodes;
    const nextRedoSettings =
      entry.prototypeSettingsAfter === undefined
        ? this.doc.prototypeSettings
        : entry.prototypeSettingsAfter === null
          ? undefined
          : entry.prototypeSettingsAfter;
    const nextRedoMotionAssets =
      entry.motionAssetsAfter === undefined
        ? this.doc.motionAssets
        : entry.motionAssetsAfter === null
          ? undefined
          : entry.motionAssetsAfter;
    const nextRedoEcoFlow =
      entry.ecoFlowAfter === undefined
        ? this.doc.ecoFlow
        : entry.ecoFlowAfter === null
          ? undefined
          : entry.ecoFlowAfter;
    const redoDoc: DesignDocument = {
      ...this.doc,
      nodes: restoreHistoryDelta(this.doc.nodes, entry.after, this.historyAssets),
      components:
        entry.componentsAfter === undefined
          ? this.doc.components
          : applyComponentDelta(this.doc.components, entry.componentsAfter),
      variables:
        entry.variablesAfter === undefined
          ? this.doc.variables
          : applyVariableDelta(this.doc.variables, entry.variablesAfter),
      flows:
        entry.flowsAfter === undefined
          ? this.doc.flows
          : applyFlowDelta(this.doc.flows, entry.flowsAfter),
      ...(nextRedoSettings === undefined ? {} : { prototypeSettings: nextRedoSettings }),
      ...(nextRedoMotionAssets === undefined ? {} : { motionAssets: nextRedoMotionAssets }),
      ...(nextRedoEcoFlow === undefined ? {} : { ecoFlow: nextRedoEcoFlow }),
    };
    if (nextRedoSettings === undefined && 'prototypeSettings' in redoDoc) {
      delete (redoDoc as { prototypeSettings?: PrototypeSettings }).prototypeSettings;
    }
    if (nextRedoMotionAssets === undefined && 'motionAssets' in redoDoc) {
      delete (redoDoc as { motionAssets?: readonly MotionAsset[] }).motionAssets;
    }
    if (nextRedoEcoFlow === undefined && 'ecoFlow' in redoDoc) {
      delete (redoDoc as { ecoFlow?: EcoFlowGraph }).ecoFlow;
    }
    this.doc = this.snapshot(redoDoc, new Set(Object.keys(entry.after)));
    this.syncWriteAssetRetention(Object.entries(entry.after), previousNodes);
    this.indexInstanceDelta(Object.entries(entry.after), previousNodes);
    if (
      (entry.componentsAfter !== undefined && Object.keys(entry.componentsAfter).length > 0) ||
      Object.keys(entry.after).some((id) =>
        this.isStructuralNodeChange(previousNodes[id], this.doc.nodes[id] ?? null),
      )
    ) {
      this._structureVersion += 1;
    }
    if (entry.revisionAfter !== undefined) this.revision = entry.revisionAfter;
    this.emitter.emit({
      label: `Redo ${entry.label}`, 
      document: this.doc,
      affected: Object.keys(entry.after),
    });
    this.historyEmitter.emit();
    return true;
  }
}
