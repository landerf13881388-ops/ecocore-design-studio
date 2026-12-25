import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  DocumentStore,
  MotionPlaybackMode,
  MotionTrigger,
  NodeId,
} from '../engine';
import {
  clipDurationMs,
  descendantsOf,
  getClipChannelTracks,
  getClipPresetBlocks,
  getMotionClip,
  getMotionClips,
  MOTION_TRIGGERS,
} from '../engine';
import { PlusIcon, TrashIcon } from './icons';
import { CanvasContextMenu } from './ContextMenu';
import type { ContextMenuEntry } from './ContextMenu';
import type { ActivePresetDrag } from './EcoMotionInspector';
import { StudioSelect } from './StudioSelect';
import { useDocument } from './useDocument';
import { useModesI18n } from './i18n-modes';

export interface EcoMotionLeftPanelProps {
  readonly store: DocumentStore;
  readonly targetNodeId: NodeId | null;
  readonly availableTargets: readonly {
    readonly id: NodeId;
    readonly name: string;
    readonly isArtboard: boolean;
  }[];
  readonly activeClipId: string | undefined;
  readonly track: 'forward' | 'reverse';
  readonly selection: readonly NodeId[];
  readonly activePresetDrag?: ActivePresetDrag | null;
  readonly onSelectTarget: (nodeId: NodeId) => void;
  readonly onCreateTargetTimeline: (nodeId: NodeId) => void;
  readonly onSelectClip: (clipId: string) => void;
  readonly onCreateClip: (
    trigger: MotionTrigger,
    options?: { readonly mode?: MotionPlaybackMode; readonly name?: string },
  ) => void;
  readonly onDeleteClip: (clipId: string) => void;
  readonly onSelectNodes: (ids: readonly NodeId[]) => void;
  readonly onSwitchToDesign?: () => void;
  readonly onAddClipToMotionAssets?: (clipId: string) => void;
  readonly onRemoveClipFromMotionAssets?: (clipId: string) => void;
  readonly onOpenEcoFlow?: () => void;
}

const TRIGGER_SHORT: Record<MotionTrigger, string> = {
  click: 'Click',
  hover: 'Hover',
  press: 'Press',
  auto: 'Auto',
};

const TRIGGER_META: Record<MotionTrigger, string> = {
  click: 'Click',
  hover: 'Hover',
  press: 'Press',
  auto: 'Auto',
};

const MODE_OPTIONS: readonly { readonly value: MotionPlaybackMode; readonly label: string }[] = [
  { value: 'toggle', label: 'Toggle' },
  { value: 'once', label: 'Once' },
  { value: 'loop', label: 'Loop' },
  { value: 'ping-pong', label: 'Ping-Pong' },
];

const QUICK_DURATIONS = [200, 300, 500, 1000] as const;

const NEW_CLIP_TEMPLATES: readonly {
  readonly id: string;
  readonly trigger: MotionTrigger;
  readonly mode: MotionPlaybackMode;
  readonly name: string;
  readonly label: string;
  readonly hint: string;
}[] = [
  {
    id: 'click-toggle',
    trigger: 'click',
    mode: 'toggle',
    name: 'Click Toggle',
    label: 'Click Toggle',
    hint: 'Interactive',
  },
  {
    id: 'page-entrance',
    trigger: 'auto',
    mode: 'once',
    name: 'Page Entrance',
    label: 'Page Entrance',
    hint: 'Auto · Once',
  },
  {
    id: 'ambient-loop',
    trigger: 'auto',
    mode: 'loop',
    name: 'Ambient Loop',
    label: 'Ambient Loop',
    hint: 'Auto · Loop',
  },
  {
    id: 'hover-state',
    trigger: 'hover',
    mode: 'toggle',
    name: 'Hover State',
    label: 'Hover State',
    hint: 'Hover',
  },
  {
    id: 'press-state',
    trigger: 'press',
    mode: 'toggle',
    name: 'Press State',
    label: 'Press State',
    hint: 'Press',
  },
];

/**
 * Dedicated Left Panel for the standalone EcoMotion workspace:
 * tactile segmented trigger/playback controls, inline clip renaming,
 * quick duration presets, and animated scene hierarchy.
 */
export function EcoMotionLeftPanel({
  store,
  targetNodeId,
  availableTargets,
  activeClipId,
  track,
  selection: _selection,
  activePresetDrag: _activePresetDrag = null,
  onSelectTarget,
  onCreateTargetTimeline,
  onSelectClip,
  onCreateClip,
  onDeleteClip,
  onSelectNodes: _onSelectNodes,
  onSwitchToDesign,
  onAddClipToMotionAssets,
  onRemoveClipFromMotionAssets,
  onOpenEcoFlow,
}: EcoMotionLeftPanelProps) {
  const { m, dir, isRtl } = useModesI18n();
  const doc = useDocument(store);
  const triggerLabel = (trig: MotionTrigger): string =>
    trig === 'click'
      ? m.emTriggerClick
      : trig === 'hover'
        ? m.emTriggerHover
        : trig === 'press'
          ? m.emTriggerPress
          : m.emTriggerAuto;
  const modeLabel = (mode: MotionPlaybackMode): string =>
    mode === 'toggle'
      ? m.emModeToggle
      : mode === 'once'
        ? m.emModeOnce
        : mode === 'loop'
          ? m.emModeLoop
          : m.emModePingPong;
  const templateLabel = (id: string, fallback: string): string =>
    id === 'click-toggle'
      ? m.emTplClickToggle
      : id === 'page-entrance'
        ? m.emTplPageEntrance
        : id === 'ambient-loop'
          ? m.emTplAmbientLoop
          : id === 'hover-state'
            ? m.emTplHoverState
            : id === 'press-state'
              ? m.emTplPressState
              : fallback;
  const [addClipOpen, setAddClipOpen] = useState(false);
  const [renamingClipId, setRenamingClipId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [durationDraft, setDurationDraft] = useState<string | null>(null);
  const durationDraftRef = useRef<string | null>(null);
  const [scrubbingDuration, setScrubbingDuration] = useState(false);
  const durationScrubRef = useRef<{ readonly startY: number; readonly startVal: number; moved: boolean } | null>(null);
  const durationDirtyRef = useRef(false);
  const skipDurationBlurRef = useRef(false);
  const skipRenameBlurRef = useRef(false);
  const [clipMenu, setClipMenu] = useState<{
    readonly x: number;
    readonly y: number;
    readonly clipId: string;
  } | null>(null);

  const addMenuRef = useRef<HTMLDivElement | null>(null);
  const activeClipElRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    activeClipElRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [activeClipId]);

  useEffect(() => {
    if (!addClipOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (addMenuRef.current !== null && !addMenuRef.current.contains(event.target as Node)) {
        setAddClipOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAddClipOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [addClipOpen]);

  const targetNode = targetNodeId !== null ? doc.nodes[targetNodeId] : undefined;
  const timeline = targetNode?.motion;
  const clips = useMemo(
    () => (timeline !== undefined ? getMotionClips(timeline) : []),
    [timeline],
  );
  const activeClip = useMemo(
    () => (timeline !== undefined ? getMotionClip(timeline, activeClipId) : undefined),
    [timeline, activeClipId],
  );
  const savedMotionAssetClipIds = useMemo(() => {
    const ids = new Set<string>();
    if (targetNodeId === null) return ids;
    for (const asset of doc.motionAssets ?? []) {
      if (asset.sourceNodeId === targetNodeId) {
        ids.add(asset.clipId);
      }
    }
    return ids;
  }, [doc.motionAssets, targetNodeId]);
  const activeChannelTracks = useMemo(
    () => (activeClip !== undefined ? (getClipChannelTracks(activeClip, track) ?? []) : []),
    [activeClip, track],
  );
  const activePresetBlocks = useMemo(
    () => (activeClip !== undefined ? (getClipPresetBlocks(activeClip, track) ?? []) : []),
    [activeClip, track],
  );

  const channelCountsByNode = useMemo(() => {
    const counts = new Map<NodeId, number>();
    for (const tr of activeChannelTracks) {
      counts.set(tr.nodeId, (counts.get(tr.nodeId) ?? 0) + 1);
    }
    return counts;
  }, [activeChannelTracks]);

  const presetCountsByNode = useMemo(() => {
    const counts = new Map<NodeId, number>();
    for (const blk of activePresetBlocks) {
      counts.set(blk.nodeId, (counts.get(blk.nodeId) ?? 0) + 1);
    }
    return counts;
  }, [activePresetBlocks]);

  const scopeLayers = useMemo(() => {
    if (targetNodeId === null) return [];
    const allIds = descendantsOf(doc.nodes, targetNodeId, false);
    const list: {
      readonly id: NodeId;
      readonly name: string;
      readonly type: string;
      readonly depth: number;
      readonly channels: number;
      readonly presets: number;
    }[] = [];
    const walk = (parentId: NodeId, depth: number) => {
      const parent = doc.nodes[parentId];
      if (parent === undefined) return;
      for (const childId of parent.children) {
        const child = doc.nodes[childId];
        if (child === undefined) continue;
        list.push({
          id: child.id,
          name: child.name,
          type: child.type,
          depth,
          channels: channelCountsByNode.get(child.id) ?? 0,
          presets: presetCountsByNode.get(child.id) ?? 0,
        });
        walk(child.id, depth + 1);
      }
    };
    if (allIds.length > 0) walk(targetNodeId, 0);
    return list;
  }, [doc.nodes, targetNodeId, channelCountsByNode, presetCountsByNode]);

  const activeDuration = activeClip !== undefined ? clipDurationMs(activeClip, track) : 300;

  const commitClipRename = (clipId: string) => {
    const trimmed = renameDraft.trim();
    if (targetNodeId !== null && trimmed.length > 0) {
      store.updateMotionSettings(targetNodeId, { name: trimmed }, clipId);
    }
    setRenamingClipId(null);
  };

  useEffect(() => {
    if (!scrubbingDuration) return;
    const handleMove = (event: PointerEvent) => {
      const s = durationScrubRef.current;
      if (s === null || targetNodeId === null || activeClip === undefined) return;
      const dy = s.startY - event.clientY; // up = increase
      if (!s.moved) {
        if (Math.abs(dy) < 2) return;
        s.moved = true;
        store.beginTransaction('Scrub Clip Duration');
      }
      const mult = event.shiftKey ? 10 : event.altKey ? 0.1 : 1;
      const raw = s.startVal + dy * 5 * mult;
      const clamped = Math.min(10000, Math.max(50, Math.round(raw / 10) * 10));
      store.updateMotionSettings(targetNodeId, { durationMs: clamped, track }, activeClip.id);
    };
    const handleUp = () => {
      const wasMoved = durationScrubRef.current?.moved === true;
      durationScrubRef.current = null;
      setScrubbingDuration(false);
      if (wasMoved) {
        store.commitTransaction();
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
  }, [scrubbingDuration, targetNodeId, activeClip, store, track]);

  const commitDuration = (raw: string, force = false) => {
    const wasDirty =
      durationDirtyRef.current ||
      (durationDraftRef.current !== null && raw.trim() !== String(activeDuration));
    durationDirtyRef.current = false;
    durationDraftRef.current = null;
    setDurationDraft(null);
    if (!force && !wasDirty) return;
    if (targetNodeId === null || activeClip === undefined) return;
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed) && parsed >= 50) {
      const clamped = Math.min(10000, Math.max(50, Math.round(parsed / 10) * 10));
      store.updateMotionSettings(targetNodeId, { durationMs: clamped, track }, activeClip.id);
    }
  };

  return (
    <div className={`em-left-panel${isRtl ? ' is-rtl' : ''}`} dir={dir} data-testid="ecomotion-left-panel">
      {/* 1. Composition Scope */}
      <section className="em-side-section">
        <div className="em-side-section-head">
          <span className="em-side-heading">{m.emComposition}</span>
        </div>
        <div className="em-select-shell">
          <StudioSelect
            className="em-side-select"
            ariaLabel={m.emComposition}
            testId="em-composition-select"
            value={targetNodeId ?? ''}
            placeholder={m.emNoArtboard}
            disabled={availableTargets.length === 0}
            options={availableTargets.map((item) => ({
              value: item.id,
              label: item.isArtboard ? item.name : item.name,
              meta: item.isArtboard ? m.emArtboard : m.emLayer,
            }))}
            onChange={(nextId) => {
              if (nextId !== '') onSelectTarget(nextId);
            }}
          />
        </div>
      </section>

      {/* 2. Animation Clips */}
      <section className="em-side-section">
        <div className="em-side-section-head">
          <span className="em-side-heading">{m.emClips}</span>
          {targetNodeId !== null && timeline !== undefined ? (
            <div className="ecomotion-menu-anchor" ref={addMenuRef}>
              <button
                type="button"
                className="em-side-icon-btn"
                aria-label={m.emNewClip}
                aria-expanded={addClipOpen}
                title={m.emNewClip}
                onClick={() => setAddClipOpen((open) => !open)}
              >
                <PlusIcon size={11} />
                <span>{m.emNewClip}</span>
              </button>
              {addClipOpen ? (
                <div className="ecomotion-dropdown is-right is-new-clip" role="menu">
                  {NEW_CLIP_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      role="menuitem"
                      className="ecomotion-dropdown-item is-clip-template"
                      data-testid={`em-new-clip-${tpl.id}`}
                      onClick={() => {
                        setAddClipOpen(false);
                        onCreateClip(tpl.trigger, { mode: tpl.mode, name: tpl.name });
                      }}
                    >
                      <span className="em-clip-template-main">
                        <span className={`motion-clip-dot is-${tpl.trigger}`} aria-hidden="true" />
                        <span>{templateLabel(tpl.id, tpl.label)}</span>
                      </span>
                      <span className="em-clip-template-hint">{triggerLabel(tpl.trigger)}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {targetNodeId !== null && timeline === undefined ? (
          <div className="em-side-empty">
            <p>{m.emInitEmpty}</p>
            <button
              type="button"
              className="ecomotion-btn-primary"
              onClick={() => onCreateTargetTimeline(targetNodeId)}
            >
              {m.emInitBtn}
            </button>
          </div>
        ) : (
          <div className="em-clip-list" role="listbox" aria-label="Animation clips">
            {clips.map((clip) => {
              const isSelected = activeClip?.id === clip.id;
              const chCount = (getClipChannelTracks(clip, 'forward') ?? []).length;
              const fxCount = (getClipPresetBlocks(clip, 'forward') ?? []).length;
              const dur = clipDurationMs(clip, 'forward');
              const isRenaming = renamingClipId === clip.id;
              const isSavedAsset = savedMotionAssetClipIds.has(clip.id);
              return (
                <div
                  key={clip.id}
                  ref={isSelected ? activeClipElRef : undefined}
                  className={`em-clip-item${isSelected ? ' is-active' : ''}`}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onSelectClip(clip.id);
                    setClipMenu({ x: event.clientX, y: event.clientY, clipId: clip.id });
                  }}
                >
                  {isRenaming ? (
                    <div className="em-clip-rename-wrap">
                      <input
                        type="text"
                        className="em-clip-rename-input"
                        aria-label="Rename clip"
                        autoFocus
                        value={renameDraft}
                        onFocus={(e) => {
                          skipRenameBlurRef.current = false;
                          e.currentTarget.select();
                        }}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onBlur={() => {
                          if (skipRenameBlurRef.current) {
                            skipRenameBlurRef.current = false;
                            return;
                          }
                          commitClipRename(clip.id);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            skipRenameBlurRef.current = true;
                            commitClipRename(clip.id);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            skipRenameBlurRef.current = true;
                            setRenamingClipId(null);
                          }
                        }}
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className="em-clip-item-btn"
                      title="Click to select · Double-click to rename · Right-click for Motion Assets"
                      onClick={() => onSelectClip(clip.id)}
                      onDoubleClick={() => {
                        setRenamingClipId(clip.id);
                        setRenameDraft(clip.name);
                      }}
                    >
                      <div className="em-clip-item-top">
                        <span className={`motion-clip-dot is-${clip.trigger}`} aria-hidden="true" />
                        <span className="em-clip-item-name">{clip.name}</span>
                      </div>
                      <div className="em-clip-item-meta">
                        <span>{triggerLabel(clip.trigger)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{dur}ms</span>
                        {fxCount > 0 ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{fxCount} fx</span>
                          </>
                        ) : null}
                        {chCount > 0 ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{chCount} ch</span>
                          </>
                        ) : null}
                        {isSavedAsset ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="em-clip-asset-mark">Asset</span>
                          </>
                        ) : null}
                      </div>
                    </button>
                  )}
                  {!isRenaming ? (
                    <div className="em-clip-row-actions">
                      <button
                        type="button"
                        className="em-clip-rename-btn"
                        aria-label={`Rename ${clip.name}`}
                        title={`Rename ${clip.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setRenamingClipId(clip.id);
                          setRenameDraft(clip.name);
                        }}
                      >
                        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path
                            d="M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L5.8 12.4 2.5 13.5l1.1-3.3 7.7-7.5Z"
                            stroke="currentColor"
                            strokeWidth="1.4"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="em-clip-delete-btn"
                        aria-label={
                          clips.length <= 1 ? `Delete ${clip.name} timeline` : `Delete ${clip.name}`
                        }
                        title={
                          clips.length <= 1
                            ? `Remove ${clip.name} timeline (Ctrl+Z to undo)`
                            : `Delete ${clip.name}`
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteClip(clip.id);
                        }}
                      >
                        <TrashIcon size={12} />
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. Active Clip Behavior (Tactile Segmented Controls) */}
      {targetNodeId !== null && activeClip !== undefined ? (
        <section className="em-side-section">
          <div className="em-side-section-head">
            <span className="em-side-heading">{m.emClipBehavior}</span>
          </div>

          <div className="em-control-block">
            <span className="em-control-caption">{m.emTrigger}</span>
            <div className="em-seg-4" role="radiogroup" aria-label={m.emTrigger}>
              {MOTION_TRIGGERS.map((trig) => (
                <button
                  key={trig}
                  type="button"
                  role="radio"
                  aria-checked={activeClip.trigger === trig}
                  className={`em-seg-cell${activeClip.trigger === trig ? ' is-active' : ''}`}
                  onClick={() =>
                    store.updateMotionSettings(targetNodeId, { trigger: trig }, activeClip.id)
                  }
                >
                  {triggerLabel(trig)}
                </button>
              ))}
            </div>
          </div>

          <div className="em-control-block">
            <span className="em-control-caption">{m.emPlayback}</span>
            <div className="em-seg-4" role="radiogroup" aria-label={m.emPlayback}>
              {MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={activeClip.mode === opt.value}
                  className={`em-seg-cell${activeClip.mode === opt.value ? ' is-active' : ''}`}
                  onClick={() =>
                    store.updateMotionSettings(targetNodeId, { mode: opt.value }, activeClip.id)
                  }
                >
                  {modeLabel(opt.value)}
                </button>
              ))}
            </div>
          </div>

          <div className="em-control-block">
            <div className="em-duration-head">
              <span className="em-control-caption">{m.emDuration}</span>
              <div className="em-duration-quick" role="group" aria-label="Quick durations">
                {QUICK_DURATIONS.map((ms) => (
                  <button
                    key={ms}
                    type="button"
                    className={`em-dur-chip${activeDuration === ms ? ' is-active' : ''}`}
                    onClick={() =>
                      store.updateMotionSettings(targetNodeId, { durationMs: ms, track }, activeClip.id)
                    }
                  >
                    {ms >= 1000 ? `${ms / 1000}s` : `${ms}`}
                  </button>
                ))}
              </div>
            </div>
            <div className={`em-recessed-field${scrubbingDuration ? ' is-scrubbing' : ''}`}>
              <span
                className="em-scrub-label"
                title="Drag up/down to adjust duration · Shift ×10 · Alt ×0.1"
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  durationScrubRef.current = {
                    startY: event.clientY,
                    startVal: activeDuration,
                    moved: false,
                  };
                  setScrubbingDuration(true);
                }}
              >
                Dur
              </span>
              <input
                type="text"
                inputMode="numeric"
                className="em-recessed-input"
                aria-label="Clip duration ms"
                value={durationDraft ?? String(activeDuration)}
                onFocus={(e) => {
                  durationDirtyRef.current = false;
                  skipDurationBlurRef.current = false;
                  durationDraftRef.current = String(activeDuration);
                  setDurationDraft(String(activeDuration));
                  e.currentTarget.select();
                }}
                onChange={(e) => {
                  durationDirtyRef.current = true;
                  durationDraftRef.current = e.target.value;
                  setDurationDraft(e.target.value);
                }}
                onBlur={(e) => {
                  if (skipDurationBlurRef.current) {
                    skipDurationBlurRef.current = false;
                    return;
                  }
                  commitDuration(e.target.value, false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    skipDurationBlurRef.current = true;
                    commitDuration(e.currentTarget.value, true);
                    e.currentTarget.blur();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    durationDirtyRef.current = false;
                    skipDurationBlurRef.current = true;
                    durationDraftRef.current = null;
                    setDurationDraft(null);
                    e.currentTarget.blur();
                  }
                }}
              />
              <span
                className="em-field-unit is-scrubbable"
                title="Drag up/down to scrub duration"
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  durationScrubRef.current = {
                    startY: event.clientY,
                    startVal: activeDuration,
                    moved: false,
                  };
                  setScrubbingDuration(true);
                }}
              >
                ms
              </span>
            </div>
          </div>

          {targetNode?.type === 'frame' &&
          scopeLayers.length > 0 &&
          activeClip.trigger !== 'auto' ? (
            <div className="em-control-block">
              <span className="em-control-caption">{m.emHitTarget}</span>
              <div className="em-select-shell">
                <StudioSelect
                  className="em-side-select"
                  ariaLabel={m.emHitTarget}
                  testId="em-hit-target-select"
                  value={activeClip.hitTargetNodeId ?? ''}
                  options={[
                    { value: '', label: m.emHitTargetAuto },
                    ...scopeLayers.map((layer) => ({
                      value: layer.id,
                      label:
                        layer.depth > 0
                          ? `${'· '.repeat(Math.min(layer.depth, 3))}${layer.name}`
                          : layer.name,
                    })),
                  ]}
                  onChange={(next) => {
                    store.updateMotionSettings(
                      targetNodeId,
                      { hitTargetNodeId: next === '' ? null : next },
                      activeClip.id,
                    );
                  }}
                />
              </div>
              {(() => {
                const drivenCount = scopeLayers.filter(
                  (l) => l.channels > 0 || l.presets > 0,
                ).length;
                if (drivenCount === 0) return null;
                return (
                  <span className="em-hit-target-hint" data-testid="em-hit-target-scope-hint">
                    {drivenCount === 1
                      ? 'Drives 1 animated layer in this clip'
                      : `Drives ${drivenCount} layers in this clip · Use a separate clip for independent controls`}
                  </span>
                );
              })()}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 4. Lean Stage Summary (Unified AE Timeline below owns layers, bars, and switches) */}
      <section className="em-side-section is-footer-summary" data-testid="em-left-stage-summary">
        {scopeLayers.length === 0 ? (
          <div className="em-side-empty">
            <p className="em-side-muted">{m.emEmptyLayers}</p>
            {onSwitchToDesign !== undefined ? (
              <button
                type="button"
                className="ecomotion-mini-btn em-switch-design-btn"
                data-testid="em-switch-to-design-btn"
                onClick={onSwitchToDesign}
              >
                {m.emSwitchDesign}
              </button>
            ) : null}
          </div>
        ) : (
          <div className="em-side-footer-meta">
            <span>
              {m.emLayersInComp === 'layers in composition'
                ? `${scopeLayers.length} ${scopeLayers.length === 1 ? 'layer' : 'layers'} in composition`
                : `${scopeLayers.length} ${m.emLayersInComp}`}
            </span>
            <span className="em-side-footer-hint">{m.emTimelineHint}</span>
          </div>
        )}
      </section>
      {clipMenu !== null ? (
        <CanvasContextMenu
          position={{ x: clipMenu.x, y: clipMenu.y }}
          items={((): ContextMenuEntry[] => {
            const isSaved = savedMotionAssetClipIds.has(clipMenu.clipId);
            const entries: ContextMenuEntry[] = [
              {
                id: 'add-motion-asset',
                label: isSaved ? 'Update Motion Asset' : 'Add to Motion Assets',
                disabled: targetNodeId === null || onAddClipToMotionAssets === undefined,
              },
            ];
            if (isSaved) {
              entries.push({
                id: 'remove-motion-asset',
                label: 'Remove from Motion Assets',
                disabled: onRemoveClipFromMotionAssets === undefined,
              });
            }
            if (onOpenEcoFlow !== undefined) {
              entries.push({
                id: 'open-ecoflow',
                label: 'Open in EcoFlow',
                disabled: false,
              });
            }
            entries.push(
              'separator',
              { id: 'rename-clip', label: 'Rename', disabled: false },
              { id: 'delete-clip', label: 'Delete', disabled: false },
            );
            return entries;
          })()}
          onCommand={(cmd) => {
            const targetClip = clips.find((c) => c.id === clipMenu.clipId);
            if (cmd === 'add-motion-asset') {
              onAddClipToMotionAssets?.(clipMenu.clipId);
            } else if (cmd === 'remove-motion-asset') {
              onRemoveClipFromMotionAssets?.(clipMenu.clipId);
            } else if (cmd === 'open-ecoflow') {
              onOpenEcoFlow?.();
            } else if (cmd === 'rename-clip' && targetClip !== undefined) {
              setRenamingClipId(targetClip.id);
              setRenameDraft(targetClip.name);
            } else if (cmd === 'delete-clip') {
              onDeleteClip(clipMenu.clipId);
            }
          }}
          onClose={() => setClipMenu(null)}
        />
      ) : null}
    </div>
  );
}
