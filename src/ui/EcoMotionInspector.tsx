import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useModesI18n } from './i18n-modes';
import type {
  CornerRadii,
  DocumentStore,
  GradientPaint,
  MotionChannelKeyframe,
  MotionChannelValue,
  MotionPresetId,
  MotionPropertyChannel,
  NodeId,
  NodeMap,
  NodePatch,
  SceneNode,
  SolidPaint,
  Stroke,
} from '../engine';
import {
  applyPresetBlockToSelection,
  applyPresetBlockToStore,
  extractChannelValue,
  getClipChannelTracks,
  getClipPresetBlocks,
  getMotionClip,
  gradientFromSolid,
  isGradientPaintValue,
  MOTION_PRESETS,
  paintCss,
  sampleChannelTrackAtTime,
} from '../engine';
import { DiamondKeyIcon, PresetGlyph } from './EcoMotionIcons';
import { PaintRow, ScrubBatchContext, useScrubTransactions } from './fields';
import { FillPaintControls } from './FillPaintControls';
import { useDocument } from './useDocument';

export type EcoMotionInspectorSection = 'all' | 'transform' | 'appearance' | 'presets';

export interface ActivePresetDragTarget {
  readonly zone: 'timeline-layer' | 'timeline-empty' | 'graph' | 'stage-layer';
  readonly layerNodeId: NodeId;
  readonly layerName: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly extendedClipDurationMs: number | null;
}

export interface ActivePresetDrag {
  readonly presetId: MotionPresetId;
  readonly clientX: number;
  readonly clientY: number;
  readonly dropTarget: ActivePresetDragTarget | null;
}

export interface EcoMotionInspectorProps {
  readonly store: DocumentStore;
  readonly targetNodeId: NodeId | null;
  readonly activeClipId: string | undefined;
  readonly track: 'forward' | 'reverse';
  readonly playheadMs: number;
  readonly selection: readonly NodeId[];
  readonly evaluatedNodes: NodeMap;
  readonly autoKey?: boolean;
  readonly activeSection?: EcoMotionInspectorSection;
  readonly activePresetDrag?: ActivePresetDrag | null;
  readonly suppressPresetClickRef?: { current: boolean };
  readonly onStartPresetDrag?: (presetId: MotionPresetId, clientX: number, clientY: number) => void;
  readonly onOpenGraphEditor?: () => void;
  readonly onPreviewPreset?: () => void;
}

const KEY_TIME_EPS = 5;

function findExactKf(
  keyframes: readonly MotionChannelKeyframe[],
  timeMs: number,
): MotionChannelKeyframe | undefined {
  return keyframes.find((k) => Math.abs(k.timeMs - timeMs) <= KEY_TIME_EPS);
}

/**
 * Unified Studio numeric input matching Design's NumberField:
 * - Drag vertically on the label or unit (`ns-resize`, up = increase, Shift ×10, Alt ×0.1)
 * - Clean local text draft while typing; commits ONLY when edited, capturing playhead time at focus.
 */
export function ScrubNumberField({
  label,
  ariaLabel,
  value,
  playheadMs,
  unit,
  min,
  max,
  step = 1,
  compact = false,
  testId,
  onCommit,
}: {
  readonly label: string;
  readonly ariaLabel: string;
  readonly value: number;
  readonly playheadMs: number;
  readonly unit?: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly compact?: boolean;
  readonly testId?: string;
  readonly onCommit: (next: number, atTimeMs?: number) => void;
}) {
  const batch = useContext(ScrubBatchContext);
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const scrubRef = useRef<{ readonly startY: number; readonly startVal: number; moved: boolean } | null>(null);
  const dirtyRef = useRef(false);
  const skipBlurRef = useRef(false);
  const focusTimeRef = useRef<number>(playheadMs);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const batchRef = useRef(batch);
  batchRef.current = batch;

  const formatted = String(Math.round(value * 10) / 10);

  useEffect(() => {
    if (!scrubbing) return;
    const handleMove = (event: PointerEvent) => {
      const s = scrubRef.current;
      if (s === null) return;
      const dy = s.startY - event.clientY; // up = increase
      if (!s.moved) {
        if (Math.abs(dy) < 2) return;
        s.moved = true;
        batchRef.current?.begin(`Scrub ${ariaLabel}`);
      }
      const mult = event.shiftKey ? 10 : event.altKey ? 0.1 : 1;
      let next = s.startVal + dy * step * mult;
      if (min !== undefined) next = Math.max(min, next);
      if (max !== undefined) next = Math.min(max, next);
      onCommitRef.current(Math.round(next * 10) / 10);
    };
    const handleUp = () => {
      const wasMoved = scrubRef.current?.moved === true;
      scrubRef.current = null;
      setScrubbing(false);
      if (wasMoved) {
        batchRef.current?.end();
      }
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [scrubbing, min, max, step, ariaLabel]);

  const commitDraft = (raw: string, force = false) => {
    const wasDirty =
      dirtyRef.current || (draftRef.current !== null && raw.trim() !== formatted);
    dirtyRef.current = false;
    draftRef.current = null;
    setDraft(null);
    if (!force && !wasDirty) return;
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed)) return;
    let next = parsed;
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    onCommitRef.current(next, focusTimeRef.current);
  };

  return (
    <div
      className={`em-recessed-field${scrubbing ? ' is-scrubbing' : ''}${compact ? ' is-compact' : ''}`}
    >
      {label !== '' ? (
        <span
          className="em-scrub-label"
          title={`Drag up/down to adjust ${ariaLabel} · Shift ×10 · Alt ×0.1`}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            scrubRef.current = { startY: event.clientY, startVal: value, moved: false };
            setScrubbing(true);
          }}
        >
          {label}
        </span>
      ) : null}
      <input
        type="text"
        inputMode="decimal"
        className="em-recessed-input"
        data-testid={testId}
        aria-label={ariaLabel}
        value={draft ?? formatted}
        onFocus={(e) => {
          dirtyRef.current = false;
          skipBlurRef.current = false;
          focusTimeRef.current = playheadMs;
          draftRef.current = formatted;
          setDraft(formatted);
          e.currentTarget.select();
        }}
        onChange={(e) => {
          dirtyRef.current = true;
          draftRef.current = e.target.value;
          setDraft(e.target.value);
        }}
        onBlur={(e) => {
          if (skipBlurRef.current) {
            skipBlurRef.current = false;
            return;
          }
          commitDraft(e.target.value, false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            skipBlurRef.current = true;
            commitDraft(e.currentTarget.value, true);
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            dirtyRef.current = false;
            skipBlurRef.current = true;
            draftRef.current = null;
            setDraft(null);
            e.currentTarget.blur();
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const delta = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : step);
            let next = value + delta;
            if (min !== undefined) next = Math.max(min, next);
            if (max !== undefined) next = Math.min(max, next);
            const rounded = Math.round(next * 10) / 10;
            dirtyRef.current = false;
            onCommitRef.current(rounded, focusTimeRef.current);
            draftRef.current = String(rounded);
            setDraft(String(rounded));
          }
        }}
      />
      {unit !== undefined ? (
        <span
          className="em-field-unit is-scrubbable"
          title={`Drag up/down to adjust ${ariaLabel} · Shift ×10 · Alt ×0.1`}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            scrubRef.current = { startY: event.clientY, startVal: value, moved: false };
            setScrubbing(true);
          }}
        >
          {unit}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Dedicated Right Motion Inspector for EcoMotion:
 * scrubbable pro numeric controls, tactile 3-state keyframe diamonds,
 * Key Transform & Clear actions, and One-Click Motion Presets with instant playback.
 */
export function EcoMotionInspector({
  store,
  targetNodeId,
  activeClipId,
  track,
  playheadMs,
  selection,
  evaluatedNodes,
  autoKey = false,
  activeSection = 'all',
  activePresetDrag = null,
  suppressPresetClickRef,
  onStartPresetDrag,
  onOpenGraphEditor,
  onPreviewPreset,
}: EcoMotionInspectorProps) {
  const { m, dir, isRtl } = useModesI18n();
  const doc = useDocument(store);
  const scrubBatch = useScrubTransactions(store);
  const lastGradientRef = useRef<Map<string, GradientPaint>>(new Map());
  const lastFillRef = useRef<Map<string, SolidPaint | GradientPaint>>(new Map());
  const lastStrokeRef = useRef<Map<string, Stroke>>(new Map());
  const [presetStaggerMs, setPresetStaggerMs] = useState<number>(60);

  const selectedNodeIds = useMemo(
    () => selection.filter((id) => doc.nodes[id] !== undefined),
    [selection, doc.nodes],
  );
  const isMultiSelect = selectedNodeIds.length > 1;
  const selectedId = selectedNodeIds.length > 0 ? selectedNodeIds[0]! : null;
  const baseNode: SceneNode | undefined =
    selectedId !== null ? doc.nodes[selectedId] : undefined;
  const liveNode: SceneNode | undefined =
    selectedId !== null ? (evaluatedNodes[selectedId] ?? baseNode) : undefined;

  const timeline = targetNodeId !== null ? doc.nodes[targetNodeId]?.motion : undefined;
  const activeClip = useMemo(
    () => (timeline !== undefined ? getMotionClip(timeline, activeClipId) : undefined),
    [timeline, activeClipId],
  );
  const channelTracks = useMemo(
    () => (activeClip !== undefined ? (getClipChannelTracks(activeClip, track) ?? []) : []),
    [activeClip, track],
  );
  const presetBlocks = useMemo(
    () => (activeClip !== undefined ? (getClipPresetBlocks(activeClip, track) ?? []) : []),
    [activeClip, track],
  );

  const getChannelStatus = useCallback(
    (channel: MotionPropertyChannel) => {
      if (selectedId === null) {
        return { hasTrack: false, exactKf: undefined as MotionChannelKeyframe | undefined };
      }
      const tr = channelTracks.find((t) => t.nodeId === selectedId && t.channel === channel);
      if (tr === undefined || tr.keyframes.length === 0) {
        return { hasTrack: false, exactKf: undefined as MotionChannelKeyframe | undefined };
      }
      return {
        hasTrack: true,
        trackId: tr.id,
        exactKf: findExactKf(tr.keyframes, playheadMs),
      };
    },
    [selectedId, channelTracks, playheadMs],
  );

  const toggleChannelKeyframe = useCallback(
    (channel: MotionPropertyChannel) => {
      if (
        targetNodeId === null ||
        activeClip === undefined ||
        selectedId === null ||
        liveNode === undefined ||
        baseNode === undefined
      ) {
        return;
      }
      const status = getChannelStatus(channel);
      if (status.exactKf !== undefined && status.trackId !== undefined) {
        store.removeMotionChannelKeyframe(
          targetNodeId,
          status.trackId,
          status.exactKf.id,
          activeClip.id,
          track,
        );
        return;
      }
      const liveVal = extractChannelValue(liveNode, channel);
      const baseVal = extractChannelValue(baseNode, channel);
      if (liveVal === null || baseVal === null) return;
      store.upsertMotionChannelKeyframe(
        targetNodeId,
        {
          targetNodeId: selectedId,
          channel,
          timeMs: playheadMs,
          value: liveVal,
          seedBaseValue: baseVal,
        },
        activeClip.id,
        track,
      );
    },
    [targetNodeId, activeClip, selectedId, liveNode, baseNode, getChannelStatus, store, playheadMs, track],
  );

  const setChannelValue = useCallback(
    (channel: MotionPropertyChannel, nextValue: MotionChannelValue, atTimeMs?: number) => {
      if (selectedId === null || baseNode === undefined) return;
      const targetTimeMs = atTimeMs ?? playheadMs;
      const status = getChannelStatus(channel);
      const parentNode = baseNode.parent !== null ? doc.nodes[baseNode.parent] : undefined;
      const isInFlowAutoLayoutChild =
        parentNode?.type === 'frame' &&
        (parentNode.layoutMode ?? 'none') !== 'none' &&
        baseNode.layoutPositioning !== 'absolute';

      // Already-animated channel, OR Auto-Key armed (at 0ms OR > 0ms), OR pure animation channel (`textReveal`),
      // OR X/Y on an in-flow Auto Layout child (where Design X/Y is locked by layout flow, so motion channels take over cleanly):
      if (
        targetNodeId !== null &&
        (status.hasTrack ||
          autoKey ||
          channel === 'textReveal' ||
          (isInFlowAutoLayoutChild && (channel === 'x' || channel === 'y')))
      ) {
        let resolvedClipId = activeClip?.id;
        if (resolvedClipId === undefined && (autoKey || channel === 'textReveal') && doc.nodes[targetNodeId] !== undefined) {
          const createdTl = store.createChannelMotionTimeline(targetNodeId);
          resolvedClipId = getMotionClip(createdTl).id;
        }
        if (resolvedClipId !== undefined) {
          const baseVal = extractChannelValue(baseNode, channel);
          store.upsertMotionChannelKeyframe(
            targetNodeId,
            {
              targetNodeId: selectedId,
              channel,
              timeMs: targetTimeMs,
              value: nextValue,
              ...(baseVal !== null ? { seedBaseValue: baseVal } : {}),
            },
            resolvedClipId,
            track,
          );
          return;
        }
      }

      // Un-animated static channel: edit base Design property cleanly without polluting timeline
      let patch: NodePatch | null = null;
      if (channel === 'x' && typeof nextValue === 'number') {
        patch = { position: { ...baseNode.position, x: nextValue } };
      } else if (channel === 'y' && typeof nextValue === 'number') {
        patch = { position: { ...baseNode.position, y: nextValue } };
      } else if (channel === 'width' && typeof nextValue === 'number') {
        patch = { size: { ...baseNode.size, width: Math.max(1, nextValue) } };
      } else if (channel === 'height' && typeof nextValue === 'number') {
        patch = { size: { ...baseNode.size, height: Math.max(1, nextValue) } };
      } else if (channel === 'rotation' && typeof nextValue === 'number') {
        patch = { rotation: nextValue };
      } else if (channel === 'opacity' && typeof nextValue === 'number') {
        patch = { opacity: Math.max(0, Math.min(1, nextValue)) };
      } else if (channel === 'cornerRadius' && typeof nextValue === 'number') {
        patch = { cornerRadius: Math.max(0, nextValue) };
      } else if (channel === 'stroke' && typeof nextValue === 'string' && baseNode.type !== 'text' && baseNode.type !== 'group') {
        const first = baseNode.strokes[0];
        const nextFirst =
          first !== undefined
            ? { ...first, color: nextValue }
            : { color: nextValue, width: 2, align: 'center' as const };
        patch = {
          strokes:
            baseNode.strokes.length === 0
              ? [nextFirst]
              : [nextFirst, ...baseNode.strokes.slice(1)],
        };
      } else if (channel === 'strokeWidth' && typeof nextValue === 'number' && baseNode.type !== 'text' && baseNode.type !== 'group') {
        const w = Math.max(0, nextValue);
        const first = baseNode.strokes[0];
        patch = {
          strokes:
            first !== undefined
              ? [{ ...first, width: w }, ...baseNode.strokes.slice(1)]
              : w > 0
                ? [{ color: '#FFFFFF', width: w, align: 'center' as const }]
                : [],
        };
      } else if (channel === 'letterSpacing' && typeof nextValue === 'number' && baseNode.type === 'text') {
        patch = { letterSpacing: nextValue } as NodePatch;
      } else if (channel === 'fill' && typeof nextValue === 'string') {
        if (baseNode.type === 'text') {
          patch = { color: nextValue } as NodePatch;
        } else {
          const first = baseNode.fills[0];
          const nextFirst =
            first !== undefined && first.type === 'solid'
              ? { ...first, color: nextValue }
              : { type: 'solid' as const, color: nextValue, opacity: first?.opacity ?? 1 };
          patch = {
            fills:
              baseNode.fills.length === 0
                ? [nextFirst]
                : [nextFirst, ...baseNode.fills.slice(1)],
          };
        }
      } else if (channel === 'fill' && isGradientPaintValue(nextValue)) {
        if (baseNode.type === 'text') {
          patch = { color: nextValue.stops[0]?.color ?? '#7C5CFF' } as NodePatch;
        } else {
          const cloned = JSON.parse(JSON.stringify(nextValue)) as GradientPaint;
          patch = {
            fills:
              baseNode.fills.length === 0 ? [cloned] : [cloned, ...baseNode.fills.slice(1)],
          };
        }
      } else if (
        channel === 'shadow' &&
        typeof nextValue === 'object' &&
        nextValue !== null &&
        'blur' in nextValue
      ) {
        patch = {
          effects: {
            ...baseNode.effects,
            dropShadow: {
              color: nextValue.color,
              opacity: nextValue.opacity,
              x: nextValue.x,
              y: nextValue.y,
              blur: nextValue.blur,
              visible: nextValue.visible,
            },
          },
        };
      } else if (channel === 'layerBlur' && typeof nextValue === 'number') {
        const radius = Math.max(0, nextValue);
        patch = {
          effects: {
            ...baseNode.effects,
            layerBlur: { radius, visible: true },
          },
        };
      } else if (channel === 'backgroundBlur' && typeof nextValue === 'number') {
        const radius = Math.max(0, nextValue);
        patch = {
          effects: {
            ...baseNode.effects,
            backgroundBlur: {
              ...(baseNode.effects?.backgroundBlur ?? {}),
              radius,
              visible: true,
            },
          },
        };
      }
      if (patch !== null) {
        store.update(selectedId, patch, 'Edit property');
      }
    },
    [
      selectedId,
      baseNode,
      doc.nodes,
      getChannelStatus,
      targetNodeId,
      activeClip,
      autoKey,
      store,
      playheadMs,
      track,
    ],
  );

  const handleKeyAllTransform = useCallback(() => {
    if (
      targetNodeId === null ||
      activeClip === undefined ||
      selectedId === null ||
      liveNode === undefined ||
      baseNode === undefined
    ) {
      return;
    }
    const transformChannels: readonly MotionPropertyChannel[] = ['x', 'y', 'width', 'height', 'rotation'];
    store.transact('Key Transform', () => {
      for (const ch of transformChannels) {
        const liveVal = extractChannelValue(liveNode, ch);
        const baseVal = extractChannelValue(baseNode, ch);
        if (liveVal === null || baseVal === null) continue;
        store.upsertMotionChannelKeyframe(
          targetNodeId,
          {
            targetNodeId: selectedId,
            channel: ch,
            timeMs: playheadMs,
            value: liveVal,
            seedBaseValue: baseVal,
          },
          activeClip.id,
          track,
        );
      }
    });
  }, [targetNodeId, activeClip, selectedId, liveNode, baseNode, store, playheadMs, track]);

  const handleClearLayerAnimation = useCallback(() => {
    if (targetNodeId === null || activeClip === undefined || selectedId === null) return;
    store.clearNodeMotionChannels(targetNodeId, selectedId, activeClip.id, track);
  }, [targetNodeId, activeClip, selectedId, store, track]);

  const handleApplyPreset = useCallback(
    (presetId: MotionPresetId) => {
      if (suppressPresetClickRef?.current === true) {
        suppressPresetClickRef.current = false;
        return;
      }
      if (
        targetNodeId === null ||
        activeClip === undefined ||
        selectedNodeIds.length === 0
      ) {
        return;
      }
      if (selectedNodeIds.length > 1) {
        const batchRes = applyPresetBlockToSelection(store, {
          targetNodeId,
          layerNodeIds: selectedNodeIds,
          clipId: activeClip.id,
          track,
          presetId,
          staggerMs: presetStaggerMs,
        });
        if (batchRes.applied) {
          onPreviewPreset?.();
        }
        return;
      }
      const res = applyPresetBlockToStore(store, {
        targetNodeId,
        layerNodeId: selectedNodeIds[0]!,
        clipId: activeClip.id,
        track,
        presetId,
        mode: 'click',
      });
      if (res.applied) {
        // Immediately play live preview so the designer feels the preset right away!
        onPreviewPreset?.();
      }
    },
    [
      targetNodeId,
      activeClip,
      selectedNodeIds,
      presetStaggerMs,
      store,
      track,
      onPreviewPreset,
      suppressPresetClickRef,
    ],
  );

  const renderDiamondBtn = (channel: MotionPropertyChannel, label: string) => {
    const status = getChannelStatus(channel);
    const stateClass =
      status.exactKf !== undefined
        ? ' is-keyed'
        : status.hasTrack
          ? ' is-animated'
          : '';
    return (
      <button
        type="button"
        className={`em-diamond-btn${stateClass}`}
        data-testid={`em-key-${channel}`}
        aria-label={
          status.exactKf !== undefined
            ? `Remove ${label} keyframe at ${Math.round(playheadMs)}ms`
            : `Keyframe ${label} at ${Math.round(playheadMs)}ms`
        }
        title={
          status.exactKf !== undefined
            ? `Remove ${label} keyframe @ ${Math.round(playheadMs)}ms`
            : status.hasTrack
              ? `Animated channel · click to add keyframe @ ${Math.round(playheadMs)}ms`
              : `Click to animate ${label} @ ${Math.round(playheadMs)}ms`
        }
        disabled={targetNodeId === null || activeClip === undefined}
        onClick={() => toggleChannelKeyframe(channel)}
      >
        <DiamondKeyIcon size={11} filled={status.exactKf !== undefined || status.hasTrack} />
      </button>
    );
  };

  const rawFillVal = liveNode !== undefined ? extractChannelValue(liveNode, 'fill') : null;
  const activeGradient: GradientPaint | null =
    rawFillVal !== null && isGradientPaintValue(rawFillVal) ? rawFillVal : null;
  const activeSolidHex = (() => {
    if (activeGradient !== null) {
      return (activeGradient.stops[0]?.color ?? '#7C5CFF').toUpperCase();
    }
    if (typeof rawFillVal !== 'string') return '#7C5CFF';
    const trimmed = rawFillVal.trim();
    if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
      return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`.toUpperCase();
    }
    return trimmed.toUpperCase();
  })();

  const renderPresetLibrary = (hasLayerSelected: boolean) => (
    <section className="em-insp-section is-last">
      <div className="em-side-section-head">
        <span className="em-side-heading">{m.emMotionPresets}</span>
        {onOpenGraphEditor !== undefined ? (
          <button type="button" className="em-link-btn" onClick={onOpenGraphEditor}>
            {m.emCurveGraph}
          </button>
        ) : null}
      </div>
      <p className="em-preset-drag-hint" data-testid="em-preset-drag-hint">
        {isMultiSelect
          ? `Click to apply to all ${selectedNodeIds.length} selected layers${presetStaggerMs > 0 ? ` (+${presetStaggerMs}ms stagger)` : ' in sync'}`
          : hasLayerSelected
            ? m.emPresetHintLayer
            : m.emPresetHintEmpty}
      </p>
      {isMultiSelect ? (
        <div className="em-preset-stagger-bar" data-testid="em-preset-stagger-bar" role="group" aria-label={m.emStagger}>
          <span className="em-preset-stagger-label">{m.emStagger}</span>
          <div className="em-preset-stagger-opts">
            {([0, 60, 100, 150] as const).map((ms) => (
              <button
                key={ms}
                type="button"
                className={`em-preset-stagger-btn${presetStaggerMs === ms ? ' is-active' : ''}`}
                aria-pressed={presetStaggerMs === ms}
                onClick={() => setPresetStaggerMs(ms)}
              >
                {ms === 0 ? 'Sync' : `+${ms}ms`}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="em-preset-grid" data-testid="ecomotion-presets">
        {MOTION_PRESETS.map((preset) => {
          const detail =
            preset.id === 'pop-in' && activeClip?.trigger === 'press'
              ? 'Spring squish'
              : preset.id === 'pop-in' && activeClip?.trigger === 'hover'
                ? 'Spring hover lift'
                : preset.detail;
          const isDraggingThis = activePresetDrag?.presetId === preset.id;
          const canDrag = targetNodeId !== null && activeClip !== undefined;
          const canClick = canDrag && hasLayerSelected;
          return (
            <button
              key={preset.id}
              type="button"
              className={`em-preset-card is-cat-${preset.category}${isDraggingThis ? ' is-dragging' : ''}${
                canDrag ? ' is-draggable' : ''
              }`}
              data-testid={`em-preset-${preset.id}`}
              disabled={!canDrag}
              title={
                canClick
                  ? `${preset.label} · Click to apply at 0ms, or drag onto timeline to place at any timestamp`
                  : canDrag
                    ? `${preset.label} · Drag onto any timeline row or Stage Layer to place`
                    : 'Create or select an animation clip first'
              }
              onPointerDown={(event) => {
                if (event.button !== 0 || !canDrag) return;
                onStartPresetDrag?.(preset.id, event.clientX, event.clientY);
              }}
              onClick={() => {
                if (canClick) {
                  handleApplyPreset(preset.id);
                }
              }}
            >
              <span className="em-preset-glyph">
                <PresetGlyph id={preset.id} />
              </span>
              <span className="em-preset-copy">
                <span className="em-preset-name">{preset.label}</span>
                <span className="em-preset-detail">{detail}</span>
              </span>
              <span className="em-preset-grip" aria-hidden="true">
                ⋮⋮
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );

  if (liveNode === undefined || baseNode === undefined) {
    if (activeSection === 'presets' && activeClip !== undefined) {
      return (
        <ScrubBatchContext.Provider value={scrubBatch}>
          <div className="em-inspector" data-testid="ecomotion-inspector" data-section={activeSection}>
            <div className="em-inspector-head">
              <div className="em-inspector-layer-meta">
                <span className="em-inspector-layer-name">Motion Library</span>
                <span className="em-inspector-layer-sub">Drag onto any layer or timeline</span>
              </div>
            </div>
            {renderPresetLibrary(false)}
          </div>
        </ScrubBatchContext.Provider>
      );
    }
    return (
      <div className="em-inspector-empty" data-testid="ecomotion-inspector">
        <p className="em-inspector-empty-title">Select a layer to animate</p>
        <p className="em-inspector-empty-copy">
          Click any layer on the canvas or in Stage Layers to keyframe properties, scrub values, or
          apply a motion preset.
        </p>
      </div>
    );
  }

  const canUseGradient = liveNode.type !== 'text';
  const currentSolidOpacity =
    liveNode.type !== 'text' && liveNode.fills[0] !== undefined ? liveNode.fills[0].opacity : 1;
  const currentFillPaint: SolidPaint | GradientPaint =
    activeGradient !== null
      ? activeGradient
      : {
          type: 'solid',
          color: activeSolidHex.startsWith('#') ? activeSolidHex : '#7C5CFF',
          opacity: currentSolidOpacity,
        };

  const handleSwitchFillType = (nextType: 'solid' | 'gradient') => {
    if (nextType === 'solid') {
      if (activeGradient !== null) {
        lastGradientRef.current.set(liveNode.id, activeGradient);
        const hex = (activeGradient.stops[0]?.color ?? '#7C5CFF').toUpperCase();
        setChannelValue('fill', hex);
      }
      return;
    }
    if (!canUseGradient || activeGradient !== null) return;
    const remembered = lastGradientRef.current.get(liveNode.id);
    const seedGrad =
      remembered ??
      gradientFromSolid({
        type: 'solid',
        color: activeSolidHex.startsWith('#') ? activeSolidHex : '#7C5CFF',
        opacity: 1,
      });
    setChannelValue('fill', seedGrad);
  };

  const animatedCount = channelTracks.filter((t) => t.nodeId === liveNode.id).length;
  const layerPresetCount = presetBlocks.filter((b) => b.nodeId === liveNode.id).length;
  const totalAnimatedCount = animatedCount + layerPresetCount;
  const showTransform = activeSection === 'all' || activeSection === 'transform';
  const showAppearance = activeSection === 'all' || activeSection === 'appearance';
  const showPresets = activeSection === 'all' || activeSection === 'presets';

  const supportsCornerRadius =
    liveNode.type === 'rect' ||
    liveNode.type === 'frame' ||
    liveNode.type === 'image';
  const supportsIndependentCorners =
    liveNode.type === 'rect' || liveNode.type === 'frame' || liveNode.type === 'image';
  const independentCorners = supportsIndependentCorners && baseNode.cornerRadii !== undefined;
  const maxCornerRadius = Math.max(0, Math.floor(Math.min(liveNode.size.width, liveNode.size.height) / 2));
  const perCorner: CornerRadii = baseNode.cornerRadii ?? [
    liveNode.cornerRadius,
    liveNode.cornerRadius,
    liveNode.cornerRadius,
    liveNode.cornerRadius,
  ];

  const handleToggleIndependentCorners = () => {
    if (!supportsIndependentCorners || selectedId === null) return;
    if (independentCorners) {
      const avg = Math.round((perCorner[0] + perCorner[1] + perCorner[2] + perCorner[3]) / 4);
      store.update(
        selectedId,
        { cornerRadius: avg, cornerRadii: undefined },
        'Uniform corner radius',
      );
    } else {
      const r = Math.max(0, Math.min(maxCornerRadius, liveNode.cornerRadius));
      store.update(selectedId, { cornerRadii: [r, r, r, r] }, 'Independent corners');
    }
  };

  const handleCornerRadiiChange = (index: 0 | 1 | 2 | 3, nextVal: number) => {
    if (!supportsIndependentCorners || selectedId === null) return;
    const clamped = Math.max(0, Math.min(maxCornerRadius, nextVal));
    const nextRadii: [number, number, number, number] = [
      perCorner[0],
      perCorner[1],
      perCorner[2],
      perCorner[3],
    ];
    nextRadii[index] = clamped;
    store.update(selectedId, { cornerRadii: nextRadii }, 'Edit corner radius');
  };

  const liveShadow = liveNode.effects?.dropShadow ?? {
    color: '#000000',
    opacity: 0.35,
    x: 0,
    y: 8,
    blur: 20,
    visible: false,
  };
  const liveLayerBlur = liveNode.effects?.layerBlur ?? {
    radius: 0,
    visible: false,
  };
  const liveBgBlur = liveNode.effects?.backgroundBlur ?? {
    radius: 0,
    visible: false,
    brightness: 100,
    saturation: 100,
    opacity: 100,
  };
  const supportsGlassBlur = liveNode.type !== 'text' && liveNode.type !== 'line';

  const updateBaseBackgroundBlurMeta = (
    patch: { readonly brightness?: number; readonly saturation?: number; readonly opacity?: number },
  ) => {
    if (selectedId === null) return;
    store.update(
      selectedId,
      {
        effects: {
          ...baseNode.effects,
          backgroundBlur: {
            radius: liveBgBlur.radius > 0 ? liveBgBlur.radius : 12,
            visible: liveBgBlur.visible,
            brightness: patch.brightness ?? liveBgBlur.brightness ?? 100,
            saturation: patch.saturation ?? liveBgBlur.saturation ?? 100,
            opacity: patch.opacity ?? liveBgBlur.opacity ?? 100,
          },
        },
      },
      'Edit glass effect',
    );
  };

  return (
    <ScrubBatchContext.Provider value={scrubBatch}>
    <div className={`em-inspector${isRtl ? ' is-rtl' : ''}`} dir={dir} data-testid="ecomotion-inspector" data-section={activeSection}>
      {/* Selected Layer Header */}
      <div className="em-inspector-head">
        <div className="em-inspector-layer-meta">
          <strong className="em-inspector-layer-name">
            {isMultiSelect ? `${selectedNodeIds.length} ${m.emLayersSelected}` : liveNode.name}
          </strong>
          <span className="em-inspector-layer-sub">
            {isMultiSelect
              ? `${m.emMultiSelect} · ${Math.round(playheadMs)}ms`
              : totalAnimatedCount > 0
                ? `${[
                    layerPresetCount > 0
                      ? `${layerPresetCount} ${layerPresetCount === 1 ? 'preset' : 'presets'}`
                      : null,
                    animatedCount > 0 ? `${animatedCount} ch` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')} · ${Math.round(playheadMs)}ms`
                : m.emNotAnimated}
          </span>
        </div>
        <div className="em-inspector-head-actions">
          {totalAnimatedCount > 0 ? (
            <button
              type="button"
              className="em-clear-btn"
              title="Remove all presets and animation channels from this layer"
              onClick={handleClearLayerAnimation}
            >
              {m.emClear}
            </button>
          ) : null}
          <button
            type="button"
            className="em-key-all-btn"
            disabled={targetNodeId === null || activeClip === undefined}
            onClick={handleKeyAllTransform}
            title="Keyframe X, Y, W, H, and Rotation at playhead (K)"
          >
            {m.emKeyTransform}
          </button>
        </div>
      </div>

      {/* Transform Channels (Scrubbable Pro Fields) */}
      {showTransform ? (
        <section className={`em-insp-section${activeSection === 'transform' ? ' is-last' : ''}`}>
          <div className="em-side-section-head">
            <span className="em-side-heading">{m.emTransform}</span>
            <span className="em-side-hint">{m.emDragScrub}</span>
          </div>
          <div className="em-prop-grid">
            <div className="em-prop-row">
              {renderDiamondBtn('x', 'Position X')}
              <ScrubNumberField
                label="X"
                ariaLabel="Motion Position X"
                value={liveNode.position.x}
                playheadMs={playheadMs}
                onCommit={(v, t) => setChannelValue('x', v, t)}
              />
            </div>

            <div className="em-prop-row">
              {renderDiamondBtn('y', 'Position Y')}
              <ScrubNumberField
                label="Y"
                ariaLabel="Motion Position Y"
                value={liveNode.position.y}
                playheadMs={playheadMs}
                onCommit={(v, t) => setChannelValue('y', v, t)}
              />
            </div>

            <div className="em-prop-row">
              {renderDiamondBtn('width', 'Width')}
              <ScrubNumberField
                label="W"
                ariaLabel="Motion Width"
                value={liveNode.size.width}
                playheadMs={playheadMs}
                min={0}
                onCommit={(v, t) => setChannelValue('width', v, t)}
              />
            </div>

            <div className="em-prop-row">
              {renderDiamondBtn('height', 'Height')}
              <ScrubNumberField
                label="H"
                ariaLabel="Motion Height"
                value={liveNode.size.height}
                playheadMs={playheadMs}
                min={0}
                onCommit={(v, t) => setChannelValue('height', v, t)}
              />
            </div>

            <div className="em-prop-row is-full">
              {renderDiamondBtn('rotation', 'Rotation')}
              <ScrubNumberField
                label="Rotate"
                ariaLabel="Motion Rotation"
                value={liveNode.rotation}
                playheadMs={playheadMs}
                unit="°"
                onCommit={(v, t) => setChannelValue('rotation', v, t)}
              />
            </div>

            {targetNodeId !== null && activeClip !== undefined ? (() => {
              const layerBar = activeClip.layerBars?.[liveNode.id];
              const curAnchor = layerBar?.anchorPoint ?? { x: 0.5, y: 0.5 };
              const autoOrientOn = layerBar?.autoOrient === true;
              const presets: readonly { readonly x: number; readonly y: number; readonly label: string }[] = [
                { x: 0, y: 0, label: 'Top Left' },
                { x: 0.5, y: 0, label: 'Top Center' },
                { x: 1, y: 0, label: 'Top Right' },
                { x: 0, y: 0.5, label: 'Middle Left' },
                { x: 0.5, y: 0.5, label: 'Center' },
                { x: 1, y: 0.5, label: 'Middle Right' },
                { x: 0, y: 1, label: 'Bottom Left' },
                { x: 0.5, y: 1, label: 'Bottom Center' },
                { x: 1, y: 1, label: 'Bottom Right' },
              ];
              return (
                <div className="em-pivot-row">
                  <div className="em-anchor-wrap">
                    <span className="em-pivot-label">Pivot</span>
                    <div className="em-anchor-grid" role="group" aria-label="Anchor Point">
                      {presets.map((p) => {
                        const isActive =
                          Math.abs(curAnchor.x - p.x) < 0.05 && Math.abs(curAnchor.y - p.y) < 0.05;
                        return (
                          <button
                            key={p.label}
                            type="button"
                            className={`em-anchor-dot${isActive ? ' is-active' : ''}`}
                            aria-label={`Anchor ${p.label}`}
                            aria-pressed={isActive}
                            title={`Anchor: ${p.label}`}
                            onClick={() =>
                              store.setMotionLayerBar(
                                targetNodeId,
                                liveNode.id,
                                { anchorPoint: { x: p.x, y: p.y } },
                                activeClip.id,
                              )
                            }
                          />
                        );
                      })}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`em-orient-toggle${autoOrientOn ? ' is-active' : ''}`}
                    aria-pressed={autoOrientOn}
                    aria-label="Auto-Orient along motion path"
                    title="Auto-Orient along motion path"
                    onClick={() =>
                      store.setMotionLayerBar(
                        targetNodeId,
                        liveNode.id,
                        { autoOrient: !autoOrientOn },
                        activeClip.id,
                      )
                    }
                  >
                    Auto-Orient
                  </button>
                  {(() => {
                    const exactKfs = channelTracks
                      .filter((tr) => tr.nodeId === liveNode.id)
                      .flatMap((tr) => {
                        const kf = tr.keyframes.find((k) => Math.abs(k.timeMs - playheadMs) <= 8);
                        return kf !== undefined ? [{ trackId: tr.id, kf }] : [];
                      });
                    if (exactKfs.length === 0) return null;
                    const allHeld = exactKfs.every((item) => item.kf.hold === true);
                    return (
                      <button
                        type="button"
                        className={`em-hold-btn${allHeld ? ' is-active' : ''}`}
                        aria-pressed={allHeld}
                        aria-label="Toggle hold keyframe"
                        title={
                          allHeld
                            ? 'Hold (step) interpolation ON at playhead · Click for smooth'
                            : 'Toggle Hold (step) interpolation at playhead'
                        }
                        onClick={() => {
                          const nextHold = !allHeld;
                          store.transact(
                            nextHold ? 'Enable Hold Keyframe' : 'Disable Hold Keyframe',
                            () => {
                              for (const item of exactKfs) {
                                store.setMotionKeyframeHold(
                                  targetNodeId,
                                  item.trackId,
                                  item.kf.id,
                                  nextHold,
                                  activeClip.id,
                                  track,
                                );
                              }
                            },
                          );
                        }}
                      >
                        Hold
                      </button>
                    );
                  })()}
                </div>
              );
            })() : null}
          </div>
        </section>
      ) : null}

      {/* Appearance & Material Channels — Separated Cards matching Design */}
      {showAppearance ? (
        <section className={`em-insp-section${activeSection === 'appearance' ? ' is-last' : ''}`}>
          <div className="em-side-section-head">
            <span className="em-side-heading">{m.emMaterial}</span>
          </div>
          <div className="em-mat-cards">
            {/* Card 1: Fill */}
            {liveNode.type !== 'group' && liveNode.type !== 'line' && liveNode.type !== 'image'
              ? (() => {
                  const isTextLayer = liveNode.type === 'text';
                  const fillTrack = channelTracks.find(
                    (t) => t.nodeId === liveNode.id && t.channel === 'fill',
                  );
                  const fillAnimated = fillTrack !== undefined && fillTrack.keyframes.length > 0;
                  const fillTrackActive = fillAnimated && fillTrack.muted !== true;
                  const hasLiveFill = isTextLayer || liveNode.fills.length > 0;
                  const fillActive = isTextLayer
                    ? true
                    : hasLiveFill && liveNode.fills.some((f) => f.opacity > 0.001);
                  const fillOpen = isTextLayer || hasLiveFill || fillTrackActive;

                  const handleToggleFill = () => {
                    if (isTextLayer || baseNode.type === 'text') return;
                    if (fillActive) {
                      const sourcePaint = baseNode.fills[0] ?? liveNode.fills[0];
                      if (sourcePaint !== undefined) {
                        const rememberedPaint: SolidPaint | GradientPaint =
                          sourcePaint.type === 'gradient'
                            ? (JSON.parse(JSON.stringify(sourcePaint)) as GradientPaint)
                            : {
                                ...sourcePaint,
                                opacity: sourcePaint.opacity > 0.001 ? sourcePaint.opacity : 1,
                              };
                        lastFillRef.current.set(baseNode.id, rememberedPaint);
                      }
                      store.transact('Disable Fill', () => {
                        if (
                          targetNodeId !== null &&
                          activeClip !== undefined &&
                          fillTrack !== undefined &&
                          fillTrack.muted !== true
                        ) {
                          store.toggleMotionChannelMute(
                            targetNodeId,
                            fillTrack.id,
                            activeClip.id,
                            track,
                          );
                        }
                        store.update(baseNode.id, { fills: [] }, 'Disable Fill');
                      });
                    } else {
                      const existingPaint = baseNode.fills[0] ?? liveNode.fills[0];
                      const remembered = lastFillRef.current.get(baseNode.id);
                      const fallbackFill: SolidPaint = {
                        type: 'solid',
                        color: activeSolidHex.startsWith('#') ? activeSolidHex : '#7C5CFF',
                        opacity: 1,
                      };
                      const restored: SolidPaint | GradientPaint =
                        existingPaint !== undefined
                          ? existingPaint.type === 'gradient'
                            ? {
                                ...(JSON.parse(JSON.stringify(existingPaint)) as GradientPaint),
                                opacity: existingPaint.opacity > 0.001 ? existingPaint.opacity : 1,
                              }
                            : {
                                ...existingPaint,
                                opacity: existingPaint.opacity > 0.001 ? existingPaint.opacity : 1,
                              }
                          : remembered !== undefined
                            ? remembered.type === 'gradient'
                              ? (JSON.parse(JSON.stringify(remembered)) as GradientPaint)
                              : { ...remembered }
                            : fallbackFill;
                      store.transact('Enable Fill', () => {
                        if (
                          targetNodeId !== null &&
                          activeClip !== undefined &&
                          fillTrack !== undefined &&
                          fillTrack.muted === true
                        ) {
                          store.toggleMotionChannelMute(
                            targetNodeId,
                            fillTrack.id,
                            activeClip.id,
                            track,
                          );
                        }
                        store.update(baseNode.id, { fills: [restored] }, 'Enable Fill');
                      });
                    }
                  };

                  return (
                    <div
                      className={`em-mat-card em-fill-block${fillOpen ? ' is-open' : ''}`}
                      data-testid="em-fill-block"
                    >
                      <div className="em-mat-card-head">
                        {renderDiamondBtn('fill', 'Fill Color')}
                        <span className="em-mat-card-title">Fill</span>
                        <div className="em-mat-card-actions">
                          {canUseGradient && fillOpen ? (
                            <span className="em-fill-meta">
                              {Math.round(currentFillPaint.opacity * 100)}%
                            </span>
                          ) : null}
                          {!isTextLayer ? (
                            <button
                              type="button"
                              className={`em-effect-toggle${
                                fillActive ? ' is-on' : fillTrackActive ? ' is-animated' : ''
                              }`}
                              aria-pressed={fillActive}
                              aria-label="Toggle Fill"
                              onClick={handleToggleFill}
                            >
                              {fillActive ? 'Active' : fillTrackActive ? 'Animated' : 'Off'}
                            </button>
                          ) : null}
                        </div>
                      </div>
                      {fillOpen ? (
                        <FillPaintControls
                          fill={currentFillPaint}
                          size={liveNode.size}
                          gradientCapable={canUseGradient}
                          allowOpacity={canUseGradient}
                          onSwitchType={handleSwitchFillType}
                          onSolidChange={(next) => {
                            if (
                              next.opacity !== currentFillPaint.opacity &&
                              selectedId !== null &&
                              baseNode !== undefined &&
                              baseNode.type !== 'text'
                            ) {
                              const clamped = Math.max(0, Math.min(1, next.opacity));
                              const first = baseNode.fills[0];
                              const nextFirst: SolidPaint =
                                first !== undefined && first.type === 'solid'
                                  ? { ...first, color: next.color.toUpperCase(), opacity: clamped }
                                  : { type: 'solid', color: next.color.toUpperCase(), opacity: clamped };
                              store.update(
                                selectedId,
                                {
                                  fills:
                                    baseNode.fills.length === 0
                                      ? [nextFirst]
                                      : [nextFirst, ...baseNode.fills.slice(1)],
                                },
                                'Edit fill opacity',
                              );
                              return;
                            }
                            setChannelValue('fill', next.color.toUpperCase());
                          }}
                          onGradientChange={(next) => setChannelValue('fill', next)}
                        />
                      ) : null}
                    </div>
                  );
                })()
              : null}

            {/* Card 1b: Stroke (Color + Width keyframeable in EcoMotion) */}
            {liveNode.type !== 'text' && liveNode.type !== 'group'
              ? (() => {
                  const primaryStroke = liveNode.strokes[0];
                  const strokeColorTrack = channelTracks.find(
                    (t) => t.nodeId === liveNode.id && t.channel === 'stroke',
                  );
                  const strokeWidthTrack = channelTracks.find(
                    (t) => t.nodeId === liveNode.id && t.channel === 'strokeWidth',
                  );
                  const strokeAnimated =
                    (strokeColorTrack !== undefined &&
                      strokeColorTrack.keyframes.length > 0 &&
                      strokeColorTrack.muted !== true) ||
                    (strokeWidthTrack !== undefined &&
                      strokeWidthTrack.keyframes.length > 0 &&
                      strokeWidthTrack.muted !== true);
                  const strokeActive = primaryStroke !== undefined && primaryStroke.width > 0;
                  const strokeOpen = strokeActive || strokeAnimated;
                  const strokeHex = (primaryStroke?.color ?? '#FFFFFF').toUpperCase();
                  const strokeWidth = primaryStroke?.width ?? 0;
                  return (
                    <div
                      className={`em-mat-card${strokeOpen ? ' is-open' : ''}`}
                      data-testid="em-stroke-card"
                    >
                      <div className="em-mat-card-head">
                        {renderDiamondBtn('stroke', 'Stroke Color')}
                        <span className="em-mat-card-title">Stroke</span>
                        <div className="em-mat-card-actions">
                          {strokeActive ? (
                            <span className="em-fill-meta">
                              {Math.round(strokeWidth * 10) / 10}px
                            </span>
                          ) : null}
                          <button
                            type="button"
                            className={`em-effect-toggle${
                              strokeActive ? ' is-on' : strokeAnimated ? ' is-animated' : ''
                            }`}
                            aria-pressed={strokeActive}
                            aria-label="Toggle Stroke"
                            onClick={() => {
                              if (baseNode.type === 'text' || baseNode.type === 'group') return;
                              if (strokeActive) {
                                if (primaryStroke !== undefined) {
                                  lastStrokeRef.current.set(baseNode.id, { ...primaryStroke });
                                }
                                if (strokeAnimated) {
                                  setChannelValue('strokeWidth', 0);
                                } else {
                                  store.update(baseNode.id, { strokes: [] }, 'Disable stroke');
                                }
                              } else {
                                const remembered = lastStrokeRef.current.get(baseNode.id);
                                const nextWidth =
                                  remembered !== undefined && remembered.width > 0
                                    ? remembered.width
                                    : strokeWidth > 0
                                      ? strokeWidth
                                      : 2;
                                const nextColor = remembered?.color ?? strokeHex;
                                const nextAlign =
                                  remembered?.align ?? primaryStroke?.align ?? 'center';
                                if (strokeAnimated) {
                                  if (baseNode.strokes.length === 0) {
                                    store.transact('Enable stroke', () => {
                                      store.update(
                                        baseNode.id,
                                        {
                                          strokes: [
                                            {
                                              color: nextColor,
                                              width: nextWidth,
                                              align: nextAlign,
                                            },
                                          ],
                                        },
                                        'Enable stroke',
                                      );
                                      setChannelValue('strokeWidth', nextWidth);
                                    });
                                  } else {
                                    setChannelValue('strokeWidth', nextWidth);
                                  }
                                } else {
                                  store.update(
                                    baseNode.id,
                                    {
                                      strokes: [
                                        { color: nextColor, width: nextWidth, align: nextAlign },
                                      ],
                                    },
                                    'Enable stroke',
                                  );
                                }
                              }
                            }}
                          >
                            {strokeActive ? 'Active' : strokeAnimated ? 'Animated' : 'Off'}
                          </button>
                        </div>
                      </div>
                      {strokeOpen ? (
                        <div className="em-effect-body">
                          <PaintRow
                            hex={strokeHex}
                            swatch={strokeHex}
                            label="Motion Stroke color"
                            testId="em-stroke-color"
                            onColor={(hex) => setChannelValue('stroke', hex.toUpperCase())}
                          />
                          <div className="em-prop-row is-full">
                            {renderDiamondBtn('strokeWidth', 'Stroke Width')}
                            <ScrubNumberField
                              label="Width"
                              ariaLabel="Motion Stroke Width"
                              value={strokeWidth}
                              playheadMs={playheadMs}
                              min={0}
                              max={100}
                              step={0.5}
                              unit="px"
                              testId="em-stroke-width"
                              onCommit={(v, t) => setChannelValue('strokeWidth', Math.max(0, v), t)}
                            />
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })()
              : null}

            {/* Card 1c: Text Motion (Auto-Type Reveal & Letter Spacing for Text layers) */}
            {liveNode.type === 'text'
              ? (() => {
                  const revealTrack = channelTracks.find(
                    (t) => t.nodeId === liveNode.id && t.channel === 'textReveal',
                  );
                  const sampledReveal =
                    revealTrack !== undefined
                      ? sampleChannelTrackAtTime(revealTrack, playheadMs)
                      : null;
                  const liveRevealPct =
                    typeof sampledReveal === 'number'
                      ? Math.round(Math.max(0, Math.min(100, sampledReveal)))
                      : 100;
                  return (
                    <div className="em-mat-card" data-testid="em-text-motion-card">
                      <div className="em-mat-card-head">
                        <span className="em-mat-card-title">Text Motion</span>
                        <button
                          type="button"
                          className="em-link-btn"
                          data-testid="em-quick-auto-type"
                          disabled={targetNodeId === null || activeClip === undefined}
                          title="Apply Auto-Type typewriter reveal animation"
                          onClick={() => handleApplyPreset('auto-type')}
                        >
                          + Auto-Type
                        </button>
                      </div>
                      <div className="em-prop-row is-full">
                        {renderDiamondBtn('textReveal', 'Auto-Type Reveal')}
                        <div className="em-opacity-combo">
                          <input
                            type="range"
                            className="em-slider"
                            aria-label="Motion Auto-Type Reveal slider"
                            min={0}
                            max={100}
                            value={liveRevealPct}
                            onChange={(e) => setChannelValue('textReveal', Number(e.target.value))}
                          />
                          <ScrubNumberField
                            label=""
                            ariaLabel="Motion Auto-Type Reveal"
                            value={liveRevealPct}
                            playheadMs={playheadMs}
                            min={0}
                            max={100}
                            unit="%"
                            compact
                            testId="em-text-reveal"
                            onCommit={(v, t) =>
                              setChannelValue('textReveal', Math.max(0, Math.min(100, v)), t)
                            }
                          />
                        </div>
                      </div>
                      <div className="em-prop-row is-full">
                        {renderDiamondBtn('letterSpacing', 'Letter Spacing')}
                        <ScrubNumberField
                          label="Track"
                          ariaLabel="Motion Letter Spacing"
                          value={liveNode.letterSpacing}
                          playheadMs={playheadMs}
                          min={-20}
                          max={80}
                          step={0.5}
                          unit="px"
                          testId="em-letter-spacing"
                          onCommit={(v, t) => setChannelValue('letterSpacing', v, t)}
                        />
                      </div>
                    </div>
                  );
                })()
              : null}

            {/* Card 2: Opacity & Corners */}
            <div className="em-mat-card" data-testid="em-opacity-corners-card">
              <div className="em-mat-card-head">
                <span className="em-mat-card-title">Opacity & Corners</span>
                {supportsIndependentCorners ? (
                  <button
                    type="button"
                    className={`corner-toggle em-corner-toggle${independentCorners ? ' is-active' : ''}`}
                    aria-pressed={independentCorners}
                    aria-label="Independent corners"
                    title="Independent corners"
                    onClick={handleToggleIndependentCorners}
                  >
                    <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                      <path d="M1 5V3a2 2 0 0 1 2-2h2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                      <path d="M13 5V3a2 2 0 0 0-2-2H9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity={independentCorners ? 1 : 0.45} />
                      <path d="M1 9v2a2 2 0 0 0 2 2h2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity={independentCorners ? 1 : 0.45} />
                      <path d="M13 9v2a2 2 0 0 1-2 2H9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity={independentCorners ? 1 : 0.45} />
                    </svg>
                  </button>
                ) : null}
              </div>

              <div className="em-prop-row is-full">
                {renderDiamondBtn('opacity', 'Opacity')}
                <div className="em-opacity-combo">
                  <input
                    type="range"
                    className="em-slider"
                    aria-label="Motion Opacity slider"
                    min={0}
                    max={100}
                    value={Math.round(liveNode.opacity * 100)}
                    onChange={(e) => setChannelValue('opacity', Number(e.target.value) / 100)}
                  />
                  <ScrubNumberField
                    label=""
                    ariaLabel="Motion Opacity"
                    value={Math.round(liveNode.opacity * 100)}
                    playheadMs={playheadMs}
                    min={0}
                    max={100}
                    unit="%"
                    compact
                    onCommit={(v, t) => setChannelValue('opacity', Math.max(0, Math.min(100, v)) / 100, t)}
                  />
                </div>
              </div>

              {supportsCornerRadius ? (
                independentCorners ? (
                  <div className="em-corner-grid-wrap">
                    <div className="em-corner-grid-head">
                      {renderDiamondBtn('cornerRadius', 'Corner Radius')}
                      <span className="em-side-hint">Per-corner radius (px)</span>
                    </div>
                    <div className="em-effect-2x2">
                      <ScrubNumberField
                        label="TL"
                        ariaLabel="Top left corner radius"
                        value={perCorner[0]}
                        playheadMs={playheadMs}
                        min={0}
                        max={maxCornerRadius}
                        unit="px"
                        compact
                        onCommit={(v) => handleCornerRadiiChange(0, v)}
                      />
                      <ScrubNumberField
                        label="TR"
                        ariaLabel="Top right corner radius"
                        value={perCorner[1]}
                        playheadMs={playheadMs}
                        min={0}
                        max={maxCornerRadius}
                        unit="px"
                        compact
                        onCommit={(v) => handleCornerRadiiChange(1, v)}
                      />
                      <ScrubNumberField
                        label="BL"
                        ariaLabel="Bottom left corner radius"
                        value={perCorner[3]}
                        playheadMs={playheadMs}
                        min={0}
                        max={maxCornerRadius}
                        unit="px"
                        compact
                        onCommit={(v) => handleCornerRadiiChange(3, v)}
                      />
                      <ScrubNumberField
                        label="BR"
                        ariaLabel="Bottom right corner radius"
                        value={perCorner[2]}
                        playheadMs={playheadMs}
                        min={0}
                        max={maxCornerRadius}
                        unit="px"
                        compact
                        onCommit={(v) => handleCornerRadiiChange(2, v)}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="em-prop-row is-full">
                    {renderDiamondBtn('cornerRadius', 'Corner Radius')}
                    <ScrubNumberField
                      label="Radius"
                      ariaLabel="Motion Corner Radius"
                      value={liveNode.cornerRadius}
                      playheadMs={playheadMs}
                      min={0}
                      max={maxCornerRadius}
                      unit="px"
                      onCommit={(v, t) => setChannelValue('cornerRadius', v, t)}
                    />
                  </div>
                )
              ) : null}
            </div>

            {/* Card 2.5: Trim Paths (Vector PathNode only) */}
            {liveNode.type === 'path' ? (
              <div className="em-mat-card" data-testid="em-trim-paths-card">
                <div className="em-mat-card-head">
                  <span className="em-mat-card-title">Trim Paths</span>
                </div>
                <div className="em-prop-row is-full">
                  {renderDiamondBtn('trimStart', 'Trim Start')}
                  <ScrubNumberField
                    label="Start"
                    ariaLabel="Motion Trim Start"
                    value={liveNode.trimStart ?? 0}
                    playheadMs={playheadMs}
                    min={0}
                    max={100}
                    unit="%"
                    onCommit={(v, t) => setChannelValue('trimStart', Math.max(0, Math.min(100, v)), t)}
                  />
                </div>
                <div className="em-prop-row is-full">
                  {renderDiamondBtn('trimEnd', 'Trim End')}
                  <ScrubNumberField
                    label="End"
                    ariaLabel="Motion Trim End"
                    value={liveNode.trimEnd ?? 100}
                    playheadMs={playheadMs}
                    min={0}
                    max={100}
                    unit="%"
                    onCommit={(v, t) => setChannelValue('trimEnd', Math.max(0, Math.min(100, v)), t)}
                  />
                </div>
                <div className="em-prop-row is-full">
                  {renderDiamondBtn('trimOffset', 'Trim Offset')}
                  <ScrubNumberField
                    label="Offset"
                    ariaLabel="Motion Trim Offset"
                    value={liveNode.trimOffset ?? 0}
                    playheadMs={playheadMs}
                    unit="°"
                    onCommit={(v, t) => setChannelValue('trimOffset', v, t)}
                  />
                </div>
              </div>
            ) : null}

            {/* Card 3: Effects (Full 3 Effects matching Design: Drop Shadow, Layer Blur, Background Blur) */}
            <div className="em-mat-card em-effects-card" data-testid="em-effects-card">
              <div className="em-mat-card-head">
                <span className="em-mat-card-title">Effects</span>
                <span className="em-fill-meta">
                  {(liveShadow.visible ? 1 : 0) +
                    (liveLayerBlur.visible && liveLayerBlur.radius > 0 ? 1 : 0) +
                    (liveBgBlur.visible && liveBgBlur.radius > 0 ? 1 : 0) || 'None'}
                </span>
              </div>

              {/* Effect 1: Drop Shadow (with Studio Custom ColorPicker via PaintRow) */}
              <div className={`em-effect-item${liveShadow.visible ? ' is-open' : ''}`} data-testid="em-shadow-card">
                <div className="em-effect-row-head">
                  {renderDiamondBtn('shadow', 'Drop Shadow')}
                  <span className="em-effect-label">Drop Shadow</span>
                  <button
                    type="button"
                    className={`em-shadow-toggle${liveShadow.visible ? ' is-on' : ''}`}
                    aria-pressed={liveShadow.visible}
                    aria-label="Toggle Drop Shadow"
                    onClick={() =>
                      setChannelValue('shadow', {
                        ...liveShadow,
                        visible: !liveShadow.visible,
                      })
                    }
                  >
                    {liveShadow.visible ? 'Active' : 'Off'}
                  </button>
                </div>
                {liveShadow.visible ? (
                  <div className="em-effect-body">
                    <PaintRow
                      hex={liveShadow.color}
                      swatch={paintCss(liveShadow)}
                      label="Motion Drop shadow"
                      onColor={(hex) =>
                        setChannelValue('shadow', {
                          ...liveShadow,
                          color: hex.toUpperCase(),
                        })
                      }
                    />
                    <div className="em-effect-2x2">
                      <ScrubNumberField
                        label="X"
                        ariaLabel="Motion Shadow Offset X"
                        value={liveShadow.x}
                        playheadMs={playheadMs}
                        min={-200}
                        max={200}
                        unit="px"
                        compact
                        onCommit={(v, t) => setChannelValue('shadow', { ...liveShadow, x: v }, t)}
                      />
                      <ScrubNumberField
                        label="Y"
                        ariaLabel="Motion Shadow Offset Y"
                        value={liveShadow.y}
                        playheadMs={playheadMs}
                        min={-200}
                        max={200}
                        unit="px"
                        compact
                        onCommit={(v, t) => setChannelValue('shadow', { ...liveShadow, y: v }, t)}
                      />
                      <ScrubNumberField
                        label="Blur"
                        ariaLabel="Motion Shadow Blur"
                        value={liveShadow.blur}
                        playheadMs={playheadMs}
                        min={0}
                        max={200}
                        unit="px"
                        compact
                        onCommit={(v, t) =>
                          setChannelValue('shadow', { ...liveShadow, blur: Math.max(0, v) }, t)
                        }
                      />
                      <ScrubNumberField
                        label="Op"
                        ariaLabel="Motion Shadow Opacity"
                        value={Math.round(liveShadow.opacity * 100)}
                        playheadMs={playheadMs}
                        min={0}
                        max={100}
                        unit="%"
                        compact
                        onCommit={(v, t) =>
                          setChannelValue(
                            'shadow',
                            { ...liveShadow, opacity: Math.max(0, Math.min(100, v)) / 100 },
                            t,
                          )
                        }
                      />
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Effect 2: Layer Blur */}
              {(() => {
                const layerBlurAnimated = getChannelStatus('layerBlur').hasTrack;
                const layerBlurVisible = liveLayerBlur.visible;
                const layerBlurActive = layerBlurAnimated
                  ? layerBlurVisible && liveLayerBlur.radius > 0
                  : layerBlurVisible;
                const layerBlurOpen = layerBlurVisible || layerBlurAnimated;
                return (
                  <div
                    className={`em-effect-item${layerBlurOpen ? ' is-open' : ''}`}
                    data-testid="em-layer-blur-card"
                  >
                    <div className="em-effect-row-head">
                      {renderDiamondBtn('layerBlur', 'Layer Blur')}
                      <span className="em-effect-label">Layer Blur</span>
                      <button
                        type="button"
                        className={`em-effect-toggle${
                          layerBlurActive ? ' is-on' : layerBlurAnimated ? ' is-animated' : ''
                        }`}
                        aria-pressed={layerBlurActive}
                        aria-label="Toggle Layer Blur"
                        onClick={() => {
                          if (layerBlurAnimated) {
                            setChannelValue(
                              'layerBlur',
                              layerBlurActive ? 0 : liveLayerBlur.radius > 0 ? liveLayerBlur.radius : 8,
                            );
                          } else {
                            const nextVisible = !layerBlurVisible;
                            const nextRadius =
                              nextVisible && liveLayerBlur.radius <= 0 ? 8 : liveLayerBlur.radius;
                            store.update(
                              baseNode.id,
                              {
                                effects: {
                                  ...baseNode.effects,
                                  layerBlur: { radius: nextRadius, visible: nextVisible },
                                },
                              },
                              nextVisible ? 'Enable Layer Blur' : 'Disable Layer Blur',
                            );
                          }
                        }}
                      >
                        {layerBlurActive ? 'Active' : layerBlurAnimated ? 'Animated' : 'Off'}
                      </button>
                    </div>
                    {layerBlurOpen ? (
                      <div className="em-effect-body">
                        <ScrubNumberField
                          label="Blur"
                          ariaLabel="Motion Layer Blur"
                          value={liveLayerBlur.radius}
                          playheadMs={playheadMs}
                          min={0}
                          max={100}
                          unit="px"
                          onCommit={(v, t) => setChannelValue('layerBlur', Math.max(0, v), t)}
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })()}

              {/* Effect 3: Background Blur (Glassmorphism) */}
              {supportsGlassBlur
                ? (() => {
                    const bgBlurAnimated = getChannelStatus('backgroundBlur').hasTrack;
                    const bgBlurVisible = liveBgBlur.visible;
                    const bgBlurActive = bgBlurAnimated
                      ? bgBlurVisible && liveBgBlur.radius > 0
                      : bgBlurVisible;
                    const bgBlurOpen = bgBlurVisible || bgBlurAnimated;
                    return (
                      <div
                        className={`em-effect-item${bgBlurOpen ? ' is-open' : ''}`}
                        data-testid="em-bg-blur-card"
                      >
                        <div className="em-effect-row-head">
                          {renderDiamondBtn('backgroundBlur', 'Background Blur')}
                          <span className="em-effect-label">Background Blur</span>
                          <button
                            type="button"
                            className={`em-effect-toggle${
                              bgBlurActive ? ' is-on' : bgBlurAnimated ? ' is-animated' : ''
                            }`}
                            aria-pressed={bgBlurActive}
                            aria-label="Toggle Background Blur"
                            onClick={() => {
                              if (bgBlurAnimated) {
                                setChannelValue(
                                  'backgroundBlur',
                                  bgBlurActive ? 0 : liveBgBlur.radius > 0 ? liveBgBlur.radius : 12,
                                );
                              } else {
                                const nextVisible = !bgBlurVisible;
                                const nextRadius =
                                  nextVisible && liveBgBlur.radius <= 0 ? 12 : liveBgBlur.radius;
                                store.update(
                                  baseNode.id,
                                  {
                                    effects: {
                                      ...baseNode.effects,
                                      backgroundBlur: {
                                        ...(baseNode.effects?.backgroundBlur ?? {}),
                                        radius: nextRadius,
                                        visible: nextVisible,
                                      },
                                    },
                                  },
                                  nextVisible ? 'Enable Background Blur' : 'Disable Background Blur',
                                );
                              }
                            }}
                          >
                            {bgBlurActive ? 'Active' : bgBlurAnimated ? 'Animated' : 'Off'}
                          </button>
                        </div>
                        {bgBlurOpen ? (
                          <div className="em-effect-body">
                            <div className="em-effect-2x2">
                              <ScrubNumberField
                                label="Blur"
                                ariaLabel="Motion Background Blur"
                                value={liveBgBlur.radius}
                                playheadMs={playheadMs}
                                min={0}
                                max={100}
                                unit="px"
                                compact
                                onCommit={(v, t) =>
                                  setChannelValue('backgroundBlur', Math.max(0, v), t)
                                }
                              />
                        <ScrubNumberField
                          label="Bright"
                          ariaLabel="Motion Glass Brightness"
                          value={liveBgBlur.brightness ?? 100}
                          playheadMs={playheadMs}
                          min={0}
                          max={200}
                          unit="%"
                          compact
                          onCommit={(v) => updateBaseBackgroundBlurMeta({ brightness: v })}
                        />
                        <ScrubNumberField
                          label="Sat"
                          ariaLabel="Motion Glass Saturation"
                          value={liveBgBlur.saturation ?? 100}
                          playheadMs={playheadMs}
                          min={0}
                          max={200}
                          unit="%"
                          compact
                          onCommit={(v) => updateBaseBackgroundBlurMeta({ saturation: v })}
                        />
                        <ScrubNumberField
                          label="Glass"
                          ariaLabel="Motion Glass Opacity"
                          value={liveBgBlur.opacity ?? 100}
                          playheadMs={playheadMs}
                          min={0}
                          max={100}
                          unit="%"
                          compact
                          onCommit={(v) => updateBaseBackgroundBlurMeta({ opacity: v })}
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
                    );
                  })()
                : null}
            </div>
          </div>
        </section>
      ) : null}

      {/* Active Preset FX Settings for the Selected Layer */}
      {showPresets && targetNodeId !== null && activeClip !== undefined
        ? (() => {
            const customizableBlocks = presetBlocks.filter(
              (b) =>
                b.nodeId === liveNode.id &&
                (b.presetId === 'pulse-glow' ||
                  b.presetId === 'slide-up' ||
                  b.presetId === 'slide-right' ||
                  b.presetId === 'bounce' ||
                  b.presetId === 'pop-in' ||
                  b.presetId === 'spin-360'),
            );
            if (customizableBlocks.length === 0) return null;
            return (
              <section
                className="em-insp-section em-active-fx-section"
                data-testid="em-inspector-active-presets"
              >
                <div className="em-side-section-head">
                  <span className="em-side-heading">{m.emActiveFx}</span>
                  <span className="em-side-hint">{customizableBlocks.length} {m.emActiveCount}</span>
                </div>
                <div className="em-active-fx-list">
                  {customizableBlocks.map((blk) => {
                    const patchParams = (
                      nextParams: NonNullable<typeof blk.params>,
                    ) => {
                      store.updateMotionPresetBlock(
                        targetNodeId,
                        blk.id,
                        { params: nextParams },
                        activeClip.id,
                        track,
                      );
                    };
                    const presetMeta = MOTION_PRESETS.find((p) => p.id === blk.presetId);
                    return (
                      <div
                        key={blk.id}
                        className="em-active-fx-card"
                        data-testid={`em-inspector-fx-${blk.presetId}`}
                      >
                        <div className="em-active-fx-head">
                          <span className="em-active-fx-name">
                            {presetMeta?.label ?? blk.presetId}
                            {blk.presetId === 'pulse-glow' ? (
                              <span className="em-active-fx-sub"> · Preset bloom</span>
                            ) : null}
                          </span>
                          <span className="em-active-fx-time">
                            {blk.startMs}→{blk.endMs}ms
                          </span>
                        </div>
                        {blk.presetId === 'pulse-glow' ? (
                          (() => {
                            const glowColor =
                              blk.params?.glowColor ??
                              baseNode.effects?.dropShadow?.color ??
                              '#7C3AED';
                            const glowBlur = Math.round(blk.params?.glowBlur ?? 28);
                            const glowOpacityPct = Math.round(
                              (blk.params?.glowOpacity ?? 0.65) * 100,
                            );
                            return (
                              <div className="em-active-fx-controls">
                                <PaintRow
                                  hex={glowColor}
                                  swatch={glowColor}
                                  label="Glow Pulse"
                                  testId="em-inspector-glow-color"
                                  onColor={(hex) => patchParams({ glowColor: hex.toUpperCase() })}
                                />
                                <div className="em-active-fx-pair">
                                  <ScrubNumberField
                                    label="Blur"
                                    ariaLabel="Inspector Glow Pulse blur"
                                    value={glowBlur}
                                    playheadMs={playheadMs}
                                    min={0}
                                    max={120}
                                    unit="px"
                                    compact
                                    onCommit={(v) =>
                                      patchParams({ glowBlur: Math.max(0, Math.min(120, Math.round(v))) })
                                    }
                                  />
                                  <ScrubNumberField
                                    label="Op"
                                    ariaLabel="Inspector Glow Pulse opacity"
                                    value={glowOpacityPct}
                                    playheadMs={playheadMs}
                                    min={5}
                                    max={100}
                                    unit="%"
                                    compact
                                    onCommit={(v) =>
                                      patchParams({ glowOpacity: Math.max(0.05, Math.min(1, v / 100)) })
                                    }
                                  />
                                </div>
                              </div>
                            );
                          })()
                        ) : blk.presetId === 'slide-up' ||
                          blk.presetId === 'slide-right' ||
                          blk.presetId === 'bounce' ? (
                          <div className="em-active-fx-controls">
                            <ScrubNumberField
                              label="Distance"
                              ariaLabel="Inspector preset distance"
                              value={Math.round(
                                blk.params?.distance ??
                                  (blk.presetId === 'slide-right'
                                    ? 80
                                    : blk.presetId === 'bounce'
                                      ? 36
                                      : 40),
                              )}
                              playheadMs={playheadMs}
                              min={blk.presetId === 'slide-right' ? -600 : 1}
                              max={600}
                              unit="px"
                              compact
                              onCommit={(v) => patchParams({ distance: Math.round(v) })}
                            />
                          </div>
                        ) : blk.presetId === 'pop-in' ? (
                          <div className="em-active-fx-controls">
                            <ScrubNumberField
                              label="Scale"
                              ariaLabel="Inspector Pop In scale"
                              value={Math.round(
                                (blk.params?.scale ??
                                  (activeClip.trigger === 'press'
                                    ? 0.92
                                    : activeClip.trigger === 'hover'
                                      ? 1.08
                                      : 0.72)) * 100,
                              )}
                              playheadMs={playheadMs}
                              min={10}
                              max={250}
                              unit="%"
                              compact
                              onCommit={(v) =>
                                patchParams({ scale: Math.max(0.05, Math.min(3, v / 100)) })
                              }
                            />
                          </div>
                        ) : blk.presetId === 'spin-360' ? (
                          <div className="em-active-fx-controls">
                            <ScrubNumberField
                              label="Angle"
                              ariaLabel="Inspector Spin angle"
                              value={Math.round(blk.params?.degrees ?? 360)}
                              playheadMs={playheadMs}
                              min={-1440}
                              max={1440}
                              step={5}
                              unit="°"
                              compact
                              onCommit={(v) => patchParams({ degrees: Math.round(v) })}
                            />
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })()
        : null}

      {/* One-Click & Drag-to-Timeline Motion Presets */}
      {showPresets ? renderPresetLibrary(true) : null}
    </div>
    </ScrubBatchContext.Provider>
  );
}
