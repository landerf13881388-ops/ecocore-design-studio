import type { NodeId } from '../scene/ids';
import type { GradientPaint, SceneNode } from '../scene/node';
import { linearAngleDeg, sortedGradientStops, stopCss } from '../scene/paint';
import type { NodeMap } from '../scene/scene';
import type { MotionClip, MotionLayerBar } from './motion';
import { clipDurationMs, motionDurationMs } from './motion';
import type { MotionChannelKeyframe, MotionChannelTrack } from './channelMotion';
import {
  channelTracksDurationMs,
  defaultBezierForEasing,
  evaluateSpringPhysics,
  extractChannelValue,
  isGradientPaintValue,
  sampleChannelTrackAtTime,
  sortChannelKeyframes,
} from './channelMotion';
import { buildPresetBlockKeyframes, presetBlocksDurationMs } from './motionPresets';

const DEFAULT_SPRING = { stiffness: 300, damping: 24, mass: 1 } as const;

function slugifyName(name: string, fallback: string): string {
  const clean = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean.length > 0 ? clean : fallback;
}

function buildCssSpringLinear(
  spring: { readonly stiffness: number; readonly damping: number; readonly mass: number },
  durationMs: number,
  samples = 24,
): string {
  const pts: string[] = [];
  const dur = Math.max(100, durationMs);
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const raw = i === 0 ? 0 : i === samples ? 1 : evaluateSpringPhysics(spring, t, dur / 1000);
    const val = Math.round(raw * 1000) / 1000;
    pts.push(String(val));
  }
  return `linear(${pts.join(', ')})`;
}

function formatCssTimingFunction(
  kf: MotionChannelKeyframe | undefined,
  durationMs = 400,
): string {
  if (kf === undefined) return 'ease-out';
  if (kf.bezier !== undefined) {
    const [x1, y1, x2, y2] = kf.bezier;
    return `cubic-bezier(${x1.toFixed(3)}, ${y1.toFixed(3)}, ${x2.toFixed(3)}, ${y2.toFixed(3)})`;
  }
  if (kf.spring !== undefined) {
    return buildCssSpringLinear(kf.spring, durationMs);
  }
  switch (kf.easing) {
    case 'linear':
      return 'linear';
    case 'ease-in':
      return 'ease-in';
    case 'ease-out':
      return 'ease-out';
    case 'ease-in-out':
      return 'ease-in-out';
    case 'spring':
      return buildCssSpringLinear(DEFAULT_SPRING, durationMs);
  }
}

function formatCssGradient(paint: GradientPaint): string {
  const stops = sortedGradientStops(paint.stops)
    .map((s) => `${stopCss(s)} ${Math.round(s.position * 1000) / 10}%`)
    .join(', ');
  if (paint.gradient.type === 'radial') {
    const cx = Math.round(paint.gradient.center.x * 1000) / 10;
    const cy = Math.round(paint.gradient.center.y * 1000) / 10;
    return `radial-gradient(circle at ${cx}% ${cy}%, ${stops})`;
  }
  const rawDeg = linearAngleDeg(paint.gradient, { width: 100, height: 100 }) + 90;
  const deg = Math.round((((rawDeg % 360) + 360) % 360) * 10) / 10;
  return `linear-gradient(${deg}deg, ${stops})`;
}

function collectClipDurationMs(clip: MotionClip, track: 'forward' | 'reverse' = 'forward'): number {
  if (track === 'reverse') {
    return Math.max(
      100,
      clip.reverseDurationMs ?? 0,
      clipDurationMs(clip, 'reverse'),
      channelTracksDurationMs(clip.reverseChannelTracks),
      presetBlocksDurationMs(clip.reversePresetBlocks),
      motionDurationMs(clip.reverseKeyframes ?? []),
    );
  }
  return Math.max(
    100,
    clip.durationMs ?? 0,
    clipDurationMs(clip, 'forward'),
    channelTracksDurationMs(clip.channelTracks),
    presetBlocksDurationMs(clip.presetBlocks),
    motionDurationMs(clip.keyframes),
  );
}

/**
 * Combines explicit `channelTracks` with compiled tracks derived from unmuted `presetBlocks`
 * so CSS `@keyframes` and Lottie v5.7 exports faithfully reproduce DaVinci Preset Clips.
 */
function resolveExportChannelTracks(
  nodes: NodeMap,
  clip: MotionClip,
  track: 'forward' | 'reverse' = 'forward',
): readonly MotionChannelTrack[] {
  const rawTracks = track === 'reverse' ? clip.reverseChannelTracks : clip.channelTracks;
  const rawBlocks = track === 'reverse' ? clip.reversePresetBlocks : clip.presetBlocks;
  const baseTracks = (rawTracks ?? []).filter(
    (tr) => tr.muted !== true && tr.keyframes.length > 0,
  );
  const blocks = (rawBlocks ?? []).filter((b) => b.muted !== true);
  if (blocks.length === 0) return baseTracks;

  const merged: MotionChannelTrack[] = [...baseTracks];
  for (const blk of blocks) {
    const baseNode = nodes[blk.nodeId];
    if (baseNode === undefined) continue;
    const specs = buildPresetBlockKeyframes(blk, baseNode, clip.trigger);
    const byChannel = new Map<string, MotionChannelKeyframe[]>();
    for (const s of specs) {
      const list = byChannel.get(s.channel) ?? [];
      if (s.timeMs > 0 && s.seedBaseValue !== undefined && list.length === 0) {
        list.push({
          id: `${blk.id}-${s.channel}-seed`,
          timeMs: 0,
          value: s.seedBaseValue,
          easing: 'linear',
        });
      }
      list.push({
        id: `${blk.id}-${s.channel}-${s.timeMs}`,
        timeMs: s.timeMs,
        value: s.value,
        easing: s.easing ?? blk.easing,
        ...(s.bezier !== undefined ? { bezier: s.bezier } : {}),
        ...(s.spring !== undefined ? { spring: s.spring } : {}),
      });
      byChannel.set(s.channel, list);
    }
    for (const [channel, kfs] of byChannel.entries()) {
      const existingIdx = merged.findIndex(
        (t) => t.nodeId === blk.nodeId && t.channel === channel,
      );
      if (existingIdx < 0) {
        merged.push({
          id: `pblk-exp-${blk.id}-${channel}`,
          nodeId: blk.nodeId,
          channel: channel as MotionChannelTrack['channel'],
          keyframes: sortChannelKeyframes(kfs),
        });
      }
    }
  }
  return merged;
}

function groupClipTracksByNode(
  nodes: NodeMap,
  clip: MotionClip,
  track: 'forward' | 'reverse',
): Map<NodeId, MotionChannelTrack[]> {
  const tracks = resolveExportChannelTracks(nodes, clip, track);
  const byNode = new Map<NodeId, MotionChannelTrack[]>();
  for (const tr of tracks) {
    if (tr.muted === true || tr.keyframes.length === 0) continue;
    const list = byNode.get(tr.nodeId) ?? [];
    list.push(tr);
    byNode.set(tr.nodeId, list);
  }

  const snapshotKfs = track === 'reverse' ? (clip.reverseKeyframes ?? []) : clip.keyframes;
  if (byNode.size === 0 && snapshotKfs.length >= 2) {
    const first = snapshotKfs[0]!;
    for (const [id, firstNode] of Object.entries(first.nodes)) {
      const synthetic: MotionChannelTrack[] = [];
      for (const ch of ['x', 'y', 'width', 'height', 'rotation', 'opacity', 'fill', 'stroke', 'strokeWidth', 'cornerRadius'] as const) {
        if (ch === 'cornerRadius' && (firstNode.type === 'ellipse' || firstNode.type === 'path')) continue;
        const kfs: MotionChannelKeyframe[] = [];
        let changed = false;
        const v0 = extractChannelValue(firstNode, ch);
        for (const kf of snapshotKfs) {
          const n = kf.nodes[id];
          if (n === undefined) continue;
          const v = extractChannelValue(n, ch);
          if (v === null) continue;
          if (v0 !== null && JSON.stringify(v) !== JSON.stringify(v0)) changed = true;
          kfs.push({ id: `${kf.id}-${ch}`, timeMs: kf.timeMs, value: v, easing: kf.easing });
        }
        if (changed && kfs.length >= 2) {
          synthetic.push({ id: `syn-${track}-${id}-${ch}`, nodeId: id, channel: ch, keyframes: kfs });
        }
      }
      if (synthetic.length > 0) byNode.set(id, synthetic);
    }
  }
  return byNode;
}

function mirrorTracksForReverse(
  forwardTracks: readonly MotionChannelTrack[],
  durationMs: number,
): readonly MotionChannelTrack[] {
  return forwardTracks.map((tr) => {
    const sorted = sortChannelKeyframes(tr.keyframes);
    const mirrored: MotionChannelKeyframe[] = [];
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const kf = sorted[i]!;
      const nextSource = sorted[i + 1];
      mirrored.push({
        id: `${kf.id}-rev`,
        timeMs: Math.max(0, Math.round((durationMs - kf.timeMs) * 100) / 100),
        value: kf.value,
        easing: nextSource?.easing ?? kf.easing,
        ...(nextSource?.bezier !== undefined
          ? { bezier: nextSource.bezier }
          : kf.bezier !== undefined
            ? { bezier: kf.bezier }
            : {}),
        ...(nextSource?.spring !== undefined
          ? { spring: nextSource.spring }
          : kf.spring !== undefined
            ? { spring: kf.spring }
            : {}),
      });
    }
    return {
      ...tr,
      id: `${tr.id}-rev`,
      keyframes: sortChannelKeyframes(mirrored),
    };
  });
}

function applyNodeFillOpacity(color: string, liveNode: SceneNode | undefined): string {
  if (!liveNode || liveNode.type === 'text' || liveNode.fills.length === 0) {
    return color;
  }
  const alpha = liveNode.fills[0]?.opacity ?? 1;
  if (alpha < 0.999 && color.trim().startsWith('#')) {
    return colorWithAlphaCss(color, alpha);
  }
  return color;
}

function applyNodeStrokeOpacity(color: string, _liveNode: SceneNode | undefined): string {
  return color;
}

function buildKeyframesCssBlock(
  animName: string,
  nodeTracks: readonly MotionChannelTrack[],
  durationMs: number,
  liveNode: SceneNode | undefined,
  inMs: number,
  outMs: number,
  hasTrimRange: boolean,
): {
  readonly keyframesCss: string | null;
  readonly pathFillKeyframesCss: string | null;
  readonly timingFn: string;
} {
  const timeSet = new Set<number>([0, durationMs]);
  if (hasTrimRange) {
    if (inMs > 0) {
      timeSet.add(Math.max(0, inMs - 1));
      timeSet.add(inMs);
    }
    if (outMs < durationMs) {
      timeSet.add(outMs);
      timeSet.add(Math.min(durationMs, outMs + 1));
    }
  }
  for (const tr of nodeTracks) {
    for (const kf of tr.keyframes) timeSet.add(kf.timeMs);
  }
  const times = [...timeSet].sort((a, b) => a - b);

  const baseX = liveNode?.position.x ?? 0;
  const baseY = liveNode?.position.y ?? 0;
  const xTrack = nodeTracks.find((t) => t.channel === 'x');
  const yTrack = nodeTracks.find((t) => t.channel === 'y');
  const rotTrack = nodeTracks.find((t) => t.channel === 'rotation');
  const wTrack = nodeTracks.find((t) => t.channel === 'width');
  const hTrack = nodeTracks.find((t) => t.channel === 'height');
  const opTrack = nodeTracks.find((t) => t.channel === 'opacity');
  const fillTrack = nodeTracks.find((t) => t.channel === 'fill');
  const strokeTrack = nodeTracks.find((t) => t.channel === 'stroke');
  const strokeWidthTrack = nodeTracks.find((t) => t.channel === 'strokeWidth');
  const radTrack = nodeTracks.find((t) => t.channel === 'cornerRadius');
  const shadowTrack = nodeTracks.find((t) => t.channel === 'shadow');
  const layerBlurTrack = nodeTracks.find((t) => t.channel === 'layerBlur');
  const bgBlurTrack = nodeTracks.find((t) => t.channel === 'backgroundBlur');
  const isOutsideStroke =
    liveNode !== undefined &&
    liveNode.type !== 'path' &&
    liveNode.type !== 'text' &&
    liveNode.strokes[0]?.align === 'outside';

  const keyframeLines: string[] = [];
  const pathFillKeyframeLines: string[] = [];
  for (let tIdx = 0; tIdx < times.length; tIdx += 1) {
    const ms = times[tIdx]!;
    const nextMs = times[tIdx + 1];
    const pct = Math.round((ms / durationMs) * 1000) / 10;
    const decls: string[] = [];
    const transforms: string[] = [];

    if (hasTrimRange) {
      const isVisibleAtMs = ms >= inMs && ms <= outMs;
      decls.push(`    visibility: ${isVisibleAtMs ? 'visible' : 'hidden'};`);
    }

    if (xTrack !== undefined || yTrack !== undefined) {
      const sx = xTrack !== undefined ? sampleChannelTrackAtTime(xTrack, ms) : baseX;
      const sy = yTrack !== undefined ? sampleChannelTrackAtTime(yTrack, ms) : baseY;
      const dx = typeof sx === 'number' ? Math.round((sx - baseX) * 100) / 100 : 0;
      const dy = typeof sy === 'number' ? Math.round((sy - baseY) * 100) / 100 : 0;
      transforms.push(`translate(${dx}px, ${dy}px)`);
    }
    if (rotTrack !== undefined) {
      const sr = sampleChannelTrackAtTime(rotTrack, ms);
      if (typeof sr === 'number') {
        const deg = Math.round(((sr * 180) / Math.PI) * 100) / 100;
        transforms.push(`rotate(${deg}deg)`);
      }
    }
    if (transforms.length > 0) {
      decls.push(`    transform: ${transforms.join(' ')};`);
    }
    if (wTrack !== undefined) {
      const sw = sampleChannelTrackAtTime(wTrack, ms);
      if (typeof sw === 'number') decls.push(`    width: ${Math.round(sw * 100) / 100}px;`);
    }
    if (hTrack !== undefined) {
      const sh = sampleChannelTrackAtTime(hTrack, ms);
      if (typeof sh === 'number') decls.push(`    height: ${Math.round(sh * 100) / 100}px;`);
    }
    if (opTrack !== undefined) {
      const so = sampleChannelTrackAtTime(opTrack, ms);
      if (typeof so === 'number') decls.push(`    opacity: ${Math.round(so * 1000) / 1000};`);
    }
    const pathPaintDecls: string[] = [];
    if (fillTrack !== undefined) {
      const sf = sampleChannelTrackAtTime(fillTrack, ms);
      if (typeof sf === 'string') {
        if (liveNode?.type === 'text') {
          decls.push(`    color: ${sf};`);
        } else if (liveNode?.type === 'path') {
          pathPaintDecls.push(`    fill: ${applyNodeFillOpacity(sf, liveNode)};`);
        } else {
          decls.push(`    background-image: none;`);
          decls.push(`    background-color: ${applyNodeFillOpacity(sf, liveNode)};`);
        }
      } else if (sf !== null && isGradientPaintValue(sf) && liveNode?.type !== 'path') {
        decls.push(`    background-image: ${formatCssGradient(sf)};`);
      }
    }
    let outsideStrokeRingCss: string | null = null;
    if (strokeTrack !== undefined || strokeWidthTrack !== undefined) {
      const rawStrokeColor =
        strokeTrack !== undefined
          ? sampleChannelTrackAtTime(strokeTrack, ms)
          : liveNode?.strokes[0]?.color ?? '#FFFFFF';
      const rawStrokeWidth =
        strokeWidthTrack !== undefined
          ? sampleChannelTrackAtTime(strokeWidthTrack, ms)
          : liveNode?.strokes[0]?.width ?? 1;
      const strokeColorCss =
        typeof rawStrokeColor === 'string'
          ? applyNodeStrokeOpacity(rawStrokeColor, liveNode)
          : null;
      const strokeWidthNum =
        typeof rawStrokeWidth === 'number' && Number.isFinite(rawStrokeWidth)
          ? Math.max(0, Math.round(rawStrokeWidth * 100) / 100)
          : null;
      if (liveNode?.type === 'path') {
        if (strokeColorCss !== null) {
          pathPaintDecls.push(`    stroke: ${strokeColorCss};`);
        }
        if (strokeWidthNum !== null) {
          pathPaintDecls.push(`    stroke-width: ${strokeWidthNum}px;`);
        }
      } else if (liveNode?.type !== 'text') {
        if (isOutsideStroke && strokeColorCss !== null) {
          const ringW = strokeWidthNum ?? Math.max(0, liveNode?.strokes[0]?.width ?? 1);
          outsideStrokeRingCss = ringW > 0 ? `0 0 0 ${ringW}px ${strokeColorCss}` : null;
        } else {
          if (strokeColorCss !== null || strokeWidthNum !== null) {
            decls.push(`    border-style: solid;`);
          }
          if (strokeColorCss !== null) {
            decls.push(`    border-color: ${strokeColorCss};`);
          }
          if (strokeWidthNum !== null) {
            decls.push(`    border-width: ${strokeWidthNum}px;`);
          }
        }
      }
    }
    if (radTrack !== undefined && liveNode?.type !== 'ellipse' && liveNode?.type !== 'path') {
      const sr = sampleChannelTrackAtTime(radTrack, ms);
      if (typeof sr === 'number') decls.push(`    border-radius: ${Math.round(sr * 100) / 100}px;`);
    }
    if (shadowTrack !== undefined || (isOutsideStroke && (strokeTrack !== undefined || strokeWidthTrack !== undefined))) {
      let dropShadowPart: string | null = null;
      if (shadowTrack !== undefined) {
        const ss = sampleChannelTrackAtTime(shadowTrack, ms);
        if (typeof ss === 'object' && ss !== null && !Array.isArray(ss) && 'blur' in ss) {
          dropShadowPart =
            ss.visible && ss.opacity > 0.002
              ? `${Math.round(ss.x)}px ${Math.round(ss.y)}px ${Math.round(ss.blur)}px ${colorWithAlphaCss(ss.color, ss.opacity)}`
              : null;
        }
      } else if (liveNode?.effects?.dropShadow?.visible && liveNode.effects.dropShadow.opacity > 0.002) {
        const ds = liveNode.effects.dropShadow;
        dropShadowPart = `${Math.round(ds.x)}px ${Math.round(ds.y)}px ${Math.round(ds.blur)}px ${colorWithAlphaCss(ds.color, ds.opacity)}`;
      }
      const shadowParts = [outsideStrokeRingCss, dropShadowPart].filter(
        (p): p is string => p !== null && p.length > 0,
      );
      decls.push(shadowParts.length > 0 ? `    box-shadow: ${shadowParts.join(', ')};` : `    box-shadow: none;`);
    }
    if (layerBlurTrack !== undefined) {
      const lb = sampleChannelTrackAtTime(layerBlurTrack, ms);
      if (typeof lb === 'number') {
        const px = Math.max(0, Math.round(lb * 10) / 10);
        decls.push(px > 0.05 ? `    filter: blur(${px}px);` : `    filter: none;`);
      }
    }
    if (bgBlurTrack !== undefined) {
      const bb = sampleChannelTrackAtTime(bgBlurTrack, ms);
      if (typeof bb === 'number') {
        const px = Math.max(0, Math.round(bb * 10) / 10);
        decls.push(
          px > 0.05 ? `    backdrop-filter: blur(${px}px);` : `    backdrop-filter: none;`,
        );
      }
    }
    let segTimingDecl: string | null = null;
    if (nextMs !== undefined) {
      const segSpan = Math.max(50, nextMs - ms);
      const segCandidates: MotionChannelKeyframe[] = [];
      for (const tr of nodeTracks) {
        const match = tr.keyframes.find((k) => Math.abs(k.timeMs - nextMs) <= 2);
        if (match !== undefined) segCandidates.push(match);
      }
      const segKf =
        segCandidates.find((k) => k.spring !== undefined || k.bezier !== undefined) ??
        segCandidates[0];
      if (segKf !== undefined) {
        segTimingDecl = `    animation-timing-function: ${formatCssTimingFunction(segKf, segSpan)};`;
      }
    }
    if (decls.length > 0) {
      const stopDecls = segTimingDecl ? [...decls, segTimingDecl] : decls;
      keyframeLines.push(`  ${pct}% {\n${stopDecls.join('\n')}\n  }`);
    }
    if (pathPaintDecls.length > 0) {
      const stopDecls = segTimingDecl ? [...pathPaintDecls, segTimingDecl] : pathPaintDecls;
      pathFillKeyframeLines.push(`  ${pct}% {\n${stopDecls.join('\n')}\n  }`);
    }
  }

  const firstEasingKf =
    nodeTracks
      .flatMap((t) => t.keyframes.slice(1))
      .find((k) => k.spring !== undefined || k.easing === 'spring' || k.bezier !== undefined) ??
    nodeTracks[0]?.keyframes[1] ??
    nodeTracks[0]?.keyframes[0];
  const timingFn = formatCssTimingFunction(firstEasingKf, durationMs);
  return {
    keyframesCss:
      keyframeLines.length > 0
        ? `@keyframes ${animName} {\n${keyframeLines.join('\n')}\n}`
        : null,
    pathFillKeyframesCss:
      pathFillKeyframeLines.length > 0
        ? `@keyframes ${animName}-path-fill {\n${pathFillKeyframeLines.join('\n')}\n}`
        : null,
    timingFn,
  };
}

export interface ExportedMotionClipCss {
  readonly clipId: string;
  readonly clipKey: string;
  readonly clipName: string;
  readonly ownerNodeId: NodeId;
  readonly triggerTargetIds: readonly NodeId[];
  readonly trigger: MotionClip['trigger'];
  readonly mode: MotionClip['mode'];
  readonly hasReverse: boolean;
  readonly layerClasses: ReadonlyMap<NodeId, string>;
  readonly css: string;
}

/**
 * Generates bidirectional CSS `@keyframes` and interactive state-driven rules (Forward + Return/Reverse)
 * for an EcoMotion clip, preserving custom `reverseChannelTracks` / `reverseKeyframes` / `reversePresetBlocks`
 * or mirroring forward tracks smoothly for interactive toggle/hover/press playback.
 */
function isDescendantOrSelfOfAny(
  nodes: NodeMap,
  candidateId: NodeId,
  ancestorIds: ReadonlySet<NodeId>,
): boolean {
  let cur: NodeId | null | undefined = candidateId;
  let guard = 0;
  while (cur && guard < 32) {
    if (ancestorIds.has(cur)) return true;
    cur = nodes[cur]?.parent;
    guard += 1;
  }
  return false;
}

function sanitizeInteractiveOpacityTrack(
  tracks: readonly MotionChannelTrack[],
  restOpacity: number,
  options: { readonly isAutoMirroredReverse: boolean },
): readonly MotionChannelTrack[] {
  if (restOpacity <= 0.05) return tracks;
  return tracks.map((tr) => {
    if (tr.channel !== 'opacity' || tr.keyframes.length === 0) return tr;
    const sorted = sortChannelKeyframes(tr.keyframes);
    const firstVal = typeof sorted[0]?.value === 'number' ? sorted[0].value : restOpacity;
    const lastKf = sorted[sorted.length - 1]!;
    const lastVal = typeof lastKf.value === 'number' ? lastKf.value : restOpacity;

    // Auto-mirrored reverse of an entrance preset (pop-in / fade-in / slide-up):
    // Forward started near 0 and revealed to restOpacity, so mirrored reverse would end at 0.
    // On a self-triggered interactive control (button), keep it visible after toggle off.
    if (options.isAutoMirroredReverse && firstVal >= 0.2 && lastVal <= 0.08) {
      return {
        ...tr,
        keyframes: sorted.map((kf, idx) => {
          const v = typeof kf.value === 'number' ? kf.value : restOpacity;
          if (idx === sorted.length - 1) {
            return { ...kf, value: restOpacity };
          }
          if (v <= 0.1) {
            return { ...kf, value: Math.min(restOpacity, 0.72) };
          }
          return kf;
        }),
      };
    }

    // Forward fade-out / opacity collapse on a directly clicked/triggered control:
    // Keep the interactive control visible (>= 0.5) instead of vanishing to opacity: 0.
    if (!options.isAutoMirroredReverse && lastVal <= 0.05 && firstVal >= 0.2) {
      return {
        ...tr,
        keyframes: sorted.map((kf, idx) => {
          const v = typeof kf.value === 'number' ? kf.value : restOpacity;
          if (idx === sorted.length - 1 || v <= 0.05) {
            return { ...kf, value: Math.min(restOpacity, Math.max(0.5, restOpacity * 0.5)) };
          }
          return kf;
        }),
      };
    }

    return tr;
  });
}

export function exportMotionClipCssDetailed(
  nodes: NodeMap,
  rootId: NodeId,
  clip: MotionClip,
  options?: { readonly clipKeySuffix?: string; readonly stateDrivenInteractive?: boolean },
): ExportedMotionClipCss | null {
  const durationMs = collectClipDurationMs(clip, 'forward');
  const clipSlug = slugifyName(clip.name, 'clip');
  const clipKey = options?.clipKeySuffix ? `${clipSlug}-${options.clipKeySuffix}` : clipSlug;
  const forwardByNode = groupClipTracksByNode(nodes, clip, 'forward');
  const explicitReverseByNode = groupClipTracksByNode(nodes, clip, 'reverse');

  const allAnimatedNodeIds = new Set<NodeId>([
    ...forwardByNode.keys(),
    ...explicitReverseByNode.keys(),
  ]);
  if (allAnimatedNodeIds.size === 0) return null;

  const visibleAnimatedNodeIds = [...allAnimatedNodeIds].filter(
    (nodeId) => clip.layerBars?.[nodeId]?.hidden !== true,
  );
  if (visibleAnimatedNodeIds.length === 0) return null;

  const hasExplicitReverse = explicitReverseByNode.size > 0;
  const isInteractive = clip.trigger !== 'auto';
  const hasReverse =
    hasExplicitReverse ||
    clip.mode === 'toggle' ||
    clip.trigger === 'hover' ||
    clip.trigger === 'press';
  const reverseDurationMs = hasExplicitReverse
    ? collectClipDurationMs(clip, 'reverse')
    : durationMs;

  const iteration =
    clip.mode === 'loop' || clip.mode === 'ping-pong' ? 'infinite' : '1';
  const direction = clip.mode === 'ping-pong' ? 'alternate' : 'normal';
  const stateDriven = options?.stateDrivenInteractive === true && isInteractive;

  const ownerNode = nodes[rootId];
  const ownerIsArtboard = ownerNode?.type === 'frame' && ownerNode.isArtboard;
  let triggerTargetIds: NodeId[];
  if (clip.hitTargetNodeId && nodes[clip.hitTargetNodeId]) {
    triggerTargetIds = [clip.hitTargetNodeId];
  } else if (!ownerIsArtboard && ownerNode) {
    triggerTargetIds = [rootId];
  } else {
    triggerTargetIds = [...visibleAnimatedNodeIds];
  }
  const triggerTargetSet = new Set<NodeId>(triggerTargetIds);

  const blocks: string[] = [
    `/* EcoMotion CSS Export — Clip: ${clip.name} (${Math.round(durationMs)}ms · ${clip.trigger} · ${clip.mode}${hasReverse ? ' · forward + reverse' : ''}) */`,
  ];
  const layerClasses = new Map<NodeId, string>();

  for (const nodeId of visibleAnimatedNodeIds) {
    const bar: MotionLayerBar | undefined = clip.layerBars?.[nodeId];
    const inMs = bar !== undefined ? Math.max(0, Math.min(durationMs, bar.inMs)) : 0;
    const outMs = bar !== undefined ? Math.max(inMs, Math.min(durationMs, bar.outMs)) : durationMs;
    // Never emit `visibility: hidden` outside [inMs, outMs] for state-driven interactive controls in EcoCode,
    // otherwise buttons become hidden as soon as the click/hover/press keyframe animation completes.
    const hasTrimRange = !stateDriven && (inMs > 0 || outMs < durationMs);

    const liveNode = nodes[nodeId];
    const layerSlug = slugifyName(liveNode?.name ?? nodeId, nodeId);
    const animName = `ecomotion-${clipKey}-${layerSlug}`;
    layerClasses.set(nodeId, animName);

    const rawFwdTracks = forwardByNode.get(nodeId) ?? [];
    const rawRevTracks =
      explicitReverseByNode.get(nodeId) ??
      (hasReverse && rawFwdTracks.length > 0 ? mirrorTracksForReverse(rawFwdTracks, durationMs) : []);

    const isTriggerControl =
      stateDriven && isDescendantOrSelfOfAny(nodes, nodeId, triggerTargetSet);
    const restOpacity = liveNode?.opacity ?? 1;
    const fwdTracks =
      isTriggerControl && !hasExplicitReverse
        ? sanitizeInteractiveOpacityTrack(rawFwdTracks, restOpacity, {
            isAutoMirroredReverse: false,
          })
        : rawFwdTracks;
    const revTracks =
      isTriggerControl && !hasExplicitReverse && rawRevTracks.length > 0
        ? sanitizeInteractiveOpacityTrack(rawRevTracks, restOpacity, {
            isAutoMirroredReverse: true,
          })
        : rawRevTracks;

    const rootComment = nodeId === rootId ? ' /* root */' : '';
    const nodeBlocks: string[] = [];

    if (fwdTracks.length > 0) {
      const fwd = buildKeyframesCssBlock(
        animName,
        fwdTracks,
        durationMs,
        liveNode,
        inMs,
        outMs,
        hasTrimRange,
      );
      if (fwd.keyframesCss !== null) {
        nodeBlocks.push(fwd.keyframesCss);
        if (stateDriven) {
          nodeBlocks.push(
            `[data-motion-${clipKey}="forward"] .${animName},\n.${animName}[data-motion-${clipKey}="forward"] {${rootComment}\n  animation: ${animName} ${Math.round(durationMs)}ms ${fwd.timingFn} ${iteration} ${direction} both;\n}`,
          );
        } else {
          nodeBlocks.push(
            `.${animName} {${rootComment}\n  animation: ${animName} ${Math.round(durationMs)}ms ${fwd.timingFn} ${iteration} ${direction} both;\n}`,
          );
        }
      }
      if (fwd.pathFillKeyframesCss !== null) {
        nodeBlocks.push(fwd.pathFillKeyframesCss);
        if (stateDriven) {
          nodeBlocks.push(
            `[data-motion-${clipKey}="forward"] .${animName} > path,\n.${animName}[data-motion-${clipKey}="forward"] > path {\n  animation: ${animName}-path-fill ${Math.round(durationMs)}ms ${fwd.timingFn} ${iteration} ${direction} both;\n}`,
          );
        } else {
          nodeBlocks.push(
            `.${animName} > path {\n  animation: ${animName}-path-fill ${Math.round(durationMs)}ms ${fwd.timingFn} ${iteration} ${direction} both;\n}`,
          );
        }
      }
    }

    if (hasReverse && revTracks.length > 0) {
      const revAnimName = `${animName}-reverse`;
      const rev = buildKeyframesCssBlock(
        revAnimName,
        revTracks,
        reverseDurationMs,
        liveNode,
        0,
        reverseDurationMs,
        false,
      );
      if (rev.keyframesCss !== null) {
        nodeBlocks.push(rev.keyframesCss);
        if (stateDriven) {
          nodeBlocks.push(
            `[data-motion-${clipKey}="reverse"] .${animName},\n.${animName}[data-motion-${clipKey}="reverse"] {\n  animation: ${revAnimName} ${Math.round(reverseDurationMs)}ms ${rev.timingFn} 1 normal both;\n}`,
          );
        } else {
          nodeBlocks.push(
            `.${revAnimName} {\n  animation: ${revAnimName} ${Math.round(reverseDurationMs)}ms ${rev.timingFn} 1 normal both;\n}`,
          );
        }
      }
      if (rev.pathFillKeyframesCss !== null) {
        nodeBlocks.push(rev.pathFillKeyframesCss);
        if (stateDriven) {
          nodeBlocks.push(
            `[data-motion-${clipKey}="reverse"] .${animName} > path,\n.${animName}[data-motion-${clipKey}="reverse"] > path {\n  animation: ${revAnimName}-path-fill ${Math.round(reverseDurationMs)}ms ${rev.timingFn} 1 normal both;\n}`,
          );
        } else {
          nodeBlocks.push(
            `.${revAnimName} > path {\n  animation: ${revAnimName}-path-fill ${Math.round(reverseDurationMs)}ms ${rev.timingFn} 1 normal both;\n}`,
          );
        }
      }
    }

    if (nodeBlocks.length > 0) {
      blocks.push(nodeBlocks.join('\n\n'));
    }
  }

  return {
    clipId: clip.id,
    clipKey,
    clipName: clip.name,
    ownerNodeId: rootId,
    triggerTargetIds,
    trigger: clip.trigger,
    mode: clip.mode,
    hasReverse,
    layerClasses,
    css: blocks.join('\n\n') + '\n',
  };
}

/**
 * Generates clean, production-ready CSS `@keyframes` and helper classes from an EcoMotion clip.
 * Supports non-destructive `channelTracks` + `presetBlocks` (forward + reverse) and gracefully falls back to snapshot keyframes.
 */
export function exportMotionToCssKeyframes(
  nodes: NodeMap,
  rootId: NodeId,
  clip: MotionClip,
): string {
  const detailed = exportMotionClipCssDetailed(nodes, rootId, clip, {
    stateDrivenInteractive: false,
  });
  if (detailed === null) {
    return `/* EcoMotion "${clip.name}" — no animated channels yet */\n`;
  }
  return detailed.css;
}

/** Converts a hex color + opacity (0..1) into valid CSS `rgba(r, g, b, a)` so shadow alpha is preserved. */
export function colorWithAlphaCss(color: string, opacity: number): string {
  const alpha = Math.max(0, Math.min(1, Math.round(opacity * 1000) / 1000));
  const trimmed = color.trim();
  if (trimmed.startsWith('#')) {
    const clean = trimmed.slice(1);
    if (clean.length === 6) {
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
      }
    } else if (clean.length === 3) {
      const r = parseInt(clean[0]! + clean[0]!, 16);
      const g = parseInt(clean[1]! + clean[1]!, 16);
      const b = parseInt(clean[2]! + clean[2]!, 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
      }
    }
  }
  return trimmed;
}

// ------------------------------------------------------------------ Lottie v5.7 JSON Export

function hexToLottieRgba(hex: string): readonly [number, number, number, number] {
  const s = hex.trim();
  if (s.startsWith('#')) {
    const clean = s.slice(1);
    if (clean.length === 6) {
      return [
        Math.round((parseInt(clean.slice(0, 2), 16) / 255) * 1000) / 1000,
        Math.round((parseInt(clean.slice(2, 4), 16) / 255) * 1000) / 1000,
        Math.round((parseInt(clean.slice(4, 6), 16) / 255) * 1000) / 1000,
        1,
      ];
    }
    if (clean.length === 3) {
      return [
        Math.round((parseInt(clean[0]! + clean[0]!, 16) / 255) * 1000) / 1000,
        Math.round((parseInt(clean[1]! + clean[1]!, 16) / 255) * 1000) / 1000,
        Math.round((parseInt(clean[2]! + clean[2]!, 16) / 255) * 1000) / 1000,
        1,
      ];
    }
  }
  return [0.486, 0.361, 1, 1];
}

function lottieBezierTangents(kf: MotionChannelKeyframe | undefined): {
  readonly o: { readonly x: readonly number[]; readonly y: readonly number[] };
  readonly i: { readonly x: readonly number[]; readonly y: readonly number[] };
} {
  const [x1, y1, x2, y2] =
    kf?.bezier !== undefined
      ? kf.bezier
      : defaultBezierForEasing(kf?.easing ?? 'ease-out');
  return {
    o: { x: [x1], y: [y1] },
    i: { x: [x2], y: [y2] },
  };
}

export interface LottieAnimationJson {
  readonly v: string;
  readonly fr: number;
  readonly ip: number;
  readonly op: number;
  readonly w: number;
  readonly h: number;
  readonly nm: string;
  readonly ddd: 0;
  readonly assets: readonly [];
  readonly layers: readonly Record<string, unknown>[];
}

/**
 * Exports an EcoMotion clip to a valid **Lottie v5.7 JSON** animation document
 * with animated shape layers, keyframed Position / Rotation / Opacity / Fill, and Bézier curves.
 */
export function exportMotionToLottieJson(
  nodes: NodeMap,
  rootId: NodeId,
  clip: MotionClip,
  options: { readonly fps?: number } = {},
): LottieAnimationJson {
  const fps = Math.max(12, Math.min(120, Math.round(options.fps ?? 60)));
  const durationMs = collectClipDurationMs(clip);
  const totalFrames = Math.max(1, Math.round((durationMs / 1000) * fps));
  const rootNode = nodes[rootId];
  const compW = Math.max(1, Math.round(rootNode?.size.width ?? 400));
  const compH = Math.max(1, Math.round(rootNode?.size.height ?? 300));
  const tracks = resolveExportChannelTracks(nodes, clip);

  // Collect layers inside rootId (either keyed layers or all visible direct/nested shapes).
  const layerIds = new Set<NodeId>();
  for (const tr of tracks) {
    if (tr.muted !== true && nodes[tr.nodeId] !== undefined) layerIds.add(tr.nodeId);
  }
  if (layerIds.size === 0 && rootNode !== undefined) {
    for (const cid of rootNode.children) {
      if (nodes[cid] !== undefined) layerIds.add(cid);
    }
    if (layerIds.size === 0) layerIds.add(rootId);
  }

  const msToFrame = (ms: number) => Math.round((ms / 1000) * fps * 100) / 100;
  const layers: Record<string, unknown>[] = [];
  let ind = 1;

  for (const nodeId of layerIds) {
    const bar: MotionLayerBar | undefined = clip.layerBars?.[nodeId];
    if (bar?.hidden === true) continue;
    const node: SceneNode | undefined = nodes[nodeId];
    if (node === undefined) continue;
    const layerIp = bar !== undefined ? msToFrame(Math.max(0, bar.inMs)) : 0;
    const layerOp =
      bar !== undefined ? msToFrame(Math.max(bar.inMs, Math.min(durationMs, bar.outMs))) : totalFrames;
    const nodeTracks = tracks.filter((t) => t.nodeId === nodeId && t.muted !== true);
    const xTr = nodeTracks.find((t) => t.channel === 'x');
    const yTr = nodeTracks.find((t) => t.channel === 'y');
    const rotTr = nodeTracks.find((t) => t.channel === 'rotation');
    const opTr = nodeTracks.find((t) => t.channel === 'opacity');
    const fillTr = nodeTracks.find((t) => t.channel === 'fill');

    const w = Math.max(1, node.size.width);
    const h = Math.max(1, node.size.height);

    // Position keyframes (Lottie uses layer center position when anchor is [0,0] on centered shape).
    let posProp: Record<string, unknown>;
    if (xTr !== undefined || yTr !== undefined) {
      const stopSet = new Set<number>([0]);
      xTr?.keyframes.forEach((k) => stopSet.add(k.timeMs));
      yTr?.keyframes.forEach((k) => stopSet.add(k.timeMs));
      const stops = [...stopSet].sort((a, b) => a - b);
      const kList = stops.map((ms, idx) => {
        const sx = xTr !== undefined ? sampleChannelTrackAtTime(xTr, ms) : node.position.x;
        const sy = yTr !== undefined ? sampleChannelTrackAtTime(yTr, ms) : node.position.y;
        const cx = (typeof sx === 'number' ? sx : node.position.x) + w / 2;
        const cy = (typeof sy === 'number' ? sy : node.position.y) + h / 2;
        const nextMs = stops[idx + 1];
        const nextKf =
          nextMs !== undefined
            ? xTr?.keyframes.find((k) => k.timeMs === nextMs) ??
              yTr?.keyframes.find((k) => k.timeMs === nextMs)
            : undefined;
        return {
          t: msToFrame(ms),
          s: [Math.round(cx * 100) / 100, Math.round(cy * 100) / 100, 0],
          ...(idx < stops.length - 1 ? lottieBezierTangents(nextKf) : {}),
        };
      });
      posProp = { a: 1, k: kList };
    } else {
      posProp = { a: 0, k: [node.position.x + w / 2, node.position.y + h / 2, 0] };
    }

    // Rotation keyframes (degrees).
    let rotProp: Record<string, unknown>;
    if (rotTr !== undefined && rotTr.keyframes.length >= 2) {
      const sorted = sortChannelKeyframes(rotTr.keyframes);
      rotProp = {
        a: 1,
        k: sorted.map((kf, idx) => ({
          t: msToFrame(kf.timeMs),
          s: [Math.round((((typeof kf.value === 'number' ? kf.value : 0) * 180) / Math.PI) * 100) / 100],
          ...(idx < sorted.length - 1 ? lottieBezierTangents(sorted[idx + 1]) : {}),
        })),
      };
    } else {
      rotProp = { a: 0, k: Math.round(((node.rotation * 180) / Math.PI) * 100) / 100 };
    }

    // Opacity keyframes (0..100).
    let opProp: Record<string, unknown>;
    if (opTr !== undefined && opTr.keyframes.length >= 2) {
      const sorted = sortChannelKeyframes(opTr.keyframes);
      opProp = {
        a: 1,
        k: sorted.map((kf, idx) => ({
          t: msToFrame(kf.timeMs),
          s: [Math.round((typeof kf.value === 'number' ? kf.value : 1) * 100)],
          ...(idx < sorted.length - 1 ? lottieBezierTangents(sorted[idx + 1]) : {}),
        })),
      };
    } else {
      opProp = { a: 0, k: Math.round(node.opacity * 100) };
    }

    // Fill color (animated or static; gradients export using their primary stop color in Lottie v5.7).
    const resolveFillHex = (v: unknown): string => {
      if (typeof v === 'string') return v;
      if (v !== null && v !== undefined && isGradientPaintValue(v as never)) {
        return (v as GradientPaint).stops[0]?.color ?? '#7C5CFF';
      }
      return '#7C5CFF';
    };
    const baseFillHex = extractChannelValue(node, 'fill');
    let fillColorProp: Record<string, unknown>;
    if (fillTr !== undefined && fillTr.keyframes.length >= 2) {
      const sorted = sortChannelKeyframes(fillTr.keyframes);
      fillColorProp = {
        a: 1,
        k: sorted.map((kf, idx) => ({
          t: msToFrame(kf.timeMs),
          s: hexToLottieRgba(resolveFillHex(kf.value)),
          ...(idx < sorted.length - 1 ? lottieBezierTangents(sorted[idx + 1]) : {}),
        })),
      };
    } else {
      fillColorProp = {
        a: 0,
        k: hexToLottieRgba(resolveFillHex(baseFillHex)),
      };
    }

    const shapePrimitive =
      node.type === 'ellipse'
        ? {
            ty: 'el',
            nm: 'Ellipse',
            p: { a: 0, k: [0, 0] },
            s: { a: 0, k: [w, h] },
          }
        : {
            ty: 'rc',
            nm: 'Rectangle',
            p: { a: 0, k: [0, 0] },
            s: { a: 0, k: [w, h] },
            r: { a: 0, k: node.cornerRadius },
          };

    layers.push({
      ddd: 0,
      ind: ind++,
      ty: 4,
      nm: node.name,
      sr: 1,
      ks: {
        o: opProp,
        r: rotProp,
        p: posProp,
        a: { a: 0, k: [0, 0, 0] },
        s: { a: 0, k: [100, 100, 100] },
      },
      ao: 0,
      shapes: [
        {
          ty: 'gr',
          nm: node.name,
          it: [
            shapePrimitive,
            {
              ty: 'fl',
              nm: 'Fill',
              c: fillColorProp,
              o: { a: 0, k: 100 },
              r: 1,
            },
            {
              ty: 'tr',
              p: { a: 0, k: [0, 0] },
              a: { a: 0, k: [0, 0] },
              s: { a: 0, k: [100, 100] },
              r: { a: 0, k: 0 },
              o: { a: 0, k: 100 },
            },
          ],
        },
      ],
      ip: layerIp,
      op: Math.max(layerIp + 1, layerOp),
      st: 0,
      bm: 0,
    });
  }

  return {
    v: '5.7.4',
    fr: fps,
    ip: 0,
    op: totalFrames,
    w: compW,
    h: compH,
    nm: clip.name,
    ddd: 0,
    assets: [],
    layers,
  };
}

// ------------------------------------------------------------------ Zero-Dependency GIF89a Encoder

/**
 * Pure-TypeScript GIF89a animated GIF encoder (6×6×6 RGB cube + 40-step grayscale 256-color
 * global palette + variable-width LZW compression + Netscape 2.0 infinite loop).
 * Works completely offline in both browser and Node unit tests with zero external packages.
 */
export function encodeGif89a(
  frames: readonly Uint8ClampedArray[],
  width: number,
  height: number,
  delayCentiseconds = 4,
): Uint8Array {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const delay = Math.max(2, Math.min(65535, Math.round(delayCentiseconds)));

  // Build deterministic 256-entry palette: 216 RGB 6×6×6 cube + 40 grayscale ramps.
  const palette = new Uint8Array(256 * 3);
  let pIdx = 0;
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        palette[pIdx++] = Math.round((r * 255) / 5);
        palette[pIdx++] = Math.round((g * 255) / 5);
        palette[pIdx++] = Math.round((b * 255) / 5);
      }
    }
  }
  for (let i = 0; i < 40; i++) {
    const v = Math.round((i * 255) / 39);
    palette[pIdx++] = v;
    palette[pIdx++] = v;
    palette[pIdx++] = v;
  }

  const quantizePixel = (r: number, g: number, b: number): number => {
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    if (maxC - minC <= 6) {
      return 216 + Math.min(39, Math.round((r * 39) / 255));
    }
    const rq = Math.min(5, Math.round((r * 5) / 255));
    const gq = Math.min(5, Math.round((g * 5) / 255));
    const bq = Math.min(5, Math.round((b * 5) / 255));
    return rq * 36 + gq * 6 + bq;
  };

  const out: number[] = [];
  const pushStr = (s: string) => {
    for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  };
  const pushU16 = (v: number) => {
    out.push(v & 0xff, (v >> 8) & 0xff);
  };

  // Header + Logical Screen Descriptor (Global Color Table = 256 colors -> 0xF7)
  pushStr('GIF89a');
  pushU16(w);
  pushU16(h);
  out.push(0xf7, 0x00, 0x00);
  for (let i = 0; i < palette.length; i++) out.push(palette[i]!);

  // NETSCAPE2.0 Infinite Loop Application Extension
  out.push(0x21, 0xff, 0x0b);
  pushStr('NETSCAPE2.0');
  out.push(0x03, 0x01, 0x00, 0x00, 0x00);

  // LZW encoder for one indexed frame (minCodeSize = 8)
  const writeLzwFrame = (indices: Uint8Array) => {
    const minCodeSize = 8;
    const clearCode = 1 << minCodeSize; // 256
    const eoiCode = clearCode + 1; // 257
    out.push(minCodeSize);

    const subBlock: number[] = [];
    let bitBuf = 0;
    let bitCount = 0;

    const flushSubBlock = () => {
      if (subBlock.length === 0) return;
      out.push(subBlock.length);
      for (let i = 0; i < subBlock.length; i++) out.push(subBlock[i]!);
      subBlock.length = 0;
    };

    const emitCode = (code: number, size: number) => {
      bitBuf |= code << bitCount;
      bitCount += size;
      while (bitCount >= 8) {
        subBlock.push(bitBuf & 0xff);
        if (subBlock.length === 255) flushSubBlock();
        bitBuf >>= 8;
        bitCount -= 8;
      }
    };

    let codeSize = minCodeSize + 1;
    let nextCode = eoiCode + 1;
    const dict = new Map<number, number>();
    emitCode(clearCode, codeSize);

    if (indices.length > 0) {
      let prefix = indices[0]!;
      for (let i = 1; i < indices.length; i++) {
        const k = indices[i]!;
        const key = (prefix << 8) | k;
        const found = dict.get(key);
        if (found !== undefined) {
          prefix = found;
        } else {
          emitCode(prefix, codeSize);
          if (nextCode < 4096) {
            dict.set(key, nextCode++);
            if (nextCode > 1 << codeSize && codeSize < 12) {
              codeSize++;
            }
          } else {
            emitCode(clearCode, codeSize);
            dict.clear();
            codeSize = minCodeSize + 1;
            nextCode = eoiCode + 1;
          }
          prefix = k;
        }
      }
      emitCode(prefix, codeSize);
    }

    emitCode(eoiCode, codeSize);
    if (bitCount > 0) {
      subBlock.push(bitBuf & 0xff);
    }
    flushSubBlock();
    out.push(0x00); // Block terminator
  };

  for (const rgba of frames) {
    // Graphic Control Extension
    out.push(0x21, 0xf9, 0x04, 0x04);
    pushU16(delay);
    out.push(0x00, 0x00);

    // Image Descriptor
    out.push(0x2c);
    pushU16(0);
    pushU16(0);
    pushU16(w);
    pushU16(h);
    out.push(0x00);

    const indexed = new Uint8Array(w * h);
    for (let i = 0, px = 0; px < indexed.length; i += 4, px++) {
      indexed[px] = quantizePixel(rgba[i] ?? 0, rgba[i + 1] ?? 0, rgba[i + 2] ?? 0);
    }
    writeLzwFrame(indexed);
  }

  out.push(0x3b); // GIF Trailer
  return new Uint8Array(out);
}

// ------------------------------------------------------------------ Production Motion (React) & GSAP Exporters

function toPascalIdent(raw: string, fallback: string): string {
  const parts = raw
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return fallback;
  const joined = parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
  return /^[0-9]/.test(joined) ? `${fallback}${joined}` : joined;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function collectExportNodeTracks(
  nodes: NodeMap,
  clip: MotionClip,
): Map<NodeId, MotionChannelTrack[]> {
  const tracks = resolveExportChannelTracks(nodes, clip);
  const byNode = new Map<NodeId, MotionChannelTrack[]>();
  for (const tr of tracks) {
    if (tr.muted === true || tr.keyframes.length === 0) continue;
    if (clip.layerBars?.[tr.nodeId]?.hidden === true) continue;
    const list = byNode.get(tr.nodeId) ?? [];
    list.push(tr);
    byNode.set(tr.nodeId, list);
  }
  return byNode;
}

function resolvePrimaryTransition(
  nodeTracks: readonly MotionChannelTrack[],
): {
  readonly isSpring: boolean;
  readonly spring: { readonly stiffness: number; readonly damping: number; readonly mass: number };
  readonly bezier: readonly [number, number, number, number];
} {
  const targetKf =
    nodeTracks
      .flatMap((t) => t.keyframes.slice(1))
      .find((k) => k.spring !== undefined || k.easing === 'spring' || k.bezier !== undefined) ??
    nodeTracks[0]?.keyframes[1] ??
    nodeTracks[0]?.keyframes[0];
  if (targetKf !== undefined && (targetKf.spring !== undefined || targetKf.easing === 'spring')) {
    return {
      isSpring: true,
      spring: targetKf.spring ?? DEFAULT_SPRING,
      bezier: [0.33, 0, 0.67, 1],
    };
  }
  const bezier =
    targetKf?.bezier !== undefined
      ? targetKf.bezier
      : defaultBezierForEasing(targetKf?.easing ?? 'ease-in-out');
  return {
    isSpring: false,
    spring: DEFAULT_SPRING,
    bezier,
  };
}

/**
 * Generates clean, production-ready React TypeScript code using `motion/react`
 * with exact keyframe arrays, cubic-bezier / spring physics transitions, trigger
 * mapping (`animate` / `whileHover` / `whileTap`), and Layer In/Out timing.
 */
export function exportMotionToFramerMotion(
  nodes: NodeMap,
  _rootId: NodeId,
  clip: MotionClip,
): string {
  const durationMs = collectClipDurationMs(clip);
  const byNode = collectExportNodeTracks(nodes, clip);
  const baseName = toPascalIdent(clip.name, 'Clip');
  const compName = baseName.endsWith('Motion') ? baseName : `${baseName}Motion`;

  if (byNode.size === 0) {
    return `// EcoMotion "${clip.name}" — no animated channels yet\nimport { motion } from 'motion/react';\n\nexport function ${compName}() {\n  return <motion.div />;\n}\n`;
  }

  const lines: string[] = [
    `// EcoMotion Motion (React) Export — Clip: ${clip.name} (${Math.round(durationMs)}ms · ${clip.trigger} · ${clip.mode})`,
    `import { motion } from 'motion/react';`,
    ``,
    `export function ${compName}() {`,
    `  return (`,
    `    <div className="relative">`,
  ];

  const propTarget =
    clip.trigger === 'hover' ? 'whileHover' : clip.trigger === 'press' ? 'whileTap' : 'animate';

  for (const [nodeId, nodeTracks] of byNode.entries()) {
    const liveNode = nodes[nodeId];
    const layerName = liveNode?.name ?? nodeId;
    const bar = clip.layerBars?.[nodeId];
    const inMs = bar !== undefined ? Math.max(0, bar.inMs) : 0;
    const outMs = bar !== undefined ? Math.max(inMs, Math.min(durationMs, bar.outMs)) : durationMs;

    const timeSet = new Set<number>();
    for (const tr of nodeTracks) {
      for (const kf of tr.keyframes) timeSet.add(kf.timeMs);
    }
    if (timeSet.size === 0) {
      timeSet.add(inMs);
      timeSet.add(outMs);
    }
    const stops = [...timeSet].sort((a, b) => a - b);
    const startMs = Math.min(stops[0] ?? 0, inMs);
    const endMs = Math.max(stops[stops.length - 1] ?? durationMs, startMs + 50);
    const spanMs = Math.max(50, endMs - startMs);

    const xTrack = nodeTracks.find((t) => t.channel === 'x');
    const yTrack = nodeTracks.find((t) => t.channel === 'y');
    const rotTrack = nodeTracks.find((t) => t.channel === 'rotation');
    const opTrack = nodeTracks.find((t) => t.channel === 'opacity');
    const wTrack = nodeTracks.find((t) => t.channel === 'width');
    const hTrack = nodeTracks.find((t) => t.channel === 'height');
    const radTrack = nodeTracks.find((t) => t.channel === 'cornerRadius');

    const baseX = liveNode?.position.x ?? 0;
    const baseY = liveNode?.position.y ?? 0;
    const x0 =
      xTrack !== undefined && typeof sortChannelKeyframes(xTrack.keyframes)[0]?.value === 'number'
        ? (sortChannelKeyframes(xTrack.keyframes)[0]!.value as number)
        : baseX;
    const y0 =
      yTrack !== undefined && typeof sortChannelKeyframes(yTrack.keyframes)[0]?.value === 'number'
        ? (sortChannelKeyframes(yTrack.keyframes)[0]!.value as number)
        : baseY;

    const initialObj: Record<string, unknown> = {};
    const animateObj: Record<string, unknown> = {};

    const sampleScalar = (
      tr: MotionChannelTrack | undefined,
      transform: (v: number) => number,
    ): number[] | null => {
      if (tr === undefined) return null;
      return stops.map((ms) => {
        const s = sampleChannelTrackAtTime(tr, ms);
        return typeof s === 'number' ? round3(transform(s)) : 0;
      });
    };

    const assignChannel = (key: string, vals: number[] | null) => {
      if (vals === null || vals.length === 0) return;
      initialObj[key] = vals[0];
      animateObj[key] = vals.length <= 2 ? vals[vals.length - 1] : vals;
    };

    assignChannel('x', sampleScalar(xTrack, (v) => v - x0));
    assignChannel('y', sampleScalar(yTrack, (v) => v - y0));
    assignChannel('rotate', sampleScalar(rotTrack, (v) => (v * 180) / Math.PI));
    assignChannel('opacity', sampleScalar(opTrack, (v) => v));
    assignChannel('width', sampleScalar(wTrack, (v) => v));
    assignChannel('height', sampleScalar(hTrack, (v) => v));
    if (liveNode?.type !== 'ellipse' && liveNode?.type !== 'path') {
      assignChannel('borderRadius', sampleScalar(radTrack, (v) => v));
    }

    const trInfo = resolvePrimaryTransition(nodeTracks);
    const transitionObj: Record<string, unknown> = trInfo.isSpring
      ? {
          type: 'spring',
          stiffness: Math.round(trInfo.spring.stiffness),
          damping: Math.round(trInfo.spring.damping),
          mass: round3(trInfo.spring.mass),
        }
      : {
          duration: round3(spanMs / 1000),
          ease: [
            round3(trInfo.bezier[0]),
            round3(trInfo.bezier[1]),
            round3(trInfo.bezier[2]),
            round3(trInfo.bezier[3]),
          ],
        };

    if (inMs > 0) transitionObj['delay'] = round3(inMs / 1000);
    if (stops.length > 2 && !trInfo.isSpring) {
      transitionObj['times'] = stops.map((ms) => round3((ms - startMs) / spanMs));
    }
    if (clip.mode === 'loop' || clip.mode === 'ping-pong') {
      transitionObj['repeat'] = 'Infinity';
      if (clip.mode === 'ping-pong') transitionObj['repeatType'] = 'reverse';
    }

    const transitionStr = JSON.stringify(transitionObj).replace('"Infinity"', 'Infinity');
    lines.push(`      {/* ${layerName}${inMs > 0 || outMs < durationMs ? ` (${Math.round(inMs)}ms–${Math.round(outMs)}ms)` : ''} */}`);
    lines.push(`      <motion.div`);
    lines.push(`        data-layer="${slugifyName(layerName, nodeId)}"`);
    lines.push(`        initial={${JSON.stringify(initialObj)}}`);
    lines.push(`        ${propTarget}={${JSON.stringify(animateObj)}}`);
    lines.push(`        transition={${transitionStr}}`);
    lines.push(`      />`);
  }

  lines.push(`    </div>`);
  lines.push(`  );`);
  lines.push(`}`);
  return lines.join('\n') + '\n';
}

function formatGsapEase(kf: MotionChannelKeyframe | undefined): string {
  if (kf === undefined) return 'power2.inOut';
  if (kf.spring !== undefined || kf.easing === 'spring') {
    return 'elastic.out(1, 0.45)';
  }
  if (kf.bezier !== undefined) {
    const [x1, y1, x2, y2] = kf.bezier;
    return `cubic-bezier(${x1.toFixed(2)}, ${y1.toFixed(2)}, ${x2.toFixed(2)}, ${y2.toFixed(2)})`;
  }
  switch (kf.easing) {
    case 'linear':
      return 'none';
    case 'ease-in':
      return 'power2.in';
    case 'ease-out':
      return 'power2.out';
    case 'ease-in-out':
      return 'power2.inOut';
  }
}

/**
 * Generates clean, production-ready GSAP 3 Timeline TypeScript code honoring
 * Layer In/Out visibility (`autoAlpha`), per-segment offsets, transforms, and easing.
 */
export function exportMotionToGsapTimeline(
  nodes: NodeMap,
  _rootId: NodeId,
  clip: MotionClip,
): string {
  const durationMs = collectClipDurationMs(clip);
  const byNode = collectExportNodeTracks(nodes, clip);
  const fnName = `create${toPascalIdent(clip.name, 'Clip')}Timeline`;

  if (byNode.size === 0) {
    return `// EcoMotion "${clip.name}" — no animated channels yet\nimport gsap from 'gsap';\n\nexport function ${fnName}() {\n  return gsap.timeline();\n}\n`;
  }

  const repeatCfg =
    clip.mode === 'loop'
      ? '{ repeat: -1 }'
      : clip.mode === 'ping-pong'
        ? '{ repeat: -1, yoyo: true }'
        : '{}';

  const lines: string[] = [
    `// EcoMotion GSAP Timeline Export — Clip: ${clip.name} (${Math.round(durationMs)}ms · ${clip.trigger} · ${clip.mode})`,
    `import gsap from 'gsap';`,
    ``,
    `export function ${fnName}(scope?: HTMLElement | null) {`,
    `  const tl = gsap.timeline(${repeatCfg});`,
    `  const q = (sel: string) => (scope ? scope.querySelector(sel) : sel);`,
    ``,
  ];

  for (const [nodeId, nodeTracks] of byNode.entries()) {
    const liveNode = nodes[nodeId];
    const layerName = liveNode?.name ?? nodeId;
    const selector = `[data-layer="${slugifyName(layerName, nodeId)}"]`;
    const bar = clip.layerBars?.[nodeId];
    const inMs = bar !== undefined ? Math.max(0, bar.inMs) : 0;
    const outMs = bar !== undefined ? Math.max(inMs, Math.min(durationMs, bar.outMs)) : durationMs;

    const timeSet = new Set<number>();
    for (const tr of nodeTracks) {
      for (const kf of tr.keyframes) timeSet.add(kf.timeMs);
    }
    const stops = [...timeSet].sort((a, b) => a - b);
    if (stops.length < 2) continue;

    const xTrack = nodeTracks.find((t) => t.channel === 'x');
    const yTrack = nodeTracks.find((t) => t.channel === 'y');
    const rotTrack = nodeTracks.find((t) => t.channel === 'rotation');
    const opTrack = nodeTracks.find((t) => t.channel === 'opacity');
    const wTrack = nodeTracks.find((t) => t.channel === 'width');
    const hTrack = nodeTracks.find((t) => t.channel === 'height');
    const radTrack = nodeTracks.find((t) => t.channel === 'cornerRadius');
    const fillTrack = nodeTracks.find((t) => t.channel === 'fill');
    const strokeTrack = nodeTracks.find((t) => t.channel === 'stroke');
    const strokeWidthTrack = nodeTracks.find((t) => t.channel === 'strokeWidth');
    const isOutsideStroke =
      liveNode !== undefined &&
      liveNode.type !== 'path' &&
      liveNode.type !== 'text' &&
      liveNode.strokes[0]?.align === 'outside';

    const baseX = liveNode?.position.x ?? 0;
    const baseY = liveNode?.position.y ?? 0;
    const x0 =
      xTrack !== undefined && typeof sortChannelKeyframes(xTrack.keyframes)[0]?.value === 'number'
        ? (sortChannelKeyframes(xTrack.keyframes)[0]!.value as number)
        : baseX;
    const y0 =
      yTrack !== undefined && typeof sortChannelKeyframes(yTrack.keyframes)[0]?.value === 'number'
        ? (sortChannelKeyframes(yTrack.keyframes)[0]!.value as number)
        : baseY;

    const buildVarsAt = (ms: number): Record<string, unknown> => {
      const vars: Record<string, unknown> = {};
      if (xTrack !== undefined) {
        const s = sampleChannelTrackAtTime(xTrack, ms);
        if (typeof s === 'number') vars['x'] = round3(s - x0);
      }
      if (yTrack !== undefined) {
        const s = sampleChannelTrackAtTime(yTrack, ms);
        if (typeof s === 'number') vars['y'] = round3(s - y0);
      }
      if (rotTrack !== undefined) {
        const s = sampleChannelTrackAtTime(rotTrack, ms);
        if (typeof s === 'number') vars['rotation'] = round3((s * 180) / Math.PI);
      }
      if (opTrack !== undefined) {
        const s = sampleChannelTrackAtTime(opTrack, ms);
        if (typeof s === 'number') vars['opacity'] = round3(s);
      }
      if (wTrack !== undefined) {
        const s = sampleChannelTrackAtTime(wTrack, ms);
        if (typeof s === 'number') vars['width'] = round3(s);
      }
      if (hTrack !== undefined) {
        const s = sampleChannelTrackAtTime(hTrack, ms);
        if (typeof s === 'number') vars['height'] = round3(s);
      }
      if (radTrack !== undefined && liveNode?.type !== 'ellipse' && liveNode?.type !== 'path') {
        const s = sampleChannelTrackAtTime(radTrack, ms);
        if (typeof s === 'number') vars['borderRadius'] = round3(s);
      }
      if (fillTrack !== undefined && liveNode?.type !== 'path') {
        const s = sampleChannelTrackAtTime(fillTrack, ms);
        if (typeof s === 'string') {
          vars[liveNode?.type === 'text' ? 'color' : 'backgroundColor'] =
            liveNode?.type === 'text' ? s : applyNodeFillOpacity(s, liveNode);
        }
      }
      if ((strokeTrack !== undefined || strokeWidthTrack !== undefined) && liveNode?.type !== 'path' && liveNode?.type !== 'text') {
        const scRaw = strokeTrack !== undefined ? sampleChannelTrackAtTime(strokeTrack, ms) : liveNode?.strokes[0]?.color ?? '#FFFFFF';
        const swRaw = strokeWidthTrack !== undefined ? sampleChannelTrackAtTime(strokeWidthTrack, ms) : liveNode?.strokes[0]?.width ?? 1;
        const sc = typeof scRaw === 'string' ? applyNodeStrokeOpacity(scRaw, liveNode) : null;
        const sw = typeof swRaw === 'number' && Number.isFinite(swRaw) ? Math.max(0, round3(swRaw)) : null;
        if (isOutsideStroke && sc !== null) {
          const ringW = sw ?? Math.max(0, liveNode?.strokes[0]?.width ?? 1);
          vars['boxShadow'] = ringW > 0 ? `0 0 0 ${ringW}px ${sc}` : 'none';
        } else {
          if (sc !== null) vars['borderColor'] = sc;
          if (sw !== null) vars['borderWidth'] = sw;
        }
      }
      return vars;
    };

    const buildPathPaintAt = (ms: number): Record<string, unknown> | null => {
      if (liveNode?.type !== 'path') return null;
      const pv: Record<string, unknown> = {};
      if (fillTrack !== undefined) {
        const s = sampleChannelTrackAtTime(fillTrack, ms);
        if (typeof s === 'string') pv['fill'] = applyNodeFillOpacity(s, liveNode);
      }
      if (strokeTrack !== undefined) {
        const s = sampleChannelTrackAtTime(strokeTrack, ms);
        if (typeof s === 'string') pv['stroke'] = applyNodeStrokeOpacity(s, liveNode);
      }
      if (strokeWidthTrack !== undefined) {
        const s = sampleChannelTrackAtTime(strokeWidthTrack, ms);
        if (typeof s === 'number' && Number.isFinite(s)) pv['strokeWidth'] = Math.max(0, round3(s));
      }
      return Object.keys(pv).length > 0 ? pv : null;
    };

    lines.push(`  // Layer: ${layerName}`);
    if (inMs > 0) {
      lines.push(`  tl.set(q('${selector}'), { autoAlpha: 0 }, 0);`);
      lines.push(`  tl.set(q('${selector}'), { autoAlpha: 1 }, ${round3(inMs / 1000)});`);
    }

    const startVars = buildVarsAt(stops[0]!);
    if (Object.keys(startVars).length > 0) {
      lines.push(`  tl.set(q('${selector}'), ${JSON.stringify(startVars)}, ${round3(stops[0]! / 1000)});`);
    }
    const startPathPaint = buildPathPaintAt(stops[0]!);
    if (startPathPaint !== null) {
      lines.push(`  tl.set(q('${selector} path'), ${JSON.stringify(startPathPaint)}, ${round3(stops[0]! / 1000)});`);
    }

    for (let i = 1; i < stops.length; i++) {
      const prevMs = stops[i - 1]!;
      const currMs = stops[i]!;
      const segDurSec = round3(Math.max(0.01, (currMs - prevMs) / 1000));
      const segKf = nodeTracks
        .map((tr) => tr.keyframes.find((k) => Math.abs(k.timeMs - currMs) <= 2))
        .find((k) => k !== undefined);
      const currVars = buildVarsAt(currMs);
      if (Object.keys(currVars).length > 0) {
        const toVars = {
          ...currVars,
          duration: segDurSec,
          ease: formatGsapEase(segKf),
        };
        lines.push(`  tl.to(q('${selector}'), ${JSON.stringify(toVars)}, ${round3(prevMs / 1000)});`);
      }
      const currPathPaint = buildPathPaintAt(currMs);
      if (currPathPaint !== null) {
        const toPathVars = {
          ...currPathPaint,
          duration: segDurSec,
          ease: formatGsapEase(segKf),
        };
        lines.push(`  tl.to(q('${selector} path'), ${JSON.stringify(toPathVars)}, ${round3(prevMs / 1000)});`);
      }
    }

    if (outMs < durationMs) {
      lines.push(`  tl.set(q('${selector}'), { autoAlpha: 0 }, ${round3(outMs / 1000)});`);
    }
    lines.push(``);
  }

  lines.push(`  return tl;`);
  lines.push(`}`);
  return lines.join('\n') + '\n';
}

