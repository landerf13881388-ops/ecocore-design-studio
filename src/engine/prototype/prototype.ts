import { applyToPoint, invert, multiply, type Matrix } from '../math/matrix';
import type { Rect } from '../math/rect';
import type { Vec2 } from '../math/vec2';
import { bezierEllipseContour, roundedRectContour } from '../boolean/geometry';
import type { VariableDefinition, VariableMap, VariablePrimitive } from '../document/variables';
import { resolveVariable } from '../document/variables';
import { resolveBoxedCornerRadii } from '../input/corner';
import { hitTestAll } from '../input/hit';
import { createId, type NodeId, type VariableId } from '../scene/ids';
import {
  withPathMirrors,
  type CornerRadii,
  type FrameNode,
  type GradientPaint,
  type NodeEffects,
  type Paint,
  type PathContour,
  type PathNode,
  type PathPoint,
  type PrototypeOverflowScroll,
  type PrototypeScrollBehavior,
  type SceneNode,
  type SolidPaint,
  type Stroke,
  type TextNode,
} from '../scene/node';
import { ancestorsOf, descendantsOf, worldBounds, worldMatrix, type NodeMap } from '../scene/scene';

// ------------------------------------------------------------------ Schema

export type PrototypeTrigger =
  | 'click'
  | 'hover'
  | 'press'
  | 'mouse-enter'
  | 'mouse-leave'
  | 'after-delay'
  | 'key-down'
  | 'drag'
  | 'scroll-threshold';

export type PrototypeDragDirection = 'any' | 'left' | 'right' | 'up' | 'down';
export type PrototypeScrollThresholdDirection = 'down' | 'up' | 'both';

export type PrototypeActionType =
  | 'navigate'
  | 'change-to'
  | 'play-motion'
  | 'open-overlay'
  | 'swap-overlay'
  | 'close-overlay'
  | 'back'
  | 'scroll-to'
  | 'open-url'
  | 'set-variable'
  | 'conditional';

export type PrototypeMotionPlayMode = 'toggle' | 'forward' | 'reverse' | 'restart';

export type PrototypeVariableOp = 'set' | 'add' | 'subtract' | 'toggle';
export type PrototypeConditionOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte';

export interface PrototypeConditionalBranch {
  readonly action: Exclude<PrototypeActionType, 'conditional'>;
  readonly targetId?: NodeId | undefined;
  readonly motionClipId?: string | undefined;
  readonly motionPlayMode?: PrototypeMotionPlayMode | undefined;
  readonly overlayPosition?: PrototypeOverlayPosition | undefined;
  readonly overlayOffset?: Vec2 | undefined;
  readonly closeOnOutsideClick?: boolean | undefined;
  readonly backdropOpacity?: number | undefined;
  readonly backdropBlur?: number | undefined;
  readonly preserveScrollPosition?: boolean | undefined;
  readonly url?: string | undefined;
  readonly variableId?: VariableId | undefined;
  readonly variableOp?: PrototypeVariableOp | undefined;
  readonly variableValue?: VariablePrimitive | undefined;
  readonly transition?: PrototypeTransition | undefined;
}

export type PrototypeOverlayPosition =
  | 'center'
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right'
  | 'manual'
  | 'relative-below'
  | 'relative-above'
  | 'relative-left'
  | 'relative-right';

export type PrototypeTransitionType =
  | 'instant'
  | 'dissolve'
  | 'smart-animate'
  | 'move-in'
  | 'move-out'
  | 'push'
  | 'slide-in'
  | 'slide-out';

export type PrototypeTransitionDirection = 'left' | 'right' | 'top' | 'bottom';

export type PrototypeEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'spring';

export interface PrototypeTransition {
  readonly type: PrototypeTransitionType;
  readonly direction?: PrototypeTransitionDirection | undefined;
  readonly durationMs: number;
  readonly easing: PrototypeEasing;
}

export interface PrototypeInteraction {
  readonly id: string;
  readonly trigger: PrototypeTrigger;
  /** Delay in milliseconds when `trigger === 'after-delay'`. */
  readonly delayMs?: number | undefined;
  /** Keyboard key name when `trigger === 'key-down'` (e.g. 'Enter', 'Space', 'ArrowRight', 'a'). */
  readonly keyTrigger?: string | undefined;
  /** Swipe direction when `trigger === 'drag'`. */
  readonly dragDirection?: PrototypeDragDirection | undefined;
  /** Minimum drag travel in px before `trigger === 'drag'` fires (default 40). */
  readonly dragThresholdPx?: number | undefined;
  /** Vertical scroll offset in px that triggers `trigger === 'scroll-threshold'` (default 80). */
  readonly scrollThresholdPx?: number | undefined;
  /** Direction of threshold crossing for `trigger === 'scroll-threshold'` (default 'down'). */
  readonly scrollDirection?: PrototypeScrollThresholdDirection | undefined;
  readonly action: PrototypeActionType;
  /** Target artboard/frame id (for navigate/overlay), child node id (for scroll-to), or EcoMotion owner id (for play-motion). */
  readonly targetId?: NodeId | undefined;
  /** Optional EcoMotion clip id when `action === 'play-motion'` (defaults to target's primary clip). */
  readonly motionClipId?: string | undefined;
  /** Playback command mode when `action === 'play-motion'` (default `'toggle'`). */
  readonly motionPlayMode?: PrototypeMotionPlayMode | undefined;
  readonly overlayPosition?: PrototypeOverlayPosition | undefined;
  /** Manual or relative offset (px) when `action === 'open-overlay'` or `'swap-overlay'`. */
  readonly overlayOffset?: Vec2 | undefined;
  readonly closeOnOutsideClick?: boolean | undefined;
  /** Overlay backdrop opacity 0..1 (default 0.35). */
  readonly backdropOpacity?: number | undefined;
  /** Overlay backdrop blur radius in px 0..64 (default 0). */
  readonly backdropBlur?: number | undefined;
  /** Preserve current scroll offset across `navigate` transitions (default false). */
  readonly preserveScrollPosition?: boolean | undefined;
  /** External URL when `action === 'open-url'`. */
  readonly url?: string | undefined;
  /** Target variable id when `action === 'set-variable'`. */
  readonly variableId?: VariableId | undefined;
  /** Mutation operation when `action === 'set-variable'`. */
  readonly variableOp?: PrototypeVariableOp | undefined;
  /** Literal value/delta when `action === 'set-variable'`. */
  readonly variableValue?: VariablePrimitive | undefined;
  /** Variable id tested when `action === 'conditional'`. */
  readonly conditionVariableId?: VariableId | undefined;
  /** Comparison operator when `action === 'conditional'`. */
  readonly conditionOp?: PrototypeConditionOp | undefined;
  /** Right-hand comparison value when `action === 'conditional'`. */
  readonly conditionValue?: VariablePrimitive | undefined;
  /** Branch executed when `action === 'conditional'` evaluates true. */
  readonly thenAction?: PrototypeConditionalBranch | undefined;
  /** Optional branch executed when `action === 'conditional'` evaluates false. */
  readonly elseAction?: PrototypeConditionalBranch | undefined;
  readonly transition: PrototypeTransition;
}

export interface PrototypeFlow {
  readonly id: string;
  readonly name: string;
  readonly startFrameId: NodeId;
  readonly description?: string | undefined;
}

export type PrototypeFlowMap = Readonly<Record<string, PrototypeFlow>>;

export type PrototypeDeviceId =
  | 'none'
  | 'desktop-1920'
  | 'desktop-1440'
  | 'macbook-1280'
  | 'iphone-15'
  | 'android'
  | 'tablet'
  | 'custom'
  | 'desktop';

export type PrototypeScaleMode = 'fit-width' | 'fit' | 'fill' | 'actual';
export type PrototypeStageBg = 'dark' | 'charcoal' | 'light';

export interface PrototypeSettings {
  readonly device: PrototypeDeviceId;
  readonly customWidth?: number | undefined;
  readonly customHeight?: number | undefined;
  readonly scaleMode: PrototypeScaleMode;
  readonly backgroundColor: PrototypeStageBg;
}

export const DEFAULT_PROTOTYPE_SETTINGS: PrototypeSettings = {
  device: 'none',
  scaleMode: 'fit-width',
  backgroundColor: 'dark',
};

export interface PrototypeDevicePreset {
  readonly id: PrototypeDeviceId;
  readonly label: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly bezel: 'none' | 'phone-notch' | 'phone-punch' | 'tablet' | 'browser';
}

export const PROTOTYPE_DEVICE_PRESETS: readonly PrototypeDevicePreset[] = [
  { id: 'none', label: 'No device', width: null, height: null, bezel: 'none' },
  { id: 'desktop-1920', label: 'Desktop 1920×1080', width: 1920, height: 1080, bezel: 'browser' },
  { id: 'desktop-1440', label: 'Desktop 1440×900', width: 1440, height: 900, bezel: 'browser' },
  { id: 'macbook-1280', label: 'MacBook 1280×800', width: 1280, height: 800, bezel: 'browser' },
  { id: 'iphone-15', label: 'iPhone 15 Pro (393×852)', width: 393, height: 852, bezel: 'phone-notch' },
  { id: 'android', label: 'Android (412×915)', width: 412, height: 915, bezel: 'phone-punch' },
  { id: 'tablet', label: 'Tablet 11" (834×1194)', width: 834, height: 1194, bezel: 'tablet' },
  { id: 'custom', label: 'Custom viewport', width: 1440, height: 900, bezel: 'none' },
] as const;

export const PROTOTYPE_DEVICE_IDS: readonly PrototypeDeviceId[] = [
  'none',
  'desktop-1920',
  'desktop-1440',
  'macbook-1280',
  'iphone-15',
  'android',
  'tablet',
  'custom',
  'desktop',
] as const;

export const PROTOTYPE_SCALE_MODES: readonly PrototypeScaleMode[] = [
  'fit-width',
  'fit',
  'fill',
  'actual',
] as const;

export const PROTOTYPE_STAGE_BGS: readonly PrototypeStageBg[] = [
  'dark',
  'charcoal',
  'light',
] as const;

export function resolveDevicePreset(
  deviceId: PrototypeDeviceId | undefined,
  customWidth?: number,
  customHeight?: number,
): PrototypeDevicePreset {
  const normalized: PrototypeDeviceId =
    deviceId === 'desktop' ? 'desktop-1440' : deviceId ?? 'none';
  if (normalized === 'custom') {
    const w =
      typeof customWidth === 'number' && Number.isFinite(customWidth) && customWidth >= 240
        ? Math.min(4096, Math.round(customWidth))
        : 1440;
    const h =
      typeof customHeight === 'number' && Number.isFinite(customHeight) && customHeight >= 240
        ? Math.min(4096, Math.round(customHeight))
        : 900;
    return { id: 'custom', label: `Custom (${w}×${h})`, width: w, height: h, bezel: 'none' };
  }
  return (
    PROTOTYPE_DEVICE_PRESETS.find((d) => d.id === normalized) ?? PROTOTYPE_DEVICE_PRESETS[0]!
  );
}

export function normalizePrototypeSettings(
  input?: Partial<PrototypeSettings> | null,
): PrototypeSettings {
  const rawDevice = input?.device === 'desktop' ? 'desktop-1440' : input?.device;
  const device: PrototypeDeviceId =
    rawDevice !== undefined && PROTOTYPE_DEVICE_IDS.includes(rawDevice)
      ? rawDevice
      : DEFAULT_PROTOTYPE_SETTINGS.device;
  const scaleMode: PrototypeScaleMode =
    input?.scaleMode !== undefined && PROTOTYPE_SCALE_MODES.includes(input.scaleMode)
      ? input.scaleMode
      : DEFAULT_PROTOTYPE_SETTINGS.scaleMode;
  const backgroundColor: PrototypeStageBg =
    input?.backgroundColor !== undefined && PROTOTYPE_STAGE_BGS.includes(input.backgroundColor)
      ? input.backgroundColor
      : DEFAULT_PROTOTYPE_SETTINGS.backgroundColor;
  const customWidth =
    device === 'custom' && typeof input?.customWidth === 'number' && Number.isFinite(input.customWidth)
      ? Math.max(240, Math.min(4096, Math.round(input.customWidth)))
      : device === 'custom'
        ? 1440
        : undefined;
  const customHeight =
    device === 'custom' && typeof input?.customHeight === 'number' && Number.isFinite(input.customHeight)
      ? Math.max(240, Math.min(4096, Math.round(input.customHeight)))
      : device === 'custom'
        ? 900
        : undefined;
  return {
    device,
    ...(customWidth === undefined ? {} : { customWidth }),
    ...(customHeight === undefined ? {} : { customHeight }),
    scaleMode,
    backgroundColor,
  };
}

export const PROTOTYPE_TRIGGERS: readonly PrototypeTrigger[] = [
  'click',
  'hover',
  'press',
  'mouse-enter',
  'mouse-leave',
  'drag',
  'scroll-threshold',
  'after-delay',
  'key-down',
] as const;

export const PROTOTYPE_DRAG_DIRECTIONS: readonly PrototypeDragDirection[] = [
  'any',
  'left',
  'right',
  'up',
  'down',
] as const;

export const PROTOTYPE_SCROLL_THRESHOLD_DIRECTIONS: readonly PrototypeScrollThresholdDirection[] = [
  'down',
  'up',
  'both',
] as const;

export const PROTOTYPE_ACTIONS: readonly PrototypeActionType[] = [
  'navigate',
  'play-motion',
  'change-to',
  'open-overlay',
  'swap-overlay',
  'close-overlay',
  'back',
  'scroll-to',
  'set-variable',
  'conditional',
  'open-url',
] as const;

export const PROTOTYPE_MOTION_PLAY_MODES: readonly PrototypeMotionPlayMode[] = [
  'toggle',
  'forward',
  'reverse',
  'restart',
] as const;

export const PROTOTYPE_VARIABLE_OPS: readonly PrototypeVariableOp[] = [
  'set',
  'add',
  'subtract',
  'toggle',
] as const;

export const PROTOTYPE_CONDITION_OPS: readonly PrototypeConditionOp[] = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
] as const;

export const PROTOTYPE_OVERLAY_POSITIONS: readonly PrototypeOverlayPosition[] = [
  'center',
  'top-left',
  'top-center',
  'top-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
  'manual',
  'relative-below',
  'relative-above',
  'relative-left',
  'relative-right',
] as const;

export const PROTOTYPE_TRANSITION_TYPES: readonly PrototypeTransitionType[] = [
  'instant',
  'dissolve',
  'smart-animate',
  'move-in',
  'move-out',
  'push',
  'slide-in',
  'slide-out',
] as const;

export const PROTOTYPE_TRANSITION_DIRECTIONS: readonly PrototypeTransitionDirection[] = [
  'left',
  'right',
  'top',
  'bottom',
] as const;

export const PROTOTYPE_EASINGS: readonly PrototypeEasing[] = [
  'linear',
  'ease-in',
  'ease-out',
  'ease-in-out',
  'spring',
] as const;

export const DEFAULT_PROTOTYPE_TRANSITION: PrototypeTransition = {
  type: 'dissolve',
  durationMs: 300,
  easing: 'ease-out',
};

export function transitionNeedsDirection(type: PrototypeTransitionType): boolean {
  return (
    type === 'move-in' ||
    type === 'move-out' ||
    type === 'push' ||
    type === 'slide-in' ||
    type === 'slide-out'
  );
}

export function actionNeedsTargetFrame(action: PrototypeActionType): boolean {
  return (
    action === 'navigate' ||
    action === 'change-to' ||
    action === 'open-overlay' ||
    action === 'swap-overlay'
  );
}

export function actionSupportsTransition(action: PrototypeActionType): boolean {
  return (
    action === 'navigate' ||
    action === 'change-to' ||
    action === 'open-overlay' ||
    action === 'swap-overlay' ||
    action === 'back' ||
    action === 'scroll-to'
  );
}

export function clampTransitionDuration(ms: number): number {
  if (!Number.isFinite(ms)) return DEFAULT_PROTOTYPE_TRANSITION.durationMs;
  return Math.max(0, Math.min(5000, Math.round(ms)));
}

export function clampDelayMs(ms: number): number {
  if (!Number.isFinite(ms)) return 800;
  return Math.max(0, Math.min(30000, Math.round(ms)));
}

export function normalizeTransition(
  input?: Partial<PrototypeTransition> | null,
): PrototypeTransition {
  const type: PrototypeTransitionType =
    input?.type !== undefined && PROTOTYPE_TRANSITION_TYPES.includes(input.type)
      ? input.type
      : DEFAULT_PROTOTYPE_TRANSITION.type;
  const easing: PrototypeEasing =
    input?.easing !== undefined && PROTOTYPE_EASINGS.includes(input.easing)
      ? input.easing
      : DEFAULT_PROTOTYPE_TRANSITION.easing;
  const durationMs =
    type === 'instant'
      ? 0
      : clampTransitionDuration(input?.durationMs ?? DEFAULT_PROTOTYPE_TRANSITION.durationMs);
  const direction: PrototypeTransitionDirection | undefined = transitionNeedsDirection(type)
    ? input?.direction !== undefined && PROTOTYPE_TRANSITION_DIRECTIONS.includes(input.direction)
      ? input.direction
      : 'left'
    : undefined;
  return {
    type,
    ...(direction === undefined ? {} : { direction }),
    durationMs,
    easing,
  };
}

function normalizeConditionalBranch(
  input: PrototypeConditionalBranch | undefined,
): PrototypeConditionalBranch | undefined {
  if (input === undefined) return undefined;
  const rawAction: string = input.action;
  const action: Exclude<PrototypeActionType, 'conditional'> =
    PROTOTYPE_ACTIONS.includes(input.action) && rawAction !== 'conditional'
      ? input.action
      : 'navigate';
  const isOverlay = action === 'open-overlay' || action === 'swap-overlay';
  const overlayPosition =
    isOverlay &&
    input.overlayPosition !== undefined &&
    PROTOTYPE_OVERLAY_POSITIONS.includes(input.overlayPosition)
      ? input.overlayPosition
      : isOverlay && action === 'open-overlay'
        ? 'center'
        : undefined;
  const overlayOffset =
    isOverlay &&
    input.overlayOffset !== undefined &&
    Number.isFinite(input.overlayOffset.x) &&
    Number.isFinite(input.overlayOffset.y)
      ? { x: Math.round(input.overlayOffset.x), y: Math.round(input.overlayOffset.y) }
      : undefined;
  const backdropBlur =
    isOverlay && typeof input.backdropBlur === 'number' && Number.isFinite(input.backdropBlur)
      ? Math.max(0, Math.min(64, Math.round(input.backdropBlur)))
      : undefined;
  return {
    action,
    ...(actionNeedsTargetFrame(action) || action === 'scroll-to' || action === 'play-motion'
      ? input.targetId === undefined
        ? {}
        : { targetId: input.targetId }
      : {}),
    ...(action === 'play-motion' && input.motionClipId !== undefined
      ? { motionClipId: input.motionClipId }
      : {}),
    ...(action === 'play-motion'
      ? {
          motionPlayMode:
            input.motionPlayMode !== undefined &&
            PROTOTYPE_MOTION_PLAY_MODES.includes(input.motionPlayMode)
              ? input.motionPlayMode
              : 'toggle',
        }
      : {}),
    ...(overlayPosition === undefined ? {} : { overlayPosition }),
    ...(overlayOffset === undefined ? {} : { overlayOffset }),
    ...(isOverlay && input.closeOnOutsideClick !== undefined
      ? { closeOnOutsideClick: input.closeOnOutsideClick }
      : {}),
    ...(isOverlay && typeof input.backdropOpacity === 'number' && Number.isFinite(input.backdropOpacity)
      ? { backdropOpacity: Math.max(0, Math.min(1, input.backdropOpacity)) }
      : {}),
    ...(backdropBlur === undefined ? {} : { backdropBlur }),
    ...(action === 'navigate' && input.preserveScrollPosition === true
      ? { preserveScrollPosition: true }
      : {}),
    ...(action === 'open-url' && input.url !== undefined ? { url: input.url } : {}),
    ...(action === 'set-variable' && input.variableId !== undefined
      ? { variableId: input.variableId }
      : {}),
    ...(action === 'set-variable'
      ? {
          variableOp:
            input.variableOp !== undefined && PROTOTYPE_VARIABLE_OPS.includes(input.variableOp)
              ? input.variableOp
              : 'set',
        }
      : {}),
    ...(action === 'set-variable' && input.variableValue !== undefined
      ? { variableValue: input.variableValue }
      : {}),
    ...(input.transition === undefined ? {} : { transition: normalizeTransition(input.transition) }),
  };
}

export function createPrototypeInteraction(
  partial: Partial<PrototypeInteraction> = {},
): PrototypeInteraction {
  const trigger: PrototypeTrigger =
    partial.trigger !== undefined && PROTOTYPE_TRIGGERS.includes(partial.trigger)
      ? partial.trigger
      : 'click';
  const action: PrototypeActionType =
    partial.action !== undefined && PROTOTYPE_ACTIONS.includes(partial.action)
      ? partial.action
      : 'navigate';
  const isOverlay = action === 'open-overlay' || action === 'swap-overlay';
  const overlayPosition: PrototypeOverlayPosition | undefined = isOverlay
    ? partial.overlayPosition !== undefined &&
      PROTOTYPE_OVERLAY_POSITIONS.includes(partial.overlayPosition)
      ? partial.overlayPosition
      : action === 'open-overlay'
        ? 'center'
        : undefined
    : undefined;
  const overlayOffset: Vec2 | undefined =
    isOverlay &&
    partial.overlayOffset !== undefined &&
    Number.isFinite(partial.overlayOffset.x) &&
    Number.isFinite(partial.overlayOffset.y)
      ? { x: Math.round(partial.overlayOffset.x), y: Math.round(partial.overlayOffset.y) }
      : undefined;
  const closeOnOutsideClick =
    action === 'open-overlay'
      ? (partial.closeOnOutsideClick ?? true)
      : action === 'swap-overlay'
        ? partial.closeOnOutsideClick
        : undefined;
  const backdropOpacity =
    action === 'open-overlay'
      ? Math.max(
          0,
          Math.min(
            1,
            Number.isFinite(partial.backdropOpacity) ? (partial.backdropOpacity as number) : 0.35,
          ),
        )
      : action === 'swap-overlay' && Number.isFinite(partial.backdropOpacity)
        ? Math.max(0, Math.min(1, partial.backdropOpacity as number))
        : undefined;
  const backdropBlur =
    isOverlay && typeof partial.backdropBlur === 'number' && Number.isFinite(partial.backdropBlur)
      ? Math.max(0, Math.min(64, Math.round(partial.backdropBlur)))
      : undefined;
  const preserveScrollPosition =
    action === 'navigate' && partial.preserveScrollPosition === true ? true : undefined;
  const delayMs = trigger === 'after-delay' ? clampDelayMs(partial.delayMs ?? 800) : undefined;
  const keyTrigger =
    trigger === 'key-down'
      ? partial.keyTrigger?.trim()
        ? partial.keyTrigger.trim()
        : 'Enter'
      : undefined;
  const dragDirection: PrototypeDragDirection | undefined =
    trigger === 'drag'
      ? partial.dragDirection !== undefined && PROTOTYPE_DRAG_DIRECTIONS.includes(partial.dragDirection)
        ? partial.dragDirection
        : 'any'
      : undefined;
  const dragThresholdPx =
    trigger === 'drag'
      ? Math.max(8, Math.min(600, Math.round(Number.isFinite(partial.dragThresholdPx) ? (partial.dragThresholdPx as number) : 40)))
      : undefined;
  const scrollThresholdPx =
    trigger === 'scroll-threshold'
      ? Math.max(0, Math.min(20000, Math.round(Number.isFinite(partial.scrollThresholdPx) ? (partial.scrollThresholdPx as number) : 80)))
      : undefined;
  const scrollDirection: PrototypeScrollThresholdDirection | undefined =
    trigger === 'scroll-threshold'
      ? partial.scrollDirection !== undefined &&
        PROTOTYPE_SCROLL_THRESHOLD_DIRECTIONS.includes(partial.scrollDirection)
        ? partial.scrollDirection
        : 'down'
      : undefined;
  const targetId =
    actionNeedsTargetFrame(action) || action === 'scroll-to' || action === 'play-motion'
      ? partial.targetId
      : undefined;
  const motionClipId = action === 'play-motion' ? partial.motionClipId : undefined;
  const motionPlayMode: PrototypeMotionPlayMode | undefined =
    action === 'play-motion'
      ? partial.motionPlayMode !== undefined &&
        PROTOTYPE_MOTION_PLAY_MODES.includes(partial.motionPlayMode)
        ? partial.motionPlayMode
        : 'toggle'
      : undefined;
  const url = action === 'open-url' ? (partial.url ?? 'https://') : undefined;
  const variableId = action === 'set-variable' ? partial.variableId : undefined;
  const variableOp: PrototypeVariableOp | undefined =
    action === 'set-variable'
      ? partial.variableOp !== undefined && PROTOTYPE_VARIABLE_OPS.includes(partial.variableOp)
        ? partial.variableOp
        : 'set'
      : undefined;
  const variableValue = action === 'set-variable' ? partial.variableValue : undefined;
  const conditionVariableId = action === 'conditional' ? partial.conditionVariableId : undefined;
  const conditionOp: PrototypeConditionOp | undefined =
    action === 'conditional'
      ? partial.conditionOp !== undefined && PROTOTYPE_CONDITION_OPS.includes(partial.conditionOp)
        ? partial.conditionOp
        : 'eq'
      : undefined;
  const conditionValue = action === 'conditional' ? partial.conditionValue : undefined;
  const thenAction =
    action === 'conditional' ? normalizeConditionalBranch(partial.thenAction) : undefined;
  const elseAction =
    action === 'conditional' ? normalizeConditionalBranch(partial.elseAction) : undefined;

  return {
    id: partial.id && partial.id.length > 0 ? partial.id : createId('int'),
    trigger,
    ...(delayMs === undefined ? {} : { delayMs }),
    ...(keyTrigger === undefined ? {} : { keyTrigger }),
    ...(dragDirection === undefined ? {} : { dragDirection }),
    ...(dragThresholdPx === undefined ? {} : { dragThresholdPx }),
    ...(scrollThresholdPx === undefined ? {} : { scrollThresholdPx }),
    ...(scrollDirection === undefined ? {} : { scrollDirection }),
    action,
    ...(targetId === undefined ? {} : { targetId }),
    ...(motionClipId === undefined ? {} : { motionClipId }),
    ...(motionPlayMode === undefined ? {} : { motionPlayMode }),
    ...(overlayPosition === undefined ? {} : { overlayPosition }),
    ...(overlayOffset === undefined ? {} : { overlayOffset }),
    ...(closeOnOutsideClick === undefined ? {} : { closeOnOutsideClick }),
    ...(backdropOpacity === undefined ? {} : { backdropOpacity }),
    ...(backdropBlur === undefined ? {} : { backdropBlur }),
    ...(preserveScrollPosition === undefined ? {} : { preserveScrollPosition }),
    ...(url === undefined ? {} : { url }),
    ...(variableId === undefined ? {} : { variableId }),
    ...(variableOp === undefined ? {} : { variableOp }),
    ...(variableValue === undefined ? {} : { variableValue }),
    ...(conditionVariableId === undefined ? {} : { conditionVariableId }),
    ...(conditionOp === undefined ? {} : { conditionOp }),
    ...(conditionValue === undefined ? {} : { conditionValue }),
    ...(thenAction === undefined ? {} : { thenAction }),
    ...(elseAction === undefined ? {} : { elseAction }),
    transition: normalizeTransition(partial.transition),
  };
}

export function createPrototypeFlow(
  startFrameId: NodeId,
  name = 'Flow 1',
  id?: string,
  description?: string,
): PrototypeFlow {
  return {
    id: id && id.length > 0 ? id : createId('flow'),
    name: name.trim().length > 0 ? name.trim() : 'Flow 1',
    startFrameId,
    ...(description !== undefined && description.length > 0 ? { description } : {}),
  };
}

// ------------------------------------------------------------------ Scene Queries

/** Lists all Variant Set frames (`isVariantSet: true`) in the document. */
export function listVariantSets(nodes: NodeMap, rootId: NodeId): FrameNode[] {
  const root = nodes[rootId];
  if (root === undefined) return [];
  const sets: FrameNode[] = [];
  for (const childId of root.children) {
    const child = nodes[childId];
    if (child?.type === 'frame' && child.isVariantSet === true) {
      sets.push(child);
    }
  }
  return sets;
}

/** Lists all direct child variant state frames inside a Variant Set. */
export function listVariantStates(nodes: NodeMap, variantSetId: NodeId): FrameNode[] {
  const setNode = nodes[variantSetId];
  if (setNode === undefined || setNode.type !== 'frame' || setNode.isVariantSet !== true) {
    return [];
  }
  const variants: FrameNode[] = [];
  for (const childId of setNode.children) {
    const child = nodes[childId];
    if (child?.type === 'frame') variants.push(child);
  }
  return variants;
}

/**
 * If `nodeId` lives inside a Variant Set (either a variant frame itself or a child inside one),
 * returns `{ variantSetId, variantFrameId }`; otherwise returns `null`.
 */
export function owningVariantSet(
  nodes: NodeMap,
  nodeId: NodeId,
): { readonly variantSetId: NodeId; readonly variantFrameId: NodeId | null } | null {
  const node = nodes[nodeId];
  if (node === undefined) return null;
  if (node.type === 'frame' && node.isVariantSet === true) {
    return { variantSetId: node.id, variantFrameId: null };
  }
  const chain: NodeId[] = [nodeId, ...ancestorsOf(nodes, nodeId)];
  for (let i = 0; i < chain.length; i += 1) {
    const cur = nodes[chain[i]!];
    if (cur?.type === 'frame' && cur.isVariantSet === true) {
      const directVariant = i > 0 ? chain[i - 1]! : null;
      return {
        variantSetId: cur.id,
        variantFrameId:
          directVariant !== null && nodes[directVariant]?.type === 'frame' ? directVariant : null,
      };
    }
  }
  return null;
}

/**
 * Lists top-level frames eligible as prototype screens (artboards first, then any
 * root-level non-Variant-Set frames in document order).
 */
export function listPrototypeFrames(nodes: NodeMap, rootId: NodeId): FrameNode[] {
  const root = nodes[rootId];
  if (root === undefined) return [];
  const artboards: FrameNode[] = [];
  const otherFrames: FrameNode[] = [];
  for (const childId of root.children) {
    const child = nodes[childId];
    if (child?.type !== 'frame' || child.isVariantSet === true) continue;
    if (child.isArtboard) artboards.push(child);
    else otherFrames.push(child);
  }
  return artboards.length > 0 ? [...artboards, ...otherFrames] : otherFrames;
}

/** Finds the enclosing top-level prototype frame (artboard/root frame) or variant frame for `nodeId`. */
export function owningPrototypeFrame(
  nodes: NodeMap,
  rootId: NodeId,
  nodeId: NodeId,
): NodeId | null {
  const variantOwner = owningVariantSet(nodes, nodeId);
  if (variantOwner !== null && variantOwner.variantFrameId !== null) {
    return variantOwner.variantFrameId;
  }
  const node = nodes[nodeId];
  if (node === undefined) return null;
  if (node.type === 'frame' && node.parent === rootId) return node.id;
  for (const ancestorId of ancestorsOf(nodes, nodeId)) {
    const ancestor = nodes[ancestorId];
    if (ancestor?.type === 'frame' && ancestor.parent === rootId) return ancestor.id;
  }
  return null;
}

/**
 * Resolves explicit document flows whose start frame still exists, or synthesizes a
 * default flow from the first artboard/top-level frame (or first Variant Set state)
 * when the user presses Present before marking a flow start manually.
 */
export function resolvePrototypeFlows(
  nodes: NodeMap,
  rootId: NodeId,
  flows: PrototypeFlowMap | undefined,
): readonly PrototypeFlow[] {
  const valid: PrototypeFlow[] = [];
  if (flows !== undefined) {
    for (const flow of Object.values(flows)) {
      const target = nodes[flow.startFrameId];
      if (target?.type === 'frame') {
        valid.push(flow);
      }
    }
  }
  if (valid.length > 0) return valid;
  const frames = listPrototypeFrames(nodes, rootId);
  const first = frames[0];
  if (first !== undefined) {
    return [
      {
        id: '__implicit_flow__',
        name: first.name || 'Flow 1',
        startFrameId: first.id,
      },
    ];
  }
  // Fallback: if document only contains Variant Sets, allow presenting the first variant directly.
  const sets = listVariantSets(nodes, rootId);
  for (const set of sets) {
    const variants = listVariantStates(nodes, set.id);
    if (variants[0] !== undefined) {
      return [
        {
          id: `__variant_flow_${set.id}`,
          name: set.name || 'Variant Flow',
          startFrameId: variants[0].id,
        },
      ];
    }
  }
  return [];
}

// ------------------------------------------------------------------ Canvas Noodles & Hit Testing

export interface PrototypeConnection {
  readonly interactionId: string;
  readonly sourceNodeId: NodeId;
  readonly sourceFrameId: NodeId | null;
  readonly targetId: NodeId;
  readonly trigger: PrototypeTrigger;
  readonly action: PrototypeActionType;
  readonly transition: PrototypeTransition;
}

/** Collects every renderable prototype wire in the scene (interactions with a valid target node). */
export function collectPrototypeConnections(
  nodes: NodeMap,
  rootId: NodeId,
): readonly PrototypeConnection[] {
  const result: PrototypeConnection[] = [];
  for (const node of Object.values(nodes)) {
    if (node.id === rootId || !node.visible) continue;
    const list = node.interactions;
    if (list === undefined || list.length === 0) continue;
    const sourceFrameId = owningPrototypeFrame(nodes, rootId, node.id);
    for (const interaction of list) {
      if (interaction.targetId === undefined) continue;
      if (nodes[interaction.targetId] === undefined) continue;
      if (
        !actionNeedsTargetFrame(interaction.action) &&
        interaction.action !== 'scroll-to'
      ) {
        continue;
      }
      result.push({
        interactionId: interaction.id,
        sourceNodeId: node.id,
        sourceFrameId,
        targetId: interaction.targetId,
        trigger: interaction.trigger,
        action: interaction.action,
        transition: interaction.transition,
      });
    }
  }
  return result;
}

/** Screen-space radius of the blue `+` prototype port handle (in CSS px). */
export const PROTOTYPE_HANDLE_RADIUS_PX = 7;

/** World-space center of the selected node's right-edge `+` connector port. */
export function prototypeHandleWorldPosition(nodes: NodeMap, nodeId: NodeId): Vec2 | null {
  const node = nodes[nodeId];
  if (node === undefined) return null;
  const bounds = worldBounds(nodes, nodeId);
  if (bounds === null) return null;
  return {
    x: bounds.x + bounds.width,
    y: bounds.y + bounds.height / 2,
  };
}

export function hitTestPrototypeHandle(
  nodes: NodeMap,
  nodeId: NodeId,
  worldPoint: Vec2,
  zoom: number,
): boolean {
  const port = prototypeHandleWorldPosition(nodes, nodeId);
  if (port === null) return false;
  const hitRadius = (PROTOTYPE_HANDLE_RADIUS_PX + 5) / Math.max(zoom, 0.05);
  const dx = worldPoint.x - port.x;
  const dy = worldPoint.y - port.y;
  return dx * dx + dy * dy <= hitRadius * hitRadius;
}

export interface ConnectionGeometry {
  readonly start: Vec2;
  readonly cp1: Vec2;
  readonly cp2: Vec2;
  readonly end: Vec2;
  readonly midpoint: Vec2;
  /** Unit tangent pointing into `end`, used to draw a crisp arrowhead. */
  readonly endTangent: Vec2;
}

function cubicPoint(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number): Vec2 {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
    y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
  };
}

/**
 * Computes Figma-style smooth cubic Bézier noodle geometry connecting `sourceId`
 * to `targetId` (or an arbitrary world point for a live rubber-band wire).
 */
export function computeConnectionGeometry(
  nodes: NodeMap,
  sourceId: NodeId,
  target: NodeId | Vec2,
): ConnectionGeometry | null {
  const srcBounds = worldBounds(nodes, sourceId);
  if (srcBounds === null) return null;

  let start: Vec2;
  let end: Vec2;
  let startDir: Vec2;
  let endDir: Vec2;

  if (typeof target === 'string') {
    const dstBounds = worldBounds(nodes, target);
    if (dstBounds === null) return null;
    const srcCx = srcBounds.x + srcBounds.width / 2;
    const srcCy = srcBounds.y + srcBounds.height / 2;
    const dstCx = dstBounds.x + dstBounds.width / 2;
    const dstCy = dstBounds.y + dstBounds.height / 2;
    const dx = dstCx - srcCx;
    const dy = dstCy - srcCy;

    const alignedHorizontal =
      Math.abs(dy) < Math.max(32, Math.min(srcBounds.height, dstBounds.height) * 0.55);

    if (Math.abs(dx) >= Math.abs(dy) * 0.45) {
      if (dx >= 0) {
        start = { x: srcBounds.x + srcBounds.width, y: srcCy };
        end = { x: dstBounds.x, y: dstCy };
        startDir = { x: 1, y: 0 };
        endDir = { x: -1, y: 0 };
      } else if (alignedHorizontal) {
        // Return loop (right-to-left on same row, e.g. State 3 -> State 1 or Screen B -> Screen A):
        // arc gracefully underneath so it never overlaps forward center wires or intermediate frames.
        start = { x: srcCx, y: srcBounds.y + srcBounds.height };
        end = { x: dstCx, y: dstBounds.y + dstBounds.height };
        startDir = { x: 0, y: 1 };
        endDir = { x: 0, y: 1 };
      } else {
        start = { x: srcBounds.x, y: srcCy };
        end = { x: dstBounds.x + dstBounds.width, y: dstCy };
        startDir = { x: -1, y: 0 };
        endDir = { x: 1, y: 0 };
      }
    } else if (dy >= 0) {
      start = { x: srcCx, y: srcBounds.y + srcBounds.height };
      end = { x: dstCx, y: dstBounds.y };
      startDir = { x: 0, y: 1 };
      endDir = { x: 0, y: -1 };
    } else {
      start = { x: srcCx, y: srcBounds.y };
      end = { x: dstCx, y: dstBounds.y + dstBounds.height };
      startDir = { x: 0, y: -1 };
      endDir = { x: 0, y: 1 };
    }
  } else {
    start = { x: srcBounds.x + srcBounds.width, y: srcBounds.y + srcBounds.height / 2 };
    end = target;
    startDir = { x: target.x >= start.x - 16 ? 1 : -1, y: 0 };
    endDir = { x: -startDir.x, y: 0 };
  }

  const dist = Math.hypot(end.x - start.x, end.y - start.y);
  const isBottomLoop = startDir.y === 1 && endDir.y === 1;
  const handleLen = isBottomLoop
    ? Math.max(56, Math.min(180, dist * 0.32))
    : Math.max(48, Math.min(240, dist * 0.42));
  const cp1: Vec2 = {
    x: start.x + startDir.x * handleLen,
    y: start.y + startDir.y * handleLen,
  };
  const cp2: Vec2 = {
    x: end.x + endDir.x * handleLen,
    y: end.y + endDir.y * handleLen,
  };
  const midpoint = cubicPoint(start, cp1, cp2, end, 0.5);
  // Tangent near t = 1 (end - cp2), falling back to end - start if degenerate.
  let tx = end.x - cp2.x;
  let ty = end.y - cp2.y;
  let len = Math.hypot(tx, ty);
  if (len < 1e-4) {
    tx = end.x - start.x;
    ty = end.y - start.y;
    len = Math.hypot(tx, ty) || 1;
  }
  return {
    start,
    cp1,
    cp2,
    end,
    midpoint,
    endTangent: { x: tx / len, y: ty / len },
  };
}

/** Hit-tests rendered cubic Bézier noodles in world space. */
export function hitTestPrototypeConnection(
  nodes: NodeMap,
  connections: readonly PrototypeConnection[],
  worldPoint: Vec2,
  toleranceWorld: number,
): PrototypeConnection | null {
  const tolSq = toleranceWorld * toleranceWorld;
  let best: PrototypeConnection | null = null;
  let bestDistSq = tolSq;
  const SAMPLES = 24;

  for (const conn of connections) {
    const geom = computeConnectionGeometry(nodes, conn.sourceNodeId, conn.targetId);
    if (geom === null) continue;
    let prev = geom.start;
    for (let i = 1; i <= SAMPLES; i += 1) {
      const cur = cubicPoint(geom.start, geom.cp1, geom.cp2, geom.end, i / SAMPLES);
      const vx = cur.x - prev.x;
      const vy = cur.y - prev.y;
      const lenSq = vx * vx + vy * vy;
      const t =
        lenSq > 1e-6
          ? Math.max(0, Math.min(1, ((worldPoint.x - prev.x) * vx + (worldPoint.y - prev.y) * vy) / lenSq))
          : 0;
      const px = prev.x + t * vx;
      const py = prev.y + t * vy;
      const dSq = (worldPoint.x - px) ** 2 + (worldPoint.y - py) ** 2;
      if (dSq <= bestDistSq) {
        bestDistSq = dSq;
        best = conn;
      }
      prev = cur;
    }
  }
  return best;
}

/**
 * Hit-tests the destination arrowhead/endpoint of existing prototype wires so the user
 * can drag an existing wire endpoint to re-wire to another artboard or drop on empty
 * canvas to detach/delete it (Figma behavior).
 */
export function hitTestPrototypeWireEndpoint(
  nodes: NodeMap,
  connections: readonly PrototypeConnection[],
  worldPoint: Vec2,
  toleranceWorld: number,
  preferredInteractionId?: string | null,
): PrototypeConnection | null {
  const tolSq = toleranceWorld * toleranceWorld;
  let best: PrototypeConnection | null = null;
  let bestDistSq = tolSq;
  for (const conn of connections) {
    const geom = computeConnectionGeometry(nodes, conn.sourceNodeId, conn.targetId);
    if (geom === null) continue;
    const dx = worldPoint.x - geom.end.x;
    const dy = worldPoint.y - geom.end.y;
    const dSq = dx * dx + dy * dy;
    if (dSq <= tolSq) {
      if (conn.interactionId === preferredInteractionId) return conn;
      if (dSq <= bestDistSq) {
        bestDistSq = dSq;
        best = conn;
      }
    }
  }
  return best;
}

/** Computes world-space rect for a Flow starting-point badge sitting above its artboard. */
export function flowBadgeWorldRect(
  nodes: NodeMap,
  flow: PrototypeFlow,
  zoom: number,
): Rect | null {
  const bounds = worldBounds(nodes, flow.startFrameId);
  if (bounds === null) return null;
  const px = 1 / Math.max(zoom, 0.05);
  const height = 22 * px;
  const gap = 26 * px;
  const width = Math.max(76, 32 + flow.name.length * 7) * px;
  return {
    x: bounds.x,
    y: bounds.y - gap - height,
    width,
    height,
  };
}

export function hitTestFlowBadge(
  nodes: NodeMap,
  flows: PrototypeFlowMap | undefined,
  worldPoint: Vec2,
  zoom: number,
): PrototypeFlow | null {
  if (flows === undefined) return null;
  for (const flow of Object.values(flows)) {
    const rect = flowBadgeWorldRect(nodes, flow, zoom);
    if (rect === null) continue;
    if (
      worldPoint.x >= rect.x &&
      worldPoint.x <= rect.x + rect.width &&
      worldPoint.y >= rect.y &&
      worldPoint.y <= rect.y + rect.height
    ) {
      return flow;
    }
  }
  return null;
}

// ------------------------------------------------------------------ Easing & Smart Animate

export function evaluateEasing(easing: PrototypeEasing, rawT: number): number {
  const t = Math.max(0, Math.min(1, rawT));
  if (t === 0 || t === 1) return t;
  switch (easing) {
    case 'linear':
      return t;
    case 'ease-in':
      return t * t * t;
    case 'ease-out': {
      const inv = 1 - t;
      return 1 - inv * inv * inv;
    }
    case 'ease-in-out':
      return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    case 'spring': {
      // Smooth critically/lightly underdamped spring curve normalized to 0..1.
      const decay = Math.exp(-6.5 * t);
      const osc = Math.cos(10.5 * t);
      const raw = 1 - decay * osc;
      // Blend cleanly to exact 1.0 near end so there is no snap at t=1.
      const tail = t > 0.85 ? (t - 0.85) / 0.15 : 0;
      return raw * (1 - tail) + tail;
    }
  }
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const cleaned = hex.trim().replace(/^#/, '');
  if (cleaned.length === 3) {
    const r = Number.parseInt(cleaned[0]! + cleaned[0]!, 16);
    const g = Number.parseInt(cleaned[1]! + cleaned[1]!, 16);
    const b = Number.parseInt(cleaned[2]! + cleaned[2]!, 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
  }
  if (cleaned.length !== 6) return null;
  const r = Number.parseInt(cleaned.slice(0, 2), 16);
  const g = Number.parseInt(cleaned.slice(2, 4), 16);
  const b = Number.parseInt(cleaned.slice(4, 6), 16);
  return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${clampByte(r)}${clampByte(g)}${clampByte(b)}`;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpHexColor(colorA: string, colorB: string, t: number): string {
  const c1 = parseHexRgb(colorA);
  const c2 = parseHexRgb(colorB);
  if (c1 === null || c2 === null) return t < 0.5 ? colorA : colorB;
  return rgbToHex(lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t));
}

function interpolateFills(
  fromFills: readonly Paint[],
  toFills: readonly Paint[],
  t: number,
): readonly Paint[] {
  const fromFirst = fromFills[0];
  const toFirst = toFills[0];
  if (fromFirst?.type === 'solid' && toFirst?.type === 'solid') {
    const solid: SolidPaint = {
      type: 'solid',
      color: lerpHexColor(fromFirst.color, toFirst.color, t),
      opacity: Math.max(0, Math.min(1, lerp(fromFirst.opacity, toFirst.opacity, t))),
    };
    return [solid, ...toFills.slice(1)];
  }
  if (
    fromFirst?.type === 'gradient' &&
    toFirst?.type === 'gradient' &&
    fromFirst.gradient.type === toFirst.gradient.type
  ) {
    const maxStops = Math.max(fromFirst.stops.length, toFirst.stops.length);
    const stops = Array.from({ length: maxStops }, (_, idx) => {
      const a = fromFirst.stops[Math.min(idx, fromFirst.stops.length - 1)]!;
      const b = toFirst.stops[Math.min(idx, toFirst.stops.length - 1)]!;
      return {
        position: Math.max(0, Math.min(1, lerp(a.position, b.position, t))),
        color: lerpHexColor(a.color, b.color, t),
        alpha: Math.max(0, Math.min(1, lerp(a.alpha, b.alpha, t))),
      };
    });
    const gradient: GradientPaint['gradient'] =
      fromFirst.gradient.type === 'linear' && toFirst.gradient.type === 'linear'
        ? {
            type: 'linear',
            start: {
              x: lerp(fromFirst.gradient.start.x, toFirst.gradient.start.x, t),
              y: lerp(fromFirst.gradient.start.y, toFirst.gradient.start.y, t),
            },
            end: {
              x: lerp(fromFirst.gradient.end.x, toFirst.gradient.end.x, t),
              y: lerp(fromFirst.gradient.end.y, toFirst.gradient.end.y, t),
            },
          }
        : fromFirst.gradient.type === 'radial' && toFirst.gradient.type === 'radial'
          ? {
              type: 'radial',
              center: {
                x: lerp(fromFirst.gradient.center.x, toFirst.gradient.center.x, t),
                y: lerp(fromFirst.gradient.center.y, toFirst.gradient.center.y, t),
              },
              radius: Math.max(0.01, lerp(fromFirst.gradient.radius, toFirst.gradient.radius, t)),
            }
          : toFirst.gradient;
    const interp: GradientPaint = {
      type: 'gradient',
      gradient,
      stops,
      opacity: Math.max(0, Math.min(1, lerp(fromFirst.opacity, toFirst.opacity, t))),
    };
    return [interp, ...toFills.slice(1)];
  }
  return t < 0.5 ? fromFills : toFills;
}

function interpolateStrokes(
  fromStrokes: readonly Stroke[],
  toStrokes: readonly Stroke[],
  t: number,
): readonly Stroke[] {
  const fromFirst = fromStrokes[0];
  const toFirst = toStrokes[0];
  if (fromFirst !== undefined && toFirst !== undefined) {
    const stroke: Stroke = {
      color: lerpHexColor(fromFirst.color, toFirst.color, t),
      width: Math.max(0, lerp(fromFirst.width, toFirst.width, t)),
      align: t < 0.5 ? fromFirst.align : toFirst.align,
    };
    return [stroke, ...toStrokes.slice(1)];
  }
  if (fromFirst !== undefined && toFirst === undefined) {
    return [{ ...fromFirst, width: Math.max(0, fromFirst.width * (1 - t)) }];
  }
  if (fromFirst === undefined && toFirst !== undefined) {
    return [{ ...toFirst, width: Math.max(0, toFirst.width * t) }];
  }
  return toStrokes;
}

function interpolateCornerRadii(
  fromNode: SceneNode,
  toNode: SceneNode,
  t: number,
): CornerRadii | undefined {
  if (fromNode.cornerRadii === undefined && toNode.cornerRadii === undefined) return undefined;
  const a: CornerRadii = fromNode.cornerRadii ?? [
    fromNode.cornerRadius,
    fromNode.cornerRadius,
    fromNode.cornerRadius,
    fromNode.cornerRadius,
  ];
  const b: CornerRadii = toNode.cornerRadii ?? [
    toNode.cornerRadius,
    toNode.cornerRadius,
    toNode.cornerRadius,
    toNode.cornerRadius,
  ];
  return [
    Math.max(0, lerp(a[0], b[0], t)),
    Math.max(0, lerp(a[1], b[1], t)),
    Math.max(0, lerp(a[2], b[2], t)),
    Math.max(0, lerp(a[3], b[3], t)),
  ];
}

function interpolateEffects(
  fromEffects: NodeEffects | undefined,
  toEffects: NodeEffects | undefined,
  t: number,
): NodeEffects | undefined {
  if (fromEffects === undefined && toEffects === undefined) return undefined;
  const aShadow = fromEffects?.dropShadow;
  const bShadow = toEffects?.dropShadow;
  const dropShadow =
    aShadow !== undefined && bShadow !== undefined
      ? {
          x: lerp(aShadow.x, bShadow.x, t),
          y: lerp(aShadow.y, bShadow.y, t),
          blur: Math.max(0, lerp(aShadow.blur, bShadow.blur, t)),
          opacity: Math.max(0, Math.min(1, lerp(aShadow.opacity, bShadow.opacity, t))),
          color: lerpHexColor(aShadow.color, bShadow.color, t),
          visible: t < 0.5 ? aShadow.visible : bShadow.visible,
        }
      : t < 0.5
        ? aShadow
        : bShadow;
  const aBlur = fromEffects?.layerBlur;
  const bBlur = toEffects?.layerBlur;
  const layerBlur =
    aBlur !== undefined && bBlur !== undefined
      ? {
          radius: Math.max(0, lerp(aBlur.radius, bBlur.radius, t)),
          visible: aBlur.visible || bBlur.visible,
        }
      : aBlur !== undefined
        ? { radius: Math.max(0, aBlur.radius * (1 - t)), visible: aBlur.visible }
        : bBlur !== undefined
          ? { radius: Math.max(0, bBlur.radius * t), visible: bBlur.visible }
          : undefined;
  const aBg = fromEffects?.backgroundBlur;
  const bBg = toEffects?.backgroundBlur;
  const backgroundBlur =
    aBg !== undefined && bBg !== undefined
      ? {
          radius: Math.max(0, lerp(aBg.radius, bBg.radius, t)),
          ...(aBg.brightness !== undefined || bBg.brightness !== undefined
            ? { brightness: lerp(aBg.brightness ?? 100, bBg.brightness ?? 100, t) }
            : {}),
          ...(aBg.saturation !== undefined || bBg.saturation !== undefined
            ? { saturation: lerp(aBg.saturation ?? 100, bBg.saturation ?? 100, t) }
            : {}),
          ...(aBg.opacity !== undefined || bBg.opacity !== undefined
            ? { opacity: lerp(aBg.opacity ?? 100, bBg.opacity ?? 100, t) }
            : {}),
          visible: aBg.visible || bBg.visible,
        }
      : aBg !== undefined
        ? {
            ...aBg,
            radius: Math.max(0, aBg.radius * (1 - t)),
            visible: aBg.visible,
          }
        : bBg !== undefined
          ? {
              ...bBg,
              radius: Math.max(0, bBg.radius * t),
              visible: bBg.visible,
            }
          : undefined;
  return {
    ...(dropShadow === undefined ? {} : { dropShadow }),
    ...(layerBlur === undefined ? {} : { layerBlur }),
    ...(backgroundBlur === undefined ? {} : { backgroundBlur }),
  };
}

// ------------------------------------------------------------------ Vector Path Morphing (v56.0)

/**
 * Converts an Ellipse box into its exact 4-point cubic Bézier closed contour in local coordinates.
 * Matches `bezierEllipseContour` (Left → Top → Right → Bottom, clockwise) 1:1 so morphing an
 * Ellipse into a Node-Edited Path (e.g. water-droplet knob) NEVER twists or spins 90 degrees!
 */
export function ellipseToPathContour(width: number, height: number): PathContour {
  return bezierEllipseContour({ size: { width, height } });
}

/** Converts a Rect box into a 4-point closed contour in local coordinates. */
export function rectToPathContour(width: number, height: number): PathContour {
  return {
    closed: true,
    points: [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: width, y: height },
      { x: 0, y: height },
    ],
  };
}

function isMorphableShapeNode(node: SceneNode): boolean {
  return node.type === 'path' || node.type === 'ellipse' || node.type === 'rect';
}

function contoursForMorphNode(node: SceneNode): readonly PathContour[] {
  if (node.type === 'path') return node.contours;
  if (node.type === 'ellipse') return [bezierEllipseContour(node)];
  if (node.type === 'rect') {
    const hasRadius =
      node.cornerRadius > 0 || (node.cornerRadii?.some((r) => r > 0) ?? false);
    return [hasRadius ? roundedRectContour(node) : rectToPathContour(node.size.width, node.size.height)];
  }
  return [];
}

function midpointVec(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * Exact de Casteljau midpoint subdivision (t = 0.5) of a cubic Bézier segment `(p0, c1, c2, p3)`,
 * producing updated handles for `p0` and `p3` plus the new split anchor `mid` without altering
 * the rendered geometric curve by even a sub-pixel.
 */
function subdivideCubicAtHalf(
  p0: Vec2,
  c1: Vec2,
  c2: Vec2,
  p3: Vec2,
): {
  readonly leftOut: Vec2;
  readonly mid: PathPoint;
  readonly rightIn: Vec2;
} {
  const m01 = midpointVec(p0, c1);
  const m12 = midpointVec(c1, c2);
  const m23 = midpointVec(c2, p3);
  const m012 = midpointVec(m01, m12);
  const m123 = midpointVec(m12, m23);
  const midPt = midpointVec(m012, m123);
  return {
    leftOut: m01,
    mid: {
      x: midPt.x,
      y: midPt.y,
      handleIn: m012,
      handleOut: m123,
    },
    rightIn: m23,
  };
}

/**
 * Subdivides the longest segment repeatedly via exact de Casteljau splitting until `contour`
 * has `targetCount` points, enabling smooth Bézier morphing even when a user added anchor points
 * in Node Edit on one state!
 */
export function resampleContourToCount(contour: PathContour, targetCount: number): PathContour {
  if (contour.points.length === 0 || contour.points.length >= targetCount) return contour;
  const pts: PathPoint[] = contour.points.map((p) => ({
    x: p.x,
    y: p.y,
    ...(p.handleIn === undefined ? {} : { handleIn: { ...p.handleIn } }),
    ...(p.handleOut === undefined ? {} : { handleOut: { ...p.handleOut } }),
  }));

  while (pts.length < targetCount) {
    const segCount = contour.closed ? pts.length : pts.length - 1;
    if (segCount <= 0) break;
    let bestIdx = 0;
    let bestLen = -1;
    for (let i = 0; i < segCount; i += 1) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      const c1 = a.handleOut ?? a;
      const c2 = b.handleIn ?? b;
      const chord = Math.hypot(b.x - a.x, b.y - a.y);
      const poly =
        Math.hypot(c1.x - a.x, c1.y - a.y) +
        Math.hypot(c2.x - c1.x, c2.y - c1.y) +
        Math.hypot(b.x - c2.x, b.y - c2.y);
      const estLen = (chord + poly) / 2;
      if (estLen > bestLen) {
        bestLen = estLen;
        bestIdx = i;
      }
    }
    const nextIdx = (bestIdx + 1) % pts.length;
    const a = pts[bestIdx]!;
    const b = pts[nextIdx]!;
    const c1 = a.handleOut ?? { x: a.x, y: a.y };
    const c2 = b.handleIn ?? { x: b.x, y: b.y };
    const split = subdivideCubicAtHalf(a, c1, c2, b);
    pts[bestIdx] = { ...a, handleOut: split.leftOut };
    pts[nextIdx] = { ...b, handleIn: split.rightIn };
    pts.splice(bestIdx + 1, 0, split.mid);
  }
  return { closed: contour.closed, points: pts };
}

function reversePathPoints(points: readonly PathPoint[]): PathPoint[] {
  const n = points.length;
  const reversed: PathPoint[] = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    const p = points[i]!;
    reversed.push({
      x: p.x,
      y: p.y,
      ...(p.handleOut === undefined ? {} : { handleIn: { ...p.handleOut } }),
      ...(p.handleIn === undefined ? {} : { handleOut: { ...p.handleIn } }),
    });
  }
  return reversed;
}

/**
 * Aligns closed contour `b` to `a` by choosing the cyclic rotation (and optional winding reversal)
 * that minimizes total squared anchor travel distance, preventing 90° spins or bowtie twists.
 */
function alignClosedContourToTarget(a: PathContour, b: PathContour): PathContour {
  const n = a.points.length;
  if (!a.closed || !b.closed || n <= 1 || b.points.length !== n) return b;
  const candidates: readonly (readonly PathPoint[])[] = [b.points, reversePathPoints(b.points)];
  let bestPoints: readonly PathPoint[] = b.points;
  let bestOffset = 0;
  let bestCost = Number.POSITIVE_INFINITY;

  for (const cand of candidates) {
    for (let offset = 0; offset < n; offset += 1) {
      let cost = 0;
      for (let i = 0; i < n; i += 1) {
        const pa = a.points[i]!;
        const pb = cand[(i + offset) % n]!;
        const dx = pb.x - pa.x;
        const dy = pb.y - pa.y;
        cost += dx * dx + dy * dy;
      }
      if (cost < bestCost - 1e-6) {
        bestCost = cost;
        bestPoints = cand;
        bestOffset = offset;
      }
    }
  }

  if (bestPoints === b.points && bestOffset === 0) return b;
  const rotated: PathPoint[] = [];
  for (let i = 0; i < n; i += 1) {
    rotated.push(bestPoints[(i + bestOffset) % n]!);
  }
  return { closed: b.closed, points: rotated };
}

/**
 * Smoothly interpolates two vector contour lists point-by-point and handle-by-handle.
 * Handles differing anchor counts automatically via exact de Casteljau resampling and aligns
 * closed contour start-index / winding to prevent twisting.
 */
export function interpolatePathContours(
  fromContours: readonly PathContour[],
  toContours: readonly PathContour[],
  t: number,
): readonly PathContour[] {
  const count = Math.min(fromContours.length, toContours.length);
  if (count === 0) return t < 0.5 ? fromContours : toContours;

  const out: PathContour[] = [];
  for (let ci = 0; ci < count; ci += 1) {
    const rawA = fromContours[ci]!;
    const rawB = toContours[ci]!;
    const targetPts = Math.max(rawA.points.length, rawB.points.length);
    const a = resampleContourToCount(rawA, targetPts);
    const bResampled = resampleContourToCount(rawB, targetPts);
    const b = alignClosedContourToTarget(a, bResampled);
    const points: PathPoint[] = [];
    for (let pi = 0; pi < targetPts; pi += 1) {
      const pa = a.points[pi]!;
      const pb = b.points[pi]!;
      const hasIn = pa.handleIn !== undefined || pb.handleIn !== undefined;
      const hasOut = pa.handleOut !== undefined || pb.handleOut !== undefined;
      const aIn = pa.handleIn ?? { x: pa.x, y: pa.y };
      const bIn = pb.handleIn ?? { x: pb.x, y: pb.y };
      const aOut = pa.handleOut ?? { x: pa.x, y: pa.y };
      const bOut = pb.handleOut ?? { x: pb.x, y: pb.y };
      points.push({
        x: lerp(pa.x, pb.x, t),
        y: lerp(pa.y, pb.y, t),
        ...(hasIn
          ? { handleIn: { x: lerp(aIn.x, bIn.x, t), y: lerp(aIn.y, bIn.y, t) } }
          : {}),
        ...(hasOut
          ? { handleOut: { x: lerp(aOut.x, bOut.x, t), y: lerp(aOut.y, bOut.y, t) } }
          : {}),
      });
    }
    out.push({ closed: t < 0.5 ? a.closed : b.closed, points });
  }
  return out;
}

export interface SmartAnimateFrame {
  readonly nodes: NodeMap;
  readonly frameId: NodeId;
}

/**
 * Produces an ephemeral interpolated `NodeMap` between `fromFrameId` and `toFrameId`
 * at eased progress `t` (0..1) for Figma-grade Smart Animate:
 * - Matching layers (same `name` and `type`, OR cross-morphable vector shapes `path`/`ellipse`/`rect`)
 *   smoothly interpolate position, size, rotation, opacity, uniform & per-corner radii, solid/gradient
 *   fills, strokes, dropShadow/layerBlur effects, text color/size, and full cubic Bézier path contours!
 * - Unmatched destination layers fade in (`opacity * t`).
 * - Unmatched source subtrees (including Groups & nested Frames) deeply clone and fade out (`opacity * (1 - t)`).
 */
/**
 * Interpolates a single matched pair of nodes (`fromNode` -> `toNode`) at eased progress `t` (0..1).
 * Shared by Screen Smart Animate and In-Place Keyframe Motion Timelines (v57.0).
 * Supports position, size, rotation, opacity, uniform & independent cornerRadii, solid & gradient
 * fills, strokes, dropShadow/layerBlur effects, TextNode color/fontSize, and full cubic Bézier
 * vector path morphing (`Path <-> Path`, `Ellipse <-> Path`, `Rect <-> Path`).
 */
export function interpolateSceneNode(
  fromNode: SceneNode,
  toNode: SceneNode,
  easedT: number,
): SceneNode {
  const t = Math.max(0, Math.min(1, easedT));
  const nextCornerRadii = interpolateCornerRadii(fromNode, toNode, t);
  const nextEffects = interpolateEffects(fromNode.effects, toNode.effects, t);
  const baseProps = {
    position: {
      x: lerp(fromNode.position.x, toNode.position.x, t),
      y: lerp(fromNode.position.y, toNode.position.y, t),
    },
    size: {
      width: Math.max(0, lerp(fromNode.size.width, toNode.size.width, t)),
      height: Math.max(0, lerp(fromNode.size.height, toNode.size.height, t)),
    },
    rotation: lerp(fromNode.rotation, toNode.rotation, t),
    opacity: Math.max(0, Math.min(1, lerp(fromNode.opacity, toNode.opacity, t))),
    cornerRadius: Math.max(0, lerp(fromNode.cornerRadius, toNode.cornerRadius, t)),
    ...(nextCornerRadii === undefined ? {} : { cornerRadii: nextCornerRadii }),
    fills: interpolateFills(fromNode.fills, toNode.fills, t),
    strokes: interpolateStrokes(fromNode.strokes, toNode.strokes, t),
    ...(nextEffects === undefined ? {} : { effects: nextEffects }),
  };

  if (
    (fromNode.type === 'path' || toNode.type === 'path') &&
    isMorphableShapeNode(fromNode) &&
    isMorphableShapeNode(toNode)
  ) {
    const morphedContours = interpolatePathContours(
      contoursForMorphNode(fromNode),
      contoursForMorphNode(toNode),
      t,
    );
    return withPathMirrors({
      ...toNode,
      ...baseProps,
      type: 'path',
      contours: morphedContours,
    } as Omit<PathNode, 'points' | 'closed'>);
  }
  if (fromNode.type === 'text' && toNode.type === 'text') {
    return {
      ...toNode,
      ...baseProps,
      color: lerpHexColor(fromNode.color, toNode.color, t),
      fontSize: Math.max(1, lerp(fromNode.fontSize, toNode.fontSize, t)),
    } as TextNode;
  }
  return {
    ...toNode,
    ...baseProps,
  } as SceneNode;
}

export function computeSmartAnimateFrame(
  nodes: NodeMap,
  fromFrameId: NodeId,
  toFrameId: NodeId,
  easedT: number,
): SmartAnimateFrame | null {
  const fromFrame = nodes[fromFrameId];
  const toFrame = nodes[toFrameId];
  if (fromFrame?.type !== 'frame' || toFrame?.type !== 'frame') return null;

  const t = Math.max(0, Math.min(1, easedT));
  const result: Record<NodeId, SceneNode> = { ...nodes };

  // Build a hierarchical relative path from `rootFrameId` -> `nodeId` (e.g. "Card 1/Title")
  // so layers sharing the same leaf name across different cards (like multiple "Title" layers)
  // match their true counterpart instead of colliding!
  const buildRelativePath = (rootId: NodeId, nodeId: NodeId): string => {
    const parts: string[] = [];
    let cur: NodeId | null = nodeId;
    while (cur !== null && cur !== rootId) {
      const n: SceneNode | undefined = nodes[cur];
      if (n === undefined) break;
      parts.push(n.name);
      cur = n.parent;
    }
    return parts.reverse().join('/');
  };

  // Index source descendants by:
  // 1) Hierarchical `path::type` (highest priority — disambiguates repeated names like `Card 1/Title` vs `Card 2/Title`)
  // 2) Hierarchical morphable shape `path::__shape__`
  // 3) Flat `name::type` queue (fallback when a layer was reparented between screens)
  // 4) Flat morphable shape `name::__shape__` queue
  const fromByPathKey = new Map<string, SceneNode[]>();
  const fromShapeByPath = new Map<string, SceneNode[]>();
  const fromByFlatKey = new Map<string, SceneNode[]>();
  const fromShapeByFlatName = new Map<string, SceneNode[]>();
  const pushMap = (map: Map<string, SceneNode[]>, key: string, n: SceneNode) => {
    const arr = map.get(key);
    if (arr !== undefined) arr.push(n);
    else map.set(key, [n]);
  };
  const fromDescIds = descendantsOf(nodes, fromFrameId, false);
  for (const id of fromDescIds) {
    const n = nodes[id];
    if (n === undefined) continue;
    const relPath = buildRelativePath(fromFrameId, id);
    pushMap(fromByPathKey, `${relPath}::${n.type}`, n);
    pushMap(fromByFlatKey, `${n.name}::${n.type}`, n);
    if (isMorphableShapeNode(n)) {
      pushMap(fromShapeByPath, relPath, n);
      pushMap(fromShapeByFlatName, n.name, n);
    }
  }

  const matchedFromIds = new Set<NodeId>();
  const claimUnused = (list: readonly SceneNode[] | undefined): SceneNode | undefined => {
    if (list === undefined) return undefined;
    for (const candidate of list) {
      if (!matchedFromIds.has(candidate.id)) return candidate;
    }
    return undefined;
  };

  const toDescIds = descendantsOf(nodes, toFrameId, false);
  const toMatchedPairs = new Map<NodeId, SceneNode>();

  // Pass 1: Strict hierarchical matches first so reparented flat fallbacks never steal a sibling's true match.
  for (const id of toDescIds) {
    const toNode = nodes[id];
    if (toNode === undefined) continue;
    const relPath = buildRelativePath(toFrameId, id);
    let fromNode = claimUnused(fromByPathKey.get(`${relPath}::${toNode.type}`));
    if (fromNode === undefined && isMorphableShapeNode(toNode)) {
      fromNode = claimUnused(fromShapeByPath.get(relPath));
    }
    if (fromNode !== undefined) {
      matchedFromIds.add(fromNode.id);
      toMatchedPairs.set(id, fromNode);
    }
  }

  // Pass 2: Flat `name::type` / morphable shape fallback for layers moved across parent containers.
  for (const id of toDescIds) {
    if (toMatchedPairs.has(id)) continue;
    const toNode = nodes[id];
    if (toNode === undefined) continue;
    let fromNode = claimUnused(fromByFlatKey.get(`${toNode.name}::${toNode.type}`));
    if (fromNode === undefined && isMorphableShapeNode(toNode)) {
      fromNode = claimUnused(fromShapeByFlatName.get(toNode.name));
    }
    if (fromNode !== undefined) {
      matchedFromIds.add(fromNode.id);
      toMatchedPairs.set(id, fromNode);
    }
  }

  for (const id of toDescIds) {
    const toNode = nodes[id];
    if (toNode === undefined) continue;
    const fromNode = toMatchedPairs.get(id);
    if (fromNode !== undefined) {
      result[id] = interpolateSceneNode(fromNode, toNode, t);
    } else {
      // Unmatched destination layer fades in smoothly.
      result[id] = {
        ...toNode,
        opacity: Math.max(0, Math.min(1, toNode.opacity * t)),
      } as SceneNode;
    }
  }

  // Deeply clone unmatched top-level subtrees of `fromFrame` so Groups and nested
  // Frames fade out intact with valid remapped parent/child ids.
  const cloneSubtreeForFadeOut = (
    srcId: NodeId,
    parentId: NodeId,
    fadeMultiplier: number,
  ): NodeId | null => {
    const srcNode = nodes[srcId];
    if (srcNode === undefined || !srcNode.visible) return null;
    const ghostId = `__sa_out_${srcId}`;
    const clonedChildren: NodeId[] = [];
    for (const childId of srcNode.children) {
      const cid = cloneSubtreeForFadeOut(childId, ghostId, 1);
      if (cid !== null) clonedChildren.push(cid);
    }
    const rawGhost = {
      ...srcNode,
      id: ghostId,
      parent: parentId,
      children: clonedChildren,
      opacity: Math.max(0, Math.min(1, srcNode.opacity * fadeMultiplier)),
    };
    result[ghostId] =
      srcNode.type === 'path'
        ? withPathMirrors(rawGhost as Omit<PathNode, 'points' | 'closed'>)
        : (rawGhost as SceneNode);
    return ghostId;
  };

  const fadingOutIds: NodeId[] = [];
  if (t < 0.999) {
    for (const childId of fromFrame.children) {
      if (matchedFromIds.has(childId)) continue;
      const ghostId = cloneSubtreeForFadeOut(childId, toFrameId, 1 - t);
      if (ghostId !== null) fadingOutIds.push(ghostId);
    }
  }

  const frameCornerRadii = interpolateCornerRadii(fromFrame, toFrame, t);
  const frameEffects = interpolateEffects(fromFrame.effects, toFrame.effects, t);
  result[toFrameId] = {
    ...toFrame,
    size: {
      width: Math.max(1, lerp(fromFrame.size.width, toFrame.size.width, t)),
      height: Math.max(1, lerp(fromFrame.size.height, toFrame.size.height, t)),
    },
    cornerRadius: Math.max(0, lerp(fromFrame.cornerRadius, toFrame.cornerRadius, t)),
    ...(frameCornerRadii === undefined ? {} : { cornerRadii: frameCornerRadii }),
    fills: interpolateFills(fromFrame.fills, toFrame.fills, t),
    strokes: interpolateStrokes(fromFrame.strokes, toFrame.strokes, t),
    ...(frameEffects === undefined ? {} : { effects: frameEffects }),
    children: [...fadingOutIds, ...toFrame.children],
  };

  return { nodes: result, frameId: toFrameId };
}

/** Resolves the effective scroll pinning behavior of a node, honoring legacy `prototypeFixed`. */
export function effectiveScrollBehavior(node: SceneNode | undefined): PrototypeScrollBehavior {
  if (node === undefined) return 'scroll';
  if (node.scrollBehavior === 'fixed' || node.prototypeFixed === true) return 'fixed';
  if (node.scrollBehavior === 'sticky') return 'sticky';
  return 'scroll';
}

/** Measures the full scrollable content width & height of a frame (excluding fixed-pinned layers). */
export function computeFrameContentSize(
  nodes: NodeMap,
  frameId: NodeId,
): { readonly width: number; readonly height: number } {
  const frame = nodes[frameId];
  if (frame === undefined || frame.type !== 'frame') return { width: 390, height: 844 };
  let maxRight = Math.max(1, frame.size.width);
  let maxBottom = Math.max(1, frame.size.height);
  const mode = frame.overflowScroll ?? 'none';
  const layoutMode = frame.layoutMode ?? 'none';
  // Top-level Auto Layout artboards (which default to `clipsContent: true` in createFrame)
  // and unclipped Auto Layout frames should expose overflowing children for scroll & hit-testing.
  const autoLayoutExpandable =
    layoutMode !== 'none' && (!frame.clipsContent || frame.isArtboard === true);
  const checkX =
    mode === 'horizontal' ||
    mode === 'both' ||
    (autoLayoutExpandable && layoutMode === 'horizontal');
  const checkY =
    mode === 'vertical' ||
    mode === 'both' ||
    (autoLayoutExpandable && layoutMode !== 'horizontal');
  if (checkX || checkY) {
    for (const childId of frame.children) {
      const child = nodes[childId];
      if (child === undefined || !child.visible) continue;
      if (effectiveScrollBehavior(child) === 'fixed') continue;
      if (checkX) maxRight = Math.max(maxRight, child.position.x + child.size.width);
      if (checkY) maxBottom = Math.max(maxBottom, child.position.y + child.size.height);
    }
  }
  return { width: maxRight, height: maxBottom };
}

export interface EffectivePrototypeViewport {
  readonly screenWidth: number;
  readonly screenHeight: number;
  readonly contentScale: number;
  readonly displayScale: number;
  readonly visibleFrameWidth: number;
  readonly visibleFrameHeight: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly maxScrollX: number;
  readonly maxScrollY: number;
  readonly allowScrollX: boolean;
  readonly allowScrollY: boolean;
}

/**
 * Resolves the active Present-mode viewport geometry for any artboard (desktop, tablet,
 * mobile, or tall landing page) with NO hardcoded mobile width cutoff:
 *  - Respects explicit Device presets (or `custom` W×H).
 *  - Respects artboard `viewportHeight` (Fold height) when `device === 'none'`.
 *  - In `fit-width` mode (default for web), fits the artboard width comfortably to the
 *    player stage and lets any artboard taller than the available viewport height scroll
 *    naturally top-to-bottom without squashing tall landing pages into a skinny strip.
 */
/**
 * Smart default Present scale mode when the user has not explicitly saved a scaleMode:
 *  - Tall / scrollable artboards (explicit overflowScroll, fold viewportHeight < height,
 *    or tall portrait landing pages with height > width * 1.35) open in `fit-width` so
 *    they scroll naturally top-to-bottom.
 *  - Standard single-screen artboards (Desktop 1440×1024, slides, wide galleries) open
 *    in `fit` so the entire composition is visible cleanly with zero unwanted scrollbars.
 */
export function resolveInitialPrototypeScaleMode(
  nodes: NodeMap,
  frameId: NodeId | null,
  savedSettings?: Partial<PrototypeSettings> | null,
): PrototypeScaleMode {
  if (
    savedSettings?.scaleMode !== undefined &&
    PROTOTYPE_SCALE_MODES.includes(savedSettings.scaleMode)
  ) {
    return savedSettings.scaleMode;
  }
  const frame = frameId === null ? undefined : nodes[frameId];
  if (frame === undefined || frame.type !== 'frame') return 'fit';
  const overflow = frame.overflowScroll ?? 'none';
  if (overflow !== 'none') return 'fit-width';
  if (
    typeof frame.viewportHeight === 'number' &&
    Number.isFinite(frame.viewportHeight) &&
    frame.viewportHeight > 0 &&
    frame.viewportHeight < frame.size.height - 2
  ) {
    return 'fit-width';
  }
  // Tall scrolling landing pages (e.g. 1440x3200, ratio > 2.2) open in Fit W,
  // while standard single-screen desktop & mobile mockups (1440x1024, 1080x1920, 390x844)
  // open in Fit so the entire screen is visible at once.
  if (frame.size.height > Math.max(1, frame.size.width) * 2.2) {
    return 'fit-width';
  }
  return 'fit';
}

export function resolveEffectiveViewport(
  nodes: NodeMap,
  frameId: NodeId | null,
  settings: PrototypeSettings,
  hostSize: { readonly width: number; readonly height: number },
): EffectivePrototypeViewport {
  const frame = frameId === null ? undefined : nodes[frameId];
  const frameWidth = frame?.type === 'frame' ? Math.max(1, frame.size.width) : 390;
  const frameHeight = frame?.type === 'frame' ? Math.max(1, frame.size.height) : 844;
  const content =
    frameId !== null ? computeFrameContentSize(nodes, frameId) : { width: frameWidth, height: frameHeight };
  const preset = resolveDevicePreset(settings.device, settings.customWidth, settings.customHeight);
  const bezelPadX = preset.bezel === 'none' ? 36 : 88;
  const bezelPadY =
    preset.bezel === 'none' ? 36 : preset.bezel === 'browser' ? 96 : 104;
  const availW = Math.max(160, hostSize.width - bezelPadX);
  const availH = Math.max(160, hostSize.height - bezelPadY);
  const overflow = frame?.type === 'frame' ? (frame.overflowScroll ?? 'none') : 'none';
  const authoredViewportH =
    frame?.type === 'frame' &&
    typeof frame.viewportHeight === 'number' &&
    Number.isFinite(frame.viewportHeight) &&
    frame.viewportHeight > 0
      ? frame.viewportHeight
      : null;

  let screenWidth: number;
  let screenHeight: number;
  let contentScale: number;
  let displayScale: number;

  if (preset.width !== null && preset.height !== null) {
    screenWidth = preset.width;
    screenHeight = preset.height;
    contentScale = screenWidth / frameWidth;
    if (settings.scaleMode === 'actual') {
      displayScale = 1;
    } else if (settings.scaleMode === 'fit-width') {
      // Never upscale fixed device bezels beyond 100% (or beyond stage width),
      // preventing tall mobile frames from ballooning off-screen.
      displayScale = Math.min(1, availW / screenWidth);
    } else if (settings.scaleMode === 'fill') {
      displayScale = Math.max(availW / screenWidth, availH / screenHeight);
    } else {
      displayScale = Math.min(1.5, Math.min(availW / screenWidth, availH / screenHeight));
    }
  } else {
    screenWidth = frameWidth;
    contentScale = 1;
    if (settings.scaleMode === 'fit-width') {
      displayScale = Math.min(1.5, availW / screenWidth);
      const maxFitH = Math.max(200, Math.floor(availH / Math.max(0.05, displayScale)));
      if (authoredViewportH !== null && authoredViewportH < frameHeight) {
        screenHeight = Math.min(authoredViewportH, maxFitH);
      } else {
        screenHeight = Math.min(frameHeight, maxFitH);
      }
    } else if (settings.scaleMode === 'actual') {
      displayScale = 1;
      screenHeight =
        authoredViewportH !== null && authoredViewportH < frameHeight
          ? Math.min(authoredViewportH, availH)
          : Math.min(frameHeight, availH);
    } else if (settings.scaleMode === 'fill') {
      screenHeight =
        authoredViewportH !== null && authoredViewportH < frameHeight
          ? authoredViewportH
          : frameHeight;
      displayScale = Math.max(availW / screenWidth, availH / screenHeight);
    } else {
      // 'fit'
      screenHeight =
        authoredViewportH !== null && authoredViewportH < frameHeight
          ? authoredViewportH
          : frameHeight;
      displayScale = Math.min(1.5, Math.min(availW / screenWidth, availH / screenHeight));
    }
  }

  const visibleFrameWidth = screenWidth / Math.max(0.01, contentScale);
  const visibleFrameHeight = screenHeight / Math.max(0.01, contentScale);

  const allowScrollY =
    overflow === 'vertical' ||
    overflow === 'both' ||
    (authoredViewportH !== null && content.height > visibleFrameHeight + 2) ||
    content.height > visibleFrameHeight + 2;
  const allowScrollX =
    overflow === 'horizontal' ||
    overflow === 'both' ||
    content.width > visibleFrameWidth + 2;

  const maxScrollY = allowScrollY
    ? Math.max(0, Math.round(content.height - visibleFrameHeight))
    : 0;
  const maxScrollX = allowScrollX
    ? Math.max(0, Math.round(content.width - visibleFrameWidth))
    : 0;

  return {
    screenWidth,
    screenHeight,
    contentScale,
    displayScale,
    visibleFrameWidth,
    visibleFrameHeight,
    contentWidth: content.width,
    contentHeight: content.height,
    maxScrollX,
    maxScrollY,
    allowScrollX,
    allowScrollY,
  };
}

/**
 * Produces a lightweight view of `nodes` accounting for:
 *  1. 2D artboard scroll (`scrollOffsetX`, `scrollOffsetY`).
 *  2. Deep `Fixed` pinning (`scrollBehavior === 'fixed' || prototypeFixed === true`) at ANY nesting depth.
 *  3. `Sticky` pinning (`scrollBehavior === 'sticky'` + `stickyOffset`) clamped cleanly to its containing parent.
 *  4. Independent nested scrollable frames (`nestedScrolls` map: `frameId -> { x, y }`) with clipped overflow.
 */
export function buildScrolledFrameNodes(
  nodes: NodeMap,
  frameId: NodeId,
  scrollOffsetY: number,
  scrollOffsetX = 0,
  nestedScrolls?: Readonly<Record<NodeId, Vec2>>,
): NodeMap {
  const frame = nodes[frameId];
  if (frame === undefined || frame.type !== 'frame') return nodes;

  const contentSize = computeFrameContentSize(nodes, frameId);
  const rootHasOverflowContent =
    frame.clipsContent &&
    (contentSize.height > frame.size.height + 1 || contentSize.width > frame.size.width + 1);
  const hasNestedScroll =
    nestedScrolls !== undefined &&
    Object.values(nestedScrolls).some((v) => v.x !== 0 || v.y !== 0);
  if (scrollOffsetY === 0 && scrollOffsetX === 0 && !hasNestedScroll && !rootHasOverflowContent) {
    // Still enforce clipsContent on nested scrollable frames if any exist
    let hasNestedOverflow = false;
    for (const descId of descendantsOf(nodes, frameId, false)) {
      const n = nodes[descId];
      if (
        n?.type === 'frame' &&
        n.overflowScroll !== undefined &&
        n.overflowScroll !== 'none' &&
        !n.clipsContent
      ) {
        hasNestedOverflow = true;
        break;
      }
    }
    if (!hasNestedOverflow) return nodes;
  }

  let next: Record<NodeId, SceneNode> | null = null;
  const ensureNext = (): Record<NodeId, SceneNode> => {
    if (next === null) next = { ...nodes };
    return next;
  };
  if (rootHasOverflowContent) {
    const map = ensureNext();
    map[frameId] = { ...frame, clipsContent: false } as FrameNode;
  }

  const walk = (
    containerId: NodeId,
    originInRootX: number,
    originInRootY: number,
    ancScrollShiftX: number,
    ancScrollShiftY: number,
    insideFixedSubtree: boolean,
  ): void => {
    const container = (next ?? nodes)[containerId];
    if (container === undefined) return;
    const isRootFrame = containerId === frameId;

    // Check if this nested frame itself has overflowScroll enabled
    let ownNestedX = 0;
    let ownNestedY = 0;
    if (!isRootFrame && container.type === 'frame') {
      const ov = container.overflowScroll ?? 'none';
      if (ov !== 'none') {
        if (!container.clipsContent) {
          const map = ensureNext();
          map[containerId] = { ...container, clipsContent: true } as FrameNode;
        }
        const ns = nestedScrolls?.[containerId];
        if (ns !== undefined) {
          if (ov === 'horizontal' || ov === 'both') ownNestedX = ns.x;
          if (ov === 'vertical' || ov === 'both') ownNestedY = ns.y;
        }
      }
    }

    const scrollingIds: NodeId[] = [];
    const pinnedTopIds: NodeId[] = [];
    let reordered = false;

    for (const childId of container.children) {
      const origChild = nodes[childId];
      if (origChild === undefined) continue;
      const behavior = insideFixedSubtree ? 'scroll' : effectiveScrollBehavior(origChild);

      let dx = 0;
      let dy = 0;
      let childFixedSubtree = insideFixedSubtree;

      if (behavior === 'fixed') {
        // Counter-shift by root scroll + any nested scroll offsets accumulated above us
        dx = scrollOffsetX - ancScrollShiftX;
        dy = scrollOffsetY - ancScrollShiftY;
        childFixedSubtree = true;
        pinnedTopIds.push(childId);
        reordered = true;
      } else if (behavior === 'sticky') {
        const stickyTop = origChild.stickyOffset ?? 0;
        if (ownNestedY !== 0) {
          // Sticky inside a nested vertical scroll frame
          const targetLocalY = Math.max(origChild.position.y - ownNestedY, stickyTop);
          const maxLocalY = Math.max(origChild.position.y - ownNestedY, container.size.height - origChild.size.height);
          dy = Math.min(targetLocalY, maxLocalY) - origChild.position.y;
          dx = -ownNestedX;
          if (ownNestedY > origChild.position.y - stickyTop) {
            pinnedTopIds.push(childId);
            reordered = true;
          } else {
            scrollingIds.push(childId);
          }
        } else {
          // Sticky relative to the root artboard viewport, clamped inside containing parent
          const authoredRootY = originInRootY + origChild.position.y + ancScrollShiftY;
          const threshold = authoredRootY - stickyTop;
          if (scrollOffsetY > threshold) {
            const desiredDeltaY = scrollOffsetY + stickyTop - authoredRootY;
            const maxLocalY = isRootFrame
              ? Math.max(origChild.position.y, container.size.height - origChild.size.height)
              : Math.max(origChild.position.y, container.size.height - origChild.size.height);
            const clampedLocalY = Math.min(origChild.position.y + desiredDeltaY, maxLocalY);
            dy = clampedLocalY - origChild.position.y;
            pinnedTopIds.push(childId);
            reordered = true;
          } else {
            scrollingIds.push(childId);
          }
          dx = -ownNestedX;
        }
      } else {
        dx = -ownNestedX;
        dy = -ownNestedY;
        scrollingIds.push(childId);
      }

      if (dx !== 0 || dy !== 0) {
        const map = ensureNext();
        const cur = map[childId] ?? origChild;
        map[childId] = {
          ...cur,
          position: {
            x: cur.position.x + dx,
            y: cur.position.y + dy,
          },
        } as SceneNode;
      }

      if (origChild.children.length > 0) {
        walk(
          childId,
          originInRootX + origChild.position.x,
          originInRootY + origChild.position.y,
          ancScrollShiftX + dx,
          ancScrollShiftY + dy,
          childFixedSubtree,
        );
      }
    }

    if (reordered && pinnedTopIds.length > 0) {
      const map = ensureNext();
      const curContainer = map[containerId] ?? container;
      map[containerId] = {
        ...curContainer,
        children: [...scrollingIds, ...pinnedTopIds],
      } as SceneNode;
    }
  };

  walk(frameId, 0, 0, 0, 0, false);
  return next ?? nodes;
}

export interface ScrollableFrameTarget {
  readonly frameId: NodeId;
  readonly isRoot: boolean;
  readonly overflow: PrototypeOverflowScroll;
  readonly maxScrollX: number;
  readonly maxScrollY: number;
}

/**
 * Finds the innermost scrollable nested frame under `frameLocalPoint` inside `rootFrameId`,
 * enabling independent nested scroll containers (carousels, sidebars) that bubble to the
 * artboard when not over a nested scroll container.
 */
export function findScrollableFrameAtPoint(
  nodes: NodeMap,
  rootFrameId: NodeId,
  frameLocalPoint: Vec2,
  scrollOffsetX: number,
  scrollOffsetY: number,
  nestedScrolls?: Readonly<Record<NodeId, Vec2>>,
): ScrollableFrameTarget | null {
  const scrolled = buildScrolledFrameNodes(
    nodes,
    rootFrameId,
    scrollOffsetY,
    scrollOffsetX,
    nestedScrolls,
  );
  if (scrolled[rootFrameId] === undefined) return null;
  const worldPt = applyToPoint(worldMatrix(scrolled, rootFrameId), frameLocalPoint);
  const hits = hitTestAll(scrolled, rootFrameId, worldPt, { tolerance: 1 });
  for (const hitId of hits) {
    let cur: NodeId | null = hitId;
    while (cur !== null && cur !== rootFrameId) {
      const n: SceneNode | undefined = nodes[cur];
      if (
        n !== undefined &&
        n.type === 'frame' &&
        n.overflowScroll !== undefined &&
        n.overflowScroll !== 'none'
      ) {
        const content = computeFrameContentSize(nodes, n.id);
        const maxScrollX =
          n.overflowScroll === 'horizontal' || n.overflowScroll === 'both'
            ? Math.max(0, Math.round(content.width - n.size.width))
            : 0;
        const maxScrollY =
          n.overflowScroll === 'vertical' || n.overflowScroll === 'both'
            ? Math.max(0, Math.round(content.height - n.size.height))
            : 0;
        if (maxScrollX > 0 || maxScrollY > 0) {
          return {
            frameId: n.id,
            isRoot: false,
            overflow: n.overflowScroll,
            maxScrollX,
            maxScrollY,
          };
        }
      }
      cur = n?.parent ?? null;
    }
  }
  return null;
}

/** Computes clamped `(x, y)` scroll offsets for `scroll-to` so it never scrolls into blank space. */
export function computeScrollToTarget(
  nodes: NodeMap,
  frameId: NodeId,
  targetId: NodeId,
  maxScrollX?: number,
  maxScrollY?: number,
): Vec2 | null {
  const targetBounds = worldBounds(nodes, targetId);
  const frameBounds = worldBounds(nodes, frameId);
  if (targetBounds === null || frameBounds === null) return null;
  const rawX = Math.max(0, Math.round(targetBounds.x - frameBounds.x));
  const rawY = Math.max(0, Math.round(targetBounds.y - frameBounds.y));
  return {
    x: maxScrollX !== undefined ? Math.min(Math.max(0, maxScrollX), rawX) : rawX,
    y: maxScrollY !== undefined ? Math.min(Math.max(0, maxScrollY), rawY) : rawY,
  };
}

// ------------------------------------------------------------------ Runtime Variables & Conditionals

/** Merges ephemeral Prototype Player variable overrides over the document's design variables. */
export function resolveRuntimeVariables(
  baseVariables: VariableMap,
  overrides: Readonly<Record<VariableId, VariablePrimitive>> | undefined,
): VariableMap {
  if (overrides === undefined || Object.keys(overrides).length === 0) return baseVariables;
  const next: Record<VariableId, VariableDefinition> = { ...baseVariables };
  for (const [id, val] of Object.entries(overrides)) {
    const existing = next[id];
    if (existing === undefined) continue;
    if (existing.type === 'number' && typeof val === 'number' && Number.isFinite(val)) {
      next[id] = { ...existing, value: val };
    } else if (existing.type === 'boolean' && typeof val === 'boolean') {
      next[id] = { ...existing, value: val };
    } else if ((existing.type === 'string' || existing.type === 'color') && typeof val === 'string') {
      next[id] = { ...existing, value: val };
    }
  }
  return next;
}

/** Evaluates a `Conditional (If / Else)` predicate against live runtime variables. */
export function evaluateVariableCondition(
  variables: VariableMap,
  variableId: VariableId | undefined,
  op: PrototypeConditionOp = 'eq',
  expected: VariablePrimitive | undefined,
): boolean {
  if (variableId === undefined) return false;
  const resolved = resolveVariable(variables, variableId);
  if (resolved === undefined) return false;
  const actual = resolved.value;

  const coerceExpected = (): VariablePrimitive => {
    if (expected === undefined) return actual;
    if (resolved.type === 'number') {
      const n = Number(expected);
      return Number.isFinite(n) ? n : 0;
    }
    if (resolved.type === 'boolean') {
      if (typeof expected === 'boolean') return expected;
      return String(expected).toLowerCase() === 'true';
    }
    return String(expected);
  };
  const rhs = coerceExpected();

  switch (op) {
    case 'eq':
      return actual === rhs;
    case 'neq':
      return actual !== rhs;
    case 'gt':
      return typeof actual === 'number' && typeof rhs === 'number' && actual > rhs;
    case 'gte':
      return typeof actual === 'number' && typeof rhs === 'number' && actual >= rhs;
    case 'lt':
      return typeof actual === 'number' && typeof rhs === 'number' && actual < rhs;
    case 'lte':
      return typeof actual === 'number' && typeof rhs === 'number' && actual <= rhs;
  }
}

/** Applies a `Set Variable` operation (`set` | `add` | `subtract` | `toggle`) returning updated overrides. */
export function applyVariableOperation(
  baseVariables: VariableMap,
  overrides: Readonly<Record<VariableId, VariablePrimitive>>,
  variableId: VariableId | undefined,
  op: PrototypeVariableOp = 'set',
  value: VariablePrimitive | undefined,
): { readonly nextOverrides: Readonly<Record<VariableId, VariablePrimitive>>; readonly changed: boolean } {
  if (variableId === undefined) return { nextOverrides: overrides, changed: false };
  const merged = resolveRuntimeVariables(baseVariables, overrides);
  const current = resolveVariable(merged, variableId);
  if (current === undefined) return { nextOverrides: overrides, changed: false };
  const targetId = current.id;

  let nextVal: VariablePrimitive;
  if (current.type === 'boolean') {
    if (op === 'toggle') {
      nextVal = !current.value;
    } else {
      nextVal =
        typeof value === 'boolean' ? value : String(value ?? 'false').toLowerCase() === 'true';
    }
  } else if (current.type === 'number') {
    const num = typeof value === 'number' ? value : Number(value ?? 0);
    const delta = Number.isFinite(num) ? num : 0;
    if (op === 'add') nextVal = current.value + delta;
    else if (op === 'subtract') nextVal = current.value - delta;
    else if (op === 'toggle') nextVal = current.value === 0 ? 1 : 0;
    else nextVal = delta;
  } else {
    nextVal = value === undefined ? current.value : String(value);
  }

  if (nextVal === current.value) return { nextOverrides: overrides, changed: false };
  return {
    changed: true,
    nextOverrides: { ...overrides, [targetId]: nextVal },
  };
}

/**
 * Resolves screen coordinates `{ left, top }` for an overlay inside the player viewport,
 * supporting centered/corner presets, `manual` coordinates, and `relative-*` positioning
 * anchored to the trigger layer's bounding box (clamped inside viewport bounds).
 */
export function resolveOverlayPlacement(
  overlay: PrototypeOverlayEntry,
  viewportW: number,
  viewportH: number,
  overlayW: number,
  overlayH: number,
): { readonly left: number; readonly top: number } {
  const ox = overlay.overlayOffset?.x ?? 0;
  const oy = overlay.overlayOffset?.y ?? 0;
  const trig = overlay.triggerRect;
  const gap = 8;
  const clampX = (x: number) => Math.max(0, Math.min(Math.max(0, viewportW - overlayW), x));
  const clampY = (y: number) => Math.max(0, Math.min(Math.max(0, viewportH - overlayH), y));

  switch (overlay.position) {
    case 'manual':
      return { left: ox, top: oy };
    case 'relative-below':
      if (trig !== undefined) {
        return {
          left: clampX(trig.x + ox),
          top: clampY(trig.y + trig.height + gap + oy),
        };
      }
      return { left: clampX((viewportW - overlayW) / 2 + ox), top: clampY((viewportH - overlayH) / 2 + oy) };
    case 'relative-above':
      if (trig !== undefined) {
        return {
          left: clampX(trig.x + ox),
          top: clampY(trig.y - overlayH - gap + oy),
        };
      }
      return { left: clampX((viewportW - overlayW) / 2 + ox), top: clampY((viewportH - overlayH) / 2 + oy) };
    case 'relative-right':
      if (trig !== undefined) {
        return {
          left: clampX(trig.x + trig.width + gap + ox),
          top: clampY(trig.y + oy),
        };
      }
      return { left: clampX((viewportW - overlayW) / 2 + ox), top: clampY((viewportH - overlayH) / 2 + oy) };
    case 'relative-left':
      if (trig !== undefined) {
        return {
          left: clampX(trig.x - overlayW - gap + ox),
          top: clampY(trig.y + oy),
        };
      }
      return { left: clampX((viewportW - overlayW) / 2 + ox), top: clampY((viewportH - overlayH) / 2 + oy) };
    case 'top-left':
      return { left: ox, top: oy };
    case 'top-center':
      return { left: (viewportW - overlayW) / 2 + ox, top: oy };
    case 'top-right':
      return { left: viewportW - overlayW + ox, top: oy };
    case 'bottom-left':
      return { left: ox, top: viewportH - overlayH + oy };
    case 'bottom-center':
      return { left: (viewportW - overlayW) / 2 + ox, top: viewportH - overlayH + oy };
    case 'bottom-right':
      return { left: viewportW - overlayW + ox, top: viewportH - overlayH + oy };
    case 'center':
    default:
      return {
        left: (viewportW - overlayW) / 2 + ox,
        top: (viewportH - overlayH) / 2 + oy,
      };
  }
}

/** Collects `scroll-threshold` interactions whose threshold was crossed between `prevScrollY` and `nextScrollY`. */
export function collectScrollThresholdMatches(
  nodes: NodeMap,
  frameId: NodeId,
  prevScrollY: number,
  nextScrollY: number,
): readonly PrototypeInteraction[] {
  if (prevScrollY === nextScrollY) return [];
  const goingDown = nextScrollY > prevScrollY;
  const matches: PrototypeInteraction[] = [];
  const check = (node: SceneNode | undefined) => {
    if (node === undefined || !node.visible || node.interactions === undefined) return;
    for (const item of node.interactions) {
      if (item.trigger !== 'scroll-threshold') continue;
      const threshold = item.scrollThresholdPx ?? 80;
      const dir = item.scrollDirection ?? 'down';
      const crossedDown = prevScrollY < threshold && nextScrollY >= threshold;
      const crossedUp = prevScrollY >= threshold && nextScrollY < threshold;
      if ((dir === 'down' && goingDown && crossedDown) || (dir === 'up' && !goingDown && crossedUp) || (dir === 'both' && (crossedDown || crossedUp))) {
        matches.push(item);
      }
    }
  };
  check(nodes[frameId]);
  for (const id of descendantsOf(nodes, frameId, false)) {
    check(nodes[id]);
  }
  return matches;
}

/** Checks if a drag gesture starting at `startLocalPoint` with vector `delta` fires an `On drag` trigger. */
export function resolveDragTriggerMatch(
  nodes: NodeMap,
  frameId: NodeId,
  startLocalPoint: Vec2,
  delta: Vec2,
): HotspotBatchMatch | null {
  const batch = resolveInteractiveHotspotMatches(nodes, frameId, startLocalPoint, 'drag');
  if (batch === null) return null;
  const dist = Math.hypot(delta.x, delta.y);
  const matched = batch.interactions.filter((item) => {
    const threshold = item.dragThresholdPx ?? 40;
    if (dist < threshold) return false;
    const dir = item.dragDirection ?? 'any';
    if (dir === 'any') return true;
    const horiz = Math.abs(delta.x) >= Math.abs(delta.y);
    if (dir === 'left') return horiz && delta.x < 0;
    if (dir === 'right') return horiz && delta.x > 0;
    if (dir === 'up') return !horiz && delta.y < 0;
    if (dir === 'down') return !horiz && delta.y > 0;
    return false;
  });
  return matched.length > 0 ? { nodeId: batch.nodeId, interactions: matched } : null;
}

// ------------------------------------------------------------------ Interactive Variant Instances

export interface ActiveVariantTransition {
  readonly fromVariantId: NodeId;
  readonly toVariantId: NodeId;
  readonly easedT: number;
}

function resolveInstanceVariantId(
  instance: FrameNode,
  nodes: NodeMap,
  variantStates: Readonly<Record<NodeId, NodeId>>,
): NodeId | null {
  const overrideId = variantStates[instance.id];
  if (overrideId !== undefined && nodes[overrideId]?.type === 'frame') {
    return overrideId;
  }
  if (instance.activeVariantId !== undefined && nodes[instance.activeVariantId]?.type === 'frame') {
    return instance.activeVariantId;
  }
  if (instance.variantSetId !== undefined) {
    const first = listVariantStates(nodes, instance.variantSetId)[0];
    if (first !== undefined) return first.id;
  }
  return null;
}

/**
 * Produces a renderable view of `nodes` where every placed Interactive Variant Instance
 * (`FrameNode.variantSetId !== undefined`) inside `frameId` is grafted with its active
 * variant state — or with a live `computeSmartAnimateFrame` interpolation when an
 * in-place `change-to` transition is running for that instance.
 */
export function composeFrameWithVariantInstances(
  nodes: NodeMap,
  frameId: NodeId,
  variantStates: Readonly<Record<NodeId, NodeId>>,
  activeTransitions?: ReadonlyMap<NodeId, ActiveVariantTransition>,
): NodeMap {
  const rootFrame = nodes[frameId];
  if (rootFrame === undefined || rootFrame.type !== 'frame') return nodes;

  const instanceIds: NodeId[] = [];
  for (const id of descendantsOf(nodes, frameId, false)) {
    const n = nodes[id];
    if (n !== undefined && n.visible && n.type === 'frame' && n.variantSetId !== undefined) {
      instanceIds.push(id);
    }
  }
  if (instanceIds.length === 0) return nodes;

  const result: Record<NodeId, SceneNode> = { ...nodes };

  for (const instId of instanceIds) {
    const inst = result[instId];
    if (inst === undefined || inst.type !== 'frame' || inst.variantSetId === undefined) continue;

    const activeTransition = activeTransitions?.get(instId);
    let srcNodes: NodeMap = nodes;
    let srcFrameId: NodeId | null = null;

    if (activeTransition !== undefined) {
      const smart = computeSmartAnimateFrame(
        nodes,
        activeTransition.fromVariantId,
        activeTransition.toVariantId,
        activeTransition.easedT,
      );
      if (smart !== null) {
        srcNodes = smart.nodes;
        srcFrameId = smart.frameId;
      } else {
        srcFrameId = activeTransition.toVariantId;
      }
    } else {
      srcFrameId = resolveInstanceVariantId(inst, nodes, variantStates);
    }

    if (srcFrameId === null || srcFrameId === instId) continue;
    const srcFrame = srcNodes[srcFrameId];
    if (srcFrame === undefined || srcFrame.type !== 'frame') continue;

    const cloneSubtree = (origId: NodeId, newParentId: NodeId): NodeId | null => {
      const orig = srcNodes[origId];
      if (orig === undefined) return null;
      const graftedId = `__vi_${instId}_${origId}`;
      const clonedChildren: NodeId[] = [];
      for (const childId of orig.children) {
        const cid = cloneSubtree(childId, graftedId);
        if (cid !== null) clonedChildren.push(cid);
      }
      const rawCloned = {
        ...orig,
        id: graftedId,
        parent: newParentId,
        children: clonedChildren,
      };
      result[graftedId] =
        orig.type === 'path'
          ? withPathMirrors(rawCloned as Omit<PathNode, 'points' | 'closed'>)
          : (rawCloned as SceneNode);
      return graftedId;
    };

    const graftedChildren: NodeId[] = [];
    for (const childId of srcFrame.children) {
      const cid = cloneSubtree(childId, instId);
      if (cid !== null) graftedChildren.push(cid);
    }

    result[instId] = {
      ...inst,
      size: srcFrame.size,
      fills: srcFrame.fills,
      strokes: srcFrame.strokes,
      cornerRadius: srcFrame.cornerRadius,
      ...(srcFrame.cornerRadii === undefined ? {} : { cornerRadii: srcFrame.cornerRadii }),
      opacity: srcFrame.opacity,
      ...(srcFrame.effects === undefined ? {} : { effects: srcFrame.effects }),
      clipsContent: srcFrame.clipsContent,
      children: graftedChildren,
    };
  }

  return result;
}

export interface VariantHotspotBatchMatch {
  readonly instanceId: NodeId;
  readonly nodeId: NodeId;
  readonly interactions: readonly PrototypeInteraction[];
}

/**
 * Checks whether `frameLocalPoint` inside `frameId` hits a placed Interactive Variant Instance
 * whose active variant state (or one of its child layers) defines an interaction for `trigger`.
 */
export function resolveVariantInstanceHotspotMatches(
  nodes: NodeMap,
  frameId: NodeId,
  frameLocalPoint: Vec2,
  trigger: PrototypeTrigger,
  variantStates: Readonly<Record<NodeId, NodeId>>,
): VariantHotspotBatchMatch | null {
  const composed = composeFrameWithVariantInstances(nodes, frameId, variantStates);
  if (composed[frameId] === undefined) return null;
  const worldPt = applyToPoint(worldMatrix(composed, frameId), frameLocalPoint);
  const hits = hitTestAll(composed, frameId, worldPt, { tolerance: 2 });

  for (const hitId of hits) {
    // Find if this hit lies on or inside a placed Variant Instance.
    let instanceId: NodeId | null = null;
    const chain: NodeId[] = [];
    let cur: NodeId | null = hitId;
    while (cur !== null) {
      chain.push(cur);
      const n: SceneNode | undefined = composed[cur];
      if (n !== undefined && n.type === 'frame' && n.variantSetId !== undefined) {
        instanceId = cur;
        break;
      }
      if (cur === frameId) break;
      cur = n?.parent ?? null;
    }
    if (instanceId === null) continue;
    const instNode = nodes[instanceId];
    if (instNode === undefined || instNode.type !== 'frame') continue;

    // 1. Check grafted child layers from innermost hit up to (excluding) the instance root.
    const prefix = `__vi_${instanceId}_`;
    for (const cid of chain) {
      if (cid === instanceId) break;
      const grafted = composed[cid];
      if (grafted?.interactions !== undefined) {
        const matches = grafted.interactions.filter((item) => item.trigger === trigger);
        if (matches.length > 0) {
          const origId = cid.startsWith(prefix) ? cid.slice(prefix.length) : cid;
          return { instanceId, nodeId: origId, interactions: matches };
        }
      }
    }

    // 2. Check interactions authored directly on the active Variant State frame itself.
    const activeVariantId = resolveInstanceVariantId(instNode, nodes, variantStates);
    if (activeVariantId !== null) {
      const variantFrame = nodes[activeVariantId];
      const matches = variantFrame?.interactions?.filter((item) => item.trigger === trigger) ?? [];
      if (matches.length > 0) {
        return { instanceId, nodeId: activeVariantId, interactions: matches };
      }
    }
  }

  return null;
}

export interface VariantAfterDelayEntry {
  readonly instanceId: NodeId;
  readonly activeVariantId: NodeId;
  readonly interactions: readonly PrototypeInteraction[];
}

/**
 * Collects `after-delay` interactions from every visible Variant Instance inside `frameId`
 * based on each instance's currently active variant state.
 */
export function collectVariantInstanceAfterDelays(
  nodes: NodeMap,
  frameId: NodeId,
  variantStates: Readonly<Record<NodeId, NodeId>>,
): readonly VariantAfterDelayEntry[] {
  if (nodes[frameId] === undefined) return [];
  const entries: VariantAfterDelayEntry[] = [];
  for (const id of descendantsOf(nodes, frameId, false)) {
    const inst = nodes[id];
    if (inst === undefined || !inst.visible || inst.type !== 'frame' || inst.variantSetId === undefined) {
      continue;
    }
    const activeVariantId = resolveInstanceVariantId(inst, nodes, variantStates);
    if (activeVariantId === null) continue;
    const variantFrame = nodes[activeVariantId];
    const delays = variantFrame?.interactions?.filter((i) => i.trigger === 'after-delay') ?? [];
    if (delays.length > 0) {
      entries.push({ instanceId: id, activeVariantId, interactions: delays });
    }
  }
  return entries;
}

/**
 * Returns bounding boxes (in `frameId`-local coordinates) for every visible Variant Instance
 * inside `frameId` whose active state responds to pointer interactions.
 */
export function collectVariantInstanceHotspots(
  nodes: NodeMap,
  frameId: NodeId,
  variantStates: Readonly<Record<NodeId, NodeId>>,
): readonly FrameHotspotRect[] {
  const frame = nodes[frameId];
  if (frame === undefined) return [];

  const isPointer = (i: PrototypeInteraction) =>
    i.trigger === 'click' ||
    i.trigger === 'hover' ||
    i.trigger === 'press' ||
    i.trigger === 'mouse-enter' ||
    i.trigger === 'drag';

  const result: FrameHotspotRect[] = [];
  for (const id of descendantsOf(nodes, frameId, false)) {
    const inst = nodes[id];
    if (inst === undefined || !inst.visible || inst.type !== 'frame' || inst.variantSetId === undefined) {
      continue;
    }
    const activeVariantId = resolveInstanceVariantId(inst, nodes, variantStates);
    if (activeVariantId === null) continue;
    const variantFrame = nodes[activeVariantId];
    let interactive = variantFrame?.interactions?.some(isPointer) ?? false;
    if (!interactive) {
      for (const cid of descendantsOf(nodes, activeVariantId, false)) {
        const child = nodes[cid];
        if (child !== undefined && child.visible && child.interactions?.some(isPointer)) {
          interactive = true;
          break;
        }
      }
    }
    if (!interactive) continue;
    const spot = buildHotspotGeometry(nodes, frameId, id, 'variant');
    if (spot !== null) result.push(spot);
  }
  return result;
}

// ------------------------------------------------------------------ Interactive Player State Machine

export interface PrototypeOverlayEntry {
  readonly frameId: NodeId;
  readonly position: PrototypeOverlayPosition;
  readonly overlayOffset?: Vec2 | undefined;
  readonly closeOnOutsideClick: boolean;
  readonly backdropOpacity: number;
  readonly backdropBlur?: number | undefined;
  /** Trigger node bounds in frame viewport space (for `relative-*` dropdown/tooltip placement). */
  readonly triggerRect?: Rect | undefined;
  readonly transition: PrototypeTransition;
}

export interface PrototypeHistoryEntry {
  readonly frameId: NodeId;
  /** The forward transition used when leaving `frameId`, replayed in reverse on `Back`. */
  readonly transition: PrototypeTransition;
  readonly scrollOffsetX?: number | undefined;
  readonly scrollOffsetY?: number | undefined;
}

export interface PrototypePlayerState {
  readonly flowId: string | null;
  readonly currentFrameId: NodeId | null;
  /** Navigation stack of previously visited screens + their forward transitions. */
  readonly history: readonly PrototypeHistoryEntry[];
  /** Active overlay stack (topmost overlay at the end). */
  readonly overlays: readonly PrototypeOverlayEntry[];
  /** Horizontal scroll offset inside the current frame (Shift+Wheel, trackpad, drag, or `scroll-to`). */
  readonly scrollOffsetX: number;
  /** Vertical scroll offset inside the current frame (mouse wheel, drag, or `scroll-to`). */
  readonly scrollOffsetY: number;
  /** Independent scroll offsets for nested scrollable frames (`frameId -> { x, y }`). */
  readonly nestedScrolls: Readonly<Record<NodeId, Vec2>>;
  /** Ephemeral runtime overrides for document variables mutated by `Set Variable` actions. */
  readonly variableOverrides: Readonly<Record<VariableId, VariablePrimitive>>;
  /** Safe in-player banner URL when `open-url` is triggered (no window.open). */
  readonly pendingUrl: string | null;
  /** Independent runtime state map for placed Interactive Variant Instances (`instanceId -> variantFrameId`). */
  readonly variantStates: Readonly<Record<NodeId, NodeId>>;
}

export interface PrototypeVariantAnimation {
  readonly kind: 'variant';
  readonly instanceId: NodeId;
  readonly fromVariantId: NodeId;
  readonly toVariantId: NodeId;
  readonly transition: PrototypeTransition;
}

export interface PrototypeScrollAnimation {
  readonly kind: 'scroll';
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
  readonly transition: PrototypeTransition;
}

export interface PrototypeStepOptions {
  readonly variables?: VariableMap | undefined;
  readonly maxScrollX?: number | undefined;
  readonly maxScrollY?: number | undefined;
  readonly triggerRect?: Rect | undefined;
}

export interface PrototypeMotionTriggerCommand {
  readonly nodeId: NodeId;
  readonly clipId?: string | undefined;
  readonly mode: PrototypeMotionPlayMode;
}

export interface PrototypeStepResult {
  readonly nextState: PrototypePlayerState;
  readonly changed: boolean;
  readonly animation?:
    | {
        readonly kind: 'screen';
        readonly fromFrameId: NodeId;
        readonly toFrameId: NodeId;
        readonly transition: PrototypeTransition;
        readonly reversed: boolean;
        readonly fromScrollX: number;
        readonly fromScrollY: number;
        readonly toScrollX: number;
        readonly toScrollY: number;
      }
    | undefined;
  readonly variantAnimation?: PrototypeVariantAnimation | undefined;
  readonly scrollAnimation?: PrototypeScrollAnimation | undefined;
  readonly motionTriggers?: readonly PrototypeMotionTriggerCommand[] | undefined;
}

export function createPrototypePlayerState(
  startFrameId: NodeId | null,
  flowId: string | null = null,
): PrototypePlayerState {
  return {
    flowId,
    currentFrameId: startFrameId,
    history: [],
    overlays: [],
    scrollOffsetX: 0,
    scrollOffsetY: 0,
    nestedScrolls: {},
    variableOverrides: {},
    pendingUrl: null,
    variantStates: {},
  };
}

export function stepPrototypePlayer(
  state: PrototypePlayerState,
  interaction: PrototypeInteraction,
  nodes: NodeMap,
  contextInstanceId?: NodeId,
  options: PrototypeStepOptions = {},
): PrototypeStepResult {
  switch (interaction.action) {
    case 'navigate': {
      const targetId = interaction.targetId;
      if (targetId === undefined || nodes[targetId]?.type !== 'frame') {
        return { nextState: state, changed: false };
      }
      if (targetId === state.currentFrameId && state.overlays.length === 0) {
        return { nextState: state, changed: false };
      }
      const fromFrameId = state.currentFrameId;
      const preserve = interaction.preserveScrollPosition === true;
      const nextScrollX = preserve ? state.scrollOffsetX : 0;
      const nextScrollY = preserve ? state.scrollOffsetY : 0;
      const history: readonly PrototypeHistoryEntry[] =
        fromFrameId !== null && fromFrameId !== targetId
          ? [
              ...state.history,
              {
                frameId: fromFrameId,
                transition: interaction.transition,
                scrollOffsetX: state.scrollOffsetX,
                scrollOffsetY: state.scrollOffsetY,
              },
            ]
          : state.history;
      return {
        changed: true,
        nextState: {
          ...state,
          currentFrameId: targetId,
          history,
          overlays: [],
          scrollOffsetX: nextScrollX,
          scrollOffsetY: nextScrollY,
          nestedScrolls: preserve ? state.nestedScrolls : {},
          pendingUrl: null,
        },
        ...(fromFrameId !== null && fromFrameId !== targetId
          ? {
              animation: {
                kind: 'screen',
                fromFrameId,
                toFrameId: targetId,
                transition: interaction.transition,
                reversed: false,
                fromScrollX: state.scrollOffsetX,
                fromScrollY: state.scrollOffsetY,
                toScrollX: nextScrollX,
                toScrollY: nextScrollY,
              },
            }
          : {}),
      };
    }

    case 'change-to': {
      const targetId = interaction.targetId;
      if (targetId === undefined || nodes[targetId]?.type !== 'frame') {
        return { nextState: state, changed: false };
      }

      // 1. In-place Variant Instance mode: update ONLY this instance without navigating the host screen!
      if (contextInstanceId !== undefined) {
        const inst = nodes[contextInstanceId];
        if (inst === undefined || inst.type !== 'frame') {
          return { nextState: state, changed: false };
        }
        const fromVariantId = resolveInstanceVariantId(inst, nodes, state.variantStates);
        if (fromVariantId === targetId) {
          return { nextState: state, changed: false };
        }
        return {
          changed: true,
          nextState: {
            ...state,
            variantStates: {
              ...state.variantStates,
              [contextInstanceId]: targetId,
            },
          },
          ...(fromVariantId !== null
            ? {
                variantAnimation: {
                  kind: 'variant',
                  instanceId: contextInstanceId,
                  fromVariantId,
                  toVariantId: targetId,
                  transition: interaction.transition,
                },
              }
            : {}),
        };
      }

      // 2. Standalone Variant Set preview mode (when presenting a Variant State directly).
      const fromFrameId = state.currentFrameId;
      if (targetId === fromFrameId) {
        return { nextState: state, changed: false };
      }
      return {
        changed: true,
        nextState: {
          ...state,
          currentFrameId: targetId,
          pendingUrl: null,
        },
        ...(fromFrameId !== null
          ? {
              animation: {
                kind: 'screen',
                fromFrameId,
                toFrameId: targetId,
                transition: interaction.transition,
                reversed: false,
                fromScrollX: state.scrollOffsetX,
                fromScrollY: state.scrollOffsetY,
                toScrollX: state.scrollOffsetX,
                toScrollY: state.scrollOffsetY,
              },
            }
          : {}),
      };
    }

    case 'open-overlay': {
      const targetId = interaction.targetId;
      if (targetId === undefined || nodes[targetId]?.type !== 'frame') {
        return { nextState: state, changed: false };
      }
      const entry: PrototypeOverlayEntry = {
        frameId: targetId,
        position: interaction.overlayPosition ?? 'center',
        ...(interaction.overlayOffset === undefined ? {} : { overlayOffset: interaction.overlayOffset }),
        closeOnOutsideClick: interaction.closeOnOutsideClick ?? true,
        backdropOpacity: interaction.backdropOpacity ?? 0.35,
        ...(interaction.backdropBlur === undefined ? {} : { backdropBlur: interaction.backdropBlur }),
        ...(options.triggerRect === undefined ? {} : { triggerRect: options.triggerRect }),
        transition: interaction.transition,
      };
      return {
        changed: true,
        nextState: {
          ...state,
          overlays: [...state.overlays, entry],
          pendingUrl: null,
        },
      };
    }

    case 'swap-overlay': {
      const targetId = interaction.targetId;
      if (targetId === undefined || nodes[targetId]?.type !== 'frame') {
        return { nextState: state, changed: false };
      }
      const prevTop = state.overlays[state.overlays.length - 1];
      const nextOffset = interaction.overlayOffset ?? prevTop?.overlayOffset;
      const nextBlur = interaction.backdropBlur ?? prevTop?.backdropBlur;
      const nextTrigger = options.triggerRect ?? prevTop?.triggerRect;
      const nextEntry: PrototypeOverlayEntry = {
        frameId: targetId,
        position: interaction.overlayPosition ?? prevTop?.position ?? 'center',
        ...(nextOffset === undefined ? {} : { overlayOffset: nextOffset }),
        closeOnOutsideClick:
          interaction.closeOnOutsideClick ?? prevTop?.closeOnOutsideClick ?? true,
        backdropOpacity: interaction.backdropOpacity ?? prevTop?.backdropOpacity ?? 0.35,
        ...(nextBlur === undefined ? {} : { backdropBlur: nextBlur }),
        ...(nextTrigger === undefined ? {} : { triggerRect: nextTrigger }),
        transition: interaction.transition,
      };
      const overlays =
        state.overlays.length > 0
          ? [...state.overlays.slice(0, -1), nextEntry]
          : [nextEntry];
      return {
        changed: true,
        nextState: { ...state, overlays, pendingUrl: null },
      };
    }

    case 'close-overlay': {
      if (state.overlays.length === 0) return { nextState: state, changed: false };
      return {
        changed: true,
        nextState: {
          ...state,
          overlays: state.overlays.slice(0, -1),
        },
      };
    }

    case 'back':
      return goBackPrototypePlayer(state, interaction.transition);

    case 'scroll-to': {
      const targetId = interaction.targetId;
      if (targetId === undefined || state.currentFrameId === null) {
        return { nextState: state, changed: false };
      }
      const dest = computeScrollToTarget(
        nodes,
        state.currentFrameId,
        targetId,
        options.maxScrollX,
        options.maxScrollY,
      );
      if (dest === null) {
        return { nextState: state, changed: false };
      }
      const nextX = options.maxScrollX !== undefined && options.maxScrollX > 0 ? dest.x : state.scrollOffsetX;
      const nextY = dest.y;
      const changed = nextX !== state.scrollOffsetX || nextY !== state.scrollOffsetY;
      return {
        changed,
        nextState: { ...state, scrollOffsetX: nextX, scrollOffsetY: nextY },
        ...(changed &&
        interaction.transition.type !== 'instant' &&
        interaction.transition.durationMs > 0
          ? {
              scrollAnimation: {
                kind: 'scroll',
                fromX: state.scrollOffsetX,
                fromY: state.scrollOffsetY,
                toX: nextX,
                toY: nextY,
                transition: interaction.transition,
              },
            }
          : {}),
      };
    }

    case 'set-variable': {
      const baseVars = options.variables ?? {};
      const { nextOverrides, changed } = applyVariableOperation(
        baseVars,
        state.variableOverrides,
        interaction.variableId,
        interaction.variableOp ?? 'set',
        interaction.variableValue,
      );
      if (!changed) return { nextState: state, changed: false };
      return {
        changed: true,
        nextState: {
          ...state,
          variableOverrides: nextOverrides,
        },
      };
    }

    case 'play-motion': {
      const targetId = interaction.targetId;
      if (targetId === undefined || nodes[targetId]?.motion === undefined) {
        return { nextState: state, changed: false };
      }
      return {
        changed: true,
        nextState: state,
        motionTriggers: [
          {
            nodeId: targetId,
            ...(interaction.motionClipId !== undefined ? { clipId: interaction.motionClipId } : {}),
            mode: interaction.motionPlayMode ?? 'toggle',
          },
        ],
      };
    }

    case 'conditional': {
      const runtimeVars = resolveRuntimeVariables(
        options.variables ?? {},
        state.variableOverrides,
      );
      const passed = evaluateVariableCondition(
        runtimeVars,
        interaction.conditionVariableId,
        interaction.conditionOp ?? 'eq',
        interaction.conditionValue,
      );
      const branch = passed ? interaction.thenAction : interaction.elseAction;
      if (branch === undefined) return { nextState: state, changed: false };
      const synthetic = createPrototypeInteraction({
        id: `${interaction.id}_${passed ? 'then' : 'else'}`,
        trigger: interaction.trigger,
        action: branch.action,
        ...(branch.targetId === undefined ? {} : { targetId: branch.targetId }),
        ...(branch.motionClipId === undefined ? {} : { motionClipId: branch.motionClipId }),
        ...(branch.motionPlayMode === undefined ? {} : { motionPlayMode: branch.motionPlayMode }),
        ...(branch.overlayPosition === undefined ? {} : { overlayPosition: branch.overlayPosition }),
        ...(branch.overlayOffset === undefined ? {} : { overlayOffset: branch.overlayOffset }),
        ...(branch.closeOnOutsideClick === undefined
          ? {}
          : { closeOnOutsideClick: branch.closeOnOutsideClick }),
        ...(branch.backdropOpacity === undefined ? {} : { backdropOpacity: branch.backdropOpacity }),
        ...(branch.backdropBlur === undefined ? {} : { backdropBlur: branch.backdropBlur }),
        ...(branch.preserveScrollPosition === undefined
          ? {}
          : { preserveScrollPosition: branch.preserveScrollPosition }),
        ...(branch.url === undefined ? {} : { url: branch.url }),
        ...(branch.variableId === undefined ? {} : { variableId: branch.variableId }),
        ...(branch.variableOp === undefined ? {} : { variableOp: branch.variableOp }),
        ...(branch.variableValue === undefined ? {} : { variableValue: branch.variableValue }),
        transition: branch.transition ?? interaction.transition,
      });
      return stepPrototypePlayer(state, synthetic, nodes, contextInstanceId, options);
    }

    case 'open-url': {
      const url = interaction.url?.trim();
      if (!url) return { nextState: state, changed: false };
      return {
        changed: true,
        nextState: { ...state, pendingUrl: url },
      };
    }
  }
}

/**
 * Executes an ordered list of interactions authored for the same trigger on one layer
 * (e.g., `Play EcoMotion clip` + `Set Variable`, `Set Variable` followed by `Conditional`,
 * or `Close overlay` followed by `Navigate to`), or inside a placed Interactive Variant Instance.
 */
export function stepPrototypePlayerBatch(
  state: PrototypePlayerState,
  interactions: readonly PrototypeInteraction[],
  nodes: NodeMap,
  contextInstanceId?: NodeId,
  options: PrototypeStepOptions = {},
): PrototypeStepResult {
  let current = state;
  let anyChanged = false;
  let lastAnimation: PrototypeStepResult['animation'] = undefined;
  let lastVariantAnimation: PrototypeStepResult['variantAnimation'] = undefined;
  let lastScrollAnimation: PrototypeStepResult['scrollAnimation'] = undefined;
  const collectedMotionTriggers: PrototypeMotionTriggerCommand[] = [];
  for (const interaction of interactions) {
    const res = stepPrototypePlayer(current, interaction, nodes, contextInstanceId, options);
    if (res.changed) {
      anyChanged = true;
      current = res.nextState;
      if (res.animation !== undefined) lastAnimation = res.animation;
      if (res.variantAnimation !== undefined) lastVariantAnimation = res.variantAnimation;
      if (res.scrollAnimation !== undefined) lastScrollAnimation = res.scrollAnimation;
      if (res.motionTriggers !== undefined) {
        collectedMotionTriggers.push(...res.motionTriggers);
      }
    }
  }
  return {
    nextState: current,
    changed: anyChanged,
    ...(lastAnimation === undefined ? {} : { animation: lastAnimation }),
    ...(lastVariantAnimation === undefined ? {} : { variantAnimation: lastVariantAnimation }),
    ...(lastScrollAnimation === undefined ? {} : { scrollAnimation: lastScrollAnimation }),
    ...(collectedMotionTriggers.length === 0 ? {} : { motionTriggers: collectedMotionTriggers }),
  };
}

export function goBackPrototypePlayer(
  state: PrototypePlayerState,
  overrideTransition?: PrototypeTransition,
): PrototypeStepResult {
  if (state.overlays.length > 0) {
    return {
      changed: true,
      nextState: { ...state, overlays: state.overlays.slice(0, -1) },
    };
  }
  if (state.history.length === 0 || state.currentFrameId === null) {
    return { nextState: state, changed: false };
  }
  const previous = state.history[state.history.length - 1]!;
  // Replay the exact forward transition in reverse unless the caller explicitly overrode it
  // with a non-default transition on a `back` interaction.
  const reverseTransition = overrideTransition ?? previous.transition;
  const toScrollX = previous.scrollOffsetX ?? 0;
  const toScrollY = previous.scrollOffsetY ?? 0;
  return {
    changed: true,
    nextState: {
      ...state,
      currentFrameId: previous.frameId,
      history: state.history.slice(0, -1),
      scrollOffsetX: toScrollX,
      scrollOffsetY: toScrollY,
      nestedScrolls: {},
      pendingUrl: null,
    },
    animation: {
      kind: 'screen',
      fromFrameId: state.currentFrameId,
      toFrameId: previous.frameId,
      transition: reverseTransition,
      reversed: true,
      fromScrollX: state.scrollOffsetX,
      fromScrollY: state.scrollOffsetY,
      toScrollX,
      toScrollY,
    },
  };
}

export function restartPrototypePlayer(
  state: PrototypePlayerState,
  startFrameId: NodeId | null,
): PrototypePlayerState {
  return createPrototypePlayerState(startFrameId, state.flowId);
}

// ------------------------------------------------------------------ Player Hit-Testing & Hotspots

export interface HotspotMatch {
  readonly nodeId: NodeId;
  readonly interaction: PrototypeInteraction;
}

export interface HotspotBatchMatch {
  readonly nodeId: NodeId;
  readonly interactions: readonly PrototypeInteraction[];
}

/**
 * Finds the top-most interactive node inside `frameId` matching `trigger` at a point
 * expressed in `frameId`'s local coordinate space (already adjusted for scroll when
 * `nodes` comes from `buildScrolledFrameNodes`), returning ALL matching interactions on
 * that node so multi-action triggers execute completely.
 */
export function resolveInteractiveHotspotMatches(
  nodes: NodeMap,
  frameId: NodeId,
  frameLocalPoint: Vec2,
  trigger: PrototypeTrigger,
): HotspotBatchMatch | null {
  const frame = nodes[frameId];
  if (frame === undefined) return null;
  const worldPt = applyToPoint(worldMatrix(nodes, frameId), frameLocalPoint);
  const hits = hitTestAll(nodes, frameId, worldPt, { tolerance: 2 });

  for (const hitId of hits) {
    let cur: NodeId | null = hitId;
    while (cur !== null) {
      const node: SceneNode | undefined = nodes[cur];
      if (node !== undefined && node.interactions !== undefined) {
        const matches = node.interactions.filter((item) => item.trigger === trigger);
        if (matches.length > 0) return { nodeId: cur, interactions: matches };
      }
      if (cur === frameId) break;
      cur = node?.parent ?? null;
    }
  }

  // Fallback: check the frame itself if the user clicked on empty space of a wired frame.
  const frameMatches = frame.interactions?.filter((item) => item.trigger === trigger) ?? [];
  if (frameMatches.length > 0) return { nodeId: frameId, interactions: frameMatches };
  return null;
}

/**
 * Backwards-compatible helper returning the primary matching interaction at `frameLocalPoint`.
 */
export function resolveInteractiveHotspot(
  nodes: NodeMap,
  frameId: NodeId,
  frameLocalPoint: Vec2,
  trigger: PrototypeTrigger,
): HotspotMatch | null {
  const batch = resolveInteractiveHotspotMatches(nodes, frameId, frameLocalPoint, trigger);
  if (batch === null || batch.interactions[0] === undefined) return null;
  return { nodeId: batch.nodeId, interaction: batch.interactions[0] };
}

/**
 * Collects all `key-down` interactions matching `pressedKey` on `frameId` or its visible descendants.
 */
export function collectKeyInteractions(
  nodes: NodeMap,
  frameId: NodeId,
  pressedKey: string,
): readonly PrototypeInteraction[] {
  const normalized = pressedKey === ' ' ? 'space' : pressedKey.toLowerCase();
  const matches: PrototypeInteraction[] = [];
  const checkNode = (node: SceneNode | undefined) => {
    if (node === undefined || !node.visible || node.interactions === undefined) return;
    for (const item of node.interactions) {
      if (item.trigger !== 'key-down') continue;
      const expected = (item.keyTrigger ?? 'Enter').trim().toLowerCase();
      if (expected === normalized || (expected === 'space' && normalized === ' ')) {
        matches.push(item);
      }
    }
  };
  checkNode(nodes[frameId]);
  for (const id of descendantsOf(nodes, frameId, false)) {
    checkNode(nodes[id]);
  }
  return matches;
}

export interface FrameHotspotRect {
  readonly nodeId: NodeId;
  readonly rect: Rect;
  readonly fixed: boolean;
  readonly kind?: 'prototype' | 'motion' | 'variant' | undefined;
  readonly motionOwnerId?: NodeId | undefined;
  readonly shape?: 'rect' | 'ellipse' | 'rounded' | undefined;
  readonly cornerRadii?: CornerRadii | undefined;
  readonly localSize?: { readonly width: number; readonly height: number } | undefined;
  readonly frameMatrix?: Matrix | undefined;
}

/**
 * Builds an exact hotspot descriptor (axis-aligned bounds plus node-local → frame-local
 * transform matrix and shape metadata) so Present mode draws rotated OBBs, ellipses, and
 * rounded rectangles accurately instead of bloated AABB boxes.
 */
export function buildHotspotGeometry(
  nodes: NodeMap,
  frameId: NodeId,
  targetId: NodeId,
  kind: 'prototype' | 'motion' | 'variant' = 'prototype',
  motionOwnerId?: NodeId,
): FrameHotspotRect | null {
  const frame = nodes[frameId];
  const node = nodes[targetId];
  if (frame === undefined || node === undefined || !node.visible) return null;
  const invFrame = invert(worldMatrix(nodes, frameId));
  if (invFrame === null) return null;
  const wb = worldBounds(nodes, targetId);
  if (wb === null) return null;
  const tl = applyToPoint(invFrame, { x: wb.x, y: wb.y });
  const br = applyToPoint(invFrame, { x: wb.x + wb.width, y: wb.y + wb.height });

  let fixed = effectiveScrollBehavior(node) === 'fixed';
  if (!fixed && targetId !== frameId) {
    for (const ancId of ancestorsOf(nodes, targetId)) {
      if (ancId === frameId) break;
      const anc = nodes[ancId];
      if (anc !== undefined && effectiveScrollBehavior(anc) === 'fixed') {
        fixed = true;
        break;
      }
    }
  }

  let shape: 'rect' | 'ellipse' | 'rounded' = 'rect';
  let cornerRadii: CornerRadii | undefined;
  if (node.type === 'ellipse') {
    shape = 'ellipse';
  } else if (node.type === 'rect' || node.type === 'frame' || node.type === 'image') {
    const rawRadii: CornerRadii = node.cornerRadii ?? [
      node.cornerRadius,
      node.cornerRadius,
      node.cornerRadius,
      node.cornerRadius,
    ];
    const resolved = resolveBoxedCornerRadii(node.size.width, node.size.height, rawRadii);
    if (resolved[0] > 0 || resolved[1] > 0 || resolved[2] > 0 || resolved[3] > 0) {
      shape = 'rounded';
      cornerRadii = resolved;
    }
  }

  const nodeWm = worldMatrix(nodes, targetId);
  const frameMatrix = node.type === 'group' ? undefined : multiply(nodeWm, invFrame);

  return {
    nodeId: targetId,
    fixed,
    kind,
    ...(motionOwnerId !== undefined ? { motionOwnerId } : {}),
    shape,
    ...(cornerRadii !== undefined ? { cornerRadii } : {}),
    ...(node.type !== 'group'
      ? { localSize: { width: node.size.width, height: node.size.height }, frameMatrix }
      : {}),
    rect: {
      x: Math.min(tl.x, br.x),
      y: Math.min(tl.y, br.y),
      width: Math.abs(br.x - tl.x),
      height: Math.abs(br.y - tl.y),
    },
  };
}

/**
 * Returns bounding boxes (in `frameId`-local coordinates) of every visible node inside
 * `frameId` that carries a pointer-activated interaction (for Figma-style hotspot hints).
 */
export function collectFrameHotspots(
  nodes: NodeMap,
  frameId: NodeId,
): readonly FrameHotspotRect[] {
  const frame = nodes[frameId];
  if (frame === undefined) return [];
  const result: FrameHotspotRect[] = [];
  for (const id of descendantsOf(nodes, frameId, false)) {
    const node = nodes[id];
    if (node === undefined || !node.visible) continue;
    const hasPointerInteraction = node.interactions?.some(
      (i) =>
        i.trigger === 'click' ||
        i.trigger === 'hover' ||
        i.trigger === 'press' ||
        i.trigger === 'mouse-enter' ||
        i.trigger === 'drag',
    );
    if (!hasPointerInteraction) continue;
    const spot = buildHotspotGeometry(nodes, frameId, id, 'prototype');
    if (spot !== null) result.push(spot);
  }
  return result;
}
