import type { DesignDocument } from '../document/document';
import { createId, type NodeId } from '../scene/ids';
import type { SceneNode } from '../scene/node';
import { descendantsOf, worldMatrix, type NodeMap } from '../scene/scene';
import {
  collectAffectedAutoLayoutFrames,
  syncAutoLayoutFrames,
  type LayoutSeed,
} from '../layout/autolayout';
import {
  clipDurationMs,
  clipHasAnimation,
  composeFrameWithMotion,
  createInitialMotionRuntimes,
  getMotionClip,
  getMotionClips,
  type MotionClip,
  type MotionNodeRuntime,
  type MotionPlaybackMode,
  type MotionTrigger,
} from './motion';
import {
  buildHotspotGeometry,
  evaluateEasing,
  type FrameHotspotRect,
  type PrototypeConditionOp,
  type PrototypeEasing,
  type PrototypeTransitionType,
} from './prototype';
import {
  evaluateSafeArithmeticExpression,
  formatArithmeticResult,
} from './ecoflowLayout';

// ---------------------------------------------------------------------------
// 1. Motion Assets Library (Authored in EcoMotion -> Consumed in EcoFlow)
// ---------------------------------------------------------------------------

/**
 * A reusable interactive animation asset saved from EcoMotion via right-click
 * ("Add to Motion Assets"). Stays live-linked to `sourceNodeId` + `clipId` so
 * subsequent keyframe tweaks in EcoMotion remain automatically synced in EcoFlow.
 */
export interface MotionAsset {
  readonly id: string;
  readonly name: string;
  readonly sourceNodeId: NodeId;
  readonly clipId: string;
  readonly trigger: MotionTrigger;
  readonly playbackMode: MotionPlaybackMode;
  readonly durationMs: number;
  readonly hasReturnTrack: boolean;
  readonly accentColor?: string | undefined;
  readonly createdAt: number;
}

export interface ResolvedMotionAsset {
  readonly asset: MotionAsset;
  readonly node: SceneNode | undefined;
  readonly clip: MotionClip | undefined;
  readonly missing: boolean;
}

export function extractNodeAccentColor(node: SceneNode | undefined): string | undefined {
  if (node === undefined) return undefined;
  const firstSolid = node.fills.find((f) => f.type === 'solid');
  if (firstSolid !== undefined && firstSolid.type === 'solid') return firstSolid.color;
  if (node.type === 'text') return node.color;
  return undefined;
}

export function clipHasReturnTrack(clip: MotionClip): boolean {
  return (
    (clip.reverseKeyframes !== undefined && clip.reverseKeyframes.length >= 2) ||
    (clip.reverseChannelTracks !== undefined && clip.reverseChannelTracks.length > 0) ||
    (clip.reversePresetBlocks !== undefined && clip.reversePresetBlocks.length > 0)
  );
}

/**
 * Builds a fresh `MotionAsset` descriptor from an animated scene node (and optional clipId).
 * Returns `null` if the node does not exist or has no authored motion timeline.
 */
export function createMotionAssetFromNode(
  doc: DesignDocument,
  sourceNodeId: NodeId,
  clipId?: string,
  customName?: string,
  nowMs: number = Date.now(),
): MotionAsset | null {
  const node = doc.nodes[sourceNodeId];
  if (node === undefined || node.motion === undefined) return null;
  const clip = getMotionClip(node.motion, clipId);
  if (!clipHasAnimation(clip)) return null;
  const trimmed = customName?.trim();
  const name =
    trimmed && trimmed.length > 0
      ? trimmed
      : clip.name && clip.name !== 'Motion 1'
        ? `${node.name} · ${clip.name}`
        : node.name;
  return {
    id: createId('masset'),
    name,
    sourceNodeId,
    clipId: clip.id,
    trigger: clip.trigger,
    playbackMode: clip.mode,
    durationMs: Math.max(0, Math.round(clipDurationMs(clip, 'forward'))),
    hasReturnTrack: clipHasReturnTrack(clip),
    ...(extractNodeAccentColor(node) === undefined
      ? {}
      : { accentColor: extractNodeAccentColor(node) }),
    createdAt: Math.round(nowMs),
  };
}

/**
 * Resolves a saved `MotionAsset` against the live document. If the source node
 * or clip was later edited in EcoMotion, returns the live metadata; if deleted,
 * returns `missing: true` safely without throwing.
 */
export function resolveMotionAsset(
  doc: DesignDocument,
  asset: MotionAsset,
): ResolvedMotionAsset {
  const node = doc.nodes[asset.sourceNodeId];
  if (node === undefined || node.motion === undefined) {
    return { asset, node: undefined, clip: undefined, missing: true };
  }
  const clips = getMotionClips(node.motion);
  const clip = clips.find((c) => c.id === asset.clipId) ?? clips[0];
  if (clip === undefined || !clipHasAnimation(clip)) {
    return { asset, node, clip: undefined, missing: true };
  }
  return {
    asset: {
      ...asset,
      trigger: clip.trigger,
      playbackMode: clip.mode,
      durationMs: Math.max(0, Math.round(clipDurationMs(clip, 'forward'))),
      hasReturnTrack: clipHasReturnTrack(clip),
    },
    node,
    clip,
    missing: false,
  };
}

/** Lists all animated scene elements in `doc` (used to suggest unsaved EcoMotion elements). */
export function listAnimatedSceneItems(
  doc: DesignDocument,
): readonly {
  readonly sourceNodeId: NodeId;
  readonly nodeName: string;
  readonly clipId: string;
  readonly clipName: string;
  readonly trigger: MotionTrigger;
  readonly mode: MotionPlaybackMode;
  readonly durationMs: number;
  readonly hasReturnTrack: boolean;
  readonly accentColor?: string | undefined;
}[] {
  const out: {
    readonly sourceNodeId: NodeId;
    readonly nodeName: string;
    readonly clipId: string;
    readonly clipName: string;
    readonly trigger: MotionTrigger;
    readonly mode: MotionPlaybackMode;
    readonly durationMs: number;
    readonly hasReturnTrack: boolean;
    readonly accentColor?: string | undefined;
  }[] = [];
  for (const node of Object.values(doc.nodes)) {
    if (node.motion === undefined) continue;
    for (const clip of getMotionClips(node.motion)) {
      if (!clipHasAnimation(clip)) continue;
      out.push({
        sourceNodeId: node.id,
        nodeName: node.name,
        clipId: clip.id,
        clipName: clip.name,
        trigger: clip.trigger,
        mode: clip.mode,
        durationMs: Math.max(0, Math.round(clipDurationMs(clip, 'forward'))),
        hasReturnTrack: clipHasReturnTrack(clip),
        ...(extractNodeAccentColor(node) === undefined
          ? {}
          : { accentColor: extractNodeAccentColor(node) }),
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2. EcoFlow Graph Schema & Typed Port System (20 Composable Node Kinds)
// ---------------------------------------------------------------------------

export type EcoFlowPortType = 'signal' | 'boolean' | 'number' | 'color' | 'string';

export const ECOFLOW_PORT_TYPES: readonly EcoFlowPortType[] = [
  'signal',
  'boolean',
  'number',
  'color',
  'string',
];

export type EcoFlowCategory =
  | 'scene'
  | 'ecomotion'
  | 'events'
  | 'appearance'
  | 'logic'
  | 'navigation'
  | 'preview';

export const ECOFLOW_CATEGORIES: readonly EcoFlowCategory[] = [
  'scene',
  'ecomotion',
  'events',
  'appearance',
  'logic',
  'navigation',
  'preview',
];

export type EcoFlowNodeKind =
  | 'artboard'
  | 'ecomotion-card'
  | 'layer-event'
  | 'text-input'
  | 'page-load'
  | 'set-transform'
  | 'set-style'
  | 'set-visibility'
  | 'set-text'
  | 'counter'
  | 'math'
  | 'string-ops'
  | 'random'
  | 'multi-switch'
  | 'sequence'
  | 'interval'
  | 'variable'
  | 'condition'
  | 'http-fetch'
  | 'json-parse'
  | 'list-ops'
  | 'state-switch'
  | 'delay'
  | 'navigate'
  | 'overlay'
  | 'live-preview';

export const ECOFLOW_NODE_KINDS: readonly EcoFlowNodeKind[] = [
  'artboard',
  'ecomotion-card',
  'layer-event',
  'text-input',
  'page-load',
  'set-transform',
  'set-style',
  'set-visibility',
  'set-text',
  'counter',
  'math',
  'string-ops',
  'random',
  'multi-switch',
  'sequence',
  'interval',
  'variable',
  'condition',
  'http-fetch',
  'json-parse',
  'list-ops',
  'state-switch',
  'delay',
  'navigate',
  'overlay',
  'live-preview',
];

export interface EcoFlowPortSpec {
  readonly id: string;
  readonly label: string;
  readonly type: EcoFlowPortType;
  readonly direction: 'in' | 'out';
  /** Signal inputs allow multiple incoming wires (fan-in); data inputs accept at most one wire. */
  readonly multi?: boolean | undefined;
}

export interface EcoFlowNodeDefinition {
  readonly kind: EcoFlowNodeKind;
  readonly category: EcoFlowCategory;
  readonly title: string;
  readonly subtitle: string;
  readonly inputs: readonly EcoFlowPortSpec[];
  readonly outputs: readonly EcoFlowPortSpec[];
  readonly defaultWidth: number;
  readonly defaultConfig: Readonly<Record<string, unknown>>;
}

export const ECOFLOW_NODE_REGISTRY: Readonly<Record<EcoFlowNodeKind, EcoFlowNodeDefinition>> = {
  artboard: {
    kind: 'artboard',
    category: 'scene',
    title: 'Artboard',
    subtitle: 'Display & listen to screen',
    defaultWidth: 224,
    inputs: [{ id: 'show', label: 'Show', type: 'signal', direction: 'in', multi: true }],
    outputs: [
      { id: 'onEnter', label: 'On Enter', type: 'signal', direction: 'out', multi: true },
      { id: 'onExit', label: 'On Exit', type: 'signal', direction: 'out', multi: true },
      { id: 'isActive', label: 'Is Active', type: 'boolean', direction: 'out', multi: true },
    ],
    defaultConfig: {
      transitionType: 'dissolve',
      durationMs: 280,
      easing: 'ease-out',
      isStart: false,
    },
  },
  'ecomotion-card': {
    kind: 'ecomotion-card',
    category: 'ecomotion',
    title: 'EcoMotion Asset',
    subtitle: 'Interactive animation clip',
    defaultWidth: 238,
    inputs: [
      { id: 'toggle', label: 'Toggle', type: 'signal', direction: 'in', multi: true },
      { id: 'playForward', label: 'Play ON', type: 'signal', direction: 'in', multi: true },
      { id: 'playReverse', label: 'Play OFF', type: 'signal', direction: 'in', multi: true },
      { id: 'scrub', label: 'Progress', type: 'number', direction: 'in' },
    ],
    outputs: [
      { id: 'onOn', label: 'On ON', type: 'signal', direction: 'out', multi: true },
      { id: 'onOff', label: 'On OFF', type: 'signal', direction: 'out', multi: true },
      { id: 'onComplete', label: 'On Complete', type: 'signal', direction: 'out', multi: true },
      { id: 'isOn', label: 'Is ON', type: 'boolean', direction: 'out', multi: true },
      { id: 'progress', label: 'Progress', type: 'number', direction: 'out', multi: true },
    ],
    defaultConfig: {
      triggerOverride: 'auto',
      pinAcrossArtboards: false,
      matchByNameAcrossArtboards: true,
    },
  },
  'layer-event': {
    kind: 'layer-event',
    category: 'events',
    title: 'Layer / Key Event',
    subtitle: 'Click, hover, press or key',
    defaultWidth: 218,
    inputs: [],
    outputs: [{ id: 'trigger', label: 'Trigger', type: 'signal', direction: 'out', multi: true }],
    defaultConfig: {
      event: 'click',
      key: '',
    },
  },
  'text-input': {
    kind: 'text-input',
    category: 'events',
    title: 'Text Input',
    subtitle: 'Interactive typed input field',
    defaultWidth: 230,
    inputs: [
      { id: 'set', label: 'Set', type: 'signal', direction: 'in', multi: true },
      { id: 'clear', label: 'Clear', type: 'signal', direction: 'in', multi: true },
      { id: 'value', label: 'Value', type: 'string', direction: 'in' },
    ],
    outputs: [
      { id: 'onChange', label: 'On Change', type: 'signal', direction: 'out', multi: true },
      { id: 'onSubmit', label: 'On Submit', type: 'signal', direction: 'out', multi: true },
      { id: 'onFocus', label: 'On Focus', type: 'signal', direction: 'out', multi: true },
      { id: 'onBlur', label: 'On Blur', type: 'signal', direction: 'out', multi: true },
      { id: 'text', label: 'Text', type: 'string', direction: 'out', multi: true },
      { id: 'length', label: 'Length', type: 'number', direction: 'out', multi: true },
      { id: 'isEmpty', label: 'Is Empty', type: 'boolean', direction: 'out', multi: true },
    ],
    defaultConfig: {
      placeholder: 'Type here...',
      inputType: 'text',
      initialValue: '',
      multiline: false,
      submitOnEnter: true,
    },
  },
  'page-load': {
    kind: 'page-load',
    category: 'events',
    title: 'On Page Load',
    subtitle: 'Fires when artboard opens',
    defaultWidth: 204,
    inputs: [],
    outputs: [{ id: 'trigger', label: 'On Load', type: 'signal', direction: 'out', multi: true }],
    defaultConfig: {
      delayMs: 0,
    },
  },
  'set-transform': {
    kind: 'set-transform',
    category: 'appearance',
    title: 'Transform',
    subtitle: 'Move, scale, rotate & size',
    defaultWidth: 232,
    inputs: [
      { id: 'run', label: 'Run', type: 'signal', direction: 'in', multi: true },
      { id: 'x', label: 'X', type: 'number', direction: 'in' },
      { id: 'y', label: 'Y', type: 'number', direction: 'in' },
      { id: 'scale', label: 'Scale %', type: 'number', direction: 'in' },
      { id: 'rotation', label: 'Rotate °', type: 'number', direction: 'in' },
    ],
    outputs: [{ id: 'done', label: 'Done', type: 'signal', direction: 'out', multi: true }],
    defaultConfig: {
      relative: false,
      applyX: false,
      x: 0,
      applyY: false,
      y: 0,
      applyScale: false,
      scale: 110,
      applyRotation: false,
      rotation: 0,
      applySize: false,
      width: 120,
      height: 120,
      durationMs: 300,
      easing: 'ease-out',
    },
  },
  'set-style': {
    kind: 'set-style',
    category: 'appearance',
    title: 'Style & FX',
    subtitle: 'Fill, stroke, opacity, blur',
    defaultWidth: 232,
    inputs: [
      { id: 'run', label: 'Run', type: 'signal', direction: 'in', multi: true },
      { id: 'color', label: 'Fill', type: 'color', direction: 'in' },
      { id: 'opacity', label: 'Opacity', type: 'number', direction: 'in' },
      { id: 'radius', label: 'Radius', type: 'number', direction: 'in' },
      { id: 'blur', label: 'Blur', type: 'number', direction: 'in' },
    ],
    outputs: [{ id: 'done', label: 'Done', type: 'signal', direction: 'out', multi: true }],
    defaultConfig: {
      applyFill: true,
      fillColor: '#0F172A',
      applyStroke: false,
      strokeColor: '#3B82F6',
      strokeWidth: 2,
      applyOpacity: false,
      opacity: 1,
      applyCornerRadius: false,
      cornerRadius: 0,
      applyBlur: false,
      blurRadius: 0,
      durationMs: 300,
      easing: 'ease-out',
    },
  },
  'set-visibility': {
    kind: 'set-visibility',
    category: 'appearance',
    title: 'Set Visibility',
    subtitle: 'Show, hide or toggle layer',
    defaultWidth: 214,
    inputs: [
      { id: 'run', label: 'Run', type: 'signal', direction: 'in', multi: true },
      { id: 'visible', label: 'Visible', type: 'boolean', direction: 'in' },
    ],
    outputs: [{ id: 'done', label: 'Done', type: 'signal', direction: 'out', multi: true }],
    defaultConfig: {
      mode: 'toggle',
    },
  },
  'set-text': {
    kind: 'set-text',
    category: 'appearance',
    title: 'Set Text',
    subtitle: 'Dynamic text & templates',
    defaultWidth: 222,
    inputs: [
      { id: 'run', label: 'Run', type: 'signal', direction: 'in', multi: true },
      { id: 'value', label: 'Value', type: 'string', direction: 'in' },
    ],
    outputs: [{ id: 'done', label: 'Done', type: 'signal', direction: 'out', multi: true }],
    defaultConfig: {
      text: 'Updated',
    },
  },
  counter: {
    kind: 'counter',
    category: 'logic',
    title: 'Counter',
    subtitle: 'Stateful step & target',
    defaultWidth: 220,
    inputs: [
      { id: 'inc', label: '+ Step', type: 'signal', direction: 'in', multi: true },
      { id: 'dec', label: '− Step', type: 'signal', direction: 'in', multi: true },
      { id: 'reset', label: 'Reset', type: 'signal', direction: 'in', multi: true },
      { id: 'set', label: 'Set', type: 'number', direction: 'in' },
    ],
    outputs: [
      { id: 'onChange', label: 'Changed', type: 'signal', direction: 'out', multi: true },
      { id: 'onTarget', label: 'At Target', type: 'signal', direction: 'out', multi: true },
      { id: 'value', label: 'Value', type: 'number', direction: 'out', multi: true },
      { id: 'text', label: 'Text', type: 'string', direction: 'out', multi: true },
    ],
    defaultConfig: {
      initial: 0,
      step: 1,
      useMin: false,
      min: 0,
      useMax: false,
      max: 10,
      wrap: false,
      useTarget: false,
      target: 5,
    },
  },
  math: {
    kind: 'math',
    category: 'logic',
    title: 'Math / Map',
    subtitle: 'Compute & map numbers',
    defaultWidth: 216,
    inputs: [
      { id: 'a', label: 'A', type: 'number', direction: 'in' },
      { id: 'b', label: 'B', type: 'number', direction: 'in' },
    ],
    outputs: [
      { id: 'result', label: 'Result', type: 'number', direction: 'out', multi: true },
      { id: 'text', label: 'Text', type: 'string', direction: 'out', multi: true },
    ],
    defaultConfig: {
      op: 'multiply',
      a: 0,
      b: 1,
      inMin: 0,
      inMax: 10,
      outMin: 0,
      outMax: 100,
    },
  },
  'string-ops': {
    kind: 'string-ops',
    category: 'logic',
    title: 'String Ops',
    subtitle: 'Check, match & format text',
    defaultWidth: 224,
    inputs: [
      { id: 'run', label: 'Run', type: 'signal', direction: 'in', multi: true },
      { id: 'a', label: 'Text A', type: 'string', direction: 'in' },
      { id: 'b', label: 'Text B', type: 'string', direction: 'in' },
    ],
    outputs: [
      { id: 'done', label: 'Done', type: 'signal', direction: 'out', multi: true },
      { id: 'ifTrue', label: 'If True', type: 'signal', direction: 'out', multi: true },
      { id: 'ifFalse', label: 'If False', type: 'signal', direction: 'out', multi: true },
      { id: 'result', label: 'Result', type: 'string', direction: 'out', multi: true },
      { id: 'matches', label: 'Match', type: 'boolean', direction: 'out', multi: true },
      { id: 'length', label: 'Length', type: 'number', direction: 'out', multi: true },
    ],
    defaultConfig: {
      op: 'contains',
      a: '',
      b: '',
      replacement: '',
      caseSensitive: false,
      minLength: 6,
      startIndex: 0,
    },
  },
  random: {
    kind: 'random',
    category: 'logic',
    title: 'Random',
    subtitle: 'Random number, color, bool',
    defaultWidth: 212,
    inputs: [{ id: 'run', label: 'Roll', type: 'signal', direction: 'in', multi: true }],
    outputs: [
      { id: 'done', label: 'Done', type: 'signal', direction: 'out', multi: true },
      { id: 'number', label: 'Number', type: 'number', direction: 'out', multi: true },
      { id: 'color', label: 'Color', type: 'color', direction: 'out', multi: true },
      { id: 'bool', label: 'Bool', type: 'boolean', direction: 'out', multi: true },
    ],
    defaultConfig: {
      min: 1,
      max: 100,
      integer: true,
    },
  },
  'multi-switch': {
    kind: 'multi-switch',
    category: 'logic',
    title: 'Multi-State',
    subtitle: 'Tabs, steps & 2–4 states',
    defaultWidth: 220,
    inputs: [
      { id: 'next', label: 'Next', type: 'signal', direction: 'in', multi: true },
      { id: 'prev', label: 'Prev', type: 'signal', direction: 'in', multi: true },
      { id: 'reset', label: 'Reset', type: 'signal', direction: 'in', multi: true },
      { id: 'index', label: 'Index', type: 'number', direction: 'in' },
    ],
    outputs: [
      { id: 'state0', label: 'State 1', type: 'signal', direction: 'out', multi: true },
      { id: 'state1', label: 'State 2', type: 'signal', direction: 'out', multi: true },
      { id: 'state2', label: 'State 3', type: 'signal', direction: 'out', multi: true },
      { id: 'state3', label: 'State 4', type: 'signal', direction: 'out', multi: true },
      { id: 'currentIndex', label: 'Index', type: 'number', direction: 'out', multi: true },
    ],
    defaultConfig: {
      count: 3,
      initialIndex: 0,
      wrap: true,
    },
  },
  sequence: {
    kind: 'sequence',
    category: 'logic',
    title: 'Sequence',
    subtitle: 'Stagger or step-through',
    defaultWidth: 214,
    inputs: [
      { id: 'run', label: 'Run', type: 'signal', direction: 'in', multi: true },
      { id: 'reset', label: 'Reset', type: 'signal', direction: 'in', multi: true },
    ],
    outputs: [
      { id: 'step0', label: 'Step 1', type: 'signal', direction: 'out', multi: true },
      { id: 'step1', label: 'Step 2', type: 'signal', direction: 'out', multi: true },
      { id: 'step2', label: 'Step 3', type: 'signal', direction: 'out', multi: true },
      { id: 'step3', label: 'Step 4', type: 'signal', direction: 'out', multi: true },
    ],
    defaultConfig: {
      mode: 'stagger',
      staggerMs: 180,
      loop: true,
    },
  },
  interval: {
    kind: 'interval',
    category: 'logic',
    title: 'Timer / Loop',
    subtitle: 'Repeating interval tick',
    defaultWidth: 216,
    inputs: [
      { id: 'start', label: 'Start', type: 'signal', direction: 'in', multi: true },
      { id: 'stop', label: 'Stop', type: 'signal', direction: 'in', multi: true },
      { id: 'toggle', label: 'Toggle', type: 'signal', direction: 'in', multi: true },
    ],
    outputs: [
      { id: 'tick', label: 'On Tick', type: 'signal', direction: 'out', multi: true },
      { id: 'count', label: 'Ticks', type: 'number', direction: 'out', multi: true },
      { id: 'running', label: 'Running', type: 'boolean', direction: 'out', multi: true },
    ],
    defaultConfig: {
      intervalMs: 1000,
      autoStart: false,
      maxTicks: 0,
    },
  },
  variable: {
    kind: 'variable',
    category: 'logic',
    title: 'Variable',
    subtitle: 'Read or mutate token',
    defaultWidth: 220,
    inputs: [
      { id: 'run', label: 'Run', type: 'signal', direction: 'in', multi: true },
      { id: 'value', label: 'Value', type: 'string', direction: 'in' },
    ],
    outputs: [
      { id: 'done', label: 'Done', type: 'signal', direction: 'out', multi: true },
      { id: 'boolValue', label: 'Bool', type: 'boolean', direction: 'out', multi: true },
      { id: 'numValue', label: 'Number', type: 'number', direction: 'out', multi: true },
      { id: 'textValue', label: 'Text', type: 'string', direction: 'out', multi: true },
      { id: 'colorValue', label: 'Color', type: 'color', direction: 'out', multi: true },
    ],
    defaultConfig: {
      op: 'toggle',
    },
  },
  condition: {
    kind: 'condition',
    category: 'logic',
    title: 'Condition (If / Else)',
    subtitle: 'Branch by value or bool',
    defaultWidth: 224,
    inputs: [
      { id: 'run', label: 'Run', type: 'signal', direction: 'in', multi: true },
      { id: 'check', label: 'Bool', type: 'boolean', direction: 'in' },
      { id: 'value', label: 'Value', type: 'string', direction: 'in' },
    ],
    outputs: [
      { id: 'ifTrue', label: 'True', type: 'signal', direction: 'out', multi: true },
      { id: 'ifFalse', label: 'False', type: 'signal', direction: 'out', multi: true },
    ],
    defaultConfig: {
      op: 'equals',
      compareValue: true,
    },
  },
  'http-fetch': {
    kind: 'http-fetch',
    category: 'logic',
    title: 'HTTP / Fetch',
    subtitle: 'Send web API request',
    defaultWidth: 236,
    inputs: [
      { id: 'send', label: 'Send', type: 'signal', direction: 'in', multi: true },
      { id: 'url', label: 'URL', type: 'string', direction: 'in' },
      { id: 'body', label: 'Body', type: 'string', direction: 'in' },
      { id: 'headers', label: 'Headers', type: 'string', direction: 'in' },
    ],
    outputs: [
      { id: 'onSuccess', label: 'On Success', type: 'signal', direction: 'out', multi: true },
      { id: 'onError', label: 'On Error', type: 'signal', direction: 'out', multi: true },
      { id: 'onFinally', label: 'Finally', type: 'signal', direction: 'out', multi: true },
      { id: 'response', label: 'Response', type: 'string', direction: 'out', multi: true },
      { id: 'status', label: 'Status', type: 'number', direction: 'out', multi: true },
      { id: 'ok', label: 'OK', type: 'boolean', direction: 'out', multi: true },
      { id: 'isLoading', label: 'Loading', type: 'boolean', direction: 'out', multi: true },
      { id: 'error', label: 'Error', type: 'string', direction: 'out', multi: true },
    ],
    defaultConfig: {
      url: '',
      method: 'GET',
      headersJson: '{"Content-Type":"application/json"}',
      bodyTemplate: '',
      timeoutMs: 10000,
    },
  },
  'json-parse': {
    kind: 'json-parse',
    category: 'logic',
    title: 'JSON Parse',
    subtitle: 'Extract value by JSON path',
    defaultWidth: 224,
    inputs: [
      { id: 'run', label: 'Parse', type: 'signal', direction: 'in', multi: true },
      { id: 'json', label: 'JSON', type: 'string', direction: 'in' },
    ],
    outputs: [
      { id: 'done', label: 'Done', type: 'signal', direction: 'out', multi: true },
      { id: 'onError', label: 'On Error', type: 'signal', direction: 'out', multi: true },
      { id: 'valid', label: 'Valid', type: 'boolean', direction: 'out', multi: true },
      { id: 'value', label: 'Value', type: 'string', direction: 'out', multi: true },
      { id: 'numberValue', label: 'Number', type: 'number', direction: 'out', multi: true },
      { id: 'boolValue', label: 'Bool', type: 'boolean', direction: 'out', multi: true },
      { id: 'count', label: 'Count', type: 'number', direction: 'out', multi: true },
    ],
    defaultConfig: {
      path: '',
      fallback: '',
      json: '',
    },
  },
  'list-ops': {
    kind: 'list-ops',
    category: 'logic',
    title: 'List / Array',
    subtitle: 'Append, read & format items',
    defaultWidth: 232,
    inputs: [
      { id: 'push', label: 'Push', type: 'signal', direction: 'in', multi: true },
      { id: 'prepend', label: 'Prepend', type: 'signal', direction: 'in', multi: true },
      { id: 'run', label: 'Run Op', type: 'signal', direction: 'in', multi: true },
      { id: 'clear', label: 'Clear', type: 'signal', direction: 'in', multi: true },
      { id: 'removeAt', label: 'Remove At', type: 'signal', direction: 'in', multi: true },
      { id: 'item', label: 'Item', type: 'string', direction: 'in' },
      { id: 'index', label: 'Index', type: 'number', direction: 'in' },
    ],
    outputs: [
      { id: 'onChange', label: 'On Change', type: 'signal', direction: 'out', multi: true },
      { id: 'joined', label: 'Joined', type: 'string', direction: 'out', multi: true },
      { id: 'itemAt', label: 'Item At', type: 'string', direction: 'out', multi: true },
      { id: 'lastItem', label: 'Last Item', type: 'string', direction: 'out', multi: true },
      { id: 'count', label: 'Count', type: 'number', direction: 'out', multi: true },
      { id: 'isEmpty', label: 'Is Empty', type: 'boolean', direction: 'out', multi: true },
      { id: 'json', label: 'JSON', type: 'string', direction: 'out', multi: true },
    ],
    defaultConfig: {
      op: 'push',
      listKey: '',
      initialItems: [],
      item: '',
      index: 0,
      separator: '\n',
      itemTemplate: '{item}',
    },
  },
  'state-switch': {
    kind: 'state-switch',
    category: 'logic',
    title: 'State Switch (A/B)',
    subtitle: 'Flip-Flop: 1st → A, 2nd → B',
    defaultWidth: 208,
    inputs: [
      { id: 'toggle', label: 'Toggle', type: 'signal', direction: 'in', multi: true },
      { id: 'reset', label: 'Reset', type: 'signal', direction: 'in', multi: true },
    ],
    outputs: [
      { id: 'onA', label: 'State A', type: 'signal', direction: 'out', multi: true },
      { id: 'onB', label: 'State B', type: 'signal', direction: 'out', multi: true },
      { id: 'isB', label: 'Is B', type: 'boolean', direction: 'out', multi: true },
    ],
    defaultConfig: {
      initialState: 'a',
    },
  },
  delay: {
    kind: 'delay',
    category: 'logic',
    title: 'Delay',
    subtitle: 'Wait before continuing',
    defaultWidth: 196,
    inputs: [
      { id: 'run', label: 'Run', type: 'signal', direction: 'in', multi: true },
      { id: 'cancel', label: 'Cancel', type: 'signal', direction: 'in', multi: true },
    ],
    outputs: [{ id: 'done', label: 'After', type: 'signal', direction: 'out', multi: true }],
    defaultConfig: {
      delayMs: 300,
    },
  },
  navigate: {
    kind: 'navigate',
    category: 'navigation',
    title: 'Navigate',
    subtitle: 'Switch artboard or back',
    defaultWidth: 214,
    inputs: [{ id: 'run', label: 'Run', type: 'signal', direction: 'in', multi: true }],
    outputs: [{ id: 'done', label: 'Done', type: 'signal', direction: 'out', multi: true }],
    defaultConfig: {
      mode: 'navigate',
      transitionType: 'dissolve',
      durationMs: 280,
      easing: 'ease-out',
    },
  },
  overlay: {
    kind: 'overlay',
    category: 'navigation',
    title: 'Overlay',
    subtitle: 'Open or close modal',
    defaultWidth: 214,
    inputs: [{ id: 'run', label: 'Run', type: 'signal', direction: 'in', multi: true }],
    outputs: [{ id: 'done', label: 'Done', type: 'signal', direction: 'out', multi: true }],
    defaultConfig: {
      mode: 'open',
      closeOnOutsideClick: true,
    },
  },
  'live-preview': {
    kind: 'live-preview',
    category: 'preview',
    title: 'Present Output',
    subtitle: 'Live interactive stage',
    defaultWidth: 372,
    inputs: [{ id: 'flow', label: 'Monitor', type: 'signal', direction: 'in', multi: true }],
    outputs: [],
    defaultConfig: {
      width: 372,
      height: 300,
      pinnedLayerIds: [],
    },
  },
};

export interface EcoFlowNode {
  readonly id: string;
  readonly kind: EcoFlowNodeKind;
  readonly x: number;
  readonly y: number;
  readonly label?: string | undefined;
  readonly config: Readonly<Record<string, unknown>>;
}

export interface EcoFlowEdge {
  readonly id: string;
  readonly fromNodeId: string;
  readonly fromPort: string;
  readonly toNodeId: string;
  readonly toPort: string;
}

export const ECOFLOW_GROUP_COLORS = [
  'violet',
  'blue',
  'emerald',
  'amber',
  'rose',
  'slate',
] as const;

export type EcoFlowGroupColor = (typeof ECOFLOW_GROUP_COLORS)[number];

export interface EcoFlowGroup {
  readonly id: string;
  readonly title: string;
  readonly color: EcoFlowGroupColor;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface EcoFlowCamera {
  readonly panX: number;
  readonly panY: number;
  readonly zoom: number;
}

export interface EcoFlowGraph {
  readonly nodes: readonly EcoFlowNode[];
  readonly edges: readonly EcoFlowEdge[];
  readonly groups?: readonly EcoFlowGroup[] | undefined;
  readonly camera?: EcoFlowCamera | undefined;
}

export function createEmptyEcoFlowGraph(): EcoFlowGraph {
  return {
    nodes: [],
    edges: [],
    groups: [],
    camera: { panX: 0, panY: 0, zoom: 1 },
  };
}

export function createEcoFlowNode(
  kind: EcoFlowNodeKind,
  x: number,
  y: number,
  configOverride?: Readonly<Record<string, unknown>>,
  label?: string,
): EcoFlowNode {
  const def = ECOFLOW_NODE_REGISTRY[kind];
  return {
    id: createId('efnode'),
    kind,
    x: Math.round(x),
    y: Math.round(y),
    ...(label !== undefined && label.trim().length > 0 ? { label: label.trim() } : {}),
    config: {
      ...def.defaultConfig,
      ...(configOverride ?? {}),
    },
  };
}

export function getPortSpec(
  kind: EcoFlowNodeKind,
  portId: string,
  direction: 'in' | 'out',
): EcoFlowPortSpec | undefined {
  const def = ECOFLOW_NODE_REGISTRY[kind];
  const list = direction === 'in' ? def.inputs : def.outputs;
  return list.find((p) => p.id === portId);
}

/**
 * Type-safe port compatibility check:
 * - `signal` connects ONLY to `signal`.
 * - Data ports connect to identical types, plus `boolean`/`number`/`color` can flow into `string` (e.g. Set Text / Condition Value).
 */
export function areEcoFlowPortTypesCompatible(
  fromType: EcoFlowPortType,
  toType: EcoFlowPortType,
): boolean {
  if (fromType === 'signal' || toType === 'signal') {
    return fromType === 'signal' && toType === 'signal';
  }
  if (fromType === toType) return true;
  if (toType === 'string') return true;
  return false;
}

export interface EcoFlowEdgeValidationResult {
  readonly valid: boolean;
  readonly reason?: string | undefined;
  readonly replacesEdgeId?: string | undefined;
}

/**
 * Validates a candidate connection between `fromNodeId.fromPort` (output) and `toNodeId.toPort` (input).
 */
export function validateEcoFlowEdge(
  graph: EcoFlowGraph,
  fromNodeId: string,
  fromPort: string,
  toNodeId: string,
  toPort: string,
): EcoFlowEdgeValidationResult {
  if (fromNodeId === toNodeId) {
    return { valid: false, reason: 'Cannot connect a node to itself.' };
  }
  const fromNode = graph.nodes.find((n) => n.id === fromNodeId);
  const toNode = graph.nodes.find((n) => n.id === toNodeId);
  if (fromNode === undefined || toNode === undefined) {
    return { valid: false, reason: 'Source or target node does not exist.' };
  }
  const outSpec = getPortSpec(fromNode.kind, fromPort, 'out');
  const inSpec = getPortSpec(toNode.kind, toPort, 'in');
  if (outSpec === undefined || inSpec === undefined) {
    return { valid: false, reason: 'Port not found or wrong direction.' };
  }
  if (!areEcoFlowPortTypesCompatible(outSpec.type, inSpec.type)) {
    return {
      valid: false,
      reason: `Incompatible port types (${outSpec.type} cannot connect to ${inSpec.type}).`,
    };
  }
  const duplicate = graph.edges.find(
    (e) =>
      e.fromNodeId === fromNodeId &&
      e.fromPort === fromPort &&
      e.toNodeId === toNodeId &&
      e.toPort === toPort,
  );
  if (duplicate !== undefined) {
    return { valid: false, reason: 'Connection already exists.' };
  }
  let replacesEdgeId: string | undefined;
  if (inSpec.multi !== true) {
    const existing = graph.edges.find(
      (e) => e.toNodeId === toNodeId && e.toPort === toPort,
    );
    if (existing !== undefined) replacesEdgeId = existing.id;
  }
  return { valid: true, ...(replacesEdgeId === undefined ? {} : { replacesEdgeId }) };
}

/** Adds an edge cleanly (replacing any previous wire on a single-input data socket). */
export function connectEcoFlowEdge(
  graph: EcoFlowGraph,
  fromNodeId: string,
  fromPort: string,
  toNodeId: string,
  toPort: string,
): { readonly graph: EcoFlowGraph; readonly edge: EcoFlowEdge | null; readonly reason?: string | undefined } {
  const check = validateEcoFlowEdge(graph, fromNodeId, fromPort, toNodeId, toPort);
  if (!check.valid) {
    return { graph, edge: null, reason: check.reason };
  }
  const edge: EcoFlowEdge = {
    id: createId('efedge'),
    fromNodeId,
    fromPort,
    toNodeId,
    toPort,
  };
  const nextEdges =
    check.replacesEdgeId === undefined
      ? [...graph.edges, edge]
      : [...graph.edges.filter((e) => e.id !== check.replacesEdgeId), edge];
  return {
    graph: { ...graph, edges: nextEdges },
    edge,
  };
}

// ---------------------------------------------------------------------------
// 3. Target Resolution, Single Source of Truth & Pinned Layers Across Artboards
// ---------------------------------------------------------------------------

/** Returns the top-level artboard frame containing `nodeId`, or `null`. */
export function findContainingArtboardId(
  nodes: NodeMap,
  rootId: NodeId,
  nodeId: NodeId,
): NodeId | null {
  let cursor: NodeId | null = nodeId;
  let guard = 0;
  while (cursor !== null && guard < 128) {
    const cur: SceneNode | undefined = nodes[cursor];
    if (cur === undefined) return null;
    if (cur.parent === rootId && cur.type === 'frame') return cur.id;
    cursor = cur.parent;
    guard += 1;
  }
  return null;
}

/**
 * Single Source of Truth for Present Mode:
 * Resolves the authoritative starting artboard from EcoFlow when an Output (`live-preview`)
 * or Start-marked `artboard` node is configured in the graph. Returns `null` if EcoFlow
 * does not specify a start artboard (falling back cleanly to Design's Prototype Flow 1).
 */
export function resolveEcoFlowStartArtboard(doc: DesignDocument): NodeId | null {
  const graph = doc.ecoFlow;
  if (graph === undefined || graph.nodes.length === 0) return null;
  // 1. Artboard node explicitly marked `isStart: true` takes top authority so
  //    switching the live-preview dropdown never hijacks the authored start screen.
  for (const node of graph.nodes) {
    if (node.kind === 'artboard' && node.config.isStart === true) {
      const abId = typeof node.config.artboardId === 'string' ? (node.config.artboardId as NodeId) : null;
      if (abId !== null && doc.nodes[abId]?.type === 'frame') {
        return abId;
      }
    }
  }
  // 2. Fallback to `live-preview` (Present Output) configured artboard
  for (const node of graph.nodes) {
    if (node.kind === 'live-preview') {
      const abId = typeof node.config.artboardId === 'string' ? (node.config.artboardId as NodeId) : null;
      if (abId !== null && doc.nodes[abId]?.type === 'frame') {
        return abId;
      }
    }
  }
  return null;
}

export type PresentStartSource = 'explicit' | 'ecoflow' | 'flow' | 'selected' | 'first' | 'none';

export interface PresentStartResolution {
  readonly artboardId: NodeId | null;
  readonly source: PresentStartSource;
  readonly artboardName: string | null;
}

/**
 * Unified, zero-conflict Present start resolution shared by TopBar, EditorShell,
 * and PrototypePlayer:
 * 1. Explicit override (only when user explicitly chooses "Preview Selected Artboard")
 * 2. EcoFlow authoritative start (`Present Output` or `isStart` artboard node)
 * 3. Authored Prototype Flow start (`doc.flows`)
 * 4. Currently selected artboard (ONLY when neither EcoFlow nor an authored Flow defines a start)
 * 5. First top-level artboard fallback
 */
export function resolvePresentStartArtboard(
  doc: DesignDocument,
  options: {
    readonly explicitArtboardId?: NodeId | null | undefined;
    readonly selectedArtboardId?: NodeId | null | undefined;
  } = {},
): PresentStartResolution {
  const resolveFrame = (id: NodeId | null | undefined): SceneNode | null => {
    if (id === null || id === undefined) return null;
    const node = doc.nodes[id];
    return node !== undefined && node.type === 'frame' ? node : null;
  };

  const explicit = resolveFrame(options.explicitArtboardId);
  if (explicit !== null) {
    return { artboardId: explicit.id, source: 'explicit', artboardName: explicit.name };
  }

  const ecoFlowStart = resolveFrame(resolveEcoFlowStartArtboard(doc));
  if (ecoFlowStart !== null) {
    return { artboardId: ecoFlowStart.id, source: 'ecoflow', artboardName: ecoFlowStart.name };
  }

  if (doc.flows !== undefined) {
    for (const flow of Object.values(doc.flows)) {
      const flowStart = resolveFrame(flow.startFrameId);
      if (flowStart !== null) {
        return { artboardId: flowStart.id, source: 'flow', artboardName: flowStart.name };
      }
    }
  }

  const selected = resolveFrame(options.selectedArtboardId);
  if (selected !== null) {
    return { artboardId: selected.id, source: 'selected', artboardName: selected.name };
  }

  const root = doc.nodes[doc.rootId];
  if (root !== undefined) {
    for (const childId of root.children) {
      const frame = resolveFrame(childId);
      if (frame !== null) {
        return { artboardId: frame.id, source: 'first', artboardName: frame.name };
      }
    }
  }

  return { artboardId: null, source: 'none', artboardName: null };
}

/**
 * Resolves the concrete non-artboard layer(s) to pin or hit-test for an `ecomotion-card`.
 * When an EcoMotion clip is owned by a whole artboard (e.g. `Desktop · Click Motion`
 * animating `Group -> Ellipse`), this walks each animated child up to its top-most direct
 * child component inside that artboard (`Group`) so pinning floats ONLY the interactive
 * component across artboards without covering the destination background.
 */
export function resolveSmartMotionPinLayerIds(
  doc: DesignDocument,
  sourceNodeId: NodeId | undefined,
  clip: MotionClip | undefined,
): readonly NodeId[] {
  if (sourceNodeId === undefined) return [];
  const hitTarget = clip?.hitTargetNodeId;
  if (hitTarget !== undefined) {
    const hitNode = doc.nodes[hitTarget];
    if (hitNode !== undefined && hitNode.parent !== doc.rootId) {
      return [hitTarget];
    }
  }
  const sourceNode = doc.nodes[sourceNodeId];
  if (sourceNode === undefined) return [];
  if (sourceNode.parent !== doc.rootId) {
    return [sourceNodeId];
  }

  // Artboard-owned EcoMotion clip: collect ONLY actually animated target node IDs
  // (explicit channelTracks / presetBlocks first; legacy keyframe snapshots only by
  // diffing properties across keyframes so static sibling cards on the artboard are
  // NEVER grabbed or pinned onto other screens!).
  const rawTargets = new Set<NodeId>();
  if (clip !== undefined) {
    for (const tr of clip.channelTracks ?? []) rawTargets.add(tr.nodeId);
    for (const tr of clip.reverseChannelTracks ?? []) rawTargets.add(tr.nodeId);
    for (const pb of clip.presetBlocks ?? []) rawTargets.add(pb.nodeId);
    for (const pb of clip.reversePresetBlocks ?? []) rawTargets.add(pb.nodeId);
    if (rawTargets.size === 0 && clip.keyframes.length >= 2) {
      const firstKf = clip.keyframes[0]!;
      for (let i = 1; i < clip.keyframes.length; i += 1) {
        const kf = clip.keyframes[i]!;
        for (const [nid, snap] of Object.entries(kf.nodes)) {
          if (nid === sourceNodeId) continue;
          const base = firstKf.nodes[nid];
          if (base === undefined) {
            rawTargets.add(nid as NodeId);
            continue;
          }
          const changed =
            Math.abs(snap.position.x - base.position.x) > 0.01 ||
            Math.abs(snap.position.y - base.position.y) > 0.01 ||
            Math.abs(snap.size.width - base.size.width) > 0.01 ||
            Math.abs(snap.size.height - base.size.height) > 0.01 ||
            Math.abs(snap.rotation - base.rotation) > 0.0005 ||
            Math.abs(snap.opacity - base.opacity) > 0.001 ||
            snap.visible !== base.visible ||
            Math.abs(snap.cornerRadius - base.cornerRadius) > 0.01 ||
            JSON.stringify(snap.fills) !== JSON.stringify(base.fills) ||
            JSON.stringify(snap.strokes) !== JSON.stringify(base.strokes) ||
            (snap.type === 'text' &&
              base.type === 'text' &&
              (snap.text !== base.text || snap.color !== base.color));
          if (changed) {
            rawTargets.add(nid as NodeId);
          }
        }
      }
    }
  }

  const eventTargetIds = new Set<NodeId>();
  for (const efNode of doc.ecoFlow?.nodes ?? []) {
    if (efNode.kind === 'layer-event' && typeof efNode.config.targetNodeId === 'string') {
      eventTargetIds.add(efNode.config.targetNodeId as NodeId);
    }
  }

  const subtreeHasUnrelatedEventTarget = (containerId: NodeId, allowedTargetId: NodeId): boolean => {
    if (eventTargetIds.size === 0) return false;
    const allowedSubtree = new Set<NodeId>(descendantsOf(doc.nodes, allowedTargetId, true));
    for (const descId of descendantsOf(doc.nodes, containerId, false)) {
      if (eventTargetIds.has(descId) && !allowedSubtree.has(descId)) {
        return true;
      }
    }
    return false;
  };

  const lifted: NodeId[] = [];
  const seen = new Set<NodeId>();
  const boardW = Math.max(1, sourceNode.size.width);
  const boardH = Math.max(1, sourceNode.size.height);
  for (const tid of rawTargets) {
    if (tid === sourceNodeId) continue;
    let cur: NodeId | null = tid;
    let guard = 0;
    while (cur !== null && guard < 128) {
      const node: SceneNode | undefined = doc.nodes[cur];
      if (node === undefined) break;
      if (node.parent === sourceNodeId) {
        // Guard against lifting an Auto Layout section/row/page container or a container
        // holding unrelated interactive cards (which would graft whole sections of screen 1
        // onto destination artboards); only lift to small self-contained widget wrappers
        // (e.g. a Toggle Group containing Track + Knob).
        const isAutoLayoutMultiChild =
          cur !== tid &&
          node.type === 'frame' &&
          node.layoutMode !== undefined &&
          node.layoutMode !== 'none' &&
          node.children.some((cid) => !rawTargets.has(cid));
        const isLargeSection =
          cur !== tid &&
          (node.size.width > boardW * 0.48 || node.size.height > boardH * 0.35);
        const hasOtherInteractiveTargets =
          cur !== tid && subtreeHasUnrelatedEventTarget(cur, tid);
        const chosen =
          isAutoLayoutMultiChild || isLargeSection || hasOtherInteractiveTargets ? tid : cur;
        if (!seen.has(chosen)) {
          seen.add(chosen);
          lifted.push(chosen);
        }
        break;
      }
      cur = node.parent;
      guard += 1;
    }
  }
  return lifted;
}

/**
 * Collects all scene layer IDs pinned across artboards in EcoFlow
 * (from `ecomotion-card` `pinAcrossArtboards: true` and `live-preview` `pinnedLayerIds`).
 */
export function getEcoFlowPinnedLayerIds(doc: DesignDocument): readonly NodeId[] {
  const graph = doc.ecoFlow;
  if (graph === undefined || graph.nodes.length === 0) return [];
  const seen = new Set<NodeId>();
  const ordered: NodeId[] = [];
  const addId = (id: NodeId | undefined) => {
    if (id === undefined || seen.has(id)) return;
    const n = doc.nodes[id];
    if (n === undefined || n.parent === doc.rootId) return; // never pin whole artboards
    seen.add(id);
    ordered.push(id);
  };

  for (const node of graph.nodes) {
    if (node.kind === 'ecomotion-card' && node.config.pinAcrossArtboards === true) {
      const explicitPin =
        typeof node.config.pinLayerId === 'string' && node.config.pinLayerId.length > 0
          ? (node.config.pinLayerId as NodeId)
          : undefined;
      const explicitHit =
        typeof node.config.hitTargetNodeId === 'string' && node.config.hitTargetNodeId.length > 0
          ? (node.config.hitTargetNodeId as NodeId)
          : undefined;
      if (explicitPin !== undefined) {
        addId(explicitPin);
      } else if (explicitHit !== undefined && doc.nodes[explicitHit]?.parent !== doc.rootId) {
        addId(explicitHit);
      } else {
        const resolved = resolveEcoFlowMotionCardTarget(doc, node);
        if (!resolved.missing) {
          const triggerOverride =
            typeof node.config.triggerOverride === 'string' ? node.config.triggerOverride : 'auto';
          const effectiveTrigger =
            triggerOverride === 'auto' ? resolved.clip?.trigger : triggerOverride;
          const isArtboardOwnedAutoClip =
            resolved.sourceNodeId !== undefined &&
            doc.nodes[resolved.sourceNodeId]?.parent === doc.rootId &&
            effectiveTrigger === 'auto';
          // Legacy `.studio` files created before `pinAcrossArtboards` defaulted to `false`
          // may carry `pinAcrossArtboards: true` on artboard-level background `auto` loops
          // (e.g. a decorative spinner on Screen 1). Never auto-graft those onto other screens
          // unless the author explicitly picked a `pinLayerId`.
          if (isArtboardOwnedAutoClip) continue;
          const smartIds = resolveSmartMotionPinLayerIds(doc, resolved.sourceNodeId, resolved.clip);
          for (const sid of smartIds) addId(sid);
          if (
            resolved.sourceNodeId !== undefined &&
            doc.nodes[resolved.sourceNodeId]?.parent !== doc.rootId &&
            resolved.clip?.hitTargetNodeId !== undefined &&
            resolved.clip.hitTargetNodeId !== resolved.sourceNodeId &&
            !nodeMatchesTargetOrAncestor(doc.nodes, resolved.sourceNodeId, resolved.clip.hitTargetNodeId)
          ) {
            addId(resolved.sourceNodeId);
          }
        }
      }
    } else if (node.kind === 'live-preview' && Array.isArray(node.config.pinnedLayerIds)) {
      for (const raw of node.config.pinnedLayerIds) {
        if (typeof raw === 'string') addId(raw as NodeId);
      }
    }
  }
  return ordered;
}

/**
 * Returns the set of EcoMotion timeline owner IDs whose runtimes should be preserved
 * across artboard switches (i.e. ONLY pinned layers and their ancestor/artboard motion owners).
 * Non-pinned cards are intentionally excluded so separate per-artboard buttons reset cleanly
 * when re-entering their artboard.
 */
export function getEcoFlowPinnedMotionOwnerIds(doc: DesignDocument): ReadonlySet<NodeId> {
  const owners = new Set<NodeId>();
  const pinnedIds = getEcoFlowPinnedLayerIds(doc);
  for (const pinId of pinnedIds) {
    let cursor: NodeId | null = pinId;
    let guard = 0;
    while (cursor !== null && cursor !== doc.rootId && guard < 128) {
      const n: SceneNode | undefined = doc.nodes[cursor];
      if (n === undefined) break;
      if (n.motion !== undefined || cursor === pinId) {
        owners.add(cursor);
      }
      cursor = n.parent;
      guard += 1;
    }
  }
  const graph = doc.ecoFlow;
  if (graph !== undefined) {
    for (const node of graph.nodes) {
      if (node.kind === 'ecomotion-card' && node.config.pinAcrossArtboards === true) {
        const resolved = resolveEcoFlowMotionCardTarget(doc, node);
        if (!resolved.missing && resolved.sourceNodeId !== undefined) {
          owners.add(resolved.sourceNodeId);
        }
      }
    }
  }
  return owners;
}

/**
 * Resets runtime state (`isOn`, `progress`) of non-pinned `ecomotion-card` nodes belonging
 * to `artboardId` when re-entering that artboard, so two-button multi-artboard flows never
 * leave previously visited artboard buttons stuck in their completed end pose.
 */
export function resetUnpinnedEcoFlowCardsOnArtboard(
  doc: DesignDocument,
  state: EcoFlowRuntimeState,
  artboardId: NodeId | null,
): EcoFlowRuntimeState {
  if (artboardId === null || doc.ecoFlow === undefined || doc.ecoFlow.nodes.length === 0) {
    return state;
  }
  const pinnedOwners = getEcoFlowPinnedMotionOwnerIds(doc);
  let nextMotionCards: Record<string, EcoFlowMotionCardRuntimeState> | null = null;

  for (const node of doc.ecoFlow.nodes) {
    if (node.kind !== 'ecomotion-card') continue;
    if (node.config.pinAcrossArtboards === true) continue;
    const resolved = resolveEcoFlowMotionCardTarget(doc, node);
    if (resolved.missing || resolved.sourceNodeId === undefined) continue;
    if (pinnedOwners.has(resolved.sourceNodeId)) continue;
    const ownerBoard: NodeId | null =
      resolved.sourceNodeId === artboardId
        ? artboardId
        : findContainingArtboardId(doc.nodes, doc.rootId, resolved.sourceNodeId);
    if (ownerBoard !== artboardId) continue;

    const prev = state.motionCards[node.id];
    if (prev !== undefined && (prev.isOn || prev.progress !== 0 || prev.direction !== 'forward')) {
      if (nextMotionCards === null) nextMotionCards = { ...state.motionCards };
      nextMotionCards[node.id] = { isOn: false, progress: 0, direction: 'forward' };
    }
  }

  return nextMotionCards === null ? state : { ...state, motionCards: nextMotionCards };
}

/**
 * Transitions the EcoMotion runtime map when entering `targetArtboardId`:
 * - Preserves pinned motion owners across all artboards (`pinnedMotionOwnerIds`).
 * - Preserves outgoing artboard runtimes (other than `targetArtboardId`) so the outgoing
 *   artboard keeps its exact finished animation pose during dissolve/slide fade-out with
 *   zero snap-back flash.
 * - Cleanly resets non-pinned runtimes belonging to `targetArtboardId` to fresh initial
 *   rest state (`0ms`) so returning to an artboard always replays cleanly.
 */
export function transitionMotionRuntimesForArtboardEntry(
  nodes: NodeMap,
  rootId: NodeId,
  prevRuntimes: Readonly<Record<NodeId, MotionNodeRuntime>>,
  targetArtboardId: NodeId,
  pinnedMotionOwnerIds: ReadonlySet<NodeId>,
  nowMs: number,
): Readonly<Record<NodeId, MotionNodeRuntime>> {
  const freshTarget = createInitialMotionRuntimes(nodes, targetArtboardId, nowMs);
  const next: Record<NodeId, MotionNodeRuntime> = { ...freshTarget };
  for (const [ownerId, rt] of Object.entries(prevRuntimes)) {
    if (pinnedMotionOwnerIds.has(ownerId)) {
      next[ownerId] = rt;
      continue;
    }
    const ownerBoard: NodeId | null =
      ownerId === targetArtboardId
        ? targetArtboardId
        : findContainingArtboardId(nodes, rootId, ownerId);
    if (ownerBoard !== targetArtboardId) {
      // Keep outgoing artboard's runtime intact (including live playback for `On ON -> Show`
      // transitions and finished end poses for `On Complete -> Show`) so custom EcoMotion
      // animations never freeze at 0ms or snap back during fade-out!
      next[ownerId] = rt;
    }
  }
  return next;
}

export interface CompletedMotionClipFilter {
  readonly nodes: NodeMap;
  readonly rootId: NodeId;
  readonly activeArtboardId: NodeId | null;
  readonly pinnedMotionOwnerIds?: ReadonlySet<NodeId> | undefined;
}

/**
 * Inspects previous vs stepped `MotionNodeRuntime` maps (both multi-clip `clipStates`
 * and legacy top-level fields) to emit every `{ ownerNodeId, clipId }` that just completed.
 * When `filter` is provided, suppresses stale completion events from outgoing non-pinned
 * artboards finishing their animation in the background during a screen transition.
 */
export function collectCompletedMotionClips(
  prevRuntimes: Readonly<Record<NodeId, MotionNodeRuntime>>,
  nextRuntimes: Readonly<Record<NodeId, MotionNodeRuntime>>,
  filter?: CompletedMotionClipFilter,
): readonly { readonly ownerNodeId: NodeId; readonly clipId: string }[] {
  const completed: { readonly ownerNodeId: NodeId; readonly clipId: string }[] = [];
  const seen = new Set<string>();
  const isOwnerEligible = (ownerNodeId: NodeId): boolean => {
    if (filter === undefined || filter.activeArtboardId === null) return true;
    if (filter.pinnedMotionOwnerIds?.has(ownerNodeId)) return true;
    const ownerBoard: NodeId | null =
      ownerNodeId === filter.activeArtboardId
        ? filter.activeArtboardId
        : findContainingArtboardId(filter.nodes, filter.rootId, ownerNodeId);
    return ownerBoard === filter.activeArtboardId;
  };
  const pushOnce = (ownerNodeId: NodeId, clipId: string) => {
    if (!isOwnerEligible(ownerNodeId)) return;
    const k = `${ownerNodeId}::${clipId}`;
    if (seen.has(k)) return;
    seen.add(k);
    completed.push({ ownerNodeId, clipId });
  };

  for (const [ownerId, prevRt] of Object.entries(prevRuntimes)) {
    const nextRt = nextRuntimes[ownerId];
    if (prevRt.clipStates !== undefined && Object.keys(prevRt.clipStates).length > 0) {
      for (const [cid, prevCs] of Object.entries(prevRt.clipStates)) {
        const nextCs = nextRt?.clipStates?.[cid];
        if (prevCs.playing && (nextCs === undefined || !nextCs.playing)) {
          pushOnce(ownerId as NodeId, cid);
        }
      }
    } else if (prevRt.playing && (nextRt === undefined || !nextRt.playing)) {
      const clipId = nextRt?.clipId ?? prevRt.clipId ?? 'clip-primary';
      pushOnce(ownerId as NodeId, clipId);
    }
  }
  return completed;
}

/**
 * Grafts persistent/pinned layers from their home artboards onto `activeArtboardId`
 * (preserving exact artboard-relative coordinates and live EcoMotion animations)
 * so interactive components like a Toggle or Nav Bar stay alive and clickable across artboard switches.
 */
export function composePinnedLayersIntoArtboard(
  baseNodes: NodeMap,
  rootId: NodeId,
  activeArtboardId: NodeId | null,
  pinnedLayerIds: readonly NodeId[],
  motionRuntimes?: Readonly<Record<NodeId, MotionNodeRuntime>>,
): NodeMap {
  if (activeArtboardId === null || pinnedLayerIds.length === 0) return baseNodes;
  const activeBoard = baseNodes[activeArtboardId];
  if (activeBoard === undefined || activeBoard.type !== 'frame') return baseNodes;

  // First compose EcoMotion on each unique home artboard of pinned layers that aren't on activeArtboardId
  let workingNodes: NodeMap = baseNodes;
  const externalPins: { readonly id: NodeId; readonly homeBoardId: NodeId }[] = [];
  const composedHomeBoards = new Set<NodeId>();

  for (const pinId of pinnedLayerIds) {
    if (workingNodes[pinId] === undefined) continue;
    const homeBoardId = findContainingArtboardId(workingNodes, rootId, pinId);
    if (homeBoardId === null || homeBoardId === activeArtboardId) continue;
    if (motionRuntimes !== undefined && !composedHomeBoards.has(homeBoardId)) {
      workingNodes = composeFrameWithMotion(workingNodes, homeBoardId, motionRuntimes);
      composedHomeBoards.add(homeBoardId);
    }
    externalPins.push({ id: pinId, homeBoardId });
  }

  if (externalPins.length === 0) return workingNodes;

  // Avoid pinning a child whose ancestor is also pinned
  const externalPinSet = new Set(externalPins.map((p) => p.id));
  const filteredPins = externalPins.filter(({ id }) => {
    let cursor: NodeId | null = workingNodes[id]?.parent ?? null;
    let guard = 0;
    while (cursor !== null && guard < 128) {
      if (externalPinSet.has(cursor)) return false;
      cursor = workingNodes[cursor]?.parent ?? null;
      guard += 1;
    }
    return true;
  });

  if (filteredPins.length === 0) return workingNodes;

  const nextNodes: Record<NodeId, SceneNode> = { ...workingNodes };
  const addedChildIds: NodeId[] = [];

  for (const { id: pinId, homeBoardId } of filteredPins) {
    const pinNode = workingNodes[pinId];
    if (pinNode === undefined) continue;
    const pinWorld = worldMatrix(workingNodes, pinId);
    const homeWorld = worldMatrix(workingNodes, homeBoardId);
    const relX = pinWorld.e - homeWorld.e;
    const relY = pinWorld.f - homeWorld.f;
    nextNodes[pinId] = {
      ...pinNode,
      parent: activeArtboardId,
      position: { x: relX, y: relY },
    };
    if (!activeBoard.children.includes(pinId)) {
      addedChildIds.push(pinId);
    }
  }

  if (addedChildIds.length > 0) {
    nextNodes[activeArtboardId] = {
      ...activeBoard,
      children: [...activeBoard.children, ...addedChildIds],
    };
  }
  return nextNodes;
}

export function resolveEcoFlowMotionCardTarget(
  doc: DesignDocument,
  node: EcoFlowNode,
): {
  readonly sourceNodeId: NodeId | undefined;
  readonly clipId: string | undefined;
  readonly asset: MotionAsset | undefined;
  readonly sceneNode: SceneNode | undefined;
  readonly clip: MotionClip | undefined;
  readonly missing: boolean;
} {
  const assetId = typeof node.config.assetId === 'string' ? node.config.assetId : undefined;
  const asset = assetId
    ? (doc.motionAssets ?? []).find((a) => a.id === assetId)
    : undefined;
  const sourceNodeId =
    asset?.sourceNodeId ??
    (typeof node.config.sourceNodeId === 'string' ? (node.config.sourceNodeId as NodeId) : undefined);
  const clipId =
    asset?.clipId ??
    (typeof node.config.clipId === 'string' ? node.config.clipId : undefined);
  if (sourceNodeId === undefined) {
    return { sourceNodeId: undefined, clipId: undefined, asset, sceneNode: undefined, clip: undefined, missing: true };
  }
  const sceneNode = doc.nodes[sourceNodeId];
  if (sceneNode === undefined || sceneNode.motion === undefined) {
    return { sourceNodeId, clipId, asset, sceneNode: undefined, clip: undefined, missing: true };
  }
  const clips = getMotionClips(sceneNode.motion);
  const clip = clipId ? clips.find((c) => c.id === clipId) ?? clips[0] : clips[0];
  if (clip === undefined || !clipHasAnimation(clip)) {
    return { sourceNodeId, clipId, asset, sceneNode, clip: undefined, missing: true };
  }
  return {
    sourceNodeId,
    clipId: clip.id,
    asset,
    sceneNode,
    clip,
    missing: false,
  };
}

/**
 * Checks whether an EcoFlow node's referenced scene target/variable/asset still exists.
 */
export function getEcoFlowNodeTargetStatus(
  doc: DesignDocument,
  node: EcoFlowNode,
): { readonly missing: boolean; readonly message?: string } {
  switch (node.kind) {
    case 'artboard': {
      const abId = typeof node.config.artboardId === 'string' ? node.config.artboardId : undefined;
      if (abId !== undefined && doc.nodes[abId] === undefined) {
        return { missing: true, message: 'Artboard missing' };
      }
      return { missing: false };
    }
    case 'ecomotion-card': {
      const resolved = resolveEcoFlowMotionCardTarget(doc, node);
      if (resolved.missing) {
        return { missing: true, message: 'Source missing' };
      }
      return { missing: false };
    }
    case 'layer-event': {
      if (node.config.event === 'key') return { missing: false };
      const targetId = typeof node.config.targetNodeId === 'string' ? node.config.targetNodeId : undefined;
      if (targetId !== undefined && doc.nodes[targetId] === undefined) {
        return { missing: true, message: 'Target missing' };
      }
      return { missing: false };
    }
    case 'text-input': {
      const targetId = typeof node.config.targetNodeId === 'string' && node.config.targetNodeId.length > 0
        ? node.config.targetNodeId
        : undefined;
      if (targetId !== undefined && doc.nodes[targetId] === undefined) {
        return { missing: true, message: 'Target missing' };
      }
      const varId = typeof node.config.variableId === 'string' && node.config.variableId.length > 0
        ? node.config.variableId
        : undefined;
      if (varId !== undefined && doc.variables[varId] === undefined) {
        return { missing: true, message: 'Variable missing' };
      }
      return { missing: false };
    }
    case 'set-transform':
    case 'set-style':
    case 'set-visibility':
    case 'set-text': {
      const targetId = typeof node.config.targetNodeId === 'string' ? node.config.targetNodeId : undefined;
      if (targetId === undefined) return { missing: false };
      if (doc.nodes[targetId] === undefined) {
        return { missing: true, message: 'Target missing' };
      }
      return { missing: false };
    }
    case 'variable':
    case 'condition':
    case 'list-ops': {
      const varId = typeof node.config.variableId === 'string' && node.config.variableId.length > 0
        ? node.config.variableId
        : undefined;
      if (varId !== undefined && doc.variables[varId] === undefined) {
        return { missing: true, message: 'Variable missing' };
      }
      return { missing: false };
    }
    case 'navigate':
    case 'overlay': {
      const targetArtboardId =
        typeof node.config.targetArtboardId === 'string' ? node.config.targetArtboardId : undefined;
      if (targetArtboardId !== undefined && doc.nodes[targetArtboardId] === undefined) {
        return { missing: true, message: 'Artboard missing' };
      }
      return { missing: false };
    }
    case 'live-preview': {
      const artboardId =
        typeof node.config.artboardId === 'string' ? node.config.artboardId : undefined;
      if (artboardId !== undefined && doc.nodes[artboardId] === undefined) {
        return { missing: true, message: 'Artboard missing' };
      }
      return { missing: false };
    }
    default:
      return { missing: false };
  }
}

/**
 * Returns the set of `ownerNodeId::clipId` keys currently wired into `doc.ecoFlow`
 * as interactive `ecomotion-card` nodes so `PrototypePlayer` never double-triggers them.
 */
export function getEcoFlowOwnedMotionKeys(doc: DesignDocument): ReadonlySet<string> {
  const keys = new Set<string>();
  const graph = doc.ecoFlow;
  if (graph === undefined || graph.nodes.length === 0) return keys;
  for (const node of graph.nodes) {
    if (node.kind !== 'ecomotion-card') continue;
    const triggerOverride =
      typeof node.config.triggerOverride === 'string' ? node.config.triggerOverride : 'auto';
    if (triggerOverride === 'manual') continue;
    const resolved = resolveEcoFlowMotionCardTarget(doc, node);
    if (!resolved.missing && resolved.sourceNodeId !== undefined && resolved.clipId !== undefined) {
      keys.add(`${resolved.sourceNodeId}::${resolved.clipId}`);
    }
  }
  return keys;
}

// ---------------------------------------------------------------------------
// 4. Pure Headless EcoFlow Runtime Engine
// ---------------------------------------------------------------------------

export const ECOFLOW_MAX_STEPS_PER_WAVE = 64;
export const ECOFLOW_PULSE_TTL_MS = 650;

export interface EcoFlowMotionCardRuntimeState {
  readonly isOn: boolean;
  readonly progress: number;
  readonly direction: 'forward' | 'reverse';
}

export interface EcoFlowRandomRuntimeState {
  readonly number: number;
  readonly color: string;
  readonly bool: boolean;
}

export interface EcoFlowIntervalRuntimeState {
  readonly running: boolean;
  readonly count: number;
  readonly nextTickMs: number;
}

export interface EcoFlowAnimatedValue<T> {
  readonly from: T;
  readonly to: T;
  readonly startMs: number;
  readonly durationMs: number;
  readonly easing: PrototypeEasing;
}

export interface EcoFlowNodeOverride {
  readonly fillColor?: EcoFlowAnimatedValue<string> | undefined;
  readonly strokeColor?: EcoFlowAnimatedValue<string> | undefined;
  readonly strokeWidth?: number | undefined;
  readonly opacity?: EcoFlowAnimatedValue<number> | undefined;
  readonly cornerRadius?: EcoFlowAnimatedValue<number> | undefined;
  readonly blurRadius?: EcoFlowAnimatedValue<number> | undefined;
  readonly x?: EcoFlowAnimatedValue<number> | undefined;
  readonly y?: EcoFlowAnimatedValue<number> | undefined;
  readonly scale?: EcoFlowAnimatedValue<number> | undefined;
  readonly rotationDeg?: EcoFlowAnimatedValue<number> | undefined;
  readonly width?: EcoFlowAnimatedValue<number> | undefined;
  readonly height?: EcoFlowAnimatedValue<number> | undefined;
  readonly visible?: boolean | undefined;
  readonly text?: string | undefined;
}

export interface EcoFlowPendingDelay {
  readonly id: string;
  readonly nodeId: string;
  readonly outPort: string;
  readonly fireAtMs: number;
}

export interface EcoFlowSignalPulse {
  readonly id: string;
  readonly edgeId?: string | undefined;
  readonly fromNodeId?: string | undefined;
  readonly toNodeId: string;
  readonly toPort?: string | undefined;
  readonly firedAtMs: number;
}

export interface EcoFlowMotionCommand {
  readonly flowNodeId: string;
  readonly ownerNodeId: NodeId;
  readonly clipId: string;
  readonly command: 'toggle' | 'forward' | 'reverse' | 'scrub';
  readonly progress?: number | undefined;
}

export type EcoFlowNavigationCommand =
  | {
      readonly kind: 'navigate';
      readonly targetArtboardId: NodeId;
      readonly transitionType: PrototypeTransitionType;
      readonly durationMs: number;
      readonly easing: PrototypeEasing;
    }
  | { readonly kind: 'back' }
  | {
      readonly kind: 'open-overlay';
      readonly targetArtboardId: NodeId;
      readonly closeOnOutsideClick: boolean;
    }
  | { readonly kind: 'close-overlay' };

export interface EcoFlowFetchRuntimeState {
  readonly isLoading: boolean;
  readonly status: number;
  readonly ok: boolean;
  readonly response: string;
  readonly error: string;
}

export interface EcoFlowJsonRuntimeState {
  readonly valid: boolean;
  readonly value: string;
  readonly numberValue: number;
  readonly boolValue: boolean;
  readonly count: number;
}

export interface EcoFlowFetchCommand {
  readonly nodeId: string;
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string | undefined;
  readonly timeoutMs: number;
}

export interface EcoFlowTextInputOverlaySpec {
  readonly flowNodeId: string;
  readonly targetNodeId: NodeId;
  readonly placeholderTextNodeId?: NodeId | undefined;
  readonly suppressedTextNodeIds?: readonly NodeId[] | undefined;
  readonly bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly placeholder: string;
  readonly inputType: 'text' | 'password' | 'email' | 'number';
  readonly multiline: boolean;
  readonly submitOnEnter: boolean;
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly fontWeight: number;
  readonly textColor: string;
  readonly backgroundColor: string;
  readonly hasOpaqueFill: boolean;
  readonly borderColor: string;
  readonly borderWidth: number;
  readonly cornerRadius: number;
  readonly paddingLeft: number;
  readonly paddingRight: number;
  readonly paddingTop: number;
  readonly paddingBottom: number;
  readonly textAlign: 'left' | 'center' | 'right';
}

export interface EcoFlowRuntimeState {
  readonly activeArtboardId: NodeId | null;
  readonly motionCards: Readonly<Record<string, EcoFlowMotionCardRuntimeState>>;
  readonly switchStates: Readonly<Record<string, 'idle' | 'a' | 'b'>>;
  readonly counters: Readonly<Record<string, number>>;
  readonly multiSwitchStates: Readonly<Record<string, number>>;
  readonly sequenceIndices: Readonly<Record<string, number>>;
  readonly randomValues: Readonly<Record<string, EcoFlowRandomRuntimeState>>;
  readonly intervals: Readonly<Record<string, EcoFlowIntervalRuntimeState>>;
  readonly variables: Readonly<Record<string, string | number | boolean>>;
  readonly textInputs: Readonly<Record<string, string>>;
  readonly fetchStates: Readonly<Record<string, EcoFlowFetchRuntimeState>>;
  readonly jsonResults: Readonly<Record<string, EcoFlowJsonRuntimeState>>;
  readonly lists: Readonly<Record<string, readonly string[]>>;
  readonly overrides: Readonly<Record<NodeId, EcoFlowNodeOverride>>;
  readonly pendingDelays: readonly EcoFlowPendingDelay[];
  readonly pulses: readonly EcoFlowSignalPulse[];
  readonly loopGuardWarnings: Readonly<Record<string, string>>;
  readonly previewActiveCount: number;
}

export interface EcoFlowDispatchResult {
  readonly state: EcoFlowRuntimeState;
  readonly motionCommands: readonly EcoFlowMotionCommand[];
  readonly navigationCommands: readonly EcoFlowNavigationCommand[];
  readonly fetchCommands?: readonly EcoFlowFetchCommand[] | undefined;
  readonly handled: boolean;
}

const RANDOM_PALETTE: readonly string[] = [
  '#3B82F6',
  '#8B5CF6',
  '#EC4899',
  '#F43F5E',
  '#F97316',
  '#F59E0B',
  '#10B981',
  '#06B6D4',
  '#6366F1',
  '#14B8A6',
];

function parseListInitialItems(raw: unknown): readonly string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => (typeof item === 'string' ? item : String(item)));
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return [];
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          return parsed.map((item) => (typeof item === 'string' ? item : JSON.stringify(item)));
        }
      } catch {
        // Fallback to newline split
      }
    }
    return raw.split(/\r?\n/).filter((line) => line.length > 0);
  }
  return [];
}

function resolveEcoFlowListStorageKey(node: EcoFlowNode): string {
  const key = typeof node.config.listKey === 'string' ? node.config.listKey.trim() : '';
  return key.length > 0 ? key : node.id;
}

function formatListInsertedItem(rawItem: string, oneBasedIndex: number, template: unknown): string {
  const tpl = typeof template === 'string' ? template : '{item}';
  if (tpl.trim().length === 0 || tpl.trim() === '{item}') return rawItem;
  return tpl
    .replace(/\{\{\s*(?:item|value)\s*\}\}|\{\s*(?:item|value)\s*\}/gi, rawItem)
    .replace(/\{\{\s*index\s*\}\}|\{\s*index\s*\}/gi, String(oneBasedIndex));
}

function unescapeSeparator(raw: unknown): string {
  if (typeof raw !== 'string') return '\n';
  return raw.replace(/\\n/g, '\n').replace(/\\t/g, '\t');
}

function syncEcoFlowVariableValue(
  doc: DesignDocument,
  variables: Record<string, string | number | boolean>,
  varId: string | undefined,
  rawVal: string,
): void {
  if (!varId || doc.variables[varId] === undefined) return;
  const def = doc.variables[varId]!;
  if (def.type === 'number') {
    const n = Number(rawVal);
    if (Number.isFinite(n)) variables[varId] = n;
  } else if (def.type === 'boolean') {
    variables[varId] = rawVal === 'true' || rawVal === '1';
  } else {
    variables[varId] = rawVal;
  }
}

export function createEcoFlowRuntimeState(
  doc: DesignDocument,
  initialVariables?: Readonly<Record<string, string | number | boolean>>,
  initialArtboardId?: NodeId | null,
): EcoFlowRuntimeState {
  const vars: Record<string, string | number | boolean> = {};
  for (const [id, def] of Object.entries(doc.variables ?? {})) {
    vars[id] = def.value;
  }
  if (initialVariables !== undefined) {
    for (const [id, val] of Object.entries(initialVariables)) {
      vars[id] = val;
    }
  }
  const switchStates: Record<string, 'idle' | 'a' | 'b'> = {};
  const motionCards: Record<string, EcoFlowMotionCardRuntimeState> = {};
  const counters: Record<string, number> = {};
  const multiSwitchStates: Record<string, number> = {};
  const sequenceIndices: Record<string, number> = {};
  const randomValues: Record<string, EcoFlowRandomRuntimeState> = {};
  const intervals: Record<string, EcoFlowIntervalRuntimeState> = {};
  const textInputs: Record<string, string> = {};
  const fetchStates: Record<string, EcoFlowFetchRuntimeState> = {};
  const jsonResults: Record<string, EcoFlowJsonRuntimeState> = {};
  const lists: Record<string, readonly string[]> = {};

  for (const node of doc.ecoFlow?.nodes ?? []) {
    if (node.kind === 'state-switch') {
      switchStates[node.id] = 'idle';
    } else if (node.kind === 'ecomotion-card') {
      motionCards[node.id] = { isOn: false, progress: 0, direction: 'forward' };
    } else if (node.kind === 'counter') {
      counters[node.id] =
        typeof node.config.initial === 'number' && Number.isFinite(node.config.initial)
          ? node.config.initial
          : 0;
    } else if (node.kind === 'multi-switch') {
      const count = Math.max(2, Math.min(4, Number(node.config.count ?? 3)));
      const initIdx = Math.max(0, Math.min(count - 1, Math.round(Number(node.config.initialIndex ?? 0))));
      multiSwitchStates[node.id] = initIdx;
    } else if (node.kind === 'sequence') {
      sequenceIndices[node.id] = 0;
    } else if (node.kind === 'random') {
      const min = typeof node.config.min === 'number' ? node.config.min : 1;
      randomValues[node.id] = { number: min, color: RANDOM_PALETTE[0]!, bool: false };
    } else if (node.kind === 'interval') {
      intervals[node.id] = { running: false, count: 0, nextTickMs: 0 };
    } else if (node.kind === 'text-input') {
      const initVal = typeof node.config.initialValue === 'string' ? node.config.initialValue : '';
      textInputs[node.id] = initVal;
    } else if (node.kind === 'http-fetch') {
      fetchStates[node.id] = { isLoading: false, status: 0, ok: false, response: '', error: '' };
    } else if (node.kind === 'json-parse') {
      const initRaw = typeof node.config.json === 'string' ? node.config.json : '';
      const path = typeof node.config.path === 'string' ? node.config.path : '';
      const fallback = typeof node.config.fallback === 'string' ? node.config.fallback : '';
      jsonResults[node.id] = initRaw.trim().length > 0
        ? evaluateJsonParseOperation(initRaw, path, fallback)
        : { valid: false, value: fallback, numberValue: 0, boolValue: false, count: 0 };
    } else if (node.kind === 'list-ops') {
      const storeKey = resolveEcoFlowListStorageKey(node);
      const parsed = parseListInitialItems(node.config.initialItems);
      if (lists[storeKey] === undefined || parsed.length > 0) {
        lists[storeKey] = parsed;
      }
    }
  }

  return {
    activeArtboardId: initialArtboardId ?? resolveEcoFlowStartArtboard(doc),
    motionCards,
    switchStates,
    counters,
    multiSwitchStates,
    sequenceIndices,
    randomValues,
    intervals,
    variables: vars,
    textInputs,
    fetchStates,
    jsonResults,
    lists,
    overrides: {},
    pendingDelays: [],
    pulses: [],
    loopGuardWarnings: {},
    previewActiveCount: 0,
  };
}

// --- Color & Numeric Interpolation Helpers ---

function parseHexRgb(hex: string): readonly [number, number, number] | null {
  const cleaned = hex.trim().replace(/^#/, '');
  if (cleaned.length === 3) {
    const r = parseInt(cleaned[0]! + cleaned[0]!, 16);
    const g = parseInt(cleaned[1]! + cleaned[1]!, 16);
    const b = parseInt(cleaned[2]! + cleaned[2]!, 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return [r, g, b];
  }
  if (cleaned.length === 6 || cleaned.length === 8) {
    const r = parseInt(cleaned.slice(0, 2), 16);
    const g = parseInt(cleaned.slice(2, 4), 16);
    const b = parseInt(cleaned.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return [r, g, b];
  }
  return null;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number): string =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0');
  return `#${clampByte(r)}${clampByte(g)}${clampByte(b)}`;
}

export function interpolateHexColor(fromHex: string, toHex: string, t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  if (clamped <= 0) return fromHex;
  if (clamped >= 1) return toHex;
  const a = parseHexRgb(fromHex);
  const b = parseHexRgb(toHex);
  if (a === null || b === null) return clamped < 0.5 ? fromHex : toHex;
  return rgbToHex(
    a[0] + (b[0] - a[0]) * clamped,
    a[1] + (b[1] - a[1]) * clamped,
    a[2] + (b[2] - a[2]) * clamped,
  );
}

function evaluateAnimatedNumber(anim: EcoFlowAnimatedValue<number>, nowMs: number): number {
  if (anim.durationMs <= 0) return anim.to;
  const rawT = Math.max(0, Math.min(1, (nowMs - anim.startMs) / anim.durationMs));
  const eased = evaluateEasing(anim.easing, rawT);
  return anim.from + (anim.to - anim.from) * eased;
}

function evaluateAnimatedColor(anim: EcoFlowAnimatedValue<string>, nowMs: number): string {
  if (anim.durationMs <= 0) return anim.to;
  const rawT = Math.max(0, Math.min(1, (nowMs - anim.startMs) / anim.durationMs));
  const eased = evaluateEasing(anim.easing, rawT);
  return interpolateHexColor(anim.from, anim.to, eased);
}

function isAnimRunning(anim: EcoFlowAnimatedValue<unknown> | undefined, nowMs: number): boolean {
  return anim !== undefined && nowMs < anim.startMs + anim.durationMs;
}

/** True while any `Set Style`, `Transform`, `Delay`, `Interval`, or Signal Pulse is active. */
export function hasActiveEcoFlowAnimations(state: EcoFlowRuntimeState, nowMs: number): boolean {
  if (state.pendingDelays.length > 0) return true;
  if (state.pulses.some((p) => nowMs - p.firedAtMs < ECOFLOW_PULSE_TTL_MS)) return true;
  for (const iv of Object.values(state.intervals)) {
    if (iv.running) return true;
  }
  for (const ov of Object.values(state.overrides)) {
    if (
      isAnimRunning(ov.fillColor, nowMs) ||
      isAnimRunning(ov.strokeColor, nowMs) ||
      isAnimRunning(ov.opacity, nowMs) ||
      isAnimRunning(ov.cornerRadius, nowMs) ||
      isAnimRunning(ov.blurRadius, nowMs) ||
      isAnimRunning(ov.x, nowMs) ||
      isAnimRunning(ov.y, nowMs) ||
      isAnimRunning(ov.scale, nowMs) ||
      isAnimRunning(ov.rotationDeg, nowMs) ||
      isAnimRunning(ov.width, nowMs) ||
      isAnimRunning(ov.height, nowMs)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Deterministic final render pass: applies active EcoFlow smooth property overrides
 * (Transform X/Y/Scale/Rotation/Size, Fill, Stroke, Opacity, Corner Radius, Layer Blur,
 * Visibility, Text) on top of `Design + Variables + EcoMotion`.
 */
export function composeSceneWithEcoFlow(
  nodes: NodeMap,
  state: EcoFlowRuntimeState,
  nowMs: number,
): NodeMap {
  const overrideEntries = Object.entries(state.overrides);
  if (overrideEntries.length === 0) return nodes;
  let nextNodes: Record<NodeId, SceneNode> | null = null;
  const visChangedIds: NodeId[] = [];

  for (const [nodeId, ov] of overrideEntries) {
    const base = nodes[nodeId];
    if (base === undefined) continue;
    let updated: SceneNode = base;
    let changed = false;

    if (ov.visible !== undefined && updated.visible !== ov.visible) {
      updated = { ...updated, visible: ov.visible };
      changed = true;
      visChangedIds.push(nodeId);
    }

    // Position / Size / Scale (center-preserving scale!)
    let nextX = updated.position.x;
    let nextY = updated.position.y;
    let nextW = updated.size.width;
    let nextH = updated.size.height;
    let geomChanged = false;

    if (ov.x !== undefined) {
      const val = evaluateAnimatedNumber(ov.x, nowMs);
      if (Math.abs(val - nextX) > 0.01) {
        nextX = val;
        geomChanged = true;
      }
    }
    if (ov.y !== undefined) {
      const val = evaluateAnimatedNumber(ov.y, nowMs);
      if (Math.abs(val - nextY) > 0.01) {
        nextY = val;
        geomChanged = true;
      }
    }
    if (ov.width !== undefined) {
      const val = Math.max(1, evaluateAnimatedNumber(ov.width, nowMs));
      if (Math.abs(val - nextW) > 0.01) {
        nextW = val;
        geomChanged = true;
      }
    }
    if (ov.height !== undefined) {
      const val = Math.max(1, evaluateAnimatedNumber(ov.height, nowMs));
      if (Math.abs(val - nextH) > 0.01) {
        nextH = val;
        geomChanged = true;
      }
    }
    if (ov.scale !== undefined) {
      const scaleFactor = Math.max(0.05, evaluateAnimatedNumber(ov.scale, nowMs) / 100);
      const scaledW = Math.max(1, nextW * scaleFactor);
      const scaledH = Math.max(1, nextH * scaleFactor);
      if (Math.abs(scaledW - nextW) > 0.01 || Math.abs(scaledH - nextH) > 0.01) {
        nextX -= (scaledW - nextW) / 2;
        nextY -= (scaledH - nextH) / 2;
        nextW = scaledW;
        nextH = scaledH;
        geomChanged = true;
      }
    }
    if (geomChanged) {
      updated = {
        ...updated,
        position: { x: nextX, y: nextY },
        size: { width: nextW, height: nextH },
      };
      changed = true;
    }

    if (ov.rotationDeg !== undefined) {
      const rad = (evaluateAnimatedNumber(ov.rotationDeg, nowMs) * Math.PI) / 180;
      if (Math.abs(rad - updated.rotation) > 0.0002) {
        updated = { ...updated, rotation: rad };
        changed = true;
      }
    }

    if (ov.opacity !== undefined) {
      const nextOpacity = Math.max(0, Math.min(1, evaluateAnimatedNumber(ov.opacity, nowMs)));
      if (Math.abs(nextOpacity - updated.opacity) > 0.0005) {
        updated = { ...updated, opacity: nextOpacity };
        changed = true;
      }
    }

    if (ov.cornerRadius !== undefined) {
      const nextRadius = Math.max(0, evaluateAnimatedNumber(ov.cornerRadius, nowMs));
      if (Math.abs(nextRadius - updated.cornerRadius) > 0.01) {
        updated = { ...updated, cornerRadius: nextRadius, cornerRadii: undefined };
        changed = true;
      }
    }

    if (ov.fillColor !== undefined) {
      const nextColor = evaluateAnimatedColor(ov.fillColor, nowMs);
      const hasFillBinding =
        updated.variableBindings !== undefined && 'fill.color' in updated.variableBindings;
      const bindingPatch = hasFillBinding
        ? {
            variableBindings: Object.fromEntries(
              Object.entries(updated.variableBindings!).filter(([k]) => k !== 'fill.color'),
            ) as NonNullable<SceneNode['variableBindings']>,
          }
        : {};
      if (updated.type === 'text') {
        if (updated.color !== nextColor || hasFillBinding) {
          updated = { ...updated, color: nextColor, ...bindingPatch };
          changed = true;
        }
      } else {
        const firstFill = updated.fills[0];
        if (firstFill !== undefined && firstFill.type === 'solid') {
          const nextOpacity = firstFill.opacity > 0 ? firstFill.opacity : 1;
          if (firstFill.color !== nextColor || firstFill.opacity !== nextOpacity || hasFillBinding) {
            const fills = [...updated.fills];
            fills[0] = { ...firstFill, color: nextColor, opacity: nextOpacity };
            updated = { ...updated, fills, ...bindingPatch };
            changed = true;
          }
        } else {
          // Renderer resolveFill picks fills[0]; place solid override at index 0 so Style & FX
          // color overrides are always rendered even when the node originally had a gradient fill.
          updated = {
            ...updated,
            fills: [{ type: 'solid', color: nextColor, opacity: 1 }, ...updated.fills],
            ...bindingPatch,
          };
          changed = true;
        }
      }
    }

    if (ov.strokeColor !== undefined) {
      const nextStroke = evaluateAnimatedColor(ov.strokeColor, nowMs);
      const strokeW = ov.strokeWidth ?? updated.strokes[0]?.width ?? 2;
      const hasStrokeBinding =
        updated.variableBindings !== undefined &&
        ('stroke.color' in updated.variableBindings || 'stroke.width' in updated.variableBindings);
      const bindingPatch = hasStrokeBinding
        ? {
            variableBindings: Object.fromEntries(
              Object.entries(updated.variableBindings!).filter(
                ([k]) => k !== 'stroke.color' && k !== 'stroke.width',
              ),
            ) as NonNullable<SceneNode['variableBindings']>,
          }
        : {};
      if (updated.strokes.length > 0) {
        const strokes = [...updated.strokes];
        strokes[0] = { ...strokes[0]!, color: nextStroke, width: strokeW };
        updated = { ...updated, strokes, ...bindingPatch };
        changed = true;
      } else {
        updated = {
          ...updated,
          strokes: [{ color: nextStroke, width: strokeW, align: 'inside' }],
          ...bindingPatch,
        };
        changed = true;
      }
    }

    if (ov.blurRadius !== undefined) {
      const nextBlur = Math.max(0, evaluateAnimatedNumber(ov.blurRadius, nowMs));
      updated = {
        ...updated,
        effects: {
          ...(updated.effects ?? {}),
          layerBlur: { radius: nextBlur, visible: nextBlur > 0.05 },
        },
      };
      changed = true;
    }

    if (ov.text !== undefined && updated.type === 'text' && updated.text !== ov.text) {
      if (
        updated.autoSize === 'auto-height' ||
        (updated.text.trim() === '' && ov.text.trim() !== '') ||
        (updated.text.trim() !== '' && ov.text.trim() === '')
      ) {
        visChangedIds.push(nodeId);
      }
      updated = { ...updated, text: ov.text };
      changed = true;
    }

    if (changed) {
      if (nextNodes === null) nextNodes = { ...nodes };
      nextNodes[nodeId] = updated;
    }
  }

  if (nextNodes !== null && visChangedIds.length > 0) {
    const seeds: LayoutSeed[] = visChangedIds.map((id) => ({
      id,
      parentId: nextNodes![id]?.parent ?? null,
    }));
    const affected = collectAffectedAutoLayoutFrames(nextNodes, seeds);
    if (affected.length > 0) {
      const reflowed = syncAutoLayoutFrames(nextNodes, affected);
      for (const [fid, fnode] of reflowed.entries()) {
        nextNodes[fid] = fnode;
      }
    }
  }

  return nextNodes ?? nodes;
}

// --- Pure Data Port Evaluation ---

function evaluateMathOperation(
  op: string,
  a: number,
  b: number,
  config: Readonly<Record<string, unknown>>,
): number {
  switch (op) {
    case 'add':
      return a + b;
    case 'subtract':
      return a - b;
    case 'multiply':
      return a * b;
    case 'divide':
      return Math.abs(b) < 1e-9 ? 0 : a / b;
    case 'modulo':
      return Math.abs(b) < 1e-9 ? 0 : ((a % b) + b) % b;
    case 'clamp': {
      const lo = typeof config.outMin === 'number' ? config.outMin : 0;
      const hi = typeof config.outMax === 'number' ? config.outMax : 100;
      return Math.max(Math.min(lo, hi), Math.min(Math.max(lo, hi), a));
    }
    case 'map': {
      const inMin = typeof config.inMin === 'number' ? config.inMin : 0;
      const inMax = typeof config.inMax === 'number' ? config.inMax : 10;
      const outMin = typeof config.outMin === 'number' ? config.outMin : 0;
      const outMax = typeof config.outMax === 'number' ? config.outMax : 100;
      const span = inMax - inMin;
      const t = Math.abs(span) < 1e-9 ? 0 : (a - inMin) / span;
      return outMin + t * (outMax - outMin);
    }
    case 'round':
      return Math.round(a);
    case 'abs':
      return Math.abs(a);
    default:
      return a;
  }
}

const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function extractJsonPath(
  root: unknown,
  path: string,
): { readonly found: boolean; readonly value: unknown } {
  const trimmed = path.trim();
  if (trimmed.length === 0) {
    return { found: true, value: root };
  }
  const tokens: string[] = [];
  const tokenRe = /\[(?:'([^']*)'|"([^"]*)"|([0-9]+))\]|([^.[\]]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(trimmed)) !== null) {
    const tok = match[1] ?? match[2] ?? match[3] ?? match[4] ?? '';
    if (tok.length > 0) {
      if (FORBIDDEN_JSON_KEYS.has(tok)) {
        return { found: false, value: undefined };
      }
      tokens.push(tok);
    }
  }
  if (tokens.length === 0) return { found: true, value: root };

  let cur: unknown = root;
  for (const tok of tokens) {
    if (cur === null || cur === undefined) return { found: false, value: undefined };
    if (Array.isArray(cur)) {
      if (tok === 'length') {
        cur = cur.length;
        continue;
      }
      const idx = Number(tok);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) {
        return { found: false, value: undefined };
      }
      cur = cur[idx];
    } else if (typeof cur === 'object') {
      const obj = cur as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(obj, tok)) {
        return { found: false, value: undefined };
      }
      cur = obj[tok];
    } else if (typeof cur === 'string' && tok === 'length') {
      cur = cur.length;
    } else {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: cur };
}

function evaluateJsonParseOperation(
  rawJson: string,
  path: string,
  fallback: string,
): EcoFlowJsonRuntimeState {
  if (rawJson.trim().length === 0) {
    return {
      valid: false,
      value: fallback,
      numberValue: Number(fallback) || 0,
      boolValue: fallback.toLowerCase() === 'true',
      count: 0,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      valid: false,
      value: fallback,
      numberValue: Number(fallback) || 0,
      boolValue: fallback.toLowerCase() === 'true',
      count: 0,
    };
  }

  const extracted = extractJsonPath(parsed, path);
  if (!extracted.found || extracted.value === undefined) {
    const fbNum = Number(fallback);
    return {
      valid: true,
      value: fallback,
      numberValue: fallback.trim().length > 0 && Number.isFinite(fbNum) ? fbNum : 0,
      boolValue: fallback.toLowerCase() === 'true',
      count: 0,
    };
  }

  const v = extracted.value;
  let str: string;
  if (v === null) str = fallback;
  else if (typeof v === 'string') str = v;
  else if (typeof v === 'number' || typeof v === 'boolean') str = String(v);
  else str = JSON.stringify(v);

  let num = 0;
  if (typeof v === 'number' && Number.isFinite(v)) num = v;
  else if (typeof v === 'string' && v.trim().length > 0 && Number.isFinite(Number(v))) num = Number(v);

  let bool = false;
  if (typeof v === 'boolean') bool = v;
  else if (typeof v === 'number') bool = v !== 0;
  else if (typeof v === 'string') {
    const lc = v.trim().toLowerCase();
    bool = lc.length > 0 && lc !== 'false' && lc !== '0' && lc !== 'null';
  } else {
    bool = v !== null && v !== undefined;
  }

  const count = Array.isArray(v)
    ? v.length
    : v !== null && typeof v === 'object'
      ? Object.keys(v).length
      : typeof v === 'string'
        ? v.length
        : 0;

  return { valid: true, value: str, numberValue: num, boolValue: bool, count };
}

function escapeRegExpLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function evaluateStringOperation(
  op: string,
  rawA: unknown,
  rawB: unknown,
  config: Readonly<Record<string, unknown>>,
): { readonly result: string; readonly matches: boolean; readonly length: number } {
  const a = rawA === undefined || rawA === null ? '' : String(rawA);
  const b = rawB === undefined || rawB === null ? '' : String(rawB);
  const cs = config.caseSensitive === true;
  const cmpA = cs ? a : a.toLowerCase();
  const cmpB = cs ? b : b.toLowerCase();

  let result = a;
  let matches = false;

  switch (op) {
    case 'contains':
      matches = b.length > 0 && cmpA.includes(cmpB);
      break;
    case 'not-contains':
      matches = b.length === 0 || !cmpA.includes(cmpB);
      break;
    case 'starts-with':
      matches = cmpA.startsWith(cmpB);
      break;
    case 'ends-with':
      matches = cmpA.endsWith(cmpB);
      break;
    case 'equals':
      matches = cmpA === cmpB;
      break;
    case 'not-equals':
      matches = cmpA !== cmpB;
      break;
    case 'is-empty':
      matches = a.trim().length === 0;
      break;
    case 'not-empty':
      matches = a.trim().length > 0;
      break;
    case 'min-length': {
      const minLen =
        typeof config.minLength === 'number' && Number.isFinite(config.minLength)
          ? Math.max(0, Math.round(config.minLength))
          : 6;
      matches = a.length >= minLen;
      break;
    }
    case 'length':
      result = String(a.length);
      matches = a.length > 0;
      return { result, matches, length: a.length };
    case 'concat':
      result = `${a}${b}`;
      matches = result.length > 0;
      break;
    case 'template': {
      const explicitTpl = typeof config.template === 'string' && config.template.length > 0
        ? config.template
        : b;
      if (/\{\{\s*(?:a|b|value)\s*\}\}|\{\s*(?:a|b|value)\s*\}/i.test(explicitTpl)) {
        result = explicitTpl
          .replace(/\{\{\s*(?:a|value)\s*\}\}|\{\s*(?:a|value)\s*\}/gi, a)
          .replace(/\{\{\s*b\s*\}\}|\{\s*b\s*\}/gi, b);
      } else {
        result = `${a}${b}`;
      }
      matches = result.length > 0;
      break;
    }
    case 'trim':
      result = a.trim();
      matches = result.length > 0;
      break;
    case 'lower':
      result = a.toLowerCase();
      matches = result.length > 0;
      break;
    case 'upper':
      result = a.toUpperCase();
      matches = result.length > 0;
      break;
    case 'replace': {
      const rep = typeof config.replacement === 'string' ? config.replacement : '';
      if (b.length === 0) {
        result = a;
        matches = false;
      } else {
        result = cs ? a.split(b).join(rep) : a.replace(new RegExp(escapeRegExpLiteral(b), 'gi'), rep);
        matches = result !== a;
      }
      break;
    }
    case 'slice': {
      const start =
        typeof config.startIndex === 'number' && Number.isFinite(config.startIndex)
          ? Math.trunc(config.startIndex)
          : 0;
      const end =
        typeof config.endIndex === 'number' && Number.isFinite(config.endIndex)
          ? Math.trunc(config.endIndex)
          : undefined;
      result = a.slice(start, end);
      matches = result.length > 0;
      break;
    }
    case 'regex-match': {
      if (b.length === 0) {
        result = '';
        matches = false;
      } else {
        try {
          const re = new RegExp(b.slice(0, 256), cs ? '' : 'i');
          const m = a.match(re);
          matches = m !== null;
          result = m ? (m[0] ?? a) : '';
        } catch {
          matches = false;
          result = '';
        }
      }
      break;
    }
    default:
      matches = a.length > 0;
      break;
  }

  return { result, matches, length: result.length };
}

function isUnsafeHostLiteral(hostname: string): boolean {
  const raw = hostname.trim().toLowerCase().replace(/\.+$/, '').replace(/^\[|\]$/g, '');
  if (raw.length === 0) return true;
  if (
    raw === 'localhost' ||
    raw === 'localhost.localdomain' ||
    raw === '0.0.0.0' ||
    raw === '::' ||
    raw === '::1' ||
    raw.endsWith('.local') ||
    raw.endsWith('.internal') ||
    raw.endsWith('.localhost')
  ) {
    return true;
  }

  // IPv6 mapped IPv4 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1) & ULA / link-local
  if (raw.includes(':')) {
    if (/^f[cd][0-9a-f]{2}:/.test(raw) || /^fe[89ab][0-9a-f]:/.test(raw)) return true;
    const mapped = /^::ffff:(.+)$/.exec(raw);
    if (mapped !== null) {
      const tail = mapped[1]!;
      if (tail.includes('.')) return isUnsafeHostLiteral(tail);
      const hexParts = tail.split(':');
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0] || '0', 16);
        const lo = Number.parseInt(hexParts[1] || '0', 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          return isUnsafeHostLiteral(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
        }
      }
    }
    return false;
  }

  // Block integer, hex, octal, or shortened IPv4 forms (e.g. 2130706433, 0x7f000001, 0177.0.0.1, 127.1)
  if (/^\d+$/.test(raw) || /^0x[0-9a-f]+$/i.test(raw)) return true;
  const parts = raw.split('.');
  if (parts.every((p) => /^(?:0x[0-9a-f]+|\d+)$/i.test(p))) {
    if (parts.length !== 4) return true;
    if (parts.some((p) => /^0x/i.test(p) || (p.length > 1 && p.startsWith('0')))) return true;
    const nums = parts.map((p) => Number(p));
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = nums as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function isSafeEcoFlowFetchUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  // Reject ASCII control characters / embedded newlines
  if (/[\u0000-\u001f\u007f]/.test(rawUrl)) return false;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return false;
  if (trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
    return !trimmed.startsWith('//') && !trimmed.startsWith('/\\');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  if (isUnsafeHostLiteral(parsed.hostname)) return false;
  return true;
}

function parseEcoFlowHeaders(raw: unknown): Record<string, string> {
  if (raw !== undefined && raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!FORBIDDEN_JSON_KEYS.has(k)) out[k] = String(v);
    }
    return out;
  }
  if (typeof raw !== 'string' || raw.trim().length === 0) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (!FORBIDDEN_JSON_KEYS.has(k)) out[k] = String(v);
      }
      return out;
    }
  } catch {
    // Ignore malformed JSON headers
  }
  return {};
}

function evaluateOutputDataValue(
  doc: DesignDocument,
  graph: EcoFlowGraph,
  state: EcoFlowRuntimeState,
  nodeId: string,
  portId: string,
  depth = 0,
): unknown {
  if (depth > 16) return undefined;
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (node === undefined) return undefined;
  switch (node.kind) {
    case 'artboard': {
      const abId = typeof node.config.artboardId === 'string' ? node.config.artboardId : undefined;
      if (portId === 'isActive') return abId !== undefined && state.activeArtboardId === abId;
      return undefined;
    }
    case 'ecomotion-card': {
      const st = state.motionCards[node.id] ?? { isOn: false, progress: 0, direction: 'forward' };
      if (portId === 'isOn') return st.isOn;
      if (portId === 'progress') return st.progress;
      return undefined;
    }
    case 'text-input': {
      const val =
        state.textInputs[node.id] ??
        (typeof node.config.initialValue === 'string' ? node.config.initialValue : '');
      if (portId === 'text') return val;
      if (portId === 'length') return val.length;
      if (portId === 'isEmpty') return val.trim().length === 0;
      return val;
    }
    case 'state-switch': {
      const sw = state.switchStates[node.id] ?? 'idle';
      if (portId === 'isB') return sw === 'b';
      return undefined;
    }
    case 'counter': {
      const val =
        state.counters[node.id] ??
        (typeof node.config.initial === 'number' ? node.config.initial : 0);
      if (portId === 'value') return val;
      if (portId === 'text') return String(val);
      return val;
    }
    case 'math': {
      const wiredA = readConnectedInputData(doc, graph, state, node.id, 'a', depth + 1);
      const wiredB = readConnectedInputData(doc, graph, state, node.id, 'b', depth + 1);
      const a =
        typeof wiredA === 'number' && Number.isFinite(wiredA)
          ? wiredA
          : typeof node.config.a === 'number'
            ? node.config.a
            : 0;
      const b =
        typeof wiredB === 'number' && Number.isFinite(wiredB)
          ? wiredB
          : typeof node.config.b === 'number'
            ? node.config.b
            : 1;
      const op = typeof node.config.op === 'string' ? node.config.op : 'multiply';
      const res = evaluateMathOperation(op, a, b, node.config);
      if (portId === 'text') return String(Number(res.toFixed(2)));
      return res;
    }
    case 'string-ops': {
      const wiredA = readConnectedInputData(doc, graph, state, node.id, 'a', depth + 1);
      const wiredB = readConnectedInputData(doc, graph, state, node.id, 'b', depth + 1);
      const a = wiredA !== undefined ? wiredA : node.config.a;
      const b = wiredB !== undefined ? wiredB : node.config.b;
      const op = typeof node.config.op === 'string' ? node.config.op : 'contains';
      const evalRes = evaluateStringOperation(op, a, b, node.config);
      if (portId === 'matches') return evalRes.matches;
      if (portId === 'length') return evalRes.length;
      return evalRes.result;
    }
    case 'random': {
      const rv = state.randomValues[node.id] ?? { number: 0, color: RANDOM_PALETTE[0]!, bool: false };
      if (portId === 'number') return rv.number;
      if (portId === 'color') return rv.color;
      if (portId === 'bool') return rv.bool;
      return undefined;
    }
    case 'multi-switch': {
      const idx =
        state.multiSwitchStates[node.id] ??
        (typeof node.config.initialIndex === 'number' ? node.config.initialIndex : 0);
      if (portId === 'currentIndex') return idx;
      return idx;
    }
    case 'interval': {
      const iv = state.intervals[node.id] ?? { running: false, count: 0, nextTickMs: 0 };
      if (portId === 'count') return iv.count;
      if (portId === 'running') return iv.running;
      return undefined;
    }
    case 'variable': {
      const varId = typeof node.config.variableId === 'string' ? node.config.variableId : undefined;
      if (varId === undefined) return undefined;
      const val = state.variables[varId] ?? doc.variables[varId]?.value;
      if (portId === 'boolValue') return Boolean(val);
      if (portId === 'numValue') return typeof val === 'number' ? val : Number(val) || 0;
      if (portId === 'colorValue') return typeof val === 'string' ? val : '#3B82F6';
      if (portId === 'textValue') return val === undefined ? '' : String(val);
      return val;
    }
    case 'http-fetch': {
      const st = state.fetchStates[node.id] ?? {
        isLoading: false,
        status: 0,
        ok: false,
        response: '',
        error: '',
      };
      if (portId === 'response') return st.response;
      if (portId === 'status') return st.status;
      if (portId === 'ok') return st.ok;
      if (portId === 'isLoading') return st.isLoading;
      if (portId === 'error') return st.error;
      return st.response;
    }
    case 'json-parse': {
      const wiredJson = readConnectedInputData(doc, graph, state, node.id, 'json', depth + 1);
      const path = typeof node.config.path === 'string' ? node.config.path : '';
      const fallback = typeof node.config.fallback === 'string' ? node.config.fallback : '';
      const res =
        wiredJson !== undefined
          ? evaluateJsonParseOperation(String(wiredJson), path, fallback)
          : state.jsonResults[node.id] ??
            evaluateJsonParseOperation(
              typeof node.config.json === 'string' ? node.config.json : '',
              path,
              fallback,
            );
      if (portId === 'valid') return res.valid;
      if (portId === 'numberValue') return res.numberValue;
      if (portId === 'boolValue') return res.boolValue;
      if (portId === 'count') return res.count;
      return res.value;
    }
    case 'list-ops': {
      const storeKey = resolveEcoFlowListStorageKey(node);
      const items = state.lists[storeKey] ?? parseListInitialItems(node.config.initialItems);
      const sep = unescapeSeparator(node.config.separator);
      const wiredIdx = readConnectedInputData(doc, graph, state, node.id, 'index', depth + 1);
      const rawIdx =
        typeof wiredIdx === 'number' && Number.isFinite(wiredIdx)
          ? Math.trunc(wiredIdx)
          : typeof node.config.index === 'number' && Number.isFinite(node.config.index)
            ? Math.trunc(node.config.index)
            : 0;
      if (portId === 'joined') return items.join(sep);
      if (portId === 'itemAt') return items[rawIdx] ?? '';
      if (portId === 'lastItem') return items.length > 0 ? items[items.length - 1]! : '';
      if (portId === 'count') return items.length;
      if (portId === 'isEmpty') return items.length === 0;
      if (portId === 'json') return JSON.stringify(items);
      return items.join(sep);
    }
    default:
      return undefined;
  }
}

function readConnectedInputData(
  doc: DesignDocument,
  graph: EcoFlowGraph,
  state: EcoFlowRuntimeState,
  nodeId: string,
  portId: string,
  depth = 1,
): unknown {
  const edge = graph.edges.find((e) => e.toNodeId === nodeId && e.toPort === portId);
  if (edge === undefined) return undefined;
  return evaluateOutputDataValue(doc, graph, state, edge.fromNodeId, edge.fromPort, depth);
}

function evaluateConditionComparison(
  lhs: unknown,
  op: PrototypeConditionOp | 'equals' | 'not-equals',
  rhs: unknown,
): boolean {
  const numLhs = typeof lhs === 'number' ? lhs : Number(lhs);
  const numRhs = typeof rhs === 'number' ? rhs : Number(rhs);
  switch (op) {
    case 'eq':
    case 'equals':
      return String(lhs) === String(rhs);
    case 'neq':
    case 'not-equals':
      return String(lhs) !== String(rhs);
    case 'gt':
      return Number.isFinite(numLhs) && Number.isFinite(numRhs) && numLhs > numRhs;
    case 'gte':
      return Number.isFinite(numLhs) && Number.isFinite(numRhs) && numLhs >= numRhs;
    case 'lt':
      return Number.isFinite(numLhs) && Number.isFinite(numRhs) && numLhs < numRhs;
    case 'lte':
      return Number.isFinite(numLhs) && Number.isFinite(numRhs) && numLhs <= numRhs;
    default:
      return Boolean(lhs);
  }
}

interface SignalWaveItem {
  readonly nodeId: string;
  readonly portId: string;
  readonly edgeId?: string | undefined;
  readonly fromNodeId?: string | undefined;
}

/**
 * Internal wave runner with 64-step dispatch budget + per-wave edge-cycle guard.
 */
function runSignalWave(
  doc: DesignDocument,
  initialState: EcoFlowRuntimeState,
  seeds: readonly SignalWaveItem[],
  nowMs: number,
  rng: () => number = Math.random,
): EcoFlowDispatchResult {
  const graph = doc.ecoFlow;
  if (graph === undefined || seeds.length === 0) {
    return {
      state: initialState,
      motionCommands: [],
      navigationCommands: [],
      fetchCommands: [],
      handled: false,
    };
  }

  let activeArtboardId = initialState.activeArtboardId;
  const motionCards = { ...initialState.motionCards };
  const switchStates = { ...initialState.switchStates };
  const counters = { ...initialState.counters };
  const multiSwitchStates = { ...initialState.multiSwitchStates };
  const sequenceIndices = { ...initialState.sequenceIndices };
  const randomValues = { ...initialState.randomValues };
  const intervals = { ...initialState.intervals };
  const variables = { ...initialState.variables };
  const textInputs = { ...initialState.textInputs };
  const fetchStates = { ...initialState.fetchStates };
  const jsonResults = { ...initialState.jsonResults };
  const lists = { ...initialState.lists };
  const overrides = { ...initialState.overrides };
  let pendingDelays = [...initialState.pendingDelays];
  const pulses = initialState.pulses.filter((p) => nowMs - p.firedAtMs < ECOFLOW_PULSE_TTL_MS);
  const loopGuardWarnings = { ...initialState.loopGuardWarnings };
  let previewActiveCount = initialState.previewActiveCount;

  const motionCommands: EcoFlowMotionCommand[] = [];
  const navigationCommands: EcoFlowNavigationCommand[] = [];
  const fetchCommands: EcoFlowFetchCommand[] = [];

  const queue: SignalWaveItem[] = [...seeds];
  const visitedEdgeCounts = new Map<string, number>();
  let steps = 0;
  let pulseCounter = 0;

  const currentSnapshot = (): EcoFlowRuntimeState => ({
    activeArtboardId,
    motionCards,
    switchStates,
    counters,
    multiSwitchStates,
    sequenceIndices,
    randomValues,
    intervals,
    variables,
    textInputs,
    fetchStates,
    jsonResults,
    lists,
    overrides,
    pendingDelays,
    pulses,
    loopGuardWarnings,
    previewActiveCount,
  });

  const emitFromPort = (fromNodeId: string, fromPort: string): void => {
    const outgoing = graph.edges.filter(
      (e) => e.fromNodeId === fromNodeId && e.fromPort === fromPort,
    );
    for (const edge of outgoing) {
      const visits = (visitedEdgeCounts.get(edge.id) ?? 0) + 1;
      if (visits > 2) {
        loopGuardWarnings[edge.toNodeId] = 'Loop Guard: cyclic signal halted';
        continue;
      }
      visitedEdgeCounts.set(edge.id, visits);
      queue.push({
        nodeId: edge.toNodeId,
        portId: edge.toPort,
        edgeId: edge.id,
        fromNodeId,
      });
    }
  };

  while (queue.length > 0) {
    const item = queue.shift()!;
    if (steps >= ECOFLOW_MAX_STEPS_PER_WAVE) {
      loopGuardWarnings[item.nodeId] = 'Loop Guard: max 64 steps per wave';
      break;
    }
    steps += 1;

    const node: EcoFlowNode | undefined = graph.nodes.find((n) => n.id === item.nodeId);
    if (node === undefined) continue;

    if (loopGuardWarnings[node.id] !== undefined) {
      delete loopGuardWarnings[node.id];
    }

    pulseCounter += 1;
    pulses.push({
      id: `p_${nowMs}_${pulseCounter}`,
      ...(item.edgeId === undefined ? {} : { edgeId: item.edgeId }),
      ...(item.fromNodeId === undefined ? {} : { fromNodeId: item.fromNodeId }),
      toNodeId: node.id,
      toPort: item.portId,
      firedAtMs: nowMs,
    });

    switch (node.kind) {
      case 'artboard': {
        const targetArtboardId =
          typeof node.config.artboardId === 'string' ? (node.config.artboardId as NodeId) : undefined;
        if (item.portId === '__on_enter__') {
          emitFromPort(node.id, 'onEnter');
          break;
        }
        if (item.portId === '__on_exit__') {
          emitFromPort(node.id, 'onExit');
          break;
        }
        if (targetArtboardId !== undefined && doc.nodes[targetArtboardId]?.type === 'frame') {
          const prevBoardId = activeArtboardId;
          activeArtboardId = targetArtboardId;
          navigationCommands.push({
            kind: 'navigate',
            targetArtboardId,
            transitionType:
              typeof node.config.transitionType === 'string'
                ? (node.config.transitionType as PrototypeTransitionType)
                : 'dissolve',
            durationMs:
              typeof node.config.durationMs === 'number' ? Math.max(0, node.config.durationMs) : 280,
            easing:
              typeof node.config.easing === 'string'
                ? (node.config.easing as PrototypeEasing)
                : 'ease-out',
          });
          if (prevBoardId !== null && prevBoardId !== targetArtboardId) {
            for (const other of graph.nodes) {
              if (other.kind === 'artboard' && other.config.artboardId === prevBoardId) {
                emitFromPort(other.id, 'onExit');
              }
            }
          }
          emitFromPort(node.id, 'onEnter');
        }
        break;
      }

      case 'ecomotion-card': {
        const resolved = resolveEcoFlowMotionCardTarget(doc, node);
        if (resolved.missing || resolved.sourceNodeId === undefined || resolved.clipId === undefined) {
          break;
        }
        const prev = motionCards[node.id] ?? { isOn: false, progress: 0, direction: 'forward' as const };
        if (item.portId === 'toggle' || item.portId === '__direct_trigger__') {
          const mode = resolved.clip?.mode ?? 'toggle';
          if (mode === 'once' || mode === 'loop') {
            motionCards[node.id] = { isOn: true, progress: 1, direction: 'forward' };
            motionCommands.push({
              flowNodeId: node.id,
              ownerNodeId: resolved.sourceNodeId,
              clipId: resolved.clipId,
              command: 'forward',
            });
            emitFromPort(node.id, 'onOn');
          } else {
            const nextIsOn = !prev.isOn;
            motionCards[node.id] = {
              isOn: nextIsOn,
              progress: nextIsOn ? 1 : 0,
              direction: nextIsOn ? 'forward' : 'reverse',
            };
            motionCommands.push({
              flowNodeId: node.id,
              ownerNodeId: resolved.sourceNodeId,
              clipId: resolved.clipId,
              command: nextIsOn ? 'forward' : 'reverse',
            });
            emitFromPort(node.id, nextIsOn ? 'onOn' : 'onOff');
          }
        } else if (item.portId === 'playForward') {
          motionCards[node.id] = { isOn: true, progress: 1, direction: 'forward' };
          motionCommands.push({
            flowNodeId: node.id,
            ownerNodeId: resolved.sourceNodeId,
            clipId: resolved.clipId,
            command: 'forward',
          });
          emitFromPort(node.id, 'onOn');
        } else if (item.portId === 'playReverse') {
          motionCards[node.id] = { isOn: false, progress: 0, direction: 'reverse' };
          motionCommands.push({
            flowNodeId: node.id,
            ownerNodeId: resolved.sourceNodeId,
            clipId: resolved.clipId,
            command: 'reverse',
          });
          emitFromPort(node.id, 'onOff');
        } else if (item.portId === '__on_complete__') {
          emitFromPort(node.id, 'onComplete');
        }
        break;
      }

      case 'layer-event':
      case 'page-load': {
        emitFromPort(node.id, 'trigger');
        break;
      }

      case 'text-input': {
        const varId =
          typeof node.config.variableId === 'string' && node.config.variableId.length > 0
            ? node.config.variableId
            : undefined;
        if (item.portId === 'clear') {
          textInputs[node.id] = '';
          syncEcoFlowVariableValue(doc, variables, varId, '');
          emitFromPort(node.id, 'onChange');
        } else if (item.portId === 'set') {
          const wired = readConnectedInputData(doc, graph, currentSnapshot(), node.id, 'value');
          const nextVal =
            wired !== undefined
              ? String(wired)
              : typeof node.config.value === 'string'
                ? node.config.value
                : typeof node.config.initialValue === 'string'
                  ? node.config.initialValue
                  : '';
          textInputs[node.id] = nextVal;
          syncEcoFlowVariableValue(doc, variables, varId, nextVal);
          emitFromPort(node.id, 'onChange');
        } else if (item.portId === '__input_submit__') {
          emitFromPort(node.id, 'onSubmit');
        } else if (item.portId === '__input_focus__') {
          emitFromPort(node.id, 'onFocus');
        } else if (item.portId === '__input_blur__') {
          emitFromPort(node.id, 'onBlur');
        } else {
          emitFromPort(node.id, 'onChange');
        }
        break;
      }

      case 'set-transform': {
        const targetId =
          typeof node.config.targetNodeId === 'string'
            ? (node.config.targetNodeId as NodeId)
            : undefined;
        if (targetId === undefined) {
          emitFromPort(node.id, 'done');
          break;
        }
        const sceneNode = doc.nodes[targetId];
        if (sceneNode === undefined) break;
        const durationMs =
          typeof node.config.durationMs === 'number' && Number.isFinite(node.config.durationMs)
            ? Math.max(0, node.config.durationMs)
            : 300;
        const easing =
          typeof node.config.easing === 'string'
            ? (node.config.easing as PrototypeEasing)
            : 'ease-out';
        const isRelative = node.config.relative === true;
        const prevOv = overrides[targetId] ?? {};
        let nextOv: EcoFlowNodeOverride = { ...prevOv };

        const snap = currentSnapshot();
        const wiredX = readConnectedInputData(doc, graph, snap, node.id, 'x');
        const wiredY = readConnectedInputData(doc, graph, snap, node.id, 'y');
        const wiredScale = readConnectedInputData(doc, graph, snap, node.id, 'scale');
        const wiredRot = readConnectedInputData(doc, graph, snap, node.id, 'rotation');

        if (node.config.applyX === true || typeof wiredX === 'number') {
          const curX = prevOv.x !== undefined ? evaluateAnimatedNumber(prevOv.x, nowMs) : sceneNode.position.x;
          const val = typeof wiredX === 'number' ? wiredX : Number(node.config.x ?? 0);
          const toX = isRelative ? curX + val : val;
          nextOv = { ...nextOv, x: { from: curX, to: toX, startMs: nowMs, durationMs, easing } };
        }
        if (node.config.applyY === true || typeof wiredY === 'number') {
          const curY = prevOv.y !== undefined ? evaluateAnimatedNumber(prevOv.y, nowMs) : sceneNode.position.y;
          const val = typeof wiredY === 'number' ? wiredY : Number(node.config.y ?? 0);
          const toY = isRelative ? curY + val : val;
          nextOv = { ...nextOv, y: { from: curY, to: toY, startMs: nowMs, durationMs, easing } };
        }
        if (node.config.applyScale === true || typeof wiredScale === 'number') {
          const curScale = prevOv.scale !== undefined ? evaluateAnimatedNumber(prevOv.scale, nowMs) : 100;
          const val = typeof wiredScale === 'number' ? wiredScale : Number(node.config.scale ?? 110);
          const toScale = Math.max(5, isRelative ? curScale + val : val);
          nextOv = {
            ...nextOv,
            scale: { from: curScale, to: toScale, startMs: nowMs, durationMs, easing },
          };
        }
        if (node.config.applyRotation === true || typeof wiredRot === 'number') {
          const curRot =
            prevOv.rotationDeg !== undefined
              ? evaluateAnimatedNumber(prevOv.rotationDeg, nowMs)
              : (sceneNode.rotation * 180) / Math.PI;
          const val = typeof wiredRot === 'number' ? wiredRot : Number(node.config.rotation ?? 0);
          const toRot = isRelative ? curRot + val : val;
          nextOv = {
            ...nextOv,
            rotationDeg: { from: curRot, to: toRot, startMs: nowMs, durationMs, easing },
          };
        }
        if (node.config.applySize === true) {
          const curW = prevOv.width !== undefined ? evaluateAnimatedNumber(prevOv.width, nowMs) : sceneNode.size.width;
          const curH = prevOv.height !== undefined ? evaluateAnimatedNumber(prevOv.height, nowMs) : sceneNode.size.height;
          const wVal = Number(node.config.width ?? sceneNode.size.width);
          const hVal = Number(node.config.height ?? sceneNode.size.height);
          nextOv = {
            ...nextOv,
            width: { from: curW, to: Math.max(1, isRelative ? curW + wVal : wVal), startMs: nowMs, durationMs, easing },
            height: { from: curH, to: Math.max(1, isRelative ? curH + hVal : hVal), startMs: nowMs, durationMs, easing },
          };
        }

        overrides[targetId] = nextOv;
        emitFromPort(node.id, 'done');
        break;
      }

      case 'set-style': {
        const targetId =
          typeof node.config.targetNodeId === 'string'
            ? (node.config.targetNodeId as NodeId)
            : undefined;
        if (targetId === undefined) {
          emitFromPort(node.id, 'done');
          break;
        }
        const sceneNode = doc.nodes[targetId];
        if (sceneNode === undefined) break;
        const durationMs =
          typeof node.config.durationMs === 'number' && Number.isFinite(node.config.durationMs)
            ? Math.max(0, node.config.durationMs)
            : 300;
        const easing =
          typeof node.config.easing === 'string'
            ? (node.config.easing as PrototypeEasing)
            : 'ease-out';
        const prevOv = overrides[targetId] ?? {};
        let nextOv: EcoFlowNodeOverride = { ...prevOv };

        const snap = currentSnapshot();
        const wiredColor = readConnectedInputData(doc, graph, snap, node.id, 'color');
        const applyFill = node.config.applyFill !== false || typeof wiredColor === 'string';
        if (applyFill) {
          const toColor =
            typeof wiredColor === 'string'
              ? wiredColor
              : typeof node.config.fillColor === 'string'
                ? node.config.fillColor
                : '#0F172A';
          const currentFill =
            prevOv.fillColor !== undefined
              ? evaluateAnimatedColor(prevOv.fillColor, nowMs)
              : extractNodeAccentColor(sceneNode) ?? '#FFFFFF';
          nextOv = {
            ...nextOv,
            fillColor: {
              from: currentFill,
              to: toColor,
              startMs: nowMs,
              durationMs,
              easing,
            },
          };
        }

        if (node.config.applyStroke === true) {
          const toStroke =
            typeof node.config.strokeColor === 'string' ? node.config.strokeColor : '#3B82F6';
          const curStroke =
            prevOv.strokeColor !== undefined
              ? evaluateAnimatedColor(prevOv.strokeColor, nowMs)
              : sceneNode.strokes[0]?.color ?? toStroke;
          const strokeWidth =
            typeof node.config.strokeWidth === 'number' && Number.isFinite(node.config.strokeWidth)
              ? Math.max(0, node.config.strokeWidth)
              : sceneNode.strokes[0]?.width ?? 2;
          nextOv = {
            ...nextOv,
            strokeColor: { from: curStroke, to: toStroke, startMs: nowMs, durationMs, easing },
            strokeWidth,
          };
        }

        const wiredOpacity = readConnectedInputData(doc, graph, snap, node.id, 'opacity');
        const applyOpacity = node.config.applyOpacity === true || typeof wiredOpacity === 'number';
        if (applyOpacity) {
          const rawTo =
            typeof wiredOpacity === 'number'
              ? wiredOpacity > 1
                ? wiredOpacity / 100
                : wiredOpacity
              : typeof node.config.opacity === 'number'
                ? node.config.opacity
                : 1;
          const toOpacity = Math.max(0, Math.min(1, rawTo));
          const currentOpacity =
            prevOv.opacity !== undefined
              ? evaluateAnimatedNumber(prevOv.opacity, nowMs)
              : sceneNode.opacity;
          nextOv = {
            ...nextOv,
            opacity: {
              from: currentOpacity,
              to: toOpacity,
              startMs: nowMs,
              durationMs,
              easing,
            },
          };
        }

        const wiredRadius = readConnectedInputData(doc, graph, snap, node.id, 'radius');
        if (node.config.applyCornerRadius === true || typeof wiredRadius === 'number') {
          const toRadius = Math.max(
            0,
            typeof wiredRadius === 'number'
              ? wiredRadius
              : typeof node.config.cornerRadius === 'number' && Number.isFinite(node.config.cornerRadius)
                ? node.config.cornerRadius
                : 0,
          );
          const currentRadius =
            prevOv.cornerRadius !== undefined
              ? evaluateAnimatedNumber(prevOv.cornerRadius, nowMs)
              : sceneNode.cornerRadius;
          nextOv = {
            ...nextOv,
            cornerRadius: {
              from: currentRadius,
              to: toRadius,
              startMs: nowMs,
              durationMs,
              easing,
            },
          };
        }

        const wiredBlur = readConnectedInputData(doc, graph, snap, node.id, 'blur');
        if (node.config.applyBlur === true || typeof wiredBlur === 'number') {
          const toBlur = Math.max(
            0,
            typeof wiredBlur === 'number'
              ? wiredBlur
              : typeof node.config.blurRadius === 'number' && Number.isFinite(node.config.blurRadius)
                ? node.config.blurRadius
                : 0,
          );
          const currentBlur =
            prevOv.blurRadius !== undefined
              ? evaluateAnimatedNumber(prevOv.blurRadius, nowMs)
              : sceneNode.effects?.layerBlur?.visible
                ? sceneNode.effects.layerBlur.radius
                : 0;
          nextOv = {
            ...nextOv,
            blurRadius: {
              from: currentBlur,
              to: toBlur,
              startMs: nowMs,
              durationMs,
              easing,
            },
          };
        }

        overrides[targetId] = nextOv;
        emitFromPort(node.id, 'done');
        break;
      }

      case 'set-visibility': {
        const targetId =
          typeof node.config.targetNodeId === 'string'
            ? (node.config.targetNodeId as NodeId)
            : undefined;
        if (targetId === undefined || doc.nodes[targetId] === undefined) break;
        const sceneNode = doc.nodes[targetId]!;
        const prevOv = overrides[targetId] ?? {};
        const currentVis = prevOv.visible ?? sceneNode.visible;
        const wiredVis = readConnectedInputData(doc, graph, currentSnapshot(), node.id, 'visible');
        let nextVis: boolean;
        if (typeof wiredVis === 'boolean') {
          nextVis = wiredVis;
        } else if (node.config.mode === 'show') {
          nextVis = true;
        } else if (node.config.mode === 'hide') {
          nextVis = false;
        } else {
          nextVis = !currentVis;
        }
        overrides[targetId] = { ...prevOv, visible: nextVis };
        emitFromPort(node.id, 'done');
        break;
      }

      case 'set-text': {
        const targetId =
          typeof node.config.targetNodeId === 'string'
            ? (node.config.targetNodeId as NodeId)
            : undefined;
        if (targetId === undefined || doc.nodes[targetId] === undefined) break;
        const wiredVal = readConnectedInputData(doc, graph, currentSnapshot(), node.id, 'value');
        const varId =
          typeof node.config.useVariableId === 'string' ? node.config.useVariableId : undefined;
        const template =
          typeof node.config.text === 'string'
            ? node.config.text
            : typeof node.config.template === 'string'
              ? node.config.template
              : typeof node.config.value === 'string'
                ? node.config.value
                : '';
        const dynamicVal =
          wiredVal !== undefined
            ? String(wiredVal)
            : varId !== undefined && variables[varId] !== undefined
              ? String(variables[varId])
              : undefined;
        let nextText: string;
        if (dynamicVal !== undefined) {
          if (/\{\{\s*value\s*\}\}|\{\s*value\s*\}/i.test(template)) {
            nextText = template.replace(/\{\{\s*value\s*\}\}|\{\s*value\s*\}/gi, dynamicVal);
          } else {
            nextText = dynamicVal;
          }
        } else {
          nextText = template;
        }
        overrides[targetId] = { ...(overrides[targetId] ?? {}), text: nextText };
        emitFromPort(node.id, 'done');
        break;
      }

      case 'counter': {
        const initial =
          typeof node.config.initial === 'number' && Number.isFinite(node.config.initial)
            ? node.config.initial
            : 0;
        const step =
          typeof node.config.step === 'number' && Number.isFinite(node.config.step)
            ? node.config.step
            : 1;
        const useMin = node.config.useMin === true;
        const min = typeof node.config.min === 'number' ? node.config.min : 0;
        const useMax = node.config.useMax === true;
        const max = typeof node.config.max === 'number' ? node.config.max : 10;
        const wrap = node.config.wrap === true;
        const cur = counters[node.id] ?? initial;

        let next = cur;
        if (item.portId === 'reset') {
          next = initial;
        } else if (item.portId === 'dec') {
          next = cur - step;
        } else if (item.portId === 'set') {
          const wired = readConnectedInputData(doc, graph, currentSnapshot(), node.id, 'set');
          if (typeof wired === 'number' && Number.isFinite(wired)) next = wired;
        } else {
          next = cur + step;
        }

        if (useMin && useMax && wrap && max > min) {
          if (next > max) next = min;
          else if (next < min) next = max;
        } else {
          if (useMin && next < min) next = min;
          if (useMax && next > max) next = max;
        }

        counters[node.id] = next;
        emitFromPort(node.id, 'onChange');
        if (
          node.config.useTarget === true &&
          typeof node.config.target === 'number' &&
          next === node.config.target
        ) {
          emitFromPort(node.id, 'onTarget');
        }
        break;
      }

      case 'random': {
        const min = typeof node.config.min === 'number' ? node.config.min : 1;
        const max = typeof node.config.max === 'number' ? node.config.max : 100;
        const lo = Math.min(min, max);
        const hi = Math.max(min, max);
        const r1 = rng();
        const rawNum = lo + r1 * (hi - lo);
        const num = node.config.integer !== false ? Math.round(rawNum) : Number(rawNum.toFixed(2));
        const colorIdx = Math.min(
          RANDOM_PALETTE.length - 1,
          Math.floor(rng() * RANDOM_PALETTE.length),
        );
        const bool = rng() >= 0.5;
        randomValues[node.id] = {
          number: num,
          color: RANDOM_PALETTE[colorIdx] ?? '#3B82F6',
          bool,
        };
        emitFromPort(node.id, 'done');
        break;
      }

      case 'multi-switch': {
        const count = Math.max(2, Math.min(4, Math.round(Number(node.config.count ?? 3))));
        const wrap = node.config.wrap !== false;
        const initIdx = Math.max(0, Math.min(count - 1, Math.round(Number(node.config.initialIndex ?? 0))));
        const cur = multiSwitchStates[node.id] ?? initIdx;
        let next = cur;

        if (item.portId === 'reset') {
          next = initIdx;
        } else if (item.portId === 'prev') {
          next = cur - 1;
          if (next < 0) next = wrap ? count - 1 : 0;
        } else {
          const wiredIdx = readConnectedInputData(doc, graph, currentSnapshot(), node.id, 'index');
          if (typeof wiredIdx === 'number' && Number.isFinite(wiredIdx)) {
            next = Math.max(0, Math.min(count - 1, Math.round(wiredIdx)));
          } else {
            next = cur + 1;
            if (next >= count) next = wrap ? 0 : count - 1;
          }
        }
        multiSwitchStates[node.id] = next;
        emitFromPort(node.id, `state${next}`);
        break;
      }

      case 'sequence': {
        const mode = node.config.mode === 'step' ? 'step' : 'stagger';
        const staggerMs =
          typeof node.config.staggerMs === 'number' && Number.isFinite(node.config.staggerMs)
            ? Math.max(0, node.config.staggerMs)
            : 180;
        const loop = node.config.loop !== false;

        if (item.portId === 'reset') {
          sequenceIndices[node.id] = 0;
          pendingDelays = pendingDelays.filter((d) => d.nodeId !== node.id);
          break;
        }

        const connectedStepIndices: number[] = [];
        for (let i = 0; i < 4; i++) {
          if (graph.edges.some((e) => e.fromNodeId === node.id && e.fromPort === `step${i}`)) {
            connectedStepIndices.push(i);
          }
        }
        if (connectedStepIndices.length === 0) break;

        if (mode === 'step') {
          const curPos = sequenceIndices[node.id] ?? 0;
          const stepIdx = connectedStepIndices[curPos % connectedStepIndices.length]!;
          const nextPos = curPos + 1;
          sequenceIndices[node.id] = loop
            ? nextPos % connectedStepIndices.length
            : Math.min(connectedStepIndices.length - 1, nextPos);
          emitFromPort(node.id, `step${stepIdx}`);
        } else {
          // Stagger mode: fire first connected step immediately, schedule remaining steps
          connectedStepIndices.forEach((stepIdx, order) => {
            const portName = `step${stepIdx}`;
            if (order === 0 || staggerMs === 0) {
              emitFromPort(node.id, portName);
            } else {
              pendingDelays.push({
                id: createId('efdelay'),
                nodeId: node.id,
                outPort: portName,
                fireAtMs: nowMs + staggerMs * order,
              });
            }
          });
        }
        break;
      }

      case 'interval': {
        const intervalMs = Math.max(
          50,
          typeof node.config.intervalMs === 'number' && Number.isFinite(node.config.intervalMs)
            ? node.config.intervalMs
            : 1000,
        );
        const prev = intervals[node.id] ?? { running: false, count: 0, nextTickMs: 0 };
        if (item.portId === 'stop') {
          intervals[node.id] = { ...prev, running: false };
        } else if (item.portId === 'start') {
          intervals[node.id] = { running: true, count: prev.count, nextTickMs: nowMs + intervalMs };
        } else if (item.portId === 'toggle') {
          const nextRunning = !prev.running;
          intervals[node.id] = {
            running: nextRunning,
            count: prev.count,
            nextTickMs: nextRunning ? nowMs + intervalMs : prev.nextTickMs,
          };
        } else if (item.portId === '__tick__') {
          emitFromPort(node.id, 'tick');
        }
        break;
      }

      case 'variable': {
        const varId = typeof node.config.variableId === 'string' ? node.config.variableId : undefined;
        if (varId === undefined || doc.variables[varId] === undefined) {
          emitFromPort(node.id, 'done');
          break;
        }
        const varDef = doc.variables[varId]!;
        const current = variables[varId] ?? varDef.value;
        const wiredVal = readConnectedInputData(doc, graph, currentSnapshot(), node.id, 'value');
        const op = typeof node.config.op === 'string' ? node.config.op : 'read';
        const cfgVal = wiredVal !== undefined ? wiredVal : node.config.value;
        if (op === 'toggle') {
          variables[varId] = !Boolean(current);
        } else if (op === 'set' && cfgVal !== undefined) {
          if (varDef.type === 'number') {
            const parsed = Number(cfgVal);
            if (Number.isFinite(parsed)) variables[varId] = parsed;
          } else if (varDef.type === 'boolean') {
            variables[varId] =
              typeof cfgVal === 'boolean' ? cfgVal : String(cfgVal).toLowerCase() === 'true';
          } else {
            variables[varId] = String(cfgVal);
          }
        } else if (op === 'add' || op === 'increment') {
          const delta = Number(cfgVal === undefined || cfgVal === '' ? 1 : cfgVal);
          if (Number.isFinite(delta)) {
            variables[varId] = (typeof current === 'number' ? current : Number(current) || 0) + delta;
          }
        } else if (op === 'subtract' || op === 'decrement') {
          const delta = Number(cfgVal === undefined || cfgVal === '' ? 1 : cfgVal);
          if (Number.isFinite(delta)) {
            variables[varId] = (typeof current === 'number' ? current : Number(current) || 0) - delta;
          }
        } else if (op === 'append') {
          const token = cfgVal === undefined ? '' : String(cfgVal);
          const curStr = current === undefined || current === null ? '' : String(current);
          if (token.length > 0) {
            const isOperator = /^[+\-*/×÷]$/.test(token);
            if ((curStr === '0' || curStr === 'Error') && !isOperator && token !== '.') {
              variables[varId] = token;
            } else if (curStr === 'Error') {
              variables[varId] = token;
            } else if (isOperator && curStr.length > 0 && /[+\-*/×÷]$/.test(curStr)) {
              variables[varId] = `${curStr.slice(0, -1)}${token}`;
            } else {
              variables[varId] = `${curStr}${token}`;
            }
          }
        } else if (op === 'backspace') {
          const curStr = current === undefined || current === null ? '' : String(current);
          if (curStr === 'Error' || curStr.length <= 1) {
            variables[varId] = '0';
          } else {
            variables[varId] = curStr.slice(0, -1);
          }
        } else if (op === 'clear') {
          if (varDef.type === 'number') {
            variables[varId] = typeof cfgVal === 'number' ? cfgVal : 0;
          } else if (varDef.type === 'boolean') {
            variables[varId] = false;
          } else {
            variables[varId] = cfgVal === undefined || cfgVal === '' ? '0' : String(cfgVal);
          }
        } else if (op === 'percent') {
          const evaluated = evaluateSafeArithmeticExpression(String(current ?? '0'));
          if (evaluated === null) {
            variables[varId] = varDef.type === 'number' ? 0 : 'Error';
          } else {
            const pct = evaluated / 100;
            variables[varId] = varDef.type === 'number' ? pct : formatArithmeticResult(pct);
          }
        } else if (op === 'negate') {
          const evaluated = evaluateSafeArithmeticExpression(String(current ?? '0'));
          if (evaluated === null) {
            variables[varId] = varDef.type === 'number' ? 0 : 'Error';
          } else {
            const negated = evaluated === 0 ? 0 : -evaluated;
            variables[varId] =
              varDef.type === 'number' ? negated : formatArithmeticResult(negated);
          }
        } else if (op === 'evaluate' || op === 'calc') {
          const expr =
            typeof cfgVal === 'string' && cfgVal.trim().length > 0
              ? cfgVal
              : String(current ?? '');
          const evaluated = evaluateSafeArithmeticExpression(expr);
          if (evaluated === null) {
            variables[varId] = varDef.type === 'number' ? 0 : 'Error';
          } else {
            variables[varId] =
              varDef.type === 'number' ? evaluated : formatArithmeticResult(evaluated);
          }
        }
        emitFromPort(node.id, 'done');
        break;
      }

      case 'condition': {
        const snap = currentSnapshot();
        const wiredCheck = readConnectedInputData(doc, graph, snap, node.id, 'check');
        const wiredValue = readConnectedInputData(doc, graph, snap, node.id, 'value');
        let result = false;
        if (wiredCheck !== undefined) {
          result = Boolean(wiredCheck);
        } else if (wiredValue !== undefined) {
          const op = (typeof node.config.op === 'string'
            ? node.config.op
            : 'equals') as PrototypeConditionOp;
          const rhs = node.config.compareValue ?? true;
          result = evaluateConditionComparison(wiredValue, op, rhs);
        } else {
          const varId = typeof node.config.variableId === 'string' ? node.config.variableId : undefined;
          const lhs = varId !== undefined ? variables[varId] ?? doc.variables[varId]?.value : undefined;
          const op = (typeof node.config.op === 'string'
            ? node.config.op
            : 'equals') as PrototypeConditionOp;
          const rhs = node.config.compareValue ?? true;
          result = evaluateConditionComparison(lhs, op, rhs);
        }
        emitFromPort(node.id, result ? 'ifTrue' : 'ifFalse');
        break;
      }

      case 'state-switch': {
        if (item.portId === 'reset') {
          switchStates[node.id] = 'idle';
          break;
        }
        const firstOutput: 'a' | 'b' = node.config.initialState === 'b' ? 'b' : 'a';
        const current = switchStates[node.id] ?? 'idle';
        const next: 'a' | 'b' = current === 'idle' ? firstOutput : current === 'a' ? 'b' : 'a';
        switchStates[node.id] = next;
        emitFromPort(node.id, next === 'a' ? 'onA' : 'onB');
        break;
      }

      case 'delay': {
        if (item.portId === 'cancel') {
          pendingDelays = pendingDelays.filter((d) => d.nodeId !== node.id);
          break;
        }
        const delayMs =
          typeof node.config.delayMs === 'number' && Number.isFinite(node.config.delayMs)
            ? Math.max(0, node.config.delayMs)
            : 300;
        if (delayMs === 0) {
          emitFromPort(node.id, 'done');
        } else {
          pendingDelays.push({
            id: createId('efdelay'),
            nodeId: node.id,
            outPort: 'done',
            fireAtMs: nowMs + delayMs,
          });
        }
        break;
      }

      case 'navigate': {
        if (node.config.mode === 'back') {
          navigationCommands.push({ kind: 'back' });
        } else {
          const targetArtboardId =
            typeof node.config.targetArtboardId === 'string'
              ? (node.config.targetArtboardId as NodeId)
              : undefined;
          if (targetArtboardId !== undefined && doc.nodes[targetArtboardId] !== undefined) {
            activeArtboardId = targetArtboardId;
            navigationCommands.push({
              kind: 'navigate',
              targetArtboardId,
              transitionType:
                typeof node.config.transitionType === 'string'
                  ? (node.config.transitionType as PrototypeTransitionType)
                  : 'dissolve',
              durationMs:
                typeof node.config.durationMs === 'number' ? Math.max(0, node.config.durationMs) : 280,
              easing:
                typeof node.config.easing === 'string'
                  ? (node.config.easing as PrototypeEasing)
                  : 'ease-out',
            });
          }
        }
        pendingDelays = [];
        emitFromPort(node.id, 'done');
        break;
      }

      case 'overlay': {
        if (node.config.mode === 'close') {
          navigationCommands.push({ kind: 'close-overlay' });
        } else {
          const targetArtboardId =
            typeof node.config.targetArtboardId === 'string'
              ? (node.config.targetArtboardId as NodeId)
              : undefined;
          if (targetArtboardId !== undefined && doc.nodes[targetArtboardId] !== undefined) {
            navigationCommands.push({
              kind: 'open-overlay',
              targetArtboardId,
              closeOnOutsideClick: node.config.closeOnOutsideClick !== false,
            });
          }
        }
        emitFromPort(node.id, 'done');
        break;
      }

      case 'string-ops': {
        const snap = currentSnapshot();
        const wiredA = readConnectedInputData(doc, graph, snap, node.id, 'a');
        const wiredB = readConnectedInputData(doc, graph, snap, node.id, 'b');
        const a = wiredA !== undefined ? wiredA : node.config.a;
        const b = wiredB !== undefined ? wiredB : node.config.b;
        const op = typeof node.config.op === 'string' ? node.config.op : 'contains';
        const res = evaluateStringOperation(op, a, b, node.config);
        emitFromPort(node.id, 'done');
        emitFromPort(node.id, res.matches ? 'ifTrue' : 'ifFalse');
        break;
      }

      case 'http-fetch': {
        if (item.portId === '__fetch_success__') {
          emitFromPort(node.id, 'onSuccess');
          emitFromPort(node.id, 'onFinally');
          break;
        }
        if (item.portId === '__fetch_error__') {
          emitFromPort(node.id, 'onError');
          emitFromPort(node.id, 'onFinally');
          break;
        }
        const snap = currentSnapshot();
        const wiredUrl = readConnectedInputData(doc, graph, snap, node.id, 'url');
        const wiredBody = readConnectedInputData(doc, graph, snap, node.id, 'body');
        const wiredHeaders = readConnectedInputData(doc, graph, snap, node.id, 'headers');
        const rawUrl = String(wiredUrl !== undefined ? wiredUrl : node.config.url ?? '').trim();
        if (!isSafeEcoFlowFetchUrl(rawUrl)) {
          fetchStates[node.id] = {
            isLoading: false,
            status: 0,
            ok: false,
            response: '',
            error: rawUrl.length === 0 ? 'Missing request URL' : 'Unsafe URL protocol',
          };
          emitFromPort(node.id, 'onError');
          emitFromPort(node.id, 'onFinally');
          break;
        }
        const method = String(node.config.method ?? 'GET').trim().toUpperCase() || 'GET';
        const baseHeaders = parseEcoFlowHeaders(node.config.headersJson);
        const extraHeaders = parseEcoFlowHeaders(wiredHeaders);
        const mergedHeaders: Record<string, string> = { ...baseHeaders, ...extraHeaders };

        const tpl = typeof node.config.bodyTemplate === 'string' ? node.config.bodyTemplate : '';
        const rawBody = wiredBody !== undefined ? String(wiredBody) : '';
        let finalBody: string | undefined;
        if (method !== 'GET' && method !== 'HEAD') {
          if (tpl.trim().length > 0) {
            const jsonEscapedInner = JSON.stringify(rawBody).slice(1, -1);
            finalBody = tpl
              .replace(/\{\{\s*(?:body|value)Json\s*\}\}|\{\s*(?:body|value)Json\s*\}/gi, jsonEscapedInner)
              .replace(/\{\{\s*(?:body|value)\s*\}\}|\{\s*(?:body|value)\s*\}/gi, rawBody);
          } else if (rawBody.length > 0) {
            finalBody = rawBody;
          }
        }
        const timeoutMs =
          typeof node.config.timeoutMs === 'number' && Number.isFinite(node.config.timeoutMs)
            ? Math.max(200, Math.min(60000, Math.round(node.config.timeoutMs)))
            : 10000;
        const prevFetch = fetchStates[node.id] ?? {
          isLoading: false,
          status: 0,
          ok: false,
          response: '',
          error: '',
        };
        fetchStates[node.id] = { ...prevFetch, isLoading: true, error: '' };
        fetchCommands.push({
          nodeId: node.id,
          url: rawUrl,
          method,
          headers: mergedHeaders,
          ...(finalBody === undefined ? {} : { body: finalBody }),
          timeoutMs,
        });
        break;
      }

      case 'json-parse': {
        const snap = currentSnapshot();
        const wiredJson = readConnectedInputData(doc, graph, snap, node.id, 'json');
        const rawJson = String(wiredJson !== undefined ? wiredJson : node.config.json ?? '');
        const path = typeof node.config.path === 'string' ? node.config.path : '';
        const fallback = typeof node.config.fallback === 'string' ? node.config.fallback : '';
        const parsed = evaluateJsonParseOperation(rawJson, path, fallback);
        jsonResults[node.id] = parsed;
        if (parsed.valid) {
          emitFromPort(node.id, 'done');
        } else {
          emitFromPort(node.id, 'onError');
        }
        break;
      }

      case 'list-ops': {
        const snap = currentSnapshot();
        const storeKey = resolveEcoFlowListStorageKey(node);
        const cur = [...(lists[storeKey] ?? parseListInitialItems(node.config.initialItems))];
        const op =
          item.portId === 'push'
            ? 'push'
            : item.portId === 'prepend'
              ? 'prepend'
              : item.portId === 'clear'
                ? 'clear'
                : item.portId === 'removeAt'
                  ? 'remove-at'
                  : typeof node.config.op === 'string'
                    ? node.config.op
                    : 'push';
        const wiredItem = readConnectedInputData(doc, graph, snap, node.id, 'item');
        const wiredIdx = readConnectedInputData(doc, graph, snap, node.id, 'index');
        const rawItem =
          wiredItem !== undefined
            ? String(wiredItem)
            : typeof node.config.item === 'string'
              ? node.config.item
              : '';
        const rawIdx =
          typeof wiredIdx === 'number' && Number.isFinite(wiredIdx)
            ? Math.trunc(wiredIdx)
            : typeof node.config.index === 'number' && Number.isFinite(node.config.index)
              ? Math.trunc(node.config.index)
              : 0;

        let next: readonly string[] = cur;
        switch (op) {
          case 'push':
            if (rawItem.length > 0 || node.config.allowEmpty === true) {
              next = [
                ...cur,
                formatListInsertedItem(rawItem, cur.length + 1, node.config.itemTemplate),
              ];
            }
            break;
          case 'prepend':
            if (rawItem.length > 0 || node.config.allowEmpty === true) {
              next = [
                formatListInsertedItem(rawItem, cur.length + 1, node.config.itemTemplate),
                ...cur,
              ];
            }
            break;
          case 'pop':
            next = cur.length > 0 ? cur.slice(0, -1) : cur;
            break;
          case 'remove-at':
            if (rawIdx >= 0 && rawIdx < cur.length) {
              next = cur.filter((_, idx) => idx !== rawIdx);
            }
            break;
          case 'set-at':
            if (rawIdx >= 0 && rawIdx < cur.length) {
              next = cur.map((entry, idx) =>
                idx === rawIdx
                  ? formatListInsertedItem(rawItem, rawIdx + 1, node.config.itemTemplate)
                  : entry,
              );
            }
            break;
          case 'clear':
            next = [];
            break;
          case 'reverse':
            next = [...cur].reverse();
            break;
          case 'unique': {
            const seenItems = new Set<string>();
            next = cur.filter((entry) => {
              if (seenItems.has(entry)) return false;
              seenItems.add(entry);
              return true;
            });
            break;
          }
          case 'load-json': {
            next = parseListInitialItems(rawItem);
            break;
          }
          case 'get-at':
          default:
            break;
        }
        lists[storeKey] = next;
        const varId =
          typeof node.config.variableId === 'string' && node.config.variableId.length > 0
            ? node.config.variableId
            : undefined;
        if (varId !== undefined && doc.variables[varId] !== undefined) {
          variables[varId] = JSON.stringify(next);
        }
        emitFromPort(node.id, 'onChange');
        break;
      }

      case 'live-preview': {
        previewActiveCount += 1;
        break;
      }
    }
  }

  return {
    state: {
      activeArtboardId,
      motionCards,
      switchStates,
      counters,
      multiSwitchStates,
      sequenceIndices,
      randomValues,
      intervals,
      variables,
      textInputs,
      fetchStates,
      jsonResults,
      lists,
      overrides,
      pendingDelays,
      pulses,
      loopGuardWarnings,
      previewActiveCount,
    },
    motionCommands,
    navigationCommands,
    fetchCommands,
    handled: true,
  };
}

/**
 * Checks whether `hitNodeId` matches `targetNodeId` (either directly or as a descendant).
 */
function nodeMatchesTargetOrAncestor(
  nodes: NodeMap,
  hitNodeId: NodeId,
  targetNodeId: NodeId,
): boolean {
  let cursor: NodeId | null = hitNodeId;
  let guard = 0;
  while (cursor !== null && guard < 128) {
    if (cursor === targetNodeId) return true;
    const node: SceneNode | undefined = nodes[cursor];
    cursor = node?.parent ?? null;
    guard += 1;
  }
  return false;
}

/**
 * Checks whether `hitNodeId` (or an ancestor inside a DIFFERENT artboard) has the exact
 * same non-empty layer name as `targetNodeId`. Enables duplicated buttons on Artboard B
 * to trigger the same EcoMotion Card seamlessly when not pinned.
 */
function nodeMatchesSameNameOnOtherArtboard(
  doc: DesignDocument,
  hitNodeId: NodeId,
  targetNodeId: NodeId,
): boolean {
  const targetNode = doc.nodes[targetNodeId];
  if (targetNode === undefined) return false;
  const targetName = targetNode.name.trim();
  if (targetName.length === 0) return false;
  const targetBoard = findContainingArtboardId(doc.nodes, doc.rootId, targetNodeId);
  const hitBoard = findContainingArtboardId(doc.nodes, doc.rootId, hitNodeId);
  if (targetBoard === null || hitBoard === null || targetBoard === hitBoard) return false;

  let cursor: NodeId | null = hitNodeId;
  let guard = 0;
  while (cursor !== null && cursor !== hitBoard && guard < 128) {
    const cur: SceneNode | undefined = doc.nodes[cursor];
    if (cur === undefined) break;
    if (cur.name.trim() === targetName && cur.type === targetNode.type) {
      return true;
    }
    cursor = cur.parent;
    guard += 1;
  }
  return false;
}

/**
 * Dispatches a pointer/key interaction on a scene layer into `EcoFlow`.
 * Matches `ecomotion-card` (with direct hit, hitTarget override, pinned layers,
 * and cross-artboard same-name fallback) and `layer-event` (click/hover/press/key).
 */
export function dispatchEcoFlowLayerEvent(
  doc: DesignDocument,
  state: EcoFlowRuntimeState,
  event: 'click' | 'hover-enter' | 'hover-leave' | 'press' | 'key',
  hitNodeId: NodeId | null,
  nowMs: number,
  key?: string,
): EcoFlowDispatchResult {
  const graph = doc.ecoFlow;
  if (graph === undefined || graph.nodes.length === 0) {
    return { state, motionCommands: [], navigationCommands: [], handled: false };
  }

  const exactCardSeeds: SignalWaveItem[] = [];
  const nameFallbackCardSeeds: SignalWaveItem[] = [];
  const otherSeeds: SignalWaveItem[] = [];

  for (const node of graph.nodes) {
    if (node.kind === 'ecomotion-card' && hitNodeId !== null) {
      const resolved = resolveEcoFlowMotionCardTarget(doc, node);
      if (resolved.missing || resolved.sourceNodeId === undefined || resolved.clip === undefined) {
        continue;
      }
      const triggerOverride =
        typeof node.config.triggerOverride === 'string' ? node.config.triggerOverride : 'auto';
      if (triggerOverride === 'manual') continue;
      const effectiveTrigger =
        triggerOverride === 'auto' ? resolved.clip.trigger : (triggerOverride as MotionTrigger);

      const customHitTarget =
        typeof node.config.hitTargetNodeId === 'string' && node.config.hitTargetNodeId.length > 0
          ? (node.config.hitTargetNodeId as NodeId)
          : undefined;
      const explicitHitTarget = customHitTarget ?? resolved.clip.hitTargetNodeId;
      const sourceIsArtboard = doc.nodes[resolved.sourceNodeId]?.parent === doc.rootId;
      const smartTargets =
        explicitHitTarget === undefined && sourceIsArtboard
          ? resolveSmartMotionPinLayerIds(doc, resolved.sourceNodeId, resolved.clip)
          : [];
      const matchByName = node.config.matchByNameAcrossArtboards !== false;

      let exactMatched = false;
      let nameMatched = false;
      if (explicitHitTarget !== undefined) {
        // Explicit Hit Target takes strict precedence so clicking sibling layers (e.g. a capsule around a knob) never misfires.
        exactMatched = nodeMatchesTargetOrAncestor(doc.nodes, hitNodeId, explicitHitTarget);
        if (!exactMatched && matchByName) {
          nameMatched = nodeMatchesSameNameOnOtherArtboard(doc, hitNodeId, explicitHitTarget);
        }
      } else if (smartTargets.length > 0) {
        // Artboard-owned EcoMotion clip without explicit Hit Target: match smart-pinned component group(s), never empty background.
        for (const st of smartTargets) {
          if (nodeMatchesTargetOrAncestor(doc.nodes, hitNodeId, st)) {
            exactMatched = true;
            break;
          }
          if (matchByName && nodeMatchesSameNameOnOtherArtboard(doc, hitNodeId, st)) {
            nameMatched = true;
          }
        }
      } else {
        exactMatched = nodeMatchesTargetOrAncestor(doc.nodes, hitNodeId, resolved.sourceNodeId);
        if (!exactMatched && matchByName) {
          nameMatched = nodeMatchesSameNameOnOtherArtboard(doc, hitNodeId, resolved.sourceNodeId);
        }
      }
      if (!exactMatched && !nameMatched) continue;

      let portId: string | null = null;
      if (effectiveTrigger === 'click' && event === 'click') {
        portId = '__direct_trigger__';
      } else if (effectiveTrigger === 'hover' && event === 'hover-enter') {
        portId = 'playForward';
      } else if (effectiveTrigger === 'hover' && event === 'hover-leave') {
        portId = 'playReverse';
      } else if (effectiveTrigger === 'press' && event === 'press') {
        portId = '__direct_trigger__';
      }
      if (portId !== null) {
        if (exactMatched) {
          exactCardSeeds.push({ nodeId: node.id, portId });
        } else {
          nameFallbackCardSeeds.push({ nodeId: node.id, portId });
        }
      }
    } else if (node.kind === 'layer-event') {
      const rawCfgEvent = (typeof node.config.event === 'string' ? node.config.event : 'click')
        .trim()
        .toLowerCase();
      const cfgEvent =
        rawCfgEvent === 'tap' ||
        rawCfgEvent === 'onclick' ||
        rawCfgEvent === 'on-click' ||
        rawCfgEvent === 'mouseup' ||
        rawCfgEvent === 'pointerup'
          ? 'click'
          : rawCfgEvent === 'hover' || rawCfgEvent === 'mouseenter'
            ? 'hover-enter'
            : rawCfgEvent === 'mouseleave'
              ? 'hover-leave'
              : rawCfgEvent === 'mousedown' || rawCfgEvent === 'pointerdown'
                ? 'press'
                : rawCfgEvent;
      if (cfgEvent !== event) continue;
      if (event === 'key') {
        const expectedKey = typeof node.config.key === 'string' ? node.config.key.trim() : '';
        const normalizedKey = (key ?? '').toLowerCase();
        const normalizedExpected = expectedKey.toLowerCase();
        if (
          normalizedExpected.length === 0 ||
          normalizedKey === normalizedExpected ||
          (normalizedExpected === 'space' && (key === ' ' || normalizedKey === 'space'))
        ) {
          otherSeeds.push({ nodeId: node.id, portId: 'trigger' });
        }
      } else if (hitNodeId !== null) {
        const targetId =
          typeof node.config.targetNodeId === 'string'
            ? (node.config.targetNodeId as NodeId)
            : undefined;
        if (targetId !== undefined && nodeMatchesTargetOrAncestor(doc.nodes, hitNodeId, targetId)) {
          otherSeeds.push({ nodeId: node.id, portId: 'trigger' });
        }
      }
    }
  }

  const seeds: SignalWaveItem[] = [
    ...(exactCardSeeds.length > 0 ? exactCardSeeds : nameFallbackCardSeeds),
    ...otherSeeds,
  ];
  if (seeds.length === 0) {
    return { state, motionCommands: [], navigationCommands: [], handled: false };
  }
  return runSignalWave(doc, state, seeds, nowMs);
}

/**
 * Multi-hit variant of `dispatchEcoFlowLayerEvent` that evaluates every layer
 * returned by `hitTestAll` (topmost first), bubbling each hit through its
 * ancestors. This guarantees:
 * 1) Clicking a child Text/Icon inside a button Frame triggers the parent's `layer-event`.
 * 2) Clicking through a non-interactive overlapping sibling still triggers the button beneath.
 * 3) Each matching EcoFlow node fires at most once per pointer event.
 */
export function dispatchEcoFlowLayerEventFromHits(
  doc: DesignDocument,
  state: EcoFlowRuntimeState,
  event: 'click' | 'hover-enter' | 'hover-leave' | 'press' | 'key',
  hitNodeIds: readonly NodeId[],
  nowMs: number,
  key?: string,
): EcoFlowDispatchResult {
  if (event === 'key') {
    return dispatchEcoFlowLayerEvent(doc, state, event, null, nowMs, key);
  }
  const graph = doc.ecoFlow;
  if (graph === undefined || graph.nodes.length === 0 || hitNodeIds.length === 0) {
    return { state, motionCommands: [], navigationCommands: [], handled: false };
  }

  const exactCardSeeds: SignalWaveItem[] = [];
  const nameFallbackCardSeeds: SignalWaveItem[] = [];
  const otherSeeds: SignalWaveItem[] = [];
  const seenCardIds = new Set<string>();
  const seenOtherIds = new Set<string>();

  for (const hitNodeId of hitNodeIds) {
    for (const node of graph.nodes) {
      if (node.kind === 'ecomotion-card') {
        if (seenCardIds.has(node.id)) continue;
        const resolved = resolveEcoFlowMotionCardTarget(doc, node);
        if (resolved.missing || resolved.sourceNodeId === undefined || resolved.clip === undefined) {
          continue;
        }
        const triggerOverride =
          typeof node.config.triggerOverride === 'string' ? node.config.triggerOverride : 'auto';
        if (triggerOverride === 'manual') continue;
        const effectiveTrigger =
          triggerOverride === 'auto' ? resolved.clip.trigger : (triggerOverride as MotionTrigger);

        const customHitTarget =
          typeof node.config.hitTargetNodeId === 'string' && node.config.hitTargetNodeId.length > 0
            ? (node.config.hitTargetNodeId as NodeId)
            : undefined;
        const explicitHitTarget = customHitTarget ?? resolved.clip.hitTargetNodeId;
        const sourceIsArtboard = doc.nodes[resolved.sourceNodeId]?.parent === doc.rootId;
        const smartTargets =
          explicitHitTarget === undefined && sourceIsArtboard
            ? resolveSmartMotionPinLayerIds(doc, resolved.sourceNodeId, resolved.clip)
            : [];
        const matchByName = node.config.matchByNameAcrossArtboards !== false;

        let exactMatched = false;
        let nameMatched = false;
        if (explicitHitTarget !== undefined) {
          exactMatched = nodeMatchesTargetOrAncestor(doc.nodes, hitNodeId, explicitHitTarget);
          if (!exactMatched && matchByName) {
            nameMatched = nodeMatchesSameNameOnOtherArtboard(doc, hitNodeId, explicitHitTarget);
          }
        } else if (smartTargets.length > 0) {
          for (const st of smartTargets) {
            if (nodeMatchesTargetOrAncestor(doc.nodes, hitNodeId, st)) {
              exactMatched = true;
              break;
            }
            if (matchByName && nodeMatchesSameNameOnOtherArtboard(doc, hitNodeId, st)) {
              nameMatched = true;
            }
          }
        } else {
          exactMatched = nodeMatchesTargetOrAncestor(doc.nodes, hitNodeId, resolved.sourceNodeId);
          if (!exactMatched && matchByName) {
            nameMatched = nodeMatchesSameNameOnOtherArtboard(doc, hitNodeId, resolved.sourceNodeId);
          }
        }
        if (!exactMatched && !nameMatched) continue;

        let portId: string | null = null;
        if (effectiveTrigger === 'click' && event === 'click') {
          portId = '__direct_trigger__';
        } else if (effectiveTrigger === 'hover' && event === 'hover-enter') {
          portId = 'playForward';
        } else if (effectiveTrigger === 'hover' && event === 'hover-leave') {
          portId = 'playReverse';
        } else if (effectiveTrigger === 'press' && event === 'press') {
          portId = '__direct_trigger__';
        }
        if (portId !== null) {
          seenCardIds.add(node.id);
          if (exactMatched) {
            exactCardSeeds.push({ nodeId: node.id, portId });
          } else {
            nameFallbackCardSeeds.push({ nodeId: node.id, portId });
          }
        }
      } else if (node.kind === 'layer-event') {
        if (seenOtherIds.has(node.id)) continue;
        const rawCfgEvent = (typeof node.config.event === 'string' ? node.config.event : 'click')
          .trim()
          .toLowerCase();
        const cfgEvent =
          rawCfgEvent === 'tap' ||
          rawCfgEvent === 'onclick' ||
          rawCfgEvent === 'on-click' ||
          rawCfgEvent === 'mouseup' ||
          rawCfgEvent === 'pointerup'
            ? 'click'
            : rawCfgEvent === 'hover' || rawCfgEvent === 'mouseenter'
              ? 'hover-enter'
              : rawCfgEvent === 'mouseleave'
                ? 'hover-leave'
                : rawCfgEvent === 'mousedown' || rawCfgEvent === 'pointerdown'
                  ? 'press'
                  : rawCfgEvent;
        if (cfgEvent !== event) continue;
        const targetId =
          typeof node.config.targetNodeId === 'string'
            ? (node.config.targetNodeId as NodeId)
            : undefined;
        if (targetId !== undefined && nodeMatchesTargetOrAncestor(doc.nodes, hitNodeId, targetId)) {
          seenOtherIds.add(node.id);
          otherSeeds.push({ nodeId: node.id, portId: 'trigger' });
        }
      }
    }
  }

  const seeds: SignalWaveItem[] = [
    ...(exactCardSeeds.length > 0 ? exactCardSeeds : nameFallbackCardSeeds),
    ...otherSeeds,
  ];
  if (seeds.length === 0) {
    return { state, motionCommands: [], navigationCommands: [], handled: false };
  }
  return runSignalWave(doc, state, seeds, nowMs);
}

/**
 * Collects shape-accurate Present hotspot overlays for all interactive EcoFlow
 * targets (`layer-event` and interactive `ecomotion-card` nodes) visible inside `frameId`.
 */
export function collectEcoFlowHotspots(
  doc: DesignDocument,
  nodes: NodeMap,
  frameId: NodeId,
): readonly FrameHotspotRect[] {
  const graph = doc.ecoFlow;
  if (graph === undefined || graph.nodes.length === 0) return [];
  const hotspots: FrameHotspotRect[] = [];
  const seen = new Set<NodeId>();

  const pushTarget = (targetId: NodeId, ownerId?: NodeId): void => {
    if (seen.has(targetId)) return;
    if (nodes[targetId] === undefined) return;
    const containing =
      targetId === frameId ? frameId : findContainingArtboardId(nodes, doc.rootId, targetId);
    if (containing !== frameId) return;
    const spot = buildHotspotGeometry(nodes, frameId, targetId, 'motion', ownerId ?? targetId);
    if (spot === null) return;
    seen.add(targetId);
    hotspots.push(spot);
  };

  for (const node of graph.nodes) {
    if (node.kind === 'layer-event') {
      const cfgEvent = typeof node.config.event === 'string' ? node.config.event : 'click';
      if (cfgEvent === 'key') continue;
      const targetId =
        typeof node.config.targetNodeId === 'string' && node.config.targetNodeId.length > 0
          ? (node.config.targetNodeId as NodeId)
          : undefined;
      if (targetId !== undefined) {
        pushTarget(targetId);
      }
    } else if (node.kind === 'ecomotion-card') {
      const resolved = resolveEcoFlowMotionCardTarget(doc, node);
      if (resolved.missing || resolved.sourceNodeId === undefined || resolved.clip === undefined) {
        continue;
      }
      const triggerOverride =
        typeof node.config.triggerOverride === 'string' ? node.config.triggerOverride : 'auto';
      if (triggerOverride === 'manual') continue;
      const effectiveTrigger =
        triggerOverride === 'auto' ? resolved.clip.trigger : (triggerOverride as MotionTrigger);
      if (effectiveTrigger === 'auto') continue;

      const customHitTarget =
        typeof node.config.hitTargetNodeId === 'string' && node.config.hitTargetNodeId.length > 0
          ? (node.config.hitTargetNodeId as NodeId)
          : undefined;
      const explicitHitTarget = customHitTarget ?? resolved.clip.hitTargetNodeId;
      if (explicitHitTarget !== undefined) {
        pushTarget(explicitHitTarget, resolved.sourceNodeId);
      } else {
        const smartIds = resolveSmartMotionPinLayerIds(doc, resolved.sourceNodeId, resolved.clip);
        if (smartIds.length > 0) {
          for (const sid of smartIds) pushTarget(sid, resolved.sourceNodeId);
        } else if (doc.nodes[resolved.sourceNodeId]?.parent !== doc.rootId) {
          pushTarget(resolved.sourceNodeId, resolved.sourceNodeId);
        }
      }
    }
  }
  return hotspots;
}

/**
 * Dispatches `page-load` nodes, `artboard.onEnter` nodes, and auto-start `interval` nodes
 * for `artboardId` (cancelling stale timers from previous artboard).
 */
export function dispatchEcoFlowPageLoad(
  doc: DesignDocument,
  state: EcoFlowRuntimeState,
  artboardId: NodeId,
  nowMs: number,
): EcoFlowDispatchResult {
  const graph = doc.ecoFlow;
  const nextPendingDelays: EcoFlowPendingDelay[] = [];
  if (graph === undefined || graph.nodes.length === 0) {
    return {
      state: { ...state, activeArtboardId: artboardId, pendingDelays: nextPendingDelays },
      motionCommands: [],
      navigationCommands: [],
      handled: false,
    };
  }
  const seeds: SignalWaveItem[] = [];
  // Stop any running timers started on a previous artboard before entering `artboardId`
  // so old screen intervals never keep mutating state after navigation or Restart.
  const nextIntervals: Record<string, EcoFlowIntervalRuntimeState> = {};
  for (const [intervalId, prevInterval] of Object.entries(state.intervals)) {
    nextIntervals[intervalId] = prevInterval.running
      ? { ...prevInterval, running: false }
      : prevInterval;
  }

  for (const node of graph.nodes) {
    if (node.kind === 'page-load') {
      const cfgBoard =
        typeof node.config.artboardId === 'string' ? (node.config.artboardId as NodeId) : undefined;
      if (cfgBoard !== undefined && cfgBoard !== artboardId) continue;
      const delayMs =
        typeof node.config.delayMs === 'number' && Number.isFinite(node.config.delayMs)
          ? Math.max(0, node.config.delayMs)
          : 0;
      if (delayMs > 0) {
        nextPendingDelays.push({
          id: createId('efdelay'),
          nodeId: node.id,
          outPort: 'trigger',
          fireAtMs: nowMs + delayMs,
        });
      } else {
        seeds.push({ nodeId: node.id, portId: 'trigger' });
      }
    } else if (node.kind === 'artboard') {
      if (node.config.artboardId === artboardId) {
        seeds.push({ nodeId: node.id, portId: '__on_enter__' });
      }
    } else if (node.kind === 'interval' && node.config.autoStart === true) {
      const prev = nextIntervals[node.id] ?? { running: false, count: 0, nextTickMs: 0 };
      if (!prev.running) {
        const intervalMs = Math.max(
          50,
          typeof node.config.intervalMs === 'number' && Number.isFinite(node.config.intervalMs)
            ? node.config.intervalMs
            : 1000,
        );
        nextIntervals[node.id] = {
          running: true,
          count: prev.count,
          nextTickMs: nowMs + intervalMs,
        };
      }
    }
  }

  const cleanedState: EcoFlowRuntimeState = {
    ...state,
    activeArtboardId: artboardId,
    intervals: nextIntervals,
    pendingDelays: nextPendingDelays,
  };
  if (seeds.length === 0) {
    return { state: cleanedState, motionCommands: [], navigationCommands: [], handled: false };
  }
  return runSignalWave(doc, cleanedState, seeds, nowMs);
}

/**
 * Notifies EcoFlow that an EcoMotion clip reached completion (firing `onComplete`)
 * and updates live `progress` (0..1) on matching cards.
 */
export function notifyEcoFlowMotionProgress(
  doc: DesignDocument,
  state: EcoFlowRuntimeState,
  ownerNodeId: NodeId,
  clipId: string,
  progress: number,
  completed: boolean,
  nowMs: number,
): EcoFlowDispatchResult {
  const graph = doc.ecoFlow;
  if (graph === undefined || graph.nodes.length === 0) {
    return { state, motionCommands: [], navigationCommands: [], handled: false };
  }
  const clamped = Math.max(0, Math.min(1, progress));
  let motionCards: Record<string, EcoFlowMotionCardRuntimeState> | null = null;
  const completeSeeds: SignalWaveItem[] = [];

  for (const node of graph.nodes) {
    if (node.kind !== 'ecomotion-card') continue;
    const resolved = resolveEcoFlowMotionCardTarget(doc, node);
    if (resolved.missing || resolved.sourceNodeId !== ownerNodeId || resolved.clipId !== clipId) {
      continue;
    }
    const prev = state.motionCards[node.id] ?? { isOn: false, progress: 0, direction: 'forward' as const };
    if (Math.abs(prev.progress - clamped) > 0.001) {
      if (motionCards === null) motionCards = { ...state.motionCards };
      motionCards[node.id] = { ...prev, progress: clamped };
    }
    if (completed) {
      completeSeeds.push({ nodeId: node.id, portId: '__on_complete__' });
    }
  }

  const nextState: EcoFlowRuntimeState =
    motionCards === null ? state : { ...state, motionCards };
  if (completeSeeds.length === 0) {
    return { state: nextState, motionCommands: [], navigationCommands: [], handled: motionCards !== null };
  }
  return runSignalWave(doc, nextState, completeSeeds, nowMs);
}

/**
 * Advances pending `Delay`/`Sequence` timers, repeating `Interval` timers, and prunes expired visual pulses.
 */
export function advanceEcoFlowRuntime(
  doc: DesignDocument,
  state: EcoFlowRuntimeState,
  nowMs: number,
): EcoFlowDispatchResult {
  const graph = doc.ecoFlow;
  const due: EcoFlowPendingDelay[] = [];
  const remaining: EcoFlowPendingDelay[] = [];
  for (const item of state.pendingDelays) {
    if (item.fireAtMs <= nowMs) due.push(item);
    else remaining.push(item);
  }
  const freshPulses = state.pulses.filter((p) => nowMs - p.firedAtMs < ECOFLOW_PULSE_TTL_MS);

  // Check due Interval ticks
  const intervalSeeds: SignalWaveItem[] = [];
  let nextIntervals: Record<string, EcoFlowIntervalRuntimeState> | null = null;
  if (graph !== undefined) {
    for (const node of graph.nodes) {
      if (node.kind !== 'interval') continue;
      const iv = state.intervals[node.id];
      if (iv === undefined || !iv.running) continue;
      if (iv.nextTickMs <= nowMs) {
        const intervalMs = Math.max(
          50,
          typeof node.config.intervalMs === 'number' && Number.isFinite(node.config.intervalMs)
            ? node.config.intervalMs
            : 1000,
        );
        const maxTicks =
          typeof node.config.maxTicks === 'number' && Number.isFinite(node.config.maxTicks)
            ? Math.max(0, Math.round(node.config.maxTicks))
            : 0;
        const nextCount = iv.count + 1;
        const keepRunning = maxTicks === 0 || nextCount < maxTicks;
        if (nextIntervals === null) nextIntervals = { ...state.intervals };
        nextIntervals[node.id] = {
          running: keepRunning,
          count: nextCount,
          nextTickMs: nowMs + intervalMs,
        };
        intervalSeeds.push({ nodeId: node.id, portId: '__tick__' });
      }
    }
  }

  if (due.length === 0 && intervalSeeds.length === 0) {
    if (freshPulses.length === state.pulses.length) {
      return { state, motionCommands: [], navigationCommands: [], handled: false };
    }
    return {
      state: { ...state, pulses: freshPulses },
      motionCommands: [],
      navigationCommands: [],
      handled: false,
    };
  }

  if (graph === undefined) {
    return {
      state: { ...state, pendingDelays: [], pulses: freshPulses },
      motionCommands: [],
      navigationCommands: [],
      handled: false,
    };
  }

  const baseState: EcoFlowRuntimeState = {
    ...state,
    intervals: nextIntervals ?? state.intervals,
    pendingDelays: remaining,
    pulses: freshPulses,
  };

  const seeds: SignalWaveItem[] = [...intervalSeeds];
  for (const d of due) {
    const srcNode = graph.nodes.find((n) => n.id === d.nodeId);
    if (srcNode === undefined) continue;
    for (const edge of graph.edges) {
      if (edge.fromNodeId === d.nodeId && edge.fromPort === d.outPort) {
        seeds.push({
          nodeId: edge.toNodeId,
          portId: edge.toPort,
          edgeId: edge.id,
          fromNodeId: d.nodeId,
        });
      }
    }
  }

  if (seeds.length === 0) {
    return { state: baseState, motionCommands: [], navigationCommands: [], handled: true };
  }
  return runSignalWave(doc, baseState, seeds, nowMs);
}

/** Manually fires any node's primary input port (used for quick-testing in EcoFlow). */
export function triggerEcoFlowNodeManually(
  doc: DesignDocument,
  state: EcoFlowRuntimeState,
  nodeId: string,
  portId: string,
  nowMs: number,
  rng?: () => number,
): EcoFlowDispatchResult {
  return runSignalWave(doc, state, [{ nodeId, portId }], nowMs, rng);
}

/**
 * Dispatches an interactive typing/focus/blur/submit event from a DOM input bound to a
 * `text-input` EcoFlow node, updating its runtime value (and optional bound Variable)
 * before running the resulting signal wave.
 */
export function dispatchEcoFlowTextInputEvent(
  doc: DesignDocument,
  state: EcoFlowRuntimeState,
  nodeId: string,
  eventKind: 'change' | 'submit' | 'focus' | 'blur',
  nextText: string | undefined,
  nowMs: number,
): EcoFlowDispatchResult {
  const graph = doc.ecoFlow;
  if (graph === undefined) {
    return { state, motionCommands: [], navigationCommands: [], fetchCommands: [], handled: false };
  }
  const node = graph.nodes.find((n) => n.id === nodeId && n.kind === 'text-input');
  if (node === undefined) {
    return { state, motionCommands: [], navigationCommands: [], fetchCommands: [], handled: false };
  }

  let nextState = state;
  if (nextText !== undefined) {
    const varId =
      typeof node.config.variableId === 'string' && node.config.variableId.length > 0
        ? node.config.variableId
        : undefined;
    const nextVariables = { ...state.variables };
    syncEcoFlowVariableValue(doc, nextVariables, varId, nextText);
    nextState = {
      ...state,
      textInputs: {
        ...state.textInputs,
        [nodeId]: nextText,
      },
      variables: nextVariables,
    };
  }

  const wavePort =
    eventKind === 'submit'
      ? '__input_submit__'
      : eventKind === 'focus'
        ? '__input_focus__'
        : eventKind === 'blur'
          ? '__input_blur__'
          : '__input_change__';
  return runSignalWave(doc, nextState, [{ nodeId, portId: wavePort }], nowMs);
}

/** Executes a queued `EcoFlowFetchCommand` safely with AbortController timeout guard. */
export async function executeEcoFlowFetchCommand(
  cmd: EcoFlowFetchCommand,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{
  readonly status: number;
  readonly ok: boolean;
  readonly response: string;
  readonly error: string;
}> {
  if (!isSafeEcoFlowFetchUrl(cmd.url)) {
    return { status: 0, ok: false, response: '', error: 'Blocked unsafe URL protocol' };
  }
  if (typeof fetchImpl !== 'function') {
    return { status: 0, ok: false, response: '', error: 'Fetch API unavailable' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(200, cmd.timeoutMs));
  try {
    const res = await fetchImpl(cmd.url, {
      method: cmd.method,
      headers: cmd.headers,
      ...(cmd.body === undefined ? {} : { body: cmd.body }),
      signal: controller.signal,
    });
    const responseText = await res.text();
    return {
      status: res.status,
      ok: res.ok,
      response: responseText,
      error: res.ok ? '' : responseText || `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      status: 0,
      ok: false,
      response: '',
      error: err instanceof Error ? err.message : 'Network error',
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Applies the async outcome of an `http-fetch` command back into EcoFlow runtime state & downstream signals. */
export function resolveEcoFlowFetchResult(
  doc: DesignDocument,
  state: EcoFlowRuntimeState,
  nodeId: string,
  outcome: {
    readonly status: number;
    readonly ok: boolean;
    readonly response: string;
    readonly error?: string | undefined;
  },
  nowMs: number,
): EcoFlowDispatchResult {
  const graph = doc.ecoFlow;
  if (graph === undefined || !graph.nodes.some((n) => n.id === nodeId && n.kind === 'http-fetch')) {
    return { state, motionCommands: [], navigationCommands: [], fetchCommands: [], handled: false };
  }
  const nextState: EcoFlowRuntimeState = {
    ...state,
    fetchStates: {
      ...state.fetchStates,
      [nodeId]: {
        isLoading: false,
        status: outcome.status,
        ok: outcome.ok,
        response: outcome.response,
        error: outcome.error ?? (outcome.ok ? '' : `HTTP ${outcome.status}`),
      },
    },
  };
  return runSignalWave(
    doc,
    nextState,
    [{ nodeId, portId: outcome.ok ? '__fetch_success__' : '__fetch_error__' }],
    nowMs,
  );
}

function isSubtreeVisibleInFrame(nodes: NodeMap, frameId: NodeId, targetId: NodeId): boolean {
  let cursor: NodeId | null = targetId;
  let guard = 0;
  while (cursor !== null && guard < 128) {
    const node: SceneNode | undefined = nodes[cursor];
    if (node === undefined) return false;
    if (!node.visible) return false;
    if (cursor === frameId) return true;
    cursor = node.parent;
    guard += 1;
  }
  return false;
}

/**
 * Collects DOM `<input>` / `<textarea>` overlay geometry and styling for all visible
 * `text-input` EcoFlow nodes bound to layers inside `frameId`.
 */
export function collectEcoFlowTextInputOverlays(
  doc: DesignDocument,
  nodes: NodeMap,
  frameId: NodeId,
): readonly EcoFlowTextInputOverlaySpec[] {
  const graph = doc.ecoFlow;
  if (graph === undefined || graph.nodes.length === 0) return [];
  const frameNode = nodes[frameId];
  if (frameNode === undefined) return [];
  const frameWorld = worldMatrix(nodes, frameId);
  const out: EcoFlowTextInputOverlaySpec[] = [];

  const interactiveTargetIds = new Set<NodeId>();
  for (const n of graph.nodes) {
    if (
      (n.kind === 'layer-event' || n.kind === 'text-input') &&
      typeof n.config.targetNodeId === 'string' &&
      n.config.targetNodeId.length > 0
    ) {
      interactiveTargetIds.add(n.config.targetNodeId as NodeId);
    }
  }

  for (const efNode of graph.nodes) {
    if (efNode.kind !== 'text-input') continue;
    const targetId =
      typeof efNode.config.targetNodeId === 'string' && efNode.config.targetNodeId.length > 0
        ? (efNode.config.targetNodeId as NodeId)
        : undefined;
    if (targetId === undefined) continue;
    const targetNode = nodes[targetId];
    if (targetNode === undefined) continue;
    const containing =
      targetId === frameId ? frameId : findContainingArtboardId(nodes, doc.rootId, targetId);
    if (containing !== frameId) continue;
    if (!isSubtreeVisibleInFrame(nodes, frameId, targetId)) continue;

    const targetWorld = worldMatrix(nodes, targetId);
    const x = targetWorld.e - frameWorld.e;
    const y = targetWorld.f - frameWorld.f;
    const width = Math.max(24, targetNode.size.width);
    const height = Math.max(20, targetNode.size.height);

    const rawCfgPlaceholder =
      typeof efNode.config.placeholder === 'string' ? efNode.config.placeholder : '';

    // Inspect descendant TextNodes inside a Frame/Group input box to inherit typography & suppress static placeholders
    const descendantTexts: Extract<SceneNode, { type: 'text' }>[] = [];
    if (targetNode.type === 'text') {
      descendantTexts.push(targetNode);
    } else if ('children' in targetNode && Array.isArray(targetNode.children)) {
      const queue: NodeId[] = [...targetNode.children];
      const visited = new Set<NodeId>([targetNode.id]);
      while (queue.length > 0) {
        const cid = queue.shift()!;
        if (visited.has(cid)) continue;
        visited.add(cid);
        if (interactiveTargetIds.has(cid)) continue;
        const cn = nodes[cid];
        if (cn === undefined) continue;
        if (cn.type === 'text') {
          descendantTexts.push(cn);
        } else if ('children' in cn && Array.isArray(cn.children)) {
          for (const gcid of cn.children) {
            queue.push(gcid);
          }
        }
      }
    }

    const trimmedCfgPh = rawCfgPlaceholder.trim();
    const childText: (SceneNode & { type: 'text' }) | undefined =
      descendantTexts.find(
        (t) => trimmedCfgPh.length > 0 && t.text.trim() === trimmedCfgPh,
      ) ??
      descendantTexts.find((t) => t.visible) ??
      descendantTexts[0];

    const visibleFill =
      targetNode.type === 'text'
        ? undefined
        : targetNode.fills.find((f) => f.opacity > 0.05);
    const solidFill =
      visibleFill !== undefined && visibleFill.type === 'solid' ? visibleFill : undefined;
    const hasOpaqueFill = visibleFill !== undefined;
    const backgroundColor =
      solidFill !== undefined ? solidFill.color : 'transparent';

    const firstStroke = targetNode.strokes[0];
    const borderColor = firstStroke ? firstStroke.color : 'transparent';
    const borderWidth = firstStroke ? Math.max(0, firstStroke.width) : 0;

    const fontFamily = childText?.fontFamily || 'Inter, system-ui, sans-serif';
    const fontSize = childText ? Math.max(10, Math.min(48, childText.fontSize)) : 14;
    const fontWeight = childText ? childText.fontWeight : 400;
    const textColor = childText
      ? childText.color
      : backgroundColor !== 'transparent' &&
          (() => {
            const rgb = parseHexRgb(backgroundColor);
            if (!rgb) return false;
            const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
            return lum > 0.55;
          })()
        ? '#0F172A'
        : '#F8FAFC';

    const rawPaddingLeft =
      targetNode.type === 'frame' && targetNode.padding ? targetNode.padding[3] : 12;
    const rawPaddingRight =
      targetNode.type === 'frame' && targetNode.padding ? targetNode.padding[1] : 12;
    const rawPaddingTop =
      targetNode.type === 'frame' && targetNode.padding ? targetNode.padding[0] : 8;
    const rawPaddingBottom =
      targetNode.type === 'frame' && targetNode.padding ? targetNode.padding[2] : 8;

    const placeholder =
      rawCfgPlaceholder.length > 0 && rawCfgPlaceholder !== 'Type here...'
        ? rawCfgPlaceholder
        : childText && childText.id !== targetNode.id && childText.text.trim().length > 0
          ? childText.text
          : rawCfgPlaceholder || 'Type here...';

    const rawInputType =
      typeof efNode.config.inputType === 'string' ? efNode.config.inputType : 'text';
    const inputType: EcoFlowTextInputOverlaySpec['inputType'] =
      rawInputType === 'password' || rawInputType === 'email' || rawInputType === 'number'
        ? rawInputType
        : 'text';

    const suppressedTextNodeIds = descendantTexts.map((t) => t.id);

    out.push({
      flowNodeId: efNode.id,
      targetNodeId: targetId,
      ...(childText !== undefined ? { placeholderTextNodeId: childText.id } : {}),
      ...(suppressedTextNodeIds.length > 0 ? { suppressedTextNodeIds } : {}),
      bounds: { x, y, width, height },
      placeholder,
      inputType,
      multiline: efNode.config.multiline === true,
      submitOnEnter: efNode.config.submitOnEnter !== false,
      fontFamily,
      fontSize,
      fontWeight,
      textColor,
      backgroundColor,
      hasOpaqueFill,
      borderColor,
      borderWidth,
      cornerRadius: Math.max(0, targetNode.cornerRadius),
      paddingLeft: Math.max(4, rawPaddingLeft),
      paddingRight: Math.max(4, rawPaddingRight),
      paddingTop: Math.max(2, rawPaddingTop),
      paddingBottom: Math.max(2, rawPaddingBottom),
      textAlign: childText?.textAlign ?? 'left',
    });
  }
  return out;
}

/**
 * Finds a non-overlapping canvas coordinate starting from `(desiredX, desiredY)`,
 * using realistic EcoFlow node card bounds (~236×176px) so newly added nodes
 * arrange into tidy vertical columns instead of piling on top of each other.
 */
export function findNonOverlappingNodePosition(
  existingNodes: readonly { readonly x: number; readonly y: number }[],
  desiredX: number,
  desiredY: number,
  step = 196,
): { readonly x: number; readonly y: number } {
  const clearanceX = 248;
  const clearanceY = Math.max(156, Math.min(220, step));
  const hasOverlap = (px: number, py: number): boolean =>
    existingNodes.some(
      (n) => Math.abs(n.x - px) < clearanceX && Math.abs(n.y - py) < clearanceY,
    );

  const baseX = Math.round(desiredX);
  const baseY = Math.round(desiredY);
  if (!hasOverlap(baseX, baseY)) return { x: baseX, y: baseY };

  const rowsPerCol = 6;
  const colStride = 280;
  const rowStride = clearanceY + 12;
  const maxCols = Math.max(12, Math.ceil((existingNodes.length + 4) / rowsPerCol) + 4);

  for (let col = 0; col < maxCols; col += 1) {
    const candX = Math.round(baseX + col * colStride);
    for (let row = 0; row < rowsPerCol; row += 1) {
      const candY = Math.round(baseY + row * rowStride);
      if (!hasOverlap(candX, candY)) {
        return { x: candX, y: candY };
      }
    }
  }

  let maxX = baseX;
  for (const n of existingNodes) {
    if (n.x > maxX) maxX = n.x;
  }
  return { x: Math.round(maxX + colStride), y: baseY };
}
