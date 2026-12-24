// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPresetBlockToStore, createFrame, createRect, DocumentStore, getMotionClip } from '../engine';
import type { MotionChannelTrack } from '../engine';
import { buildEcoMotionContextMenuEntries } from './ContextMenu';
import { EcoMotionDock, snapRulerClickMs } from './EcoMotionDock';
import { EcoMotionGraphEditor } from './EcoMotionGraphEditor';
import { EcoMotionInspector } from './EcoMotionInspector';
import { EcoMotionLeftPanel } from './EcoMotionLeftPanel';
import { formatNumericDisplay } from './fields';
import { PrototypePanel } from './PrototypePanel';
import {
  bezierHandleToSegmentSpace,
  computeTrackValueRange,
  evaluateTrackPlotAt,
  normalizePlotValue,
  sampleTrackCurve,
  segmentSpaceToBezierHandle,
} from './graph-curve-math';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('Package B — F-Curve pure math & round-trip handles', () => {
  it('samples multi-segment F-curves, normalizes ranges, and roundtrips Bezier handles', () => {
    const track: MotionChannelTrack = {
      id: 'tr-x',
      nodeId: 'n1',
      channel: 'x',
      keyframes: [
        { id: 'k1', timeMs: 0, value: 100, easing: 'linear' },
        { id: 'k2', timeMs: 300, value: 300, easing: 'ease-out', bezier: [0.22, 1, 0.36, 1] },
      ],
    };

    const range = computeTrackValueRange(track);
    expect(range).toEqual({ min: 100, max: 300 });
    expect(normalizePlotValue(200, range)).toBeCloseTo(0.5, 4);

    const pts = sampleTrackCurve(track, 400, 20);
    expect(pts[0]).toEqual({ timeMs: 0, plotValue: 100 });
    expect(pts[pts.length - 1]).toEqual({ timeMs: 400, plotValue: 300 });

    const midVal = evaluateTrackPlotAt(track, 150);
    expect(midVal).not.toBeNull();
    expect(midVal!).toBeGreaterThan(200); // ease-out rises faster than linear midpoint

    // Round-trip Bezier P1 handle including overshoot (by = 1.25)
    const space = bezierHandleToSegmentSpace(0, 300, 100, 300, 0.25, 1.25, 200);
    expect(space.timeMs).toBeCloseTo(75, 2);
    expect(space.plotValue).toBeCloseTo(350, 2);
    const [bx, by] = segmentSpaceToBezierHandle(0, 300, 100, 300, space.timeMs, space.plotValue, 200);
    expect(bx).toBeCloseTo(0.25, 2);
    expect(by).toBeCloseTo(1.25, 2);
  });
});

describe('Package B — Dedicated EcoMotion context menu', () => {
  it('exposes only motion-relevant entries without Design-only clutter', () => {
    const entries = buildEcoMotionContextMenuEntries({
      hasSelection: true,
      hasActiveClip: true,
      hasLayerAnimation: true,
      allUnlocked: true,
      allVisible: true,
    });
    const ids = entries.filter((e) => e !== 'separator').map((e) => e.id);
    expect(ids).toContain('em-key-transform');
    expect(ids).toContain('em-key-opacity');
    expect(ids).toContain('em-key-fill');
    expect(ids).toContain('em-clear-animation');
    expect(ids).toContain('em-edit-in-design');
    expect(ids).not.toContain('node-edit');
    expect(ids).not.toContain('group');
    expect(ids).not.toContain('component');
  });

  it('disables Clear Layer Animation when layer has no channels', () => {
    const entries = buildEcoMotionContextMenuEntries({
      hasSelection: true,
      hasActiveClip: true,
      hasLayerAnimation: false,
      allUnlocked: false,
      allVisible: false,
    });
    const items = entries.filter((e) => e !== 'separator');
    expect(items.find((i) => i.id === 'em-clear-animation')?.disabled).toBe(true);
    expect(items.find((i) => i.id === 'unlock')?.label).toBe('Unlock');
    expect(items.find((i) => i.id === 'show')?.label).toBe('Show');
  });
});

describe('Package B — Blender-style F-Curve Graph Editor & Batch Presets', () => {
  it('filters layer/channel tree via Search and batch-applies presets when selecting a whole layer', async () => {
    const tracks: MotionChannelTrack[] = [
      {
        id: 't-card-x',
        nodeId: 'card',
        channel: 'x',
        keyframes: [
          { id: 'cx0', timeMs: 0, value: 0, easing: 'linear' },
          { id: 'cx1', timeMs: 300, value: 120, easing: 'ease-out' },
        ],
      },
      {
        id: 't-card-op',
        nodeId: 'card',
        channel: 'opacity',
        keyframes: [
          { id: 'co0', timeMs: 0, value: 0, easing: 'linear' },
          { id: 'co1', timeMs: 300, value: 1, easing: 'ease-out' },
        ],
      },
      {
        id: 't-badge-y',
        nodeId: 'badge',
        channel: 'y',
        keyframes: [
          { id: 'by0', timeMs: 0, value: 40, easing: 'linear' },
          { id: 'by1', timeMs: 300, value: 0, easing: 'ease-out' },
        ],
      },
    ];

    const onBatch = vi.fn();
    const onSingle = vi.fn();

    await act(async () => {
      root.render(
        <EcoMotionGraphEditor
          keyframe={tracks[0]!.keyframes[1]!}
          playheadMs={150}
          durationMs={300}
          rulerMaxMs={350}
          channelTracks={tracks}
          layerNames={{ card: 'Hero Card', badge: 'Badge' }}
          selectedKey={{ trackId: 't-card-x', keyframeId: 'cx1' }}
          onUpdateKeyframe={onSingle}
          onBatchUpdateKeyframes={onBatch}
        />,
      );
    });

    // Both layer groups appear in hierarchy tree
    const layerBtns = Array.from(container.querySelectorAll<HTMLButtonElement>('.em-fcurve-layer-btn'));
    expect(layerBtns.map((b) => b.textContent)).toEqual(['Hero Card2', 'Badge1']);

    // Click "Hero Card" layer row -> selects BOTH channels (X + Opacity) for batch editing
    await act(async () => {
      layerBtns[0]!.click();
    });
    expect(container.querySelector('[data-testid="graph-batch-badge"]')?.textContent).toContain('2 ch');

    // Click Overshoot preset -> invokes onBatchUpdateKeyframes for BOTH channels in 1 batch!
    const overshootBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.ecomotion-preset-btn'),
    ).find((b) => b.textContent === 'Overshoot');
    expect(overshootBtn).toBeDefined();
    await act(async () => {
      overshootBtn!.click();
    });
    expect(onBatch).toHaveBeenCalledTimes(1);
    expect(onBatch.mock.calls[0]![0]).toEqual([
      { trackId: 't-card-x', keyframeId: 'cx1' },
      { trackId: 't-card-op', keyframeId: 'co1' },
    ]);

    // Search filters tree down to Badge only
    const searchInput = container.querySelector<HTMLInputElement>('input[aria-label="Search graph channels"]');
    expect(searchInput).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(searchInput!, 'badge');
      searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
      searchInput!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const filteredLayers = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.em-fcurve-layer-btn'),
    );
    expect(filteredLayers.length).toBe(1);
    expect(filteredLayers[0]!.textContent).toContain('Badge');
  });
});

describe('Package B — Blender-style EcoMotionInspector category isolation', () => {
  it('isolates Transform, Appearance (single Fill + interactive Shadow), and Presets cleanly', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const board = store.add(
      createFrame({ id: 'b1', name: 'Stage', isArtboard: true, size: { width: 400, height: 300 } }),
      store.rootId,
    );
    const rect = store.add(
      createRect({
        id: 'r1',
        name: 'Pill',
        position: { x: 20, y: 20 },
        size: { width: 120, height: 60 },
        fills: [{ type: 'solid', color: '#3355FF', opacity: 1 }],
      }),
      board.id,
    );
    const tl = store.createMotionTimeline(board.id);
    const clipId = tl.clips?.[0]?.id;

    // 1. Transform category: shows Transform fields, NO duplicate Fill block
    await act(async () => {
      root.render(
        <EcoMotionInspector
          store={store}
          targetNodeId={board.id}
          activeClipId={clipId}
          track="forward"
          playheadMs={0}
          selection={[rect.id]}
          evaluatedNodes={store.document.nodes}
          activeSection="transform"
        />,
      );
    });
    expect(container.querySelector('input[aria-label="Motion Position X"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="em-fill-block"]')).toBeNull();
    expect(container.querySelector('[data-testid="ecomotion-presets"]')).toBeNull();

    // 2. Appearance category: shows single Fill block + interactive Shadow toggle
    await act(async () => {
      root.render(
        <EcoMotionInspector
          store={store}
          targetNodeId={board.id}
          activeClipId={clipId}
          track="forward"
          playheadMs={0}
          selection={[rect.id]}
          evaluatedNodes={store.document.nodes}
          activeSection="appearance"
        />,
      );
    });
    expect(container.querySelectorAll('[data-testid="em-fill-block"]').length).toBe(1);
    expect(container.querySelector('input[aria-label="Motion Position X"]')).toBeNull();
    const shadowToggle = container.querySelector<HTMLButtonElement>('.em-shadow-toggle');
    expect(shadowToggle?.textContent).toBe('Off');
    await act(async () => {
      shadowToggle!.click();
    });
    expect(store.document.nodes[rect.id]?.effects?.dropShadow?.visible).toBe(true);

    // 3. Presets category: shows Motion Presets only
    await act(async () => {
      root.render(
        <EcoMotionInspector
          store={store}
          targetNodeId={board.id}
          activeClipId={clipId}
          track="forward"
          playheadMs={0}
          selection={[rect.id]}
          evaluatedNodes={store.document.nodes}
          activeSection="presets"
        />,
      );
    });
    expect(container.querySelector('[data-testid="ecomotion-presets"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="em-fill-block"]')).toBeNull();
  });
});

describe('Package B — Deleted animated layer pruning & Graph Editor sync', () => {
  it('prunes channelTracks & reverseChannelTracks on store.remove and restores them atomically on Undo', () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const board = store.add(
      createFrame({ id: 'b-del', name: 'Stage', isArtboard: true, size: { width: 400, height: 300 } }),
      store.rootId,
    );
    const capsule = store.add(
      createRect({ id: 'capsule', name: 'Capsule', position: { x: 40, y: 80 }, size: { width: 160, height: 80 } }),
      board.id,
    );
    const knob = store.add(
      createRect({ id: 'knob', name: 'Knob', position: { x: 48, y: 88 }, size: { width: 64, height: 64 } }),
      board.id,
    );
    const tl = store.createChannelMotionTimeline(board.id);
    const clipId = tl.clips?.[0]?.id;

    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: knob.id, channel: 'x', timeMs: 0, value: 48 }, clipId, 'forward');
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: knob.id, channel: 'x', timeMs: 300, value: 128 }, clipId, 'forward');
    store.mirrorForwardToReverseMotionTrack(board.id, clipId);

    // Sanity check before delete
    const beforeClip = getMotionClip(store.document.nodes[board.id]!.motion!, clipId);
    expect(beforeClip.channelTracks?.length).toBe(1);
    expect(beforeClip.reverseChannelTracks?.length).toBe(1);

    // Delete the animated knob -> both forward & reverse tracks are pruned immediately
    store.remove(knob.id);
    expect(store.document.nodes[knob.id]).toBeUndefined();
    expect(store.document.nodes[capsule.id]).toBeDefined();
    const afterDeleteClip = getMotionClip(store.document.nodes[board.id]!.motion!, clipId);
    expect(afterDeleteClip.channelTracks ?? []).toHaveLength(0);
    expect(afterDeleteClip.reverseChannelTracks ?? []).toHaveLength(0);

    // Undo restores BOTH the knob node and its full forward & reverse animation tracks
    store.undo();
    expect(store.document.nodes[knob.id]).toBeDefined();
    const afterUndoClip = getMotionClip(store.document.nodes[board.id]!.motion!, clipId);
    expect(afterUndoClip.channelTracks?.length).toBe(1);
    expect(afterUndoClip.reverseChannelTracks?.length).toBe(1);
  });

  it('empties EcoMotionDock Graph Editor immediately when the animated layer is deleted', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const board = store.add(
      createFrame({ id: 'b-dock', name: 'Stage', isArtboard: true, size: { width: 400, height: 300 } }),
      store.rootId,
    );
    const capsule = store.add(
      createRect({ id: 'cap-1', name: 'Capsule', position: { x: 40, y: 80 }, size: { width: 160, height: 80 } }),
      board.id,
    );
    const knob = store.add(
      createRect({ id: 'knob-1', name: 'Knob', position: { x: 48, y: 88 }, size: { width: 64, height: 64 } }),
      board.id,
    );
    const tl = store.createChannelMotionTimeline(board.id);
    const clipId = tl.clips?.[0]?.id;
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: knob.id, channel: 'x', timeMs: 0, value: 48 }, clipId, 'forward');
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: knob.id, channel: 'x', timeMs: 300, value: 128 }, clipId, 'forward');

    const renderDock = (selection: readonly string[]) => (
      <EcoMotionDock
        store={store}
        targetNodeId={board.id}
        activeClipId={clipId}
        track="forward"
        playheadMs={100}
        isPlaying={false}
        loopPreview={false}
        playbackSpeed={1}
        autoKey={false}
        viewMode="graph"
        workspacePreset="animate"
        showMotionPaths={false}
        showOnionSkin={false}
        selection={selection}
        evaluatedNodes={store.document.nodes}
        onCreateTargetTimeline={() => {}}
        onTrackChange={() => {}}
        onPlayheadChange={() => {}}
        onTogglePlay={() => {}}
        onToggleLoopPreview={() => {}}
        onCycleSpeed={() => {}}
        onToggleAutoKey={() => {}}
        onViewModeChange={() => {}}
        onToggleMotionPaths={() => {}}
        onToggleOnionSkin={() => {}}
        onOpenExport={() => {}}
        onSelectNodes={() => {}}
      />
    );

    await act(async () => {
      root.render(renderDock([knob.id]));
    });
    expect(container.querySelector('[data-testid="ecomotion-graph-editor"]')).not.toBeNull();
    expect(container.textContent).toContain('Knob');

    // Delete the animated knob and select the remaining un-animated Capsule
    await act(async () => {
      store.remove(knob.id);
      root.render(renderDock([capsule.id]));
    });

    // Graph Editor must show its empty state — zero ghost "Layer" tracks or selection bar
    expect(container.querySelector('[data-testid="ecomotion-graph-empty"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="ecomotion-selection-bar"]')).toBeNull();
    expect(container.querySelector('.em-fcurve-layer-btn')).toBeNull();
  });
});

describe('v66.4 — EcoMotion Polish & Universal Prototype Bridge UI', () => {
  it('snapRulerClickMs magnetically snaps near major ticks & clip end while keeping 10ms/50ms precision', () => {
    expect(snapRulerClickMs(104, 300, 350, false)).toBe(100);
    expect(snapRulerClickMs(196, 300, 350, false)).toBe(200);
    expect(snapRulerClickMs(295, 300, 350, false)).toBe(300);
    expect(snapRulerClickMs(144, 300, 350, false)).toBe(140);
    expect(snapRulerClickMs(144, 300, 350, true)).toBe(150);
  });

  it('EcoMotionLeftPanel allows deleting the last remaining clip, renders Switch to Design when empty, and shows Artboard tip when populated', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const board = store.add(
      createFrame({ id: 'ab1', name: 'Desktop', isArtboard: true, size: { width: 800, height: 600 } }),
      store.rootId,
    );
    const tl = store.createChannelMotionTimeline(board.id);
    const clipId = tl.clips?.[0]?.id;
    const onDeleteClip = vi.fn();
    const onSwitchToDesign = vi.fn();

    await act(async () => {
      root.render(
        <EcoMotionLeftPanel
          store={store}
          targetNodeId={board.id}
          availableTargets={[{ id: board.id, name: 'Desktop', isArtboard: true }]}
          activeClipId={clipId}
          track="forward"
          selection={[board.id]}
          onSelectTarget={() => {}}
          onCreateTargetTimeline={() => {}}
          onSelectClip={() => {}}
          onCreateClip={() => {}}
          onDeleteClip={onDeleteClip}
          onSelectNodes={() => {}}
          onSwitchToDesign={onSwitchToDesign}
        />,
      );
    });

    // Even with only 1 clip, Delete button must be present & clickable
    const deleteBtn = container.querySelector<HTMLButtonElement>('.em-clip-delete-btn');
    expect(deleteBtn).not.toBeNull();
    await act(async () => {
      deleteBtn!.click();
    });
    expect(onDeleteClip).toHaveBeenCalledWith(clipId);

    // Empty Stage Layers renders clickable Switch to Design button
    const switchBtn = container.querySelector<HTMLButtonElement>('[data-testid="em-switch-to-design-btn"]');
    expect(switchBtn).not.toBeNull();
    await act(async () => {
      switchBtn!.click();
    });
    expect(onSwitchToDesign).toHaveBeenCalledTimes(1);

    // Adding a child layer updates the lean footer stage summary without duplicating a Stage Layers list
    await act(async () => {
      store.add(
        createRect({ id: 'r-child', name: 'Box', position: { x: 20, y: 20 }, size: { width: 80, height: 80 } }),
        board.id,
      );
    });
    expect(container.querySelector('[data-testid="em-left-stage-summary"]')?.textContent).toContain(
      '1 layer in composition',
    );
  });

  it('EcoMotionGraphEditor preserves selected (nodeId, channel) across clip switches', async () => {
    const clip1Tracks: MotionChannelTrack[] = [
      {
        id: 'c1-x',
        nodeId: 'knob',
        channel: 'x',
        keyframes: [
          { id: 'c1-x0', timeMs: 0, value: 0, easing: 'linear' },
          { id: 'c1-x1', timeMs: 300, value: 100, easing: 'ease-out' },
        ],
      },
      {
        id: 'c1-op',
        nodeId: 'knob',
        channel: 'opacity',
        keyframes: [
          { id: 'c1-op0', timeMs: 0, value: 1, easing: 'linear' },
          { id: 'c1-op1', timeMs: 300, value: 0.4, easing: 'ease-out' },
        ],
      },
    ];
    const clip2Tracks: MotionChannelTrack[] = [
      {
        id: 'c2-x',
        nodeId: 'knob',
        channel: 'x',
        keyframes: [
          { id: 'c2-x0', timeMs: 0, value: 0, easing: 'linear' },
          { id: 'c2-x1', timeMs: 200, value: 50, easing: 'ease-out' },
        ],
      },
      {
        id: 'c2-op',
        nodeId: 'knob',
        channel: 'opacity',
        keyframes: [
          { id: 'c2-op0', timeMs: 0, value: 1, easing: 'linear' },
          { id: 'c2-op1', timeMs: 200, value: 0.2, easing: 'ease-out' },
        ],
      },
    ];

    const onSelectKey = vi.fn();

    await act(async () => {
      root.render(
        <EcoMotionGraphEditor
          keyframe={clip1Tracks[0]!.keyframes[1]!}
          playheadMs={100}
          durationMs={300}
          channelTracks={clip1Tracks}
          layerNames={{ knob: 'Knob' }}
          selectedKey={{ trackId: 'c1-x', keyframeId: 'c1-x1' }}
          onSelectKey={onSelectKey}
          onUpdateKeyframe={() => {}}
        />,
      );
    });

    // Click Opacity channel in Clip 1
    const chButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('.em-fcurve-ch-btn'));
    const opacityBtn = chButtons.find((b) => b.textContent?.includes('Opacity'));
    expect(opacityBtn).toBeDefined();
    await act(async () => {
      opacityBtn!.click();
    });
    expect(opacityBtn!.getAttribute('aria-pressed')).toBe('true');

    // Switch to Clip 2 (completely new track IDs) -> Opacity must remain selected!
    await act(async () => {
      root.render(
        <EcoMotionGraphEditor
          keyframe={clip2Tracks[0]!.keyframes[1]!}
          playheadMs={0}
          durationMs={200}
          channelTracks={clip2Tracks}
          layerNames={{ knob: 'Knob' }}
          selectedKey={null}
          onSelectKey={onSelectKey}
          onUpdateKeyframe={() => {}}
        />,
      );
    });

    const chButtons2 = Array.from(container.querySelectorAll<HTMLButtonElement>('.em-fcurve-ch-btn'));
    const opacityBtn2 = chButtons2.find((b) => b.textContent?.includes('Opacity'));
    expect(opacityBtn2?.getAttribute('aria-pressed')).toBe('true');
    expect(onSelectKey).toHaveBeenCalledWith('c2-op', 'c2-op1');
  });

  it('PrototypePanel removes legacy Play EcoMotion clip dropdown option and provides Open EcoFlow bridge', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const board = store.add(
      createFrame({ id: 'ab-p', name: 'Landing', isArtboard: true, size: { width: 800, height: 600 } }),
      store.rootId,
    );
    const btn = store.add(
      createRect({ id: 'btn-1', name: 'Hero CTA', position: { x: 40, y: 40 }, size: { width: 140, height: 48 } }),
      board.id,
    );
    const card = store.add(
      createRect({ id: 'card-1', name: 'Animated Card', position: { x: 240, y: 40 }, size: { width: 200, height: 140 } }),
      board.id,
    );
    const tl = store.createChannelMotionTimeline(card.id);
    const clip = getMotionClip(tl);
    store.upsertMotionChannelKeyframe(card.id, { targetNodeId: card.id, channel: 'y', timeMs: 0, value: 40 }, clip.id);
    store.upsertMotionChannelKeyframe(card.id, { targetNodeId: card.id, channel: 'y', timeMs: 300, value: 120 }, clip.id);

    const onOpenEcoFlow = vi.fn();

    await act(async () => {
      root.render(
        <PrototypePanel
          store={store}
          selection={[btn.id]}
          selectedInteractionId={null}
          onSelectInteraction={() => {}}
          onPlayFlow={() => {}}
          onOpenEcoFlow={onOpenEcoFlow}
        />,
      );
    });

    // Click "+" Add interaction button on Hero CTA
    const addBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Add interaction"]');
    expect(addBtn).not.toBeNull();
    await act(async () => {
      addBtn!.click();
    });

    // Legacy 'play-motion' action is removed from new interactions StudioSelect dropdown
    const actionBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Interaction 1 action"]');
    expect(actionBtn).not.toBeNull();
    await act(async () => {
      actionBtn!.click();
    });
    const optionTexts = Array.from(document.querySelectorAll('[role="listbox"] [role="option"]')).map(
      (el) => el.textContent ?? '',
    );
    expect(optionTexts.length).toBeGreaterThan(0);
    expect(optionTexts.some((t) => /play ecomotion|play-motion/i.test(t))).toBe(false);
    await act(async () => {
      actionBtn!.click();
    });

    // Quick-link button opens EcoFlow workspace cleanly
    const ecoFlowBtn = container.querySelector<HTMLButtonElement>('[data-testid="proto-open-ecoflow-btn"]');
    expect(ecoFlowBtn).not.toBeNull();
    await act(async () => {
      ecoFlowBtn!.click();
    });
    expect(onOpenEcoFlow).toHaveBeenCalledTimes(1);
  });
});

describe('Phase 3B — DaVinci Preset Clip Cards, Graph Sculpting & Blender Selected Only', () => {
  it('renders DaVinci Preset Clip cards with trim handles, isolates layers via Selected Only, and sculpts preset curves in Graph Editor', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const board = store.add(
      createFrame({ id: 'b-3b', name: 'Stage', isArtboard: true, size: { width: 800, height: 600 } }),
      store.rootId,
    );
    const boxA = store.add(
      createRect({ id: 'box-a', name: 'Hero Box', position: { x: 40, y: 40 }, size: { width: 140, height: 90 } }),
      board.id,
    );
    const boxB = store.add(
      createRect({ id: 'box-b', name: 'Idle Box', position: { x: 240, y: 40 }, size: { width: 140, height: 90 } }),
      board.id,
    );
    const tl = store.createChannelMotionTimeline(board.id);
    const clipId = getMotionClip(tl).id;

    // Apply Fade In as a first-class DaVinci Preset Clip on Hero Box
    applyPresetBlockToStore(store, {
      targetNodeId: board.id,
      layerNodeId: boxA.id,
      clipId,
      track: 'forward',
      presetId: 'fade-in',
      startMs: 0,
      mode: 'click',
    });

    let viewMode: 'dopesheet' | 'graph' = 'dopesheet';
    const renderDock = (selection: readonly string[], mode: 'dopesheet' | 'graph') => (
      <EcoMotionDock
        store={store}
        targetNodeId={board.id}
        activeClipId={clipId}
        track="forward"
        playheadMs={120}
        isPlaying={false}
        loopPreview={false}
        playbackSpeed={1}
        autoKey={false}
        viewMode={mode}
        workspacePreset="animate"
        showMotionPaths={false}
        showOnionSkin={false}
        selection={selection}
        evaluatedNodes={store.document.nodes}
        onCreateTargetTimeline={() => {}}
        onTrackChange={() => {}}
        onPlayheadChange={() => {}}
        onTogglePlay={() => {}}
        onToggleLoopPreview={() => {}}
        onCycleSpeed={() => {}}
        onToggleAutoKey={() => {}}
        onViewModeChange={(next) => {
          viewMode = next;
        }}
        onToggleMotionPaths={() => {}}
        onToggleOnionSkin={() => {}}
        onOpenExport={() => {}}
        onSelectNodes={() => {}}
      />
    );

    await act(async () => {
      root.render(renderDock([boxA.id], 'dopesheet'));
    });

    // 1) DaVinci Preset Clip card renders cleanly with left/right trim handles and NO raw Opacity row
    const clipCard = container.querySelector<HTMLElement>('[data-testid="em-preset-block-fade-in"]');
    expect(clipCard).not.toBeNull();
    expect(clipCard!.querySelector('[data-testid="em-preset-block-trim-left"]')).not.toBeNull();
    expect(clipCard!.querySelector('[data-testid="em-preset-block-trim-right"]')).not.toBeNull();
    const opRow = container.querySelector('[data-testid="channel-row-opacity"]');
    expect(opRow).toBeNull();

    // 2) Unified AE Selected Only isolates timeline to the selected layer (Idle Box) and hides Hero Box's preset
    const selOnlyBtn = container.querySelector<HTMLButtonElement>('[data-testid="ecomotion-selected-only-btn"]');
    expect(selOnlyBtn).not.toBeNull();
    await act(async () => {
      selOnlyBtn!.click();
    });
    expect(selOnlyBtn!.getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      root.render(renderDock([boxB.id], 'dopesheet'));
    });
    expect(container.querySelector(`[data-testid="em-layer-bar-${boxB.id}"]`)).not.toBeNull();
    expect(container.querySelector('[data-testid="em-preset-block-fade-in"]')).toBeNull();

    // Toggling Selected Only off restores Hero Box's DaVinci Preset Clip
    await act(async () => {
      selOnlyBtn!.click();
    });
    expect(container.querySelector('[data-testid="em-preset-block-fade-in"]')).not.toBeNull();

    // 3) Double-clicking the Preset Clip requests Graph Editor -> Graph Editor opens directly on Fade In curve
    const clipCardAfter = container.querySelector<HTMLElement>('[data-testid="em-preset-block-fade-in"]')!;
    await act(async () => {
      clipCardAfter.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(viewMode).toBe('graph');

    await act(async () => {
      root.render(renderDock([boxA.id], 'graph'));
    });
    expect(container.querySelector('[data-testid="ecomotion-graph-editor"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="em-fcurve-preset-fade-in"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="em-graph-preset-row-fade-in"]')).not.toBeNull();

    // Switch Fade In curve to Spring Physics -> updates the MotionPresetBlock directly!
    const springTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (b) => b.textContent === 'Spring Physics',
    );
    expect(springTab).toBeDefined();
    await act(async () => {
      springTab!.click();
    });
    const updatedBlock = getMotionClip(store.document.nodes[board.id]!.motion!, clipId).presetBlocks![0]!;
    expect(updatedBlock.easing).toBe('spring');
    expect(updatedBlock.spring).toBeDefined();
  });

  it('v67.1: multi-select staggered presets, Blur Animated state at 0px, stale footer sync, and clean float display', async () => {
    // 1) Clean float display rounding
    expect(formatNumericDisplay(7.199999809265137)).toBe('7.2');
    expect(formatNumericDisplay(1072.800048828125)).toBe('1072.8');
    expect(formatNumericDisplay(-0)).toBe('0');
    expect(formatNumericDisplay(1080)).toBe('1080');

    const store = new DocumentStore({ freezeSnapshots: false });
    const board = store.add(
      createFrame({ id: 'b-671', name: 'Stage', isArtboard: true, size: { width: 800, height: 600 } }),
      store.rootId,
    );
    const boxA = store.add(
      createRect({ id: 'box-671-a', name: 'Card A', position: { x: 40, y: 40 }, size: { width: 120, height: 80 } }),
      board.id,
    );
    const boxB = store.add(
      createRect({ id: 'box-671-b', name: 'Card B', position: { x: 200, y: 40 }, size: { width: 120, height: 80 } }),
      board.id,
    );
    const tl = store.createChannelMotionTimeline(board.id);
    const clipId = getMotionClip(tl).id;

    // 2) Multi-select Preset Apply + Stagger bar applies preset to BOTH selected layers in 1 click
    await act(async () => {
      root.render(
        <EcoMotionInspector
          store={store}
          targetNodeId={board.id}
          activeClipId={clipId}
          track="forward"
          playheadMs={0}
          selection={[boxA.id, boxB.id]}
          evaluatedNodes={store.document.nodes}
          activeSection="presets"
        />,
      );
    });
    expect(container.querySelector('[data-testid="em-preset-stagger-bar"]')).not.toBeNull();
    const bounceBtn = container.querySelector<HTMLButtonElement>('[data-testid="em-preset-bounce"]');
    expect(bounceBtn).not.toBeNull();
    await act(async () => {
      bounceBtn!.click();
    });
    const placedBlocks = getMotionClip(store.document.nodes[board.id]!.motion!, clipId).presetBlocks ?? [];
    expect(placedBlocks.length).toBe(2);
    expect(placedBlocks[0]!.startMs).toBe(0);
    expect(placedBlocks[1]!.startMs).toBe(60);

    // 3) Layer Blur keyframed to 0px at 0ms shows "Animated" badge AND keeps Blur input visible
    store.upsertMotionChannelKeyframe(
      board.id,
      { targetNodeId: boxA.id, channel: 'layerBlur', timeMs: 0, value: 0, seedBaseValue: 0 },
      clipId,
      'forward',
    );
    await act(async () => {
      root.render(
        <EcoMotionInspector
          store={store}
          targetNodeId={board.id}
          activeClipId={clipId}
          track="forward"
          playheadMs={0}
          selection={[boxA.id]}
          evaluatedNodes={store.document.nodes}
          activeSection="appearance"
        />,
      );
    });
    const blurCard = container.querySelector<HTMLElement>('[data-testid="em-layer-blur-card"]')!;
    expect(blurCard.textContent).toContain('Animated');
    expect(blurCard.querySelector('input[aria-label="Motion Layer Blur"]')).not.toBeNull();

    // 4) Switching canvas selection clears stale preset clip footer selection in EcoMotionDock
    const renderDock = (sel: readonly string[]) => (
      <EcoMotionDock
        store={store}
        targetNodeId={board.id}
        activeClipId={clipId}
        track="forward"
        playheadMs={0}
        isPlaying={false}
        loopPreview={true}
        playbackSpeed={1}
        autoKey={false}
        viewMode="dopesheet"
        workspacePreset="animate"
        showMotionPaths={false}
        showOnionSkin={false}
        selection={sel}
        evaluatedNodes={store.document.nodes}
        onCreateTargetTimeline={() => {}}
        onTrackChange={() => {}}
        onPlayheadChange={() => {}}
        onTogglePlay={() => {}}
        onToggleLoopPreview={() => {}}
        onCycleSpeed={() => {}}
        onToggleAutoKey={() => {}}
        onViewModeChange={() => {}}
        onToggleMotionPaths={() => {}}
        onToggleOnionSkin={() => {}}
        onOpenExport={() => {}}
        onSelectNodes={() => {}}
      />
    );
    await act(async () => {
      root.render(renderDock([boxA.id]));
    });
    const firstClip = container.querySelector<HTMLElement>('[data-testid="em-preset-block-bounce"]')!;
    await act(async () => {
      firstClip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    expect(container.querySelector('[data-testid="em-preset-edit-curve-btn"]')).not.toBeNull();

    // Switch selection to an unrelated static layer -> stale footer preset selection clears
    const staticBox = store.add(createRect({ name: 'Static Box', position: { x: 400, y: 100 } }), board.id);
    await act(async () => {
      root.render(renderDock([staticBox.id]));
    });
    expect(container.querySelector('[data-testid="em-preset-edit-curve-btn"]')).toBeNull();
  });

  it('AE Pro UI: renders Layer In/Out Bars, Stopwatch toggles, inline scrub values, Speed Graph mode, and Motion/GSAP export tabs', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const board = store.add(
      createFrame({ id: 'ab-ae', name: 'AE Board', isArtboard: true, size: { width: 800, height: 600 } }),
      store.rootId,
    );
    const card = store.add(
      createRect({ id: 'card-ae', name: 'Hero Card', position: { x: 40, y: 60 }, size: { width: 120, height: 80 } }),
      board.id,
    );
    const tl = store.createChannelMotionTimeline(board.id);
    const clipId = tl.clips?.[0]?.id ?? '';
    store.upsertMotionChannelKeyframe(
      board.id,
      { targetNodeId: card.id, channel: 'x', timeMs: 0, value: 40 },
      clipId,
      'forward',
    );
    store.upsertMotionChannelKeyframe(
      board.id,
      { targetNodeId: card.id, channel: 'x', timeMs: 400, value: 260, easing: 'ease-in-out' },
      clipId,
      'forward',
    );

    const renderDock = (mode: 'dopesheet' | 'graph') => (
      <EcoMotionDock
        store={store}
        targetNodeId={board.id}
        activeClipId={clipId}
        track="forward"
        playheadMs={200}
        isPlaying={false}
        loopPreview={true}
        playbackSpeed={1}
        autoKey={false}
        viewMode={mode}
        workspacePreset="animate"
        showMotionPaths={true}
        showOnionSkin={false}
        selection={[card.id]}
        evaluatedNodes={store.document.nodes}
        onCreateTargetTimeline={() => {}}
        onTrackChange={() => {}}
        onPlayheadChange={() => {}}
        onTogglePlay={() => {}}
        onToggleLoopPreview={() => {}}
        onCycleSpeed={() => {}}
        onToggleAutoKey={() => {}}
        onViewModeChange={() => {}}
        onToggleMotionPaths={() => {}}
        onToggleOnionSkin={() => {}}
        onOpenExport={() => {}}
        onSelectNodes={() => {}}
      />
    );

    await act(async () => {
      root.render(renderDock('dopesheet'));
    });

    // Layer In/Out Bar, Work Area Bar, Zoom Navigator, Stopwatch, and Inline Value all render
    expect(container.querySelector(`[data-testid="em-layer-bar-${card.id}"]`)).not.toBeNull();
    expect(container.querySelector('[data-testid="ecomotion-work-area-bar"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="ecomotion-zoom-navigator"]')).not.toBeNull();
    expect(container.querySelector(`[data-testid="em-stopwatch-${card.id}-x"]`)).not.toBeNull();
    expect(container.querySelector(`[data-testid="em-inline-value-${card.id}-x"]`)).not.toBeNull();

    // Switch to Graph Editor -> toggle Speed Graph -> verify Speed Influence handles & Easy Ease button
    await act(async () => {
      root.render(renderDock('graph'));
    });
    const speedTab = container.querySelector<HTMLButtonElement>('[data-testid="em-graph-mode-speed"]');
    expect(speedTab).not.toBeNull();
    await act(async () => {
      speedTab!.click();
    });
    expect(speedTab!.getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('[data-testid="graph-speed-handle-out"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="graph-speed-handle-in"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="em-graph-easy-ease-btn"]')).not.toBeNull();
  });

  it('Item 7: EcoMotion Fill and Stroke can each be disabled independently while the other remains active', async () => {
    const store = new DocumentStore({ freezeSnapshots: false });
    const board = store.add(
      createFrame({ id: 'b-fs', name: 'Stage', isArtboard: true, size: { width: 400, height: 300 } }),
      store.rootId,
    );
    const rect = store.add(
      createRect({
        id: 'r-fs',
        name: 'OutlinedCard',
        position: { x: 20, y: 20 },
        size: { width: 140, height: 80 },
        fills: [{ type: 'solid', color: '#3355FF', opacity: 1 }],
        strokes: [{ color: '#FF4477', width: 3, align: 'center' }],
      }),
      board.id,
    );
    const tl = store.createChannelMotionTimeline(board.id);
    const clipId = getMotionClip(tl).id;

    // Seed an animated fill track too so we verify animated Fill can also be disabled cleanly.
    store.upsertMotionChannelKeyframe(
      board.id,
      { targetNodeId: rect.id, channel: 'fill', timeMs: 0, value: '#3355FF', seedBaseValue: '#3355FF' },
      clipId,
      'forward',
    );

    const renderAppearance = async () => {
      await act(async () => {
        root.render(
          <EcoMotionInspector
            store={store}
            targetNodeId={board.id}
            activeClipId={clipId}
            track="forward"
            playheadMs={0}
            selection={[rect.id]}
            evaluatedNodes={store.document.nodes}
            activeSection="appearance"
          />,
        );
      });
    };

    await renderAppearance();

    const getFillToggle = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Toggle Fill"]')!;
    const getStrokeToggle = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Toggle Stroke"]')!;

    expect(getFillToggle().textContent).toBe('Active');
    expect(getFillToggle().getAttribute('aria-pressed')).toBe('true');
    expect(getStrokeToggle().textContent).toBe('Active');
    expect(getStrokeToggle().getAttribute('aria-pressed')).toBe('true');

    // 1) Disable Fill independently: Stroke stays active & intact!
    await act(async () => {
      getFillToggle().click();
    });
    await renderAppearance();

    expect(store.document.nodes[rect.id]?.type === 'rect' && store.document.nodes[rect.id]!.fills).toEqual([]);
    const fillTrackAfterDisable = getMotionClip(store.document.nodes[board.id]!.motion!, clipId).channelTracks?.find(
      (t) => t.nodeId === rect.id && t.channel === 'fill',
    );
    expect(fillTrackAfterDisable?.muted).toBe(true);
    expect(getFillToggle().textContent).toBe('Off');
    expect(getFillToggle().getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector('[data-testid="em-fill-block"] .paint-row')).toBeNull();
    // Stroke remains completely active!
    expect(store.document.nodes[rect.id]?.strokes).toEqual([{ color: '#FF4477', width: 3, align: 'center' }]);
    expect(getStrokeToggle().textContent).toBe('Active');
    expect(container.querySelector('[data-testid="em-stroke-color"]')).not.toBeNull();

    // 2) Re-enable Fill: restores remembered color & unmutes track
    await act(async () => {
      getFillToggle().click();
    });
    await renderAppearance();

    expect(store.document.nodes[rect.id]?.fills).toEqual([{ type: 'solid', color: '#3355FF', opacity: 1 }]);
    const fillTrackAfterReenable = getMotionClip(store.document.nodes[board.id]!.motion!, clipId).channelTracks?.find(
      (t) => t.nodeId === rect.id && t.channel === 'fill',
    );
    expect(fillTrackAfterReenable?.muted).not.toBe(true);
    expect(getFillToggle().textContent).toBe('Active');

    // 3) Disable Stroke independently: Fill stays active & intact!
    await act(async () => {
      getStrokeToggle().click();
    });
    await renderAppearance();

    expect(store.document.nodes[rect.id]?.strokes).toEqual([]);
    expect(getStrokeToggle().textContent).toBe('Off');
    expect(getStrokeToggle().getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector('[data-testid="em-stroke-color"]')).toBeNull();
    // Fill stays untouched & active!
    expect(store.document.nodes[rect.id]?.fills).toEqual([{ type: 'solid', color: '#3355FF', opacity: 1 }]);
    expect(getFillToggle().textContent).toBe('Active');

    // 4) Re-enable Stroke: restores remembered width (3px) & color (#FF4477)
    await act(async () => {
      getStrokeToggle().click();
    });
    await renderAppearance();

    expect(store.document.nodes[rect.id]?.strokes).toEqual([{ color: '#FF4477', width: 3, align: 'center' }]);
    expect(getStrokeToggle().textContent).toBe('Active');
  });
});





