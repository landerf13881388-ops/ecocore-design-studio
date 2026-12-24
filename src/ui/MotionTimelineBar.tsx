import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DocumentStore,
  MotionKeyframe,
  MotionPlaybackMode,
  MotionTrackKind,
  MotionTrigger,
  NodeId,
  PrototypeEasing,
} from '../engine';
import {
  getMotionClip,
  getMotionClips,
  getMotionTrackKeyframes,
  MOTION_PLAYBACK_MODES,
  MOTION_TRIGGERS,
  motionDurationMs,
  PROTOTYPE_EASINGS,
} from '../engine';
import { DuplicateIcon, PlayIcon, PlusIcon, RestartIcon, TrashIcon } from './icons';
import { useDocumentForPanel } from './useDocument';

export interface MotionClipCreatePreset {
  readonly name?: string;
  readonly trigger: MotionTrigger;
  readonly mode?: MotionPlaybackMode;
  readonly startFrom?: 'base' | 'end' | 'current';
}

export interface MotionTimelineBarProps {
  readonly store: DocumentStore;
  readonly nodeId: NodeId;
  readonly activeClipId: string;
  readonly track: MotionTrackKind;
  readonly activeKeyframeId: string;
  readonly previewMs: number | null;
  readonly onClipChange: (clipId: string) => void;
  readonly onCreateClip: (preset: MotionClipCreatePreset) => void;
  readonly onDeleteClip: (clipId: string) => void;
  readonly onTrackChange: (track: MotionTrackKind) => void;
  readonly onSelectKeyframe: (keyframeId: string) => void;
  readonly onPreviewMsChange: (ms: number | null) => void;
  readonly onDone: () => void;
}

const EASING_LABELS: Readonly<Record<PrototypeEasing, string>> = {
  linear: 'Linear',
  'ease-in': 'Ease in',
  'ease-out': 'Ease out',
  'ease-in-out': 'Ease in-out',
  spring: 'Spring',
};

const TRIGGER_LABELS: Readonly<Record<MotionTrigger, string>> = {
  click: 'On click',
  hover: 'On hover',
  press: 'On press',
  auto: 'Auto-play',
};

const MODE_LABELS: Readonly<Record<MotionPlaybackMode, string>> = {
  toggle: 'Toggle',
  once: 'Once',
  loop: 'Loop',
  'ping-pong': 'Ping-pong',
};

const CLIP_PRESETS: readonly {
  readonly id: string;
  readonly label: string;
  readonly desc: string;
  readonly preset: MotionClipCreatePreset;
}[] = [
  {
    id: 'hover',
    label: 'On Hover',
    desc: 'Reacts while pointer hovers over component',
    preset: { trigger: 'hover', mode: 'toggle', startFrom: 'base' },
  },
  {
    id: 'press',
    label: 'On Press',
    desc: 'Feedback while pressing down',
    preset: { trigger: 'press', mode: 'toggle', startFrom: 'base' },
  },
  {
    id: 'click',
    label: 'On Click',
    desc: 'Another click interaction from resting pose',
    preset: { trigger: 'click', mode: 'toggle', startFrom: 'base' },
  },
  {
    id: 'chain-end',
    label: 'Chain from End',
    desc: 'Next click step starting from current End pose',
    preset: { trigger: 'click', mode: 'once', startFrom: 'end' },
  },
  {
    id: 'auto',
    label: 'Auto Loop',
    desc: 'Plays automatically in a continuous loop',
    preset: { trigger: 'auto', mode: 'loop', startFrom: 'base' },
  },
];

const DRAG_THRESHOLD_PX = 5;

export function MotionTimelineBar({
  store,
  nodeId,
  activeClipId,
  track,
  activeKeyframeId,
  previewMs,
  onClipChange,
  onCreateClip,
  onDeleteClip,
  onTrackChange,
  onSelectKeyframe,
  onPreviewMsChange,
  onDone,
}: MotionTimelineBarProps) {
  const doc = useDocumentForPanel(store);
  const node = doc.nodes[nodeId];
  const timeline = node?.motion;

  const [isPlaying, setIsPlaying] = useState(false);
  const [addClipMenuOpen, setAddClipMenuOpen] = useState(false);
  const [renamingClipId, setRenamingClipId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const addClipWrapRef = useRef<HTMLDivElement | null>(null);
  const playDirRef = useRef<1 | -1>(1);
  const playMsRef = useRef(0);
  const lastFrameRef = useRef(0);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const [diamondArmed, setDiamondArmed] = useState(false);

  // Zero-jitter diamond drag: requires >= 5px pointer travel and commits a single Undo entry on pointerup.
  const diamondDragRef = useRef<{
    readonly kfId: string;
    readonly startClientX: number;
    readonly origTimeMs: number;
    started: boolean;
    latestMs: number;
  } | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    readonly kfId: string;
    readonly timeMs: number;
  } | null>(null);

  const clips = useMemo(
    () => (timeline === undefined ? [] : getMotionClips(timeline)),
    [timeline],
  );
  const activeClip = useMemo(
    () => (timeline === undefined ? undefined : getMotionClip(timeline, activeClipId)),
    [timeline, activeClipId],
  );
  const resolvedClipId = activeClip?.id ?? activeClipId;

  const keyframes = useMemo(
    () => (timeline === undefined ? [] : getMotionTrackKeyframes(timeline, track, resolvedClipId)),
    [timeline, track, resolvedClipId],
  );
  const duration = useMemo(() => Math.max(100, motionDurationMs(keyframes)), [keyframes]);
  const effectiveMaxTime = useMemo(
    () => Math.max(duration, dragPreview?.timeMs ?? 0),
    [duration, dragPreview],
  );
  const rulerMaxMs = useMemo(
    () => Math.max(400, Math.ceil((effectiveMaxTime * 1.25) / 50) * 50),
    [effectiveMaxTime],
  );

  const activeIdx = useMemo(() => {
    const idx = keyframes.findIndex((k) => k.id === activeKeyframeId);
    return idx >= 0 ? idx : 0;
  }, [keyframes, activeKeyframeId]);

  const activeKf: MotionKeyframe | undefined = keyframes[activeIdx] ?? keyframes[0];
  const isFirstKf = activeIdx === 0;
  const displayMs =
    previewMs ??
    (dragPreview !== null && dragPreview.kfId === activeKf?.id ? dragPreview.timeMs : activeKf?.timeMs) ??
    0;

  useEffect(() => {
    if (!addClipMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const wrap = addClipWrapRef.current;
      if (wrap !== null && !wrap.contains(event.target as Node)) {
        setAddClipMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAddClipMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [addClipMenuOpen]);

  useEffect(() => {
    setIsPlaying(false);
    setRenamingClipId(null);
  }, [nodeId, resolvedClipId, track]);

  // 60fps in-editor playback loop; hands off cleanly to the real editable Start/End keyframe on stop.
  useEffect(() => {
    if (!isPlaying || timeline === undefined || activeClip === undefined) return;
    let rafId = 0;
    lastFrameRef.current = performance.now();

    const step = (now: number) => {
      const dt = Math.max(0, Math.min(80, now - lastFrameRef.current));
      lastFrameRef.current = now;
      const trackKfs = getMotionTrackKeyframes(timeline, track, resolvedClipId);
      const dur = Math.max(1, motionDurationMs(trackKfs));
      let next = playMsRef.current + dt * playDirRef.current;

      if (activeClip.mode === 'ping-pong' || activeClip.mode === 'toggle') {
        if (playDirRef.current === 1 && next >= dur) {
          if (activeClip.mode === 'ping-pong') {
            next = dur;
            playDirRef.current = -1;
          } else {
            playMsRef.current = dur;
            setIsPlaying(false);
            const lastKf = trackKfs[trackKfs.length - 1];
            if (lastKf !== undefined) {
              onSelectKeyframe(lastKf.id);
            } else {
              onPreviewMsChange(null);
            }
            return;
          }
        } else if (playDirRef.current === -1 && next <= 0) {
          if (activeClip.mode === 'ping-pong') {
            next = 0;
            playDirRef.current = 1;
          } else {
            playMsRef.current = 0;
            setIsPlaying(false);
            const firstKf = trackKfs[0];
            if (firstKf !== undefined) {
              onSelectKeyframe(firstKf.id);
            } else {
              onPreviewMsChange(null);
            }
            return;
          }
        }
      } else if (activeClip.mode === 'loop') {
        if (next >= dur) next = next % dur;
      } else {
        if (next >= dur) {
          playMsRef.current = dur;
          setIsPlaying(false);
          const lastKf = trackKfs[trackKfs.length - 1];
          if (lastKf !== undefined) {
            onSelectKeyframe(lastKf.id);
          } else {
            onPreviewMsChange(null);
          }
          return;
        }
      }

      playMsRef.current = Math.max(0, Math.min(dur, next));
      onPreviewMsChange(playMsRef.current);
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, timeline, activeClip, track, resolvedClipId, onPreviewMsChange, onSelectKeyframe]);

  const handleTogglePlay = useCallback(() => {
    if (timeline === undefined || activeClip === undefined) return;
    if (isPlaying) {
      setIsPlaying(false);
      return;
    }
    const dur = Math.max(1, motionDurationMs(keyframes));
    const current = previewMs ?? activeKf?.timeMs ?? 0;
    if (activeClip.mode === 'toggle' && track === 'forward') {
      if (current >= dur - 2) {
        playDirRef.current = -1;
        playMsRef.current = dur;
      } else {
        playDirRef.current = 1;
        playMsRef.current = current <= 2 ? 0 : current;
      }
    } else {
      playDirRef.current = 1;
      playMsRef.current = current >= dur - 2 ? 0 : current;
    }
    onPreviewMsChange(playMsRef.current);
    setIsPlaying(true);
  }, [timeline, activeClip, isPlaying, keyframes, previewMs, activeKf, track, onPreviewMsChange]);

  const handleReset = useCallback(() => {
    setIsPlaying(false);
    playDirRef.current = 1;
    playMsRef.current = 0;
    onPreviewMsChange(null);
    if (keyframes[0] !== undefined) {
      onSelectKeyframe(keyframes[0].id);
    }
  }, [keyframes, onPreviewMsChange, onSelectKeyframe]);

  const insertKeyframeAt = useCallback(
    (requestedMs?: number) => {
      if (timeline === undefined) return;
      setIsPlaying(false);

      let nextTimeMs: number;
      let nextName: string;
      const clampedRequested =
        requestedMs !== undefined ? Math.max(10, Math.round(requestedMs / 10) * 10) : undefined;
      const collides = (ms: number) => keyframes.some((k) => Math.abs(k.timeMs - ms) < 10);

      if (clampedRequested !== undefined && !collides(clampedRequested)) {
        nextTimeMs = clampedRequested;
        nextName = keyframes.length === 2 ? 'Mid' : `KF ${keyframes.length + 1}`;
      } else if (activeIdx >= 0 && activeIdx < keyframes.length - 1) {
        const a = keyframes[activeIdx]!;
        const b = keyframes[activeIdx + 1]!;
        const mid = Math.round((a.timeMs + b.timeMs) / 2 / 10) * 10;
        nextTimeMs = collides(mid) ? motionDurationMs(keyframes) + 150 : mid;
        nextName = keyframes.length === 2 ? 'Mid' : `KF ${keyframes.length + 1}`;
      } else if (keyframes.length >= 2) {
        if (keyframes.length === 2) {
          const a = keyframes[0]!;
          const b = keyframes[1]!;
          const mid = Math.round((a.timeMs + b.timeMs) / 2 / 10) * 10;
          nextTimeMs = collides(mid) ? b.timeMs + 150 : mid;
          nextName = 'Mid';
        } else {
          nextTimeMs = motionDurationMs(keyframes) + 150;
          nextName = `KF ${keyframes.length + 1}`;
        }
      } else {
        nextTimeMs = motionDurationMs(keyframes) + 150;
        nextName = `KF ${keyframes.length + 1}`;
      }

      const created = store.addMotionKeyframe(nodeId, {
        clipId: resolvedClipId,
        track,
        timeMs: nextTimeMs,
        name: nextName,
        easing: 'ease-in-out',
        captureInterpolated: true,
        linearInterpolation: requestedMs === undefined,
        ...(activeKf !== undefined ? { fromKeyframeId: activeKf.id } : {}),
      });
      onPreviewMsChange(null);
      onSelectKeyframe(created.id);
    },
    [
      timeline,
      keyframes,
      activeIdx,
      activeKf,
      store,
      nodeId,
      resolvedClipId,
      track,
      onPreviewMsChange,
      onSelectKeyframe,
    ],
  );

  const handleAddKeyframe = useCallback(() => {
    insertKeyframeAt(previewMs ?? undefined);
  }, [insertKeyframeAt, previewMs]);

  const handleDuplicateKeyframe = useCallback(() => {
    if (timeline === undefined || activeKf === undefined) return;
    setIsPlaying(false);
    const nextTimeMs = motionDurationMs(keyframes) + 150;
    const created = store.addMotionKeyframe(nodeId, {
      clipId: resolvedClipId,
      track,
      timeMs: nextTimeMs,
      name: `${activeKf.name} copy`,
      easing: activeKf.easing,
      copyFromKeyframeId: activeKf.id,
    });
    onPreviewMsChange(null);
    onSelectKeyframe(created.id);
  }, [
    timeline,
    activeKf,
    keyframes,
    store,
    nodeId,
    resolvedClipId,
    track,
    onPreviewMsChange,
    onSelectKeyframe,
  ]);

  const handleStepKeyframe = useCallback(
    (delta: -1 | 1) => {
      if (keyframes.length === 0) return;
      setIsPlaying(false);
      onPreviewMsChange(null);
      const targetIdx = Math.max(0, Math.min(keyframes.length - 1, activeIdx + delta));
      const target = keyframes[targetIdx];
      if (target !== undefined) onSelectKeyframe(target.id);
    },
    [keyframes, activeIdx, onPreviewMsChange, onSelectKeyframe],
  );

  const msFromClientX = useCallback(
    (clientX: number, allowBeyondRuler = false): number => {
      const el = trackRef.current;
      if (el === null) return 0;
      const rect = el.getBoundingClientRect();
      const rawFrac = (clientX - rect.left) / Math.max(1, rect.width);
      const maxFrac = allowBeyondRuler ? 1.25 : 1;
      const frac = Math.max(0, Math.min(maxFrac, rawFrac));
      return Math.round((frac * rulerMaxMs) / 10) * 10;
    },
    [rulerMaxMs],
  );

  useEffect(() => {
    if (!scrubbing && !diamondArmed) return;
    const onMove = (event: PointerEvent) => {
      const dDrag = diamondDragRef.current;
      if (dDrag !== null) {
        if (!dDrag.started) {
          if (Math.abs(event.clientX - dDrag.startClientX) < DRAG_THRESHOLD_PX) return;
          dDrag.started = true;
        }
        const ms = Math.max(10, Math.min(10000, msFromClientX(event.clientX, true)));
        dDrag.latestMs = ms;
        setDragPreview({ kfId: dDrag.kfId, timeMs: ms });
      } else if (scrubbing) {
        const ms = Math.min(duration, msFromClientX(event.clientX, false));
        playMsRef.current = ms;
        onPreviewMsChange(ms);
      }
    };
    const onUp = () => {
      const dDrag = diamondDragRef.current;
      diamondDragRef.current = null;
      setDiamondArmed(false);
      setDragPreview(null);
      setScrubbing(false);
      if (dDrag !== null && dDrag.started && dDrag.latestMs !== dDrag.origTimeMs) {
        store.updateMotionKeyframe(
          nodeId,
          dDrag.kfId,
          { timeMs: dDrag.latestMs },
          track,
          resolvedClipId,
        );
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [
    scrubbing,
    diamondArmed,
    msFromClientX,
    store,
    nodeId,
    resolvedClipId,
    track,
    duration,
    onPreviewMsChange,
  ]);

  // Keep ruler ticks calm & airy (every 100ms up to 600ms, 200ms beyond).
  const ticks = useMemo(() => {
    const step = rulerMaxMs <= 600 ? 100 : rulerMaxMs <= 1600 ? 200 : 400;
    const out: number[] = [];
    for (let ms = 0; ms <= rulerMaxMs; ms += step) {
      out.push(ms);
    }
    return out;
  }, [rulerMaxMs]);

  const commitClipRename = useCallback(
    (clipId: string) => {
      const trimmed = renameDraft.trim();
      if (trimmed.length > 0) {
        store.updateMotionSettings(nodeId, { name: trimmed }, clipId);
      }
      setRenamingClipId(null);
    },
    [renameDraft, store, nodeId],
  );

  if (node === undefined || timeline === undefined || activeClip === undefined) return null;

  const hasReverseTrack =
    activeClip.reverseKeyframes !== undefined && activeClip.reverseKeyframes.length >= 2;
  const playheadPct = Math.max(0, Math.min(100, (displayMs / Math.max(1, rulerMaxMs)) * 100));
  const addButtonLabel =
    previewMs !== null &&
    !keyframes.some((k) => Math.abs(k.timeMs - Math.round(previewMs / 10) * 10) < 10)
      ? `Add at ${Math.round(previewMs / 10) * 10}ms`
      : 'Add Keyframe';

  return (
    <section
      className={`motion-dock${track === 'reverse' ? ' is-return-track' : ''}`}
      data-testid="motion-timeline-bar"
      data-motion-node-id={nodeId}
      data-active-clip-id={activeClip.id}
      data-active-clip-name={activeClip.name}
      data-active-track={track}
      data-clip-count={String(clips.length)}
      data-active-keyframe-id={activeKf?.id ?? ''}
      data-active-keyframe-name={activeKf?.name ?? ''}
      data-preview-ms={previewMs === null ? '' : String(Math.round(previewMs))}
      aria-label="Keyframe Motion Timeline"
    >
      {/* Zone 1: Calm Header — Component / Clip Tabs + Quiet Inline Trigger & Direction + Done */}
      <div className="motion-clip-bar">
        <div className="motion-clip-strip">
          <span className="motion-dock-title" title={node.name}>
            {node.name}
          </span>
          <span className="motion-header-sep" aria-hidden="true">
            /
          </span>

          <div className="motion-clip-tabs" role="tablist" aria-label="Animation clips">
            {clips.map((clip) => {
              const isSelected = clip.id === activeClip.id;
              const isRenaming = renamingClipId === clip.id;
              return (
                <div
                  key={clip.id}
                  className={`motion-clip-tab-shell${isSelected ? ' is-active' : ''}`}
                >
                  {isRenaming ? (
                    <input
                      type="text"
                      className="motion-clip-rename-input"
                      aria-label="Clip name"
                      autoFocus
                      value={renameDraft}
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onBlur={() => commitClipRename(clip.id)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') commitClipRename(clip.id);
                        if (event.key === 'Escape') setRenamingClipId(null);
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      className={`motion-clip-tab${isSelected ? ' is-active' : ''}`}
                      title={`${clip.name} (${TRIGGER_LABELS[clip.trigger]} · ${MODE_LABELS[clip.mode]}) — Double-click to rename`}
                      onClick={() => {
                        setIsPlaying(false);
                        setAddClipMenuOpen(false);
                        onPreviewMsChange(null);
                        onClipChange(clip.id);
                      }}
                      onDoubleClick={() => {
                        setRenameDraft(clip.name);
                        setRenamingClipId(clip.id);
                      }}
                    >
                      <span className={`motion-clip-dot is-${clip.trigger}`} aria-hidden="true" />
                      <span className="motion-clip-tab-name">{clip.name}</span>
                    </button>
                  )}
                  {clips.length > 1 && isSelected && !isRenaming ? (
                    <button
                      type="button"
                      className="motion-clip-tab-close"
                      aria-label={`Delete clip ${clip.name}`}
                      title={`Delete clip "${clip.name}"`}
                      onClick={() => {
                        setIsPlaying(false);
                        onPreviewMsChange(null);
                        onDeleteClip(clip.id);
                      }}
                    >
                      ×
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div className="motion-clip-add-wrap" ref={addClipWrapRef}>
            <button
              type="button"
              className={`motion-ghost-btn${addClipMenuOpen ? ' is-open' : ''}`}
              aria-label="Add animation clip"
              aria-expanded={addClipMenuOpen}
              aria-haspopup="menu"
              title="Add another animation clip (Hover, Press, Click, Chain, Auto)"
              onClick={() => setAddClipMenuOpen((v) => !v)}
            >
              <PlusIcon size={11} />
              <span>Clip</span>
            </button>

            {addClipMenuOpen ? (
              <div className="motion-clip-menu" role="menu" aria-label="New animation clip presets">
                {CLIP_PRESETS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    className="motion-clip-menu-item"
                    onClick={() => {
                      setAddClipMenuOpen(false);
                      setIsPlaying(false);
                      onPreviewMsChange(null);
                      onCreateClip(item.preset);
                    }}
                  >
                    <span className="motion-clip-menu-head">
                      <span
                        className={`motion-clip-dot is-${item.preset.trigger}`}
                        aria-hidden="true"
                      />
                      <strong>{item.label}</strong>
                    </span>
                    <span className="motion-clip-menu-desc">{item.desc}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        <div className="motion-clip-controls">
          <div className="motion-quiet-pair">
            <select
              className="motion-quiet-select"
              aria-label="Active clip trigger"
              title="Trigger that starts this clip in Present mode"
              value={activeClip.trigger}
              onChange={(event) =>
                store.updateMotionSettings(
                  nodeId,
                  { trigger: event.target.value as MotionTrigger },
                  resolvedClipId,
                )
              }
            >
              {MOTION_TRIGGERS.map((trigger) => (
                <option key={trigger} value={trigger}>
                  {TRIGGER_LABELS[trigger]}
                </option>
              ))}
            </select>
            <span className="motion-quiet-dot" aria-hidden="true">
              ·
            </span>
            <select
              className="motion-quiet-select"
              aria-label="Active clip playback mode"
              title="Playback behavior for this clip"
              value={activeClip.mode}
              onChange={(event) =>
                store.updateMotionSettings(
                  nodeId,
                  { mode: event.target.value as MotionPlaybackMode },
                  resolvedClipId,
                )
              }
            >
              {MOTION_PLAYBACK_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {MODE_LABELS[mode]}
                </option>
              ))}
            </select>
          </div>

          <span className="motion-vsep" aria-hidden="true" />

          <div className="motion-track-tabs" role="tablist" aria-label="Motion track direction">
            <button
              type="button"
              role="tab"
              aria-selected={track === 'forward'}
              className={`motion-track-tab${track === 'forward' ? ' is-active' : ''}`}
              onClick={() => {
                setIsPlaying(false);
                onPreviewMsChange(null);
                onTrackChange('forward');
              }}
            >
              Forward
            </button>
            {hasReverseTrack ? (
              <>
                <button
                  type="button"
                  role="tab"
                  aria-selected={track === 'reverse'}
                  className={`motion-track-tab is-return${track === 'reverse' ? ' is-active' : ''}`}
                  onClick={() => {
                    setIsPlaying(false);
                    onPreviewMsChange(null);
                    onTrackChange('reverse');
                  }}
                >
                  Return
                </button>
                <button
                  type="button"
                  className="motion-track-tab motion-return-remove"
                  aria-label="Remove custom return track"
                  title="Remove custom Return track (revert to auto-reverse)"
                  onClick={() => {
                    setIsPlaying(false);
                    onPreviewMsChange(null);
                    if (track === 'reverse') onTrackChange('forward');
                    store.removeReverseMotionTrack(nodeId, resolvedClipId);
                  }}
                >
                  ×
                </button>
              </>
            ) : (
              <button
                type="button"
                className="motion-track-tab motion-return-add"
                aria-label="Add custom return track"
                title="Add custom Return track for asymmetric reverse animation"
                onClick={() => {
                  setIsPlaying(false);
                  onPreviewMsChange(null);
                  onTrackChange('reverse');
                }}
              >
                + Return
              </button>
            )}
          </div>

          <button
            type="button"
            className="motion-done-btn"
            aria-label="Finish editing motion timeline"
            onClick={() => {
              setIsPlaying(false);
              onPreviewMsChange(null);
              onDone();
            }}
          >
            Done
          </button>
        </div>
      </div>

      {/* Zone 2: Hero Timeline Track & Diamonds */}
      <div
        ref={trackRef}
        className="motion-track-area"
        data-testid="motion-track-area"
        onDoubleClick={(event) => {
          if ((event.target as HTMLElement).closest('.motion-kf-node') !== null) return;
          const ms = msFromClientX(event.clientX, false);
          insertKeyframeAt(ms);
        }}
        onPointerDown={(event) => {
          if ((event.target as HTMLElement).closest('.motion-kf-node') !== null) return;
          setIsPlaying(false);
          const ms = Math.min(duration, msFromClientX(event.clientX, false));
          playMsRef.current = ms;
          onPreviewMsChange(ms);
          setScrubbing(true);
        }}
      >
        <div className="motion-ruler">
          {ticks.map((ms) => {
            const pct = (ms / Math.max(1, rulerMaxMs)) * 100;
            return (
              <div key={ms} className="motion-tick" style={{ left: `${pct}%` }}>
                <span className="motion-tick-label">{ms}ms</span>
              </div>
            );
          })}
        </div>

        <div className="motion-rail">
          <div
            className={`motion-rail-fill${track === 'reverse' ? ' is-return' : ''}`}
            style={{ width: `${Math.min(100, (duration / Math.max(1, rulerMaxMs)) * 100)}%` }}
          />
        </div>

        <div
          className={`motion-playhead${previewMs !== null ? ' is-previewing' : ''}`}
          style={{ left: `${playheadPct}%` }}
          aria-hidden="true"
        >
          <span className="motion-playhead-cap" />
        </div>

        {keyframes.map((kf, idx) => {
          const shownMs = dragPreview?.kfId === kf.id ? dragPreview.timeMs : kf.timeMs;
          const pct = Math.max(0, Math.min(100, (shownMs / Math.max(1, rulerMaxMs)) * 100));
          const isSelected = previewMs === null && kf.id === activeKf?.id;
          const isDragging = dragPreview?.kfId === kf.id;
          return (
            <button
              key={kf.id}
              type="button"
              className={`motion-kf-node${isSelected ? ' is-selected' : ''}${
                isDragging ? ' is-dragging' : ''
              }${idx === 0 ? ' is-origin' : ''}`}
              style={{ left: `${pct}%` }}
              aria-label={`Select keyframe ${kf.name} at ${kf.timeMs}ms`}
              title={
                idx === 0
                  ? `${kf.name} (0ms) — Click to edit`
                  : `${kf.name} (${shownMs}ms) — Click to edit, drag to move`
              }
              onPointerDown={(event) => {
                event.stopPropagation();
                setIsPlaying(false);
                onPreviewMsChange(null);
                onSelectKeyframe(kf.id);
                if (idx > 0) {
                  diamondDragRef.current = {
                    kfId: kf.id,
                    startClientX: event.clientX,
                    origTimeMs: kf.timeMs,
                    started: false,
                    latestMs: kf.timeMs,
                  };
                  setDragPreview(null);
                  setDiamondArmed(true);
                }
              }}
            >
              <span className="motion-kf-diamond" />
              <span className="motion-kf-caption">{kf.name}</span>
            </button>
          );
        })}
      </div>

      {/* Zone 3: Unified Transport + Add Keyframe + Compact Active Keyframe Properties */}
      <div className="motion-footer-bar">
        <div className="motion-dock-transport">
          <button
            type="button"
            className="motion-icon-ghost"
            aria-label="Reset playhead"
            title="Jump to Start (0ms)"
            onClick={handleReset}
          >
            <RestartIcon size={12} />
          </button>
          <button
            type="button"
            className="motion-icon-ghost"
            aria-label="Previous keyframe"
            title="Previous keyframe"
            disabled={activeIdx <= 0 && previewMs === null}
            onClick={() => handleStepKeyframe(-1)}
          >
            ‹
          </button>
          <button
            type="button"
            className={`motion-play-btn${isPlaying ? ' is-playing' : ''}`}
            aria-label={isPlaying ? 'Pause motion preview' : 'Play motion preview'}
            onClick={handleTogglePlay}
          >
            <PlayIcon size={10} />
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>
          <button
            type="button"
            className="motion-icon-ghost"
            aria-label="Next keyframe"
            title="Next keyframe"
            disabled={activeIdx >= keyframes.length - 1 && previewMs === null}
            onClick={() => handleStepKeyframe(1)}
          >
            ›
          </button>

          <span className="motion-time-readout">
            {Math.round(displayMs)}
            <span className="motion-time-muted"> / {Math.round(duration)}ms</span>
            {previewMs !== null ? <span className="motion-time-preview"> · Preview</span> : null}
          </span>

          <span className="motion-vsep" aria-hidden="true" />

          <button
            type="button"
            className="motion-add-kf-btn"
            aria-label="Add keyframe"
            title="Insert keyframe at playhead or midpoint (or double-click track)"
            onClick={handleAddKeyframe}
          >
            <PlusIcon size={11} />
            <span>{addButtonLabel}</span>
          </button>
          <button
            type="button"
            className="motion-icon-ghost"
            aria-label="Duplicate keyframe"
            title="Duplicate active keyframe at end"
            onClick={handleDuplicateKeyframe}
          >
            <DuplicateIcon size={12} />
          </button>
        </div>

        {activeKf !== undefined ? (
          <div className="motion-kf-inline">
            <input
              type="text"
              className="motion-quiet-input motion-quiet-name"
              aria-label="Keyframe name"
              title="Keyframe name"
              value={activeKf.name}
              onChange={(event) =>
                store.updateMotionKeyframe(
                  nodeId,
                  activeKf.id,
                  { name: event.target.value },
                  track,
                  resolvedClipId,
                )
              }
            />
            <label className="motion-quiet-time-wrap" title={isFirstKf ? 'Start is pinned at 0ms' : 'Keyframe time (ms)'}>
              <input
                type="number"
                className="motion-quiet-input motion-quiet-num"
                aria-label="Keyframe time ms"
                min={isFirstKf ? 0 : 10}
                max={10000}
                step={10}
                disabled={isFirstKf}
                value={activeKf.timeMs}
                onChange={(event) =>
                  store.updateMotionKeyframe(
                    nodeId,
                    activeKf.id,
                    { timeMs: Math.max(10, Number(event.target.value)) },
                    track,
                    resolvedClipId,
                  )
                }
              />
              <span className="motion-quiet-unit">ms</span>
            </label>
            <select
              className="motion-quiet-select"
              aria-label="Keyframe easing"
              disabled={isFirstKf}
              title={isFirstKf ? 'Base keyframe' : 'Easing curve entering this keyframe'}
              value={activeKf.easing}
              onChange={(event) =>
                store.updateMotionKeyframe(
                  nodeId,
                  activeKf.id,
                  { easing: event.target.value as PrototypeEasing },
                  track,
                  resolvedClipId,
                )
              }
            >
              {isFirstKf ? (
                <option value={activeKf.easing}>Base</option>
              ) : (
                PROTOTYPE_EASINGS.map((easing) => (
                  <option key={easing} value={easing}>
                    {EASING_LABELS[easing]}
                  </option>
                ))
              )}
            </select>
            <button
              type="button"
              className="motion-icon-ghost is-danger"
              aria-label="Delete keyframe"
              title={
                isFirstKf
                  ? 'Start (0ms) cannot be deleted'
                  : keyframes.length <= 2
                    ? 'At least 2 keyframes required'
                    : 'Delete keyframe'
              }
              disabled={isFirstKf || keyframes.length <= 2}
              onClick={() => {
                if (isFirstKf || keyframes.length <= 2) return;
                const fallback = keyframes[Math.max(0, activeIdx - 1)] ?? keyframes[0];
                if (
                  store.removeMotionKeyframe(nodeId, activeKf.id, track, resolvedClipId) &&
                  fallback !== undefined
                ) {
                  onSelectKeyframe(fallback.id);
                }
              }}
            >
              <TrashIcon size={12} />
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
