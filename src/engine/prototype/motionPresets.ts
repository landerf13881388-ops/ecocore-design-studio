import type { DocumentStore } from '../document/store';
import { createId, type NodeId } from '../scene/ids';
import type { DropShadowEffect, PathNode, SceneNode } from '../scene/node';
import { withPathMirrors } from '../scene/node';
import type { NodeMap } from '../scene/scene';
import {
  evaluateCubicBezier,
  evaluateSpringPhysics,
  extractChannelValue,
  lerpColorString,
  type MotionChannelKeyframe,
  type MotionChannelValue,
  type MotionPropertyChannel,
  type MotionSpringConfig,
} from './channelMotion';
import {
  clipDurationMs,
  getMotionClip,
  type MotionTrigger,
} from './motion';
import { evaluateEasing, type PrototypeEasing } from './prototype';

export type MotionPresetId =
  | 'fade-in'
  | 'fade-out'
  | 'slide-up'
  | 'slide-right'
  | 'pop-in'
  | 'bounce'
  | 'spin-360'
  | 'pulse-glow'
  | 'auto-type';

export type MotionPresetCategory = 'entrance' | 'exit' | 'motion' | 'emphasis';

export interface MotionPresetDefinition {
  readonly id: MotionPresetId;
  readonly label: string;
  readonly detail: string;
  readonly category: MotionPresetCategory;
  readonly defaultDurationMs: number;
  readonly channels: readonly string[];
  readonly defaultEasing: PrototypeEasing;
  readonly defaultBezier?: readonly [number, number, number, number];
  readonly defaultSpring?: MotionSpringConfig;
}

/**
 * Customizable per-block effect parameters for built-in EcoMotion presets.
 * Allows customizing Glow color/blur/opacity, slide/bounce travel distance,
 * pop-in scale factor, and spin angle non-destructively per preset clip.
 */
export interface MotionPresetParams {
  /** Accent/glow color hex string for `pulse-glow` (e.g. `#7C3AED`). */
  readonly glowColor?: string | undefined;
  /** Peak blur radius in px for `pulse-glow` (default 28). */
  readonly glowBlur?: number | undefined;
  /** Peak shadow opacity `0..1` for `pulse-glow` (default 0.65). */
  readonly glowOpacity?: number | undefined;
  /** Travel distance in px for `slide-up` / `slide-right` / `bounce`. */
  readonly distance?: number | undefined;
  /** Target/starting scale factor for `pop-in` (e.g. `0.72` or `1.08`). */
  readonly scale?: number | undefined;
  /** Rotation delta in degrees for `spin-360` (default 360). */
  readonly degrees?: number | undefined;
}

/**
 * First-class DaVinci Resolve-style Preset Clip placed directly on a layer's timeline lane.
 * Evaluates non-destructively on top of manual property channels, supports left/right edge
 * trimming and sliding, direct Graph Editor curve sculpting (`bezier` / `spring`), mute,
 * custom per-block parameters (`params`), and 1-click "Bake to Keys" conversion.
 */
export interface MotionPresetBlock {
  readonly id: string;
  readonly nodeId: NodeId;
  readonly presetId: MotionPresetId;
  /** Start timestamp along the clip in milliseconds (>= 0). */
  readonly startMs: number;
  /** End timestamp along the clip in milliseconds (> startMs). */
  readonly endMs: number;
  /** Base easing mode when neither custom `bezier` nor `spring` is specified. */
  readonly easing: PrototypeEasing;
  /** Optional custom cubic-bezier control points `[x1, y1, x2, y2]` sculpted in Graph Editor. */
  readonly bezier?: readonly [number, number, number, number] | undefined;
  /** Optional spring physics parameters sculpted in Graph Editor. */
  readonly spring?: MotionSpringConfig | undefined;
  /** When true, block is bypassed during playback & export without losing its span/curve. */
  readonly muted?: boolean | undefined;
  /** Optional per-block customization parameters (e.g. Glow color/blur/opacity, travel distance). */
  readonly params?: MotionPresetParams | undefined;
}

export const MOTION_PRESET_IDS: readonly MotionPresetId[] = [
  'fade-in',
  'fade-out',
  'slide-up',
  'slide-right',
  'pop-in',
  'bounce',
  'spin-360',
  'pulse-glow',
  'auto-type',
];

const SMOOTH_OUT_BEZIER: readonly [number, number, number, number] = [0.22, 1, 0.36, 1];
const SNAPPY_SPRING_CFG: MotionSpringConfig = { stiffness: 320, damping: 20, mass: 1 };

export const MOTION_PRESETS: readonly MotionPresetDefinition[] = [
  {
    id: 'fade-in',
    label: 'Fade In',
    detail: 'Opacity 0 → 100%',
    category: 'entrance',
    defaultDurationMs: 300,
    channels: ['Opacity'],
    defaultEasing: 'ease-out',
    defaultBezier: SMOOTH_OUT_BEZIER,
  },
  {
    id: 'fade-out',
    label: 'Fade Out',
    detail: 'Opacity 100 → 0%',
    category: 'exit',
    defaultDurationMs: 300,
    channels: ['Opacity'],
    defaultEasing: 'ease-out',
    defaultBezier: SMOOTH_OUT_BEZIER,
  },
  {
    id: 'slide-up',
    label: 'Slide Up',
    detail: 'Lift +40px & fade',
    category: 'entrance',
    defaultDurationMs: 320,
    channels: ['Y', 'Opacity'],
    defaultEasing: 'ease-out',
    defaultBezier: SMOOTH_OUT_BEZIER,
  },
  {
    id: 'slide-right',
    label: 'Slide Right',
    detail: 'Spring X +80px',
    category: 'motion',
    defaultDurationMs: 340,
    channels: ['X'],
    defaultEasing: 'spring',
    defaultSpring: SNAPPY_SPRING_CFG,
  },
  {
    id: 'pop-in',
    label: 'Pop Scale',
    detail: 'Spring scale + fade',
    category: 'entrance',
    defaultDurationMs: 340,
    channels: ['W', 'H', 'Opacity'],
    defaultEasing: 'spring',
    defaultSpring: SNAPPY_SPRING_CFG,
  },
  {
    id: 'bounce',
    label: 'Bounce',
    detail: 'Spring hop on Y',
    category: 'motion',
    defaultDurationMs: 420,
    channels: ['Y'],
    defaultEasing: 'spring',
    defaultSpring: SNAPPY_SPRING_CFG,
  },
  {
    id: 'spin-360',
    label: 'Spin 360°',
    detail: 'Full rotation',
    category: 'motion',
    defaultDurationMs: 480,
    channels: ['Rotate'],
    defaultEasing: 'ease-out',
    defaultBezier: SMOOTH_OUT_BEZIER,
  },
  {
    id: 'pulse-glow',
    label: 'Glow Pulse',
    detail: 'Shadow bloom',
    category: 'emphasis',
    defaultDurationMs: 440,
    channels: ['Shadow'],
    defaultEasing: 'ease-out',
    defaultBezier: SMOOTH_OUT_BEZIER,
  },
  {
    id: 'auto-type',
    label: 'Auto-Type',
    detail: 'Typewriter 0 → 100%',
    category: 'entrance',
    defaultDurationMs: 650,
    channels: ['Type'],
    defaultEasing: 'linear',
  },
];

export function getMotionPreset(presetId: MotionPresetId): MotionPresetDefinition {
  return MOTION_PRESETS.find((p) => p.id === presetId) ?? MOTION_PRESETS[0]!;
}

export function createMotionPresetBlock(args: {
  readonly id?: string;
  readonly nodeId: NodeId;
  readonly presetId: MotionPresetId;
  readonly startMs: number;
  readonly endMs: number;
  readonly easing?: PrototypeEasing;
  readonly bezier?: readonly [number, number, number, number] | undefined;
  readonly spring?: MotionSpringConfig | undefined;
  readonly muted?: boolean | undefined;
}): MotionPresetBlock {
  const def = getMotionPreset(args.presetId);
  const start = Math.max(0, Math.min(9_900, Math.round(args.startMs)));
  const end = Math.max(start + 50, Math.min(10_000, Math.round(args.endMs)));
  const useExplicitCurve =
    args.easing !== undefined || args.bezier !== undefined || args.spring !== undefined;
  const easing = args.easing ?? def.defaultEasing;
  const bezier = useExplicitCurve ? args.bezier : def.defaultBezier;
  const spring = useExplicitCurve ? args.spring : def.defaultSpring;
  return {
    id: args.id ?? createId('pblk'),
    nodeId: args.nodeId,
    presetId: args.presetId,
    startMs: start,
    endMs: end,
    easing,
    ...(bezier !== undefined ? { bezier } : {}),
    ...(spring !== undefined ? { spring } : {}),
    ...(args.muted === true ? { muted: true } : {}),
  };
}

export function presetBlocksDurationMs(
  blocks: readonly MotionPresetBlock[] | undefined,
): number {
  if (blocks === undefined || blocks.length === 0) return 0;
  let maxMs = 0;
  for (const b of blocks) {
    if (b.endMs > maxMs) maxMs = b.endMs;
  }
  return maxMs;
}

export function remapPresetBlocksIds(
  blocks: readonly MotionPresetBlock[] | undefined,
  remap: ReadonlyMap<NodeId, NodeId>,
): readonly MotionPresetBlock[] | undefined {
  if (blocks === undefined) return undefined;
  return blocks.map((b) => ({
    ...b,
    id: createId('pblk'),
    nodeId: remap.get(b.nodeId) ?? b.nodeId,
  }));
}

/** Evaluates a preset block's own normalized curve (`0 -> 1`) at progress `rawT in [0, 1]`. */
export function evaluatePresetBlockCurve(
  block: MotionPresetBlock,
  rawT: number,
  ignoreEasing = false,
): number {
  if (rawT <= 0) return 0;
  if (rawT >= 1) return 1;
  if (ignoreEasing) return rawT;
  const durMs = Math.max(50, block.endMs - block.startMs);
  if (block.spring !== undefined) {
    return evaluateSpringPhysics(block.spring, rawT, Math.max(0.2, durMs / 1000));
  }
  if (block.bezier !== undefined) {
    return evaluateCubicBezier(block.bezier[0], block.bezier[1], block.bezier[2], block.bezier[3], rawT);
  }
  return evaluateEasing(block.easing, rawT);
}

function preservePathNode(node: SceneNode): SceneNode {
  if (node.type !== 'path') return node;
  return withPathMirrors(node as Omit<PathNode, 'points' | 'closed'>);
}

/**
 * Evaluates a single `MotionPresetBlock` non-destructively on top of `node` at `timeMs`.
 * Composes additively with manual `channelTracks` (e.g. a `Fade In` or `Bounce` block stacks
 * cleanly on top of manual `Position X` keyframes without overriding them).
 */
export function evaluatePresetBlockOnNode(
  node: SceneNode,
  block: MotionPresetBlock,
  trigger: MotionTrigger,
  timeMs: number,
  ignoreEasing = false,
): SceneNode {
  if (block.muted === true) return node;
  const start = Math.max(0, block.startMs);
  const end = Math.max(start + 1, block.endMs);
  const dur = end - start;
  const rawT = timeMs <= start ? 0 : timeMs >= end ? 1 : (timeMs - start) / dur;
  const eased =
    rawT <= 0 ? 0 : rawT >= 1 ? 1 : evaluatePresetBlockCurve(block, rawT, ignoreEasing);
  const clampedEased = Math.max(0, Math.min(1, eased));
  const isPressOrHover = trigger === 'press' || trigger === 'hover';
  const restOpacity = node.opacity;

  const p = block.params;

  switch (block.presetId) {
    case 'fade-in': {
      if (isPressOrHover) {
        const target = Math.max(0.55, restOpacity * 0.72);
        const op = restOpacity + (target - restOpacity) * clampedEased;
        return preservePathNode({ ...node, opacity: Math.max(0, Math.min(1, op)) });
      }
      const op = restOpacity * clampedEased;
      return preservePathNode({ ...node, opacity: Math.max(0, Math.min(1, op)) });
    }
    case 'fade-out': {
      const target = isPressOrHover ? 0.5 : 0;
      const op = restOpacity + (target - restOpacity) * clampedEased;
      return preservePathNode({ ...node, opacity: Math.max(0, Math.min(1, op)) });
    }
    case 'slide-up': {
      if (isPressOrHover) {
        const dist = Math.max(1, Math.min(600, p?.distance ?? 10));
        return preservePathNode({
          ...node,
          position: { ...node.position, y: node.position.y - dist * eased },
        });
      }
      const dist = Math.max(1, Math.min(600, p?.distance ?? 40));
      return preservePathNode({
        ...node,
        position: { ...node.position, y: node.position.y + dist * (1 - eased) },
        opacity: Math.max(0, Math.min(1, restOpacity * clampedEased)),
      });
    }
    case 'slide-right': {
      const dist = Math.max(-600, Math.min(600, p?.distance ?? 80));
      return preservePathNode({
        ...node,
        position: { ...node.position, x: node.position.x + dist * eased },
      });
    }
    case 'pop-in': {
      if (trigger === 'press' || trigger === 'hover') {
        const factor = Math.max(0.05, Math.min(3, p?.scale ?? (trigger === 'press' ? 0.92 : 1.08)));
        const scale = Math.max(0.05, 1 + (factor - 1) * eased);
        const nextW = Math.max(1, node.size.width * scale);
        const nextH = Math.max(1, node.size.height * scale);
        return preservePathNode({
          ...node,
          position: {
            x: node.position.x + (node.size.width - nextW) / 2,
            y: node.position.y + (node.size.height - nextH) / 2,
          },
          size: { width: nextW, height: nextH },
        });
      }
      const startScale = Math.max(0.05, Math.min(3, p?.scale ?? 0.72));
      const scale = Math.max(0.05, startScale + (1 - startScale) * eased);
      const nextW = Math.max(1, node.size.width * scale);
      const nextH = Math.max(1, node.size.height * scale);
      return preservePathNode({
        ...node,
        position: {
          x: node.position.x + (node.size.width - nextW) / 2,
          y: node.position.y + (node.size.height - nextH) / 2,
        },
        size: { width: nextW, height: nextH },
        opacity: Math.max(0, Math.min(1, restOpacity * clampedEased)),
      });
    }
    case 'bounce': {
      if (rawT <= 0 || rawT >= 1) return node;
      const dist = Math.max(1, Math.min(400, p?.distance ?? 36));
      let dy: number;
      if (rawT <= 0.5) {
        const upT = rawT * 2;
        const upEased = ignoreEasing
          ? upT
          : evaluateCubicBezier(0.22, 1, 0.36, 1, upT);
        dy = -dist * upEased;
      } else {
        const downT = (rawT - 0.5) * 2;
        const downEased = evaluatePresetBlockCurve(block, downT, ignoreEasing);
        dy = -dist * (1 - downEased);
      }
      return preservePathNode({
        ...node,
        position: { ...node.position, y: node.position.y + dy },
      });
    }
    case 'spin-360': {
      const deg = Math.max(-1440, Math.min(1440, p?.degrees ?? 360));
      return preservePathNode({
        ...node,
        rotation: node.rotation + deg * eased,
      });
    }
    case 'pulse-glow': {
      if (timeMs < start || timeMs > end) return node;
      const glowColor =
        typeof p?.glowColor === 'string' && p.glowColor.trim().length > 0
          ? p.glowColor.trim()
          : (node.effects?.dropShadow?.color ?? '#7C3AED');
      const glowBlur = Math.max(0, Math.min(120, p?.glowBlur ?? 28));
      const glowOpacity = Math.max(0.05, Math.min(1, p?.glowOpacity ?? 0.65));
      const intensity =
        rawT <= 0.5
          ? Math.max(0, Math.min(1, evaluatePresetBlockCurve(block, rawT * 2, ignoreEasing)))
          : Math.max(
              0,
              Math.min(1, 1 - evaluatePresetBlockCurve(block, (rawT - 0.5) * 2, ignoreEasing)),
            );
      const baseShadow: DropShadowEffect = node.effects?.dropShadow ?? {
        color: glowColor,
        opacity: 0.1,
        x: 0,
        y: 4,
        blur: 6,
        visible: true,
      };
      const peakShadow: DropShadowEffect = {
        color: glowColor,
        opacity: glowOpacity,
        x: 0,
        y: 8,
        blur: glowBlur,
        visible: true,
      };
      const baseOp = baseShadow.visible ? baseShadow.opacity : 0;
      const nextOp = Math.max(0, Math.min(1, baseOp + (peakShadow.opacity - baseOp) * intensity));
      const nextShadow: DropShadowEffect = {
        color: lerpColorString(baseShadow.color, peakShadow.color, intensity),
        opacity: nextOp,
        x: baseShadow.x + (peakShadow.x - baseShadow.x) * intensity,
        y: baseShadow.y + (peakShadow.y - baseShadow.y) * intensity,
        blur: Math.max(0, baseShadow.blur + (peakShadow.blur - baseShadow.blur) * intensity),
        visible: nextOp > 0.002,
      };
      return preservePathNode({
        ...node,
        effects: {
          ...(node.effects ?? {}),
          dropShadow: nextShadow,
        },
      });
    }
    case 'auto-type': {
      if (node.type !== 'text') return node;
      if (clampedEased >= 0.999) return node;
      const chars = Array.from(node.text);
      const count = Math.round(chars.length * clampedEased);
      return { ...node, text: chars.slice(0, count).join('') };
    }
  }
}

/** Evaluates all active `MotionPresetBlock`s in chronological order onto `sceneNodes`. */
export function evaluatePresetBlocksAtTime(
  sceneNodes: NodeMap,
  blocks: readonly MotionPresetBlock[] | undefined,
  trigger: MotionTrigger,
  timeMs: number,
  ignoreEasing = false,
): NodeMap {
  if (blocks === undefined || blocks.length === 0) return sceneNodes;
  const active = blocks.filter((b) => b.muted !== true && sceneNodes[b.nodeId] !== undefined);
  if (active.length === 0) return sceneNodes;
  const sorted = [...active].sort((a, b) => a.startMs - b.startMs);
  const out: Record<NodeId, SceneNode> = { ...sceneNodes };
  for (const block of sorted) {
    const current = out[block.nodeId];
    if (current === undefined) continue;
    out[block.nodeId] = evaluatePresetBlockOnNode(current, block, trigger, timeMs, ignoreEasing);
  }
  return out;
}

export function snapPresetDropMs(rawMs: number, stepMs = 10): number {
  const safeStep = Math.max(1, stepMs);
  const clamped = Math.max(0, Math.min(10_000, rawMs));
  return Math.max(0, Math.min(10_000, Math.round(clamped / safeStep) * safeStep));
}

export interface ResolvedPresetSpan {
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly extendedClipDurationMs: number | null;
}

/**
 * Computes the start, end, and span duration for applying a motion preset:
 * - `'click'`: fills the clip from `0ms` to `clipDurationMs` (classic 1-click behavior).
 * - `'drop'`: places the preset at `startMs` with its natural duration, and requests an
 *   automatic clip duration extension if `endMs` exceeds the current clip length.
 */
export function resolvePresetSpan(
  presetId: MotionPresetId,
  startMs: number,
  currentClipDurationMs: number,
  mode: 'click' | 'drop',
): ResolvedPresetSpan {
  const preset = getMotionPreset(presetId);
  const safeClipDur = Math.max(150, Math.round(currentClipDurationMs));
  if (mode === 'click') {
    return {
      startMs: 0,
      endMs: safeClipDur,
      durationMs: safeClipDur,
      extendedClipDurationMs: null,
    };
  }
  const safeStart = Math.max(0, Math.min(9_500, Math.round(startMs)));
  const span = Math.max(150, Math.min(2_000, preset.defaultDurationMs));
  const endMs = Math.min(10_000, safeStart + span);
  const extendedClipDurationMs = endMs > safeClipDur ? endMs : null;
  return {
    startMs: safeStart,
    endMs,
    durationMs: Math.max(150, endMs - safeStart),
    extendedClipDurationMs,
  };
}

export interface PresetKeyframeSpec {
  readonly channel: MotionPropertyChannel;
  readonly timeMs: number;
  readonly value: MotionChannelValue;
  readonly seedBaseValue?: MotionChannelValue;
  readonly easing?: MotionChannelKeyframe['easing'];
  readonly bezier?: MotionChannelKeyframe['bezier'];
  readonly spring?: MotionChannelKeyframe['spring'];
}

/**
 * Pure keyframe generator for every built-in EcoMotion preset at any timeline offset.
 * Supports optional custom curve overrides (`easing` / `bezier` / `spring`) so
 * "Bake to Keys" and CSS/Lottie export preserve exact Graph Editor sculpting!
 */
export function buildMotionPresetKeyframes(args: {
  readonly presetId: MotionPresetId;
  readonly baseNode: SceneNode;
  readonly trigger: MotionTrigger;
  readonly startMs: number;
  readonly durationMs: number;
  readonly params?: MotionPresetParams | undefined;
  readonly curveOverride?: {
    readonly easing?: MotionChannelKeyframe['easing'];
    readonly bezier?: MotionChannelKeyframe['bezier'];
    readonly spring?: MotionChannelKeyframe['spring'];
  };
}): readonly PresetKeyframeSpec[] {
  const { presetId, baseNode, trigger, curveOverride, params } = args;
  const start = Math.max(0, Math.round(args.startMs));
  const dur = Math.max(50, Math.round(args.durationMs));
  const end = start + dur;
  const mid = start + Math.round(dur * 0.5);

  const smoothOut = { easing: 'ease-out' as const, bezier: SMOOTH_OUT_BEZIER };
  const snappySpring = { easing: 'spring' as const, spring: SNAPPY_SPRING_CFG };

  const resolveCurve = (fallback: {
    readonly easing?: MotionChannelKeyframe['easing'];
    readonly bezier?: MotionChannelKeyframe['bezier'];
    readonly spring?: MotionChannelKeyframe['spring'];
  }) => {
    if (curveOverride === undefined) return fallback;
    return {
      ...(curveOverride.easing !== undefined ? { easing: curveOverride.easing } : {}),
      ...(curveOverride.bezier !== undefined ? { bezier: curveOverride.bezier } : {}),
      ...(curveOverride.spring !== undefined ? { spring: curveOverride.spring } : {}),
    };
  };

  const primarySmooth = resolveCurve(smoothOut);
  const primarySpring = resolveCurve(snappySpring);

  const isPressOrHover = trigger === 'press' || trigger === 'hover';
  const restOpacity = baseNode.opacity > 0.05 ? baseNode.opacity : 1;

  const out: PresetKeyframeSpec[] = [];
  const push = (
    channel: MotionPropertyChannel,
    timeMs: number,
    value: MotionChannelValue,
    options?: {
      readonly easing?: MotionChannelKeyframe['easing'];
      readonly bezier?: MotionChannelKeyframe['bezier'];
      readonly spring?: MotionChannelKeyframe['spring'];
      readonly seedBaseValue?: MotionChannelValue;
    },
  ) => {
    const fallbackSeed = extractChannelValue(baseNode, channel);
    const seed = options?.seedBaseValue !== undefined ? options.seedBaseValue : fallbackSeed;
    out.push({
      channel,
      timeMs,
      value,
      ...(seed !== null ? { seedBaseValue: seed } : {}),
      ...(options?.easing !== undefined ? { easing: options.easing } : {}),
      ...(options?.bezier !== undefined ? { bezier: options.bezier } : {}),
      ...(options?.spring !== undefined ? { spring: options.spring } : {}),
    });
  };

  switch (presetId) {
    case 'fade-in':
      if (isPressOrHover) {
        push('opacity', start, restOpacity);
        push('opacity', end, Math.max(0.55, restOpacity * 0.72), primarySmooth);
      } else {
        const entranceSeed = start > 0 ? 0 : restOpacity;
        push('opacity', start, 0, { seedBaseValue: entranceSeed });
        push('opacity', end, restOpacity, { ...primarySmooth, seedBaseValue: entranceSeed });
      }
      break;
    case 'fade-out':
      push('opacity', start, restOpacity);
      push('opacity', end, isPressOrHover ? 0.5 : 0, primarySmooth);
      break;
    case 'slide-up':
      if (isPressOrHover) {
        const dist = Math.max(1, Math.min(600, params?.distance ?? 10));
        push('y', start, baseNode.position.y);
        push('y', end, baseNode.position.y - dist, primarySmooth);
      } else {
        const dist = Math.max(1, Math.min(600, params?.distance ?? 40));
        const startY = baseNode.position.y + dist;
        const ySeed = start > 0 ? startY : baseNode.position.y;
        const opSeed = start > 0 ? 0 : restOpacity;
        push('y', start, startY, { seedBaseValue: ySeed });
        push('y', end, baseNode.position.y, { ...primarySmooth, seedBaseValue: ySeed });
        push('opacity', start, 0, { seedBaseValue: opSeed });
        push('opacity', end, restOpacity, { ...primarySmooth, seedBaseValue: opSeed });
      }
      break;
    case 'slide-right': {
      const dist = Math.max(-600, Math.min(600, params?.distance ?? 80));
      push('x', start, baseNode.position.x);
      push('x', end, baseNode.position.x + dist, primarySpring);
      break;
    }
    case 'pop-in':
      if (trigger === 'press') {
        const factor = Math.max(0.05, Math.min(3, params?.scale ?? 0.92));
        const wTarget = Math.max(4, Math.round(baseNode.size.width * factor));
        const hTarget = Math.max(4, Math.round(baseNode.size.height * factor));
        push('width', start, baseNode.size.width);
        push('width', end, wTarget, primarySpring);
        push('height', start, baseNode.size.height);
        push('height', end, hTarget, primarySpring);
        push('x', start, baseNode.position.x);
        push('x', end, baseNode.position.x + (baseNode.size.width - wTarget) / 2, primarySpring);
        push('y', start, baseNode.position.y);
        push('y', end, baseNode.position.y + (baseNode.size.height - hTarget) / 2, primarySpring);
      } else if (trigger === 'hover') {
        const factor = Math.max(0.05, Math.min(3, params?.scale ?? 1.08));
        const wTarget = Math.max(4, Math.round(baseNode.size.width * factor));
        const hTarget = Math.max(4, Math.round(baseNode.size.height * factor));
        push('width', start, baseNode.size.width);
        push('width', end, wTarget, primarySpring);
        push('height', start, baseNode.size.height);
        push('height', end, hTarget, primarySpring);
        push('x', start, baseNode.position.x);
        push('x', end, baseNode.position.x + (baseNode.size.width - wTarget) / 2, primarySpring);
        push('y', start, baseNode.position.y);
        push('y', end, baseNode.position.y + (baseNode.size.height - hTarget) / 2, primarySpring);
      } else {
        const factor = Math.max(0.05, Math.min(3, params?.scale ?? 0.72));
        const startW = Math.max(4, Math.round(baseNode.size.width * factor));
        const startH = Math.max(4, Math.round(baseNode.size.height * factor));
        const wSeed = start > 0 ? startW : baseNode.size.width;
        const hSeed = start > 0 ? startH : baseNode.size.height;
        const opSeed = start > 0 ? 0 : restOpacity;
        push('width', start, startW, { seedBaseValue: wSeed });
        push('width', end, baseNode.size.width, { ...primarySpring, seedBaseValue: wSeed });
        push('height', start, startH, { seedBaseValue: hSeed });
        push('height', end, baseNode.size.height, { ...primarySpring, seedBaseValue: hSeed });
        push('opacity', start, 0, { seedBaseValue: opSeed });
        push('opacity', end, restOpacity, { ...primarySmooth, seedBaseValue: opSeed });
      }
      break;
    case 'bounce': {
      const dist = Math.max(1, Math.min(400, params?.distance ?? 36));
      push('y', start, baseNode.position.y);
      push('y', mid, baseNode.position.y - dist, smoothOut);
      push('y', end, baseNode.position.y, primarySpring);
      break;
    }
    case 'spin-360': {
      const deg = Math.max(-1440, Math.min(1440, params?.degrees ?? 360));
      push('rotation', start, baseNode.rotation);
      push('rotation', end, baseNode.rotation + deg, primarySmooth);
      break;
    }
    case 'pulse-glow': {
      const glowColor =
        typeof params?.glowColor === 'string' && params.glowColor.trim().length > 0
          ? params.glowColor.trim()
          : (baseNode.effects?.dropShadow?.color ?? '#7C3AED');
      const glowBlur = Math.max(0, Math.min(120, params?.glowBlur ?? 28));
      const glowOpacity = Math.max(0.05, Math.min(1, params?.glowOpacity ?? 0.65));
      const restShadow: DropShadowEffect = baseNode.effects?.dropShadow ?? {
        color: glowColor,
        opacity: 0.1,
        x: 0,
        y: 4,
        blur: 6,
        visible: true,
      };
      push('shadow', start, restShadow);
      push(
        'shadow',
        mid,
        { color: glowColor, opacity: glowOpacity, x: 0, y: 8, blur: glowBlur, visible: true },
        primarySmooth,
      );
      push('shadow', end, restShadow, primarySmooth);
      break;
    }
    case 'auto-type': {
      if (baseNode.type === 'text') {
        const seedVal = start > 0 ? 0 : 100;
        const linearCurve = resolveCurve({ easing: 'linear' });
        push('textReveal', start, 0, { seedBaseValue: seedVal });
        push('textReveal', end, 100, { ...linearCurve, seedBaseValue: seedVal });
      }
      break;
    }
  }

  return out;
}

/** Converts a `MotionPresetBlock` into editable channel keyframe specs preserving its exact curve & params. */
export function buildPresetBlockKeyframes(
  block: MotionPresetBlock,
  baseNode: SceneNode,
  trigger: MotionTrigger,
): readonly PresetKeyframeSpec[] {
  return buildMotionPresetKeyframes({
    presetId: block.presetId,
    baseNode,
    trigger,
    startMs: block.startMs,
    durationMs: Math.max(50, block.endMs - block.startMs),
    ...(block.params !== undefined ? { params: block.params } : {}),
    curveOverride: {
      easing: block.easing,
      ...(block.bezier !== undefined ? { bezier: block.bezier } : {}),
      ...(block.spring !== undefined ? { spring: block.spring } : {}),
    },
  });
}

export interface ApplyMotionPresetResult {
  readonly applied: boolean;
  readonly blockId?: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly extendedClipDurationMs: number | null;
  readonly keyframeCount: number;
}

/**
 * Places a first-class DaVinci Resolve-style `MotionPresetBlock` onto a layer's timeline
 * inside a single atomic Undo transaction. Supports both 1-click full-clip application
 * (`mode: 'click'`) and drag-and-drop placement (`mode: 'drop'`) at any timeline offset.
 */
export function applyPresetBlockToStore(
  store: DocumentStore,
  params: {
    readonly targetNodeId: NodeId;
    readonly layerNodeId: NodeId;
    readonly clipId: string | undefined;
    readonly track: 'forward' | 'reverse';
    readonly presetId: MotionPresetId;
    readonly startMs?: number;
    readonly mode?: 'click' | 'drop';
  },
): ApplyMotionPresetResult {
  const doc = store.document;
  const targetNode = doc.nodes[params.targetNodeId];
  const baseNode = doc.nodes[params.layerNodeId];
  const timeline = targetNode?.motion;
  if (targetNode === undefined || baseNode === undefined || timeline === undefined) {
    return {
      applied: false,
      startMs: 0,
      endMs: 0,
      durationMs: 0,
      extendedClipDurationMs: null,
      keyframeCount: 0,
    };
  }
  const activeClip = getMotionClip(timeline, params.clipId);
  if (activeClip === undefined) {
    return {
      applied: false,
      startMs: 0,
      endMs: 0,
      durationMs: 0,
      extendedClipDurationMs: null,
      keyframeCount: 0,
    };
  }

  const currentClipDur = clipDurationMs(activeClip, params.track);
  const mode = params.mode ?? 'click';
  const span = resolvePresetSpan(
    params.presetId,
    params.startMs ?? 0,
    currentClipDur,
    mode,
  );
  const block = createMotionPresetBlock({
    nodeId: params.layerNodeId,
    presetId: params.presetId,
    startMs: span.startMs,
    endMs: span.endMs,
  });

  const presetDef = getMotionPreset(params.presetId);
  store.transact(`Add ${presetDef.label} Preset`, () => {
    if (params.track === 'forward' && span.extendedClipDurationMs !== null) {
      store.updateMotionSettings(
        params.targetNodeId,
        { durationMs: span.extendedClipDurationMs, scaleKeyframes: false },
        activeClip.id,
      );
    }
    store.upsertMotionPresetBlock(
      params.targetNodeId,
      block,
      activeClip.id,
      params.track,
      params.track === 'reverse'
        ? { extendClipDuration: span.extendedClipDurationMs !== null }
        : undefined,
    );
  });

  return {
    applied: true,
    blockId: block.id,
    startMs: block.startMs,
    endMs: block.endMs,
    durationMs: block.endMs - block.startMs,
    extendedClipDurationMs: span.extendedClipDurationMs,
    keyframeCount: 1,
  };
}

export interface ApplyMotionPresetBatchResult {
  readonly applied: boolean;
  readonly count: number;
  readonly blockIds: readonly string[];
  readonly maxEndMs: number;
  readonly extendedClipDurationMs: number | null;
}

/**
 * Applies a `MotionPresetBlock` to every selected layer in a single atomic Undo transaction,
 * optionally staggering each layer's start offset (`staggerMs`) and auto-extending clip duration.
 */
export function applyPresetBlockToSelection(
  store: DocumentStore,
  params: {
    readonly targetNodeId: NodeId;
    readonly layerNodeIds: readonly NodeId[];
    readonly clipId: string | undefined;
    readonly track: 'forward' | 'reverse';
    readonly presetId: MotionPresetId;
    readonly startMs?: number;
    readonly staggerMs?: number;
  },
): ApplyMotionPresetBatchResult {
  const doc = store.document;
  const targetNode = doc.nodes[params.targetNodeId];
  const timeline = targetNode?.motion;
  if (targetNode === undefined || timeline === undefined) {
    return { applied: false, count: 0, blockIds: [], maxEndMs: 0, extendedClipDurationMs: null };
  }
  const activeClip = getMotionClip(timeline, params.clipId);
  if (activeClip === undefined) {
    return { applied: false, count: 0, blockIds: [], maxEndMs: 0, extendedClipDurationMs: null };
  }

  const uniqueLayerIds: NodeId[] = [];
  const seen = new Set<NodeId>();
  for (const id of params.layerNodeIds) {
    if (seen.has(id) || doc.nodes[id] === undefined) continue;
    seen.add(id);
    uniqueLayerIds.push(id);
  }
  if (uniqueLayerIds.length === 0) {
    return { applied: false, count: 0, blockIds: [], maxEndMs: 0, extendedClipDurationMs: null };
  }

  const baseStart = Math.max(0, Math.round(params.startMs ?? 0));
  const stagger = Math.max(0, Math.round(params.staggerMs ?? 0));
  const currentClipDur = clipDurationMs(activeClip, params.track);
  const presetDef = getMotionPreset(params.presetId);

  const plannedBlocks: MotionPresetBlock[] = [];
  let maxEndMs = 0;
  for (let i = 0; i < uniqueLayerIds.length; i += 1) {
    const layerId = uniqueLayerIds[i]!;
    const offsetStart = baseStart + i * stagger;
    const mode: 'click' | 'drop' = stagger > 0 || baseStart > 0 ? 'drop' : 'click';
    const span = resolvePresetSpan(params.presetId, offsetStart, currentClipDur, mode);
    const block = createMotionPresetBlock({
      nodeId: layerId,
      presetId: params.presetId,
      startMs: span.startMs,
      endMs: span.endMs,
    });
    plannedBlocks.push(block);
    if (block.endMs > maxEndMs) maxEndMs = block.endMs;
  }

  const extendedClipDurationMs = maxEndMs > currentClipDur ? maxEndMs : null;
  const txLabel =
    uniqueLayerIds.length > 1
      ? `Add ${presetDef.label} Preset (${uniqueLayerIds.length} layers)`
      : `Add ${presetDef.label} Preset`;

  store.transact(txLabel, () => {
    if (extendedClipDurationMs !== null) {
      store.updateMotionSettings(
        params.targetNodeId,
        { durationMs: extendedClipDurationMs, scaleKeyframes: false },
        activeClip.id,
      );
    }
    for (const block of plannedBlocks) {
      store.upsertMotionPresetBlock(params.targetNodeId, block, activeClip.id, params.track);
    }
  });

  return {
    applied: true,
    count: plannedBlocks.length,
    blockIds: plannedBlocks.map((b) => b.id),
    maxEndMs,
    extendedClipDurationMs,
  };
}

/**
 * Legacy direct-keyframe preset applicator (preserved for baked keyframe workflows & tests).
 */
export function applyMotionPresetToStore(
  store: DocumentStore,
  params: {
    readonly targetNodeId: NodeId;
    readonly layerNodeId: NodeId;
    readonly clipId: string | undefined;
    readonly track: 'forward' | 'reverse';
    readonly presetId: MotionPresetId;
    readonly startMs?: number;
    readonly mode?: 'click' | 'drop';
  },
): ApplyMotionPresetResult {
  const doc = store.document;
  const targetNode = doc.nodes[params.targetNodeId];
  const baseNode = doc.nodes[params.layerNodeId];
  const timeline = targetNode?.motion;
  if (targetNode === undefined || baseNode === undefined || timeline === undefined) {
    return {
      applied: false,
      startMs: 0,
      endMs: 0,
      durationMs: 0,
      extendedClipDurationMs: null,
      keyframeCount: 0,
    };
  }
  const activeClip = getMotionClip(timeline, params.clipId);
  if (activeClip === undefined) {
    return {
      applied: false,
      startMs: 0,
      endMs: 0,
      durationMs: 0,
      extendedClipDurationMs: null,
      keyframeCount: 0,
    };
  }

  const currentClipDur = clipDurationMs(activeClip, params.track);
  const mode = params.mode ?? 'click';
  const span = resolvePresetSpan(
    params.presetId,
    params.startMs ?? 0,
    currentClipDur,
    mode,
  );
  const specs = buildMotionPresetKeyframes({
    presetId: params.presetId,
    baseNode,
    trigger: activeClip.trigger,
    startMs: span.startMs,
    durationMs: span.durationMs,
  });

  const presetDef = getMotionPreset(params.presetId);
  store.transact(`Apply ${presetDef.label} Preset`, () => {
    if (span.extendedClipDurationMs !== null) {
      store.updateMotionSettings(
        params.targetNodeId,
        { durationMs: span.extendedClipDurationMs, scaleKeyframes: false },
        activeClip.id,
      );
    }
    for (const spec of specs) {
      store.upsertMotionChannelKeyframe(
        params.targetNodeId,
        {
          targetNodeId: params.layerNodeId,
          channel: spec.channel,
          timeMs: spec.timeMs,
          value: spec.value,
          ...(spec.seedBaseValue !== undefined ? { seedBaseValue: spec.seedBaseValue } : {}),
          ...(spec.easing !== undefined ? { easing: spec.easing } : {}),
          ...(spec.bezier !== undefined ? { bezier: spec.bezier } : {}),
          ...(spec.spring !== undefined ? { spring: spec.spring } : {}),
        },
        activeClip.id,
        params.track,
      );
    }
  });

  return {
    applied: true,
    startMs: span.startMs,
    endMs: span.endMs,
    durationMs: span.durationMs,
    extendedClipDurationMs: span.extendedClipDurationMs,
    keyframeCount: specs.length,
  };
}
