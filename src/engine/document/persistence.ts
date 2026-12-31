import type { ComponentDefinition, ComponentMap } from './component';
import {
  isVariableBindingKey,
  isVariablePrimitive,
  isVariableType,
  resolveVariable,
  variableTypeForBinding,
  type VariableDefinition,
  type VariableMap,
} from './variables';
import type { DesignDocument, LibraryEntry } from './document';
import {
  isContainer,
  withPathMirrors,
  type NodeType,
  type PathContour,
  type SceneNode,
} from '../scene/node';
import { ancestorsOf } from '../scene/scene';
import { isShapeKind } from '../scene/shapes';
import type { NodeId } from '../scene/ids';
import {
  PROTOTYPE_ACTIONS,
  PROTOTYPE_CONDITION_OPS,
  PROTOTYPE_DEVICE_IDS,
  PROTOTYPE_DRAG_DIRECTIONS,
  PROTOTYPE_EASINGS,
  PROTOTYPE_MOTION_PLAY_MODES,
  PROTOTYPE_OVERLAY_POSITIONS,
  PROTOTYPE_SCALE_MODES,
  PROTOTYPE_SCROLL_THRESHOLD_DIRECTIONS,
  PROTOTYPE_STAGE_BGS,
  PROTOTYPE_TRANSITION_DIRECTIONS,
  PROTOTYPE_TRANSITION_TYPES,
  PROTOTYPE_TRIGGERS,
  PROTOTYPE_VARIABLE_OPS,
  type PrototypeConditionalBranch,
  type PrototypeFlow,
  type PrototypeFlowMap,
  type PrototypeInteraction,
  type PrototypeSettings,
} from '../prototype/prototype';
import {
  MOTION_LAYER_COLOR_TAGS,
  MOTION_PLAYBACK_MODES,
  MOTION_TRIGGERS,
  normalizeMotionTimeline,
  type MotionClip,
  type MotionKeyframe,
  type MotionLayerBar,
  type MotionMarker,
  type MotionTimeline,
  type MotionWorkArea,
} from '../prototype/motion';
import {
  MOTION_PROPERTY_CHANNELS,
  type MotionChannelKeyframe,
  type MotionChannelTrack,
  type MotionChannelValue,
  type MotionSpringConfig,
} from '../prototype/channelMotion';
import {
  MOTION_PRESET_IDS,
  type MotionPresetBlock,
} from '../prototype/motionPresets';
import {
  ECOFLOW_GROUP_COLORS,
  ECOFLOW_NODE_KINDS,
  type EcoFlowCamera,
  type EcoFlowEdge,
  type EcoFlowGraph,
  type EcoFlowGroup,
  type EcoFlowNode,
  type MotionAsset,
} from '../prototype/ecoflow';

/** Stable envelope identifier for files written by Studio. */
export const DOCUMENT_FORMAT = 'studio.document' as const;

/**
 * Version of the persisted document shape, not the app version. Increment this
 * only when a migration is needed to read an older file.
 */
export const CURRENT_SCHEMA_VERSION = 6 as const;

export interface StudioDocumentFile {
  readonly format: typeof DOCUMENT_FORMAT;
  readonly schemaVersion: typeof CURRENT_SCHEMA_VERSION;
  readonly document: DesignDocument;
}

/** Details emitted while a legacy file is normalised on load. */
export interface DocumentMigrationReport {
  readonly document: DesignDocument;
  readonly repairs: readonly string[];
}

export class DocumentFormatError extends Error {
  constructor(message: string) {
    super(`Invalid Studio document: ${message}`);
    this.name = 'DocumentFormatError';
  }
}

export class UnsupportedDocumentVersionError extends DocumentFormatError {
  readonly version: number;

  constructor(version: number) {
    super(`schema version ${version} is newer than ${CURRENT_SCHEMA_VERSION}`);
    this.name = 'UnsupportedDocumentVersionError';
    this.version = version;
  }
}

const NODE_TYPES = new Set<NodeType>([
  'frame',
  'group',
  'rect',
  'ellipse',
  'text',
  'image',
  'line',
  'path',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) throw new DocumentFormatError(`${path} must be an object`);
  return value;
}

function stringValue(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new DocumentFormatError(`${path} must be a non-empty string`);
  }
  return value;
}

function optionalString(value: unknown, path: string): void {
  if (value !== undefined && (typeof value !== 'string' || value.length === 0)) {
    throw new DocumentFormatError(`${path} must be a non-empty string when present`);
  }
}

function booleanValue(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') throw new DocumentFormatError(`${path} must be a boolean`);
  return value;
}

function finiteNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new DocumentFormatError(`${path} must be a finite number`);
  }
  return value;
}

function nonNegativeNumber(value: unknown, path: string): void {
  if (finiteNumber(value, path) < 0) throw new DocumentFormatError(`${path} cannot be negative`);
}

function positiveNumber(value: unknown, path: string): void {
  if (finiteNumber(value, path) <= 0) throw new DocumentFormatError(`${path} must be greater than zero`);
}

function enumValue<T extends string>(value: unknown, values: readonly T[], path: string): T {
  if (typeof value !== 'string' || !values.includes(value as T)) {
    throw new DocumentFormatError(`${path} has an unsupported value`);
  }
  return value as T;
}

function validateVariables(value: unknown): VariableMap {
  const raw = record(value, 'document.variables');
  const variables: Record<string, VariableDefinition> = {};
  const names = new Set<string>();
  for (const [id, valueForId] of Object.entries(raw)) {
    const item = record(valueForId, `variables.${id}`);
    if (item.id !== id) throw new DocumentFormatError(`variables.${id}.id does not match its map key`);
    const name = stringValue(item.name, `variables.${id}.name`);
    if (names.has(name)) throw new DocumentFormatError(`duplicate variable name ${name}`);
    names.add(name);
    const type = item.type;
    if (!isVariableType(type)) throw new DocumentFormatError(`variables.${id}.type has an unsupported value`);
    if (!isVariablePrimitive(item.value, type)) {
      throw new DocumentFormatError(`variables.${id}.value does not match its ${type} type`);
    }
    if (item.aliasOf !== undefined && (typeof item.aliasOf !== 'string' || item.aliasOf.length === 0)) {
      throw new DocumentFormatError(`variables.${id}.aliasOf must be a non-empty variable id`);
    }
    if (item.description !== undefined && typeof item.description !== 'string') {
      throw new DocumentFormatError(`variables.${id}.description must be a string`);
    }
    variables[id] = item as unknown as VariableDefinition;
  }
  for (const variable of Object.values(variables)) {
    if (variable.aliasOf === undefined) continue;
    const target = variables[variable.aliasOf];
    if (target === undefined) {
      throw new DocumentFormatError(`variable ${variable.id} references missing alias ${variable.aliasOf}`);
    }
    if (target.type !== variable.type) {
      throw new DocumentFormatError(`variable ${variable.id} aliases an incompatible type`);
    }
    if (resolveVariable(variables, variable.id) === undefined) {
      throw new DocumentFormatError(`variable alias cycle detected at ${variable.id}`);
    }
  }
  return variables;
}

/**
 * v47: validates the document-level asset library. Every field is required
 * and typed; entries are reconstructed as fresh objects so unknown extra
 * fields never reach the in-memory model (mirrors validateNode behaviour).
 */
function validateLibrary(value: unknown): LibraryEntry[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new DocumentFormatError('document.library must be an array');
  const library: LibraryEntry[] = [];
  value.forEach((raw, index) => {
    const item = record(raw, `document.library[${index}]`);
    library.push({
      assetId: stringValue(item.assetId, `document.library[${index}].assetId`),
      name: stringValue(item.name, `document.library[${index}].name`),
      mime: stringValue(item.mime, `document.library[${index}].mime`),
      width: finiteNumber(item.width, `document.library[${index}].width`),
      height: finiteNumber(item.height, `document.library[${index}].height`),
      byteLength: finiteNumber(item.byteLength, `document.library[${index}].byteLength`),
    });
    positiveNumber(item.width, `document.library[${index}].width`);
    positiveNumber(item.height, `document.library[${index}].height`);
    nonNegativeNumber(item.byteLength, `document.library[${index}].byteLength`);
  });
  return library;
}

function validatePaints(value: unknown, path: string): void {
  if (!Array.isArray(value)) throw new DocumentFormatError(`${path} must be an array`);
  value.forEach((paint, index) => {
    const item = record(paint, `${path}[${index}]`);
    // Solids and gradients may coexist in one file: old writers only ever
    // emitted solids, and every solid must keep reading exactly as before.
    if (item.type === 'gradient') {
      validateGradientPaint(item, `${path}[${index}]`);
      return;
    }
    enumValue(item.type, ['solid'], `${path}[${index}].type`);
    stringValue(item.color, `${path}[${index}].color`);
    const opacity = finiteNumber(item.opacity, `${path}[${index}].opacity`);
    if (opacity < 0 || opacity > 1) {
      throw new DocumentFormatError(`${path}[${index}].opacity must be between 0 and 1`);
    }
  });
}

/**
 * Validates a persisted gradient paint. Geometry is stored in node-box
 * fractions, so beyond-edge values are legal — only non-finite numbers and
 * broken stops are rejected, loudly, the way every other field is.
 */
function validateGradientPaint(paint: Record<string, unknown>, path: string): void {
  const opacity = finiteNumber(paint.opacity, `${path}.opacity`);
  if (opacity < 0 || opacity > 1) {
    throw new DocumentFormatError(`${path}.opacity must be between 0 and 1`);
  }
  const gradient = record(paint.gradient, `${path}.gradient`);
  if (gradient.type === 'linear') {
    for (const key of ['start', 'end'] as const) {
      const point = record(gradient[key], `${path}.gradient.${key}`);
      finiteNumber(point.x, `${path}.gradient.${key}.x`);
      finiteNumber(point.y, `${path}.gradient.${key}.y`);
    }
  } else if (gradient.type === 'radial') {
    const center = record(gradient.center, `${path}.gradient.center`);
    finiteNumber(center.x, `${path}.gradient.center.x`);
    finiteNumber(center.y, `${path}.gradient.center.y`);
    const radius = finiteNumber(gradient.radius, `${path}.gradient.radius`);
    if (radius <= 0) {
      throw new DocumentFormatError(`${path}.gradient.radius must be greater than zero`);
    }
  } else {
    throw new DocumentFormatError(`${path}.gradient.type has an unsupported value`);
  }
  if (!Array.isArray(paint.stops) || paint.stops.length < 1) {
    throw new DocumentFormatError(`${path}.stops must contain at least one stop`);
  }
  paint.stops.forEach((stop, index) => {
    const item = record(stop, `${path}.stops[${index}]`);
    const position = finiteNumber(item.position, `${path}.stops[${index}].position`);
    if (position < 0 || position > 1) {
      throw new DocumentFormatError(`${path}.stops[${index}].position must be between 0 and 1`);
    }
    stringValue(item.color, `${path}.stops[${index}].color`);
    const alpha = finiteNumber(item.alpha, `${path}.stops[${index}].alpha`);
    if (alpha < 0 || alpha > 1) {
      throw new DocumentFormatError(`${path}.stops[${index}].alpha must be between 0 and 1`);
    }
  });
}

function validateStrokes(value: unknown, path: string): void {
  if (!Array.isArray(value)) throw new DocumentFormatError(`${path} must be an array`);
  value.forEach((stroke, index) => {
    const item = record(stroke, `${path}[${index}]`);
    stringValue(item.color, `${path}[${index}].color`);
    nonNegativeNumber(item.width, `${path}[${index}].width`);
    enumValue(item.align, ['center', 'inside', 'outside'], `${path}[${index}].align`);
  });
}

function validatePathPointList(value: unknown, path: string): void {
  if (!Array.isArray(value) || value.length < 2) {
    throw new DocumentFormatError(`${path} must contain at least two points`);
  }
  value.forEach((point, index) => {
    const pathPoint = record(point, `${path}[${index}]`);
    finiteNumber(pathPoint.x, `${path}[${index}].x`);
    finiteNumber(pathPoint.y, `${path}[${index}].y`);
    for (const handle of ['handleIn', 'handleOut'] as const) {
      if (pathPoint[handle] === undefined) continue;
      const valueForHandle = record(pathPoint[handle], `${path}[${index}].${handle}`);
      finiteNumber(valueForHandle.x, `${path}[${index}].${handle}.x`);
      finiteNumber(valueForHandle.y, `${path}[${index}].${handle}.y`);
    }
  });
}

function validatePathContours(value: unknown, path: string): PathContour[] {
  if (!Array.isArray(value) || value.length < 1) {
    throw new DocumentFormatError(`${path} must contain at least one contour`);
  }
  return value.map((contour, index) => {
    const item = record(contour, `${path}[${index}]`);
    validatePathPointList(item.points, `${path}[${index}].points`);
    booleanValue(item.closed, `${path}[${index}].closed`);
    return item as unknown as PathContour;
  });
}

/**
 * Validates the persisted `effects` object. Effects are optional; when
 * present each carried effect is field-checked so a corrupt file fails
 * loudly instead of feeding NaNs into the renderer's padding arithmetic.
 */
function validateNodeEffects(value: unknown, path: string): void {
  const effects = record(value, path);
  for (const key of Object.keys(effects)) {
    if (key !== 'dropShadow' && key !== 'layerBlur' && key !== 'backgroundBlur') {
      throw new DocumentFormatError(`${path}.${key} is unsupported`);
    }
  }
  if (effects.dropShadow !== undefined) {
    const shadow = record(effects.dropShadow, `${path}.dropShadow`);
    stringValue(shadow.color, `${path}.dropShadow.color`);
    const opacity = finiteNumber(shadow.opacity, `${path}.dropShadow.opacity`);
    if (opacity < 0 || opacity > 1) {
      throw new DocumentFormatError(`${path}.dropShadow.opacity must be between 0 and 1`);
    }
    finiteNumber(shadow.x, `${path}.dropShadow.x`);
    finiteNumber(shadow.y, `${path}.dropShadow.y`);
    nonNegativeNumber(shadow.blur, `${path}.dropShadow.blur`);
    booleanValue(shadow.visible, `${path}.dropShadow.visible`);
  }
  if (effects.layerBlur !== undefined) {
    const blur = record(effects.layerBlur, `${path}.layerBlur`);
    nonNegativeNumber(blur.radius, `${path}.layerBlur.radius`);
    booleanValue(blur.visible, `${path}.layerBlur.visible`);
  }
  if (effects.backgroundBlur !== undefined) {
    const blur = record(effects.backgroundBlur, `${path}.backgroundBlur`);
    nonNegativeNumber(blur.radius, `${path}.backgroundBlur.radius`);
    booleanValue(blur.visible, `${path}.backgroundBlur.visible`);
    // v39.3 controls are optional: documents saved before them exist carry
    // neither field (renderer treats absent as neutral 100).
    if (blur.brightness !== undefined) {
      const brightness = finiteNumber(blur.brightness, `${path}.backgroundBlur.brightness`);
      if (brightness < 0 || brightness > 200) {
        throw new DocumentFormatError(`${path}.backgroundBlur.brightness must be between 0 and 200`);
      }
    }
    if (blur.opacity !== undefined) {
      const opacity = finiteNumber(blur.opacity, `${path}.backgroundBlur.opacity`);
      if (opacity < 0 || opacity > 100) {
        throw new DocumentFormatError(`${path}.backgroundBlur.opacity must be between 0 and 100`);
      }
    }
    if (blur.saturation !== undefined) {
      const saturation = finiteNumber(blur.saturation, `${path}.backgroundBlur.saturation`);
      if (saturation < 0 || saturation > 200) {
        throw new DocumentFormatError(`${path}.backgroundBlur.saturation must be between 0 and 200`);
      }
    }
  }
}

function validateVariablePrimitiveValue(
  value: unknown,
  path: string,
): string | number | boolean {
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  throw new DocumentFormatError(`${path} must be a string, finite number, or boolean`);
}

function validatePrototypeTransition(
  value: unknown,
  path: string,
): PrototypeInteraction['transition'] {
  const transitionRaw = record(value, path);
  const transitionType = enumValue(
    transitionRaw.type,
    PROTOTYPE_TRANSITION_TYPES,
    `${path}.type`,
  );
  if (transitionRaw.direction !== undefined) {
    enumValue(
      transitionRaw.direction,
      PROTOTYPE_TRANSITION_DIRECTIONS,
      `${path}.direction`,
    );
  }
  nonNegativeNumber(transitionRaw.durationMs, `${path}.durationMs`);
  const easing = enumValue(
    transitionRaw.easing,
    PROTOTYPE_EASINGS,
    `${path}.easing`,
  );
  return {
    type: transitionType,
    ...(transitionRaw.direction === undefined
      ? {}
      : {
          direction: transitionRaw.direction as PrototypeInteraction['transition']['direction'],
        }),
    durationMs: transitionRaw.durationMs as number,
    easing,
  };
}

function validatePrototypeConditionalBranch(
  value: unknown,
  path: string,
): PrototypeConditionalBranch {
  const item = record(value, path);
  const action = enumValue(
    item.action,
    PROTOTYPE_ACTIONS.filter((a) => a !== 'conditional') as readonly PrototypeConditionalBranch['action'][],
    `${path}.action`,
  );
  optionalString(item.targetId, `${path}.targetId`);
  optionalString(item.motionClipId, `${path}.motionClipId`);
  if (item.motionPlayMode !== undefined) {
    enumValue(item.motionPlayMode, PROTOTYPE_MOTION_PLAY_MODES, `${path}.motionPlayMode`);
  }
  if (item.overlayPosition !== undefined) {
    enumValue(item.overlayPosition, PROTOTYPE_OVERLAY_POSITIONS, `${path}.overlayPosition`);
  }
  let overlayOffset: { x: number; y: number } | undefined;
  if (item.overlayOffset !== undefined) {
    const off = record(item.overlayOffset, `${path}.overlayOffset`);
    overlayOffset = {
      x: finiteNumber(off.x, `${path}.overlayOffset.x`),
      y: finiteNumber(off.y, `${path}.overlayOffset.y`),
    };
  }
  if (item.closeOnOutsideClick !== undefined) {
    booleanValue(item.closeOnOutsideClick, `${path}.closeOnOutsideClick`);
  }
  if (item.backdropOpacity !== undefined) {
    const op = finiteNumber(item.backdropOpacity, `${path}.backdropOpacity`);
    if (op < 0 || op > 1) {
      throw new DocumentFormatError(`${path}.backdropOpacity must be between 0 and 1`);
    }
  }
  if (item.backdropBlur !== undefined) {
    nonNegativeNumber(item.backdropBlur, `${path}.backdropBlur`);
  }
  if (item.preserveScrollPosition !== undefined) {
    booleanValue(item.preserveScrollPosition, `${path}.preserveScrollPosition`);
  }
  if (item.url !== undefined && typeof item.url !== 'string') {
    throw new DocumentFormatError(`${path}.url must be a string`);
  }
  optionalString(item.variableId, `${path}.variableId`);
  if (item.variableOp !== undefined) {
    enumValue(item.variableOp, PROTOTYPE_VARIABLE_OPS, `${path}.variableOp`);
  }
  const variableValue =
    item.variableValue !== undefined
      ? validateVariablePrimitiveValue(item.variableValue, `${path}.variableValue`)
      : undefined;
  const transition =
    item.transition !== undefined
      ? validatePrototypeTransition(item.transition, `${path}.transition`)
      : undefined;
  return {
    action,
    ...(item.targetId === undefined ? {} : { targetId: item.targetId as NodeId }),
    ...(item.motionClipId === undefined ? {} : { motionClipId: item.motionClipId as string }),
    ...(item.motionPlayMode === undefined
      ? {}
      : { motionPlayMode: item.motionPlayMode as PrototypeConditionalBranch['motionPlayMode'] }),
    ...(item.overlayPosition === undefined
      ? {}
      : { overlayPosition: item.overlayPosition as PrototypeConditionalBranch['overlayPosition'] }),
    ...(overlayOffset === undefined ? {} : { overlayOffset }),
    ...(item.closeOnOutsideClick === undefined
      ? {}
      : { closeOnOutsideClick: item.closeOnOutsideClick as boolean }),
    ...(item.backdropOpacity === undefined
      ? {}
      : { backdropOpacity: item.backdropOpacity as number }),
    ...(item.backdropBlur === undefined ? {} : { backdropBlur: item.backdropBlur as number }),
    ...(item.preserveScrollPosition === undefined
      ? {}
      : { preserveScrollPosition: item.preserveScrollPosition as boolean }),
    ...(item.url === undefined ? {} : { url: item.url as string }),
    ...(item.variableId === undefined ? {} : { variableId: item.variableId as string }),
    ...(item.variableOp === undefined
      ? {}
      : { variableOp: item.variableOp as PrototypeConditionalBranch['variableOp'] }),
    ...(variableValue === undefined ? {} : { variableValue }),
    ...(transition === undefined ? {} : { transition }),
  };
}

function validatePrototypeInteractions(
  value: unknown,
  path: string,
): PrototypeInteraction[] {
  if (!Array.isArray(value)) throw new DocumentFormatError(`${path} must be an array`);
  const seenIds = new Set<string>();
  return value.map((raw, index) => {
    const item = record(raw, `${path}[${index}]`);
    const id = stringValue(item.id, `${path}[${index}].id`);
    if (seenIds.has(id)) {
      throw new DocumentFormatError(`${path}[${index}].id duplicates ${id}`);
    }
    seenIds.add(id);
    const trigger = enumValue(item.trigger, PROTOTYPE_TRIGGERS, `${path}[${index}].trigger`);
    if (item.delayMs !== undefined) {
      nonNegativeNumber(item.delayMs, `${path}[${index}].delayMs`);
    }
    if (item.keyTrigger !== undefined && typeof item.keyTrigger !== 'string') {
      throw new DocumentFormatError(`${path}[${index}].keyTrigger must be a string`);
    }
    if (item.dragDirection !== undefined) {
      enumValue(item.dragDirection, PROTOTYPE_DRAG_DIRECTIONS, `${path}[${index}].dragDirection`);
    }
    if (item.dragThresholdPx !== undefined) {
      nonNegativeNumber(item.dragThresholdPx, `${path}[${index}].dragThresholdPx`);
    }
    if (item.scrollThresholdPx !== undefined) {
      nonNegativeNumber(item.scrollThresholdPx, `${path}[${index}].scrollThresholdPx`);
    }
    if (item.scrollDirection !== undefined) {
      enumValue(
        item.scrollDirection,
        PROTOTYPE_SCROLL_THRESHOLD_DIRECTIONS,
        `${path}[${index}].scrollDirection`,
      );
    }
    const action = enumValue(item.action, PROTOTYPE_ACTIONS, `${path}[${index}].action`);
    optionalString(item.targetId, `${path}[${index}].targetId`);
    optionalString(item.motionClipId, `${path}[${index}].motionClipId`);
    if (item.motionPlayMode !== undefined) {
      enumValue(
        item.motionPlayMode,
        PROTOTYPE_MOTION_PLAY_MODES,
        `${path}[${index}].motionPlayMode`,
      );
    }
    if (item.overlayPosition !== undefined) {
      enumValue(
        item.overlayPosition,
        PROTOTYPE_OVERLAY_POSITIONS,
        `${path}[${index}].overlayPosition`,
      );
    }
    let overlayOffset: { x: number; y: number } | undefined;
    if (item.overlayOffset !== undefined) {
      const off = record(item.overlayOffset, `${path}[${index}].overlayOffset`);
      overlayOffset = {
        x: finiteNumber(off.x, `${path}[${index}].overlayOffset.x`),
        y: finiteNumber(off.y, `${path}[${index}].overlayOffset.y`),
      };
    }
    if (item.closeOnOutsideClick !== undefined) {
      booleanValue(item.closeOnOutsideClick, `${path}[${index}].closeOnOutsideClick`);
    }
    if (item.backdropOpacity !== undefined) {
      const op = finiteNumber(item.backdropOpacity, `${path}[${index}].backdropOpacity`);
      if (op < 0 || op > 1) {
        throw new DocumentFormatError(`${path}[${index}].backdropOpacity must be between 0 and 1`);
      }
    }
    if (item.backdropBlur !== undefined) {
      nonNegativeNumber(item.backdropBlur, `${path}[${index}].backdropBlur`);
    }
    if (item.preserveScrollPosition !== undefined) {
      booleanValue(item.preserveScrollPosition, `${path}[${index}].preserveScrollPosition`);
    }
    if (item.url !== undefined && typeof item.url !== 'string') {
      throw new DocumentFormatError(`${path}[${index}].url must be a string`);
    }
    optionalString(item.variableId, `${path}[${index}].variableId`);
    if (item.variableOp !== undefined) {
      enumValue(item.variableOp, PROTOTYPE_VARIABLE_OPS, `${path}[${index}].variableOp`);
    }
    const variableValue =
      item.variableValue !== undefined
        ? validateVariablePrimitiveValue(item.variableValue, `${path}[${index}].variableValue`)
        : undefined;
    optionalString(item.conditionVariableId, `${path}[${index}].conditionVariableId`);
    if (item.conditionOp !== undefined) {
      enumValue(item.conditionOp, PROTOTYPE_CONDITION_OPS, `${path}[${index}].conditionOp`);
    }
    const conditionValue =
      item.conditionValue !== undefined
        ? validateVariablePrimitiveValue(item.conditionValue, `${path}[${index}].conditionValue`)
        : undefined;
    const thenAction =
      item.thenAction !== undefined
        ? validatePrototypeConditionalBranch(item.thenAction, `${path}[${index}].thenAction`)
        : undefined;
    const elseAction =
      item.elseAction !== undefined
        ? validatePrototypeConditionalBranch(item.elseAction, `${path}[${index}].elseAction`)
        : undefined;
    const transition = validatePrototypeTransition(
      item.transition,
      `${path}[${index}].transition`,
    );
    return {
      id,
      trigger,
      ...(item.delayMs === undefined ? {} : { delayMs: item.delayMs as number }),
      ...(item.keyTrigger === undefined ? {} : { keyTrigger: item.keyTrigger as string }),
      ...(item.dragDirection === undefined
        ? {}
        : { dragDirection: item.dragDirection as PrototypeInteraction['dragDirection'] }),
      ...(item.dragThresholdPx === undefined
        ? {}
        : { dragThresholdPx: item.dragThresholdPx as number }),
      ...(item.scrollThresholdPx === undefined
        ? {}
        : { scrollThresholdPx: item.scrollThresholdPx as number }),
      ...(item.scrollDirection === undefined
        ? {}
        : { scrollDirection: item.scrollDirection as PrototypeInteraction['scrollDirection'] }),
      action,
      ...(item.targetId === undefined ? {} : { targetId: item.targetId as NodeId }),
      ...(item.motionClipId === undefined ? {} : { motionClipId: item.motionClipId as string }),
      ...(item.motionPlayMode === undefined
        ? {}
        : { motionPlayMode: item.motionPlayMode as PrototypeInteraction['motionPlayMode'] }),
      ...(item.overlayPosition === undefined
        ? {}
        : { overlayPosition: item.overlayPosition as PrototypeInteraction['overlayPosition'] }),
      ...(overlayOffset === undefined ? {} : { overlayOffset }),
      ...(item.closeOnOutsideClick === undefined
        ? {}
        : { closeOnOutsideClick: item.closeOnOutsideClick as boolean }),
      ...(item.backdropOpacity === undefined
        ? {}
        : { backdropOpacity: item.backdropOpacity as number }),
      ...(item.backdropBlur === undefined ? {} : { backdropBlur: item.backdropBlur as number }),
      ...(item.preserveScrollPosition === undefined
        ? {}
        : { preserveScrollPosition: item.preserveScrollPosition as boolean }),
      ...(item.url === undefined ? {} : { url: item.url as string }),
      ...(item.variableId === undefined ? {} : { variableId: item.variableId as string }),
      ...(item.variableOp === undefined
        ? {}
        : { variableOp: item.variableOp as PrototypeInteraction['variableOp'] }),
      ...(variableValue === undefined ? {} : { variableValue }),
      ...(item.conditionVariableId === undefined
        ? {}
        : { conditionVariableId: item.conditionVariableId as string }),
      ...(item.conditionOp === undefined
        ? {}
        : { conditionOp: item.conditionOp as PrototypeInteraction['conditionOp'] }),
      ...(conditionValue === undefined ? {} : { conditionValue }),
      ...(thenAction === undefined ? {} : { thenAction }),
      ...(elseAction === undefined ? {} : { elseAction }),
      transition,
    };
  });
}

function validatePrototypeSettings(value: unknown): PrototypeSettings | undefined {
  if (value === undefined) return undefined;
  const raw = record(value, 'document.prototypeSettings');
  const device = enumValue(
    raw.device,
    PROTOTYPE_DEVICE_IDS,
    'document.prototypeSettings.device',
  );
  const scaleMode = enumValue(
    raw.scaleMode,
    PROTOTYPE_SCALE_MODES,
    'document.prototypeSettings.scaleMode',
  );
  const backgroundColor = enumValue(
    raw.backgroundColor,
    PROTOTYPE_STAGE_BGS,
    'document.prototypeSettings.backgroundColor',
  );
  if (raw.customWidth !== undefined) {
    positiveNumber(raw.customWidth, 'document.prototypeSettings.customWidth');
  }
  if (raw.customHeight !== undefined) {
    positiveNumber(raw.customHeight, 'document.prototypeSettings.customHeight');
  }
  return {
    device,
    scaleMode,
    backgroundColor,
    ...(raw.customWidth === undefined ? {} : { customWidth: raw.customWidth as number }),
    ...(raw.customHeight === undefined ? {} : { customHeight: raw.customHeight as number }),
  };
}

function validateMotionAssets(value: unknown): readonly MotionAsset[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new DocumentFormatError('document.motionAssets must be an array');
  }
  const seen = new Set<string>();
  return value.map((raw, index) => {
    const item = record(raw, `document.motionAssets[${index}]`);
    const id = stringValue(item.id, `document.motionAssets[${index}].id`);
    if (seen.has(id)) {
      throw new DocumentFormatError(`document.motionAssets[${index}].id duplicates ${id}`);
    }
    seen.add(id);
    const name = stringValue(item.name, `document.motionAssets[${index}].name`);
    const sourceNodeId = stringValue(
      item.sourceNodeId,
      `document.motionAssets[${index}].sourceNodeId`,
    ) as NodeId;
    const clipId = stringValue(item.clipId, `document.motionAssets[${index}].clipId`);
    const trigger = enumValue(
      item.trigger,
      MOTION_TRIGGERS,
      `document.motionAssets[${index}].trigger`,
    );
    const playbackMode = enumValue(
      item.playbackMode,
      MOTION_PLAYBACK_MODES,
      `document.motionAssets[${index}].playbackMode`,
    );
    const durationMs = finiteNumber(
      item.durationMs,
      `document.motionAssets[${index}].durationMs`,
    );
    if (durationMs < 0) {
      throw new DocumentFormatError(`document.motionAssets[${index}].durationMs cannot be negative`);
    }
    booleanValue(item.hasReturnTrack, `document.motionAssets[${index}].hasReturnTrack`);
    optionalString(item.accentColor, `document.motionAssets[${index}].accentColor`);
    const createdAt = finiteNumber(item.createdAt, `document.motionAssets[${index}].createdAt`);
    return {
      id,
      name,
      sourceNodeId,
      clipId,
      trigger,
      playbackMode,
      durationMs,
      hasReturnTrack: item.hasReturnTrack as boolean,
      ...(item.accentColor === undefined ? {} : { accentColor: item.accentColor as string }),
      createdAt,
    };
  });
}

function validateEcoFlowGraph(value: unknown): EcoFlowGraph | undefined {
  if (value === undefined) return undefined;
  const raw = record(value, 'document.ecoFlow');
  if (!Array.isArray(raw.nodes)) {
    throw new DocumentFormatError('document.ecoFlow.nodes must be an array');
  }
  if (!Array.isArray(raw.edges)) {
    throw new DocumentFormatError('document.ecoFlow.edges must be an array');
  }
  const seenNodes = new Set<string>();
  const nodes: EcoFlowNode[] = raw.nodes.map((entry, index) => {
    const item = record(entry, `document.ecoFlow.nodes[${index}]`);
    const id = stringValue(item.id, `document.ecoFlow.nodes[${index}].id`);
    if (seenNodes.has(id)) {
      throw new DocumentFormatError(`document.ecoFlow.nodes[${index}].id duplicates ${id}`);
    }
    seenNodes.add(id);
    const kind = enumValue(
      item.kind,
      ECOFLOW_NODE_KINDS,
      `document.ecoFlow.nodes[${index}].kind`,
    );
    const x = finiteNumber(item.x, `document.ecoFlow.nodes[${index}].x`);
    const y = finiteNumber(item.y, `document.ecoFlow.nodes[${index}].y`);
    if (item.label !== undefined && typeof item.label !== 'string') {
      throw new DocumentFormatError(`document.ecoFlow.nodes[${index}].label must be a string`);
    }
    const config =
      item.config === undefined
        ? {}
        : { ...record(item.config, `document.ecoFlow.nodes[${index}].config`) };
    return {
      id,
      kind,
      x,
      y,
      ...(item.label === undefined || item.label.length === 0 ? {} : { label: item.label }),
      config,
    };
  });

  const seenEdges = new Set<string>();
  const edges: EcoFlowEdge[] = [];
  raw.edges.forEach((entry, index) => {
    const item = record(entry, `document.ecoFlow.edges[${index}]`);
    const id = stringValue(item.id, `document.ecoFlow.edges[${index}].id`);
    if (seenEdges.has(id)) {
      throw new DocumentFormatError(`document.ecoFlow.edges[${index}].id duplicates ${id}`);
    }
    seenEdges.add(id);
    const fromNodeId = stringValue(item.fromNodeId, `document.ecoFlow.edges[${index}].fromNodeId`);
    const fromPort = stringValue(item.fromPort, `document.ecoFlow.edges[${index}].fromPort`);
    const toNodeId = stringValue(item.toNodeId, `document.ecoFlow.edges[${index}].toNodeId`);
    const toPort = stringValue(item.toPort, `document.ecoFlow.edges[${index}].toPort`);
    if (!seenNodes.has(fromNodeId) || !seenNodes.has(toNodeId)) return;
    edges.push({ id, fromNodeId, fromPort, toNodeId, toPort });
  });

  let groups: EcoFlowGroup[] | undefined;
  if (raw.groups !== undefined) {
    if (!Array.isArray(raw.groups)) {
      throw new DocumentFormatError('document.ecoFlow.groups must be an array');
    }
    const seenGroups = new Set<string>();
    groups = raw.groups.map((entry, index) => {
      const item = record(entry, `document.ecoFlow.groups[${index}]`);
      const id = stringValue(item.id, `document.ecoFlow.groups[${index}].id`);
      if (seenGroups.has(id)) {
        throw new DocumentFormatError(`document.ecoFlow.groups[${index}].id duplicates ${id}`);
      }
      seenGroups.add(id);
      const title = stringValue(item.title, `document.ecoFlow.groups[${index}].title`);
      const color = enumValue(
        item.color,
        ECOFLOW_GROUP_COLORS,
        `document.ecoFlow.groups[${index}].color`,
      );
      const x = finiteNumber(item.x, `document.ecoFlow.groups[${index}].x`);
      const y = finiteNumber(item.y, `document.ecoFlow.groups[${index}].y`);
      const width = finiteNumber(item.width, `document.ecoFlow.groups[${index}].width`);
      const height = finiteNumber(item.height, `document.ecoFlow.groups[${index}].height`);
      return {
        id,
        title,
        color,
        x,
        y,
        width: Math.max(120, width),
        height: Math.max(90, height),
      };
    });
  }

  let camera: EcoFlowCamera | undefined;
  if (raw.camera !== undefined) {
    const cam = record(raw.camera, 'document.ecoFlow.camera');
    const panX = finiteNumber(cam.panX, 'document.ecoFlow.camera.panX');
    const panY = finiteNumber(cam.panY, 'document.ecoFlow.camera.panY');
    const zoom = finiteNumber(cam.zoom, 'document.ecoFlow.camera.zoom');
    if (zoom <= 0) {
      throw new DocumentFormatError('document.ecoFlow.camera.zoom must be greater than zero');
    }
    camera = { panX, panY, zoom };
  }

  return {
    nodes,
    edges,
    ...(groups === undefined ? {} : { groups }),
    ...(camera === undefined ? {} : { camera }),
  };
}

function validatePrototypeFlows(
  value: unknown,
  nodes: Readonly<Record<NodeId, SceneNode>>,
): PrototypeFlowMap {
  if (value === undefined) return {};
  const raw = record(value, 'document.flows');
  const flows: Record<string, PrototypeFlow> = {};
  for (const [id, rawFlow] of Object.entries(raw)) {
    const item = record(rawFlow, `document.flows.${id}`);
    if (item.id !== id) {
      throw new DocumentFormatError(`document.flows.${id}.id does not match its map key`);
    }
    const name = stringValue(item.name, `document.flows.${id}.name`);
    const startFrameId = stringValue(item.startFrameId, `document.flows.${id}.startFrameId`);
    if (nodes[startFrameId] === undefined) {
      throw new DocumentFormatError(
        `document.flows.${id} references missing startFrameId ${startFrameId}`,
      );
    }
    if (item.description !== undefined && typeof item.description !== 'string') {
      throw new DocumentFormatError(`document.flows.${id}.description must be a string`);
    }
    flows[id] = {
      id,
      name,
      startFrameId,
      ...(item.description === undefined ? {} : { description: item.description }),
    };
  }
  return flows;
}

function validateNode(id: NodeId, value: unknown): SceneNode {
  const item = record(value, `nodes.${id}`);
  if (item.id !== id) throw new DocumentFormatError(`nodes.${id}.id does not match its map key`);
  const type = enumValue(item.type, [...NODE_TYPES], `nodes.${id}.type`);
  stringValue(item.name, `nodes.${id}.name`);
  if (item.parent !== null && typeof item.parent !== 'string') {
    throw new DocumentFormatError(`nodes.${id}.parent must be a node id or null`);
  }
  if (!Array.isArray(item.children) || item.children.some((child) => typeof child !== 'string')) {
    throw new DocumentFormatError(`nodes.${id}.children must be an array of node ids`);
  }
  booleanValue(item.visible, `nodes.${id}.visible`);
  booleanValue(item.locked, `nodes.${id}.locked`);

  const position = record(item.position, `nodes.${id}.position`);
  finiteNumber(position.x, `nodes.${id}.position.x`);
  finiteNumber(position.y, `nodes.${id}.position.y`);
  const size = record(item.size, `nodes.${id}.size`);
  nonNegativeNumber(size.width, `nodes.${id}.size.width`);
  nonNegativeNumber(size.height, `nodes.${id}.size.height`);
  finiteNumber(item.rotation, `nodes.${id}.rotation`);
  const opacity = finiteNumber(item.opacity, `nodes.${id}.opacity`);
  if (opacity < 0 || opacity > 1) {
    throw new DocumentFormatError(`nodes.${id}.opacity must be between 0 and 1`);
  }
  validatePaints(item.fills, `nodes.${id}.fills`);
  validateStrokes(item.strokes, `nodes.${id}.strokes`);
  nonNegativeNumber(item.cornerRadius, `nodes.${id}.cornerRadius`);
  if (item.cornerRadii !== undefined) {
    if (!Array.isArray(item.cornerRadii) || item.cornerRadii.length !== 4) {
      throw new DocumentFormatError(`nodes.${id}.cornerRadii must hold four radii`);
    }
    item.cornerRadii.forEach((radius: unknown, index: number) => {
      nonNegativeNumber(radius, `nodes.${id}.cornerRadii[${index}]`);
    });
  }
  if (item.layoutSizingHorizontal !== undefined) {
    enumValue(
      item.layoutSizingHorizontal,
      ['fixed', 'hug', 'fill', 'percent'],
      `nodes.${id}.layoutSizingHorizontal`,
    );
  }
  if (item.layoutSizingVertical !== undefined) {
    enumValue(
      item.layoutSizingVertical,
      ['fixed', 'hug', 'fill', 'percent'],
      `nodes.${id}.layoutSizingVertical`,
    );
  }
  if (item.layoutWidthPercent !== undefined) {
    positiveNumber(item.layoutWidthPercent, `nodes.${id}.layoutWidthPercent`);
    if ((item.layoutWidthPercent as number) > 100) {
      throw new DocumentFormatError(`nodes.${id}.layoutWidthPercent must be <= 100`);
    }
  }
  if (item.layoutHeightPercent !== undefined) {
    positiveNumber(item.layoutHeightPercent, `nodes.${id}.layoutHeightPercent`);
    if ((item.layoutHeightPercent as number) > 100) {
      throw new DocumentFormatError(`nodes.${id}.layoutHeightPercent must be <= 100`);
    }
  }
  if (item.gridColumnSpan !== undefined) {
    positiveNumber(item.gridColumnSpan, `nodes.${id}.gridColumnSpan`);
    if (!Number.isInteger(item.gridColumnSpan)) {
      throw new DocumentFormatError(`nodes.${id}.gridColumnSpan must be a positive integer`);
    }
  }
  if (item.gridRowSpan !== undefined) {
    positiveNumber(item.gridRowSpan, `nodes.${id}.gridRowSpan`);
    if (!Number.isInteger(item.gridRowSpan)) {
      throw new DocumentFormatError(`nodes.${id}.gridRowSpan must be a positive integer`);
    }
  }
  if (item.layoutPositioning !== undefined) {
    enumValue(item.layoutPositioning, ['auto', 'absolute'], `nodes.${id}.layoutPositioning`);
  }
  if (item.layoutAlignSelf !== undefined) {
    enumValue(
      item.layoutAlignSelf,
      ['auto', 'start', 'center', 'end', 'stretch'],
      `nodes.${id}.layoutAlignSelf`,
    );
  }
  if (item.minWidth !== undefined) {
    nonNegativeNumber(item.minWidth, `nodes.${id}.minWidth`);
  }
  if (item.maxWidth !== undefined) {
    nonNegativeNumber(item.maxWidth, `nodes.${id}.maxWidth`);
  }
  if (
    item.minWidth !== undefined &&
    item.maxWidth !== undefined &&
    (item.maxWidth as number) > 0 &&
    (item.minWidth as number) > (item.maxWidth as number)
  ) {
    throw new DocumentFormatError(
      `nodes.${id}.minWidth (${item.minWidth as number}) cannot exceed maxWidth (${item.maxWidth as number})`,
    );
  }
  if (item.minHeight !== undefined) {
    nonNegativeNumber(item.minHeight, `nodes.${id}.minHeight`);
  }
  if (item.maxHeight !== undefined) {
    nonNegativeNumber(item.maxHeight, `nodes.${id}.maxHeight`);
  }
  if (
    item.minHeight !== undefined &&
    item.maxHeight !== undefined &&
    (item.maxHeight as number) > 0 &&
    (item.minHeight as number) > (item.maxHeight as number)
  ) {
    throw new DocumentFormatError(
      `nodes.${id}.minHeight (${item.minHeight as number}) cannot exceed maxHeight (${item.maxHeight as number})`,
    );
  }
  if (item.layoutBaseSize !== undefined) {
    const baseSize = record(item.layoutBaseSize, `nodes.${id}.layoutBaseSize`);
    if (baseSize.width !== undefined) {
      nonNegativeNumber(baseSize.width, `nodes.${id}.layoutBaseSize.width`);
    }
    if (baseSize.height !== undefined) {
      nonNegativeNumber(baseSize.height, `nodes.${id}.layoutBaseSize.height`);
    }
  }
  if (item.layoutGrow !== undefined) {
    positiveNumber(item.layoutGrow, `nodes.${id}.layoutGrow`);
  }
  if (item.constraints !== undefined) {
    const constraints = record(item.constraints, `nodes.${id}.constraints`);
    enumValue(
      constraints.horizontal,
      ['left', 'right', 'left-right', 'center', 'scale'],
      `nodes.${id}.constraints.horizontal`,
    );
    enumValue(
      constraints.vertical,
      ['top', 'bottom', 'top-bottom', 'center', 'scale'],
      `nodes.${id}.constraints.vertical`,
    );
  }
  if (item.effects !== undefined) {
    validateNodeEffects(item.effects, `nodes.${id}.effects`);
  }
  if (item.interactions !== undefined) {
    validatePrototypeInteractions(item.interactions, `nodes.${id}.interactions`);
  }
  if (item.prototypeFixed !== undefined) {
    booleanValue(item.prototypeFixed, `nodes.${id}.prototypeFixed`);
  }
  if (item.scrollBehavior !== undefined) {
    enumValue(item.scrollBehavior, ['scroll', 'fixed', 'sticky'], `nodes.${id}.scrollBehavior`);
  }
  if (item.stickyOffset !== undefined) {
    finiteNumber(item.stickyOffset, `nodes.${id}.stickyOffset`);
  }
  const validatedMotion =
    item.motion !== undefined
      ? validateMotionTimeline(item.motion, `nodes.${id}.motion`)
      : undefined;

  if (type === 'frame') {
    booleanValue(item.isArtboard, `nodes.${id}.isArtboard`);
    booleanValue(item.clipsContent, `nodes.${id}.clipsContent`);
    if (item.viewportHeight !== undefined) {
      positiveNumber(item.viewportHeight, `nodes.${id}.viewportHeight`);
    }
    if (item.overflowScroll !== undefined) {
      enumValue(
        item.overflowScroll,
        ['none', 'vertical', 'horizontal', 'both'],
        `nodes.${id}.overflowScroll`,
      );
    }
    if (item.isVariantSet !== undefined) {
      booleanValue(item.isVariantSet, `nodes.${id}.isVariantSet`);
    }
    optionalString(item.variantSetId, `nodes.${id}.variantSetId`);
    optionalString(item.activeVariantId, `nodes.${id}.activeVariantId`);
    if (item.layoutMode !== undefined) {
      enumValue(
        item.layoutMode,
        ['none', 'horizontal', 'vertical', 'wrap', 'grid'],
        `nodes.${id}.layoutMode`,
      );
    }
    if (item.gridColumns !== undefined) {
      positiveNumber(item.gridColumns, `nodes.${id}.gridColumns`);
      if (!Number.isInteger(item.gridColumns) || (item.gridColumns as number) > 12) {
        throw new DocumentFormatError(`nodes.${id}.gridColumns must be an integer between 1 and 12`);
      }
    }
    if (item.gridRows !== undefined) {
      positiveNumber(item.gridRows, `nodes.${id}.gridRows`);
      if (!Number.isInteger(item.gridRows)) {
        throw new DocumentFormatError(`nodes.${id}.gridRows must be a positive integer`);
      }
    }
    if (item.primaryAxisAlignItems !== undefined) {
      enumValue(
        item.primaryAxisAlignItems,
        ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'],
        `nodes.${id}.primaryAxisAlignItems`,
      );
    }
    if (item.counterAxisAlignItems !== undefined) {
      enumValue(
        item.counterAxisAlignItems,
        ['start', 'center', 'end', 'stretch'],
        `nodes.${id}.counterAxisAlignItems`,
      );
    }
    if (item.counterAxisAlignContent !== undefined) {
      enumValue(
        item.counterAxisAlignContent,
        ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'],
        `nodes.${id}.counterAxisAlignContent`,
      );
    }
    if (item.layoutReverse !== undefined) {
      booleanValue(item.layoutReverse, `nodes.${id}.layoutReverse`);
    }
    if (item.itemSpacing !== undefined) {
      finiteNumber(item.itemSpacing, `nodes.${id}.itemSpacing`);
    }
    if (item.counterAxisSpacing !== undefined) {
      nonNegativeNumber(item.counterAxisSpacing, `nodes.${id}.counterAxisSpacing`);
    }
    if (item.padding !== undefined) {
      if (!Array.isArray(item.padding) || item.padding.length !== 4) {
        throw new DocumentFormatError(`nodes.${id}.padding must hold four numbers`);
      }
      item.padding.forEach((pad: unknown, index: number) => {
        nonNegativeNumber(pad, `nodes.${id}.padding[${index}]`);
      });
    }
  }
  if (type === 'text') {
    if (typeof item.text !== 'string') {
      throw new DocumentFormatError(`nodes.${id}.text must be a string`);
    }
    enumValue(item.autoSize, ['auto-width', 'auto-height', 'fixed'], `nodes.${id}.autoSize`);
    stringValue(item.fontFamily, `nodes.${id}.fontFamily`);
    positiveNumber(item.fontSize, `nodes.${id}.fontSize`);
    positiveNumber(item.fontWeight, `nodes.${id}.fontWeight`);
    positiveNumber(item.lineHeight, `nodes.${id}.lineHeight`);
    finiteNumber(item.letterSpacing, `nodes.${id}.letterSpacing`);
    enumValue(item.textAlign, ['left', 'center', 'right'], `nodes.${id}.textAlign`);
    stringValue(item.color, `nodes.${id}.color`);
    if (item.fontStyle !== undefined) {
      enumValue(item.fontStyle, ['normal', 'italic'], `nodes.${id}.fontStyle`);
    }
    if (item.paragraphSpacing !== undefined) {
      nonNegativeNumber(item.paragraphSpacing, `nodes.${id}.paragraphSpacing`);
    }
    if (item.verticalAlign !== undefined) {
      enumValue(item.verticalAlign, ['top', 'middle', 'bottom'], `nodes.${id}.verticalAlign`);
    }
    if (item.verticalTrim !== undefined) {
      enumValue(item.verticalTrim, ['none', 'cap'], `nodes.${id}.verticalTrim`);
    }
    if (item.textDecoration !== undefined) {
      enumValue(item.textDecoration, ['none', 'underline', 'line-through'], `nodes.${id}.textDecoration`);
    }
    if (item.textTransform !== undefined) {
      enumValue(
        item.textTransform,
        ['none', 'uppercase', 'lowercase', 'capitalize'],
        `nodes.${id}.textTransform`,
      );
    }
    if (item.textDirection !== undefined) {
      enumValue(item.textDirection, ['auto', 'ltr', 'rtl'], `nodes.${id}.textDirection`);
    }
  }
  if (type === 'line' && item.capStyle !== undefined) {
    enumValue(item.capStyle, ['butt', 'round', 'projecting'], `nodes.${id}.capStyle`);
  }
  if (type === 'image') {
    optionalString(item.assetId, `nodes.${id}.assetId`);
    if (item.src !== undefined && typeof item.src !== 'string') {
      throw new DocumentFormatError(`nodes.${id}.src must be a string when present`);
    }
    if (item.assetId === undefined && typeof item.src !== 'string') {
      throw new DocumentFormatError(`nodes.${id} needs src or assetId`);
    }
    if (item.assetMetadata !== undefined) {
      const metadata = record(item.assetMetadata, `nodes.${id}.assetMetadata`);
      stringValue(metadata.mime, `nodes.${id}.assetMetadata.mime`);
      nonNegativeNumber(metadata.byteLength, `nodes.${id}.assetMetadata.byteLength`);
      positiveNumber(metadata.width, `nodes.${id}.assetMetadata.width`);
      positiveNumber(metadata.height, `nodes.${id}.assetMetadata.height`);
    }
    enumValue(item.fit, ['fill', 'contain', 'cover'], `nodes.${id}.fit`);
  }
  let normalizedItem: Record<string, unknown> = item;
  if (type === 'path') {
    const contours = validatePathContours(item.contours, `nodes.${id}.contours`);
    const first = contours[0];
    if (first === undefined) throw new DocumentFormatError(`nodes.${id}.contours must not be empty`);
    // v36.8: an optional shape marker rides along; only a known flyout kind
    // is accepted so hand-edited files cannot smuggle garbage into the UI.
    if (item.shapeKind !== undefined && !isShapeKind(item.shapeKind)) {
      throw new DocumentFormatError(`nodes.${id}.shapeKind is not a known shape kind`);
    }
    // Keep the old single-contour fields as an in-memory/editor compatibility
    // mirror while `contours` remains the canonical persisted geometry.
    const trimStart =
      item.trimStart !== undefined ? finiteNumber(item.trimStart, `nodes.${id}.trimStart`) : undefined;
    const trimEnd =
      item.trimEnd !== undefined ? finiteNumber(item.trimEnd, `nodes.${id}.trimEnd`) : undefined;
    const trimOffset =
      item.trimOffset !== undefined ? finiteNumber(item.trimOffset, `nodes.${id}.trimOffset`) : undefined;
    normalizedItem = {
      ...item,
      contours,
      points: first.points,
      closed: first.closed,
      ...(trimStart !== undefined ? { trimStart: Math.max(0, Math.min(100, trimStart)) } : {}),
      ...(trimEnd !== undefined ? { trimEnd: Math.max(0, Math.min(100, trimEnd)) } : {}),
      ...(trimOffset !== undefined ? { trimOffset } : {}),
    };
  }
  if (validatedMotion !== undefined) {
    normalizedItem = { ...normalizedItem, motion: validatedMotion };
  }

  optionalString(item.instanceOf, `nodes.${id}.instanceOf`);
  optionalString(item.instanceId, `nodes.${id}.instanceId`);
  optionalString(item.instanceSourceId, `nodes.${id}.instanceSourceId`);
  if (item.variableBindings !== undefined) {
    const bindings = record(item.variableBindings, `nodes.${id}.variableBindings`);
    for (const [key, variableId] of Object.entries(bindings)) {
      if (!isVariableBindingKey(key)) {
        throw new DocumentFormatError(`nodes.${id}.variableBindings.${key} is unsupported`);
      }
      optionalString(variableId, `nodes.${id}.variableBindings.${key}`);
    }
  }
  if (item.instanceStructureVersion !== undefined) {
    const version = finiteNumber(item.instanceStructureVersion, `nodes.${id}.instanceStructureVersion`);
    if (!Number.isInteger(version) || version < 0) {
      throw new DocumentFormatError(`nodes.${id}.instanceStructureVersion must be a non-negative integer`);
    }
  }
  if (item.instanceStructuralOverride !== undefined) {
    booleanValue(item.instanceStructuralOverride, `nodes.${id}.instanceStructuralOverride`);
  }
  const overrideKeys = item.instanceOverrideKeys;
  if (overrideKeys !== undefined) {
    if (
      !Array.isArray(overrideKeys) ||
      overrideKeys.some((key) => typeof key !== 'string' || key.length === 0)
    ) {
      throw new DocumentFormatError(`nodes.${id}.instanceOverrideKeys must be an array of non-empty strings`);
    }
    if (new Set(overrideKeys).size !== overrideKeys.length) {
      throw new DocumentFormatError(`nodes.${id}.instanceOverrideKeys cannot contain duplicates`);
    }
  }
  if (item.instanceOf !== undefined && item.instanceId === undefined) {
    throw new DocumentFormatError(`nodes.${id}.instanceOf requires instanceId`);
  }
  if (item.instanceId !== undefined && item.instanceSourceId === undefined) {
    throw new DocumentFormatError(`nodes.${id}.instanceId requires instanceSourceId`);
  }
  if (item.instanceOverrideKeys !== undefined && item.instanceId === undefined) {
    throw new DocumentFormatError(`nodes.${id}.instanceOverrideKeys requires instanceId`);
  }
  if (item.instanceOf !== undefined) {
    if (item.instanceStructureVersion === undefined) {
      throw new DocumentFormatError(`nodes.${id}.instanceOf requires instanceStructureVersion`);
    }
    if (item.instanceStructuralOverride === undefined) {
      throw new DocumentFormatError(`nodes.${id}.instanceOf requires instanceStructuralOverride`);
    }
  } else if (
    item.instanceStructureVersion !== undefined ||
    item.instanceStructuralOverride !== undefined
  ) {
    throw new DocumentFormatError(
      `nodes.${id}.instanceStructureVersion and instanceStructuralOverride are root-only`,
    );
  }

  return type === 'path'
    ? withPathMirrors(normalizedItem as unknown as Omit<import('../scene/node').PathNode, 'points' | 'closed'>)
    : (normalizedItem as unknown as SceneNode);
}

function validateMotionKeyframesList(value: unknown, path: string): MotionKeyframe[] {
  if (!Array.isArray(value)) {
    throw new DocumentFormatError(`${path} must be an array`);
  }
  return value.map((entry, idx) => {
    const kfPath = `${path}[${idx}]`;
    const rec = record(entry, kfPath);
    const id = stringValue(rec.id, `${kfPath}.id`);
    const name = stringValue(rec.name, `${kfPath}.name`);
    const timeMs = finiteNumber(rec.timeMs, `${kfPath}.timeMs`);
    if (timeMs < 0) throw new DocumentFormatError(`${kfPath}.timeMs must be >= 0`);
    const easing = enumValue(rec.easing, PROTOTYPE_EASINGS, `${kfPath}.easing`);
    const rawNodes = record(rec.nodes, `${kfPath}.nodes`);
    const hydratedNodes: Record<NodeId, SceneNode> = {};
    for (const [nid, rawNode] of Object.entries(rawNodes)) {
      hydratedNodes[nid] = validateNode(nid, rawNode);
    }
    return {
      id,
      name,
      timeMs,
      easing,
      nodes: hydratedNodes,
    };
  });
}

function validateMotionChannelTracksList(
  value: unknown,
  path: string,
): readonly MotionChannelTrack[] {
  if (!Array.isArray(value)) {
    throw new DocumentFormatError(`${path} must be an array`);
  }
  return value.map((rawTrack, tIdx) => {
    const tPath = `${path}[${tIdx}]`;
    const rec = record(rawTrack, tPath);
    const id = stringValue(rec.id, `${tPath}.id`);
    const nodeId = stringValue(rec.nodeId, `${tPath}.nodeId`);
    const channel = enumValue(rec.channel, MOTION_PROPERTY_CHANNELS, `${tPath}.channel`);
    const muted = rec.muted === true ? true : undefined;
    if (!Array.isArray(rec.keyframes)) {
      throw new DocumentFormatError(`${tPath}.keyframes must be an array`);
    }
    const keyframes: MotionChannelKeyframe[] = rec.keyframes.map((rawKf, kIdx) => {
      const kPath = `${tPath}.keyframes[${kIdx}]`;
      const kRec = record(rawKf, kPath);
      const kfId = stringValue(kRec.id, `${kPath}.id`);
      const timeMs = finiteNumber(kRec.timeMs, `${kPath}.timeMs`);
      if (timeMs < 0) throw new DocumentFormatError(`${kPath}.timeMs must be >= 0`);
      const easing = enumValue(kRec.easing, PROTOTYPE_EASINGS, `${kPath}.easing`);
      const rawVal = kRec.value;
      if (rawVal === undefined || rawVal === null) {
        throw new DocumentFormatError(`${kPath}.value is required`);
      }
      if (
        channel === 'fill' &&
        typeof rawVal === 'object' &&
        (rawVal as Record<string, unknown>).type === 'gradient'
      ) {
        validateGradientPaint(rawVal as Record<string, unknown>, `${kPath}.value`);
      }
      let bezier: readonly [number, number, number, number] | undefined;
      if (kRec.bezier !== undefined) {
        if (!Array.isArray(kRec.bezier) || kRec.bezier.length !== 4) {
          throw new DocumentFormatError(`${kPath}.bezier must be a 4-number tuple`);
        }
        bezier = [
          finiteNumber(kRec.bezier[0], `${kPath}.bezier[0]`),
          finiteNumber(kRec.bezier[1], `${kPath}.bezier[1]`),
          finiteNumber(kRec.bezier[2], `${kPath}.bezier[2]`),
          finiteNumber(kRec.bezier[3], `${kPath}.bezier[3]`),
        ];
      }
      let spring: MotionSpringConfig | undefined;
      if (kRec.spring !== undefined) {
        const sRec = record(kRec.spring, `${kPath}.spring`);
        spring = {
          stiffness: finiteNumber(sRec.stiffness, `${kPath}.spring.stiffness`),
          damping: finiteNumber(sRec.damping, `${kPath}.spring.damping`),
          mass: finiteNumber(sRec.mass, `${kPath}.spring.mass`),
        };
      }
      let spatialIn: { readonly x: number; readonly y: number } | undefined;
      if (kRec.spatialIn !== undefined) {
        const spRec = record(kRec.spatialIn, `${kPath}.spatialIn`);
        spatialIn = {
          x: finiteNumber(spRec.x, `${kPath}.spatialIn.x`),
          y: finiteNumber(spRec.y, `${kPath}.spatialIn.y`),
        };
      }
      let spatialOut: { readonly x: number; readonly y: number } | undefined;
      if (kRec.spatialOut !== undefined) {
        const spRec = record(kRec.spatialOut, `${kPath}.spatialOut`);
        spatialOut = {
          x: finiteNumber(spRec.x, `${kPath}.spatialOut.x`),
          y: finiteNumber(spRec.y, `${kPath}.spatialOut.y`),
        };
      }
      const hold = kRec.hold !== undefined ? booleanValue(kRec.hold, `${kPath}.hold`) : undefined;
      return {
        id: kfId,
        timeMs,
        value: rawVal as MotionChannelValue,
        easing,
        ...(bezier !== undefined ? { bezier } : {}),
        ...(spring !== undefined ? { spring } : {}),
        ...(spatialIn !== undefined ? { spatialIn } : {}),
        ...(spatialOut !== undefined ? { spatialOut } : {}),
        ...(hold === true ? { hold: true } : {}),
      };
    });
    return {
      id,
      nodeId,
      channel,
      keyframes,
      ...(muted === true ? { muted: true } : {}),
    };
  });
}

function validateMotionPresetBlocksList(
  value: unknown,
  path: string,
): readonly MotionPresetBlock[] {
  if (!Array.isArray(value)) {
    throw new DocumentFormatError(`${path} must be an array`);
  }
  return value.map((entry, idx) => {
    const bPath = `${path}[${idx}]`;
    const rec = record(entry, bPath);
    const id = stringValue(rec.id, `${bPath}.id`);
    const nodeId = stringValue(rec.nodeId, `${bPath}.nodeId`);
    const presetId = enumValue(rec.presetId, MOTION_PRESET_IDS, `${bPath}.presetId`);
    const startMs = Math.max(0, Math.round(finiteNumber(rec.startMs, `${bPath}.startMs`)));
    const endMs = Math.max(startMs + 1, Math.round(finiteNumber(rec.endMs, `${bPath}.endMs`)));
    const easing = enumValue(rec.easing, PROTOTYPE_EASINGS, `${bPath}.easing`);
    let muted: boolean | undefined;
    if (rec.muted !== undefined) {
      booleanValue(rec.muted, `${bPath}.muted`);
      muted = rec.muted === true ? true : undefined;
    }
    let bezier: readonly [number, number, number, number] | undefined;
    if (rec.bezier !== undefined) {
      if (!Array.isArray(rec.bezier) || rec.bezier.length !== 4) {
        throw new DocumentFormatError(`${bPath}.bezier must be a 4-number tuple`);
      }
      bezier = [
        finiteNumber(rec.bezier[0], `${bPath}.bezier[0]`),
        finiteNumber(rec.bezier[1], `${bPath}.bezier[1]`),
        finiteNumber(rec.bezier[2], `${bPath}.bezier[2]`),
        finiteNumber(rec.bezier[3], `${bPath}.bezier[3]`),
      ];
    }
    let spring: MotionSpringConfig | undefined;
    if (rec.spring !== undefined) {
      const sRec = record(rec.spring, `${bPath}.spring`);
      spring = {
        stiffness: finiteNumber(sRec.stiffness, `${bPath}.spring.stiffness`),
        damping: finiteNumber(sRec.damping, `${bPath}.spring.damping`),
        mass: finiteNumber(sRec.mass, `${bPath}.spring.mass`),
      };
    }
    let params: MotionPresetBlock['params'];
    if (rec.params !== undefined) {
      const pRec = record(rec.params, `${bPath}.params`);
      const glowColor =
        pRec.glowColor !== undefined ? stringValue(pRec.glowColor, `${bPath}.params.glowColor`) : undefined;
      const glowBlur =
        pRec.glowBlur !== undefined ? finiteNumber(pRec.glowBlur, `${bPath}.params.glowBlur`) : undefined;
      const glowOpacity =
        pRec.glowOpacity !== undefined
          ? finiteNumber(pRec.glowOpacity, `${bPath}.params.glowOpacity`)
          : undefined;
      const distance =
        pRec.distance !== undefined ? finiteNumber(pRec.distance, `${bPath}.params.distance`) : undefined;
      const scale =
        pRec.scale !== undefined ? finiteNumber(pRec.scale, `${bPath}.params.scale`) : undefined;
      const degrees =
        pRec.degrees !== undefined ? finiteNumber(pRec.degrees, `${bPath}.params.degrees`) : undefined;
      if (
        glowColor !== undefined ||
        glowBlur !== undefined ||
        glowOpacity !== undefined ||
        distance !== undefined ||
        scale !== undefined ||
        degrees !== undefined
      ) {
        params = {
          ...(glowColor !== undefined ? { glowColor } : {}),
          ...(glowBlur !== undefined ? { glowBlur } : {}),
          ...(glowOpacity !== undefined ? { glowOpacity } : {}),
          ...(distance !== undefined ? { distance } : {}),
          ...(scale !== undefined ? { scale } : {}),
          ...(degrees !== undefined ? { degrees } : {}),
        };
      }
    }
    return {
      id,
      nodeId,
      presetId,
      startMs,
      endMs,
      easing,
      ...(bezier !== undefined ? { bezier } : {}),
      ...(spring !== undefined ? { spring } : {}),
      ...(muted === true ? { muted: true } : {}),
      ...(params !== undefined ? { params } : {}),
    };
  });
}

function validateMotionLayerBars(
  value: unknown,
  path: string,
): Readonly<Record<NodeId, MotionLayerBar>> {
  const rec = record(value, path);
  const out: Record<NodeId, MotionLayerBar> = {};
  for (const [nodeId, rawBar] of Object.entries(rec)) {
    const b = record(rawBar, `${path}.${nodeId}`);
    const inMs = Math.max(0, Math.round(finiteNumber(b.inMs, `${path}.${nodeId}.inMs`)));
    const outMs = Math.max(
      inMs + 10,
      Math.round(finiteNumber(b.outMs, `${path}.${nodeId}.outMs`)),
    );
    const colorTag =
      b.colorTag !== undefined
        ? enumValue(b.colorTag, MOTION_LAYER_COLOR_TAGS, `${path}.${nodeId}.colorTag`)
        : undefined;
    const hidden =
      b.hidden !== undefined ? booleanValue(b.hidden, `${path}.${nodeId}.hidden`) : undefined;
    const solo = b.solo !== undefined ? booleanValue(b.solo, `${path}.${nodeId}.solo`) : undefined;
    const locked =
      b.locked !== undefined ? booleanValue(b.locked, `${path}.${nodeId}.locked`) : undefined;
    let anchorPoint: { readonly x: number; readonly y: number } | undefined;
    if (b.anchorPoint !== undefined) {
      const ap = record(b.anchorPoint, `${path}.${nodeId}.anchorPoint`);
      anchorPoint = {
        x: Math.max(-2, Math.min(3, finiteNumber(ap.x, `${path}.${nodeId}.anchorPoint.x`))),
        y: Math.max(-2, Math.min(3, finiteNumber(ap.y, `${path}.${nodeId}.anchorPoint.y`))),
      };
    }
    const autoOrient =
      b.autoOrient !== undefined ? booleanValue(b.autoOrient, `${path}.${nodeId}.autoOrient`) : undefined;
    out[nodeId] = {
      inMs,
      outMs,
      ...(colorTag !== undefined ? { colorTag } : {}),
      ...(hidden !== undefined ? { hidden } : {}),
      ...(solo !== undefined ? { solo } : {}),
      ...(locked !== undefined ? { locked } : {}),
      ...(anchorPoint !== undefined ? { anchorPoint } : {}),
      ...(autoOrient !== undefined ? { autoOrient } : {}),
    };
  }
  return out;
}

function validateMotionWorkArea(value: unknown, path: string): MotionWorkArea {
  const rec = record(value, path);
  const startMs = Math.max(0, Math.round(finiteNumber(rec.startMs, `${path}.startMs`)));
  const endMs = Math.max(startMs + 10, Math.round(finiteNumber(rec.endMs, `${path}.endMs`)));
  return { startMs, endMs };
}

function validateMotionClip(value: unknown, path: string): MotionClip {
  const rec = record(value, path);
  const id = stringValue(rec.id, `${path}.id`);
  const name = stringValue(rec.name, `${path}.name`);
  const trigger = enumValue(rec.trigger, MOTION_TRIGGERS, `${path}.trigger`);
  const mode = enumValue(rec.mode, MOTION_PLAYBACK_MODES, `${path}.mode`);
  const keyframes = validateMotionKeyframesList(rec.keyframes, `${path}.keyframes`);
  const channelTracks =
    rec.channelTracks !== undefined
      ? validateMotionChannelTracksList(rec.channelTracks, `${path}.channelTracks`)
      : undefined;
  const presetBlocks =
    rec.presetBlocks !== undefined
      ? validateMotionPresetBlocksList(rec.presetBlocks, `${path}.presetBlocks`)
      : undefined;
  if (keyframes.length < 2 && channelTracks === undefined && presetBlocks === undefined) {
    throw new DocumentFormatError(`${path}.keyframes must contain at least 2 keyframes`);
  }
  const durationMs =
    rec.durationMs !== undefined ? finiteNumber(rec.durationMs, `${path}.durationMs`) : undefined;
  const reverseDurationMs =
    rec.reverseDurationMs !== undefined
      ? finiteNumber(rec.reverseDurationMs, `${path}.reverseDurationMs`)
      : undefined;
  const reverseKeyframes =
    rec.reverseKeyframes !== undefined
      ? validateMotionKeyframesList(rec.reverseKeyframes, `${path}.reverseKeyframes`)
      : undefined;
  const reverseChannelTracks =
    rec.reverseChannelTracks !== undefined
      ? validateMotionChannelTracksList(rec.reverseChannelTracks, `${path}.reverseChannelTracks`)
      : undefined;
  const reversePresetBlocks =
    rec.reversePresetBlocks !== undefined
      ? validateMotionPresetBlocksList(rec.reversePresetBlocks, `${path}.reversePresetBlocks`)
      : undefined;
  const hitTargetNodeId =
    rec.hitTargetNodeId !== undefined
      ? stringValue(rec.hitTargetNodeId, `${path}.hitTargetNodeId`)
      : undefined;
  const layerBars =
    rec.layerBars !== undefined
      ? validateMotionLayerBars(rec.layerBars, `${path}.layerBars`)
      : undefined;
  const workArea =
    rec.workArea !== undefined
      ? validateMotionWorkArea(rec.workArea, `${path}.workArea`)
      : undefined;
  let markers: readonly MotionMarker[] | undefined;
  if (rec.markers !== undefined) {
    if (!Array.isArray(rec.markers)) {
      throw new DocumentFormatError(`${path}.markers must be an array`);
    }
    markers = rec.markers
      .map((entry, idx) => {
        const mRec = record(entry, `${path}.markers[${idx}]`);
        const mId = stringValue(mRec.id, `${path}.markers[${idx}].id`);
        const mTimeMs = Math.max(0, Math.round(finiteNumber(mRec.timeMs, `${path}.markers[${idx}].timeMs`)));
        const mLabel = stringValue(mRec.label, `${path}.markers[${idx}].label`);
        const mColor =
          mRec.color !== undefined ? stringValue(mRec.color, `${path}.markers[${idx}].color`) : undefined;
        return {
          id: mId,
          timeMs: mTimeMs,
          label: mLabel,
          ...(mColor !== undefined ? { color: mColor } : {}),
        };
      })
      .sort((a, b) => a.timeMs - b.timeMs);
  }
  const playbackRate =
    rec.playbackRate !== undefined
      ? Math.max(0.1, Math.min(5, finiteNumber(rec.playbackRate, `${path}.playbackRate`)))
      : undefined;
  return {
    id,
    name,
    trigger,
    mode,
    keyframes,
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(reverseDurationMs !== undefined ? { reverseDurationMs } : {}),
    ...(reverseKeyframes !== undefined ? { reverseKeyframes } : {}),
    ...(channelTracks !== undefined ? { channelTracks } : {}),
    ...(reverseChannelTracks !== undefined ? { reverseChannelTracks } : {}),
    ...(presetBlocks !== undefined ? { presetBlocks } : {}),
    ...(reversePresetBlocks !== undefined ? { reversePresetBlocks } : {}),
    ...(hitTargetNodeId !== undefined ? { hitTargetNodeId } : {}),
    ...(layerBars !== undefined ? { layerBars } : {}),
    ...(workArea !== undefined ? { workArea } : {}),
    ...(markers !== undefined && markers.length > 0 ? { markers } : {}),
    ...(playbackRate !== undefined ? { playbackRate } : {}),
  };
}

function validateMotionTimeline(value: unknown, path: string): MotionTimeline {
  const rec = record(value, path);
  if (rec.clips !== undefined) {
    if (!Array.isArray(rec.clips) || rec.clips.length === 0) {
      throw new DocumentFormatError(`${path}.clips must be a non-empty array`);
    }
    const clips = rec.clips.map((entry, idx) =>
      validateMotionClip(entry, `${path}.clips[${idx}]`),
    );
    return normalizeMotionTimeline(clips);
  }
  const trigger = enumValue(rec.trigger, MOTION_TRIGGERS, `${path}.trigger`);
  const mode = enumValue(rec.mode, MOTION_PLAYBACK_MODES, `${path}.mode`);
  const keyframes = validateMotionKeyframesList(rec.keyframes, `${path}.keyframes`);
  if (keyframes.length < 2) {
    throw new DocumentFormatError(`${path}.keyframes must contain at least 2 keyframes`);
  }
  const reverseKeyframes =
    rec.reverseKeyframes !== undefined
      ? validateMotionKeyframesList(rec.reverseKeyframes, `${path}.reverseKeyframes`)
      : undefined;
  return {
    trigger,
    mode,
    keyframes,
    ...(reverseKeyframes !== undefined ? { reverseKeyframes } : {}),
  };
}

function validateLinks(rootId: NodeId, nodes: Readonly<Record<NodeId, SceneNode>>): void {
  const root = nodes[rootId];
  if (root === undefined) throw new DocumentFormatError(`rootId ${rootId} is missing from nodes`);
  if (root.parent !== null) throw new DocumentFormatError('the document root must have parent null');

  for (const node of Object.values(nodes)) {
    if (node.id !== rootId && node.parent === null) {
      throw new DocumentFormatError(`node ${node.id} is parentless but is not the document root`);
    }
    if (node.children.length > 0 && !isContainer(node)) {
      throw new DocumentFormatError(`leaf node ${node.id} cannot have children`);
    }
    const childSet = new Set(node.children);
    if (childSet.size !== node.children.length) {
      throw new DocumentFormatError(`node ${node.id}.children contains duplicates`);
    }
    for (const childId of node.children) {
      const child = nodes[childId];
      if (child === undefined) throw new DocumentFormatError(`node ${node.id} references missing child ${childId}`);
      if (child.parent !== node.id) {
        throw new DocumentFormatError(`node ${childId}.parent does not point back to ${node.id}`);
      }
    }
    if (node.parent !== null) {
      const parent = nodes[node.parent];
      if (parent === undefined) throw new DocumentFormatError(`node ${node.id} references missing parent ${node.parent}`);
      if (!parent.children.includes(node.id)) {
        throw new DocumentFormatError(`parent ${node.parent} does not list child ${node.id}`);
      }
    }

    const visited = new Set<NodeId>();
    let current: NodeId | null = node.id;
    while (current !== null) {
      if (visited.has(current)) throw new DocumentFormatError(`parent cycle detected at ${current}`);
      visited.add(current);
      current = nodes[current]?.parent ?? null;
    }
  }
}

function validateComponents(
  value: unknown,
  nodes: Readonly<Record<NodeId, SceneNode>>,
): ComponentMap {
  const raw = record(value, 'components');
  const components: Record<string, ComponentDefinition> = {};
  const roots = new Set<NodeId>();
  for (const [id, valueForId] of Object.entries(raw)) {
    const item = record(valueForId, `components.${id}`);
    if (item.id !== id) throw new DocumentFormatError(`components.${id}.id does not match its map key`);
    const rootId = stringValue(item.rootId, `components.${id}.rootId`);
    stringValue(item.name, `components.${id}.name`);
    const structureVersion = finiteNumber(
      item.structureVersion,
      `components.${id}.structureVersion`,
    );
    if (!Number.isInteger(structureVersion) || structureVersion < 0) {
      throw new DocumentFormatError(`components.${id}.structureVersion must be a non-negative integer`);
    }
    if (nodes[rootId] === undefined) {
      throw new DocumentFormatError(`component ${id} references missing root ${rootId}`);
    }
    if (roots.has(rootId)) throw new DocumentFormatError(`multiple components reference root ${rootId}`);
    roots.add(rootId);
    components[id] = item as unknown as ComponentDefinition;
  }
  return components;
}

function validateInstanceLinks(
  nodes: Readonly<Record<NodeId, SceneNode>>,
  components: ComponentMap,
): void {
  const groups = new Map<string, SceneNode[]>();
  for (const node of Object.values(nodes)) {
    if (node.instanceSourceId !== undefined && nodes[node.instanceSourceId] === undefined) {
      throw new DocumentFormatError(`instance node ${node.id} references missing source ${node.instanceSourceId}`);
    }
    if (node.instanceId === undefined) continue;
    const group = groups.get(node.instanceId) ?? [];
    group.push(node);
    groups.set(node.instanceId, group);
    if (node.instanceOf !== undefined) {
      const component = components[node.instanceOf];
      if (component === undefined) throw new DocumentFormatError(`instance ${node.id} references missing component ${node.instanceOf}`);
      if (component.rootId !== node.instanceSourceId) {
        throw new DocumentFormatError(`instance root ${node.id} does not map to its component root`);
      }
    }
  }
  for (const [instanceId, members] of groups) {
    const roots = members.filter((node) => node.instanceOf !== undefined);
    if (roots.length !== 1) {
      throw new DocumentFormatError(`instance ${instanceId} must contain exactly one instance root`);
    }
  }
}

function validateInstanceParents(
  nodes: Readonly<Record<NodeId, SceneNode>>,
): void {
  const artboards = Object.values(nodes).filter(
    (node) => node.type === 'frame' && node.isArtboard === true,
  );
  // A document without an artboard has only the Pasteboard, so it cannot
  // contain a valid Instance. Legacy files are repaired before this check.
  if (artboards.length === 0) {
    const invalid = Object.values(nodes).find((node) => node.instanceId !== undefined);
    if (invalid !== undefined) {
      throw new DocumentFormatError(`instance node ${invalid.id} must be inside an artboard`);
    }
    return;
  }
  const artboardIds = new Set(artboards.map((node) => node.id));
  const ownerOf = (id: NodeId): NodeId | null => {
    if (artboardIds.has(id)) return id;
    for (const ancestor of ancestorsOf(nodes, id)) {
      if (artboardIds.has(ancestor)) return ancestor;
    }
    return null;
  };
  const owners = new Map<string, NodeId>();
  for (const node of Object.values(nodes)) {
    if (node.instanceId === undefined) continue;
    if (node.parent === null) {
      throw new DocumentFormatError(`instance node ${node.id} must have an artboard parent`);
    }
    const owner = ownerOf(node.parent);
    if (owner === null) {
      throw new DocumentFormatError(`instance node ${node.id} must be inside an artboard`);
    }
    const previous = owners.get(node.instanceId);
    if (previous !== undefined && previous !== owner) {
      throw new DocumentFormatError(`instance ${node.instanceId} crosses artboard parents`);
    }
    owners.set(node.instanceId, owner);
  }
}

function validateVariableBindings(
  nodes: Readonly<Record<NodeId, SceneNode>>,
  variables: VariableMap,
): void {
  for (const node of Object.values(nodes)) {
    for (const [key, variableId] of Object.entries(node.variableBindings ?? {})) {
      if (!isVariableBindingKey(key)) {
        throw new DocumentFormatError(`node ${node.id} has an unsupported variable binding ${key}`);
      }
      const variable = variables[variableId as string];
      if (variable === undefined) {
        throw new DocumentFormatError(`node ${node.id} references missing variable ${variableId}`);
      }
      if (variable.type !== variableTypeForBinding(key)) {
        throw new DocumentFormatError(`node ${node.id} binds ${key} to an incompatible variable`);
      }
    }
  }
}

function validateDocument(value: unknown, enforceInstanceContainment = true): DesignDocument {
  const item = record(value, 'document');
  const id = stringValue(item.id, 'document.id');
  const name = stringValue(item.name, 'document.name');
  const rootId = stringValue(item.rootId, 'document.rootId');
  const rawNodes = record(item.nodes, 'document.nodes');
  const nodes: Record<NodeId, SceneNode> = {};
  for (const [nodeId, node] of Object.entries(rawNodes)) nodes[nodeId] = validateNode(nodeId, node);
  validateLinks(rootId, nodes);
  const variables = validateVariables(item.variables ?? {});
  const components = validateComponents(item.components ?? {}, nodes);
  const library = validateLibrary(item.library);
  const flows = validatePrototypeFlows(item.flows, nodes);
  const prototypeSettings = validatePrototypeSettings(item.prototypeSettings);
  const motionAssets = validateMotionAssets(item.motionAssets);
  const ecoFlow = validateEcoFlowGraph(item.ecoFlow);
  validateInstanceLinks(nodes, components);
  if (enforceInstanceContainment) validateInstanceParents(nodes);
  validateVariableBindings(nodes, variables);
  return {
    id,
    name,
    rootId,
    nodes,
    components,
    variables,
    library,
    ...(Object.keys(flows).length > 0 ? { flows } : { flows: {} }),
    ...(prototypeSettings === undefined ? {} : { prototypeSettings }),
    ...(motionAssets === undefined ? {} : { motionAssets }),
    ...(ecoFlow === undefined ? {} : { ecoFlow }),
  };
}

/** Migrates legacy/raw documents and schema v1–v5 into current schema v6. */
function migrateLegacyDocument(
  value: unknown,
  repairLegacyContainment = true,
  repairs?: string[],
  migratePathContours = true,
): unknown {
  const item = record(value, 'document');
  const rawNodes = record(item.nodes, 'document.nodes');
  const rawComponents = record(item.components ?? {}, 'document.components');
  const rawVariables = record(item.variables ?? {}, 'document.variables');
  const components: Record<string, unknown> = {};
  for (const [id, valueForId] of Object.entries(rawComponents)) {
    const component = record(valueForId, `document.components.${id}`);
    components[id] =
      component.structureVersion === undefined
        ? { ...component, structureVersion: 0 }
        : component;
  }

  const nodes: Record<string, unknown> = {};
  const legacyRootId = typeof item.rootId === 'string' ? item.rootId : null;
  const legacyRoot = legacyRootId === null ? undefined : rawNodes[legacyRootId];
  const legacyRootChildren =
    isRecord(legacyRoot) && Array.isArray(legacyRoot.children)
      ? new Set(legacyRoot.children.filter((child): child is string => typeof child === 'string'))
      : new Set<string>();
  for (const [id, valueForId] of Object.entries(rawNodes)) {
    const node = record(valueForId, `document.nodes.${id}`);
    // Corner radius predates the persistence envelope in some local snapshots.
    let migrated: Record<string, unknown> =
      node.cornerRadius === undefined ? { ...node, cornerRadius: 0 } : node;
    if (node.type === 'frame' && node.isArtboard === undefined) {
      // Before v5, every root-level frame in Studio represented an artboard;
      // preserve that meaning while ordinary nested frames remain frames.
      migrated = {
        ...migrated,
        // An old root-level instance frame is content, not an artboard surface;
        // otherwise its descendants would appear to cross two inferred boards.
        isArtboard: legacyRootChildren.has(id) && node.instanceId === undefined,
      };
    }
    if (node.instanceOf !== undefined) {
      const component = components[String(node.instanceOf)];
      const structureVersion =
        isRecord(component) && typeof component.structureVersion === 'number'
          ? component.structureVersion
          : 0;
      migrated = {
        ...migrated,
        ...(node.instanceStructureVersion === undefined ? { instanceStructureVersion: structureVersion } : {}),
        ...(node.instanceStructuralOverride === undefined
          ? { instanceStructuralOverride: false }
          : {}),
      };
    }
    if (
      migratePathContours &&
      node.type === 'path' &&
      node.contours === undefined &&
      Array.isArray(node.points) &&
      typeof node.closed === 'boolean'
    ) {
      migrated = {
        ...migrated,
        contours: [{ points: node.points, closed: node.closed }],
      };
    }
    nodes[id] = migrated;
  }

  // Legacy files could place an instance at the document root. If migration
  // inferred root-level frames as artboards, repair that old placement under
  // the first available artboard so current containment validation can remain
  // strict without rejecting otherwise readable historical files.
  if (repairLegacyContainment && legacyRootId !== null) {
    const rootNode = nodes[legacyRootId];
    const legacyArtboards = [...legacyRootChildren].filter((id) => {
      const node = nodes[id];
      return isRecord(node) && node.type === 'frame' && node.isArtboard === true;
    });
    if (isRecord(rootNode) && Array.isArray(rootNode.children) && legacyArtboards.length > 0) {
      let rootChildren = rootNode.children.filter((child): child is string => typeof child === 'string');
      for (const [id, valueForId] of Object.entries(nodes)) {
        if (!isRecord(valueForId) || valueForId.instanceId === undefined || valueForId.parent !== legacyRootId) {
          continue;
        }
        const hostId = legacyArtboards.find((candidate) => candidate !== id);
        if (hostId === undefined) continue;
        const host = nodes[hostId];
        if (!isRecord(host) || !Array.isArray(host.children)) continue;
        nodes[id] = { ...valueForId, parent: hostId };
        nodes[hostId] = { ...host, children: [...host.children, id] };
        repairs?.push(`Instance ${id} moved from the document root into Artboard ${hostId}.`);
        rootChildren = rootChildren.filter((child) => child !== id);
      }
      nodes[legacyRootId] = { ...rootNode, children: rootChildren };
    }
  }
  return {
    ...item,
    nodes,
    components,
    variables: rawVariables,
    ...(item.flows === undefined ? {} : { flows: item.flows }),
    ...(item.prototypeSettings === undefined ? {} : { prototypeSettings: item.prototypeSettings }),
    ...(item.motionAssets === undefined ? {} : { motionAssets: item.motionAssets }),
    ...(item.ecoFlow === undefined ? {} : { ecoFlow: item.ecoFlow }),
  };
}

/**
 * Converts an unknown parsed JSON value to the current in-memory document.
 * Raw legacy documents and schema v1–v5 files are accepted once and immediately normalised to v6.
 */
export function migrateDocumentWithReport(value: unknown): DocumentMigrationReport {
  const repairs: string[] = [];
  const raw = record(value, 'file');
  const hasEnvelope = 'format' in raw || 'schemaVersion' in raw || 'document' in raw;
  if (!hasEnvelope) {
    return { document: validateDocument(migrateLegacyDocument(raw, true, repairs)), repairs };
  }

  if (raw.format !== DOCUMENT_FORMAT) {
    throw new DocumentFormatError(`format must be ${DOCUMENT_FORMAT}`);
  }
  if (typeof raw.schemaVersion !== 'number' || !Number.isInteger(raw.schemaVersion) || raw.schemaVersion < 0) {
    throw new DocumentFormatError('schemaVersion must be a non-negative integer');
  }
  if (raw.schemaVersion > CURRENT_SCHEMA_VERSION) {
    throw new UnsupportedDocumentVersionError(raw.schemaVersion);
  }

  // Version 0 is an explicitly enveloped form of the legacy shape.
  // Versions 0 through 5 are migrated to the current v6 shape before validation.
  return {
    document: validateDocument(
      migrateLegacyDocument(
        raw.document,
        raw.schemaVersion < CURRENT_SCHEMA_VERSION,
        repairs,
        raw.schemaVersion < CURRENT_SCHEMA_VERSION,
      ),
    ),
    repairs,
  };
}

export function migrateDocument(value: unknown): DesignDocument {
  return migrateDocumentWithReport(value).document;
}

/** Removes the deprecated first-contour mirrors from the persisted shape. */
function canonicalDocumentForSave(document: DesignDocument): DesignDocument {
  const nodes = Object.fromEntries(
    Object.entries(document.nodes).map(([id, node]) => {
      if (node.type === 'image' && node.assetId !== undefined) {
        const { src: _src, ...canonicalImage } = node;
        return [id, canonicalImage];
      }
      if (node.type !== 'path') return [id, node];
      const { points: _points, closed: _closed, ...canonicalPath } = node;
      return [id, canonicalPath];
    }),
  ) as DesignDocument['nodes'];
  return { ...document, nodes };
}

/** Serialises a validated document with an explicit, migratable schema envelope. */
export function saveDocument(document: DesignDocument): string {
  const validated = validateDocument(migrateLegacyDocument(document, false, undefined, false));
  const file: StudioDocumentFile = {
    format: DOCUMENT_FORMAT,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    document: canonicalDocumentForSave(validated),
  };
  return JSON.stringify(file, null, 2);
}

/** Parses, migrates and validates a Studio document file. */
export function loadDocument(serialized: string): DesignDocument {
  let value: unknown;
  try {
    value = JSON.parse(serialized) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'invalid JSON';
    throw new DocumentFormatError(`JSON parse failed: ${message}`);
  }
  const report = migrateDocumentWithReport(value);
  if (report.repairs.length > 0) {
    console.warn(`[Studio] Legacy document repair: ${report.repairs.join(' ')}`);
  }
  return report.document;
}
