import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  DesignDocument,
  DocumentStore,
  EcoFlowNode,
  MotionAsset,
  NodeId,
} from '../engine';
import {
  ECOFLOW_NODE_REGISTRY,
  getEcoFlowNodeTargetStatus,
  listAnimatedSceneItems,
  resolveEcoFlowMotionCardTarget,
  resolveMotionAsset,
  resolveSmartMotionPinLayerIds,
} from '../engine';
import { PaintRow } from './fields';
import { PlusIcon, TrashIcon } from './icons';

export type EcoFlowDrawerMode = 'closed' | 'inspector' | 'assets';

export interface EcoFlowInspectorDrawerProps {
  readonly store: DocumentStore;
  readonly doc: DesignDocument;
  readonly mode: EcoFlowDrawerMode;
  readonly selectedNode: EcoFlowNode | null;
  readonly artboards: readonly { readonly id: NodeId; readonly name: string }[];
  readonly onChangeMode: (mode: EcoFlowDrawerMode) => void;
  readonly onAddMotionAssetCard: (asset: MotionAsset) => void;
  readonly onSaveSceneItemToAssets: (sourceNodeId: NodeId, clipId: string) => void;
  readonly onTestTriggerNode: (nodeId: string, portId?: string) => void;
  readonly onResetPreview: () => void;
  readonly onOpenEcoMotion?: ((targetNodeId?: NodeId, clipId?: string) => void) | undefined;
}

/**
 * Vertical drag-scrubbable numeric input matching Studio's unified Design/EcoMotion
 * interaction language (drag up = increase, Shift ×10, Alt ×0.1, click to type).
 */
function EcoFlowScrubNumber({
  label,
  value,
  unit,
  min,
  max,
  step = 1,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly unit?: string | undefined;
  readonly min: number;
  readonly max: number;
  readonly step?: number | undefined;
  readonly onChange: (next: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const scrubRef = useRef<{ readonly startY: number; readonly startVal: number } | null>(null);

  useEffect(() => {
    if (!scrubbing) return;
    const onMove = (event: PointerEvent) => {
      const s = scrubRef.current;
      if (s === null) return;
      const dy = s.startY - event.clientY;
      const mult = event.shiftKey ? 10 : event.altKey ? 0.1 : 1;
      const raw = s.startVal + dy * step * mult;
      const clamped = Math.max(min, Math.min(max, Math.round(raw / step) * step));
      onChange(clamped);
    };
    const onUp = () => {
      scrubRef.current = null;
      setScrubbing(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [max, min, onChange, scrubbing, step]);

  const commit = (raw: string) => {
    setDraft(null);
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed)) return;
    onChange(Math.max(min, Math.min(max, Math.round(parsed / step) * step)));
  };

  return (
    <div className={`ef-scrub-field${scrubbing ? ' is-scrubbing' : ''}`}>
      <span
        className="ef-scrub-label"
        title="Drag up/down to adjust · Shift ×10 · Alt ×0.1"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          scrubRef.current = { startY: e.clientY, startVal: value };
          setScrubbing(true);
        }}
      >
        {label}
      </span>
      <input
        type="text"
        inputMode="decimal"
        className="ef-scrub-input"
        aria-label={label}
        value={draft ?? String(value)}
        onFocus={(e) => {
          setDraft(String(value));
          e.currentTarget.select();
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit(e.currentTarget.value);
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setDraft(null);
            e.currentTarget.blur();
          }
        }}
      />
      {unit !== undefined ? (
        <span
          className="ef-scrub-unit"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            scrubRef.current = { startY: e.clientY, startVal: value };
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
 * Optional collapsible right-edge drawer for EcoFlow.
 * Closed by default to preserve an uncluttered canvas-first workspace.
 */
export function EcoFlowInspectorDrawer({
  store,
  doc,
  mode,
  selectedNode,
  artboards,
  onChangeMode,
  onAddMotionAssetCard,
  onSaveSceneItemToAssets,
  onTestTriggerNode,
  onResetPreview,
  onOpenEcoMotion,
}: EcoFlowInspectorDrawerProps) {
  const [renamingAssetId, setRenamingAssetId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const allLayers = useMemo(() => {
    const out: { readonly id: NodeId; readonly name: string; readonly type: string; readonly depth: number }[] = [];
    const walk = (parentId: NodeId, depth: number) => {
      const parent = doc.nodes[parentId];
      if (parent === undefined) return;
      for (const childId of parent.children) {
        const child = doc.nodes[childId];
        if (child === undefined) continue;
        out.push({ id: child.id, name: child.name, type: child.type, depth });
        walk(child.id, depth + 1);
      }
    };
    walk(doc.rootId, 0);
    return out;
  }, [doc.nodes, doc.rootId]);

  const pinnableLayers = useMemo(
    () => allLayers.filter((l) => l.depth >= 1),
    [allLayers],
  );

  const textLayers = useMemo(
    () => allLayers.filter((l) => l.type === 'text'),
    [allLayers],
  );

  const variableList = useMemo(
    () => Object.values(doc.variables ?? {}),
    [doc.variables],
  );

  const savedAssets = useMemo(
    () => (doc.motionAssets ?? []).map((a) => resolveMotionAsset(doc, a)),
    [doc],
  );

  const unsavedSceneItems = useMemo(() => {
    const savedKeys = new Set(
      (doc.motionAssets ?? []).map((a) => `${a.sourceNodeId}::${a.clipId}`),
    );
    return listAnimatedSceneItems(doc).filter(
      (item) => !savedKeys.has(`${item.sourceNodeId}::${item.clipId}`),
    );
  }, [doc]);

  if (mode === 'closed') return null;

  const updateConfig = (patch: Record<string, unknown>, label = 'Update EcoFlow node') => {
    if (selectedNode === null) return;
    store.updateEcoFlowNode(selectedNode.id, { config: patch }, label);
  };

  const targetStatus =
    selectedNode !== null ? getEcoFlowNodeTargetStatus(doc, selectedNode) : { missing: false };

  return (
    <aside
      className="ef-drawer"
      aria-label="EcoFlow panel"
      data-testid="ecoflow-drawer"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="ef-drawer-head">
        <div className="ef-drawer-tabs" role="tablist" aria-label="EcoFlow drawer tabs">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'inspector'}
            className={`ef-drawer-tab${mode === 'inspector' ? ' is-active' : ''}`}
            onClick={() => onChangeMode('inspector')}
          >
            Inspector
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'assets'}
            className={`ef-drawer-tab${mode === 'assets' ? ' is-active' : ''}`}
            onClick={() => onChangeMode('assets')}
          >
            Assets{savedAssets.length > 0 ? ` · ${savedAssets.length}` : ''}
          </button>
        </div>
        <button
          type="button"
          className="ef-drawer-close"
          aria-label="Close EcoFlow drawer"
          title="Close (Esc)"
          onClick={() => onChangeMode('closed')}
        >
          ×
        </button>
      </div>

      {mode === 'assets' ? (
        <div className="ef-drawer-body" data-testid="ecoflow-assets-drawer">
          <div className="ef-drawer-section">
            <div className="ef-drawer-section-title">Saved Motion Assets</div>
            {savedAssets.length === 0 ? (
              <p className="ef-drawer-muted">
                Right-click any animated element or clip in EcoMotion and choose{' '}
                <strong>Add to Motion Assets</strong> to store it here.
              </p>
            ) : (
              <div className="ef-asset-list">
                {savedAssets.map((resolved) => {
                  const asset = resolved.asset;
                  const isRenaming = renamingAssetId === asset.id;
                  return (
                    <div
                      key={asset.id}
                      className={`ef-asset-row${resolved.missing ? ' is-missing' : ''}`}
                    >
                      <span
                        className="ef-cat-dot is-ecomotion"
                        style={
                          asset.accentColor !== undefined
                            ? { background: asset.accentColor }
                            : undefined
                        }
                        aria-hidden="true"
                      />
                      <div className="ef-asset-info">
                        {isRenaming ? (
                          <input
                            type="text"
                            className="ef-text-input"
                            aria-label="Rename motion asset"
                            autoFocus
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onBlur={() => {
                              if (renameDraft.trim().length > 0) {
                                store.renameMotionAsset(asset.id, renameDraft.trim());
                              }
                              setRenamingAssetId(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                if (renameDraft.trim().length > 0) {
                                  store.renameMotionAsset(asset.id, renameDraft.trim());
                                }
                                setRenamingAssetId(null);
                              } else if (e.key === 'Escape') {
                                setRenamingAssetId(null);
                              }
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            className="ef-asset-name-btn"
                            title="Double-click to rename"
                            onDoubleClick={() => {
                              setRenamingAssetId(asset.id);
                              setRenameDraft(asset.name);
                            }}
                            onClick={() => onAddMotionAssetCard(asset)}
                          >
                            <span className="ef-asset-name">{asset.name}</span>
                            <span className="ef-asset-meta">
                              {resolved.missing
                                ? 'Source missing'
                                : `${asset.trigger} · ${asset.playbackMode} · ${asset.durationMs}ms`}
                            </span>
                          </button>
                        )}
                      </div>
                      <div className="ef-asset-actions">
                        <button
                          type="button"
                          className="ef-icon-btn"
                          aria-label={`Add ${asset.name} to EcoFlow`}
                          title="Add to canvas"
                          onClick={() => onAddMotionAssetCard(asset)}
                        >
                          <PlusIcon size={12} />
                        </button>
                        <button
                          type="button"
                          className="ef-icon-btn is-danger"
                          aria-label={`Remove ${asset.name} from Motion Assets`}
                          title="Remove from Motion Assets"
                          onClick={() => store.removeMotionAsset(asset.id)}
                        >
                          <TrashIcon size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {unsavedSceneItems.length > 0 ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Animated in Scene (Unsaved)</div>
              <div className="ef-asset-list">
                {unsavedSceneItems.map((item) => (
                  <div key={`${item.sourceNodeId}-${item.clipId}`} className="ef-asset-row">
                    <span
                      className="ef-cat-dot is-ecomotion"
                      style={
                        item.accentColor !== undefined
                          ? { background: item.accentColor }
                          : undefined
                      }
                      aria-hidden="true"
                    />
                    <div className="ef-asset-info">
                      <span className="ef-asset-name">{item.nodeName}</span>
                      <span className="ef-asset-meta">
                        {item.clipName} · {item.durationMs}ms
                      </span>
                    </div>
                    <button
                      type="button"
                      className="ef-mini-btn"
                      onClick={() => onSaveSceneItemToAssets(item.sourceNodeId, item.clipId)}
                    >
                      Save
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : selectedNode === null ? (
        <div className="ef-drawer-body ef-drawer-empty">
          <p className="ef-drawer-muted">
            Select a node on the canvas to configure its target, style, transform, or logic.
          </p>
          <p className="ef-drawer-muted">
            Right-click anywhere on the canvas or press <strong>Shift+A</strong> to add artboards,
            motion assets, and logic nodes.
          </p>
        </div>
      ) : (
        <div className="ef-drawer-body" data-testid="ecoflow-inspector-content">
          {/* Identity */}
          <div className="ef-drawer-section">
            <div className="ef-drawer-node-head">
              <span
                className={`ef-cat-dot is-${ECOFLOW_NODE_REGISTRY[selectedNode.kind].category}`}
                aria-hidden="true"
              />
              <span className="ef-drawer-kind-label">
                {ECOFLOW_NODE_REGISTRY[selectedNode.kind].title}
              </span>
            </div>
            <label className="ef-field-label">
              <span>Node Label</span>
              <input
                type="text"
                className="ef-text-input"
                value={selectedNode.label ?? ''}
                placeholder={ECOFLOW_NODE_REGISTRY[selectedNode.kind].title}
                onChange={(e) =>
                  store.updateEcoFlowNode(
                    selectedNode.id,
                    { label: e.target.value },
                    'Rename EcoFlow node',
                  )
                }
              />
            </label>
            {targetStatus.missing ? (
              <div className="ef-warning-banner" role="alert">
                {targetStatus.message ?? 'Referenced layer or asset is missing. Pick a replacement below.'}
              </div>
            ) : null}
          </div>

          {/* Artboard Node */}
          {selectedNode.kind === 'artboard' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Artboard Screen</div>
              <label className="ef-field-label">
                <span>Target Artboard</span>
                <select
                  className="ef-select"
                  value={
                    typeof selectedNode.config.artboardId === 'string'
                      ? selectedNode.config.artboardId
                      : ''
                  }
                  onChange={(e) => {
                    const nextId = e.target.value === '' ? undefined : e.target.value;
                    const ab = artboards.find((a) => a.id === nextId);
                    store.updateEcoFlowNode(selectedNode.id, {
                      ...(ab !== undefined ? { label: ab.name } : {}),
                      config: { artboardId: nextId },
                    });
                  }}
                >
                  <option value="">Choose artboard…</option>
                  {artboards.map((ab) => (
                    <option key={ab.id} value={ab.id}>
                      {ab.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ef-field-label">
                <span>Transition</span>
                <select
                  className="ef-select"
                  value={
                    typeof selectedNode.config.transitionType === 'string'
                      ? selectedNode.config.transitionType
                      : 'dissolve'
                  }
                  onChange={(e) => updateConfig({ transitionType: e.target.value })}
                >
                  <option value="dissolve">Dissolve</option>
                  <option value="slide">Slide</option>
                  <option value="push">Push</option>
                  <option value="instant">Instant</option>
                </select>
              </label>
              <EcoFlowScrubNumber
                label="Duration"
                unit="ms"
                value={typeof selectedNode.config.durationMs === 'number' ? selectedNode.config.durationMs : 280}
                min={0}
                max={3000}
                step={10}
                onChange={(v) => updateConfig({ durationMs: v })}
              />
              <label className="ef-check-row">
                <input
                  type="checkbox"
                  checked={selectedNode.config.isStart === true}
                  onChange={(e) => updateConfig({ isStart: e.target.checked })}
                />
                <span>Use as Present start screen</span>
              </label>
              <button
                type="button"
                className="ef-mini-btn is-primary"
                onClick={() => onTestTriggerNode(selectedNode.id, 'show')}
              >
                Show Artboard Now
              </button>
            </div>
          ) : null}

          {/* EcoMotion Card */}
          {selectedNode.kind === 'ecomotion-card' ? (() => {
            const resolved = resolveEcoFlowMotionCardTarget(doc, selectedNode);
            const triggerOverride =
              typeof selectedNode.config.triggerOverride === 'string'
                ? selectedNode.config.triggerOverride
                : 'auto';
            return (
              <div className="ef-drawer-section">
                <div className="ef-drawer-section-title">EcoMotion Source</div>
                <label className="ef-field-label">
                  <span>Motion Asset</span>
                  <select
                    className="ef-select"
                    value={
                      typeof selectedNode.config.assetId === 'string'
                        ? `asset:${selectedNode.config.assetId}`
                        : typeof selectedNode.config.sourceNodeId === 'string'
                          ? `scene:${selectedNode.config.sourceNodeId}::${String(selectedNode.config.clipId ?? '')}`
                          : ''
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val.startsWith('asset:')) {
                        const aid = val.slice(6);
                        const asset = (doc.motionAssets ?? []).find((a) => a.id === aid);
                        if (asset !== undefined) {
                          store.updateEcoFlowNode(selectedNode.id, {
                            label: asset.name,
                            config: {
                              assetId: asset.id,
                              sourceNodeId: asset.sourceNodeId,
                              clipId: asset.clipId,
                            },
                          });
                        }
                      } else if (val.startsWith('scene:')) {
                        const [sid, cid] = val.slice(6).split('::');
                        if (sid) {
                          updateConfig({
                            assetId: undefined,
                            sourceNodeId: sid,
                            clipId: cid,
                          });
                        }
                      }
                    }}
                  >
                    <option value="">Select motion source…</option>
                    {savedAssets.map((r) => (
                      <option key={r.asset.id} value={`asset:${r.asset.id}`}>
                        Asset · {r.asset.name}
                      </option>
                    ))}
                    {unsavedSceneItems.map((item) => (
                      <option
                        key={`${item.sourceNodeId}-${item.clipId}`}
                        value={`scene:${item.sourceNodeId}::${item.clipId}`}
                      >
                        Scene · {item.nodeName} ({item.clipName})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="ef-field-label">
                  <span>Interactive Trigger</span>
                  <select
                    className="ef-select"
                    value={triggerOverride}
                    onChange={(e) => updateConfig({ triggerOverride: e.target.value })}
                  >
                    <option value="auto">Auto (from clip)</option>
                    <option value="click">Click</option>
                    <option value="hover">Hover</option>
                    <option value="press">Press</option>
                    <option value="manual">Manual (wires only)</option>
                  </select>
                </label>

                <label className="ef-field-label">
                  <span>Hit Target Override (optional)</span>
                  <select
                    className="ef-select"
                    value={
                      typeof selectedNode.config.hitTargetNodeId === 'string'
                        ? selectedNode.config.hitTargetNodeId
                        : ''
                    }
                    onChange={(e) =>
                      updateConfig({
                        hitTargetNodeId: e.target.value === '' ? undefined : e.target.value,
                      })
                    }
                  >
                    <option value="">Default (clip hit target)</option>
                    {pinnableLayers.map((l) => (
                      <option key={l.id} value={l.id}>
                        {'· '.repeat(Math.min(l.depth - 1, 3))}
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="ef-check-row" title="Keep this animated button floating & clickable across artboard switches">
                  <input
                    type="checkbox"
                    checked={selectedNode.config.pinAcrossArtboards === true}
                    onChange={(e) => updateConfig({ pinAcrossArtboards: e.target.checked })}
                  />
                  <span>Pin across artboards (Persistent)</span>
                </label>

                {selectedNode.config.pinAcrossArtboards === true ? (() => {
                  const autoPins = resolveSmartMotionPinLayerIds(doc, resolved.sourceNodeId, resolved.clip);
                  const autoLabel =
                    autoPins.length > 0
                      ? autoPins.map((id) => doc.nodes[id]?.name ?? id).join(', ')
                      : 'None detected — pick layer below';
                  return (
                    <label className="ef-field-label">
                      <span>Pinned Layer (Auto: {autoLabel})</span>
                      <select
                        className="ef-select"
                        aria-label="Pinned layer override"
                        value={
                          typeof selectedNode.config.pinLayerId === 'string'
                            ? selectedNode.config.pinLayerId
                            : ''
                        }
                        onChange={(e) =>
                          updateConfig({
                            pinLayerId: e.target.value === '' ? undefined : e.target.value,
                          })
                        }
                      >
                        <option value="">Auto ({autoLabel})</option>
                        {pinnableLayers.map((l) => (
                          <option key={l.id} value={l.id}>
                            {'· '.repeat(Math.min(l.depth - 1, 3))}
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                })() : null}

                <label className="ef-check-row" title="Clicking a same-named copy on another artboard also triggers this card">
                  <input
                    type="checkbox"
                    checked={selectedNode.config.matchByNameAcrossArtboards !== false}
                    onChange={(e) => updateConfig({ matchByNameAcrossArtboards: e.target.checked })}
                  />
                  <span>Match same-named layer on other artboards</span>
                </label>

                <div className="ef-btn-row">
                  <button
                    type="button"
                    className="ef-mini-btn is-primary"
                    onClick={() => onTestTriggerNode(selectedNode.id, 'toggle')}
                  >
                    Test Toggle
                  </button>
                  {onOpenEcoMotion !== undefined && resolved.sourceNodeId !== undefined ? (
                    <button
                      type="button"
                      className="ef-mini-btn"
                      onClick={() => onOpenEcoMotion(resolved.sourceNodeId, resolved.clipId)}
                    >
                      Edit in EcoMotion
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })() : null}

          {/* Layer / Key Event */}
          {selectedNode.kind === 'layer-event' ? (() => {
            const evt = typeof selectedNode.config.event === 'string' ? selectedNode.config.event : 'click';
            return (
              <div className="ef-drawer-section">
                <div className="ef-drawer-section-title">Event Trigger</div>
                <label className="ef-field-label">
                  <span>Event</span>
                  <select
                    className="ef-select"
                    value={evt}
                    onChange={(e) => updateConfig({ event: e.target.value })}
                  >
                    <option value="click">Click / Tap</option>
                    <option value="hover-enter">Hover Enter</option>
                    <option value="hover-leave">Hover Leave</option>
                    <option value="press">Pointer Press</option>
                    <option value="key">Key Press (Keyboard)</option>
                  </select>
                </label>
                {evt === 'key' ? (
                  <label className="ef-field-label">
                    <span>Key (e.g. Space, Enter, ArrowRight)</span>
                    <input
                      type="text"
                      className="ef-text-input"
                      placeholder="Any key or Space / Enter / a"
                      value={typeof selectedNode.config.key === 'string' ? selectedNode.config.key : ''}
                      onChange={(e) => updateConfig({ key: e.target.value })}
                    />
                  </label>
                ) : (
                  <label className="ef-field-label">
                    <span>Target Layer</span>
                    <select
                      className="ef-select"
                      value={typeof selectedNode.config.targetNodeId === 'string' ? selectedNode.config.targetNodeId : ''}
                      onChange={(e) =>
                        updateConfig({ targetNodeId: e.target.value === '' ? undefined : e.target.value })
                      }
                    >
                      <option value="">Choose layer…</option>
                      {allLayers.map((l) => (
                        <option key={l.id} value={l.id}>
                          {'· '.repeat(Math.min(l.depth, 3))}
                          {l.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <button
                  type="button"
                  className="ef-mini-btn is-primary"
                  onClick={() => onTestTriggerNode(selectedNode.id, 'trigger')}
                >
                  Test Fire
                </button>
              </div>
            );
          })() : null}

          {/* Page Load */}
          {selectedNode.kind === 'page-load' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Page Load</div>
              <label className="ef-field-label">
                <span>Artboard Filter (optional)</span>
                <select
                  className="ef-select"
                  value={
                    typeof selectedNode.config.artboardId === 'string'
                      ? selectedNode.config.artboardId
                      : ''
                  }
                  onChange={(e) =>
                    updateConfig({
                      artboardId: e.target.value === '' ? undefined : e.target.value,
                    })
                  }
                >
                  <option value="">Any artboard</option>
                  {artboards.map((ab) => (
                    <option key={ab.id} value={ab.id}>
                      {ab.name}
                    </option>
                  ))}
                </select>
              </label>
              <EcoFlowScrubNumber
                label="Delay"
                unit="ms"
                value={typeof selectedNode.config.delayMs === 'number' ? selectedNode.config.delayMs : 0}
                min={0}
                max={10000}
                step={10}
                onChange={(v) => updateConfig({ delayMs: v })}
              />
            </div>
          ) : null}

          {/* Set Transform */}
          {selectedNode.kind === 'set-transform' ? (() => {
            const relative = selectedNode.config.relative === true;
            const applyX = selectedNode.config.applyX === true;
            const applyY = selectedNode.config.applyY === true;
            const applyScale = selectedNode.config.applyScale === true;
            const applyRotation = selectedNode.config.applyRotation === true;
            const applySize = selectedNode.config.applySize === true;
            const durationMs = typeof selectedNode.config.durationMs === 'number' ? selectedNode.config.durationMs : 300;
            const easing = typeof selectedNode.config.easing === 'string' ? selectedNode.config.easing : 'ease-out';
            return (
              <div className="ef-drawer-section">
                <div className="ef-drawer-section-title">Transform Target</div>
                <label className="ef-field-label">
                  <span>Target Layer</span>
                  <select
                    className="ef-select"
                    value={typeof selectedNode.config.targetNodeId === 'string' ? selectedNode.config.targetNodeId : ''}
                    onChange={(e) =>
                      updateConfig({ targetNodeId: e.target.value === '' ? undefined : e.target.value })
                    }
                  >
                    <option value="">Choose layer…</option>
                    {allLayers.map((l) => (
                      <option key={l.id} value={l.id}>
                        {'· '.repeat(Math.min(l.depth, 3))}
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={relative}
                    onChange={(e) => updateConfig({ relative: e.target.checked })}
                  />
                  <span>Relative delta (+= current value)</span>
                </label>

                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={applyX}
                    onChange={(e) => updateConfig({ applyX: e.target.checked })}
                  />
                  <span>Move X</span>
                </label>
                {applyX ? (
                  <EcoFlowScrubNumber
                    label={relative ? 'ΔX' : 'X'}
                    unit="px"
                    value={typeof selectedNode.config.x === 'number' ? selectedNode.config.x : 0}
                    min={-4000}
                    max={4000}
                    step={1}
                    onChange={(v) => updateConfig({ x: v })}
                  />
                ) : null}

                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={applyY}
                    onChange={(e) => updateConfig({ applyY: e.target.checked })}
                  />
                  <span>Move Y</span>
                </label>
                {applyY ? (
                  <EcoFlowScrubNumber
                    label={relative ? 'ΔY' : 'Y'}
                    unit="px"
                    value={typeof selectedNode.config.y === 'number' ? selectedNode.config.y : 0}
                    min={-4000}
                    max={4000}
                    step={1}
                    onChange={(v) => updateConfig({ y: v })}
                  />
                ) : null}

                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={applyScale}
                    onChange={(e) => updateConfig({ applyScale: e.target.checked })}
                  />
                  <span>Scale (center-anchored)</span>
                </label>
                {applyScale ? (
                  <EcoFlowScrubNumber
                    label="Scale"
                    unit="%"
                    value={typeof selectedNode.config.scale === 'number' ? selectedNode.config.scale : 110}
                    min={5}
                    max={500}
                    step={1}
                    onChange={(v) => updateConfig({ scale: v })}
                  />
                ) : null}

                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={applyRotation}
                    onChange={(e) => updateConfig({ applyRotation: e.target.checked })}
                  />
                  <span>Rotate</span>
                </label>
                {applyRotation ? (
                  <EcoFlowScrubNumber
                    label="Angle"
                    unit="°"
                    value={typeof selectedNode.config.rotation === 'number' ? selectedNode.config.rotation : 0}
                    min={-3600}
                    max={3600}
                    step={1}
                    onChange={(v) => updateConfig({ rotation: v })}
                  />
                ) : null}

                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={applySize}
                    onChange={(e) => updateConfig({ applySize: e.target.checked })}
                  />
                  <span>Resize (W × H)</span>
                </label>
                {applySize ? (
                  <div className="ef-scrub-pair">
                    <EcoFlowScrubNumber
                      label="W"
                      unit="px"
                      value={typeof selectedNode.config.width === 'number' ? selectedNode.config.width : 120}
                      min={1}
                      max={4000}
                      step={1}
                      onChange={(v) => updateConfig({ width: v })}
                    />
                    <EcoFlowScrubNumber
                      label="H"
                      unit="px"
                      value={typeof selectedNode.config.height === 'number' ? selectedNode.config.height : 120}
                      min={1}
                      max={4000}
                      step={1}
                      onChange={(v) => updateConfig({ height: v })}
                    />
                  </div>
                ) : null}

                <div className="ef-drawer-divider" />
                <div className="ef-drawer-section-title">Transition</div>
                <EcoFlowScrubNumber
                  label="Duration"
                  unit="ms"
                  value={durationMs}
                  min={0}
                  max={5000}
                  step={10}
                  onChange={(v) => updateConfig({ durationMs: v })}
                />
                <label className="ef-field-label">
                  <span>Easing</span>
                  <select
                    className="ef-select"
                    value={easing}
                    onChange={(e) => updateConfig({ easing: e.target.value })}
                  >
                    <option value="ease-out">Ease Out</option>
                    <option value="ease-in-out">Ease In Out</option>
                    <option value="spring">Spring</option>
                    <option value="ease-in">Ease In</option>
                    <option value="linear">Linear</option>
                  </select>
                </label>
              </div>
            );
          })() : null}

          {/* Set Style & FX */}
          {selectedNode.kind === 'set-style' ? (() => {
            const applyFill = selectedNode.config.applyFill !== false;
            const fillColor =
              typeof selectedNode.config.fillColor === 'string'
                ? selectedNode.config.fillColor
                : '#0F172A';
            const applyStroke = selectedNode.config.applyStroke === true;
            const strokeColor =
              typeof selectedNode.config.strokeColor === 'string'
                ? selectedNode.config.strokeColor
                : '#3B82F6';
            const strokeWidth =
              typeof selectedNode.config.strokeWidth === 'number'
                ? selectedNode.config.strokeWidth
                : 2;
            const applyOpacity = selectedNode.config.applyOpacity === true;
            const opacityPct = Math.round(
              (typeof selectedNode.config.opacity === 'number' ? selectedNode.config.opacity : 1) *
                100,
            );
            const applyCornerRadius = selectedNode.config.applyCornerRadius === true;
            const cornerRadius =
              typeof selectedNode.config.cornerRadius === 'number'
                ? selectedNode.config.cornerRadius
                : 0;
            const applyBlur = selectedNode.config.applyBlur === true;
            const blurRadius =
              typeof selectedNode.config.blurRadius === 'number'
                ? selectedNode.config.blurRadius
                : 0;
            const durationMs =
              typeof selectedNode.config.durationMs === 'number'
                ? selectedNode.config.durationMs
                : 300;
            const easing =
              typeof selectedNode.config.easing === 'string'
                ? selectedNode.config.easing
                : 'ease-out';
            return (
              <div className="ef-drawer-section">
                <div className="ef-drawer-section-title">Target & Style FX</div>
                <label className="ef-field-label">
                  <span>Target Layer</span>
                  <select
                    className="ef-select"
                    aria-label="Set Style target layer"
                    value={
                      typeof selectedNode.config.targetNodeId === 'string'
                        ? selectedNode.config.targetNodeId
                        : ''
                    }
                    onChange={(e) =>
                      updateConfig({
                        targetNodeId: e.target.value === '' ? undefined : e.target.value,
                      })
                    }
                  >
                    <option value="">Choose layer or artboard…</option>
                    {allLayers.map((l) => (
                      <option key={l.id} value={l.id}>
                        {'· '.repeat(Math.min(l.depth, 3))}
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={applyFill}
                    onChange={(e) => updateConfig({ applyFill: e.target.checked })}
                  />
                  <span>Animate Fill Color</span>
                </label>
                {applyFill ? (
                  <div className="ef-paint-wrap" data-testid="ecoflow-style-fill-picker">
                    <PaintRow
                      hex={fillColor}
                      swatch={fillColor}
                      label="Fill"
                      testId="ecoflow-fill-swatch"
                      onColor={(hex) => updateConfig({ fillColor: hex, applyFill: true })}
                    />
                  </div>
                ) : null}

                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={applyStroke}
                    onChange={(e) => updateConfig({ applyStroke: e.target.checked })}
                  />
                  <span>Animate Stroke</span>
                </label>
                {applyStroke ? (
                  <>
                    <div className="ef-paint-wrap">
                      <PaintRow
                        hex={strokeColor}
                        swatch={strokeColor}
                        label="Stroke"
                        onColor={(hex) => updateConfig({ strokeColor: hex, applyStroke: true })}
                      />
                    </div>
                    <EcoFlowScrubNumber
                      label="Width"
                      unit="px"
                      value={strokeWidth}
                      min={0}
                      max={64}
                      step={1}
                      onChange={(v) => updateConfig({ strokeWidth: v })}
                    />
                  </>
                ) : null}

                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={applyOpacity}
                    onChange={(e) => updateConfig({ applyOpacity: e.target.checked })}
                  />
                  <span>Animate Opacity</span>
                </label>
                {applyOpacity ? (
                  <EcoFlowScrubNumber
                    label="Opacity"
                    unit="%"
                    value={opacityPct}
                    min={0}
                    max={100}
                    step={1}
                    onChange={(v) => updateConfig({ opacity: v / 100 })}
                  />
                ) : null}

                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={applyCornerRadius}
                    onChange={(e) => updateConfig({ applyCornerRadius: e.target.checked })}
                  />
                  <span>Animate Corner Radius</span>
                </label>
                {applyCornerRadius ? (
                  <EcoFlowScrubNumber
                    label="Radius"
                    unit="px"
                    value={cornerRadius}
                    min={0}
                    max={400}
                    step={1}
                    onChange={(v) => updateConfig({ cornerRadius: v })}
                  />
                ) : null}

                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={applyBlur}
                    onChange={(e) => updateConfig({ applyBlur: e.target.checked })}
                  />
                  <span>Animate Layer Blur</span>
                </label>
                {applyBlur ? (
                  <EcoFlowScrubNumber
                    label="Blur"
                    unit="px"
                    value={blurRadius}
                    min={0}
                    max={80}
                    step={1}
                    onChange={(v) => updateConfig({ blurRadius: v })}
                  />
                ) : null}

                <div className="ef-drawer-divider" />
                <div className="ef-drawer-section-title">Transition</div>
                <EcoFlowScrubNumber
                  label="Duration"
                  unit="ms"
                  value={durationMs}
                  min={0}
                  max={5000}
                  step={10}
                  onChange={(v) => updateConfig({ durationMs: v })}
                />
                <label className="ef-field-label">
                  <span>Easing</span>
                  <select
                    className="ef-select"
                    value={easing}
                    onChange={(e) => updateConfig({ easing: e.target.value })}
                  >
                    <option value="ease-out">Ease Out</option>
                    <option value="ease-in-out">Ease In Out</option>
                    <option value="spring">Spring</option>
                    <option value="ease-in">Ease In</option>
                    <option value="linear">Linear</option>
                  </select>
                </label>
              </div>
            );
          })() : null}

          {/* Set Visibility */}
          {selectedNode.kind === 'set-visibility' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Visibility</div>
              <label className="ef-field-label">
                <span>Target Layer</span>
                <select
                  className="ef-select"
                  value={
                    typeof selectedNode.config.targetNodeId === 'string'
                      ? selectedNode.config.targetNodeId
                      : ''
                  }
                  onChange={(e) =>
                    updateConfig({
                      targetNodeId: e.target.value === '' ? undefined : e.target.value,
                    })
                  }
                >
                  <option value="">Choose layer…</option>
                  {allLayers.map((l) => (
                    <option key={l.id} value={l.id}>
                      {'· '.repeat(Math.min(l.depth, 3))}
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ef-field-label">
                <span>Action</span>
                <select
                  className="ef-select"
                  value={typeof selectedNode.config.mode === 'string' ? selectedNode.config.mode : 'toggle'}
                  onChange={(e) => updateConfig({ mode: e.target.value })}
                >
                  <option value="toggle">Toggle</option>
                  <option value="show">Show</option>
                  <option value="hide">Hide</option>
                </select>
              </label>
            </div>
          ) : null}

          {/* Set Text */}
          {selectedNode.kind === 'set-text' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Text Content</div>
              <label className="ef-field-label">
                <span>Target Text Layer</span>
                <select
                  className="ef-select"
                  value={
                    typeof selectedNode.config.targetNodeId === 'string'
                      ? selectedNode.config.targetNodeId
                      : ''
                  }
                  onChange={(e) =>
                    updateConfig({
                      targetNodeId: e.target.value === '' ? undefined : e.target.value,
                    })
                  }
                >
                  <option value="">Choose text layer…</option>
                  {textLayers.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ef-field-label">
                <span>Text / Template (use {'{value}'} or {'{{value}}'} for wired data)</span>
                <input
                  type="text"
                  className="ef-text-input"
                  value={
                    typeof selectedNode.config.text === 'string'
                      ? selectedNode.config.text
                      : typeof selectedNode.config.template === 'string'
                        ? selectedNode.config.template
                        : typeof selectedNode.config.value === 'string'
                          ? selectedNode.config.value
                          : ''
                  }
                  onChange={(e) => updateConfig({ text: e.target.value })}
                />
              </label>
            </div>
          ) : null}

          {/* Counter */}
          {selectedNode.kind === 'counter' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Counter</div>
              <div className="ef-scrub-pair">
                <EcoFlowScrubNumber
                  label="Init"
                  value={typeof selectedNode.config.initial === 'number' ? selectedNode.config.initial : 0}
                  min={-100000}
                  max={100000}
                  step={1}
                  onChange={(v) => updateConfig({ initial: v })}
                />
                <EcoFlowScrubNumber
                  label="Step"
                  value={typeof selectedNode.config.step === 'number' ? selectedNode.config.step : 1}
                  min={-1000}
                  max={1000}
                  step={1}
                  onChange={(v) => updateConfig({ step: v })}
                />
              </div>
              <label className="ef-check-row">
                <input
                  type="checkbox"
                  checked={selectedNode.config.useMin === true}
                  onChange={(e) => updateConfig({ useMin: e.target.checked })}
                />
                <span>Clamp Minimum</span>
              </label>
              {selectedNode.config.useMin === true ? (
                <EcoFlowScrubNumber
                  label="Min"
                  value={typeof selectedNode.config.min === 'number' ? selectedNode.config.min : 0}
                  min={-100000}
                  max={100000}
                  step={1}
                  onChange={(v) => updateConfig({ min: v })}
                />
              ) : null}
              <label className="ef-check-row">
                <input
                  type="checkbox"
                  checked={selectedNode.config.useMax === true}
                  onChange={(e) => updateConfig({ useMax: e.target.checked })}
                />
                <span>Clamp Maximum</span>
              </label>
              {selectedNode.config.useMax === true ? (
                <EcoFlowScrubNumber
                  label="Max"
                  value={typeof selectedNode.config.max === 'number' ? selectedNode.config.max : 10}
                  min={-100000}
                  max={100000}
                  step={1}
                  onChange={(v) => updateConfig({ max: v })}
                />
              ) : null}
              {selectedNode.config.useMin === true && selectedNode.config.useMax === true ? (
                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={selectedNode.config.wrap === true}
                    onChange={(e) => updateConfig({ wrap: e.target.checked })}
                  />
                  <span>Wrap around (Min ↔ Max)</span>
                </label>
              ) : null}
              <label className="ef-check-row">
                <input
                  type="checkbox"
                  checked={selectedNode.config.useTarget === true}
                  onChange={(e) => updateConfig({ useTarget: e.target.checked })}
                />
                <span>Fire At Target when reaching</span>
              </label>
              {selectedNode.config.useTarget === true ? (
                <EcoFlowScrubNumber
                  label="Target"
                  value={typeof selectedNode.config.target === 'number' ? selectedNode.config.target : 5}
                  min={-100000}
                  max={100000}
                  step={1}
                  onChange={(v) => updateConfig({ target: v })}
                />
              ) : null}
              <div className="ef-btn-row">
                <button
                  type="button"
                  className="ef-mini-btn is-primary"
                  onClick={() => onTestTriggerNode(selectedNode.id, 'inc')}
                >
                  Test +Step
                </button>
                <button
                  type="button"
                  className="ef-mini-btn"
                  onClick={() => onTestTriggerNode(selectedNode.id, 'reset')}
                >
                  Reset
                </button>
              </div>
            </div>
          ) : null}

          {/* Math / Map */}
          {selectedNode.kind === 'math' ? (() => {
            const op = typeof selectedNode.config.op === 'string' ? selectedNode.config.op : 'multiply';
            return (
              <div className="ef-drawer-section">
                <div className="ef-drawer-section-title">Math / Map</div>
                <label className="ef-field-label">
                  <span>Operation</span>
                  <select
                    className="ef-select"
                    value={op}
                    onChange={(e) => updateConfig({ op: e.target.value })}
                  >
                    <option value="add">Add (A + B)</option>
                    <option value="subtract">Subtract (A − B)</option>
                    <option value="multiply">Multiply (A × B)</option>
                    <option value="divide">Divide (A ÷ B)</option>
                    <option value="modulo">Modulo (A % B)</option>
                    <option value="map">Map Range</option>
                    <option value="clamp">Clamp Range</option>
                    <option value="round">Round (A)</option>
                    <option value="abs">Absolute |A|</option>
                  </select>
                </label>
                <div className="ef-scrub-pair">
                  <EcoFlowScrubNumber
                    label="A"
                    value={typeof selectedNode.config.a === 'number' ? selectedNode.config.a : 0}
                    min={-100000}
                    max={100000}
                    step={1}
                    onChange={(v) => updateConfig({ a: v })}
                  />
                  {op !== 'round' && op !== 'abs' && op !== 'map' && op !== 'clamp' ? (
                    <EcoFlowScrubNumber
                      label="B"
                      value={typeof selectedNode.config.b === 'number' ? selectedNode.config.b : 1}
                      min={-100000}
                      max={100000}
                      step={1}
                      onChange={(v) => updateConfig({ b: v })}
                    />
                  ) : null}
                </div>
                {op === 'map' ? (
                  <>
                    <div className="ef-scrub-pair">
                      <EcoFlowScrubNumber
                        label="In Min"
                        value={typeof selectedNode.config.inMin === 'number' ? selectedNode.config.inMin : 0}
                        min={-100000}
                        max={100000}
                        step={1}
                        onChange={(v) => updateConfig({ inMin: v })}
                      />
                      <EcoFlowScrubNumber
                        label="In Max"
                        value={typeof selectedNode.config.inMax === 'number' ? selectedNode.config.inMax : 10}
                        min={-100000}
                        max={100000}
                        step={1}
                        onChange={(v) => updateConfig({ inMax: v })}
                      />
                    </div>
                  </>
                ) : null}
                {op === 'map' || op === 'clamp' ? (
                  <div className="ef-scrub-pair">
                    <EcoFlowScrubNumber
                      label="Out Min"
                      value={typeof selectedNode.config.outMin === 'number' ? selectedNode.config.outMin : 0}
                      min={-100000}
                      max={100000}
                      step={1}
                      onChange={(v) => updateConfig({ outMin: v })}
                    />
                    <EcoFlowScrubNumber
                      label="Out Max"
                      value={typeof selectedNode.config.outMax === 'number' ? selectedNode.config.outMax : 100}
                      min={-100000}
                      max={100000}
                      step={1}
                      onChange={(v) => updateConfig({ outMax: v })}
                    />
                  </div>
                ) : null}
              </div>
            );
          })() : null}

          {/* Random */}
          {selectedNode.kind === 'random' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Random Generator</div>
              <div className="ef-scrub-pair">
                <EcoFlowScrubNumber
                  label="Min"
                  value={typeof selectedNode.config.min === 'number' ? selectedNode.config.min : 1}
                  min={-100000}
                  max={100000}
                  step={1}
                  onChange={(v) => updateConfig({ min: v })}
                />
                <EcoFlowScrubNumber
                  label="Max"
                  value={typeof selectedNode.config.max === 'number' ? selectedNode.config.max : 100}
                  min={-100000}
                  max={100000}
                  step={1}
                  onChange={(v) => updateConfig({ max: v })}
                />
              </div>
              <label className="ef-check-row">
                <input
                  type="checkbox"
                  checked={selectedNode.config.integer !== false}
                  onChange={(e) => updateConfig({ integer: e.target.checked })}
                />
                <span>Whole integers only</span>
              </label>
              <button
                type="button"
                className="ef-mini-btn is-primary"
                onClick={() => onTestTriggerNode(selectedNode.id, 'run')}
              >
                Test Roll
              </button>
            </div>
          ) : null}

          {/* Multi-State */}
          {selectedNode.kind === 'multi-switch' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Multi-State (Tabs / Steps)</div>
              <label className="ef-field-label">
                <span>Active States Count</span>
                <select
                  className="ef-select"
                  value={String(selectedNode.config.count ?? 3)}
                  onChange={(e) => updateConfig({ count: Number(e.target.value) })}
                >
                  <option value="2">2 States</option>
                  <option value="3">3 States</option>
                  <option value="4">4 States</option>
                </select>
              </label>
              <label className="ef-field-label">
                <span>Initial State</span>
                <select
                  className="ef-select"
                  value={String(selectedNode.config.initialIndex ?? 0)}
                  onChange={(e) => updateConfig({ initialIndex: Number(e.target.value) })}
                >
                  <option value="0">State 1</option>
                  <option value="1">State 2</option>
                  <option value="2">State 3</option>
                  <option value="3">State 4</option>
                </select>
              </label>
              <label className="ef-check-row">
                <input
                  type="checkbox"
                  checked={selectedNode.config.wrap !== false}
                  onChange={(e) => updateConfig({ wrap: e.target.checked })}
                />
                <span>Wrap around ends</span>
              </label>
              <button
                type="button"
                className="ef-mini-btn is-primary"
                onClick={() => onTestTriggerNode(selectedNode.id, 'next')}
              >
                Test Next State
              </button>
            </div>
          ) : null}

          {/* Sequence */}
          {selectedNode.kind === 'sequence' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Sequence</div>
              <label className="ef-field-label">
                <span>Mode</span>
                <select
                  className="ef-select"
                  value={selectedNode.config.mode === 'step' ? 'step' : 'stagger'}
                  onChange={(e) => updateConfig({ mode: e.target.value })}
                >
                  <option value="stagger">Staggered Auto-Chain</option>
                  <option value="step">Step-by-Step (1 per trigger)</option>
                </select>
              </label>
              {selectedNode.config.mode !== 'step' ? (
                <EcoFlowScrubNumber
                  label="Stagger"
                  unit="ms"
                  value={typeof selectedNode.config.staggerMs === 'number' ? selectedNode.config.staggerMs : 180}
                  min={0}
                  max={10000}
                  step={10}
                  onChange={(v) => updateConfig({ staggerMs: v })}
                />
              ) : (
                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={selectedNode.config.loop !== false}
                    onChange={(e) => updateConfig({ loop: e.target.checked })}
                  />
                  <span>Loop back to Step 1</span>
                </label>
              )}
              <button
                type="button"
                className="ef-mini-btn is-primary"
                onClick={() => onTestTriggerNode(selectedNode.id, 'run')}
              >
                Test Run
              </button>
            </div>
          ) : null}

          {/* Interval Timer */}
          {selectedNode.kind === 'interval' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Timer / Repeating Loop</div>
              <EcoFlowScrubNumber
                label="Every"
                unit="ms"
                value={typeof selectedNode.config.intervalMs === 'number' ? selectedNode.config.intervalMs : 1000}
                min={50}
                max={60000}
                step={50}
                onChange={(v) => updateConfig({ intervalMs: v })}
              />
              <EcoFlowScrubNumber
                label="Max Ticks"
                value={typeof selectedNode.config.maxTicks === 'number' ? selectedNode.config.maxTicks : 0}
                min={0}
                max={10000}
                step={1}
                onChange={(v) => updateConfig({ maxTicks: v })}
              />
              <label className="ef-check-row">
                <input
                  type="checkbox"
                  checked={selectedNode.config.autoStart === true}
                  onChange={(e) => updateConfig({ autoStart: e.target.checked })}
                />
                <span>Auto-start on page load</span>
              </label>
              <button
                type="button"
                className="ef-mini-btn is-primary"
                onClick={() => onTestTriggerNode(selectedNode.id, 'toggle')}
              >
                Toggle Timer
              </button>
            </div>
          ) : null}

          {/* Variable */}
          {selectedNode.kind === 'variable' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Variable Mutation</div>
              <label className="ef-field-label">
                <span>Variable</span>
                <select
                  className="ef-select"
                  value={
                    typeof selectedNode.config.variableId === 'string'
                      ? selectedNode.config.variableId
                      : ''
                  }
                  onChange={(e) =>
                    updateConfig({
                      variableId: e.target.value === '' ? undefined : e.target.value,
                    })
                  }
                >
                  <option value="">Choose variable…</option>
                  {variableList.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} ({v.type})
                    </option>
                  ))}
                </select>
              </label>
              <label className="ef-field-label">
                <span>Operation</span>
                <select
                  className="ef-select"
                  value={typeof selectedNode.config.op === 'string' ? selectedNode.config.op : 'toggle'}
                  onChange={(e) => updateConfig({ op: e.target.value })}
                >
                  <option value="toggle">Toggle (Boolean)</option>
                  <option value="set">Set Value</option>
                  <option value="increment">Increment (+)</option>
                  <option value="decrement">Decrement (−)</option>
                </select>
              </label>
              {selectedNode.config.op !== 'toggle' ? (
                <label className="ef-field-label">
                  <span>Value / Step</span>
                  <input
                    type="text"
                    className="ef-text-input"
                    value={String(selectedNode.config.value ?? '1')}
                    onChange={(e) => updateConfig({ value: e.target.value })}
                  />
                </label>
              ) : null}
            </div>
          ) : null}

          {/* Condition */}
          {selectedNode.kind === 'condition' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Condition (If / Else)</div>
              <label className="ef-field-label">
                <span>Variable (optional if Bool/Value wire connected)</span>
                <select
                  className="ef-select"
                  value={
                    typeof selectedNode.config.variableId === 'string'
                      ? selectedNode.config.variableId
                      : ''
                  }
                  onChange={(e) =>
                    updateConfig({
                      variableId: e.target.value === '' ? undefined : e.target.value,
                    })
                  }
                >
                  <option value="">Use Bool / Value wire</option>
                  {variableList.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ef-field-label">
                <span>Operator</span>
                <select
                  className="ef-select"
                  value={typeof selectedNode.config.op === 'string' ? selectedNode.config.op : 'equals'}
                  onChange={(e) => updateConfig({ op: e.target.value })}
                >
                  <option value="equals">Equals (=)</option>
                  <option value="not-equals">Not Equals (≠)</option>
                  <option value="gt">Greater Than (&gt;)</option>
                  <option value="gte">Greater or Equal (≥)</option>
                  <option value="lt">Less Than (&lt;)</option>
                  <option value="lte">Less or Equal (≤)</option>
                </select>
              </label>
              <label className="ef-field-label">
                <span>Compare Value</span>
                <input
                  type="text"
                  className="ef-text-input"
                  value={String(selectedNode.config.compareValue ?? 'true')}
                  onChange={(e) => {
                    const raw = e.target.value;
                    const parsed: string | number | boolean =
                      raw === 'true'
                        ? true
                        : raw === 'false'
                          ? false
                          : raw !== '' && Number.isFinite(Number(raw))
                            ? Number(raw)
                            : raw;
                    updateConfig({ compareValue: parsed });
                  }}
                />
              </label>
            </div>
          ) : null}

          {/* State Switch */}
          {selectedNode.kind === 'state-switch' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">State Switch (A/B)</div>
              <label className="ef-field-label">
                <span>First Toggle Output</span>
                <select
                  className="ef-select"
                  value={selectedNode.config.initialState === 'b' ? 'b' : 'a'}
                  onChange={(e) => updateConfig({ initialState: e.target.value })}
                >
                  <option value="a">State A (1st click → A, 2nd → B)</option>
                  <option value="b">State B (1st click → B, 2nd → A)</option>
                </select>
              </label>
              <div className="ef-hint">
                Starts ready (idle) until the first Toggle trigger; Reset returns to ready.
              </div>
            </div>
          ) : null}

          {/* Delay */}
          {selectedNode.kind === 'delay' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Timing</div>
              <EcoFlowScrubNumber
                label="Wait"
                unit="ms"
                value={typeof selectedNode.config.delayMs === 'number' ? selectedNode.config.delayMs : 300}
                min={0}
                max={15000}
                step={10}
                onChange={(v) => updateConfig({ delayMs: v })}
              />
            </div>
          ) : null}

          {/* Text Input / Bind Input */}
          {selectedNode.kind === 'text-input' ? (() => {
            const inputType = typeof selectedNode.config.inputType === 'string' ? selectedNode.config.inputType : 'text';
            const multiline = selectedNode.config.multiline === true;
            const submitOnEnter = selectedNode.config.submitOnEnter !== false;
            return (
              <div className="ef-drawer-section">
                <div className="ef-drawer-section-title">Text Input Binding</div>
                <label className="ef-field-label">
                  <span>Bound Layer (Container / Text)</span>
                  <select
                    className="ef-select"
                    aria-label="Bound Layer"
                    value={typeof selectedNode.config.targetNodeId === 'string' ? selectedNode.config.targetNodeId : ''}
                    onChange={(e) =>
                      updateConfig({ targetNodeId: e.target.value === '' ? undefined : e.target.value })
                    }
                  >
                    <option value="">Choose layer…</option>
                    {allLayers.map((l) => (
                      <option key={l.id} value={l.id}>
                        {'· '.repeat(Math.min(l.depth, 3))}
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="ef-field-label">
                  <span>Input Type</span>
                  <select
                    className="ef-select"
                    aria-label="Input Type"
                    value={inputType}
                    onChange={(e) => updateConfig({ inputType: e.target.value })}
                  >
                    <option value="text">Text</option>
                    <option value="email">Email</option>
                    <option value="password">Password (masked)</option>
                    <option value="number">Number</option>
                  </select>
                </label>
                <label className="ef-field-label">
                  <span>Placeholder</span>
                  <input
                    type="text"
                    className="ef-text-input"
                    value={typeof selectedNode.config.placeholder === 'string' ? selectedNode.config.placeholder : ''}
                    placeholder="Type here..."
                    onChange={(e) => updateConfig({ placeholder: e.target.value })}
                  />
                </label>
                <label className="ef-field-label">
                  <span>Initial Value</span>
                  <input
                    type="text"
                    className="ef-text-input"
                    value={typeof selectedNode.config.initialValue === 'string' ? selectedNode.config.initialValue : ''}
                    onChange={(e) => updateConfig({ initialValue: e.target.value })}
                  />
                </label>
                <label className="ef-field-label">
                  <span>Sync Variable (optional)</span>
                  <select
                    className="ef-select"
                    value={typeof selectedNode.config.variableId === 'string' ? selectedNode.config.variableId : ''}
                    onChange={(e) =>
                      updateConfig({ variableId: e.target.value === '' ? undefined : e.target.value })
                    }
                  >
                    <option value="">None (direct node wires)</option>
                    {variableList.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} ({v.type})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={multiline}
                    onChange={(e) => updateConfig({ multiline: e.target.checked })}
                  />
                  <span>Multiline textarea</span>
                </label>
                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={submitOnEnter}
                    onChange={(e) => updateConfig({ submitOnEnter: e.target.checked })}
                  />
                  <span>Submit on Enter</span>
                </label>
                <div className="ef-btn-row">
                  <button
                    type="button"
                    className="ef-mini-btn is-primary"
                    onClick={() => onTestTriggerNode(selectedNode.id, '__input_submit__')}
                  >
                    Test Submit
                  </button>
                  <button
                    type="button"
                    className="ef-mini-btn"
                    onClick={() => onTestTriggerNode(selectedNode.id, 'clear')}
                  >
                    Clear
                  </button>
                </div>
              </div>
            );
          })() : null}

          {/* String Ops */}
          {selectedNode.kind === 'string-ops' ? (() => {
            const op = typeof selectedNode.config.op === 'string' ? selectedNode.config.op : 'contains';
            return (
              <div className="ef-drawer-section">
                <div className="ef-drawer-section-title">String Ops &amp; Validation</div>
                <label className="ef-field-label">
                  <span>Operation</span>
                  <select
                    className="ef-select"
                    aria-label="String Operation"
                    value={op}
                    onChange={(e) => updateConfig({ op: e.target.value })}
                  >
                    <option value="contains">Contains (A includes B)</option>
                    <option value="not-contains">Not Contains</option>
                    <option value="starts-with">Starts With</option>
                    <option value="ends-with">Ends With</option>
                    <option value="equals">Equals (A = B)</option>
                    <option value="not-equals">Not Equals (A ≠ B)</option>
                    <option value="is-empty">Is Empty</option>
                    <option value="not-empty">Not Empty</option>
                    <option value="min-length">Min Length</option>
                    <option value="length">Measure Length</option>
                    <option value="concat">Concat (A + B)</option>
                    <option value="template">Format Template ({'{a}'}, {'{b}'})</option>
                    <option value="trim">Trim Whitespace</option>
                    <option value="lower">Lowercase</option>
                    <option value="upper">Uppercase</option>
                    <option value="replace">Replace B</option>
                    <option value="slice">Slice Substring</option>
                    <option value="regex-match">Regex Match (pattern B)</option>
                  </select>
                </label>
                <label className="ef-field-label">
                  <span>Default A (used if A wire empty)</span>
                  <input
                    type="text"
                    className="ef-text-input"
                    value={typeof selectedNode.config.a === 'string' ? selectedNode.config.a : ''}
                    onChange={(e) => updateConfig({ a: e.target.value })}
                  />
                </label>
                {op !== 'is-empty' && op !== 'not-empty' && op !== 'min-length' && op !== 'length' && op !== 'trim' && op !== 'lower' && op !== 'upper' && op !== 'slice' ? (
                  <label className="ef-field-label">
                    <span>{op === 'regex-match' ? 'Pattern B' : 'Match / Text B'}</span>
                    <input
                      type="text"
                      className="ef-text-input"
                      value={typeof selectedNode.config.b === 'string' ? selectedNode.config.b : ''}
                      onChange={(e) => updateConfig({ b: e.target.value })}
                    />
                  </label>
                ) : null}
                {op === 'min-length' ? (
                  <EcoFlowScrubNumber
                    label="Min Len"
                    value={typeof selectedNode.config.minLength === 'number' ? selectedNode.config.minLength : 6}
                    min={0}
                    max={10000}
                    step={1}
                    onChange={(v) => updateConfig({ minLength: v })}
                  />
                ) : null}
                {op === 'template' ? (
                  <label className="ef-field-label">
                    <span>Template (use {'{a}'} and {'{b}'})</span>
                    <input
                      type="text"
                      className="ef-text-input"
                      value={typeof selectedNode.config.template === 'string' ? selectedNode.config.template : '{a} {b}'}
                      onChange={(e) => updateConfig({ template: e.target.value })}
                    />
                  </label>
                ) : null}
                {op === 'replace' ? (
                  <label className="ef-field-label">
                    <span>Replace With</span>
                    <input
                      type="text"
                      className="ef-text-input"
                      value={typeof selectedNode.config.replacement === 'string' ? selectedNode.config.replacement : ''}
                      onChange={(e) => updateConfig({ replacement: e.target.value })}
                    />
                  </label>
                ) : null}
                {op === 'slice' ? (
                  <div className="ef-scrub-pair">
                    <EcoFlowScrubNumber
                      label="Start"
                      value={typeof selectedNode.config.startIndex === 'number' ? selectedNode.config.startIndex : 0}
                      min={-10000}
                      max={10000}
                      step={1}
                      onChange={(v) => updateConfig({ startIndex: v })}
                    />
                    <EcoFlowScrubNumber
                      label="End"
                      value={typeof selectedNode.config.endIndex === 'number' ? selectedNode.config.endIndex : 20}
                      min={-10000}
                      max={10000}
                      step={1}
                      onChange={(v) => updateConfig({ endIndex: v })}
                    />
                  </div>
                ) : null}
                <label className="ef-check-row">
                  <input
                    type="checkbox"
                    checked={selectedNode.config.caseSensitive === true}
                    onChange={(e) => updateConfig({ caseSensitive: e.target.checked })}
                  />
                  <span>Case sensitive</span>
                </label>
                <button
                  type="button"
                  className="ef-mini-btn is-primary"
                  onClick={() => onTestTriggerNode(selectedNode.id, 'run')}
                >
                  Test String Op
                </button>
              </div>
            );
          })() : null}

          {/* HTTP / Fetch */}
          {selectedNode.kind === 'http-fetch' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">HTTP / API Request</div>
              <label className="ef-field-label">
                <span>Method</span>
                <select
                  className="ef-select"
                  aria-label="HTTP Method"
                  value={typeof selectedNode.config.method === 'string' ? selectedNode.config.method : 'POST'}
                  onChange={(e) => updateConfig({ method: e.target.value })}
                >
                  <option value="GET">GET</option>
                  <option value="POST">POST</option>
                  <option value="PUT">PUT</option>
                  <option value="PATCH">PATCH</option>
                  <option value="DELETE">DELETE</option>
                </select>
              </label>
              <label className="ef-field-label">
                <span>Endpoint URL (https:// or /api/…)</span>
                <input
                  type="text"
                  className="ef-text-input"
                  value={typeof selectedNode.config.url === 'string' ? selectedNode.config.url : ''}
                  placeholder="https://api.example.com/endpoint"
                  onChange={(e) => updateConfig({ url: e.target.value })}
                />
              </label>
              <label className="ef-field-label">
                <span>Body Template (use {'{bodyJson}'} or {'{body}'})</span>
                <textarea
                  className="ef-text-input ef-textarea-input"
                  rows={2}
                  value={typeof selectedNode.config.bodyTemplate === 'string' ? selectedNode.config.bodyTemplate : '{"input":"{bodyJson}"}'}
                  onChange={(e) => updateConfig({ bodyTemplate: e.target.value })}
                />
              </label>
              <label className="ef-field-label">
                <span>Headers JSON</span>
                <input
                  type="text"
                  className="ef-text-input"
                  value={typeof selectedNode.config.headersJson === 'string' ? selectedNode.config.headersJson : '{"Content-Type":"application/json"}'}
                  onChange={(e) => updateConfig({ headersJson: e.target.value })}
                />
              </label>
              <EcoFlowScrubNumber
                label="Timeout"
                unit="ms"
                value={typeof selectedNode.config.timeoutMs === 'number' ? selectedNode.config.timeoutMs : 10000}
                min={200}
                max={60000}
                step={100}
                onChange={(v) => updateConfig({ timeoutMs: v })}
              />
              <button
                type="button"
                className="ef-mini-btn is-primary"
                onClick={() => onTestTriggerNode(selectedNode.id, 'send')}
              >
                Test Send Request
              </button>
            </div>
          ) : null}

          {/* JSON Parse */}
          {selectedNode.kind === 'json-parse' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">JSON Field Extractor</div>
              <label className="ef-field-label">
                <span>JSON Path (e.g. reply or user.name or items[0].text)</span>
                <input
                  type="text"
                  className="ef-text-input"
                  value={typeof selectedNode.config.path === 'string' ? selectedNode.config.path : ''}
                  placeholder="reply"
                  onChange={(e) => updateConfig({ path: e.target.value })}
                />
              </label>
              <label className="ef-field-label">
                <span>Fallback Value</span>
                <input
                  type="text"
                  className="ef-text-input"
                  value={typeof selectedNode.config.fallback === 'string' ? selectedNode.config.fallback : ''}
                  onChange={(e) => updateConfig({ fallback: e.target.value })}
                />
              </label>
              <label className="ef-field-label">
                <span>Default / Sample JSON</span>
                <textarea
                  className="ef-text-input ef-textarea-input"
                  rows={2}
                  value={typeof selectedNode.config.json === 'string' ? selectedNode.config.json : ''}
                  placeholder='{"reply":"Hello!"}'
                  onChange={(e) => updateConfig({ json: e.target.value })}
                />
              </label>
              <button
                type="button"
                className="ef-mini-btn is-primary"
                onClick={() => onTestTriggerNode(selectedNode.id, 'run')}
              >
                Test Parse
              </button>
            </div>
          ) : null}

          {/* List / Array */}
          {selectedNode.kind === 'list-ops' ? (() => {
            const op = typeof selectedNode.config.op === 'string' ? selectedNode.config.op : 'push';
            return (
              <div className="ef-drawer-section">
                <div className="ef-drawer-section-title">List / Array State</div>
                <label className="ef-field-label">
                  <span>Operation</span>
                  <select
                    className="ef-select"
                    aria-label="List Operation"
                    value={op}
                    onChange={(e) => updateConfig({ op: e.target.value })}
                  >
                    <option value="push">Push Item (end)</option>
                    <option value="prepend">Prepend Item (start)</option>
                    <option value="pop">Pop Last</option>
                    <option value="remove-at">Remove At Index</option>
                    <option value="set-at">Replace At Index</option>
                    <option value="get-at">Read At Index</option>
                    <option value="clear">Clear List</option>
                    <option value="load-json">Load JSON Array</option>
                    <option value="reverse">Reverse Order</option>
                    <option value="unique">Deduplicate</option>
                  </select>
                </label>
                <label className="ef-field-label">
                  <span>Shared List Key (optional — e.g. chat)</span>
                  <input
                    type="text"
                    className="ef-text-input"
                    value={typeof selectedNode.config.listKey === 'string' ? selectedNode.config.listKey : ''}
                    placeholder="Same key shares list across nodes"
                    onChange={(e) => updateConfig({ listKey: e.target.value })}
                  />
                </label>
                <label className="ef-field-label">
                  <span>Item Format Template ({'{item}'}, {'{index}'})</span>
                  <input
                    type="text"
                    className="ef-text-input"
                    value={typeof selectedNode.config.itemTemplate === 'string' ? selectedNode.config.itemTemplate : '{item}'}
                    onChange={(e) => updateConfig({ itemTemplate: e.target.value })}
                  />
                </label>
                <label className="ef-field-label">
                  <span>Default Item / Value</span>
                  <input
                    type="text"
                    className="ef-text-input"
                    value={typeof selectedNode.config.item === 'string' ? selectedNode.config.item : ''}
                    onChange={(e) => updateConfig({ item: e.target.value })}
                  />
                </label>
                <div className="ef-scrub-pair">
                  <EcoFlowScrubNumber
                    label="Index"
                    value={typeof selectedNode.config.index === 'number' ? selectedNode.config.index : 0}
                    min={0}
                    max={10000}
                    step={1}
                    onChange={(v) => updateConfig({ index: v })}
                  />
                  <label className="ef-field-label">
                    <span>Separator</span>
                    <input
                      type="text"
                      className="ef-text-input"
                      value={typeof selectedNode.config.separator === 'string' ? selectedNode.config.separator : '\\n'}
                      onChange={(e) => updateConfig({ separator: e.target.value })}
                    />
                  </label>
                </div>
                <label className="ef-field-label">
                  <span>Initial Items (newline or JSON)</span>
                  <input
                    type="text"
                    className="ef-text-input"
                    value={typeof selectedNode.config.initialItems === 'string' ? selectedNode.config.initialItems : ''}
                    onChange={(e) => updateConfig({ initialItems: e.target.value })}
                  />
                </label>
                <label className="ef-field-label">
                  <span>Sync JSON Variable (optional)</span>
                  <select
                    className="ef-select"
                    value={typeof selectedNode.config.variableId === 'string' ? selectedNode.config.variableId : ''}
                    onChange={(e) =>
                      updateConfig({ variableId: e.target.value === '' ? undefined : e.target.value })
                    }
                  >
                    <option value="">None</option>
                    {variableList.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} ({v.type})
                      </option>
                    ))}
                  </select>
                </label>
                <div className="ef-btn-row">
                  <button
                    type="button"
                    className="ef-mini-btn is-primary"
                    onClick={() => onTestTriggerNode(selectedNode.id, 'run')}
                  >
                    Test Run
                  </button>
                  <button
                    type="button"
                    className="ef-mini-btn"
                    onClick={() => onTestTriggerNode(selectedNode.id, 'clear')}
                  >
                    Clear
                  </button>
                </div>
              </div>
            );
          })() : null}

          {/* Navigate */}
          {selectedNode.kind === 'navigate' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Navigation</div>
              <label className="ef-field-label">
                <span>Action</span>
                <select
                  className="ef-select"
                  value={selectedNode.config.mode === 'back' ? 'back' : 'navigate'}
                  onChange={(e) => updateConfig({ mode: e.target.value })}
                >
                  <option value="navigate">Navigate to Artboard</option>
                  <option value="back">Navigate Back</option>
                </select>
              </label>
              {selectedNode.config.mode !== 'back' ? (
                <label className="ef-field-label">
                  <span>Destination Artboard</span>
                  <select
                    className="ef-select"
                    value={
                      typeof selectedNode.config.targetArtboardId === 'string'
                        ? selectedNode.config.targetArtboardId
                        : ''
                    }
                    onChange={(e) =>
                      updateConfig({
                        targetArtboardId: e.target.value === '' ? undefined : e.target.value,
                      })
                    }
                  >
                    <option value="">Choose artboard…</option>
                    {artboards.map((ab) => (
                      <option key={ab.id} value={ab.id}>
                        {ab.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <EcoFlowScrubNumber
                label="Duration"
                unit="ms"
                value={typeof selectedNode.config.durationMs === 'number' ? selectedNode.config.durationMs : 280}
                min={0}
                max={3000}
                step={10}
                onChange={(v) => updateConfig({ durationMs: v })}
              />
            </div>
          ) : null}

          {/* Overlay */}
          {selectedNode.kind === 'overlay' ? (
            <div className="ef-drawer-section">
              <div className="ef-drawer-section-title">Overlay</div>
              <label className="ef-field-label">
                <span>Action</span>
                <select
                  className="ef-select"
                  value={selectedNode.config.mode === 'close' ? 'close' : 'open'}
                  onChange={(e) => updateConfig({ mode: e.target.value })}
                >
                  <option value="open">Open Overlay</option>
                  <option value="close">Close Overlay</option>
                </select>
              </label>
              {selectedNode.config.mode !== 'close' ? (
                <label className="ef-field-label">
                  <span>Overlay Artboard</span>
                  <select
                    className="ef-select"
                    value={
                      typeof selectedNode.config.targetArtboardId === 'string'
                        ? selectedNode.config.targetArtboardId
                        : ''
                    }
                    onChange={(e) =>
                      updateConfig({
                        targetArtboardId: e.target.value === '' ? undefined : e.target.value,
                      })
                    }
                  >
                    <option value="">Choose artboard…</option>
                    {artboards.map((ab) => (
                      <option key={ab.id} value={ab.id}>
                        {ab.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
          ) : null}

          {/* Present Output / Live Preview */}
          {selectedNode.kind === 'live-preview' ? (() => {
            const pinnedIds = Array.isArray(selectedNode.config.pinnedLayerIds)
              ? (selectedNode.config.pinnedLayerIds as string[])
              : [];
            return (
              <div className="ef-drawer-section">
                <div className="ef-drawer-section-title">Present Output Stage</div>
                <p className="ef-drawer-muted">
                  Defines the starting screen and persistent layers shared 1:1 with{' '}
                  <strong>Present</strong> mode.
                </p>
                <label className="ef-field-label">
                  <span>Start Artboard</span>
                  <select
                    className="ef-select"
                    value={
                      typeof selectedNode.config.artboardId === 'string'
                        ? selectedNode.config.artboardId
                        : artboards[0]?.id ?? ''
                    }
                    onChange={(e) => updateConfig({ artboardId: e.target.value })}
                  >
                    {artboards.map((ab) => (
                      <option key={ab.id} value={ab.id}>
                        {ab.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="ef-scrub-pair">
                  <EcoFlowScrubNumber
                    label="W"
                    unit="px"
                    value={typeof selectedNode.config.width === 'number' ? selectedNode.config.width : 372}
                    min={240}
                    max={720}
                    step={4}
                    onChange={(v) => updateConfig({ width: v })}
                  />
                  <EcoFlowScrubNumber
                    label="H"
                    unit="px"
                    value={typeof selectedNode.config.height === 'number' ? selectedNode.config.height : 300}
                    min={180}
                    max={620}
                    step={4}
                    onChange={(v) => updateConfig({ height: v })}
                  />
                </div>
                {pinnableLayers.length > 0 ? (
                  <>
                    <div className="ef-drawer-divider" />
                    <div className="ef-drawer-section-title">Pinned Layers Across Artboards</div>
                    <div className="ef-pin-list">
                      {pinnableLayers.slice(0, 12).map((l) => {
                        const checked = pinnedIds.includes(l.id);
                        return (
                          <label key={l.id} className="ef-check-row">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                const next = e.target.checked
                                  ? [...pinnedIds, l.id]
                                  : pinnedIds.filter((id) => id !== l.id);
                                updateConfig({ pinnedLayerIds: next });
                              }}
                            />
                            <span>
                              {'· '.repeat(Math.min(l.depth - 1, 2))}
                              {l.name}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </>
                ) : null}
                <button type="button" className="ef-mini-btn" onClick={onResetPreview}>
                  Reset Preview State
                </button>
              </div>
            );
          })() : null}

          {/* Delete Node footer */}
          <div className="ef-drawer-footer">
            <button
              type="button"
              className="ef-delete-node-btn"
              onClick={() => store.removeEcoFlowNodes([selectedNode.id])}
            >
              <TrashIcon size={12} />
              <span>Delete Node</span>
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
