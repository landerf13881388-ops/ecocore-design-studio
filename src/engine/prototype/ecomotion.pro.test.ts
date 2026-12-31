import test from 'node:test';
import assert from 'node:assert/strict';
import { transformSync } from 'esbuild';
import {
  advanceMotionRuntimes,
  applyMotionPresetToStore,
  applyPivotRotationCompensation,
  applyPresetBlockToSelection,
  applyPresetBlockToStore,
  applyToPoint,
  buildMotionPresetKeyframes,
  buildRestingPatchForChannels,
  clipDurationMs,
  clipHasAnimation,
  collectFrameMotionNodes,
  collectMotionHotspots,
  composeFrameWithMotion,
  computeAutoKeyChannelPlan,
  computeContoursLength,
  createCamera,
  createDocumentWithArtboard,
  createEllipse,
  createFrame,
  createInitialMotionRuntimes,
  createPrototypeInteraction,
  createPrototypePlayerState,
  createRect,
  createText,
  diffNodeToChannelPatches,
  DocumentStore,
  encodeGif89a,
  evaluateCubicBezier,
  evaluateMotionClipAtTime,
  evaluateMotionCompositionAtTime,
  evaluatePresetBlockCurve,
  evaluateSpatialBezierSegment,
  evaluateSpringPhysics,
  exportMotionToCssKeyframes,
  exportMotionToFramerMotion,
  exportMotionToGsapTimeline,
  exportMotionToLottieJson,
  getClipPresetBlocks,
  getMotionClip,
  getMotionClips,
  getOwnClipChannelTracks,
  hasInteractiveMotionTrigger,
  hitTestMotionPathAnchor,
  hitViewportFoldLine,
  isGradientPaintValue,
  lerpColorString,
  loadDocument,
  localMatrix,
  resolveClipPlaybackRate,
  resolveMotionHitTarget,
  resolvePresetSpan,
  resolveTrimDashPattern,
  sampleChannelTrackAtTime,
  sampleLayerMotionPaths,
  sampleSpatialPositionAndTangent,
  saveDocument,
  snapPresetDropMs,
  stepPrototypePlayerBatch,
  triggerMotionClipByCommand,
  triggerMotionRuntime,
  trimUnusedChannelTracks,
} from '../index';
import {
  bezierToSpeedInfluence,
  sampleTrackSpeedCurve,
  speedInfluenceToBezier,
} from '../../ui/graph-curve-math';
import { bezierEllipseContour } from '../boolean/geometry';
import { refitPathBox } from '../input/path';
import type { MotionPropertyChannel, PathNode, PathPoint } from '../index';

function buildToggleScene() {
  const store = new DocumentStore();
  const artboard = store.add(
    createFrame({
      name: 'Desktop',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 1440, height: 1600 },
      viewportHeight: 900,
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
    }),
    store.rootId,
  );
  const artboardId = artboard.id;

  // Toggle capsule (clipped frame)
  const toggleFrame = createFrame({
    id: 'toggle',
    name: 'Toggle',
    position: { x: 100, y: 100 },
    size: { width: 120, height: 60 },
    cornerRadius: 30,
    clipsContent: true,
    fills: [{ type: 'solid', color: '#1e293b', opacity: 1 }],
  });
  store.add(toggleFrame, artboardId);

  // Sliding knob
  const knob = createEllipse({
    id: 'knob',
    name: 'Knob',
    position: { x: 6, y: 6 },
    size: { width: 48, height: 48 },
    fills: [{ type: 'solid', color: '#ffffff', opacity: 1 }],
  });
  store.add(knob, 'toggle');

  return { store, artboardId };
}

test('Draggable Viewport Fold Line hit-testing works on dashed line and Fold pill', () => {
  const { store, artboardId } = buildToggleScene();
  const camera = createCamera({ x: 0, y: 0, zoom: 1 });

  // Hit directly on the horizontal fold line at y=900 inside artboard x=[0..1440]
  assert.equal(hitViewportFoldLine(store.nodes, store.rootId, { x: 600, y: 900 }, camera), artboardId);
  // Hit within tolerance (+/- 8px)
  assert.equal(hitViewportFoldLine(store.nodes, store.rootId, { x: 600, y: 905 }, camera), artboardId);
  // Hit on the "Fold · 900px" pill anchored cleanly inside the right edge
  assert.equal(hitViewportFoldLine(store.nodes, store.rootId, { x: 1390, y: 900 }, camera), artboardId);
  // Miss far away
  assert.equal(hitViewportFoldLine(store.nodes, store.rootId, { x: 600, y: 500 }, camera), null);
});

test('Non-Destructive Property Channels: Design edits on untouched properties survive animation', () => {
  const { store } = buildToggleScene();
  store.createMotionTimeline('toggle');

  // Animate ONLY knob.x from 6 -> 66 over 0..300ms
  store.upsertMotionChannelKeyframe('toggle', {
    targetNodeId: 'knob',
    channel: 'x',
    timeMs: 300,
    value: 66,
    seedBaseValue: 6,
  });

  // Now go back to Design mode and change knob fill & height (untouched by animation!)
  store.update(
    'knob',
    { fills: [{ type: 'solid', color: '#f59e0b', opacity: 1 }], size: { width: 48, height: 44 } },
    'Restyle knob in Design',
  );

  const clip = getMotionClip(store.nodes['toggle']!.motion!);
  const atMid = evaluateMotionClipAtTime(store.nodes, 'toggle', clip, 'forward', 150);
  const atEnd = evaluateMotionClipAtTime(store.nodes, 'toggle', clip, 'forward', 300);

  // Knob slides smoothly on X...
  assert.ok(atMid['knob']!.position.x > 6 && atMid['knob']!.position.x < 66);
  assert.equal(atEnd['knob']!.position.x, 66);
  // ...while preserving the NEW Design fill and height (never overwritten by stale snapshot!)
  const endKnob = atEnd['knob']!;
  const endFill = endKnob.type !== 'text' && endKnob.fills[0]?.type === 'solid' ? endKnob.fills[0].color : null;
  assert.equal(endFill, '#f59e0b');
  assert.equal(endKnob.size.height, 44);
});

test('Concurrent Multi-Clip Layering: Hover glow + Click toggle run simultaneously without interrupting', () => {
  const { store, artboardId } = buildToggleScene();
  store.createMotionTimeline('toggle');
  const clickClip = getMotionClip(store.nodes['toggle']!.motion!);
  // Click clip animates knob.x: 6 -> 66 (0..300ms)
  store.upsertMotionChannelKeyframe(
    'toggle',
    { targetNodeId: 'knob', channel: 'x', timeMs: 300, value: 66, seedBaseValue: 6 },
    clickClip.id,
  );

  // Hover clip animates toggle.opacity: 1 -> 0.8 (0..200ms)
  const hoverClip = store.addMotionClip('toggle', {
    name: 'Hover Glow',
    trigger: 'hover',
    mode: 'toggle',
  });
  store.upsertMotionChannelKeyframe(
    'toggle',
    { targetNodeId: 'toggle', channel: 'opacity', timeMs: 200, value: 0.8, seedBaseValue: 1 },
    hoverClip.id,
  );

  const toggleTimeline = store.nodes['toggle']!.motion!;
  let runtimes = createInitialMotionRuntimes(store.nodes, artboardId, 0);
  // 1) Trigger Click at t=0 -> starts moving knob
  const afterClick = triggerMotionRuntime(toggleTimeline, runtimes['toggle'], 'toggle', 'click', 0);
  assert.ok(afterClick !== null);
  runtimes = { ...runtimes, toggle: afterClick };
  runtimes = advanceMotionRuntimes(store.nodes, runtimes, 80).runtimes;
  runtimes = advanceMotionRuntimes(store.nodes, runtimes, 150).runtimes;

  // 2) While Click is mid-flight (150ms / 300ms), trigger Hover -> must NOT reset or interrupt Click!
  const afterHover = triggerMotionRuntime(
    toggleTimeline,
    runtimes['toggle'],
    'toggle',
    'hover-enter',
    150,
  );
  assert.ok(afterHover !== null);
  runtimes = { ...runtimes, toggle: afterHover };
  // Advance in <=100ms ticks to t=360ms
  runtimes = advanceMotionRuntimes(store.nodes, runtimes, 230).runtimes;
  runtimes = advanceMotionRuntimes(store.nodes, runtimes, 310).runtimes;
  runtimes = advanceMotionRuntimes(store.nodes, runtimes, 360).runtimes;

  const composed = composeFrameWithMotion(store.nodes, artboardId, runtimes);
  // Click finished (300ms elapsed) -> knob reached 66
  assert.equal(composed['knob']!.position.x, 66);
  // Hover ALSO finished (210ms >= 200ms elapsed) -> toggle opacity reached 0.8 simultaneously!
  assert.ok(Math.abs(composed['toggle']!.opacity - 0.8) < 0.001);
});

test('Golden Scenario: Adding Moon & Sun mid-animation syncs seamlessly on Forward & Reverse', () => {
  const { store } = buildToggleScene();
  store.createMotionTimeline('toggle');
  const clip = getMotionClip(store.nodes['toggle']!.motion!);

  // Existing knob animation
  store.upsertMotionChannelKeyframe(
    'toggle',
    { targetNodeId: 'knob', channel: 'x', timeMs: 300, value: 66, seedBaseValue: 6 },
    clip.id,
  );

  // Mid-animation: user adds Moon (starts below clipped toggle, hidden) and Sun (starts visible)
  store.add(
    createEllipse({
      id: 'moon',
      name: 'Moon',
      position: { x: 16, y: 70 },
      size: { width: 24, height: 24 },
      opacity: 0,
      fills: [{ type: 'solid', color: '#fde047', opacity: 1 }],
    }),
    'toggle',
  );
  store.add(
    createEllipse({
      id: 'sun',
      name: 'Sun',
      position: { x: 76, y: 18 },
      size: { width: 24, height: 24 },
      opacity: 1,
      fills: [{ type: 'solid', color: '#fb923c', opacity: 1 }],
    }),
    'toggle',
  );

  // Key Moon slide-in + fade-in and Sun slide-out + fade-out
  store.upsertMotionChannelKeyframe(
    'toggle',
    { targetNodeId: 'moon', channel: 'y', timeMs: 300, value: 18, seedBaseValue: 70 },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    'toggle',
    { targetNodeId: 'moon', channel: 'opacity', timeMs: 300, value: 1, seedBaseValue: 0 },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    'toggle',
    { targetNodeId: 'sun', channel: 'y', timeMs: 300, value: -30, seedBaseValue: 18 },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    'toggle',
    { targetNodeId: 'sun', channel: 'opacity', timeMs: 300, value: 0, seedBaseValue: 1 },
    clip.id,
  );

  const updatedClip = getMotionClip(store.nodes['toggle']!.motion!);

  // Forward at 300ms: Knob right (66), Moon visible at y=18, Sun hidden at y=-30
  const forwardEnd = evaluateMotionClipAtTime(store.nodes, 'toggle', updatedClip, 'forward', 300);
  assert.equal(forwardEnd['knob']!.position.x, 66);
  assert.equal(forwardEnd['moon']!.position.y, 18);
  assert.equal(forwardEnd['moon']!.opacity, 1);
  assert.equal(forwardEnd['sun']!.position.y, -30);
  assert.equal(forwardEnd['sun']!.opacity, 0);

  // Reverse (playing back to 0ms): Knob returns to 6, Moon returns to y=70/opacity=0, Sun returns to y=18/opacity=1
  const reverseEnd = evaluateMotionClipAtTime(store.nodes, 'toggle', updatedClip, 'forward', 0);
  assert.equal(reverseEnd['knob']!.position.x, 6);
  assert.equal(reverseEnd['moon']!.position.y, 70);
  assert.equal(reverseEnd['moon']!.opacity, 0);
  assert.equal(reverseEnd['sun']!.position.y, 18);
  assert.equal(reverseEnd['sun']!.opacity, 1);
});

test('Artboard-level timeline scope & Auto-Key diff recording with Undo/Redo', () => {
  const { store, artboardId } = buildToggleScene();
  store.createMotionTimeline(artboardId);

  const motionNodes = collectFrameMotionNodes(store.nodes, artboardId);
  assert.ok(motionNodes.includes(artboardId), 'Artboard itself is collected as a motion root');

  const prevKnob = store.nodes['knob']!;
  const editedKnob = {
    ...prevKnob,
    position: { x: 80, y: 6 },
    opacity: 0.5,
  };
  const diffs = diffNodeToChannelPatches(prevKnob, editedKnob);
  assert.equal(diffs.length, 2);
  assert.ok(diffs.some((d) => d.channel === 'x' && d.afterValue === 80));
  assert.ok(diffs.some((d) => d.channel === 'opacity' && d.afterValue === 0.5));

  store.recordAutoKeyChannelDiffs(artboardId, diffs, 400);
  const clipAfter = getMotionClip(store.nodes[artboardId]!.motion!);
  assert.equal(clipAfter.channelTracks?.length, 2);

  // Undo reverts channel recording cleanly
  store.undo();
  const clipUndone = getMotionClip(store.nodes[artboardId]!.motion!);
  assert.equal(clipUndone.channelTracks?.length ?? 0, 0);

  // Redo restores channel recording cleanly
  store.redo();
  const clipRedone = getMotionClip(store.nodes[artboardId]!.motion!);
  assert.equal(clipRedone.channelTracks?.length, 2);
});

test('Graph Editor Math: Cubic-Bezier overshoot & Spring Physics settling', () => {
  // Back-out overshoot curve exceeds 1.0 mid-way and lands at 1.0
  const midOvershoot = evaluateCubicBezier(0.34, 1.56, 0.64, 1, 0.65);
  assert.ok(midOvershoot > 1.0, `Expected overshoot > 1.0, got ${midOvershoot}`);
  assert.equal(evaluateCubicBezier(0.34, 1.56, 0.64, 1, 0), 0);
  assert.equal(evaluateCubicBezier(0.34, 1.56, 0.64, 1, 1), 1);

  // Bouncy underdamped spring overshoots 1.0 then settles near 1.0
  const bouncy = { stiffness: 320, damping: 14, mass: 1 };
  let peak = 0;
  for (let i = 1; i <= 50; i++) {
    peak = Math.max(peak, evaluateSpringPhysics(bouncy, i / 50, 0.6));
  }
  assert.ok(peak > 1.05, `Expected bouncy spring peak > 1.05, got ${peak}`);
  assert.equal(evaluateSpringPhysics(bouncy, 0, 0.6), 0);
  assert.equal(evaluateSpringPhysics(bouncy, 1, 0.6), 1);
});

test('Standard Exports (CSS @keyframes, Lottie JSON v5.7, GIF89a) & Persistence round-trip', () => {
  const { store } = buildToggleScene();
  store.createMotionTimeline('toggle');
  const clip = getMotionClip(store.nodes['toggle']!.motion!);
  store.upsertMotionChannelKeyframe(
    'toggle',
    {
      targetNodeId: 'knob',
      channel: 'x',
      timeMs: 300,
      value: 66,
      seedBaseValue: 6,
      bezier: [0.22, 1, 0.36, 1],
    },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    'toggle',
    {
      targetNodeId: 'knob',
      channel: 'opacity',
      timeMs: 300,
      value: 0.4,
      seedBaseValue: 1,
      easing: 'spring',
      spring: { stiffness: 280, damping: 20, mass: 1 },
    },
    clip.id,
  );

  const updatedClip = getMotionClip(store.nodes['toggle']!.motion!);

  // 1) CSS @keyframes export
  const css = exportMotionToCssKeyframes(store.nodes, 'toggle', updatedClip);
  assert.ok(css.includes('@keyframes'));
  assert.ok(css.includes('translate('));
  assert.ok(css.includes('cubic-bezier(0.220, 1.000, 0.360, 1.000)'));

  // 2) Lottie JSON v5.7 export
  const lottie = exportMotionToLottieJson(store.nodes, 'toggle', updatedClip, { fps: 30 });
  assert.equal(lottie.v, '5.7.4');
  assert.equal(lottie.fr, 30);
  assert.ok(lottie.layers.length >= 1);
  assert.ok(lottie.op > lottie.ip);

  // 3) GIF89a binary export (pure TS encoder)
  const w = 16;
  const h = 16;
  const f1 = new Uint8ClampedArray(w * h * 4).fill(255);
  const f2 = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h * 4; i += 4) {
    f2[i] = 124;
    f2[i + 1] = 58;
    f2[i + 2] = 237;
    f2[i + 3] = 255;
  }
  const gif = encodeGif89a([f1, f2], w, h, 5);
  const header = String.fromCharCode(...gif.slice(0, 6));
  assert.equal(header, 'GIF89a');
  assert.equal(gif[gif.length - 1], 0x3b, 'GIF must end with 0x3B trailer');

  // 4) Persistence round-trip preserves channelTracks, bezier, and spring
  const saved = saveDocument(store.document);
  const loaded = loadDocument(saved);
  const loadedClip = getMotionClip(loaded.nodes['toggle']!.motion!);
  assert.equal(loadedClip.channelTracks?.length, 2);
  const xTrack = loadedClip.channelTracks!.find((t) => t.channel === 'x');
  const opTrack = loadedClip.channelTracks!.find((t) => t.channel === 'opacity');
  assert.deepEqual(xTrack?.keyframes[1]?.bezier, [0.22, 1, 0.36, 1]);
  assert.deepEqual(opTrack?.keyframes[1]?.spring, { stiffness: 280, damping: 20, mass: 1 });
});

test('Pure channel-mode EcoMotion timeline never captures stale Artboard fill snapshots at 0ms vs 10ms', () => {
  const { store, artboardId } = buildToggleScene();
  // Start with a dark/black artboard
  store.update(
    artboardId,
    { fills: [{ type: 'solid', color: '#000000', opacity: 1 }] },
    'Set artboard black',
  );

  // Enter EcoMotion -> creates pure channel-mode timeline with empty channelTracks & keyframes
  store.createChannelMotionTimeline(artboardId);

  // Later in Design (or Style tab), user changes Artboard fill to white (#FFFFFF)
  store.update(
    artboardId,
    { fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }] },
    'Set artboard white',
  );

  const clip = getMotionClip(store.nodes[artboardId]!.motion!);
  assert.equal(clip.keyframes.length, 0);
  assert.deepEqual(clip.channelTracks, []);

  // Evaluating at 0ms, 10ms, and 300ms must ALL show live white Artboard (zero black snapshot reversion!)
  for (const t of [0, 10, 300]) {
    const evaluated = evaluateMotionClipAtTime(store.nodes, artboardId, clip, 'forward', t);
    const ab = evaluated[artboardId]!;
    const fill = ab.type !== 'text' && ab.fills[0]?.type === 'solid' ? ab.fills[0].color : null;
    assert.equal(fill, '#FFFFFF', `Artboard at ${t}ms must stay #FFFFFF`);
  }

  // Persistence round-trip preserves empty pure channel-mode clip without throwing or losing duration
  const saved = saveDocument(store.document);
  const loaded = loadDocument(saved);
  const loadedClip = getMotionClip(loaded.nodes[artboardId]!.motion!);
  assert.equal(loadedClip.keyframes.length, 0);
  assert.deepEqual(loadedClip.channelTracks, []);
  assert.equal(loadedClip.durationMs, 300);
});

test('Channel track helpers: shiftMotionChannelTrack (clamped >= 0ms), removeMotionChannelTrack, and clearNodeMotionChannels with Undo/Redo', () => {
  const { store, artboardId } = buildToggleScene();
  store.createChannelMotionTimeline(artboardId);
  const clip = getMotionClip(store.nodes[artboardId]!.motion!);

  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 100, value: 20, seedBaseValue: 6 },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 300, value: 66, seedBaseValue: 6 },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'opacity', timeMs: 300, value: 0.4, seedBaseValue: 1 },
    clip.id,
  );

  let updatedClip = getMotionClip(store.nodes[artboardId]!.motion!);
  assert.equal(updatedClip.channelTracks?.length, 2);
  const xTrack = updatedClip.channelTracks!.find((t) => t.channel === 'x')!;
  const baseTimes: Record<string, number> = {};
  for (const kf of xTrack.keyframes) baseTimes[kf.id] = kf.timeMs;

  // Shift entire X track +60ms
  store.shiftMotionChannelTrack(artboardId, xTrack.id, baseTimes, 60, clip.id);
  updatedClip = getMotionClip(store.nodes[artboardId]!.motion!);
  const shiftedX = updatedClip.channelTracks!.find((t) => t.id === xTrack.id)!;
  assert.deepEqual(
    shiftedX.keyframes.map((k) => k.timeMs),
    [60, 160, 360],
  );

  // Negative shift clamps cleanly so earliest keyframe never goes below 0ms
  store.shiftMotionChannelTrack(artboardId, xTrack.id, baseTimes, -200, clip.id);
  updatedClip = getMotionClip(store.nodes[artboardId]!.motion!);
  const clampedX = updatedClip.channelTracks!.find((t) => t.id === xTrack.id)!;
  assert.equal(clampedX.keyframes[0]!.timeMs, 0);

  // Remove single channel track + undo restores it
  store.removeMotionChannelTrack(artboardId, xTrack.id, clip.id);
  assert.equal(getMotionClip(store.nodes[artboardId]!.motion!).channelTracks?.length, 1);
  store.undo();
  assert.equal(getMotionClip(store.nodes[artboardId]!.motion!).channelTracks?.length, 2);

  // Clear all channels on 'knob' + undo/redo
  store.clearNodeMotionChannels(artboardId, 'knob', clip.id);
  assert.equal(getMotionClip(store.nodes[artboardId]!.motion!).channelTracks?.length, 0);
  store.undo();
  assert.equal(getMotionClip(store.nodes[artboardId]!.motion!).channelTracks?.length, 2);
  store.redo();
  assert.equal(getMotionClip(store.nodes[artboardId]!.motion!).channelTracks?.length, 0);
});

test('App-wide Undo/Redo Coalescing: continuous Opacity drag (100% -> 0%) undoes in 1 single step & seal separates drags', () => {
  const { store } = buildToggleScene();
  const baseDepth = store.getHistory().depth;
  assert.equal(store.require('knob').opacity, 1);

  // Drag 1: simulate 50 continuous slider ticks from 1.0 down to 0.0
  for (let i = 49; i >= 0; i -= 1) {
    store.update('knob', { opacity: i / 50 }, 'Edit property');
  }
  assert.equal(store.require('knob').opacity, 0);
  // Must collapse into ONE single history entry!
  assert.equal(store.getHistory().depth, baseDepth + 1);

  // Single Ctrl+Z snaps directly back from 0% -> 100%
  assert.equal(store.undo(), true);
  assert.equal(store.require('knob').opacity, 1);
  // Single Redo jumps directly back to 0%
  assert.equal(store.redo(), true);
  assert.equal(store.require('knob').opacity, 0);

  // Separate Drag 2 after pointerup seal must create a distinct second Undo step
  store.sealHistoryCoalesce();
  for (let i = 1; i <= 25; i += 1) {
    store.update('knob', { opacity: i / 50 }, 'Edit property');
  }
  assert.equal(store.require('knob').opacity, 0.5);
  assert.equal(store.getHistory().depth, baseDepth + 2);

  assert.equal(store.undo(), true);
  assert.equal(store.require('knob').opacity, 0);
  assert.equal(store.undo(), true);
  assert.equal(store.require('knob').opacity, 1);
});

test('EcoMotion Undo Coalescing: scrubbing animated channel & applying multi-channel preset each undo in 1 step', () => {
  const { store, artboardId } = buildToggleScene();
  store.createChannelMotionTimeline(artboardId);
  const clip = getMotionClip(store.nodes[artboardId]!.motion!);
  store.sealHistoryCoalesce();

  const beforePresetDepth = store.getHistory().depth;
  // Multi-channel preset inside one atomic transaction
  store.transact('Apply Motion Preset', () => {
    store.upsertMotionChannelKeyframe(
      artboardId,
      { targetNodeId: 'knob', channel: 'y', timeMs: 0, value: 46, seedBaseValue: 6 },
      clip.id,
    );
    store.upsertMotionChannelKeyframe(
      artboardId,
      { targetNodeId: 'knob', channel: 'y', timeMs: 300, value: 6, seedBaseValue: 6 },
      clip.id,
    );
    store.upsertMotionChannelKeyframe(
      artboardId,
      { targetNodeId: 'knob', channel: 'opacity', timeMs: 0, value: 0, seedBaseValue: 1 },
      clip.id,
    );
    store.upsertMotionChannelKeyframe(
      artboardId,
      { targetNodeId: 'knob', channel: 'opacity', timeMs: 300, value: 1, seedBaseValue: 1 },
      clip.id,
    );
  });
  assert.equal(store.getHistory().depth, beforePresetDepth + 1);
  assert.equal(getMotionClip(store.nodes[artboardId]!.motion!).channelTracks?.length, 2);

  // Continuous scrubbing of the opacity keyframe at 300ms (20 ticks) coalesces into 1 single step
  store.sealHistoryCoalesce();
  for (let step = 1; step <= 20; step += 1) {
    store.upsertMotionChannelKeyframe(
      artboardId,
      { targetNodeId: 'knob', channel: 'opacity', timeMs: 300, value: 1 - step * 0.03, seedBaseValue: 1 },
      clip.id,
    );
  }
  assert.equal(store.getHistory().depth, beforePresetDepth + 2);

  // Undo #1 reverts the entire scrub back to 1.0
  assert.equal(store.undo(), true);
  const afterScrubUndo = evaluateMotionClipAtTime(
    store.nodes,
    artboardId,
    getMotionClip(store.nodes[artboardId]!.motion!),
    'forward',
    300,
  );
  assert.equal(afterScrubUndo['knob']!.opacity, 1);

  // Undo #2 reverts the entire multi-channel preset in 1 single step!
  assert.equal(store.undo(), true);
  assert.equal(getMotionClip(store.nodes[artboardId]!.motion!).channelTracks?.length ?? 0, 0);
});

test('EcoMotion Fill Color Keyframes: black at 0ms to white at 300ms interpolates cleanly on artboard & child', () => {
  const { store, artboardId } = buildToggleScene();
  store.createChannelMotionTimeline(artboardId);
  const clip = getMotionClip(store.nodes[artboardId]!.motion!);

  // Keyframe both the artboard itself and a nested shape child from #000000 -> #ffffff
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: artboardId, channel: 'fill', timeMs: 0, value: '#000000', seedBaseValue: '#ffffff' },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: artboardId, channel: 'fill', timeMs: 300, value: '#ffffff', easing: 'linear' },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'fill', timeMs: 0, value: '#000000', seedBaseValue: '#ffffff' },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'fill', timeMs: 300, value: '#ffffff', easing: 'linear' },
    clip.id,
  );

  const liveClip = getMotionClip(store.nodes[artboardId]!.motion!);
  const at0 = evaluateMotionClipAtTime(store.nodes, artboardId, liveClip, 'forward', 0);
  const at150 = evaluateMotionClipAtTime(store.nodes, artboardId, liveClip, 'forward', 150);
  const at300 = evaluateMotionClipAtTime(store.nodes, artboardId, liveClip, 'forward', 300);

  const fillOf = (nodes: typeof store.nodes, id: string) => {
    const f = nodes[id]?.fills[0];
    return f?.type === 'solid' ? f.color.toLowerCase() : null;
  };

  assert.equal(fillOf(at0, artboardId), '#000000');
  assert.equal(fillOf(at150, artboardId), '#808080');
  assert.equal(fillOf(at300, artboardId), '#ffffff');

  assert.equal(fillOf(at0, 'knob'), '#000000');
  assert.equal(fillOf(at150, 'knob'), '#808080');
  assert.equal(fillOf(at300, 'knob'), '#ffffff');
});

test('EcoMotion Animated PathNode preserves non-enumerable points/closed mirrors for Node Edit', async () => {
  const { pathHandlePositions } = await import('../input/path');
  const { store, artboardId } = buildToggleScene();

  // Convert the knob into a PathNode (same as pressing Enter on an Ellipse/Rect)
  const contours = [
    {
      closed: true,
      points: [
        { x: 14, y: 0 },
        { x: 28, y: 14 },
        { x: 14, y: 28 },
        { x: 0, y: 14 },
      ],
    },
  ];
  store.convertToPath('knob', contours, { shapeKind: 'ellipse' });
  store.createChannelMotionTimeline(artboardId);
  const clip = getMotionClip(store.nodes[artboardId]!.motion!);

  // Animate X, Y, opacity, and fill on the PathNode
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 0, value: 10 },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 300, value: 90, easing: 'linear' },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'fill', timeMs: 0, value: '#000000' },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'fill', timeMs: 300, value: '#ffffff', easing: 'linear' },
    clip.id,
  );

  const liveClip = getMotionClip(store.nodes[artboardId]!.motion!);
  const evaluated = evaluateMotionClipAtTime(store.nodes, artboardId, liveClip, 'forward', 150);
  const animatedPath = evaluated['knob'];
  assert.ok(animatedPath !== undefined && animatedPath.type === 'path');
  assert.ok(Array.isArray(animatedPath.points) && animatedPath.points.length >= 4);
  assert.equal(animatedPath.closed, true);

  // Entering Node Edit calls pathHandlePositions(evaluated, id) — must NOT throw!
  const handles = pathHandlePositions(evaluated, 'knob');
  assert.ok(handles.length >= 4);
});

test('Middle-keyframe morph (circle -> droplet -> circle): Auto-Key seeds return anchor at existing end time', () => {
  const { store, artboardId } = buildToggleScene();
  const circleContours = [
    {
      closed: true,
      points: [
        { x: 14, y: 0 },
        { x: 28, y: 14 },
        { x: 14, y: 28 },
        { x: 0, y: 14 },
      ],
    },
  ];
  const dropletContours = [
    {
      closed: true,
      points: [
        { x: 14, y: 0 },
        { x: 42, y: 14 },
        { x: 14, y: 28 },
        { x: 0, y: 14 },
      ],
    },
  ];
  store.convertToPath('knob', circleContours, { shapeKind: 'ellipse' });
  store.createChannelMotionTimeline(artboardId);
  const clip = getMotionClip(store.nodes[artboardId]!.motion!);

  // 1) User moves knob from X=6 (0ms) to X=90 (300ms)
  store.recordAutoKeyChannelDiffs(
    artboardId,
    [{ nodeId: 'knob', channel: 'x', beforeValue: 6, afterValue: 90 }],
    300,
    clip.id,
  );

  // 2) User scrubs to 220ms and stretches the knob into a droplet (path + width change)
  store.recordAutoKeyChannelDiffs(
    artboardId,
    [
      { nodeId: 'knob', channel: 'path', beforeValue: circleContours, afterValue: dropletContours },
      { nodeId: 'knob', channel: 'width', beforeValue: 28, afterValue: 42 },
    ],
    220,
    clip.id,
  );

  const liveClip = getMotionClip(store.nodes[artboardId]!.motion!);
  const pathTrack = liveClip.channelTracks?.find((t) => t.nodeId === 'knob' && t.channel === 'path');
  assert.ok(pathTrack !== undefined);
  assert.deepEqual(
    pathTrack.keyframes.map((k) => k.timeMs),
    [0, 220, 300],
  );

  const at0 = evaluateMotionClipAtTime(store.nodes, artboardId, liveClip, 'forward', 0)['knob']!;
  const at220 = evaluateMotionClipAtTime(store.nodes, artboardId, liveClip, 'forward', 220)['knob']!;
  const at300 = evaluateMotionClipAtTime(store.nodes, artboardId, liveClip, 'forward', 300)['knob']!;

  assert.equal(at0.size.width, 28);
  assert.equal(at220.size.width, 42);
  assert.equal(at300.size.width, 28);
  assert.equal(at0.type === 'path' ? at0.contours[0]?.points[1]?.x : -1, 28);
  assert.equal(at220.type === 'path' ? at220.contours[0]?.points[1]?.x : -1, 42);
  assert.equal(at300.type === 'path' ? at300.contours[0]?.points[1]?.x : -1, 28);
});

test('Multi-select keyframes: batch shift & batch delete operate atomically with single Undo step', () => {
  const { store, artboardId } = buildToggleScene();
  store.createChannelMotionTimeline(artboardId);
  const clip = getMotionClip(store.nodes[artboardId]!.motion!);

  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 0, value: 6 },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 200, value: 80 },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'opacity', timeMs: 0, value: 1 },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'opacity', timeMs: 200, value: 0.4 },
    clip.id,
  );
  store.sealHistoryCoalesce();

  const tracks = getMotionClip(store.nodes[artboardId]!.motion!).channelTracks ?? [];
  const xTrack = tracks.find((t) => t.channel === 'x')!;
  const opTrack = tracks.find((t) => t.channel === 'opacity')!;
  const xEnd = xTrack.keyframes.find((k) => k.timeMs === 200)!;
  const opEnd = opTrack.keyframes.find((k) => k.timeMs === 200)!;

  // Shift both 200ms keyframes together by +80ms -> both land at 280ms
  const baseTimes = {
    [`${xTrack.id}::${xEnd.id}`]: 200,
    [`${opTrack.id}::${opEnd.id}`]: 200,
  };
  const depthBeforeShift = store.getHistory().depth;
  store.shiftMotionChannelKeyframes(artboardId, baseTimes, 40, clip.id);
  store.shiftMotionChannelKeyframes(artboardId, baseTimes, 80, clip.id);
  store.sealHistoryCoalesce();
  assert.equal(store.getHistory().depth, depthBeforeShift + 1);

  const afterShift = getMotionClip(store.nodes[artboardId]!.motion!).channelTracks ?? [];
  assert.deepEqual(
    afterShift.find((t) => t.id === xTrack.id)!.keyframes.map((k) => k.timeMs),
    [0, 280],
  );
  assert.deepEqual(
    afterShift.find((t) => t.id === opTrack.id)!.keyframes.map((k) => k.timeMs),
    [0, 280],
  );

  // Delete both selected keyframes in 1 atomic Undo step
  const depthBeforeDel = store.getHistory().depth;
  store.removeMotionChannelKeyframes(
    artboardId,
    [
      { trackId: xTrack.id, keyframeId: xEnd.id },
      { trackId: opTrack.id, keyframeId: opEnd.id },
    ],
    clip.id,
  );
  assert.equal(store.getHistory().depth, depthBeforeDel + 1);
  const afterDel = getMotionClip(store.nodes[artboardId]!.motion!).channelTracks ?? [];
  assert.equal(afterDel.find((t) => t.id === xTrack.id)!.keyframes.length, 1);
  assert.equal(afterDel.find((t) => t.id === opTrack.id)!.keyframes.length, 1);

  // Single Undo restores both deleted keyframes at 280ms
  assert.equal(store.undo(), true);
  const afterUndo = getMotionClip(store.nodes[artboardId]!.motion!).channelTracks ?? [];
  assert.deepEqual(
    afterUndo.find((t) => t.id === xTrack.id)!.keyframes.map((k) => k.timeMs),
    [0, 280],
  );
  assert.deepEqual(
    afterUndo.find((t) => t.id === opTrack.id)!.keyframes.map((k) => k.timeMs),
    [0, 280],
  );
});

test('ID reservation after project load prevents duplicate motion clip/track/keyframe IDs', () => {
  const { store, artboardId } = buildToggleScene();
  store.createChannelMotionTimeline(artboardId);
  const c1 = getMotionClip(store.nodes[artboardId]!.motion!);
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 300, value: 80, seedBaseValue: 6 },
    c1.id,
  );
  // Create a clip with a high numeric ID to simulate a loaded project with existing clip IDs
  const c2 = store.addMotionClip(artboardId, { name: 'Hover Glow', trigger: 'hover' });
  const saved = saveDocument(store.document);

  // Load into a brand-new DocumentStore (fresh idCounter) and add new clips
  const reloadedDoc = loadDocument(saved);
  const store2 = new DocumentStore({ document: reloadedDoc });
  const c3 = store2.addMotionClip(artboardId, { name: 'Press Feedback', trigger: 'press' });
  const c4 = store2.addMotionClip(artboardId, { name: 'Auto Loop', trigger: 'auto' });

  const allClipIds = getMotionClips(store2.nodes[artboardId]!.motion!).map((c) => c.id);
  assert.equal(new Set(allClipIds).size, allClipIds.length, 'Every clip ID must be unique');
  assert.notEqual(c3.id, c1.id);
  assert.notEqual(c3.id, c2.id);
  assert.notEqual(c4.id, c3.id);
});

test('Composition-level Hover & Press clips hit-test target child layers and never leave elements stuck at opacity 0', () => {
  const { store, artboardId } = buildToggleScene();
  store.createChannelMotionTimeline(artboardId);
  const clickClip = getMotionClip(store.nodes[artboardId]!.motion!);
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'toggle', channel: 'rotation', timeMs: 300, value: 15, seedBaseValue: 0 },
    clickClip.id,
  );

  // Hover clip targeting ONLY 'knob' (knob world bounds inside toggle at x=100+6..154, y=100+6..154)
  const hoverClip = store.addMotionClip(artboardId, {
    name: 'Knob Hover',
    trigger: 'hover',
    mode: 'toggle',
  });
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'opacity', timeMs: 0, value: 1 },
    hoverClip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'opacity', timeMs: 200, value: 0.65 },
    hoverClip.id,
  );

  // Press clip targeting ONLY 'knob' (even if someone manually keys opacity: 0 at 0ms, idle rest must NOT hide knob!)
  const pressClip = store.addMotionClip(artboardId, {
    name: 'Knob Press',
    trigger: 'press',
    mode: 'toggle',
  });
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'opacity', timeMs: 0, value: 0 },
    pressClip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'opacity', timeMs: 180, value: 1 },
    pressClip.id,
  );

  // 1) Hit-testing on empty artboard background (x=900, y=500) must NOT match knob's hover/press clip
  assert.equal(resolveMotionHitTarget(store.nodes, artboardId, { x: 900, y: 500 }, 'hover'), null);
  assert.equal(resolveMotionHitTarget(store.nodes, artboardId, { x: 900, y: 500 }, 'press'), null);

  // 2) Hit-testing directly on knob center (x=130, y=130) MUST match hoverClip & pressClip!
  const hoverHit = resolveMotionHitTarget(store.nodes, artboardId, { x: 130, y: 130 }, 'hover');
  assert.ok(hoverHit !== null);
  assert.equal(hoverHit.nodeId, artboardId);
  assert.equal(hoverHit.clipId, hoverClip.id);
  assert.equal(hoverHit.hitLayerId, 'knob');

  const pressHit = resolveMotionHitTarget(store.nodes, artboardId, { x: 130, y: 130 }, 'press');
  assert.ok(pressHit !== null);
  assert.equal(pressHit.clipId, pressClip.id);

  // 3) Hotspots must tightly wrap target layers (not the entire 1440x1600 artboard)
  const hotspots = collectMotionHotspots(store.nodes, artboardId);
  assert.ok(hotspots.length >= 1);
  assert.ok(hotspots.every((h) => h.rect.width < 1440));

  // 4) Idle state before press & after press release must keep knob visible (Design opacity = 1, NOT 0!)
  const timeline = store.nodes[artboardId]!.motion!;
  let runtimes = createInitialMotionRuntimes(store.nodes, artboardId, 0);
  const initialComposed = composeFrameWithMotion(store.nodes, artboardId, runtimes);
  assert.equal(initialComposed['knob']!.opacity, 1);

  const onDown = triggerMotionRuntime(
    timeline,
    runtimes[artboardId],
    artboardId,
    'press-down',
    0,
    pressClip.id,
  );
  assert.ok(onDown !== null);
  runtimes = { ...runtimes, [artboardId]: onDown };
  runtimes = advanceMotionRuntimes(store.nodes, runtimes, 90).runtimes;
  runtimes = advanceMotionRuntimes(store.nodes, runtimes, 180).runtimes;

  // Release press -> plays back to 0ms and settles idle -> knob MUST return to Design rest opacity 1!
  const onUp = triggerMotionRuntime(
    timeline,
    runtimes[artboardId],
    artboardId,
    'press-up',
    180,
    pressClip.id,
  );
  assert.ok(onUp !== null);
  runtimes = { ...runtimes, [artboardId]: onUp };
  runtimes = advanceMotionRuntimes(store.nodes, runtimes, 270).runtimes;
  runtimes = advanceMotionRuntimes(store.nodes, runtimes, 370).runtimes;
  const afterRelease = composeFrameWithMotion(store.nodes, artboardId, runtimes);
  assert.equal(afterRelease['knob']!.opacity, 1);
});

test('Duration rescale keeps preset keyframes synchronized & smart clip naming updates auto defaults only', () => {
  const { store, artboardId } = buildToggleScene();
  store.createChannelMotionTimeline(artboardId);
  const clip = getMotionClip(store.nodes[artboardId]!.motion!);
  assert.equal(clip.name, 'Click Motion');

  // Spin 360° over 300ms
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'rotation', timeMs: 0, value: 0 },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'rotation', timeMs: 300, value: 360 },
    clip.id,
  );

  // Stretch clip duration from 300ms -> 1000ms -> end keyframe rescales to 1000ms!
  store.updateMotionSettings(artboardId, { durationMs: 1000 }, clip.id);
  let live = getMotionClip(store.nodes[artboardId]!.motion!);
  assert.equal(clipDurationMs(live, 'forward'), 1000);
  assert.deepEqual(
    live.channelTracks![0]!.keyframes.map((k) => k.timeMs),
    [0, 1000],
  );

  // Shrink clip duration from 1000ms -> 600ms -> duration badge & end keyframe sync to 600ms!
  store.updateMotionSettings(artboardId, { durationMs: 600 }, clip.id);
  live = getMotionClip(store.nodes[artboardId]!.motion!);
  assert.equal(clipDurationMs(live, 'forward'), 600);
  assert.deepEqual(
    live.channelTracks![0]!.keyframes.map((k) => k.timeMs),
    [0, 600],
  );

  // Smart default name sync: Click Motion -> Auto Loop -> Auto Once -> custom name preserved
  store.updateMotionSettings(artboardId, { trigger: 'auto', mode: 'loop' }, clip.id);
  assert.equal(getMotionClip(store.nodes[artboardId]!.motion!).name, 'Auto Loop');
  store.updateMotionSettings(artboardId, { mode: 'once' }, clip.id);
  assert.equal(getMotionClip(store.nodes[artboardId]!.motion!).name, 'Auto Once');

  // Custom rename is never overwritten on subsequent trigger/mode switches
  store.updateMotionSettings(artboardId, { name: 'Vinyl Spin' }, clip.id);
  store.updateMotionSettings(artboardId, { trigger: 'hover', mode: 'toggle' }, clip.id);
  assert.equal(getMotionClip(store.nodes[artboardId]!.motion!).name, 'Vinyl Spin');
});

test('CSS Export preserves true Spring physics via CSS linear() timing function', () => {
  const { store } = buildToggleScene();
  store.createChannelMotionTimeline('toggle');
  const clip = getMotionClip(store.nodes['toggle']!.motion!);
  store.upsertMotionChannelKeyframe(
    'toggle',
    {
      targetNodeId: 'knob',
      channel: 'x',
      timeMs: 0,
      value: 6,
    },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    'toggle',
    {
      targetNodeId: 'knob',
      channel: 'x',
      timeMs: 420,
      value: 66,
      easing: 'spring',
      spring: { stiffness: 320, damping: 14, mass: 1 },
    },
    clip.id,
  );

  const css = exportMotionToCssKeyframes(
    store.nodes,
    'toggle',
    getMotionClip(store.nodes['toggle']!.motion!),
  );
  assert.ok(css.includes('420ms linear(0,'), 'Spring must export CSS linear(...) in animation rule');
  const match = css.match(/linear\(([^)]+)\)/);
  assert.ok(match !== null, 'linear(...) timing function must be present');
  const samples = match[1]!.split(',').map((s) => Number(s.trim()));
  assert.ok(samples.length >= 20, 'linear(...) should contain >= 20 sampled physics points');
  assert.ok(Math.max(...samples) > 1.05, 'Underdamped spring must preserve overshoot > 1.05 in CSS');
});

test('Play All composition evaluation layers multiple clips & Ret mirror creates reversed return tracks', () => {
  const { store, artboardId } = buildToggleScene();
  store.createChannelMotionTimeline(artboardId);
  const c1 = getMotionClip(store.nodes[artboardId]!.motion!);
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 0, value: 6 },
    c1.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 300, value: 66, easing: 'linear' },
    c1.id,
  );

  const c2 = store.addMotionClip(artboardId, { name: 'Toggle Fade', trigger: 'auto', mode: 'loop' });
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'toggle', channel: 'opacity', timeMs: 0, value: 1 },
    c2.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'toggle', channel: 'opacity', timeMs: 300, value: 0.5, easing: 'linear' },
    c2.id,
  );

  const timeline = store.nodes[artboardId]!.motion!;
  const allAtMid = evaluateMotionCompositionAtTime(store.nodes, artboardId, timeline, 150, 'forward');
  assert.equal(Math.round(allAtMid['knob']!.position.x), 36);
  assert.ok(Math.abs(allAtMid['toggle']!.opacity - 0.75) < 0.01);

  // Mirror Forward -> Return track (reversed values: 66 at 0ms -> 6 at 300ms)
  store.mirrorForwardToReverseMotionTrack(artboardId, c1.id);
  const mirrored = getMotionClip(store.nodes[artboardId]!.motion!, c1.id);
  assert.equal(mirrored.reverseChannelTracks?.length, 1);
  const revKfs = mirrored.reverseChannelTracks![0]!.keyframes;
  assert.deepEqual(
    revKfs.map((k) => [k.timeMs, k.value]),
    [
      [0, 66],
      [300, 6],
    ],
  );
});

test('v66.2 Additive Hover/Press overlay preserves active Click toggle position instead of snapping back', () => {
  const { store, artboardId } = buildToggleScene();
  store.createChannelMotionTimeline(artboardId);
  const clickClip = getMotionClip(store.nodes[artboardId]!.motion!);

  // Click clip slides knob from x=6 -> x=66
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 0, value: 6 },
    clickClip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 300, value: 66, easing: 'linear' },
    clickClip.id,
  );

  // Hover clip applies Pop Scale around Design coordinates (x: 6 -> 4, width: 48 -> 52)
  const hoverClip = store.addMotionClip(artboardId, {
    name: 'Knob Hover',
    trigger: 'hover',
    mode: 'toggle',
  });
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 0, value: 6 },
    hoverClip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 200, value: 4, easing: 'linear' },
    hoverClip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'width', timeMs: 0, value: 48 },
    hoverClip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'width', timeMs: 200, value: 52, easing: 'linear' },
    hoverClip.id,
  );

  const timeline = store.nodes[artboardId]!.motion!;
  let runtimes = createInitialMotionRuntimes(store.nodes, artboardId, 0);

  // 1) Click toggle -> completes at x = 66 (advance in realistic frame steps)
  const afterClick = triggerMotionRuntime(timeline, runtimes[artboardId], artboardId, 'click', 0, clickClip.id);
  assert.ok(afterClick !== null);
  runtimes = { ...runtimes, [artboardId]: afterClick };
  for (const t of [100, 200, 300, 320]) {
    runtimes = advanceMotionRuntimes(store.nodes, runtimes, t).runtimes;
  }

  const toggledOnly = composeFrameWithMotion(store.nodes, artboardId, runtimes);
  assert.equal(Math.round(toggledOnly['knob']!.position.x), 66);

  // 2) Hover over the toggled knob -> knob must scale in place (x = 66 + (4 - 6) = 64, width = 52), NOT snap to x = 4!
  const afterHover = triggerMotionRuntime(
    timeline,
    runtimes[artboardId],
    artboardId,
    'hover-enter',
    320,
    hoverClip.id,
  );
  assert.ok(afterHover !== null);
  runtimes = { ...runtimes, [artboardId]: afterHover };
  for (const t of [400, 480, 540]) {
    runtimes = advanceMotionRuntimes(store.nodes, runtimes, t).runtimes;
  }

  const composed = composeFrameWithMotion(store.nodes, artboardId, runtimes);
  assert.equal(Math.round(composed['knob']!.position.x), 64);
  assert.equal(Math.round(composed['knob']!.size.width), 52);
});

test('v66.2 B3/B4/B5/B8: independent shorter Return duration, no 0ms return seed, uppercase hex, explicit getOwnClipChannelTracks', () => {
  const { store, artboardId } = buildToggleScene();
  store.createChannelMotionTimeline(artboardId);
  const clip = getMotionClip(store.nodes[artboardId]!.motion!);

  // Forward duration 500ms on X
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 0, value: 6 },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 500, value: 66 },
    clip.id,
  );

  // B4: Keying a new channel (opacity) at 0ms must NOT seed a trailing return keyframe at 500ms
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'opacity', timeMs: 0, value: 1 },
    clip.id,
  );
  let live = getMotionClip(store.nodes[artboardId]!.motion!, clip.id);
  const opTrack = live.channelTracks!.find((t) => t.channel === 'opacity')!;
  assert.deepEqual(
    opTrack.keyframes.map((k) => k.timeMs),
    [0],
  );

  // B8: Before creating a reverse track, getOwnClipChannelTracks returns undefined while forward returns tracks
  assert.equal(getOwnClipChannelTracks(live, 'reverse'), undefined);
  assert.equal(getOwnClipChannelTracks(live, 'forward')?.length, 2);

  // B3: Independent shorter Return track (300ms vs Forward 500ms)
  store.createReverseMotionTrack(artboardId, clip.id);
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 0, value: 66 },
    clip.id,
    'reverse',
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 300, value: 6 },
    clip.id,
    'reverse',
  );
  live = getMotionClip(store.nodes[artboardId]!.motion!, clip.id);
  assert.equal(clipDurationMs(live, 'forward'), 500);
  assert.equal(clipDurationMs(live, 'reverse'), 300);
  assert.equal(getOwnClipChannelTracks(live, 'reverse')?.length, 1);

  // B5: lerpColorString outputs uppercase #RRGGBB
  assert.equal(lerpColorString('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(lerpColorString('#00ff00', '#0000ff', 0), '#00FF00');
  assert.equal(lerpColorString('#00ff00', '#0000ff', 1), '#0000FF');
});

test('v66.2 GradientPaint fill keyframing interpolates smoothly, persists across save/load, and exports CSS linear-gradient + per-segment timing', () => {
  const { store, artboardId } = buildToggleScene();
  store.createChannelMotionTimeline(artboardId);
  const clip = getMotionClip(store.nodes[artboardId]!.motion!);

  const gradA = {
    type: 'gradient' as const,
    opacity: 1,
    gradient: { type: 'linear' as const, start: { x: 0, y: 0 }, end: { x: 1, y: 1 } },
    stops: [
      { position: 0, color: '#000000', alpha: 1 },
      { position: 1, color: '#FFFFFF', alpha: 1 },
    ],
  };
  const gradB = {
    type: 'gradient' as const,
    opacity: 1,
    gradient: { type: 'linear' as const, start: { x: 1, y: 0 }, end: { x: 0, y: 1 } },
    stops: [
      { position: 0, color: '#FF0000', alpha: 1 },
      { position: 1, color: '#0000FF', alpha: 1 },
    ],
  };

  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'fill', timeMs: 0, value: gradA },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'fill', timeMs: 400, value: gradB, easing: 'linear' },
    clip.id,
  );

  // Mixed Bézier + Spring segments on X to verify per-segment CSS animation-timing-function
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 0, value: 6 },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    {
      targetNodeId: 'knob',
      channel: 'x',
      timeMs: 200,
      value: 36,
      easing: 'ease-in-out',
      bezier: [0.22, 1, 0.36, 1],
    },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    {
      targetNodeId: 'knob',
      channel: 'x',
      timeMs: 400,
      value: 66,
      easing: 'spring',
      spring: { stiffness: 300, damping: 16, mass: 1 },
    },
    clip.id,
  );

  // Save/load round-trip preserves GradientPaint keyframes
  const reloaded = loadDocument(saveDocument(store.document));
  const liveClip = getMotionClip(reloaded.nodes[artboardId]!.motion!, clip.id);

  const midNodes = evaluateMotionClipAtTime(reloaded.nodes, artboardId, liveClip, 'forward', 200);
  const midFill = midNodes['knob']!.fills[0];
  assert.ok(midFill !== undefined && midFill.type === 'gradient' && isGradientPaintValue(midFill));
  assert.equal(midFill.gradient.type, 'linear');
  assert.equal(midFill.stops[0]!.color, '#800000');
  assert.equal(midFill.stops[1]!.color, '#8080FF');

  const css = exportMotionToCssKeyframes(reloaded.nodes, artboardId, liveClip);
  assert.ok(css.includes('background-image: linear-gradient('), 'CSS export must emit linear-gradient for GradientPaint fill');
  assert.ok(
    css.includes('animation-timing-function: cubic-bezier(0.220, 1.000, 0.360, 1.000)'),
    'CSS export must emit per-segment cubic-bezier timing inside @keyframes',
  );
  assert.ok(
    css.includes('animation-timing-function: linear(0,'),
    'CSS export must emit per-segment spring linear(...) timing inside @keyframes',
  );
});

test('v66.4 Empty-shell immunity: Clear Layer Animation stops cleared clip from stealing clicks or emitting ghost hotspots', () => {
  const { store, artboardId } = buildToggleScene();
  const bg = store.add(
    createRect({
      id: 'bg-cover',
      name: 'BG Cover',
      position: { x: 0, y: 0 },
      size: { width: 1440, height: 900 },
    }),
    artboardId,
  );
  // Animate BG then clear its animation -> empty shell remains on bg-cover
  store.createChannelMotionTimeline(bg.id);
  const bgClip = getMotionClip(store.nodes[bg.id]!.motion!);
  store.upsertMotionChannelKeyframe(
    bg.id,
    { targetNodeId: bg.id, channel: 'opacity', timeMs: 0, value: 1 },
    bgClip.id,
  );
  store.upsertMotionChannelKeyframe(
    bg.id,
    { targetNodeId: bg.id, channel: 'opacity', timeMs: 300, value: 0.4 },
    bgClip.id,
  );
  assert.equal(clipHasAnimation(getMotionClip(store.nodes[bg.id]!.motion!)), true);
  assert.equal(hasInteractiveMotionTrigger(store.nodes[bg.id]!.motion!), true);
  assert.equal(resolveMotionHitTarget(store.nodes, artboardId, { x: 100, y: 100 })?.nodeId, bg.id);

  // Clear layer animation -> empty shell must be completely inert!
  store.clearNodeMotionChannels(bg.id, bg.id, bgClip.id);
  assert.equal(clipHasAnimation(getMotionClip(store.nodes[bg.id]!.motion!)), false);
  assert.equal(hasInteractiveMotionTrigger(store.nodes[bg.id]!.motion!), false);
  assert.equal(resolveMotionHitTarget(store.nodes, artboardId, { x: 100, y: 100 }), null);
  assert.equal(collectMotionHotspots(store.nodes, artboardId).length, 0);

  // Now animate the artboard itself (no animated children) -> hotspot must fall back to artboard frame
  store.createChannelMotionTimeline(artboardId);
  const boardClip = getMotionClip(store.nodes[artboardId]!.motion!);
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: artboardId, channel: 'fill', timeMs: 0, value: '#FFFFFF' },
    boardClip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: artboardId, channel: 'fill', timeMs: 300, value: '#111827' },
    boardClip.id,
  );
  const boardHotspots = collectMotionHotspots(store.nodes, artboardId);
  assert.equal(boardHotspots.length, 1);
  assert.equal(boardHotspots[0]!.nodeId, artboardId);
});

test('v66.4 Universal EcoMotion <-> Prototype bridge: play-motion in direct, multi-action, conditional, runtime, and save/load', () => {
  const { store, artboardId } = buildToggleScene();
  const triggerBtn = store.add(
    createRect({
      id: 'proto-btn',
      name: 'Trigger Button',
      position: { x: 40, y: 40 },
      size: { width: 120, height: 44 },
    }),
    artboardId,
  );

  // Animate the toggle knob in an EcoMotion clip on the artboard
  const tl = store.createChannelMotionTimeline(artboardId);
  const clip = getMotionClip(tl);
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 0, value: 6 },
    clip.id,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: 'knob', channel: 'x', timeMs: 300, value: 66 },
    clip.id,
  );

  // Add a Prototype boolean variable + multi-action batch (set-variable + play-motion + conditional play-motion)
  const varId = 'var-mode';
  const variables = {
    [varId]: { id: varId, name: 'isDark', type: 'boolean' as const, value: false },
  };

  const directPlay = createPrototypeInteraction({
    id: 'int-play',
    trigger: 'click',
    action: 'play-motion',
    targetId: artboardId,
    motionClipId: clip.id,
    motionPlayMode: 'toggle',
  });
  const condPlay = createPrototypeInteraction({
    id: 'int-cond',
    trigger: 'click',
    action: 'conditional',
    conditionVariableId: varId,
    conditionOp: 'eq',
    conditionValue: true,
    thenAction: {
      action: 'play-motion',
      targetId: artboardId,
      motionClipId: clip.id,
      motionPlayMode: 'restart',
    },
    elseAction: {
      action: 'play-motion',
      targetId: artboardId,
      motionClipId: clip.id,
      motionPlayMode: 'reverse',
    },
  });
  const setVar = createPrototypeInteraction({
    id: 'int-var',
    trigger: 'click',
    action: 'set-variable',
    variableId: varId,
    variableOp: 'set',
    variableValue: true,
  });

  store.update(triggerBtn.id, { interactions: [setVar, directPlay, condPlay] });

  // Save/load round-trip must preserve motionClipId & motionPlayMode on both direct and conditional branches
  const persisted = loadDocument(saveDocument(store.document));
  const savedInts = persisted.nodes[triggerBtn.id]?.interactions ?? [];
  assert.equal(savedInts[1]?.action, 'play-motion');
  assert.equal(savedInts[1]?.targetId, artboardId);
  assert.equal(savedInts[1]?.motionClipId, clip.id);
  assert.equal(savedInts[1]?.motionPlayMode, 'toggle');
  assert.equal(savedInts[2]?.thenAction?.action, 'play-motion');
  assert.equal(savedInts[2]?.thenAction?.motionPlayMode, 'restart');
  assert.equal(savedInts[2]?.elseAction?.motionPlayMode, 'reverse');

  // Execute batch -> set-variable updates variable first, then directPlay + condPlay (then branch!) both emit motionTriggers
  const state0 = createPrototypePlayerState(artboardId);
  const step = stepPrototypePlayerBatch(state0, [setVar, directPlay, condPlay], store.nodes, undefined, {
    variables,
  });
  assert.equal(step.nextState.variableOverrides[varId], true);
  assert.equal(step.motionTriggers?.length, 2);
  assert.deepEqual(step.motionTriggers?.[0], {
    nodeId: artboardId,
    clipId: clip.id,
    mode: 'toggle',
  });
  assert.deepEqual(step.motionTriggers?.[1], {
    nodeId: artboardId,
    clipId: clip.id,
    mode: 'restart',
  });

  // Drive EcoMotion runtime directly via triggerMotionClipByCommand (toggle -> forward -> reverse -> restart)
  const liveTl = store.nodes[artboardId]!.motion!;
  let rt = triggerMotionClipByCommand(liveTl, undefined, artboardId, clip.id, 'toggle', 100);
  assert.ok(rt !== null);
  assert.equal(rt.playing, true);
  assert.equal(rt.direction, 1);
  assert.equal(rt.toggledOn, true);
  // Advance slightly then toggle mid-flight -> reverses smoothly
  rt = triggerMotionClipByCommand(liveTl, { ...rt, currentMs: 120 }, artboardId, clip.id, 'toggle', 250);
  assert.ok(rt !== null);
  assert.equal(rt.playing, true);
  assert.equal(rt.direction, -1);
  assert.equal(rt.toggledOn, false);
  // Explicit forward plays forward
  rt = triggerMotionClipByCommand(liveTl, rt, artboardId, clip.id, 'forward', 300);
  assert.ok(rt !== null);
  assert.equal(rt.direction, 1);
  assert.equal(rt.toggledOn, true);
  // Explicit restart resets currentMs to 0 and plays forward
  rt = triggerMotionClipByCommand(liveTl, { ...rt, currentMs: 180 }, artboardId, clip.id, 'restart', 500);
  assert.ok(rt !== null);
  assert.equal(rt.direction, 1);
  assert.equal(rt.currentMs, 0);
  assert.equal(rt.playing, true);
});

test('v66.4 Trim Unused Channels drops flat tracks, preserves animated tracks, and restores on Undo', () => {
  const { store, artboardId } = buildToggleScene();
  store.createChannelMotionTimeline(artboardId);
  const clip = getMotionClip(store.nodes[artboardId]!.motion!);

  // X moves (6 -> 66), Y is flat (6 -> 6), rotation has single keyframe (0)
  store.upsertMotionChannelKeyframe(artboardId, { targetNodeId: 'knob', channel: 'x', timeMs: 0, value: 6 }, clip.id);
  store.upsertMotionChannelKeyframe(artboardId, { targetNodeId: 'knob', channel: 'x', timeMs: 300, value: 66 }, clip.id);
  store.upsertMotionChannelKeyframe(artboardId, { targetNodeId: 'knob', channel: 'y', timeMs: 0, value: 6 }, clip.id);
  store.upsertMotionChannelKeyframe(artboardId, { targetNodeId: 'knob', channel: 'y', timeMs: 300, value: 6 }, clip.id);
  store.upsertMotionChannelKeyframe(artboardId, { targetNodeId: 'knob', channel: 'rotation', timeMs: 0, value: 0 }, clip.id);

  const before = getMotionClip(store.nodes[artboardId]!.motion!).channelTracks ?? [];
  assert.equal(before.length, 3);
  assert.equal(trimUnusedChannelTracks(before).length, 1);

  const removed = store.trimUnusedMotionChannels(artboardId, clip.id, 'forward');
  assert.equal(removed, 2);
  const after = getMotionClip(store.nodes[artboardId]!.motion!).channelTracks ?? [];
  assert.equal(after.length, 1);
  assert.equal(after[0]!.channel, 'x');

  // Single Undo restores both removed flat tracks
  assert.equal(store.undo(), true);
  assert.equal(getMotionClip(store.nodes[artboardId]!.motion!).channelTracks?.length, 3);
});

test('Auto-Key planner records at 0ms when armed, preserves pure Design when unarmed, and detects return-to-resting on Rotate/Resize/Radius', () => {
  const baseRect = createRect({
    id: 'rect-ak',
    name: 'Card',
    position: { x: 100, y: 80 },
    size: { width: 200, height: 120 },
    rotation: 0,
    cornerRadius: 8,
  });
  const movedRect = { ...baseRect, position: { x: 160, y: 80 } };

  // 1) At 0ms with Auto-Key ON -> records keyframe at 0ms without restoring Design
  const plan0Armed = computeAutoKeyChannelPlan({
    prevNode: baseRect,
    nextNode: movedRect,
    baseLabel: 'Move',
    playheadMs: 0,
    autoKeyArmed: true,
    animatedChannels: new Set(),
  });
  assert.equal(plan0Armed.channelsToKey.length, 1);
  assert.equal(plan0Armed.channelsToKey[0]!.channel, 'x');
  assert.equal(plan0Armed.channelsToKey[0]!.afterValue, 160);
  assert.equal(plan0Armed.channelsToRestore.length, 0);

  // 2) At 0ms with Auto-Key OFF -> un-animated channel stays pure Design
  const plan0Unarmed = computeAutoKeyChannelPlan({
    prevNode: baseRect,
    nextNode: movedRect,
    baseLabel: 'Move',
    playheadMs: 0,
    autoKeyArmed: false,
    animatedChannels: new Set(),
  });
  assert.equal(plan0Unarmed.channelsToKey.length, 0);
  assert.equal(plan0Unarmed.channelsToRestore.length, 0);

  // 3) At 200ms returning rotation back to exact resting 0deg from animated 45deg
  const renderedRotated = { ...baseRect, rotation: 45 };
  const planReturnRotate = computeAutoKeyChannelPlan({
    prevNode: baseRect,
    nextNode: baseRect,
    prevRenderNode: renderedRotated,
    baseLabel: 'Rotate',
    playheadMs: 200,
    autoKeyArmed: true,
    animatedChannels: new Set(['rotation']),
  });
  assert.equal(planReturnRotate.channelsToKey.length, 1);
  assert.equal(planReturnRotate.channelsToKey[0]!.channel, 'rotation');
  assert.equal(planReturnRotate.channelsToKey[0]!.afterValue, 0);
  assert.deepEqual(planReturnRotate.channelsToRestore, ['rotation']);

  // 4) Surgical resting patch preserves untouched Y axis when only X is restored
  const movedBoth = { ...baseRect, position: { x: 240, y: 150 } };
  const partialPatch = buildRestingPatchForChannels(baseRect, movedBoth, ['x']);
  assert.deepEqual(partialPatch.position, { x: 100, y: 150 });

  // 5) TextNode fill restoration restores `color` cleanly
  const baseText = createText({
    id: 'txt-ak',
    name: 'Title',
    text: 'Hello',
    color: '#111111',
    position: { x: 20, y: 20 },
  });
  const editedText = { ...baseText, color: '#FF0000' };
  const textPatch = buildRestingPatchForChannels(baseText, editedText, ['fill']) as {
    color?: string;
  };
  assert.equal(textPatch.color, '#111111');
});

test('EcoMotion mid-motion Node Edit (right/left anchors + Bezier handles, Auto-Key ON/OFF) never snaps X to 0ms or explodes width', () => {
  const store = new DocumentStore();
  const artboard = store.add(
    createFrame({
      name: 'Toggle',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 1200, height: 800 },
    }),
    store.rootId,
  );
  const ellipse = store.add(
    createEllipse({
      name: 'Knob',
      position: { x: 566.2, y: 302.12345 },
      size: { width: 133.24567, height: 133.24567 },
    }),
    artboard.id,
  );

  // Animate Position X: 0ms = 566.2 -> 180ms = 726.2
  const timeline = store.createChannelMotionTimeline(ellipse.id);
  const clip = getMotionClip(timeline);
  store.upsertMotionChannelKeyframe(
    ellipse.id,
    {
      targetNodeId: ellipse.id,
      channel: 'x',
      timeMs: 0,
      value: 566.2,
    },
    clip.id,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    ellipse.id,
    {
      targetNodeId: ellipse.id,
      channel: 'x',
      timeMs: 180,
      value: 726.2,
    },
    clip.id,
    'forward',
  );

  // Convert to vector path (simulating pressing Enter to enter Node Edit)
  const restingEllipse = store.require(ellipse.id);
  assert.equal(restingEllipse.type, 'ellipse');
  const baseContour = bezierEllipseContour(restingEllipse);
  store.convertToPath(ellipse.id, [baseContour], { shapeKind: 'ellipse' });

  // Attach the EXACT EcoMotion Auto-Key listener logic from EditorShell
  let playheadMs = 60;
  let autoKeyArmed = true;
  let guard = false;
  let prevResting = store.nodes;

  const unsubscribe = store.subscribe((event) => {
    const nextNodes = event.document.nodes;
    const prev = prevResting;
    if (guard || event.label === 'Restore Resting Design') {
      prevResting = nextNodes;
      return;
    }
    const rootMotion = nextNodes[ellipse.id]?.motion;
    if (rootMotion === undefined) {
      prevResting = nextNodes;
      return;
    }
    const activeClip = getMotionClip(rootMotion, clip.id);
    const existingTracks = getOwnClipChannelTracks(activeClip, 'forward') ?? [];
    const animatedChannels = new Set<MotionPropertyChannel>(
      existingTracks.filter((t) => t.nodeId === ellipse.id).map((t) => t.channel),
    );
    const prevRootMotion = prev[ellipse.id]?.motion;
    const prevActiveClip =
      prevRootMotion !== undefined ? getMotionClip(prevRootMotion, clip.id) : undefined;
    const prevEvalNodes =
      playheadMs > 0 && prevActiveClip !== undefined
        ? evaluateMotionClipAtTime(prev, ellipse.id, prevActiveClip, 'forward', playheadMs)
        : prev;

    const prevNode = prev[ellipse.id];
    const nextNode = nextNodes[ellipse.id];
    if (prevNode !== undefined && nextNode !== undefined) {
      const plan = computeAutoKeyChannelPlan({
        prevNode,
        nextNode,
        prevRenderNode: prevEvalNodes[ellipse.id],
        writtenFields: event.writtenFields?.[ellipse.id],
        baseLabel: event.label,
        playheadMs,
        autoKeyArmed,
        animatedChannels,
      });
      if (plan.channelsToKey.length > 0 || plan.channelsToRestore.length > 0) {
        guard = true;
        try {
          if (plan.channelsToKey.length > 0) {
            store.recordAutoKeyChannelDiffs(
              ellipse.id,
              plan.channelsToKey,
              playheadMs,
              activeClip.id,
              'forward',
            );
          }
          if (plan.channelsToRestore.length > 0) {
            store.update(
              ellipse.id,
              buildRestingPatchForChannels(prevNode, nextNode, plan.channelsToRestore),
              'Restore Resting Design',
            );
          }
        } finally {
          guard = false;
        }
      }
    }
    prevResting = store.nodes;
  });

  const evalAt = (t: number): PathNode => {
    const activeClip = getMotionClip(store.require(ellipse.id).motion!, clip.id);
    return evaluateMotionClipAtTime(store.nodes, ellipse.id, activeClip, 'forward', t)[
      ellipse.id
    ] as PathNode;
  };

  const commitNodeEdit = (mutatePoints: (pts: readonly PathPoint[]) => readonly PathPoint[]) => {
    const liveNode = evalAt(playheadMs);
    const nextPoints = mutatePoints(liveNode.contours[0]!.points);
    const contours = [{ ...liveNode.contours[0]!, points: nextPoints }];
    const refit = refitPathBox({ ...liveNode, contours });
    if (refit !== null) {
      store.update(
        ellipse.id,
        {
          position: refit.position,
          size: refit.size,
          contours: refit.contours,
          points: refit.contours[0]!.points,
        },
        'Edit path',
      );
    } else {
      store.update(ellipse.id, { contours, points: nextPoints }, 'Edit path');
    }
  };

  const midBefore = evalAt(60);
  assert.ok(midBefore.position.x > 600, 'at 60ms knob must be mid-motion well past resting 566.2');
  const startMidX = midBefore.position.x;
  const startWidth = midBefore.size.width;
  const startHeight = midBefore.size.height;

  // 1) Drag a Bezier handle inward (refit === null) with Auto-Key ON -> Position X MUST NOT snap back!
  commitNodeEdit((pts) => {
    const copy = pts.slice();
    const rightPt = copy[1]!;
    copy[1] = {
      ...rightPt,
      handleIn: { x: rightPt.handleIn!.x - 6, y: rightPt.handleIn!.y + 4 },
    };
    return copy;
  });
  const afterHandle = evalAt(60);
  assert.ok(
    Math.abs(afterHandle.position.x - startMidX) < 1e-3,
    `Bezier handle edit must keep evaluated X=${startMidX}, got ${afterHandle.position.x}`,
  );
  assert.ok(
    Math.abs(afterHandle.size.width - startWidth) < 1e-3,
    `Bezier handle edit must not explode width, got ${afterHandle.size.width}`,
  );

  // 2) Drag RIGHT anchor outward by +15px -> ONLY width & path change; X stays pinned; Y & height NOT keyed!
  commitNodeEdit((pts) => {
    const copy = pts.slice();
    const rightIdx = copy.findIndex((p) => p.x > startWidth * 0.9);
    assert.ok(rightIdx >= 0);
    const p = copy[rightIdx]!;
    copy[rightIdx] = {
      ...p,
      x: p.x + 15,
      ...(p.handleIn ? { handleIn: { x: p.handleIn.x + 15, y: p.handleIn.y } } : {}),
      ...(p.handleOut ? { handleOut: { x: p.handleOut.x + 15, y: p.handleOut.y } } : {}),
    };
    return copy;
  });
  const afterRight = evalAt(60);
  assert.ok(
    Math.abs(afterRight.position.x - startMidX) < 1e-2,
    `Right anchor drag must keep X=${startMidX}, got ${afterRight.position.x}`,
  );
  assert.ok(
    Math.abs(afterRight.size.width - (startWidth + 15)) < 0.05,
    `Right anchor drag should widen by +15px to ~${startWidth + 15}, got ${afterRight.size.width}`,
  );
  assert.ok(
    Math.abs(afterRight.size.height - startHeight) < 1e-3,
    `Right anchor drag must not alter height, got ${afterRight.size.height}`,
  );
  const tracksAfterRight = getOwnClipChannelTracks(
    getMotionClip(store.require(ellipse.id).motion!, clip.id),
    'forward',
  )!;
  assert.equal(
    tracksAfterRight.some((t) => t.channel === 'y' || t.channel === 'height'),
    false,
    'Horizontal anchor drag must never fabricate spurious Position Y or Height tracks',
  );
  assert.equal(
    tracksAfterRight.find((t) => t.channel === 'x')!.keyframes.length,
    2,
    'Right anchor drag must not insert a redundant Position X keyframe at 60ms',
  );

  // 3) Drag LEFT anchor leftward across 2 pointermove steps (-10px then -10px) to create droplet tail
  const rightEdgeBeforeLeft = afterRight.position.x + afterRight.size.width;
  for (const stepDx of [-10, -10]) {
    commitNodeEdit((pts) => {
      const copy = pts.slice();
      const leftIdx = copy.findIndex((p) => p.x < 1);
      assert.ok(leftIdx >= 0);
      const p = copy[leftIdx]!;
      copy[leftIdx] = {
        ...p,
        x: p.x + stepDx,
        ...(p.handleIn ? { handleIn: { x: p.handleIn.x + stepDx, y: p.handleIn.y } } : {}),
        ...(p.handleOut ? { handleOut: { x: p.handleOut.x + stepDx, y: p.handleOut.y } } : {}),
      };
      return copy;
    });
  }
  const afterLeft = evalAt(60);
  assert.ok(
    Math.abs(afterLeft.position.x - (startMidX - 20)) < 0.05,
    `Left anchor drag (-20px) must shift X to ~${startMidX - 20}, got ${afterLeft.position.x}`,
  );
  assert.ok(
    Math.abs(afterLeft.position.x + afterLeft.size.width - rightEdgeBeforeLeft) < 0.05,
    'Left anchor drag must keep the right edge pinned in world space',
  );

  // 4) Scrubbing back to 0ms and 180ms preserves original resting circles cleanly
  const pose0 = evalAt(0);
  const pose180 = evalAt(180);
  assert.ok(Math.abs(pose0.position.x - 566.2) < 1e-2, `0ms X should stay 566.2, got ${pose0.position.x}`);
  assert.ok(Math.abs(pose0.size.width - startWidth) < 1e-2, `0ms width should stay circle ${startWidth}, got ${pose0.size.width}`);
  assert.ok(Math.abs(pose180.position.x - 726.2) < 1e-2, `180ms X should stay 726.2, got ${pose180.position.x}`);
  assert.ok(Math.abs(pose180.size.width - startWidth) < 1e-2, `180ms width should stay circle ${startWidth}, got ${pose180.size.width}`);

  // 5) Single-node Rotate at 60ms (only writes `rotation`) must NOT snap animated X back to 0ms
  store.setRotation(ellipse.id, 0.25, 'Rotate');
  const afterRotate = evalAt(60);
  assert.ok(
    Math.abs(afterRotate.position.x - afterLeft.position.x) < 1e-2,
    `Single-node Rotate must not snap X back to 0ms: expected ${afterLeft.position.x}, got ${afterRotate.position.x}`,
  );
  assert.ok(Math.abs(afterRotate.rotation - 0.25) < 1e-3);

  // 6) With Auto-Key OFF, editing a Bezier handle at 60ms keeps Position X pinned & resting X untouched
  autoKeyArmed = false;
  commitNodeEdit((pts) => {
    const copy = pts.slice();
    const p0 = copy[0]!;
    copy[0] = {
      ...p0,
      handleOut: { x: p0.handleOut!.x + 4, y: p0.handleOut!.y + 3 },
    };
    return copy;
  });
  const afterUnarmedHandle = evalAt(60);
  assert.ok(
    Math.abs(afterUnarmedHandle.position.x - afterLeft.position.x) < 1e-2,
    'Auto-Key OFF handle edit must not snap X',
  );
  assert.ok(
    Math.abs(store.require(ellipse.id).position.x - 566.2) < 1e-2,
    'Resting Design X must stay 566.2',
  );

  unsubscribe();
});

test('Phase 2: layerBlur and backgroundBlur channels interpolate, persist, and export to CSS filters', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'Blur Stage',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
    }),
    store.rootId,
  );
  const card = store.add(
    createRect({
      name: 'Glass Card',
      position: { x: 40, y: 40 },
      size: { width: 200, height: 120 },
      cornerRadius: 16,
    }),
    board.id,
  );
  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;

  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: card.id, channel: 'layerBlur', timeMs: 0, value: 0, easing: 'linear' },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: card.id, channel: 'layerBlur', timeMs: 400, value: 16, easing: 'linear' },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: card.id, channel: 'backgroundBlur', timeMs: 0, value: 4, easing: 'linear' },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: card.id, channel: 'backgroundBlur', timeMs: 400, value: 24, easing: 'linear' },
    clipId,
    'forward',
  );

  const clip = getMotionClip(store.require(board.id).motion!, clipId);
  const midNodes = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', 200);
  const midCard = midNodes[card.id]!;
  assert.equal(midCard.effects?.layerBlur?.visible, true);
  assert.ok(Math.abs((midCard.effects?.layerBlur?.radius ?? 0) - 8) < 1e-3);
  assert.equal(midCard.effects?.backgroundBlur?.visible, true);
  assert.ok(Math.abs((midCard.effects?.backgroundBlur?.radius ?? 0) - 14) < 1e-3);

  // CSS export emits filter: blur(...) and backdrop-filter: blur(...)
  const css = exportMotionToCssKeyframes(store.nodes, board.id, clip);
  assert.ok(css.includes('filter: blur(16px);'), `Expected layerBlur CSS filter, got:\n${css}`);
  assert.ok(
    css.includes('backdrop-filter: blur(24px);'),
    `Expected backgroundBlur CSS backdrop-filter, got:\n${css}`,
  );

  // Save/load persistence round-trip preserves both channels
  const serialized = saveDocument(store.document);
  const reloaded = loadDocument(serialized);
  const reloadedClip = getMotionClip(reloaded.nodes[board.id]!.motion!, clipId);
  assert.equal(reloadedClip.channelTracks?.length, 2);
});

test('Phase 2: MotionClip.hitTargetNodeId overrides hit-testing & hotspots, persists, and prunes on delete', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'Toggle Stage',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 500, height: 400 },
    }),
    store.rootId,
  );
  const track = store.add(
    createRect({
      name: 'Track',
      position: { x: 40, y: 100 },
      size: { width: 200, height: 60 },
      cornerRadius: 30,
    }),
    board.id,
  );
  const knob = store.add(
    createEllipse({
      name: 'Knob',
      position: { x: 300, y: 100 },
      size: { width: 60, height: 60 },
    }),
    board.id,
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  // Only Knob is animated, NOT Track
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: knob.id, channel: 'x', timeMs: 0, value: 300 },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: knob.id, channel: 'x', timeMs: 300, value: 380 },
    clipId,
    'forward',
  );

  // Default (Auto): clicking Knob hits; clicking Track misses
  assert.equal(resolveMotionHitTarget(store.nodes, board.id, { x: 330, y: 130 }, 'click')?.hitLayerId, knob.id);
  assert.equal(resolveMotionHitTarget(store.nodes, board.id, { x: 100, y: 130 }, 'click'), null);

  // Explicit Hit Target = Track: clicking Track hits, clicking Knob misses, and hotspot highlights Track
  store.updateMotionSettings(board.id, { hitTargetNodeId: track.id }, clipId);
  assert.equal(resolveMotionHitTarget(store.nodes, board.id, { x: 100, y: 130 }, 'click')?.hitLayerId, track.id);
  assert.equal(resolveMotionHitTarget(store.nodes, board.id, { x: 330, y: 130 }, 'click'), null);
  const spots = collectMotionHotspots(store.nodes, board.id);
  assert.equal(spots.length, 1);
  assert.equal(spots[0]!.nodeId, track.id);
  assert.equal(spots[0]!.rect.x, 40);
  assert.equal(spots[0]!.rect.width, 200);

  // Persistence round-trip keeps hitTargetNodeId
  const reloaded = loadDocument(saveDocument(store.document));
  assert.equal(getMotionClip(reloaded.nodes[board.id]!.motion!, clipId).hitTargetNodeId, track.id);

  // Deleting Track prunes hitTargetNodeId cleanly and restores Auto fallback to Knob
  store.remove(track.id);
  assert.equal(getMotionClip(store.require(board.id).motion!, clipId).hitTargetNodeId, undefined);
  assert.equal(resolveMotionHitTarget(store.nodes, board.id, { x: 330, y: 130 }, 'click')?.hitLayerId, knob.id);
});

test('Phase 3: Drag-and-drop Motion Presets at timeline offsets seed staggered entrances, auto-extend clip duration, and undo atomically', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'Preset Drop Board',
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      isArtboard: true,
    }),
    store.rootId,
  );
  const artboardId = board.id;
  const card = store.add(
    createRect({
      name: 'Card',
      position: { x: 120, y: 160 },
      size: { width: 200, height: 120 },
      opacity: 1,
    }),
    artboardId,
  );
  const tl = store.createChannelMotionTimeline(artboardId);
  const clipId = getMotionClip(tl).id;

  // Snap helper & span math
  assert.equal(snapPresetDropMs(184, 10), 180);
  assert.equal(snapPresetDropMs(184, 50), 200);
  const span = resolvePresetSpan('fade-in', 200, 300, 'drop');
  assert.equal(span.startMs, 200);
  assert.equal(span.endMs, 500);
  assert.equal(span.extendedClipDurationMs, 500);

  // Drop Fade In at 200ms onto a 300ms clip -> extends clip to 500ms & keeps opacity 0 until 200ms
  const res = applyMotionPresetToStore(store, {
    targetNodeId: artboardId,
    layerNodeId: card.id,
    clipId,
    track: 'forward',
    presetId: 'fade-in',
    startMs: 200,
    mode: 'drop',
  });
  assert.equal(res.applied, true);
  assert.equal(res.startMs, 200);
  assert.equal(res.endMs, 500);
  assert.equal(res.extendedClipDurationMs, 500);

  const liveClip = getMotionClip(store.require(artboardId).motion!, clipId);
  assert.equal(clipDurationMs(liveClip, 'forward'), 500);

  // Evaluate at 100ms (before drop start): card stays staged at opacity 0
  const at100 = evaluateMotionClipAtTime(store.nodes, artboardId, liveClip, 'forward', 100);
  assert.equal(at100[card.id]!.opacity, 0);
  // Evaluate at 350ms (midway through Fade In): partially faded in
  const at350 = evaluateMotionClipAtTime(store.nodes, artboardId, liveClip, 'forward', 350);
  assert.ok(at350[card.id]!.opacity > 0.2 && at350[card.id]!.opacity < 0.99);
  // Evaluate at 500ms: full opacity 1
  const at500 = evaluateMotionClipAtTime(store.nodes, artboardId, liveClip, 'forward', 500);
  assert.equal(at500[card.id]!.opacity, 1);

  // Single atomic Undo reverts BOTH the keyframes AND the extended clip duration
  store.undo();
  const afterUndo = getMotionClip(store.require(artboardId).motion!, clipId);
  assert.equal(clipDurationMs(afterUndo, 'forward'), 300);
  assert.equal(afterUndo.channelTracks?.length ?? 0, 0);
});

test('Phase 3: Multi-layer staggered preset drops target independent layers without disturbing earlier tracks', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'Staggered Layers',
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      isArtboard: true,
    }),
    store.rootId,
  );
  const artboardId = board.id;
  const rectA = store.add(
    createRect({
      name: 'Rect A',
      position: { x: 80, y: 120 },
      size: { width: 140, height: 90 },
    }),
    artboardId,
  );
  const orbB = store.add(
    createEllipse({
      name: 'Orb B',
      position: { x: 320, y: 120 },
      size: { width: 80, height: 80 },
    }),
    artboardId,
  );

  const tl = store.createChannelMotionTimeline(artboardId);
  const clipId = getMotionClip(tl).id;

  // 1) Drop Slide Up on Rect A at 0ms
  const r1 = applyMotionPresetToStore(store, {
    targetNodeId: artboardId,
    layerNodeId: rectA.id,
    clipId,
    track: 'forward',
    presetId: 'slide-up',
    startMs: 0,
    mode: 'drop',
  });
  assert.equal(r1.applied, true);
  assert.equal(r1.endMs, 320);

  // 2) Drop Bounce on Orb B at 200ms (extends clip to 620ms, leaves Rect A untouched at 0..320ms)
  const specs = buildMotionPresetKeyframes({
    presetId: 'bounce',
    baseNode: orbB,
    trigger: 'click',
    startMs: 200,
    durationMs: 420,
  });
  assert.deepEqual(
    specs.map((s) => s.timeMs),
    [200, 410, 620],
  );

  const r2 = applyMotionPresetToStore(store, {
    targetNodeId: artboardId,
    layerNodeId: orbB.id,
    clipId,
    track: 'forward',
    presetId: 'bounce',
    startMs: 200,
    mode: 'drop',
  });
  assert.equal(r2.applied, true);
  assert.equal(r2.extendedClipDurationMs, 620);

  const liveClip = getMotionClip(store.require(artboardId).motion!, clipId);
  const rectY = liveClip.channelTracks!.find((t) => t.nodeId === rectA.id && t.channel === 'y')!;
  const orbY = liveClip.channelTracks!.find((t) => t.nodeId === orbB.id && t.channel === 'y')!;
  // Rect A keyframes were NOT stretched when clip auto-extended to 620ms!
  assert.deepEqual(
    rectY.keyframes.map((k) => k.timeMs),
    [0, 320],
  );
  // Orb B bounced at 200 -> 410 -> 620 (plus resting seed at 0ms)
  assert.ok(orbY.keyframes.some((k) => k.timeMs === 200));
  assert.ok(orbY.keyframes.some((k) => k.timeMs === 410 && k.value === 84));
  assert.ok(orbY.keyframes.some((k) => k.timeMs === 620 && k.value === 120));
});

test('Phase 3B: DaVinci MotionPresetBlock composes non-destructively with manual channels, trims, mutes, sculpts Bezier/Spring, and undoes atomically', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'DaVinci Stage',
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      isArtboard: true,
    }),
    store.rootId,
  );
  const artboardId = board.id;
  const hero = store.add(
    createRect({
      name: 'Hero Card',
      position: { x: 100, y: 200 },
      size: { width: 180, height: 100 },
      opacity: 1,
    }),
    artboardId,
  );
  const tl = store.createChannelMotionTimeline(artboardId);
  const clipId = getMotionClip(tl).id;

  // 1) Add a manual Position X channel (100 -> 300 over 0..400ms)
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: hero.id, channel: 'x', timeMs: 0, value: 100, easing: 'linear' },
    clipId,
  );
  store.upsertMotionChannelKeyframe(
    artboardId,
    { targetNodeId: hero.id, channel: 'x', timeMs: 400, value: 300, easing: 'linear' },
    clipId,
  );

  // 2) Drop Fade In preset clip at 100..400ms -> creates a clean presetBlock (no raw Opacity channel clutter!)
  const res = applyPresetBlockToStore(store, {
    targetNodeId: artboardId,
    layerNodeId: hero.id,
    clipId,
    track: 'forward',
    presetId: 'fade-in',
    startMs: 100,
    mode: 'drop',
  });
  assert.equal(res.applied, true);
  assert.ok(res.blockId !== undefined);
  assert.equal(res.startMs, 100);
  assert.equal(res.endMs, 400);

  let clip = getMotionClip(store.require(artboardId).motion!, clipId);
  assert.equal(clip.channelTracks?.length, 1, 'Manual X track stays clean with zero raw Opacity explosion');
  assert.equal(getClipPresetBlocks(clip, 'forward')?.length, 1);

  // Evaluate at 50ms (before Fade In starts): X moved linearly to 125, opacity staged at 0
  const at50 = evaluateMotionClipAtTime(store.nodes, artboardId, clip, 'forward', 50);
  assert.equal(Math.round(at50[hero.id]!.position.x), 125);
  assert.equal(at50[hero.id]!.opacity, 0);

  // Evaluate at 250ms (midway through Fade In): X=225, opacity mid-fade
  const at250 = evaluateMotionClipAtTime(store.nodes, artboardId, clip, 'forward', 250);
  assert.equal(Math.round(at250[hero.id]!.position.x), 225);
  assert.ok(at250[hero.id]!.opacity > 0.4 && at250[hero.id]!.opacity < 0.99);

  // 3) Sculpt curve directly to linear Bezier [0,0,1,1] & trim endMs to 500ms -> auto-extends clip to 500ms
  store.updateMotionPresetBlock(
    artboardId,
    res.blockId,
    {
      startMs: 100,
      endMs: 500,
      easing: 'linear',
      bezier: [0, 0, 1, 1],
      spring: null,
    },
    clipId,
    'forward',
    { extendClipDuration: true },
  );
  clip = getMotionClip(store.require(artboardId).motion!, clipId);
  assert.equal(clipDurationMs(clip, 'forward'), 500);
  const at300Linear = evaluateMotionClipAtTime(store.nodes, artboardId, clip, 'forward', 300);
  assert.ok(Math.abs(at300Linear[hero.id]!.opacity - 0.5) < 0.01, 'Linear sculpted curve hits 0.5 at exact midpoint');

  // 4) Sculpt curve to Spring Physics -> evaluatePresetBlockCurve overshoots smoothly (> 1.0)
  store.updateMotionPresetBlock(
    artboardId,
    res.blockId,
    {
      easing: 'spring',
      bezier: null,
      spring: { stiffness: 320, damping: 14, mass: 1 },
    },
    clipId,
    'forward',
  );
  clip = getMotionClip(store.require(artboardId).motion!, clipId);
  const sculptedBlk = getClipPresetBlocks(clip, 'forward')![0]!;
  let maxCurveVal = 0;
  for (let i = 0; i <= 40; i++) {
    maxCurveVal = Math.max(maxCurveVal, evaluatePresetBlockCurve(sculptedBlk, i / 40));
  }
  assert.ok(maxCurveVal > 1.04, `Underdamped spring curve should overshoot > 1.04, got ${maxCurveVal}`);

  // 5) Mute preset block -> bypasses evaluation cleanly without losing span/curve
  store.updateMotionPresetBlock(artboardId, res.blockId, { muted: true }, clipId, 'forward');
  clip = getMotionClip(store.require(artboardId).motion!, clipId);
  const at50Muted = evaluateMotionClipAtTime(store.nodes, artboardId, clip, 'forward', 50);
  assert.equal(at50Muted[hero.id]!.opacity, 1, 'Muted preset block leaves opacity untouched at Design rest');
});

test('Phase 3B: Bake to Keys, persistence round-trip, CSS/Lottie export, and delete pruning for MotionPresetBlocks', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'Export & Bake Board',
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      isArtboard: true,
    }),
    store.rootId,
  );
  const artboardId = board.id;
  const badge = store.add(
    createRect({
      name: 'Badge',
      position: { x: 200, y: 180 },
      size: { width: 120, height: 60 },
      opacity: 1,
    }),
    artboardId,
  );
  const tl = store.createChannelMotionTimeline(artboardId);
  const clipId = getMotionClip(tl).id;

  // Apply Slide Up preset block (0 manual channel tracks -> clipHasAnimation must still be true!)
  const applied = applyPresetBlockToStore(store, {
    targetNodeId: artboardId,
    layerNodeId: badge.id,
    clipId,
    track: 'forward',
    presetId: 'slide-up',
    startMs: 50,
    mode: 'drop',
  });
  assert.equal(applied.applied, true);
  assert.ok(applied.blockId !== undefined);

  // Customize curve on the preset block
  const customBezier: readonly [number, number, number, number] = [0.16, 1, 0.3, 1];
  store.updateMotionPresetBlock(
    artboardId,
    applied.blockId,
    { easing: 'ease-in-out', bezier: customBezier, spring: null },
    clipId,
    'forward',
  );

  let clip = getMotionClip(store.require(artboardId).motion!, clipId);
  assert.equal(clipHasAnimation(clip), true);

  // 1) Persistence round-trip preserves presetBlocks & custom bezier even with 0 manual tracks
  const reloaded = loadDocument(saveDocument(store.document));
  const reloadedClip = getMotionClip(reloaded.nodes[artboardId]!.motion!, clipId);
  assert.equal(reloadedClip.presetBlocks?.length, 1);
  assert.deepEqual(reloadedClip.presetBlocks![0]!.bezier, customBezier);
  assert.equal(reloadedClip.presetBlocks![0]!.startMs, 50);

  // 2) CSS & Lottie export compile presetBlocks cleanly into keyframes
  const css = exportMotionToCssKeyframes(reloaded.nodes, artboardId, reloadedClip);
  assert.ok(css.includes('opacity:'), 'CSS export must include Fade from Slide Up preset block');
  assert.ok(css.includes('translate(') || css.includes('transform:'), 'CSS export must include Y motion from Slide Up preset block');
  const lottie = exportMotionToLottieJson(reloaded.nodes, artboardId, reloadedClip) as unknown as {
    readonly layers: readonly { readonly nm: string; readonly ks: { readonly o: { readonly a: number } } }[];
  };
  assert.ok(lottie.layers.some((l) => l.nm === 'Badge' && l.ks.o.a === 1), 'Lottie export must animate opacity from preset block');

  // 3) Bake to Keys converts preset block into editable raw Y & Opacity tracks preserving custom bezier in 1 Undo step
  const depthBeforeBake = store.getHistory().depth;
  const baked = store.bakeMotionPresetBlock(artboardId, applied.blockId, clipId, 'forward');
  assert.equal(baked, true);
  assert.equal(store.getHistory().depth, depthBeforeBake + 1);
  clip = getMotionClip(store.require(artboardId).motion!, clipId);
  assert.equal(clip.presetBlocks?.length ?? 0, 0);
  const bakedOpacityTrack = clip.channelTracks!.find((t) => t.nodeId === badge.id && t.channel === 'opacity');
  const bakedYTrack = clip.channelTracks!.find((t) => t.nodeId === badge.id && t.channel === 'y');
  assert.ok(bakedOpacityTrack !== undefined);
  assert.ok(bakedYTrack !== undefined);
  assert.deepEqual(
    bakedOpacityTrack.keyframes[bakedOpacityTrack.keyframes.length - 1]!.bezier,
    customBezier,
  );

  // Single Undo restores the DaVinci Preset Block and removes the baked raw channels!
  assert.equal(store.undo(), true);
  clip = getMotionClip(store.require(artboardId).motion!, clipId);
  assert.equal(clip.presetBlocks?.length, 1);
  assert.equal(clip.channelTracks?.length ?? 0, 0);

  // 4) Deleting the animated layer prunes its presetBlocks & Undo restores them
  store.remove(badge.id);
  clip = getMotionClip(store.require(artboardId).motion!, clipId);
  assert.equal(clip.presetBlocks?.length ?? 0, 0);
  store.undo();
  clip = getMotionClip(store.require(artboardId).motion!, clipId);
  assert.equal(clip.presetBlocks?.length, 1);
});

test('v67.1: applyPresetBlockToSelection applies staggered preset blocks across multiple layers in 1 atomic Undo step', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'Stagger Board',
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      isArtboard: true,
    }),
    store.rootId,
  );
  const artboardId = board.id;
  const rectA = store.add(
    createRect({ name: 'Card A', position: { x: 60, y: 80 }, size: { width: 100, height: 80 } }),
    artboardId,
  );
  const rectB = store.add(
    createRect({ name: 'Card B', position: { x: 200, y: 80 }, size: { width: 100, height: 80 } }),
    artboardId,
  );
  const rectC = store.add(
    createRect({ name: 'Card C', position: { x: 340, y: 80 }, size: { width: 100, height: 80 } }),
    artboardId,
  );
  const tl = store.createChannelMotionTimeline(artboardId);
  const clipId = getMotionClip(tl).id;

  const depthBefore = store.getHistory().depth;
  const res = applyPresetBlockToSelection(store, {
    targetNodeId: artboardId,
    layerNodeIds: [rectA.id, rectB.id, rectC.id],
    clipId,
    track: 'forward',
    presetId: 'bounce',
    staggerMs: 60,
  });

  assert.equal(res.applied, true);
  assert.equal(res.count, 3);
  assert.equal(res.blockIds.length, 3);
  assert.equal(store.getHistory().depth, depthBefore + 1, 'Multi-layer preset batch must be 1 Undo step');

  let clip = getMotionClip(store.require(artboardId).motion!, clipId);
  const blocks = clip.presetBlocks ?? [];
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0]!.startMs, 0);
  assert.equal(blocks[1]!.startMs, 60);
  assert.equal(blocks[2]!.startMs, 120);
  assert.equal(clipDurationMs(clip, 'forward'), blocks[2]!.endMs, 'Clip must auto-extend to fit last staggered block');

  // Single Undo removes all 3 preset blocks atomically
  assert.equal(store.undo(), true);
  clip = getMotionClip(store.require(artboardId).motion!, clipId);
  assert.equal(clip.presetBlocks?.length ?? 0, 0);
});

test('AE Pro Upgrade: Layer In/Out Bars, Solo/Hide, atomic shiftMotionLayerInTime + Undo, and Work Area persistence', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'AE Stage', position: { x: 0, y: 0 }, size: { width: 800, height: 600 }, isArtboard: true }),
    store.rootId,
  );
  const hero = store.add(
    createRect({ name: 'Hero Card', position: { x: 40, y: 80 }, size: { width: 140, height: 90 } }),
    board.id,
  );
  const badge = store.add(
    createEllipse({ name: 'Badge', position: { x: 260, y: 120 }, size: { width: 48, height: 48 } }),
    board.id,
  );
  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;

  // Add X keyframes at 100ms -> 400ms on Hero Card
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: hero.id, channel: 'x', timeMs: 100, value: 40 },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: hero.id, channel: 'x', timeMs: 400, value: 280, easing: 'ease-in-out' },
    clipId,
    'forward',
  );

  // Set Layer In/Out Bar: visible only on [100..400]
  store.setMotionLayerBar(
    board.id,
    hero.id,
    { inMs: 100, outMs: 400, colorTag: 'teal' },
    clipId,
  );
  let clip = getMotionClip(store.require(board.id).motion!, clipId);

  const at50 = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', 50);
  const at250 = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', 250);
  const at450 = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', 450);
  assert.equal(at50[hero.id]!.visible, false, 'Hero must be hidden before In point');
  assert.equal(at250[hero.id]!.visible, true, 'Hero must be visible inside [In, Out]');
  assert.equal(at450[hero.id]!.visible, false, 'Hero must be hidden after Out point');

  // Solo on Badge hides Hero in editor evaluation, but NOT when respectSolo: false (Present mode)
  store.setMotionLayerBar(board.id, badge.id, { solo: true }, clipId);
  clip = getMotionClip(store.require(board.id).motion!, clipId);
  assert.equal(
    evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', 250)[hero.id]!.visible,
    false,
    'Editor solo hides non-soloed layer',
  );
  assert.equal(
    evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', 250, { respectSolo: false })[
      hero.id
    ]!.visible,
    true,
    'Present mode (respectSolo: false) still shows non-soloed layer within its In/Out range',
  );
  store.setMotionLayerBar(board.id, badge.id, { solo: false }, clipId);

  // Atomic shiftMotionLayerInTime slides BOTH bar AND keyframes in 1 Undo step
  const depthBefore = store.getHistory().depth;
  store.shiftMotionLayerInTime(board.id, hero.id, 150, clipId, 'forward');
  assert.equal(store.getHistory().depth, depthBefore + 1);
  clip = getMotionClip(store.require(board.id).motion!, clipId);
  assert.equal(clip.layerBars?.[hero.id]?.inMs, 250);
  assert.equal(clip.layerBars?.[hero.id]?.outMs, 550);
  const xTrack = (clip.channelTracks ?? []).find((t) => t.nodeId === hero.id && t.channel === 'x')!;
  assert.deepEqual(
    xTrack.keyframes.map((k) => k.timeMs),
    [150, 250, 550],
  );

  // Single Undo restores exact prior bar + keyframe timestamps
  assert.equal(store.undo(), true);
  clip = getMotionClip(store.require(board.id).motion!, clipId);
  assert.equal(clip.layerBars?.[hero.id]?.inMs, 100);
  assert.equal(clip.layerBars?.[hero.id]?.outMs, 400);

  // Work Area + Layer Bars round-trip cleanly through saveDocument / loadDocument
  store.setMotionClipWorkArea(board.id, { startMs: 120, endMs: 360 }, clipId);
  const saved = saveDocument(store.document);
  const loaded = loadDocument(saved);
  const reloadedClip = getMotionClip(loaded.nodes[board.id]!.motion!, clipId);
  assert.deepEqual(reloadedClip.workArea, { startMs: 120, endMs: 360 });
  assert.equal(reloadedClip.layerBars?.[hero.id]?.colorTag, 'teal');
  assert.equal(reloadedClip.layerBars?.[hero.id]?.inMs, 100);
  assert.equal(reloadedClip.layerBars?.[hero.id]?.outMs, 400);
});

test('AE Pro Upgrade: Speed Graph sampling, AE Speed Influence handles, Motion Path velocity dots & anchor hit-test, and Motion/GSAP/CSS In-Out exports', () => {
  // 1) Speed Influence <-> Cubic-Bezier round-trip
  const easyEaseBezier = speedInfluenceToBezier(0.33, 0.33);
  assert.deepEqual(easyEaseBezier, [0.33, 0, 0.67, 1]);
  assert.deepEqual(bezierToSpeedInfluence(easyEaseBezier), { outInfluence: 0.33, inInfluence: 0.33 });

  // 2) Speed Graph curve peaks at mid-segment for Easy Ease and is near zero at endpoints
  const speedPts = sampleTrackSpeedCurve(
    {
      id: 'tr-x',
      nodeId: 'n1',
      channel: 'x',
      keyframes: [
        { id: 'k0', timeMs: 0, value: 0, easing: 'linear' },
        { id: 'k1', timeMs: 500, value: 200, easing: 'ease-in-out', bezier: [0.33, 0, 0.67, 1] },
      ],
    },
    500,
    40,
  );
  const startSpeed = speedPts[0]!.speed;
  const midSpeed = speedPts[Math.floor(speedPts.length / 2)]!.speed;
  const endSpeed = speedPts[speedPts.length - 1]!.speed;
  assert.ok(midSpeed > startSpeed * 5, `Mid speed (${midSpeed}) should peak well above start (${startSpeed})`);
  assert.ok(midSpeed > endSpeed * 5, `Mid speed (${midSpeed}) should peak well above end (${endSpeed})`);

  // 3) Motion Path sampling & hitTestMotionPathAnchor + Production Exports
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Web Hero', position: { x: 0, y: 0 }, size: { width: 800, height: 500 }, isArtboard: true }),
    store.rootId,
  );
  const cta = store.add(
    createRect({ name: 'CTA Button', position: { x: 50, y: 100 }, size: { width: 160, height: 48 } }),
    board.id,
  );
  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: cta.id, channel: 'x', timeMs: 100, value: 50 },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: cta.id, channel: 'x', timeMs: 600, value: 350, easing: 'ease-in-out' },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: cta.id, channel: 'y', timeMs: 100, value: 100 },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: cta.id, channel: 'y', timeMs: 600, value: 220, easing: 'ease-in-out' },
    clipId,
    'forward',
  );
  store.setMotionLayerBar(board.id, cta.id, { inMs: 100, outMs: 600 }, clipId);

  const clip = getMotionClip(store.require(board.id).motion!, clipId);
  const paths = sampleLayerMotionPaths(store.nodes, board.id, clip, 'forward', [cta.id], 24);
  assert.equal(paths.length, 1);
  assert.equal(paths[0]!.points.length, 25);
  assert.equal(paths[0]!.keyframeAnchors.length, 3);

  // Hit-testing near the end spatial anchor returns the exact anchor timestamp (600ms)
  const endAnchor = paths[0]!.keyframeAnchors[2]!;
  const hit = hitTestMotionPathAnchor(
    paths,
    { x: endAnchor.worldPoint.x + 2, y: endAnchor.worldPoint.y - 2 },
    10,
  );
  assert.ok(hit !== null);
  assert.equal(hit.nodeId, cta.id);
  assert.equal(hit.timeMs, 600);

  // CSS export honors Layer In/Out visibility
  const css = exportMotionToCssKeyframes(store.nodes, board.id, clip);
  assert.ok(css.includes('visibility: hidden;'), 'CSS export must emit visibility: hidden outside [In, Out]');
  assert.ok(css.includes('visibility: visible;'), 'CSS export must emit visibility: visible inside [In, Out]');

  // Motion (React) export generates valid motion/react component with delay
  const motionCode = exportMotionToFramerMotion(store.nodes, board.id, clip);
  assert.ok(motionCode.includes("import { motion } from 'motion/react';"));
  assert.ok(motionCode.includes('<motion.div'));
  assert.ok(motionCode.includes('"delay":0.1'));

  // GSAP Timeline export generates valid gsap.timeline with autoAlpha In/Out
  const gsapCode = exportMotionToGsapTimeline(store.nodes, board.id, clip);
  assert.ok(gsapCode.includes("import gsap from 'gsap';"));
  assert.ok(gsapCode.includes('gsap.timeline('));
  assert.ok(gsapCode.includes('autoAlpha: 0'));
  assert.ok(gsapCode.includes('autoAlpha: 1'));
});

test('AE Pro Polish: Full-span Layer Bars extend cleanly on preset drop & clip growth while preserving custom-trimmed sibling bars', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'Preset Bar Sync Board',
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      isArtboard: true,
    }),
    store.rootId,
  );
  const rect = store.add(
    createRect({
      name: 'Rectangle',
      position: { x: 100, y: 120 },
      size: { width: 160, height: 80 },
    }),
    board.id,
  );
  const orb = store.add(
    createRect({
      name: 'Ellipse',
      position: { x: 340, y: 120 },
      size: { width: 100, height: 100 },
    }),
    board.id,
  );
  const trimmed = store.add(
    createRect({
      name: 'Trimmed Badge',
      position: { x: 520, y: 120 },
      size: { width: 80, height: 40 },
    }),
    board.id,
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;

  // Materialize full-span bars on Rectangle & Ellipse (e.g. clicking color tag at default 300ms)
  store.setMotionLayerBar(board.id, rect.id, { colorTag: 'violet' }, clipId);
  store.setMotionLayerBar(board.id, orb.id, { colorTag: 'cobalt' }, clipId);
  // Explicitly trim Trimmed Badge to [50, 220]
  store.setMotionLayerBar(board.id, trimmed.id, { inMs: 50, outMs: 220 }, clipId);

  // Drop Glow Pulse (440ms) onto Rectangle at 160ms -> clip extends 300ms -> 600ms
  const res = applyPresetBlockToStore(store, {
    targetNodeId: board.id,
    layerNodeId: rect.id,
    clipId,
    track: 'forward',
    presetId: 'pulse-glow',
    startMs: 160,
    mode: 'drop',
  });
  assert.equal(res.applied, true);
  assert.equal(res.endMs, 600);

  const clip = getMotionClip(store.require(board.id).motion!, clipId);
  assert.equal(clip.layerBars?.[rect.id]?.inMs, 0);
  assert.equal(clip.layerBars?.[rect.id]?.outMs, 600, 'Preset target bar must cover Glow Pulse to 600ms');
  assert.equal(clip.layerBars?.[orb.id]?.inMs, 0);
  assert.equal(clip.layerBars?.[orb.id]?.outMs, 600, 'Full-span sibling bar must extend with clip duration');
  assert.equal(clip.layerBars?.[trimmed.id]?.inMs, 50, 'Custom-trimmed bar In must remain intact');
  assert.equal(clip.layerBars?.[trimmed.id]?.outMs, 220, 'Custom-trimmed bar Out must remain intact');

  // At 450ms (mid Glow Pulse), Rectangle MUST stay visible (never clipped at old 300ms!)
  const at450 = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', 450);
  assert.equal(at450[rect.id]!.visible, true);
  assert.equal(at450[orb.id]!.visible, true);
  assert.equal(at450[trimmed.id]!.visible, false);
});

test('v68.2: Custom Glow Pulse color/blur/opacity params, persistence round-trip, and CSS rgba() shadow export', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Glow Board', position: { x: 0, y: 0 }, size: { width: 800, height: 600 }, isArtboard: true }),
    store.rootId,
  );
  const pill = store.add(
    createRect({ name: 'Accent Pill', position: { x: 100, y: 120 }, size: { width: 160, height: 52 } }),
    board.id,
  );
  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;

  const res = applyPresetBlockToStore(store, {
    targetNodeId: board.id,
    layerNodeId: pill.id,
    clipId,
    track: 'forward',
    presetId: 'pulse-glow',
    startMs: 0,
    mode: 'click',
  });
  assert.equal(res.applied, true);
  assert.ok(res.blockId);

  // Customize Glow color -> emerald green (#22C55E), blur -> 40, opacity -> 0.8
  store.updateMotionPresetBlock(
    board.id,
    res.blockId!,
    { params: { glowColor: '#22C55E', glowBlur: 40, glowOpacity: 0.8 } },
    clipId,
    'forward',
  );

  let clip = getMotionClip(store.require(board.id).motion!, clipId);
  const midMs = Math.round((res.startMs + res.endMs) / 2);
  const atMid = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', midMs);
  const midShadow = atMid[pill.id]!.effects?.dropShadow;
  assert.ok(midShadow !== undefined);
  assert.equal(midShadow!.color.toUpperCase(), '#22C55E');
  assert.ok(Math.abs(midShadow!.blur - 40) < 1, `Expected blur ~40, got ${midShadow!.blur}`);
  assert.ok(Math.abs(midShadow!.opacity - 0.8) < 0.05, `Expected opacity ~0.8, got ${midShadow!.opacity}`);

  // Persistence round-trip keeps custom params
  const reloaded = loadDocument(saveDocument(store.document));
  const reloadedClip = getMotionClip(reloaded.nodes[board.id]!.motion!, clipId);
  assert.deepEqual(reloadedClip.presetBlocks?.[0]?.params, {
    glowColor: '#22C55E',
    glowBlur: 40,
    glowOpacity: 0.8,
  });

  // CSS export must preserve custom glow color AND shadow opacity via rgba(34, 197, 94, 0.8)
  const css = exportMotionToCssKeyframes(store.nodes, board.id, clip);
  assert.ok(
    css.includes('rgba(34, 197, 94, 0.8)'),
    `Expected rgba(34, 197, 94, 0.8) in CSS export, got:\n${css}`,
  );
  assert.ok(!css.includes('#7C3AED'), 'Custom glow color must replace hardcoded default purple');
});

test('v68.2: Play All evaluates preset-only clips, Clear cleans orphaned layerBars, and Ret mirrors/removes presetBlocks + tracks cleanly', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Stage', position: { x: 0, y: 0 }, size: { width: 800, height: 600 }, isArtboard: true }),
    store.rootId,
  );
  const box = store.add(
    createRect({ name: 'Hero Box', position: { x: 100, y: 100 }, size: { width: 120, height: 80 } }),
    board.id,
  );
  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;

  // Apply Slide Right preset ONLY (no manual channelTracks)
  const res = applyPresetBlockToStore(store, {
    targetNodeId: board.id,
    layerNodeId: box.id,
    clipId,
    track: 'forward',
    presetId: 'slide-right',
    startMs: 0,
    mode: 'click',
  });
  assert.equal(res.applied, true);

  // 1) Play All (evaluateMotionCompositionAtTime) MUST evaluate preset-only clips!
  const liveTl = store.require(board.id).motion!;
  const compAtEnd = evaluateMotionCompositionAtTime(store.nodes, board.id, liveTl, 300, 'forward');
  assert.ok(
    compAtEnd[box.id]!.position.x > 170,
    `Expected Play All to move preset-only Hero Box right, got x=${compAtEnd[box.id]!.position.x}`,
  );

  // 2) Mirror Forward -> Ret must mirror presetBlocks and record reverseDurationMs
  store.mirrorForwardToReverseMotionTrack(board.id, clipId);
  let clip = getMotionClip(store.require(board.id).motion!, clipId);
  assert.equal(clip.reversePresetBlocks?.length, 1);
  assert.equal(clip.reversePresetBlocks?.[0]?.presetId, 'slide-right');
  assert.equal(clip.reverseDurationMs, clipDurationMs(clip, 'forward'));

  // 3) Remove Ret track must remove reverseChannelTracks, reversePresetBlocks, and reverseDurationMs
  store.removeReverseMotionTrack(board.id, clipId);
  clip = getMotionClip(store.require(board.id).motion!, clipId);
  assert.equal(clip.reverseChannelTracks, undefined);
  assert.equal(clip.reversePresetBlocks, undefined);
  assert.equal(clip.reverseDurationMs, undefined);

  // 4) Clear layer animation must also clean up orphaned layerBars
  store.setMotionLayerBar(board.id, box.id, { inMs: 20, outMs: 260, colorTag: 'amber' }, clipId);
  assert.ok(getMotionClip(store.require(board.id).motion!, clipId).layerBars?.[box.id] !== undefined);
  store.clearNodeMotionChannels(board.id, box.id, clipId, 'forward');
  clip = getMotionClip(store.require(board.id).motion!, clipId);
  assert.equal(clip.presetBlocks?.length ?? 0, 0);
  assert.equal(clip.layerBars?.[box.id], undefined, 'Clear must remove orphaned layerBar');
});

test('v68.3: updateMotionSettings with track="reverse" updates reverseDurationMs and rescales Ret independently of Forward', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Stage', position: { x: 0, y: 0 }, size: { width: 800, height: 600 }, isArtboard: true }),
    store.rootId,
  );
  const box = store.add(
    createRect({ name: 'Card', position: { x: 80, y: 80 }, size: { width: 120, height: 80 } }),
    board.id,
  );
  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;

  // Forward duration is 400ms with a preset block
  store.updateMotionSettings(board.id, { durationMs: 400 }, clipId);
  applyPresetBlockToStore(store, {
    targetNodeId: board.id,
    layerNodeId: box.id,
    clipId,
    track: 'forward',
    presetId: 'fade-in',
    startMs: 0,
    mode: 'click',
  });

  // Mirror to Ret -> reverseDurationMs starts at 400ms
  store.mirrorForwardToReverseMotionTrack(board.id, clipId);
  let clip = getMotionClip(store.require(board.id).motion!, clipId);
  assert.equal(clip.durationMs, 400);
  assert.equal(clip.reverseDurationMs, 400);

  // Update Ret duration to 800ms -> ONLY reverseDurationMs & reversePresetBlocks rescale; Forward stays 400ms!
  store.updateMotionSettings(board.id, { durationMs: 800, track: 'reverse' }, clipId);
  clip = getMotionClip(store.require(board.id).motion!, clipId);
  assert.equal(clip.durationMs, 400, 'Forward durationMs must remain untouched');
  assert.equal(clip.reverseDurationMs, 800, 'Ret reverseDurationMs must update to 800ms');
  assert.equal(clip.presetBlocks?.[0]?.endMs, 400, 'Forward preset block must stay 400ms');
  assert.equal(clip.reversePresetBlocks?.[0]?.endMs, 800, 'Ret preset block must scale proportionally to 800ms');
});

test('v69.5: anchorToDesign eliminates first-click snap/reset glitch when Design layer is moved or flipped after animation', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Stage', position: { x: 0, y: 0 }, size: { width: 800, height: 600 }, isArtboard: true }),
    store.rootId,
  );
  // Original toggle knob was authored right->left: 80px -> 10px
  const knob = store.add(
    createRect({ name: 'Knob', position: { x: 80, y: 10 }, size: { width: 40, height: 40 } }),
    board.id,
  );
  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: knob.id, channel: 'x', timeMs: 0, value: 80 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: knob.id, channel: 'x', timeMs: 300, value: 10, easing: 'linear' }, clipId, 'forward');

  // Later in Design, user flips the knob to start on the left (x = 10)
  store.update(knob.id, { position: { x: 10, y: 10 } }, 'Move knob to left');
  const clip = getMotionClip(store.require(board.id).motion!, clipId);

  // With anchorToDesign=true, t=0 starts smoothly at live Design x=10 (no snap back to 80!) and moves right to x=80!
  const atStart = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', 0, { anchorToDesign: true });
  const atMid = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', 150, { anchorToDesign: true });
  const atEnd = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', 300, { anchorToDesign: true });
  assert.equal(atStart[knob.id]!.position.x, 10);
  assert.ok(Math.abs(atMid[knob.id]!.position.x - 45) < 1);
  assert.equal(atEnd[knob.id]!.position.x, 80);

  // If user instead shifted the knob to an arbitrary Design offset (e.g. x=200), delta (-70px) applies cleanly (200 -> 130)
  store.update(knob.id, { position: { x: 200, y: 10 } }, 'Shift knob');
  const shiftedStart = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', 0, { anchorToDesign: true });
  const shiftedEnd = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', 300, { anchorToDesign: true });
  assert.equal(shiftedStart[knob.id]!.position.x, 200);
  assert.equal(shiftedEnd[knob.id]!.position.x, 130);
});

test('v69.5: EcoMotion supports Stroke color & strokeWidth channels plus Auto-Type textReveal & letterSpacing with persistence', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Stage', position: { x: 0, y: 0 }, size: { width: 800, height: 600 }, isArtboard: true }),
    store.rootId,
  );
  const box = store.add(
    createRect({
      name: 'Bordered Card',
      position: { x: 40, y: 40 },
      size: { width: 200, height: 120 },
      strokes: [{ color: '#000000', width: 2, align: 'center' }],
    }),
    board.id,
  );
  const title = store.add(
    createText({
      name: 'Headline',
      position: { x: 40, y: 200 },
      text: 'سلام دنیا!',
      letterSpacing: 0,
    }),
    board.id,
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;

  // Animate stroke color (#000000 -> #FFFFFF) and strokeWidth (2 -> 10)
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: box.id, channel: 'stroke', timeMs: 0, value: '#000000' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: box.id, channel: 'stroke', timeMs: 400, value: '#FFFFFF', easing: 'linear' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: box.id, channel: 'strokeWidth', timeMs: 0, value: 2 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: box.id, channel: 'strokeWidth', timeMs: 400, value: 10, easing: 'linear' }, clipId, 'forward');

  // Animate letterSpacing (0 -> 8) + Auto-Type preset on Persian text
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: title.id, channel: 'letterSpacing', timeMs: 0, value: 0 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: title.id, channel: 'letterSpacing', timeMs: 400, value: 8, easing: 'linear' }, clipId, 'forward');
  const presetRes = applyPresetBlockToStore(store, {
    targetNodeId: board.id,
    layerNodeId: title.id,
    clipId,
    track: 'forward',
    presetId: 'auto-type',
    startMs: 0,
    mode: 'click',
  });
  assert.equal(presetRes.applied, true);

  const clip = getMotionClip(store.require(board.id).motion!, clipId);
  const atMid = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', 200);
  const midBox = atMid[box.id]!;
  assert.equal(midBox.strokes[0]?.color.toUpperCase(), '#808080');
  assert.equal(midBox.strokes[0]?.width, 6);

  const midTitle = atMid[title.id]!;
  assert.equal(midTitle.type, 'text');
  if (midTitle.type === 'text') {
    assert.equal(midTitle.letterSpacing, 4);
    assert.equal(midTitle.text, 'سلام ');
  }

  const atEnd = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'forward', 400);
  const endTitle = atEnd[title.id]!;
  if (endTitle.type === 'text') {
    assert.equal(endTitle.text, 'سلام دنیا!');
  }

  // Persistence round-trip preserves new stroke/letterSpacing channels and auto-type preset
  const reloaded = loadDocument(saveDocument(store.document));
  const reloadedClip = getMotionClip(reloaded.nodes[board.id]!.motion!, clipId);
  assert.ok(reloadedClip.channelTracks?.some((t) => t.channel === 'stroke'));
  assert.ok(reloadedClip.channelTracks?.some((t) => t.channel === 'strokeWidth'));
  assert.ok(reloadedClip.channelTracks?.some((t) => t.channel === 'letterSpacing'));
  assert.ok(reloadedClip.presetBlocks?.some((b) => b.presetId === 'auto-type'));
});

test('Return track at 0ms never mutates resting Design coords and auto-seeds return-to-rest end keyframe', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Stage', position: { x: 0, y: 0 }, size: { width: 800, height: 600 }, isArtboard: true }),
    store.rootId,
  );
  const btn = store.add(
    createFrame({
      name: 'ReturnButton',
      position: { x: 100, y: 200 },
      size: { width: 160, height: 48 },
    }),
    board.id,
  );
  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(board.id, { name: 'BtnSlide', trigger: 'click', mode: 'toggle', durationMs: 300 }, clipId);
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: btn.id, channel: 'x', timeMs: 0, value: 100 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: btn.id, channel: 'x', timeMs: 300, value: 260 }, clipId, 'forward');
  store.createReverseMotionTrack(board.id, clipId);

  const prevBtn = store.require(btn.id);
  const movedBtn = { ...prevBtn, position: { x: 260, y: 200 } };
  const plan = computeAutoKeyChannelPlan({
    prevNode: prevBtn,
    nextNode: movedBtn,
    prevRenderNode: prevBtn,
    writtenFields: ['position'],
    baseLabel: 'Move',
    playheadMs: 0,
    autoKeyArmed: true,
    animatedChannels: new Set<MotionPropertyChannel>(),
    track: 'reverse',
  });
  assert.equal(plan.channelsToKey.length, 1);
  assert.equal(plan.channelsToKey[0]!.channel, 'x');
  assert.ok(plan.channelsToRestore.includes('x'), 'Return track edit at 0ms must restore resting X');

  // Simulate EditorShell committing move -> auto-key -> restore resting design
  store.update(btn.id, { position: { x: 260, y: 200 } }, 'Move');
  store.recordAutoKeyChannelDiffs(board.id, plan.channelsToKey, 0, clipId, 'reverse');
  store.update(btn.id, buildRestingPatchForChannels(prevBtn, movedBtn, plan.channelsToRestore), 'Restore Resting Design');

  // Resting Design stays locked at X=100 so Present hit-testing never shifts!
  assert.equal(store.require(btn.id).position.x, 100);
  assert.ok(resolveMotionHitTarget(store.nodes, board.id, { x: 150, y: 224 }, 'click') !== null);
  assert.equal(resolveMotionHitTarget(store.nodes, board.id, { x: 310, y: 224 }, 'click'), null);

  // Auto-seeded reverse channel track returns cleanly from 260 -> 100 at 300ms
  const clip = getMotionClip(store.require(board.id).motion!, clipId);
  const revAt0 = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'reverse', 0);
  const revAt300 = evaluateMotionClipAtTime(store.nodes, board.id, clip, 'reverse', 300);
  assert.equal(revAt0[btn.id]!.position.x, 260);
  assert.equal(revAt300[btn.id]!.position.x, 100);
});

test('Component-level Return track offsets against Forward resting origin (never teleports negative)', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Stage', position: { x: 0, y: 0 }, size: { width: 800, height: 600 }, isArtboard: true }),
    store.rootId,
  );
  const btn = store.add(
    createFrame({
      name: 'CompBtn',
      position: { x: 100, y: 100 },
      size: { width: 120, height: 40 },
    }),
    board.id,
  );
  const tl = store.createChannelMotionTimeline(btn.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(btn.id, { name: 'ToggleSlide', trigger: 'click', mode: 'toggle', durationMs: 300 }, clipId);
  store.upsertMotionChannelKeyframe(btn.id, { targetNodeId: btn.id, channel: 'x', timeMs: 0, value: 100 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(btn.id, { targetNodeId: btn.id, channel: 'x', timeMs: 300, value: 260 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(btn.id, { targetNodeId: btn.id, channel: 'x', timeMs: 0, value: 260 }, clipId, 'reverse');
  store.upsertMotionChannelKeyframe(btn.id, { targetNodeId: btn.id, channel: 'x', timeMs: 300, value: 100 }, clipId, 'reverse');

  const clip = getMotionClip(store.require(btn.id).motion!, clipId);
  assert.equal(evaluateMotionClipAtTime(store.nodes, btn.id, clip, 'reverse', 0)[btn.id]!.position.x, 260);
  assert.equal(evaluateMotionClipAtTime(store.nodes, btn.id, clip, 'reverse', 300)[btn.id]!.position.x, 100);

  // Also preserves exact delta if component is moved elsewhere on the artboard (e.g. X=500 -> 660 -> 500)
  store.update(btn.id, { position: { x: 500, y: 100 } }, 'Move');
  assert.equal(evaluateMotionClipAtTime(store.nodes, btn.id, clip, 'forward', 300)[btn.id]!.position.x, 660);
  assert.equal(evaluateMotionClipAtTime(store.nodes, btn.id, clip, 'reverse', 0)[btn.id]!.position.x, 660);
  assert.equal(evaluateMotionClipAtTime(store.nodes, btn.id, clip, 'reverse', 300)[btn.id]!.position.x, 500);
});

test('Return track with only reversePresetBlocks plays reverse track and Lottie exports animated scale', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Stage', position: { x: 0, y: 0 }, size: { width: 800, height: 600 }, isArtboard: true }),
    store.rootId,
  );
  const card = store.add(
    createRect({
      name: 'ScaleCard',
      position: { x: 60, y: 80 },
      size: { width: 200, height: 100 },
    }),
    board.id,
  );
  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(board.id, { name: 'CardToggle', trigger: 'click', mode: 'toggle', durationMs: 300 }, clipId);
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'width', timeMs: 0, value: 200 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'width', timeMs: 300, value: 300 }, clipId, 'forward');
  applyPresetBlockToStore(store, {
    targetNodeId: board.id,
    layerNodeId: card.id,
    clipId,
    track: 'reverse',
    presetId: 'fade-out',
    startMs: 0,
    mode: 'drop',
  });

  const liveTl = store.require(board.id).motion!;
  let rt = triggerMotionRuntime(liveTl, undefined, board.id, 'click', 0, clipId)!;
  assert.equal(rt.track, 'forward');
  rt = triggerMotionRuntime(liveTl, rt, board.id, 'click', 400, clipId)!;
  assert.equal(rt.track, 'reverse');
  assert.equal(rt.direction, 1);

  const cmdRt = triggerMotionClipByCommand(liveTl, undefined, board.id, clipId, 'reverse', 0)!;
  assert.equal(cmdRt.track, 'reverse');
  assert.equal(cmdRt.direction, 1);

  const lottie = exportMotionToLottieJson(store.nodes, board.id, getMotionClip(liveTl, clipId)) as unknown as {
    readonly layers: readonly {
      readonly nm: string;
      readonly ks: { readonly s: { readonly a: number; readonly k: readonly { readonly s: readonly number[] }[] } };
    }[];
  };
  const layer = lottie.layers.find((l) => l.nm === 'ScaleCard')!;
  assert.equal(layer.ks.s.a, 1);
  assert.deepEqual(layer.ks.s.k[layer.ks.s.k.length - 1]!.s, [150, 100, 100]);
});

function assertValidTsSyntax(code: string, loader: 'ts' | 'tsx', label: string): void {
  try {
    transformSync(code, { loader, target: 'es2022', jsx: 'automatic' });
  } catch (err) {
    assert.fail(`${label} produced invalid ${loader.toUpperCase()} syntax: ${err instanceof Error ? err.message : String(err)}\n---\n${code}`);
  }
}

function assertAllNumbersFinite(value: unknown, path = '$'): void {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `Non-finite number at ${path}: ${value}`);
    return;
  }
  assert.notEqual(value, undefined, `Unexpected undefined at ${path}`);
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertAllNumbersFinite(v, `${path}[${i}]`));
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assertAllNumbersFinite(v, `${path}.${k}`);
    }
  }
}

test('Phase 1 Export Parity: all 16 channels across CSS, Framer Motion, GSAP, and Lottie v5.7 with AST & finite checks', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Parity Stage', position: { x: 0, y: 0 }, size: { width: 800, height: 600 }, isArtboard: true }),
    store.rootId,
  );
  const card = store.add(
    createRect({
      name: 'Hero */ Card',
      position: { x: 80, y: 100 },
      size: { width: 220, height: 140 },
      cornerRadius: 12,
      fills: [{ type: 'solid', color: '#1E293B', opacity: 1 }],
      strokes: [{ color: '#22C55E', width: 2, align: 'outside' }],
      effects: {
        dropShadow: { color: '#000000', opacity: 0.35, x: 0, y: 8, blur: 20, visible: true },
      },
    }),
    board.id,
  );
  const title1 = store.add(
    createText({
      name: 'عنوان',
      text: 'سلام 🚀 EcoCore',
      position: { x: 100, y: 140 },
      size: { width: 180, height: 40 },
      fontSize: 20,
      fontFamily: 'Vazirmatn',
      textAlign: 'right',
      textDirection: 'rtl',
      color: '#F8FAFC',
    }),
    board.id,
  );
  const title2 = store.add(
    createText({
      name: 'عنوان',
      text: 'دوم "تست"',
      position: { x: 100, y: 190 },
      size: { width: 180, height: 40 },
      fontSize: 18,
      fontFamily: 'Vazirmatn',
      textAlign: 'center',
      color: '#38BDF8',
    }),
    board.id,
  );

  // Multi-contour PathNode with absolute handleIn/handleOut coordinates
  const c0a = {
    points: [
      { x: 10, y: 10, handleOut: { x: 30, y: 0 } },
      { x: 90, y: 10, handleIn: { x: 70, y: 0 } },
      { x: 50, y: 90 },
    ],
    closed: true,
  };
  const c0b = {
    points: [
      { x: 0, y: 20, handleOut: { x: 25, y: 10 } },
      { x: 100, y: 20, handleIn: { x: 75, y: 10 } },
      { x: 50, y: 100 },
    ],
    closed: true,
  };
  const hole = {
    points: [
      { x: 40, y: 35 },
      { x: 60, y: 35 },
      { x: 50, y: 55 },
    ],
    closed: true,
  };
  const morphNode = store.add(
    {
      ...createRect({ name: 'MorphIcon', position: { x: 400, y: 120 }, size: { width: 100, height: 100 } }),
      type: 'path',
      contours: [c0a, hole],
      points: c0a.points,
      closed: true,
      fills: [{ type: 'solid', color: '#7C5CFF', opacity: 1 }],
      strokes: [{ color: '#38BDF8', width: 2, align: 'center' }],
    } as unknown as PathNode,
    board.id,
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(
    board.id,
    { name: 'Full Parity', trigger: 'click', mode: 'toggle', durationMs: 600 },
    clipId,
  );
  store.updateMotionSettings(
    board.id,
    { durationMs: 220, track: 'reverse' },
    clipId,
  );

  // Hero card: solid <-> gradient fill, outside stroke + shadow, layerBlur, backgroundBlur, cornerRadius, width
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'fill', timeMs: 0, value: '#1E293B' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(
    board.id,
    {
      targetNodeId: card.id,
      channel: 'fill',
      timeMs: 600,
      value: {
        type: 'gradient',
        opacity: 1,
        gradient: { type: 'linear', start: { x: 0, y: 0 }, end: { x: 1, y: 1 } },
        stops: [
          { position: 0, color: '#6366F1', alpha: 1 },
          { position: 1, color: '#EC4899', alpha: 1 },
        ],
      },
    },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'stroke', timeMs: 0, value: 'rgba(34, 197, 94, 0.8)' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'stroke', timeMs: 600, value: '#F59E0B' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'strokeWidth', timeMs: 0, value: 2 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'strokeWidth', timeMs: 600, value: 5 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: card.id, channel: 'shadow', timeMs: 0, value: { color: '#000000', opacity: 0.25, x: 0, y: 4, blur: 10, visible: true } },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: card.id, channel: 'shadow', timeMs: 600, value: { color: '#6366F1', opacity: 0.5, x: 0, y: 16, blur: 32, visible: true } },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'layerBlur', timeMs: 0, value: 0 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'layerBlur', timeMs: 600, value: 8 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'backgroundBlur', timeMs: 0, value: 0 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'backgroundBlur', timeMs: 600, value: 14 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'cornerRadius', timeMs: 0, value: 12 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'cornerRadius', timeMs: 600, value: 32 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'width', timeMs: 0, value: 220 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'width', timeMs: 600, value: 330 }, clipId, 'forward');

  // Custom asymmetric reverse track on card
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'x', timeMs: 0, value: 140 }, clipId, 'reverse');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'x', timeMs: 220, value: 80 }, clipId, 'reverse');

  // Two RTL/emoji text layers sharing the exact same Persian name
  for (const tId of [title1.id, title2.id]) {
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: tId, channel: 'letterSpacing', timeMs: 0, value: 0 }, clipId, 'forward');
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: tId, channel: 'letterSpacing', timeMs: 600, value: 4 }, clipId, 'forward');
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: tId, channel: 'textReveal', timeMs: 0, value: 0 }, clipId, 'forward');
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: tId, channel: 'textReveal', timeMs: 600, value: 100 }, clipId, 'forward');
  }

  // PathNode morphing + stroke + fill
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: morphNode.id, channel: 'path', timeMs: 0, value: [c0a, hole] }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: morphNode.id, channel: 'path', timeMs: 600, value: [c0b, hole] }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: morphNode.id, channel: 'stroke', timeMs: 0, value: '#38BDF8' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: morphNode.id, channel: 'stroke', timeMs: 600, value: '#22C55E' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: morphNode.id, channel: 'strokeWidth', timeMs: 0, value: 2 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: morphNode.id, channel: 'strokeWidth', timeMs: 600, value: 6 }, clipId, 'forward');

  const clip = getMotionClip(store.require(board.id).motion!, clipId);

  // 1) CSS @keyframes
  const css = exportMotionToCssKeyframes(store.nodes, board.id, clip);
  assert.ok(css.includes('letter-spacing: 4px;'), 'CSS must animate letter-spacing');
  assert.ok(css.includes('clip-path: inset(0 0 0 100%);'), 'CSS RTL textReveal must clip from left');
  assert.ok(css.includes('background-image: linear-gradient('), 'CSS must emit linear-gradient');
  assert.ok(css.includes('filter: blur(8px);'), 'CSS must emit layerBlur');
  assert.ok(css.includes('backdrop-filter: blur(14px);'), 'CSS must emit backgroundBlur');

  // 2) Framer Motion (`motion/react`) — full channel parity + custom Return variants + valid TSX AST
  const framer = exportMotionToFramerMotion(store.nodes, board.id, clip);
  assertValidTsSyntax(framer, 'tsx', 'Framer Motion export');
  assert.ok(framer.includes("import { useState } from 'react';"));
  assert.ok(framer.includes("animate={isOpen ? 'forward' : 'reverse'}"));
  assert.ok(framer.includes('"backgroundImage":"linear-gradient('));
  assert.ok(framer.includes('"filter":"blur(8px)"'));
  assert.ok(framer.includes('"backdropFilter":"blur(14px)"'));
  assert.ok(framer.includes('"boxShadow":"0 0 0 5px #F59E0B, 0px 16px 32px rgba(99, 102, 241, 0.5)"'));
  assert.ok(framer.includes('"letterSpacing":4'));
  assert.ok(framer.includes('"clipPath":"inset(0 0 0 100%)"'));
  assert.ok(framer.includes('<motion.svg'));
  assert.ok(framer.includes('<motion.path'));
  assert.ok(framer.includes('"d":"M 0 20 C 25 10, 75 10, 100 20'));
  assert.ok(framer.includes('"duration":0.22'), 'Framer Motion reverse variant must use 220ms reverseDurationMs');

  // 3) GSAP 3 Timeline — full channel parity + companion Reverse timeline + unique textReveal vars + valid TS AST
  const gsap = exportMotionToGsapTimeline(store.nodes, board.id, clip);
  assertValidTsSyntax(gsap, 'ts', 'GSAP export');
  assert.ok(gsap.includes('createFullParityReverseTimeline'), 'GSAP must emit companion reverse timeline');
  assert.ok(gsap.includes('"backgroundImage":"linear-gradient('));
  assert.ok(gsap.includes('"backgroundImage":"none"'), 'GSAP must clear gradient when transitioning from solid');
  assert.ok(gsap.includes('"filter":"blur(8px)"'));
  assert.ok(gsap.includes('"backdropFilter":"blur(14px)"'));
  assert.ok(gsap.includes('"boxShadow":"0 0 0 5px #F59E0B, 0px 16px 32px rgba(99, 102, 241, 0.5)"'));
  assert.ok(gsap.includes('"letterSpacing":4'));
  assert.ok(gsap.includes('"attr":{"d":"M 0 20 C 25 10, 75 10, 100 20'));
  assert.ok(gsap.includes('Array.from("سلام 🚀 EcoCore")'), 'GSAP textReveal must preserve Persian + emoji safely');
  // Unique identifiers for duplicate Persian text layer names
  assert.ok(gsap.includes('__reveal_') && gsap.includes('_0') && gsap.includes('_1'));

  // 4) Lottie v5.7 JSON — PathNode sh morph, TextNode ty:5, animated st & rc.r, rgba() parsing, zero NaN/Infinity
  const lottie = exportMotionToLottieJson(store.nodes, board.id, clip, { fps: 60 });
  const roundTripped = JSON.parse(JSON.stringify(lottie)) as LottieLike;
  assertAllNumbersFinite(lottie);

  interface LottieLike {
    readonly layers: readonly {
      readonly ty: number;
      readonly nm: string;
      readonly ip: number;
      readonly op: number;
      readonly ks: { readonly s: { readonly a: number } };
      readonly t?: { readonly d: { readonly k: readonly { readonly t: number; readonly s: { readonly t: string; readonly j: number; readonly tr: number; readonly fc: readonly number[] } }[] } };
      readonly shapes?: readonly { readonly it: readonly { readonly ty: string; readonly ks?: { readonly a: number; readonly k: unknown }; readonly c?: { readonly a: number; readonly k: readonly { readonly s: readonly number[] }[] }; readonly w?: { readonly a: number }; readonly r?: { readonly a: number } }[] }[];
    }[];
  }

  for (const l of roundTripped.layers) {
    assert.ok(l.op > l.ip, `Layer ${l.nm} must have op > ip`);
  }

  const cardLayer = roundTripped.layers.find((l) => l.nm === 'Hero */ Card')!;
  assert.equal(cardLayer.ty, 4);
  assert.equal(cardLayer.ks.s.a, 1);
  const cardRc = cardLayer.shapes![0]!.it.find((i) => i.ty === 'rc')!;
  assert.equal(cardRc.r!.a, 1, 'Lottie rectangle corner radius must be animated');
  const cardSt = cardLayer.shapes![0]!.it.find((i) => i.ty === 'st')!;
  assert.equal(cardSt.c!.a, 1, 'Lottie stroke color must be animated');
  assert.equal(cardSt.w!.a, 1, 'Lottie stroke width must be animated');
  // Verify rgba(34, 197, 94, 0.8) was parsed accurately (NOT purple fallback!)
  const firstStrokeRgba = cardSt.c!.k[0]!.s;
  assert.ok(Math.abs(firstStrokeRgba[0]! - 34 / 255) < 0.01);
  assert.ok(Math.abs(firstStrokeRgba[1]! - 197 / 255) < 0.01);
  assert.ok(Math.abs(firstStrokeRgba[3]! - 0.8) < 0.01);

  const pathLayer = roundTripped.layers.find((l) => l.nm === 'MorphIcon')!;
  assert.equal(pathLayer.ty, 4);
  const shItems = pathLayer.shapes![0]!.it.filter((i) => i.ty === 'sh');
  assert.equal(shItems.length, 2, 'Multi-contour PathNode must emit 2 sh items');
  assert.equal(shItems[0]!.ks!.a, 1, 'Matching-vertex contour must animate ks');
  const firstShapeKf = (shItems[0]!.ks!.k as readonly { readonly s: readonly { readonly v: readonly [number, number][]; readonly i: readonly [number, number][]; readonly o: readonly [number, number][]; readonly c: boolean }[] }[])[0]!.s[0]!;
  // Verify vertex centered around (50, 50) and out-tangent relative to vertex (30 - 10 = 20, 0 - 10 = -10)
  assert.deepEqual(firstShapeKf.v[0], [-40, -40]);
  assert.deepEqual(firstShapeKf.o[0], [20, -10]);
  assert.equal(firstShapeKf.v.length, firstShapeKf.i.length);
  assert.equal(firstShapeKf.v.length, firstShapeKf.o.length);

  const textLayer = roundTripped.layers.find((l) => l.ty === 5 && l.t!.d.k[l.t!.d.k.length - 1]!.s.t === 'سلام 🚀 EcoCore')!;
  assert.ok(textLayer !== undefined, 'Lottie must emit TextNode as ty: 5 with Persian/emoji text');
  assert.equal(textLayer.t!.d.k[0]!.s.j, 1, 'RTL right-aligned text must use Lottie j=1');
  assert.equal(textLayer.t!.d.k[0]!.s.fc.length, 3, 'Lottie text fc must be 3-component RGB');
  assert.ok(textLayer.t!.d.k.length >= 3, 'Lottie textReveal/letterSpacing must emit multiple t.d.k keyframes');
  assert.equal(textLayer.t!.d.k[0]!.s.t, '', 'Text reveal starts empty at 0%');
  assert.equal(textLayer.t!.d.k[textLayer.t!.d.k.length - 1]!.s.tr, Math.round((4 / 20) * 1000), 'Lottie tracking maps 4px/20px -> 200');
});

test('Phase 1 Edge Cases: zero-size node, mismatched path morph fallback, and reversePresetBlocks-only Framer variants', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Edge Stage', position: { x: 0, y: 0 }, size: { width: 400, height: 300 }, isArtboard: true }),
    store.rootId,
  );
  const zeroBox = store.add(
    createRect({ name: 'ZeroBox', position: { x: 20, y: 20 }, size: { width: 0, height: 0 } }),
    board.id,
  );
  const triContour = {
    points: [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 25, y: 50 },
    ],
    closed: true,
  };
  const quadContour = {
    points: [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 50 },
      { x: 0, y: 50 },
    ],
    closed: true,
  };
  const mismatchPath = store.add(
    {
      ...createRect({ name: 'MismatchPath', position: { x: 100, y: 100 }, size: { width: 50, height: 50 } }),
      type: 'path',
      contours: [triContour],
      points: triContour.points,
      closed: true,
      fills: [],
      strokes: [{ color: '#FFFFFF', width: 2, align: 'center' }],
    } as unknown as PathNode,
    board.id,
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(board.id, { name: 'EdgeClip', trigger: 'click', mode: 'toggle', durationMs: 300 }, clipId);
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: zeroBox.id, channel: 'width', timeMs: 0, value: 0 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: zeroBox.id, channel: 'width', timeMs: 300, value: 80 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: mismatchPath.id, channel: 'path', timeMs: 0, value: [triContour] }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: mismatchPath.id, channel: 'path', timeMs: 300, value: [quadContour] }, clipId, 'forward');
  applyPresetBlockToStore(store, {
    targetNodeId: board.id,
    layerNodeId: zeroBox.id,
    clipId,
    track: 'reverse',
    presetId: 'fade-out',
    startMs: 0,
    mode: 'drop',
  });

  const clip = getMotionClip(store.require(board.id).motion!, clipId);
  const lottie = exportMotionToLottieJson(store.nodes, board.id, clip);
  assertAllNumbersFinite(lottie);

  const mismatchLayer = lottie.layers.find((l) => l.nm === 'MismatchPath') as {
    shapes: { it: { ty: string; ks?: { a: number }; o?: { k: number } }[] }[];
  };
  const sh = mismatchLayer.shapes[0]!.it.find((i) => i.ty === 'sh')!;
  assert.equal(sh.ks!.a, 0, 'Mismatched contour vertex count must fall back cleanly to static shape');
  const fl = mismatchLayer.shapes[0]!.it.find((i) => i.ty === 'fl')!;
  assert.equal(fl.o!.k, 0, 'Unfilled stroked PathNode must export Lottie fill opacity 0');

  const framer = exportMotionToFramerMotion(store.nodes, board.id, clip);
  assertValidTsSyntax(framer, 'tsx', 'Edge Framer Motion export');
  assert.ok(framer.includes('variants={'), 'reversePresetBlocks-only clip must emit Framer variants');

  const gsap = exportMotionToGsapTimeline(store.nodes, board.id, clip);
  assertValidTsSyntax(gsap, 'ts', 'Edge GSAP export');
  assert.ok(gsap.includes('createEdgeClipReverseTimeline'));
});

test('Phase 2: Pivot / Anchor Point invariance math, bar preservation, and persistence', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Stage', position: { x: 0, y: 0 }, size: { width: 400, height: 300 }, isArtboard: true }),
    store.rootId,
  );
  const arm = store.add(
    createRect({ name: 'Arm', position: { x: 100, y: 80 }, size: { width: 120, height: 40 } }),
    board.id,
  );

  // Verify exact world-space pivot invariance across 0°, 45°, 90°, 180° for multiple anchors.
  const anchors = [
    { x: 0, y: 0 },
    { x: 1, y: 1 },
    { x: 0.25, y: 0.75 },
  ];
  const anglesDeg = [0, 45, 90, 180];
  for (const anchor of anchors) {
    const restWorld = {
      x: arm.position.x + anchor.x * arm.size.width,
      y: arm.position.y + anchor.y * arm.size.height,
    };
    for (const deg of anglesDeg) {
      const rotated = applyPivotRotationCompensation(
        { ...arm, rotation: (deg * Math.PI) / 180 },
        anchor,
      );
      const localPt = { x: anchor.x * arm.size.width, y: anchor.y * arm.size.height };
      const worldPt = applyToPoint(localMatrix(rotated), localPt);
      assert.ok(
        Math.abs(worldPt.x - restWorld.x) < 1e-9 && Math.abs(worldPt.y - restWorld.y) < 1e-9,
        `Anchor (${anchor.x},${anchor.y}) drifted at ${deg}°: got (${worldPt.x},${worldPt.y}) vs (${restWorld.x},${restWorld.y})`,
      );
    }
  }

  // setMotionLayerBar must preserve anchorPoint and autoOrient when updating inMs/outMs/solo/hidden.
  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.setMotionLayerBar(board.id, arm.id, { anchorPoint: { x: 0, y: 0 }, autoOrient: true }, clipId);
  store.setMotionLayerBar(board.id, arm.id, { inMs: 100, outMs: 500, solo: true }, clipId);

  const savedBar = getMotionClip(store.require(board.id).motion!, clipId).layerBars?.[arm.id];
  assert.deepEqual(savedBar?.anchorPoint, { x: 0, y: 0 });
  assert.equal(savedBar?.autoOrient, true);
  assert.equal(savedBar?.inMs, 100);
  assert.equal(savedBar?.outMs, 500);
  assert.equal(savedBar?.solo, true);

  // Persistence round-trip preserves anchorPoint, autoOrient, AND solo!
  const reloaded = loadDocument(saveDocument(store.document));
  const reloadedBar = getMotionClip(reloaded.nodes[board.id]!.motion!, clipId).layerBars?.[arm.id];
  assert.deepEqual(reloadedBar?.anchorPoint, { x: 0, y: 0 });
  assert.equal(reloadedBar?.autoOrient, true);
  assert.equal(reloadedBar?.solo, true);
});

test('Phase 2: Spatial Bezier handles curve trajectory, analytical tangent matches finite difference, Auto-Orient works cleanly', () => {
  const seg = evaluateSpatialBezierSegment(
    { x: 0, y: 0 },
    { x: 200, y: 0 },
    { x: 0, y: -120 },
    { x: 0, y: -120 },
    0.5,
  );
  // Straight midpoint would be (100, 0); curved arc must lift well above y = 0.
  assert.ok(Math.abs(seg.x - 100) < 1e-6);
  assert.ok(seg.y < -60, `Expected arched spatial midpoint y < -60, got ${seg.y}`);

  // Analytical tangent matches central finite difference.
  const eps = 1e-4;
  const pMinus = evaluateSpatialBezierSegment({ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 0, y: -120 }, { x: 0, y: -120 }, 0.35 - eps);
  const pPlus = evaluateSpatialBezierSegment({ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 0, y: -120 }, { x: 0, y: -120 }, 0.35 + eps);
  const pAt = evaluateSpatialBezierSegment({ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 0, y: -120 }, { x: 0, y: -120 }, 0.35);
  const fdAngle = Math.atan2(pPlus.y - pMinus.y, pPlus.x - pMinus.x);
  const anaAngle = Math.atan2(pAt.dy, pAt.dx);
  assert.ok(Math.abs(anaAngle - fdAngle) < 1e-4);

  // Store integration + persistence + overlay anchors + autoOrient evaluation.
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Stage', position: { x: 0, y: 0 }, size: { width: 500, height: 300 }, isArtboard: true }),
    store.rootId,
  );
  const rocket = store.add(
    createRect({ name: 'Rocket', position: { x: 40, y: 150 }, size: { width: 40, height: 20 } }),
    board.id,
  );
  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(board.id, { name: 'Orbit', durationMs: 400 }, clipId);
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: rocket.id, channel: 'x', timeMs: 0, value: 40, spatialOut: { x: 0, y: -120 } },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: rocket.id, channel: 'y', timeMs: 0, value: 150, spatialOut: { x: 0, y: -120 } },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: rocket.id, channel: 'x', timeMs: 400, value: 340, easing: 'linear', spatialIn: { x: 0, y: -120 } },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: rocket.id, channel: 'y', timeMs: 400, value: 150, easing: 'linear', spatialIn: { x: 0, y: -120 } },
    clipId,
    'forward',
  );
  store.setMotionLayerBar(board.id, rocket.id, { autoOrient: true }, clipId);

  const reloaded = loadDocument(saveDocument(store.document));
  const clip = getMotionClip(reloaded.nodes[board.id]!.motion!, clipId);
  const midEval = evaluateMotionClipAtTime(reloaded.nodes, board.id, clip, 'forward', 200);
  const rMid = midEval[rocket.id]!;
  assert.ok(rMid.position.y < 100, `Rocket must arch upward along spatial curve, got y=${rMid.position.y}`);
  assert.ok(Number.isFinite(rMid.rotation));

  // Near t=0, rocket launches straight up (tangent ≈ -π/2).
  const startEval = evaluateMotionClipAtTime(reloaded.nodes, board.id, clip, 'forward', 20);
  assert.ok(startEval[rocket.id]!.rotation < -0.7, `Expected upward auto-orient near start, got ${startEval[rocket.id]!.rotation}`);

  // sampleLayerMotionPaths exposes spatial handles for canvas overlay.
  const paths = sampleLayerMotionPaths(reloaded.nodes, board.id, clip, 'forward', [rocket.id], 20);
  assert.equal(paths.length, 1);
  assert.ok(paths[0]!.keyframeAnchors[0]!.spatialOutWorld !== undefined);
  assert.ok(paths[0]!.keyframeAnchors[1]!.spatialInWorld !== undefined);

  // Zero-delta safety check (never NaN/Infinity; returns null when no x/y tracks exist).
  const xTr = clip.channelTracks?.find((t) => t.channel === 'x');
  const yTr = clip.channelTracks?.find((t) => t.channel === 'y');
  const staticSp = sampleSpatialPositionAndTangent(undefined, undefined, 10, 20, 0);
  assert.equal(staticSp, null);
  assert.ok(xTr && yTr);

  // All 4 exporters produce valid outputs with Pivot + Spatial + Auto-Orient.
  const css = exportMotionToCssKeyframes(reloaded.nodes, board.id, clip);
  assert.ok(css.includes('rotate('), 'CSS autoOrient must emit rotate() stops');
  const framer = exportMotionToFramerMotion(reloaded.nodes, board.id, clip);
  assertValidTsSyntax(framer, 'tsx', 'Phase 2 Spatial Framer export');
  const gsap = exportMotionToGsapTimeline(reloaded.nodes, board.id, clip);
  assertValidTsSyntax(gsap, 'ts', 'Phase 2 Spatial GSAP export');
  const lottie = exportMotionToLottieJson(reloaded.nodes, board.id, clip);
  assertAllNumbersFinite(lottie);
  const layer0 = lottie.layers[0] as { ao?: number; ks: { p: { k: { to?: number[]; ti?: number[] }[] } } };
  assert.equal(layer0.ao, 1, 'Lottie must set ao: 1 when autoOrient is enabled');
  assert.ok(Array.isArray(layer0.ks.p.k[0]?.to) && Array.isArray(layer0.ks.p.k[0]?.ti), 'Lottie must emit spatial to/ti tangents');
});

test('Phase 2: Trim Paths math, persistence, clamping, zero-length safety, and 4-exporter parity', () => {
  // Contour arc length check (200px horizontal segment).
  const lineContours = [{ points: [{ x: 0, y: 10 }, { x: 200, y: 10 }], closed: false }];
  assert.ok(Math.abs(computeContoursLength(lineContours) - 200) < 1e-6);

  // resolveTrimDashPattern edge cases.
  assert.equal(resolveTrimDashPattern(200, 0, 100, 0).mode, 'full');
  assert.equal(resolveTrimDashPattern(200, 50, 50, 0).mode, 'empty');
  assert.equal(resolveTrimDashPattern(0, 0, 50, 0).mode, 'empty');
  const swapped = resolveTrimDashPattern(200, 75, 25, 0);
  assert.equal(swapped.mode, 'trimmed');
  assert.ok(Math.abs(swapped.dashArray[0] - 100) < 1e-6, 'Swapped start/end must measure 50% (100px)');
  assert.ok(Number.isFinite(swapped.dashOffset));

  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Stage', position: { x: 0, y: 0 }, size: { width: 400, height: 300 }, isArtboard: true }),
    store.rootId,
  );
  const strokePath = store.add(
    {
      id: 'trim-path-1',
      name: 'Signature',
      parent: board.id,
      children: [],
      position: { x: 50, y: 50 },
      size: { width: 200, height: 20 },
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      type: 'path',
      contours: lineContours,
      points: lineContours[0]!.points,
      closed: false,
      fills: [],
      strokes: [{ color: '#38BDF8', width: 4, align: 'center' }],
      trimStart: 0,
      trimEnd: 100,
      trimOffset: 0,
    } as unknown as PathNode,
    board.id,
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(board.id, { name: 'TrimClip', durationMs: 600 }, clipId);
  store.setMotionLayerBar(board.id, strokePath.id, { anchorPoint: { x: 0, y: 0.5 } }, clipId);
  // Out-of-range trimEnd/trimStart must clamp to 0..100.
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: strokePath.id, channel: 'trimStart', timeMs: 0, value: -20 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: strokePath.id, channel: 'trimEnd', timeMs: 0, value: 15 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: strokePath.id, channel: 'trimEnd', timeMs: 600, value: 140, easing: 'linear' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: strokePath.id, channel: 'trimOffset', timeMs: 0, value: 0 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: strokePath.id, channel: 'trimOffset', timeMs: 600, value: 180, easing: 'linear' }, clipId, 'forward');

  const reloaded = loadDocument(saveDocument(store.document));
  const clip = getMotionClip(reloaded.nodes[board.id]!.motion!, clipId);
  const ev0 = evaluateMotionClipAtTime(reloaded.nodes, board.id, clip, 'forward', 0)[strokePath.id] as PathNode;
  const evMid = evaluateMotionClipAtTime(reloaded.nodes, board.id, clip, 'forward', 300)[strokePath.id] as PathNode;
  const evEnd = evaluateMotionClipAtTime(reloaded.nodes, board.id, clip, 'forward', 600)[strokePath.id] as PathNode;
  assert.equal(ev0.trimStart, 0, 'trimStart must clamp below 0');
  assert.equal(ev0.trimEnd, 15);
  assert.equal(evEnd.trimEnd, 100, 'trimEnd must clamp above 100');
  assert.ok(Math.abs((evMid.trimEnd ?? 0) - 57.5) < 1e-6);
  assert.ok(Math.abs((evMid.trimOffset ?? 0) - 90) < 1e-6);

  // CSS export: transform-origin + stroke-dasharray + stroke-dashoffset.
  const css = exportMotionToCssKeyframes(reloaded.nodes, board.id, clip);
  assert.ok(css.includes('transform-origin: 0% 50%;'));
  assert.ok(css.includes('stroke-dasharray:'));
  assert.ok(css.includes('stroke-dashoffset:'));

  // Framer Motion export: valid TSX + style transformOrigin + pathLength + pathOffset.
  const framer = exportMotionToFramerMotion(reloaded.nodes, board.id, clip);
  assertValidTsSyntax(framer, 'tsx', 'Phase 2 Trim Framer export');
  assert.ok(framer.includes('transformOrigin: "0% 50%"'));
  assert.ok(framer.includes('"pathLength"'));
  assert.ok(framer.includes('"pathOffset"'));

  // GSAP export: valid TS + transformOrigin + strokeDasharray + strokeDashoffset.
  const gsap = exportMotionToGsapTimeline(reloaded.nodes, board.id, clip);
  assertValidTsSyntax(gsap, 'ts', 'Phase 2 Trim GSAP export');
  assert.ok(gsap.includes('transformOrigin: "0% 50%"'));
  assert.ok(gsap.includes('"strokeDasharray"'));
  assert.ok(gsap.includes('"strokeDashoffset"'));

  // Lottie v5.7 export: native ty: 'tm' Trim Paths modifier before ty: 'st' + shifted ks.a + finite numbers.
  const lottie = exportMotionToLottieJson(reloaded.nodes, board.id, clip);
  assertAllNumbersFinite(lottie);
  const pathLayer = lottie.layers[0] as {
    ks: { a: { k: number[] } };
    shapes: { it: { ty: string; e?: { a: number } }[] }[];
  };
  assert.deepEqual(pathLayer.ks.a.k, [-100, 0, 0], 'Lottie anchor must shift to [-w/2, 0, 0] for {0, 0.5}');
  const items = pathLayer.shapes[0]!.it;
  const tmIdx = items.findIndex((i) => i.ty === 'tm');
  const stIdx = items.findIndex((i) => i.ty === 'st');
  assert.ok(tmIdx >= 0 && stIdx > tmIdx, 'Lottie must emit ty: tm before ty: st');
  assert.equal(items[tmIdx]!.e!.a, 1, 'Lottie Trim End must be animated');
});

test('EcoMotion Phase 3: Timeline Markers — CRUD, undo/redo, sorting, persistence, Lottie & GSAP export', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'MarkerBoard',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
      fills: [{ type: 'solid', color: '#111827', opacity: 1 }],
    }),
    store.rootId,
  );
  const box = store.add(
    createRect({
      name: 'Card',
      position: { x: 40, y: 40 },
      size: { width: 100, height: 60 },
      fills: [{ type: 'solid', color: '#3B82F6', opacity: 1 }],
    }),
    board.id,
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(board.id, { name: 'MarkerClip', durationMs: 1000 }, clipId);
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: box.id, channel: 'opacity', timeMs: 0, value: 0 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: box.id, channel: 'opacity', timeMs: 1000, value: 1 }, clipId, 'forward');

  // Add out-of-order markers and confirm chronological sorting.
  const idLate = store.addMotionMarker(board.id, { timeMs: 750, label: 'Outro', color: '#f59e0b' }, clipId);
  const idEarly = store.addMotionMarker(board.id, { timeMs: 250, label: 'Reveal' }, clipId);
  assert.ok(idLate !== null && idEarly !== null);
  let clip = getMotionClip(store.document.nodes[board.id]!.motion!, clipId);
  assert.deepEqual(
    clip.markers?.map((m) => [m.label, m.timeMs]),
    [
      ['Reveal', 250],
      ['Outro', 750],
    ],
  );

  // Update marker timeMs past Outro -> must re-sort.
  store.updateMotionMarker(board.id, idEarly!, { timeMs: 900, label: 'Finale' }, clipId);
  clip = getMotionClip(store.document.nodes[board.id]!.motion!, clipId);
  assert.deepEqual(
    clip.markers?.map((m) => [m.label, m.timeMs]),
    [
      ['Outro', 750],
      ['Finale', 900],
    ],
  );

  // Undo update restores original sort & label.
  store.undo();
  clip = getMotionClip(store.document.nodes[board.id]!.motion!, clipId);
  assert.deepEqual(
    clip.markers?.map((m) => [m.label, m.timeMs]),
    [
      ['Reveal', 250],
      ['Outro', 750],
    ],
  );

  // Redo, persist, reload, and verify markers survive round-trip.
  store.redo();
  const reloaded = loadDocument(saveDocument(store.document));
  const reloadedClip = getMotionClip(reloaded.nodes[board.id]!.motion!, clipId);
  assert.deepEqual(
    reloadedClip.markers?.map((m) => [m.label, m.timeMs]),
    [
      ['Outro', 750],
      ['Finale', 900],
    ],
  );

  // Lottie markers export + finite check.
  const lottie = exportMotionToLottieJson(reloaded.nodes, board.id, reloadedClip);
  assertAllNumbersFinite(lottie);
  assert.equal(lottie.markers?.length, 2);
  assert.equal(lottie.markers?.[0]?.cm, 'Outro');
  assert.equal(lottie.markers?.[1]?.cm, 'Finale');

  // GSAP labels export + TS syntax check.
  const gsap = exportMotionToGsapTimeline(reloaded.nodes, board.id, reloadedClip);
  assertValidTsSyntax(gsap, 'ts', 'Phase 3 Markers GSAP export');
  assert.ok(gsap.includes('tl.addLabel("Outro", 0.75);'));
  assert.ok(gsap.includes('tl.addLabel("Finale", 0.9);'));

  // Remove markers & undo/redo cleanly (rapid identical deletes coalesce into one undo step).
  store.removeMotionMarker(board.id, idLate!, clipId);
  store.removeMotionMarker(board.id, idEarly!, clipId);
  assert.equal(getMotionClip(store.document.nodes[board.id]!.motion!, clipId).markers, undefined);
  store.undo();
  assert.equal(getMotionClip(store.document.nodes[board.id]!.motion!, clipId).markers?.length, 2);
  store.redo();
  assert.equal(getMotionClip(store.document.nodes[board.id]!.motion!, clipId).markers, undefined);
});

test('EcoMotion Phase 3: Hold (Step) keyframes — engine sampling, spatial bezier, undo/redo, persistence & 4 exporters', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'HoldBoard',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
      fills: [{ type: 'solid', color: '#0F172A', opacity: 1 }],
    }),
    store.rootId,
  );
  const dot = store.add(
    createEllipse({
      name: 'Dot',
      position: { x: 20, y: 30 },
      size: { width: 40, height: 40 },
      fills: [{ type: 'solid', color: '#F59E0B', opacity: 1 }],
    }),
    board.id,
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(board.id, { name: 'HoldClip', durationMs: 1000 }, clipId);

  // Hold on x, y (with spatial curve tangents that MUST be bypassed while held!), and rotation.
  const kx0 = store.upsertMotionChannelKeyframe(
    board.id,
    {
      targetNodeId: dot.id,
      channel: 'x',
      timeMs: 0,
      value: 20,
      hold: true,
      spatialOut: { x: 120, y: -80 },
    },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: dot.id, channel: 'x', timeMs: 500, value: 220, spatialIn: { x: -40, y: 50 } },
    clipId,
    'forward',
  );
  const ky0 = store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: dot.id, channel: 'y', timeMs: 0, value: 30, hold: true },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: dot.id, channel: 'y', timeMs: 500, value: 180 },
    clipId,
    'forward',
  );
  const kr0 = store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: dot.id, channel: 'rotation', timeMs: 0, value: 0 },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: dot.id, channel: 'rotation', timeMs: 500, value: Math.PI / 2 },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: dot.id, channel: 'rotation', timeMs: 1000, value: Math.PI, easing: 'linear' },
    clipId,
    'forward',
  );

  // Toggle Hold ON via setMotionKeyframeHold + undo/redo check.
  const rotTrack = getMotionClip(store.document.nodes[board.id]!.motion!, clipId).channelTracks!.find(
    (t) => t.channel === 'rotation',
  )!;
  store.setMotionKeyframeHold(board.id, rotTrack.id, kr0!, true, clipId, 'forward');
  assert.equal(
    getMotionClip(store.document.nodes[board.id]!.motion!, clipId).channelTracks!.find(
      (t) => t.channel === 'rotation',
    )!.keyframes[0]!.hold,
    true,
  );
  store.undo();
  assert.equal(
    getMotionClip(store.document.nodes[board.id]!.motion!, clipId).channelTracks!.find(
      (t) => t.channel === 'rotation',
    )!.keyframes[0]!.hold,
    undefined,
  );
  store.redo();

  // Persistence round-trip preserves hold flags.
  const reloaded = loadDocument(saveDocument(store.document));
  const clip = getMotionClip(reloaded.nodes[board.id]!.motion!, clipId);
  const xTrack = clip.channelTracks!.find((t) => t.channel === 'x')!;
  const yTrack = clip.channelTracks!.find((t) => t.channel === 'y')!;
  const rTrack = clip.channelTracks!.find((t) => t.channel === 'rotation')!;
  assert.equal(sampleChannelTrackAtTime(rTrack, 0), 0);
  assert.equal(sampleChannelTrackAtTime(rTrack, 250), 0, 'Hold must keep start value mid-segment');
  assert.equal(sampleChannelTrackAtTime(rTrack, 499), 0, 'Hold must keep start value right before jump');
  assert.equal(sampleChannelTrackAtTime(rTrack, 500), Math.PI / 2, 'Hold must snap cleanly at next keyframe');
  assert.ok(Math.abs(Number(sampleChannelTrackAtTime(rTrack, 750)) - (Math.PI * 3) / 4) < 1e-6, 'Non-hold segment interpolates smoothly');

  // Spatial position & tangent must hold without sweeping curve.
  const spatialMid = sampleSpatialPositionAndTangent(xTrack, yTrack, 250, 20, 30);
  assert.ok(spatialMid !== null);
  assert.equal(spatialMid.x, 20);
  assert.equal(spatialMid.y, 30);
  assert.equal(spatialMid.hasCurve, false);

  // CSS export: emits steps(1, end).
  const css = exportMotionToCssKeyframes(reloaded.nodes, board.id, clip);
  assert.ok(css.includes('animation-timing-function: steps(1, end);'), 'CSS export must emit steps(1, end) for Hold segments');

  // Framer Motion export: duplicates pre-jump stop (t1 - 1) and compiles cleanly as TSX.
  const framer = exportMotionToFramerMotion(reloaded.nodes, board.id, clip);
  assertValidTsSyntax(framer, 'tsx', 'Phase 3 Hold Framer export');
  assert.ok(framer.includes('0.499'), 'Framer Motion export must insert a pre-jump stop at 499ms / 1000ms = 0.499');

  // GSAP export: emits tl.set(...) for Hold segments and compiles cleanly as TS.
  const gsap = exportMotionToGsapTimeline(reloaded.nodes, board.id, clip);
  assertValidTsSyntax(gsap, 'ts', 'Phase 3 Hold GSAP export');
  assert.ok(gsap.includes('tl.set(q(') && gsap.includes('"rotation":90'), 'GSAP export must emit tl.set for Hold jump');

  // Lottie export: emits h: 1 without o/i/to/ti tangents on Hold segment.
  const lottie = exportMotionToLottieJson(reloaded.nodes, board.id, clip);
  assertAllNumbersFinite(lottie);
  const dotLayer = lottie.layers[0] as {
    ks: {
      p: { k: { h?: number; o?: unknown; i?: unknown; to?: unknown; ti?: unknown }[] };
      r: { k: { h?: number; o?: unknown; i?: unknown }[] };
    };
  };
  assert.equal(dotLayer.ks.p.k[0]?.h, 1, 'Lottie position Hold keyframe must emit h: 1');
  assert.equal(dotLayer.ks.p.k[0]?.o, undefined, 'Lottie Hold keyframe must omit o tangent');
  assert.equal(dotLayer.ks.p.k[0]?.to, undefined, 'Lottie Hold keyframe must omit spatial to tangent');
  assert.equal(dotLayer.ks.r.k[0]?.h, 1, 'Lottie rotation Hold keyframe must emit h: 1');

  // Suppress unused variable warnings for created keyframe IDs.
  assert.ok(kx0 !== null && ky0 !== null);
});

test('EcoMotion Phase 3: Clip playbackRate — clamping, runtime speed scaling, persistence & 4 exporters', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'RateBoard',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
      fills: [{ type: 'solid', color: '#111827', opacity: 1 }],
    }),
    store.rootId,
  );
  const bar = store.add(
    createRect({
      name: 'Bar',
      position: { x: 0, y: 100 },
      size: { width: 100, height: 24 },
      fills: [{ type: 'solid', color: '#10B981', opacity: 1 }],
    }),
    board.id,
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(board.id, { name: 'RateClip', durationMs: 1000, trigger: 'auto' }, clipId);
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: bar.id, channel: 'x', timeMs: 0, value: 0 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: bar.id, channel: 'x', timeMs: 1000, value: 200, easing: 'linear' }, clipId, 'forward');

  // Clamp check above 5 and below 0.1.
  store.updateMotionSettings(board.id, { playbackRate: 99 }, clipId);
  assert.equal(resolveClipPlaybackRate(getMotionClip(store.document.nodes[board.id]!.motion!, clipId)), 5);
  store.updateMotionSettings(board.id, { playbackRate: 0.01 }, clipId);
  assert.equal(resolveClipPlaybackRate(getMotionClip(store.document.nodes[board.id]!.motion!, clipId)), 0.1);

  // Set 2x speed, persist, reload, and verify runtime advances twice as fast.
  store.updateMotionSettings(board.id, { playbackRate: 2 }, clipId);
  const reloaded = loadDocument(saveDocument(store.document));
  const clip2x = getMotionClip(reloaded.nodes[board.id]!.motion!, clipId);
  assert.equal(resolveClipPlaybackRate(clip2x), 2);

  let runtimes2x = createInitialMotionRuntimes(reloaded.nodes, board.id, 0);
  for (const t of [50, 100, 150, 200, 250]) {
    runtimes2x = advanceMotionRuntimes(reloaded.nodes, runtimes2x, t).runtimes;
  }
  const rt2x = runtimes2x[board.id]!.clipStates![clipId]!;
  assert.ok(Math.abs(rt2x.currentMs - 500) < 1e-6, `At 2x speed, 250ms real time must advance 500ms (got ${rt2x.currentMs})`);

  // CSS export duration halved (1000ms -> 500ms).
  const css2x = exportMotionToCssKeyframes(reloaded.nodes, board.id, clip2x);
  assert.ok(css2x.includes('500ms'), 'CSS export at 2x must emit 500ms duration');

  // Framer Motion export duration halved (1s -> 0.5s) and times stay normalized in [0, 1].
  const framer2x = exportMotionToFramerMotion(reloaded.nodes, board.id, clip2x);
  assertValidTsSyntax(framer2x, 'tsx', 'Phase 3 Rate Framer export');
  assert.ok(framer2x.includes('"duration":0.5'), 'Framer Motion export at 2x must emit "duration":0.5');
  const timesMatch = framer2x.match(/"times":\[([^\]]+)\]/);
  if (timesMatch !== null) {
    const nums = timesMatch[1]!.split(',').map((s) => Number(s.trim()));
    for (const n of nums) {
      assert.ok(n >= 0 && n <= 1, `Framer times stop must stay in [0, 1], got ${n}`);
    }
  }

  // Lottie export frame count halved (60 frames -> 30 frames).
  const lottie2x = exportMotionToLottieJson(reloaded.nodes, board.id, clip2x);
  assertAllNumbersFinite(lottie2x);
  assert.equal(lottie2x.op, 30, 'Lottie export at 2x speed must halve op from 60 to 30 frames');

  // GSAP export emits tl.timeScale(2).
  const gsap2x = exportMotionToGsapTimeline(reloaded.nodes, board.id, clip2x);
  assertValidTsSyntax(gsap2x, 'ts', 'Phase 3 Rate GSAP export');
  assert.ok(gsap2x.includes('tl.timeScale(2);'), 'GSAP export at 2x must emit tl.timeScale(2);');

  // Verify 0.5x speed runs at half pace across realistic 50ms ticks.
  store.updateMotionSettings(board.id, { playbackRate: 0.5 }, clipId);
  let runtimesSlow = createInitialMotionRuntimes(store.document.nodes, board.id, 0);
  for (const t of [50, 100, 150, 200, 250, 300, 350, 400]) {
    runtimesSlow = advanceMotionRuntimes(store.document.nodes, runtimesSlow, t).runtimes;
  }
  assert.ok(Math.abs(runtimesSlow[board.id]!.clipStates![clipId]!.currentMs - 200) < 1e-6);
});


