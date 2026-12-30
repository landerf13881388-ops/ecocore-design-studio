import { useMemo } from 'react';
import type {
  DocumentStore,
  FrameNode,
  NodeId,
  PrototypeConditionalBranch,
  PrototypeActionType,
  PrototypeConditionOp,
  PrototypeDeviceId,
  PrototypeDragDirection,
  PrototypeEasing,
  PrototypeInteraction,
  PrototypeOverflowScroll,
  PrototypeOverlayPosition,
  PrototypeScaleMode,
  PrototypeScrollBehavior,
  PrototypeScrollThresholdDirection,
  PrototypeStageBg,
  PrototypeTransitionDirection,
  PrototypeTransitionType,
  PrototypeTrigger,
  PrototypeVariableOp,
  VariablePrimitive,
} from '../engine';
import {
  actionNeedsTargetFrame,
  actionSupportsTransition,
  collectFrameMotionNodes,
  descendantsOf,
  effectiveScrollBehavior,
  findOwningMotionNode,
  getMotionClips,
  listPrototypeFrames,
  listVariantSets,
  listVariantStates,
  normalizePrototypeSettings,
  owningPrototypeFrame,
  owningVariantSet,
  PROTOTYPE_ACTIONS,
  PROTOTYPE_CONDITION_OPS,
  PROTOTYPE_DEVICE_PRESETS,
  PROTOTYPE_DRAG_DIRECTIONS,
  PROTOTYPE_EASINGS,
  PROTOTYPE_OVERLAY_POSITIONS,
  PROTOTYPE_SCALE_MODES,
  PROTOTYPE_SCROLL_THRESHOLD_DIRECTIONS,
  PROTOTYPE_STAGE_BGS,
  PROTOTYPE_TRANSITION_DIRECTIONS,
  PROTOTYPE_TRANSITION_TYPES,
  PROTOTYPE_TRIGGERS,
  PROTOTYPE_VARIABLE_OPS,
  transitionNeedsDirection,
} from '../engine';
import { PlayIcon, PlusIcon, TrashIcon } from './icons';
import { StudioSelect } from './StudioSelect';
import { useDocumentForPanel } from './useDocument';
import { usePanelsI18n } from './i18n-panels';

export interface PrototypePanelProps {
  readonly store: DocumentStore;
  readonly selection: readonly NodeId[];
  readonly selectedInteractionId: string | null;
  readonly onSelectInteraction: (id: string | null) => void;
  readonly onSelectNodes?: ((ids: readonly NodeId[]) => void) | undefined;
  readonly onPlayFlow?: ((flowId?: string) => void) | undefined;
  readonly activeMotionNodeId?: NodeId | null | undefined;
  readonly activeMotionClipId?: string | null | undefined;
  readonly onEditMotion?: ((nodeId: NodeId | null, clipId?: string) => void) | undefined;
  readonly onSelectMotionClip?: ((clipId: string) => void) | undefined;
  readonly onOpenEcoFlow?: (() => void) | undefined;
}

const TRIGGER_LABELS: Readonly<Record<PrototypeTrigger, string>> = {
  click: 'On click',
  hover: 'While hovering',
  press: 'While pressing',
  'mouse-enter': 'Mouse enter',
  'mouse-leave': 'Mouse leave',
  'after-delay': 'After delay',
  'key-down': 'Key press',
  drag: 'On drag',
  'scroll-threshold': 'On scroll',
};

const DRAG_DIRECTION_LABELS: Readonly<Record<PrototypeDragDirection, string>> = {
  any: 'Any direction',
  left: 'Drag left',
  right: 'Drag right',
  up: 'Drag up',
  down: 'Drag down',
};

const SCROLL_DIRECTION_LABELS: Readonly<Record<PrototypeScrollThresholdDirection, string>> = {
  down: 'Scrolling down',
  up: 'Scrolling up',
  both: 'Either direction',
};

const OVERFLOW_SCROLL_LABELS: Readonly<Record<PrototypeOverflowScroll, string>> = {
  none: 'No scrolling',
  vertical: 'Vertical',
  horizontal: 'Horizontal',
  both: 'Horizontal & vertical',
};

const SCROLL_BEHAVIOR_LABELS: Readonly<Record<PrototypeScrollBehavior, string>> = {
  scroll: 'Scroll with parent',
  fixed: 'Fixed (stay in place)',
  sticky: 'Sticky (stop at top edge)',
};

const ACTION_LABELS: Readonly<Record<PrototypeActionType, string>> = {
  navigate: 'Navigate to',
  'play-motion': 'Legacy EcoMotion clip',
  'change-to': 'Change to',
  'open-overlay': 'Open overlay',
  'swap-overlay': 'Swap overlay',
  'close-overlay': 'Close overlay',
  back: 'Back',
  'scroll-to': 'Scroll to',
  'open-url': 'Open URL',
  'set-variable': 'Set variable',
  conditional: 'Conditional (If / Else)',
};

const UI_PROTOTYPE_ACTIONS = PROTOTYPE_ACTIONS.filter((a) => a !== 'play-motion');

const VARIABLE_OP_LABELS: Readonly<Record<PrototypeVariableOp, string>> = {
  set: 'Set to',
  add: 'Add (+)',
  subtract: 'Subtract (−)',
  toggle: 'Toggle',
};

const CONDITION_OP_LABELS: Readonly<Record<PrototypeConditionOp, string>> = {
  eq: 'Equals (==)',
  neq: 'Not equal (!=)',
  gt: 'Greater than (>)',
  gte: 'Greater or equal (>=)',
  lt: 'Less than (<)',
  lte: 'Less or equal (<=)',
};

const SCALE_MODE_LABELS: Readonly<Record<PrototypeScaleMode, string>> = {
  'fit-width': 'Fit width',
  fit: 'Fit screen',
  actual: '100% actual',
  fill: 'Fill viewport',
};

const STAGE_BG_LABELS: Readonly<Record<PrototypeStageBg, string>> = {
  dark: 'Dark',
  charcoal: 'Slate',
  light: 'Light',
};

const TRANSITION_LABELS: Readonly<Record<PrototypeTransitionType, string>> = {
  instant: 'Instant',
  dissolve: 'Dissolve',
  'smart-animate': 'Smart Animate',
  'move-in': 'Move in',
  'move-out': 'Move out',
  push: 'Push',
  'slide-in': 'Slide in',
  'slide-out': 'Slide out',
};

const EASING_LABELS: Readonly<Record<PrototypeEasing, string>> = {
  linear: 'Linear',
  'ease-in': 'Ease in',
  'ease-out': 'Ease out',
  'ease-in-out': 'Ease in-out',
  spring: 'Spring',
};

const OVERLAY_POSITION_LABELS: Readonly<Record<PrototypeOverlayPosition, string>> = {
  center: 'Centered',
  'top-left': 'Top left',
  'top-center': 'Top center',
  'top-right': 'Top right',
  'bottom-left': 'Bottom left',
  'bottom-center': 'Bottom center',
  'bottom-right': 'Bottom right',
  manual: 'Manual (X, Y)',
  'relative-below': 'Below trigger',
  'relative-above': 'Above trigger',
  'relative-left': 'Left of trigger',
  'relative-right': 'Right of trigger',
};

const DIRECTION_LABELS: Readonly<Record<PrototypeTransitionDirection, string>> = {
  left: 'Left',
  right: 'Right',
  top: 'Top',
  bottom: 'Bottom',
};

const BRANCH_ACTIONS = UI_PROTOTYPE_ACTIONS.filter(
  (a): a is Exclude<PrototypeConditionalBranch['action'], 'play-motion'> => a !== 'conditional',
);

const FOLD_PRESETS = [1080, 900, 844, 720] as const;

function parseVariableInput(raw: string, type: 'color' | 'number' | 'string' | 'boolean' | undefined): VariablePrimitive {
  if (type === 'number') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  if (type === 'boolean') {
    return raw.toLowerCase() === 'true';
  }
  return raw;
}

export function PrototypePanel({
  store,
  selection,
  selectedInteractionId,
  onSelectInteraction,
  onSelectNodes,
  onPlayFlow,
  activeMotionNodeId = null,
  activeMotionClipId: _activeMotionClipId = null,
  onEditMotion,
  onSelectMotionClip: _onSelectMotionClip,
  onOpenEcoFlow,
}: PrototypePanelProps) {
  const { p } = usePanelsI18n();
  const doc = useDocumentForPanel(store);
  const frames = useMemo(
    () => listPrototypeFrames(doc.nodes, doc.rootId),
    [doc.nodes, doc.rootId],
  );
  const flows = useMemo(() => Object.values(doc.flows ?? {}), [doc.flows]);

  const singleId = selection.length === 1 ? selection[0] ?? null : null;
  const node = singleId === null ? undefined : doc.nodes[singleId];
  const isTopLevelFrame =
    node !== undefined && node.type === 'frame' && node.parent === doc.rootId;
  const nodeFlow = isTopLevelFrame ? flows.find((f) => f.startFrameId === node.id) : undefined;
  const ownerFrameId =
    singleId === null ? null : owningPrototypeFrame(doc.nodes, doc.rootId, singleId);

  const owningMotionId = useMemo(() => {
    if (singleId !== null) {
      const fromSingle = findOwningMotionNode(doc.nodes, singleId);
      if (fromSingle !== null) return fromSingle;
    }
    if (selection.length > 0) {
      const firstOwner = findOwningMotionNode(doc.nodes, selection[0]!);
      if (
        firstOwner !== null &&
        selection.every((id) => findOwningMotionNode(doc.nodes, id) === firstOwner)
      ) {
        return firstOwner;
      }
    }
    if (activeMotionNodeId !== null && doc.nodes[activeMotionNodeId]?.motion !== undefined) {
      return activeMotionNodeId;
    }
    return null;
  }, [doc.nodes, singleId, selection, activeMotionNodeId]);

  const motionNode = owningMotionId === null ? undefined : doc.nodes[owningMotionId];
  const motionTimeline = motionNode?.motion;

  const allMotionNodes = useMemo(() => {
    const out: NodeId[] = [];
    for (const frame of frames) {
      for (const id of collectFrameMotionNodes(doc.nodes, frame.id)) {
        out.push(id);
      }
    }
    return out;
  }, [doc.nodes, frames]);

  const scrollTargets = useMemo(() => {
    if (ownerFrameId === null) return [];
    return descendantsOf(doc.nodes, ownerFrameId, false)
      .map((id) => doc.nodes[id])
      .filter((n): n is NonNullable<typeof n> => n !== undefined && n.id !== singleId);
  }, [doc.nodes, ownerFrameId, singleId]);

  const defaultTargetFrameId = useMemo(() => {
    const other = frames.find((f) => f.id !== ownerFrameId);
    return other?.id ?? frames[0]?.id;
  }, [frames, ownerFrameId]);

  const variablesList = useMemo(() => Object.values(doc.variables ?? {}), [doc.variables]);
  const protoSettings = useMemo(
    () => normalizePrototypeSettings(doc.prototypeSettings),
    [doc.prototypeSettings],
  );

  const variantTargetFrames = useMemo((): readonly FrameNode[] => {
    if (singleId !== null) {
      const owned = owningVariantSet(doc.nodes, singleId);
      if (owned !== null) {
        return listVariantStates(doc.nodes, owned.variantSetId);
      }
      if (node?.type === 'frame' && node.variantSetId !== undefined) {
        return listVariantStates(doc.nodes, node.variantSetId);
      }
    }
    const sets = listVariantSets(doc.nodes, doc.rootId);
    const out: FrameNode[] = [];
    for (const s of sets) {
      for (const st of listVariantStates(doc.nodes, s.id)) {
        out.push(st);
      }
    }
    return out;
  }, [doc.nodes, doc.rootId, singleId, node]);

  const canCreateMotion = selection.length > 0 && motionTimeline === undefined;

  const handleCreateMotion = () => {
    const created =
      selection.length === 1 && node?.type === 'frame' && node.isArtboard === true
        ? { nodeId: node.id, timeline: store.createMotionTimeline(node.id) }
        : store.createMotionTimelineForSelection(selection);
    onSelectNodes?.([created.nodeId]);
    onEditMotion?.(created.nodeId);
  };

  const handleAddInteraction = () => {
    if (singleId === null) return;
    const created = store.addInteraction(singleId, {
      trigger: 'click',
      action: defaultTargetFrameId !== undefined ? 'navigate' : 'back',
      ...(defaultTargetFrameId !== undefined ? { targetId: defaultTargetFrameId } : {}),
    });
    onSelectInteraction(created.id);
  };

  const renderInteractionCard = (interaction: PrototypeInteraction, index: number) => {
    if (singleId === null) return null;
    const isSelected = interaction.id === selectedInteractionId;
    const needsFrameTarget = actionNeedsTargetFrame(interaction.action);
    const supportsTransition = actionSupportsTransition(interaction.action);
    const needsDirection = transitionNeedsDirection(interaction.transition.type);

    return (
      <div
        key={interaction.id}
        className={`proto-card${isSelected ? ' is-selected' : ''}`}
        onClick={() => onSelectInteraction(interaction.id)}
      >
        <div className="proto-card-head">
          <span className="proto-card-title">
            {TRIGGER_LABELS[interaction.trigger]} · {ACTION_LABELS[interaction.action]}
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label={p.ppRemoveInteraction}
            title={p.ppRemoveInteraction}
            onClick={(event) => {
              event.stopPropagation();
              store.removeInteraction(singleId, interaction.id);
              if (isSelected) onSelectInteraction(null);
            }}
          >
            <TrashIcon size={12} />
          </button>
        </div>

        <div className="proto-grid">
          <div className="proto-row-2">
            <div className="proto-field">
              <span className="proto-label">{p.ppTrigger}</span>
              <StudioSelect
                size="sm"
                className="proto-select"
                ariaLabel={`Interaction ${index + 1} trigger`}
                value={interaction.trigger}
                options={PROTOTYPE_TRIGGERS.map((trigger) => ({
                  value: trigger,
                  label: TRIGGER_LABELS[trigger],
                }))}
                onChange={(nextTrigger) =>
                  store.updateInteraction(singleId, interaction.id, {
                    trigger: nextTrigger as PrototypeTrigger,
                  })
                }
              />
            </div>

            <div className="proto-field">
              <span className="proto-label">{p.ppAction}</span>
              <StudioSelect
                size="sm"
                className="proto-select"
                ariaLabel={`Interaction ${index + 1} action`}
                value={interaction.action}
                options={[
                  ...(interaction.action === 'play-motion'
                    ? [{ value: 'play-motion', label: ACTION_LABELS['play-motion'] }]
                    : []),
                  ...UI_PROTOTYPE_ACTIONS.map((action) => ({
                    value: action,
                    label: ACTION_LABELS[action],
                  })),
                ]}
                onChange={(nextVal) => {
                  const nextAction = nextVal as PrototypeActionType;
                  const firstVar = variablesList[0];
                  const targetFallback =
                    nextAction === 'change-to'
                      ? variantTargetFrames[0]?.id ?? defaultTargetFrameId
                      : defaultTargetFrameId;
                  store.updateInteraction(singleId, interaction.id, {
                    action: nextAction,
                    ...(actionNeedsTargetFrame(nextAction) && targetFallback !== undefined
                      ? {
                          targetId: interaction.targetId ?? targetFallback,
                        }
                      : {}),
                    ...(nextAction === 'set-variable' && firstVar !== undefined
                      ? {
                          variableId: interaction.variableId ?? firstVar.id,
                          variableOp: interaction.variableOp ?? 'set',
                          variableValue: interaction.variableValue ?? firstVar.value,
                        }
                      : {}),
                    ...(nextAction === 'conditional' && firstVar !== undefined
                      ? {
                          conditionVariableId: interaction.conditionVariableId ?? firstVar.id,
                          conditionOp: interaction.conditionOp ?? 'eq',
                          conditionValue: interaction.conditionValue ?? firstVar.value,
                          thenAction:
                            interaction.thenAction ??
                            ({
                              action: defaultTargetFrameId !== undefined ? 'navigate' : 'set-variable',
                              ...(defaultTargetFrameId !== undefined
                                ? { targetId: defaultTargetFrameId }
                                : { variableId: firstVar.id, variableOp: 'toggle' }),
                            } satisfies PrototypeConditionalBranch),
                        }
                      : {}),
                  });
                }}
              />
            </div>
          </div>

          {interaction.trigger === 'after-delay' ? (
            <label className="proto-field">
              <span className="proto-label">{p.ppDelay}</span>
              <div className="proto-unit-wrap">
                <input
                  type="number"
                  className="proto-input"
                  aria-label={`Interaction ${index + 1} delay ms`}
                  min={0}
                  max={30000}
                  step={50}
                  value={interaction.delayMs ?? 800}
                  onChange={(event) =>
                    store.updateInteraction(singleId, interaction.id, {
                      delayMs: Number(event.target.value),
                    })
                  }
                />
                <span className="proto-unit">ms</span>
              </div>
            </label>
          ) : null}

          {interaction.trigger === 'key-down' ? (
            <label className="proto-field">
              <span className="proto-label">{p.ppKey}</span>
              <input
                type="text"
                className="proto-input proto-key-input"
                aria-label={`Interaction ${index + 1} key`}
                placeholder="Press a key (e.g. Enter)"
                value={interaction.keyTrigger ?? 'Enter'}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Tab' ||
                    event.key === 'Shift' ||
                    event.key === 'Control' ||
                    event.key === 'Alt' ||
                    event.key === 'Meta'
                  ) {
                    return;
                  }
                  event.preventDefault();
                  const keyName = event.key === ' ' ? 'Space' : event.key;
                  store.updateInteraction(singleId, interaction.id, {
                    keyTrigger: keyName,
                  });
                }}
                onChange={(event) =>
                  store.updateInteraction(singleId, interaction.id, {
                    keyTrigger: event.target.value,
                  })
                }
              />
            </label>
          ) : null}

          {interaction.trigger === 'drag' ? (
            <div className="proto-row-2">
              <label className="proto-field">
                <span className="proto-label">{p.ppDragDir}</span>
                <select
                  className="select proto-select"
                  aria-label={`Interaction ${index + 1} drag direction`}
                  value={interaction.dragDirection ?? 'any'}
                  onChange={(event) =>
                    store.updateInteraction(singleId, interaction.id, {
                      dragDirection: event.target.value as PrototypeDragDirection,
                    })
                  }
                >
                  {PROTOTYPE_DRAG_DIRECTIONS.map((dir) => (
                    <option key={dir} value={dir}>
                      {DRAG_DIRECTION_LABELS[dir]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="proto-field">
                <span className="proto-label">{p.ppThreshold}</span>
                <div className="proto-unit-wrap">
                  <input
                    type="number"
                    className="proto-input"
                    aria-label={`Interaction ${index + 1} drag threshold px`}
                    min={4}
                    max={600}
                    step={4}
                    value={interaction.dragThresholdPx ?? 40}
                    onChange={(event) =>
                      store.updateInteraction(singleId, interaction.id, {
                        dragThresholdPx: Math.max(4, Number(event.target.value) || 40),
                      })
                    }
                  />
                  <span className="proto-unit">px</span>
                </div>
              </label>
            </div>
          ) : null}

          {interaction.trigger === 'scroll-threshold' ? (
            <div className="proto-row-2">
              <label className="proto-field">
                <span className="proto-label">{p.ppScrollY}</span>
                <div className="proto-unit-wrap">
                  <input
                    type="number"
                    className="proto-input"
                    aria-label={`Interaction ${index + 1} scroll threshold px`}
                    min={0}
                    max={20000}
                    step={10}
                    value={interaction.scrollThresholdPx ?? 80}
                    onChange={(event) =>
                      store.updateInteraction(singleId, interaction.id, {
                        scrollThresholdPx: Math.max(0, Number(event.target.value) || 0),
                      })
                    }
                  />
                  <span className="proto-unit">px</span>
                </div>
              </label>

              <label className="proto-field">
                <span className="proto-label">{p.ppWhen}</span>
                <select
                  className="select proto-select"
                  aria-label={`Interaction ${index + 1} scroll direction`}
                  value={interaction.scrollDirection ?? 'down'}
                  onChange={(event) =>
                    store.updateInteraction(singleId, interaction.id, {
                      scrollDirection: event.target.value as PrototypeScrollThresholdDirection,
                    })
                  }
                >
                  {PROTOTYPE_SCROLL_THRESHOLD_DIRECTIONS.map((dir) => (
                    <option key={dir} value={dir}>
                      {SCROLL_DIRECTION_LABELS[dir]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}

          {needsFrameTarget ? (
            <div className="proto-field">
              <span className="proto-label">
                {interaction.action === 'change-to' ? 'Variant state' : 'Destination'}
              </span>
              <StudioSelect
                size="sm"
                className="proto-select"
                ariaLabel={`Interaction ${index + 1} destination`}
                value={interaction.targetId ?? ''}
                options={[
                  { value: '', label: p.ppNone },
                  ...(interaction.action === 'change-to' && variantTargetFrames.length > 0
                    ? variantTargetFrames
                    : frames
                  ).map((frame) => ({ value: frame.id, label: frame.name })),
                ]}
                onChange={(nextTarget) =>
                  store.updateInteraction(singleId, interaction.id, {
                    targetId: nextTarget || undefined,
                  })
                }
              />
            </div>
          ) : null}

          {interaction.action === 'navigate' ? (
            <label className="proto-check-row">
              <input
                type="checkbox"
                aria-label={`Interaction ${index + 1} preserve scroll position`}
                checked={interaction.preserveScrollPosition === true}
                onChange={(event) =>
                  store.updateInteraction(singleId, interaction.id, {
                    preserveScrollPosition: event.target.checked ? true : undefined,
                  })
                }
              />
              <span>{p.ppPreserveScroll}</span>
            </label>
          ) : null}

          {interaction.action === 'play-motion' ? (
            <div className="proto-subblock" data-testid="proto-legacy-motion-notice">
              <p className="proto-quiet-note">
                Legacy clip trigger (still runs in Present). For interactive animation logic, wire it in EcoFlow.
              </p>
              {onOpenEcoFlow !== undefined ? (
                <button
                  type="button"
                  className="proto-action-btn"
                  onClick={() => onOpenEcoFlow()}
                >
                  <span>{p.ppOpenEcoFlow}</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {interaction.action === 'scroll-to' ? (
            <label className="proto-field">
              <span className="proto-label">{p.ppTargetLayer}</span>
              <select
                className="select proto-select"
                aria-label={`Interaction ${index + 1} scroll target`}
                value={interaction.targetId ?? ''}
                onChange={(event) =>
                  store.updateInteraction(singleId, interaction.id, {
                    targetId: event.target.value || undefined,
                  })
                }
              >
                <option value="">{p.ppChooseLayer}</option>
                {scrollTargets.map((target) => (
                  <option key={target.id} value={target.id}>
                    {target.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {interaction.action === 'open-url' ? (
            <label className="proto-field">
              <span className="proto-label">URL</span>
              <input
                type="url"
                className="proto-input"
                aria-label={`Interaction ${index + 1} URL`}
                placeholder="https://example.com"
                value={interaction.url ?? ''}
                onChange={(event) =>
                  store.updateInteraction(singleId, interaction.id, {
                    url: event.target.value,
                  })
                }
              />
            </label>
          ) : null}

          {interaction.action === 'set-variable' ? (
            <div className="proto-subblock">
              {variablesList.length === 0 ? (
                <p className="proto-quiet-note">
                  Create a design variable in the Design tab (under Bind variables) to mutate it at runtime.
                </p>
              ) : (
                <>
                  <label className="proto-field">
                    <span className="proto-label">{p.ppVariable}</span>
                    <select
                      className="select proto-select"
                      aria-label={`Interaction ${index + 1} variable`}
                      value={interaction.variableId ?? ''}
                      onChange={(event) => {
                        const v = doc.variables[event.target.value];
                        store.updateInteraction(singleId, interaction.id, {
                          variableId: event.target.value || undefined,
                          ...(v !== undefined ? { variableValue: v.value } : {}),
                        });
                      }}
                    >
                      <option value="">{p.ppChooseVariable}</option>
                      {variablesList.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name} ({v.type})
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="proto-row-2">
                    <label className="proto-field">
                      <span className="proto-label">{p.ppOperation}</span>
                      <select
                        className="select proto-select"
                        aria-label={`Interaction ${index + 1} variable op`}
                        value={interaction.variableOp ?? 'set'}
                        onChange={(event) =>
                          store.updateInteraction(singleId, interaction.id, {
                            variableOp: event.target.value as PrototypeVariableOp,
                          })
                        }
                      >
                        {PROTOTYPE_VARIABLE_OPS.map((op) => (
                          <option key={op} value={op}>
                            {VARIABLE_OP_LABELS[op]}
                          </option>
                        ))}
                      </select>
                    </label>
                    {(interaction.variableOp ?? 'set') !== 'toggle' ? (
                      <label className="proto-field">
                        <span className="proto-label">{p.ppValue}</span>
                        {(() => {
                          const targetVar = interaction.variableId
                            ? doc.variables[interaction.variableId]
                            : undefined;
                          if (targetVar?.type === 'boolean') {
                            return (
                              <select
                                className="select proto-select"
                                aria-label={`Interaction ${index + 1} variable value`}
                                value={String(interaction.variableValue ?? false)}
                                onChange={(event) =>
                                  store.updateInteraction(singleId, interaction.id, {
                                    variableValue: event.target.value === 'true',
                                  })
                                }
                              >
                                <option value="true">{p.ppTrue}</option>
                                <option value="false">{p.ppFalse}</option>
                              </select>
                            );
                          }
                          return (
                            <input
                              type={targetVar?.type === 'number' ? 'number' : 'text'}
                              className="proto-input"
                              aria-label={`Interaction ${index + 1} variable value`}
                              placeholder={targetVar?.type === 'color' ? '#6366F1' : 'Value'}
                              value={String(interaction.variableValue ?? '')}
                              onChange={(event) =>
                                store.updateInteraction(singleId, interaction.id, {
                                  variableValue: parseVariableInput(
                                    event.target.value,
                                    targetVar?.type,
                                  ),
                                })
                              }
                            />
                          );
                        })()}
                      </label>
                    ) : null}
                  </div>
                </>
              )}
            </div>
          ) : null}

          {interaction.action === 'conditional' ? (
            <div className="proto-subblock">
              {variablesList.length === 0 ? (
                <p className="proto-quiet-note">
                  Add variables in the Design tab (under Bind variables) to branch interactions with If / Else conditions.
                </p>
              ) : (
                <>
                  <label className="proto-field">
                    <span className="proto-label">{p.ppIfVariable}</span>
                    <select
                      className="select proto-select"
                      aria-label={`Interaction ${index + 1} condition variable`}
                      value={interaction.conditionVariableId ?? ''}
                      onChange={(event) => {
                        const v = doc.variables[event.target.value];
                        store.updateInteraction(singleId, interaction.id, {
                          conditionVariableId: event.target.value || undefined,
                          ...(v !== undefined ? { conditionValue: v.value } : {}),
                        });
                      }}
                    >
                      <option value="">{p.ppChooseVariable}</option>
                      {variablesList.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name} ({v.type})
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="proto-row-2">
                    <label className="proto-field">
                      <span className="proto-label">{p.ppCompare}</span>
                      <select
                        className="select proto-select"
                        aria-label={`Interaction ${index + 1} condition op`}
                        value={interaction.conditionOp ?? 'eq'}
                        onChange={(event) =>
                          store.updateInteraction(singleId, interaction.id, {
                            conditionOp: event.target.value as PrototypeConditionOp,
                          })
                        }
                      >
                        {PROTOTYPE_CONDITION_OPS.map((op) => (
                          <option key={op} value={op}>
                            {CONDITION_OP_LABELS[op]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="proto-field">
                      <span className="proto-label">{p.ppValue}</span>
                      {(() => {
                        const condVar = interaction.conditionVariableId
                          ? doc.variables[interaction.conditionVariableId]
                          : undefined;
                        if (condVar?.type === 'boolean') {
                          return (
                            <select
                              className="select proto-select"
                              aria-label={`Interaction ${index + 1} condition value`}
                              value={String(interaction.conditionValue ?? true)}
                              onChange={(event) =>
                                store.updateInteraction(singleId, interaction.id, {
                                  conditionValue: event.target.value === 'true',
                                })
                              }
                            >
                              <option value="true">{p.ppTrue}</option>
                              <option value="false">{p.ppFalse}</option>
                            </select>
                          );
                        }
                        return (
                          <input
                            type={condVar?.type === 'number' ? 'number' : 'text'}
                            className="proto-input"
                            aria-label={`Interaction ${index + 1} condition value`}
                            value={String(interaction.conditionValue ?? '')}
                            onChange={(event) =>
                              store.updateInteraction(singleId, interaction.id, {
                                conditionValue: parseVariableInput(
                                  event.target.value,
                                  condVar?.type,
                                ),
                              })
                            }
                          />
                        );
                      })()}
                    </label>
                  </div>

                  {(['thenAction', 'elseAction'] as const).map((branchKey) => {
                    const branch = interaction[branchKey];
                    const isElse = branchKey === 'elseAction';
                    return (
                      <div key={branchKey} className="proto-row-2">
                        <label className="proto-field">
                          <span className="proto-label">{isElse ? 'Else' : 'Then'}</span>
                          <select
                            className="select proto-select"
                            aria-label={`Interaction ${index + 1} ${isElse ? 'else' : 'then'} action`}
                            value={branch?.action ?? ''}
                            onChange={(event) => {
                              const val = event.target.value;
                              if (val === '') {
                                store.updateInteraction(singleId, interaction.id, {
                                  [branchKey]: undefined,
                                });
                                return;
                              }
                              const nextBranchAction = val as PrototypeConditionalBranch['action'];
                              store.updateInteraction(singleId, interaction.id, {
                                [branchKey]: {
                                  action: nextBranchAction,
                                  ...(actionNeedsTargetFrame(nextBranchAction) &&
                                  defaultTargetFrameId !== undefined
                                    ? { targetId: branch?.targetId ?? defaultTargetFrameId }
                                    : {}),
                                  ...(nextBranchAction === 'set-variable' &&
                                  variablesList[0] !== undefined
                                    ? {
                                        variableId: branch?.variableId ?? variablesList[0].id,
                                        variableOp: branch?.variableOp ?? 'toggle',
                                      }
                                    : {}),
                                } satisfies PrototypeConditionalBranch,
                              });
                            }}
                          >
                            {isElse ? <option value="">{p.ppDoNothing}</option> : null}
                            {BRANCH_ACTIONS.map((a) => (
                              <option key={a} value={a}>
                                {ACTION_LABELS[a]}
                              </option>
                            ))}
                          </select>
                        </label>

                        {branch !== undefined && actionNeedsTargetFrame(branch.action) ? (
                          <label className="proto-field">
                            <span className="proto-label">{p.ppTarget}</span>
                            <select
                              className="select proto-select"
                              aria-label={`Interaction ${index + 1} ${isElse ? 'else' : 'then'} target`}
                              value={branch.targetId ?? ''}
                              onChange={(event) =>
                                store.updateInteraction(singleId, interaction.id, {
                                  [branchKey]: {
                                    ...branch,
                                    targetId: event.target.value || undefined,
                                  },
                                })
                              }
                            >
                              <option value="">{p.ppNone}</option>
                              {(branch.action === 'change-to' && variantTargetFrames.length > 0
                                ? variantTargetFrames
                                : frames
                              ).map((f) => (
                                <option key={f.id} value={f.id}>
                                  {f.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        ) : branch?.action === 'set-variable' ? (
                          <label className="proto-field">
                            <span className="proto-label">{p.ppVariable}</span>
                            <select
                              className="select proto-select"
                              aria-label={`Interaction ${index + 1} ${isElse ? 'else' : 'then'} variable`}
                              value={branch.variableId ?? ''}
                              onChange={(event) =>
                                store.updateInteraction(singleId, interaction.id, {
                                  [branchKey]: {
                                    ...branch,
                                    variableId: event.target.value || undefined,
                                  },
                                })
                              }
                            >
                              {variablesList.map((v) => (
                                <option key={v.id} value={v.id}>
                                  {v.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        ) : null}
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          ) : null}

          {interaction.action === 'open-overlay' || interaction.action === 'swap-overlay' ? (
            <div className="proto-subblock">
              <div className="proto-row-2">
                <label className="proto-field">
                  <span className="proto-label">{p.ppPosition}</span>
                  <select
                    className="select proto-select"
                    aria-label={`Interaction ${index + 1} overlay position`}
                    value={interaction.overlayPosition ?? 'center'}
                    onChange={(event) =>
                      store.updateInteraction(singleId, interaction.id, {
                        overlayPosition: event.target.value as PrototypeOverlayPosition,
                      })
                    }
                  >
                    {PROTOTYPE_OVERLAY_POSITIONS.map((pos) => (
                      <option key={pos} value={pos}>
                        {OVERLAY_POSITION_LABELS[pos]}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="proto-field">
                  <span className="proto-label">{p.ppBackdrop}</span>
                  <div className="proto-unit-wrap">
                    <input
                      type="number"
                      className="proto-input"
                      aria-label={`Interaction ${index + 1} backdrop opacity`}
                      min={0}
                      max={100}
                      step={5}
                      value={Math.round((interaction.backdropOpacity ?? 0.35) * 100)}
                      onChange={(event) =>
                        store.updateInteraction(singleId, interaction.id, {
                          backdropOpacity: Math.max(0, Math.min(100, Number(event.target.value))) / 100,
                        })
                      }
                    />
                    <span className="proto-unit">%</span>
                  </div>
                </label>
              </div>

              <div className="proto-row-2">
                <label className="proto-field">
                  <span className="proto-label">{p.ppBlur}</span>
                  <div className="proto-unit-wrap">
                    <input
                      type="number"
                      className="proto-input"
                      aria-label={`Interaction ${index + 1} backdrop blur`}
                      min={0}
                      max={64}
                      step={2}
                      value={interaction.backdropBlur ?? 0}
                      onChange={(event) => {
                        const blur = Math.max(0, Number(event.target.value) || 0);
                        store.updateInteraction(singleId, interaction.id, {
                          backdropBlur: blur > 0 ? blur : undefined,
                        });
                      }}
                    />
                    <span className="proto-unit">px</span>
                  </div>
                </label>

                <div className="proto-row-2">
                  <label className="proto-field">
                    <span className="proto-label">{p.ppOffsetX}</span>
                    <input
                      type="number"
                      className="proto-input"
                      aria-label={`Interaction ${index + 1} overlay offset x`}
                      value={interaction.overlayOffset?.x ?? 0}
                      onChange={(event) =>
                        store.updateInteraction(singleId, interaction.id, {
                          overlayOffset: {
                            x: Number(event.target.value) || 0,
                            y: interaction.overlayOffset?.y ?? 0,
                          },
                        })
                      }
                    />
                  </label>
                  <label className="proto-field">
                    <span className="proto-label">{p.ppOffsetY}</span>
                    <input
                      type="number"
                      className="proto-input"
                      aria-label={`Interaction ${index + 1} overlay offset y`}
                      value={interaction.overlayOffset?.y ?? 0}
                      onChange={(event) =>
                        store.updateInteraction(singleId, interaction.id, {
                          overlayOffset: {
                            x: interaction.overlayOffset?.x ?? 0,
                            y: Number(event.target.value) || 0,
                          },
                        })
                      }
                    />
                  </label>
                </div>
              </div>

              <label className="proto-check-row">
                <input
                  type="checkbox"
                  checked={interaction.closeOnOutsideClick ?? true}
                  onChange={(event) =>
                    store.updateInteraction(singleId, interaction.id, {
                      closeOnOutsideClick: event.target.checked,
                    })
                  }
                />
                <span>{p.ppCloseOutside}</span>
              </label>
            </div>
          ) : null}

          {supportsTransition ? (
            <div className="proto-subblock">
              <label className="proto-field">
                <span className="proto-label">{p.ppAnimation}</span>
                <select
                  className="select proto-select"
                  aria-label={`Interaction ${index + 1} animation`}
                  value={interaction.transition.type}
                  onChange={(event) =>
                    store.updateInteraction(singleId, interaction.id, {
                      transition: {
                        ...interaction.transition,
                        type: event.target.value as PrototypeTransitionType,
                      },
                    })
                  }
                >
                  {PROTOTYPE_TRANSITION_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {TRANSITION_LABELS[type]}
                    </option>
                  ))}
                </select>
              </label>

              {needsDirection ? (
                <div className="proto-field">
                  <span className="proto-label">{p.ppDirection}</span>
                  <div className="proto-dir-group" role="group" aria-label={p.ppDirection}>
                    {PROTOTYPE_TRANSITION_DIRECTIONS.map((dir) => (
                      <button
                        key={dir}
                        type="button"
                        className={`proto-dir-btn${
                          (interaction.transition.direction ?? 'left') === dir ? ' is-active' : ''
                        }`}
                        onClick={() =>
                          store.updateInteraction(singleId, interaction.id, {
                            transition: { ...interaction.transition, direction: dir },
                          })
                        }
                      >
                        {DIRECTION_LABELS[dir]}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {interaction.transition.type !== 'instant' ? (
                <div className="proto-row-2">
                  <label className="proto-field">
                    <span className="proto-label">{p.ppCurve}</span>
                    <select
                      className="select proto-select"
                      aria-label={`Interaction ${index + 1} easing`}
                      value={interaction.transition.easing}
                      onChange={(event) =>
                        store.updateInteraction(singleId, interaction.id, {
                          transition: {
                            ...interaction.transition,
                            easing: event.target.value as PrototypeEasing,
                          },
                        })
                      }
                    >
                      {PROTOTYPE_EASINGS.map((easing) => (
                        <option key={easing} value={easing}>
                          {EASING_LABELS[easing]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="proto-field">
                    <span className="proto-label">{p.ppDuration}</span>
                    <div className="proto-unit-wrap">
                      <input
                        type="number"
                        className="proto-input"
                        aria-label={`Interaction ${index + 1} duration ms`}
                        min={0}
                        max={5000}
                        step={25}
                        value={interaction.transition.durationMs}
                        onChange={(event) =>
                          store.updateInteraction(singleId, interaction.id, {
                            transition: {
                              ...interaction.transition,
                              durationMs: Number(event.target.value),
                            },
                          })
                        }
                      />
                      <span className="proto-unit">ms</span>
                    </div>
                  </label>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    );
  };

  const isEditingCurrentMotion =
    motionNode !== undefined && activeMotionNodeId === motionNode.id;

  return (
    <div className="proto-panel" data-testid="prototype-panel">
      {/* 1. Motion & Interactive Logic quick-links (keeps Prototype panel lean; authoring lives in EcoMotion & EcoFlow) */}
      {motionTimeline !== undefined || canCreateMotion || allMotionNodes.length > 0 || (doc.ecoFlow?.nodes.length ?? 0) > 0 ? (
        <section className="panel-section" data-testid="proto-motion-section">
          <div className="section-head">
            <span className="section-title">Motion &amp; EcoFlow</span>
            {motionTimeline !== undefined && motionNode !== undefined ? (
              <button
                type="button"
                className="icon-btn"
                aria-label="Remove keyframe motion"
                title="Remove motion from this element"
                onClick={() => {
                  if (isEditingCurrentMotion) onEditMotion?.(null);
                  store.removeMotionTimeline(motionNode.id);
                }}
              >
                <TrashIcon size={12} />
              </button>
            ) : null}
          </div>

          <div className="proto-grid">
            <p className="proto-quiet-note">
              {motionTimeline !== undefined && motionNode !== undefined
                ? `${motionNode.name} · ${getMotionClips(motionTimeline).length} ${
                    getMotionClips(motionTimeline).length === 1 ? 'clip' : 'clips'
                  } authored. Animate keyframes in EcoMotion and wire interactive behavior in EcoFlow.`
                : 'Animate layers in EcoMotion and connect interactive logic, styles, and state in EcoFlow.'}
            </p>
            <div className="proto-row-2 proto-quick-links">
              {motionTimeline !== undefined && motionNode !== undefined ? (
                <button
                  type="button"
                  className="proto-action-btn is-primary"
                  onClick={(event) => {
                    event.currentTarget.blur();
                    onEditMotion?.(isEditingCurrentMotion ? null : motionNode.id);
                  }}
                >
                  {!isEditingCurrentMotion ? <PlayIcon size={10} /> : null}
                  <span>{isEditingCurrentMotion ? 'Back to Design' : 'EcoMotion'}</span>
                </button>
              ) : canCreateMotion ? (
                <button
                  type="button"
                  className="proto-action-btn is-primary"
                  onClick={handleCreateMotion}
                >
                  <PlusIcon size={11} />
                  <span>EcoMotion</span>
                </button>
              ) : null}
              {onOpenEcoFlow !== undefined ? (
                <button
                  type="button"
                  className="proto-action-btn"
                  data-testid="proto-open-ecoflow-btn"
                  onClick={() => onOpenEcoFlow()}
                >
                  <span>EcoFlow</span>
                </button>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      {/* 2. Screen Navigation & Overlays (Interactions) — compact Figma header + zero empty box noise */}
      {node !== undefined && !isEditingCurrentMotion ? (
        <section className="panel-section">
          <div className="section-head">
            <span className="section-title">{p.ppInteractions}</span>
            <button
              type="button"
              className="icon-btn"
              aria-label={p.ppAddInteraction}
              title={p.ppAddInteraction}
              onClick={handleAddInteraction}
            >
              <PlusIcon size={13} />
            </button>
          </div>

          {node.interactions === undefined || node.interactions.length === 0 ? (
            <p className="proto-quiet-note">
              Drag the blue + handle to another artboard, or click + to add a screen transition.
            </p>
          ) : (
            <div className="proto-list">
              {node.interactions.map((interaction, idx) =>
                renderInteractionCard(interaction, idx),
              )}
            </div>
          )}
        </section>
      ) : null}

      {/* 3. Flow Starting Point (only shown when a top-level Artboard is selected) */}
      {isTopLevelFrame && node !== undefined ? (
        <section className="panel-section">
          <div className="section-head">
            <span className="section-title">{p.ppFlowStart}</span>
            {nodeFlow === undefined ? (
              <button
                type="button"
                className="icon-btn"
                aria-label={p.ppAddFlowStart}
                title={p.ppAddFlowStart}
                onClick={() => store.addFlow(node.id)}
              >
                <PlusIcon size={13} />
              </button>
            ) : (
              <div className="proto-head-actions">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Play ${nodeFlow.name}`}
                  title={`Play ${nodeFlow.name}`}
                  onClick={() => onPlayFlow?.(nodeFlow.id)}
                >
                  <PlayIcon size={11} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={p.ppRemoveFlowStart}
                  title={p.ppRemoveFlowStart}
                  onClick={() => store.removeFlow(nodeFlow.id)}
                >
                  <TrashIcon size={12} />
                </button>
              </div>
            )}
          </div>
          {nodeFlow !== undefined ? (
            <input
              type="text"
              className="proto-input"
              aria-label={p.ppFlowName}
              value={nodeFlow.name}
              onChange={(event) => store.updateFlow(nodeFlow.id, { name: event.target.value })}
            />
          ) : (
            <p className="proto-quiet-note">{p.ppFlowEmptyHint}</p>
          )}
        </section>
      ) : null}

      {/* 4. Scroll Behavior & Artboard Fold Height */}
      {node !== undefined && !isEditingCurrentMotion && (!isTopLevelFrame || node.type === 'frame') ? (
        <section className="panel-section">
          <div className="section-head">
            <span className="section-title">{p.ppScrollBehavior}</span>
          </div>
          <div className="proto-grid">
            {isTopLevelFrame && node.type === 'frame' && singleId !== null ? (
              <div className="proto-subblock">
                <label className="proto-field">
                  <span className="proto-label">{p.ppFoldHeight}</span>
                  <div className="proto-unit-wrap">
                    <input
                      type="number"
                      className="proto-input"
                      aria-label={p.ppFoldHeight}
                      placeholder={p.ppAuto}
                      min={120}
                      max={6000}
                      step={10}
                      value={node.viewportHeight ?? ''}
                      onChange={(event) => {
                        const raw = event.target.value.trim();
                        const parsed = raw === '' ? undefined : Math.max(120, Math.round(Number(raw)));
                        store.update(
                          singleId,
                          {
                            viewportHeight:
                              parsed !== undefined && Number.isFinite(parsed) ? parsed : undefined,
                          },
                          'Set viewport fold height',
                        );
                      }}
                    />
                    <span className="proto-unit">px</span>
                  </div>
                </label>
                <div className="proto-chip-row" role="group" aria-label="Viewport fold presets">
                  {FOLD_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`proto-chip-btn${node.viewportHeight === preset ? ' is-active' : ''}`}
                      onClick={() =>
                        store.update(singleId, { viewportHeight: preset }, 'Set viewport fold height')
                      }
                    >
                      {preset}
                    </button>
                  ))}
                  {node.viewportHeight !== undefined ? (
                    <button
                      type="button"
                      className="proto-chip-btn"
                      onClick={() =>
                        store.update(singleId, { viewportHeight: undefined }, 'Clear viewport fold height')
                      }
                    >
                      {p.ppAuto}
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {!isTopLevelFrame && singleId !== null ? (
              <>
                <div className="proto-field">
                  <span className="proto-label">{p.ppPosition}</span>
                  <StudioSelect
                    size="sm"
                    className="proto-select"
                    ariaLabel="Scroll position behavior"
                    value={effectiveScrollBehavior(node)}
                    options={(['scroll', 'fixed', 'sticky'] as const).map((behavior) => ({
                      value: behavior,
                      label: SCROLL_BEHAVIOR_LABELS[behavior],
                    }))}
                    onChange={(nextVal) => {
                      const nextBehavior = nextVal as PrototypeScrollBehavior;
                      store.update(
                        singleId,
                        {
                          scrollBehavior: nextBehavior === 'scroll' ? undefined : nextBehavior,
                          prototypeFixed: nextBehavior === 'fixed' ? true : undefined,
                          ...(nextBehavior !== 'sticky' ? { stickyOffset: undefined } : {}),
                        },
                        'Change scroll behavior',
                      );
                    }}
                  />
                </div>

                {effectiveScrollBehavior(node) === 'sticky' ? (
                  <label className="proto-field">
                    <span className="proto-label">{p.ppStickyOffset}</span>
                    <div className="proto-unit-wrap">
                      <input
                        type="number"
                        className="proto-input"
                        aria-label={p.ppStickyOffset}
                        min={0}
                        max={1000}
                        step={4}
                        value={node.stickyOffset ?? 0}
                        onChange={(event) =>
                          store.update(
                            singleId,
                            { stickyOffset: Math.max(0, Number(event.target.value) || 0) },
                            'Set sticky offset',
                          )
                        }
                      />
                      <span className="proto-unit">px</span>
                    </div>
                  </label>
                ) : null}
              </>
            ) : null}

            {node.type === 'frame' && singleId !== null ? (
              <div className="proto-field">
                <span className="proto-label">{p.ppOverflow}</span>
                <StudioSelect
                  size="sm"
                  className="proto-select"
                  ariaLabel="Overflow scrolling"
                  value={node.overflowScroll ?? 'none'}
                  options={(['none', 'vertical', 'horizontal', 'both'] as const).map((mode) => ({
                    value: mode,
                    label: OVERFLOW_SCROLL_LABELS[mode],
                  }))}
                  onChange={(nextVal) => {
                    const nextScroll = nextVal as PrototypeOverflowScroll;
                    store.update(
                      singleId,
                      { overflowScroll: nextScroll === 'none' ? undefined : nextScroll },
                      'Change overflow scrolling',
                    );
                  }}
                />
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* 4b. Document Prototype Presentation Settings (shown when no layer is selected or on artboards) */}
      {!isEditingCurrentMotion && (node === undefined || isTopLevelFrame) ? (
        <section className="panel-section" data-testid="proto-settings-section">
          <div className="section-head">
            <span className="section-title">{p.ppProtoSettings}</span>
          </div>
          <div className="proto-grid">
            <div className="proto-field">
              <span className="proto-label">{p.ppDevice}</span>
              <StudioSelect
                size="sm"
                className="proto-select"
                ariaLabel={p.ppDevice}
                value={protoSettings.device}
                options={PROTOTYPE_DEVICE_PRESETS.map((preset) => ({
                  value: preset.id,
                  label: preset.label,
                }))}
                onChange={(nextVal) =>
                  store.setPrototypeSettings({
                    device: nextVal as PrototypeDeviceId,
                  })
                }
              />
            </div>

            {protoSettings.device === 'custom' ? (
              <div className="proto-row-2">
                <label className="proto-field">
                  <span className="proto-label">{p.ppWidth}</span>
                  <div className="proto-unit-wrap">
                    <input
                      type="number"
                      className="proto-input"
                      aria-label={p.ppWidth}
                      min={240}
                      max={4096}
                      value={protoSettings.customWidth ?? 1440}
                      onChange={(event) =>
                        store.setPrototypeSettings({
                          customWidth: Math.max(240, Number(event.target.value) || 1440),
                        })
                      }
                    />
                    <span className="proto-unit">px</span>
                  </div>
                </label>
                <label className="proto-field">
                  <span className="proto-label">{p.ppHeight}</span>
                  <div className="proto-unit-wrap">
                    <input
                      type="number"
                      className="proto-input"
                      aria-label={p.ppHeight}
                      min={240}
                      max={4096}
                      value={protoSettings.customHeight ?? 900}
                      onChange={(event) =>
                        store.setPrototypeSettings({
                          customHeight: Math.max(240, Number(event.target.value) || 900),
                        })
                      }
                    />
                    <span className="proto-unit">px</span>
                  </div>
                </label>
              </div>
            ) : null}

            <div className="proto-row-2">
              <div className="proto-field">
                <span className="proto-label">{p.prScaleMode}</span>
                <StudioSelect
                  size="sm"
                  className="proto-select"
                  ariaLabel={p.prScaleMode}
                  value={protoSettings.scaleMode}
                  options={PROTOTYPE_SCALE_MODES.map((mode) => ({
                    value: mode,
                    label: SCALE_MODE_LABELS[mode],
                  }))}
                  onChange={(nextVal) =>
                    store.setPrototypeSettings({
                      scaleMode: nextVal as PrototypeScaleMode,
                    })
                  }
                />
              </div>

              <div className="proto-field">
                <span className="proto-label">{p.prStageBg}</span>
                <StudioSelect
                  size="sm"
                  className="proto-select"
                  ariaLabel={p.prStageBg}
                  value={protoSettings.backgroundColor}
                  options={PROTOTYPE_STAGE_BGS.map((bg) => ({
                    value: bg,
                    label: STAGE_BG_LABELS[bg],
                  }))}
                  onChange={(nextVal) =>
                    store.setPrototypeSettings({
                      backgroundColor: nextVal as PrototypeStageBg,
                    })
                  }
                />
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* 5. Document Flows (shown when flows exist, or when nothing is selected) */}
      {flows.length > 0 || (node === undefined && selection.length === 0) ? (
        <section className="panel-section">
          <div className="section-head">
            <span className="section-title">{p.ppFlows}</span>
            {frames.length > 0 ? (
              <button
                type="button"
                className="proto-text-action"
                aria-label={p.ppPresentProto}
                onClick={() => onPlayFlow?.(flows[0]?.id)}
              >
                <PlayIcon size={10} />
                <span>Present</span>
              </button>
            ) : null}
          </div>

          {flows.length === 0 ? (
            <p className="proto-quiet-note">
              {frames.length > 0
                ? p.ppEmptySelectLayer
                : p.ppEmptyAddArtboard}
            </p>
          ) : (
            <div className="proto-flow-list">
              {flows.map((flow) => {
                const startFrame = doc.nodes[flow.startFrameId];
                return (
                  <div key={flow.id} className="proto-clip-row">
                    <button
                      type="button"
                      className="proto-clip-select"
                      onClick={() => onSelectNodes?.([flow.startFrameId])}
                    >
                      <span className="proto-clip-name">{flow.name}</span>
                      <span className="proto-clip-meta">{startFrame?.name ?? 'Frame'}</span>
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Play flow ${flow.name}`}
                      title={`Play ${flow.name}`}
                      onClick={() => onPlayFlow?.(flow.id)}
                    >
                      <PlayIcon size={11} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn proto-row-del"
                      aria-label={p.ppRemoveFlow}
                      title={p.ppRemoveFlow}
                      onClick={() => store.removeFlow(flow.id)}
                    >
                      <TrashIcon size={11} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
