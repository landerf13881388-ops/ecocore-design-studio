import { describe, expect, it } from 'vitest';
import {
  advanceMotionRuntimes,
  bezierEllipseContour,
  collectFrameMotionNodes,
  collectMotionHotspots,
  composeFrameWithMotion,
  createEllipse,
  createFrame,
  createInitialMotionRuntimes,
  createRect,
  DocumentStore,
  duplicateRoots,
  evaluateMotionAtTime,
  findOwningMotionNode,
  getMotionClips,
  hasInteractiveMotionTrigger,
  loadDocument,
  resolveMotionHitNode,
  saveDocument,
  triggerMotionRuntime,
} from '../index';
import type { MotionNodeRuntime, NodeId, PathNode, RectNode } from '../index';

function buildSwitchScene() {
  const store = new DocumentStore();
  const artboard = store.add(
    createFrame({
      name: 'Screen 1',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 390, height: 844 },
      fills: [{ type: 'solid', color: '#0F172A', opacity: 1 }],
    }),
    store.rootId,
  );
  const pill = store.add(
    createRect({
      name: 'Track',
      position: { x: 120, y: 200 },
      size: { width: 120, height: 60 },
      cornerRadius: 30,
      fills: [{ type: 'solid', color: '#334155', opacity: 1 }],
    }),
    artboard.id,
  );
  const knob = store.add(
    createEllipse({
      name: 'Knob',
      position: { x: 126, y: 206 },
      size: { width: 48, height: 48 },
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
    }),
    artboard.id,
  );
  return { store, artboard, pill, knob };
}

function stepRuntimesBy(
  store: DocumentStore,
  runtimes: Readonly<Record<NodeId, MotionNodeRuntime>>,
  startMs: number,
  deltaMs: number,
  stepSize = 50,
): { runtimes: Readonly<Record<NodeId, MotionNodeRuntime>>; nowMs: number; anyPlaying: boolean } {
  let cur = runtimes;
  let t = startMs;
  let anyPlaying = false;
  const target = startMs + deltaMs;
  while (t < target) {
    t = Math.min(target, t + stepSize);
    const res = advanceMotionRuntimes(store.nodes, cur, t);
    cur = res.runtimes;
    anyPlaying = res.anyPlaying;
  }
  return { runtimes: cur, nowMs: t, anyPlaying };
}

describe('In-Place Keyframe Motion Timeline (v57.0)', () => {
  it('auto-groups multi-selection in-place with 2 default keyframes and zero extra artboards', () => {
    const { store, artboard, pill, knob } = buildSwitchScene();

    const created = store.createMotionTimelineForSelection([pill.id, knob.id]);
    const motionNode = store.nodes[created.nodeId];

    expect(motionNode).toBeDefined();
    expect(motionNode?.type).toBe('group');
    expect(motionNode?.parent).toBe(artboard.id);
    expect(motionNode?.motion).toBeDefined();
    expect(motionNode?.motion?.trigger).toBe('click');
    expect(motionNode?.motion?.mode).toBe('toggle');
    expect(motionNode?.motion?.keyframes.map((k) => [k.name, k.timeMs])).toEqual([
      ['Start', 0],
      ['End', 300],
    ]);

    // Still only 1 artboard in the document (no pasteboard clutter or duplicate screens)
    const rootChildren = store.nodes[store.rootId]?.children ?? [];
    expect(rootChildren).toEqual([artboard.id]);

    // Descendants resolve cleanly to the owning motion group
    expect(findOwningMotionNode(store.nodes, knob.id)).toBe(created.nodeId);
    expect(collectFrameMotionNodes(store.nodes, artboard.id)).toEqual([created.nodeId]);

    // Undo removes the timeline and ungroups cleanly; Redo restores it
    store.undo();
    expect(store.nodes[created.nodeId]).toBeUndefined();
    expect(collectFrameMotionNodes(store.nodes, artboard.id)).toEqual([]);
    store.redo();
    expect(store.nodes[created.nodeId]?.motion?.keyframes.length).toBe(2);
  });

  it('morphs a 3-keyframe liquid water-droplet switch (Ellipse -> Node-Edited Path -> Ellipse)', () => {
    const { store, pill, knob } = buildSwitchScene();
    const { nodeId: switchId, timeline } = store.createMotionTimelineForSelection([
      pill.id,
      knob.id,
    ]);
    const kfStart = timeline.keyframes[0]!;
    const kfEnd = timeline.keyframes[1]!;

    // 1. Add middle keyframe at 150ms ("Droplet") and Node-Edit the knob into a droplet Path
    const kfMid = store.addMotionKeyframe(switchId, {
      name: 'Droplet',
      timeMs: 150,
      easing: 'ease-in-out',
    });
    store.applyMotionKeyframeToScene(switchId, kfMid.id, 'forward', kfStart.id, 'forward');

    // Convert Ellipse knob to Path (same NodeId!) and pull right anchor out like a water droplet
    const liveKnob = store.nodes[knob.id]!;
    const converted = store.convertToPath(knob.id, [bezierEllipseContour(liveKnob)]);
    expect(converted.id).toBe(knob.id);
    const droplet = store.nodes[knob.id] as PathNode;
    expect(droplet.type).toBe('path');
    const pulledPoints = droplet.points.map((pt, idx) =>
      idx === 1 ? { ...pt, x: pt.x + 28 } : pt,
    );
    store.update(knob.id, {
      position: { x: droplet.position.x + 24, y: droplet.position.y },
      points: pulledPoints,
      contours: [{ points: pulledPoints, closed: true }],
    });
    store.syncActiveMotionKeyframe(switchId, kfMid.id, 'forward');

    // 2. Switch to End (300ms): knob returns to circle on the right, track turns green
    store.applyMotionKeyframeToScene(switchId, kfEnd.id, 'forward', kfMid.id, 'forward');
    const knobAtEnd = store.nodes[knob.id]!;
    expect(knobAtEnd.type).toBe('ellipse');
    store.update(knob.id, {
      position: { x: knobAtEnd.position.x + 60, y: knobAtEnd.position.y },
    });
    store.update(pill.id, {
      fills: [{ type: 'solid', color: '#22C55E', opacity: 1 }],
    });
    store.syncActiveMotionKeyframe(switchId, kfEnd.id, 'forward');

    // 3. Return scene to resting Start (0ms)
    store.applyMotionKeyframeToScene(switchId, kfStart.id, 'forward', kfEnd.id, 'forward');
    expect(store.nodes[knob.id]?.type).toBe('ellipse');
    expect((store.nodes[pill.id] as RectNode).fills[0]).toMatchObject({ color: '#334155' });

    const finalTimeline = store.nodes[switchId]!.motion!;

    // 4. Evaluate smooth intermediate frames at 75ms (Ellipse -> Droplet) and 225ms (Droplet -> Ellipse)
    const at75 = evaluateMotionAtTime(store.nodes, switchId, finalTimeline.keyframes, 75);
    const knob75 = at75[knob.id] as PathNode;
    expect(knob75.type).toBe('path');
    expect(knob75.contours.length).toBeGreaterThan(0);
    expect(knob75.points.length).toBeGreaterThanOrEqual(4);
    expect(knob75.position.x).toBeGreaterThan(store.nodes[knob.id]!.position.x + 5);
    expect(knob75.position.x).toBeLessThan(store.nodes[knob.id]!.position.x + 22);

    const at225 = evaluateMotionAtTime(store.nodes, switchId, finalTimeline.keyframes, 225);
    const knob225 = at225[knob.id] as PathNode;
    expect(knob225.type).toBe('path');
    expect(knob225.points.length).toBeGreaterThanOrEqual(4);
    expect(knob225.position.x).toBeGreaterThan(knob75.position.x);

    // At 300ms, track fill has fully interpolated to green
    const at300 = evaluateMotionAtTime(store.nodes, switchId, finalTimeline.keyframes, 300);
    const pill300 = at300[pill.id] as RectNode;
    expect(pill300.fills[0]?.type).toBe('solid');
    if (pill300.fills[0]?.type === 'solid') {
      expect(pill300.fills[0].color.toUpperCase()).toBe('#22C55E');
    }
  });

  it('plays Toggle (Forward <-> Reverse) seamlessly on click and reverses cleanly mid-flight', () => {
    const { store, artboard, pill, knob } = buildSwitchScene();
    const { nodeId: switchId } = store.createMotionTimelineForSelection([pill.id, knob.id]);
    const tl0 = store.nodes[switchId]!.motion!;
    const kfStart = tl0.keyframes[0]!;
    const kfEnd = tl0.keyframes[1]!;

    // Set End keyframe knob +60px
    store.applyMotionKeyframeToScene(switchId, kfEnd.id, 'forward', kfStart.id, 'forward');
    const origX = store.nodes[knob.id]!.position.x;
    store.update(knob.id, { position: { x: origX + 60, y: store.nodes[knob.id]!.position.y } });
    store.syncActiveMotionKeyframe(switchId, kfEnd.id, 'forward');
    store.applyMotionKeyframeToScene(switchId, kfStart.id, 'forward', kfEnd.id, 'forward');

    const tl = store.nodes[switchId]!.motion!;
    let now = 0;
    let runtimes = createInitialMotionRuntimes(store.nodes, artboard.id, now);
    expect(runtimes[switchId]?.toggledOn).toBe(false);
    expect(runtimes[switchId]?.currentMs).toBe(0);

    // Click 1 -> plays Forward 0 -> 300ms
    const rt1 = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'click', now);
    expect(rt1).not.toBeNull();
    runtimes = { ...runtimes, [switchId]: rt1! };
    expect(runtimes[switchId]?.toggledOn).toBe(true);
    expect(runtimes[switchId]?.playing).toBe(true);
    expect(runtimes[switchId]?.direction).toBe(1);

    let step = stepRuntimesBy(store, runtimes, now, 150);
    runtimes = step.runtimes;
    now = step.nowMs;
    expect(runtimes[switchId]?.currentMs).toBe(150);
    expect(step.anyPlaying).toBe(true);

    // Click mid-flight at 150ms -> immediately reverses smoothly back toward 0ms!
    const rt2 = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'click', now);
    runtimes = { ...runtimes, [switchId]: rt2! };
    expect(runtimes[switchId]?.toggledOn).toBe(false);
    expect(runtimes[switchId]?.direction).toBe(-1);
    expect(runtimes[switchId]?.currentMs).toBe(150);

    step = stepRuntimesBy(store, runtimes, now, 200);
    runtimes = step.runtimes;
    now = step.nowMs;
    expect(runtimes[switchId]?.currentMs).toBe(0);
    expect(runtimes[switchId]?.playing).toBe(false);

    // Full forward -> settle at 300ms -> full reverse -> settle at 0ms
    const rt3 = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'click', now);
    runtimes = { ...runtimes, [switchId]: rt3! };
    step = stepRuntimesBy(store, runtimes, now, 350);
    runtimes = step.runtimes;
    now = step.nowMs;
    expect(runtimes[switchId]?.currentMs).toBe(300);
    expect(runtimes[switchId]?.toggledOn).toBe(true);

    const onNodes = composeFrameWithMotion(store.nodes, artboard.id, runtimes);
    expect(onNodes[knob.id]!.position.x).toBeCloseTo(origX + 60, 2);

    const rt4 = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'click', now);
    runtimes = { ...runtimes, [switchId]: rt4! };
    expect(runtimes[switchId]?.direction).toBe(-1);
    step = stepRuntimesBy(store, runtimes, now, 350);
    runtimes = step.runtimes;
    expect(runtimes[switchId]?.currentMs).toBe(0);
    expect(runtimes[switchId]?.toggledOn).toBe(false);

    const offNodes = composeFrameWithMotion(store.nodes, artboard.id, runtimes);
    expect(offNodes[knob.id]!.position.x).toBeCloseTo(origX, 2);
  });

  it('supports optional Custom Return Clip for asymmetric reverse motion', () => {
    const { store, artboard, pill, knob } = buildSwitchScene();
    const { nodeId: switchId } = store.createMotionTimelineForSelection([pill.id, knob.id]);

    store.createReverseMotionTrack(switchId);
    const tl = store.nodes[switchId]!.motion!;
    expect(tl.reverseKeyframes?.length).toBe(2);

    let now = 0;
    let runtimes = createInitialMotionRuntimes(store.nodes, artboard.id, now);
    // First click plays Forward track
    const rt1 = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'click', now)!;
    runtimes = { ...runtimes, [switchId]: rt1 };
    expect(runtimes[switchId]?.track).toBe('forward');
    let step = stepRuntimesBy(store, runtimes, now, 350);
    runtimes = step.runtimes;
    now = step.nowMs;

    // Second click plays the dedicated Custom Return Clip (`track: 'reverse'`)
    const rt2 = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'click', now)!;
    runtimes = { ...runtimes, [switchId]: rt2 };
    expect(runtimes[switchId]?.track).toBe('reverse');
    expect(runtimes[switchId]?.direction).toBe(1);
    step = stepRuntimesBy(store, runtimes, now, 350);
    runtimes = step.runtimes;
    expect(runtimes[switchId]?.playing).toBe(false);
    expect(runtimes[switchId]?.toggledOn).toBe(false);

    // Removing the custom return clip falls back cleanly to auto-reverse
    store.removeReverseMotionTrack(switchId);
    expect(store.nodes[switchId]?.motion?.reverseKeyframes).toBeUndefined();
  });

  it('supports Hover, Auto-play, Loop, and Ping-pong playback modes', () => {
    const { store, artboard, pill, knob } = buildSwitchScene();
    const { nodeId: switchId } = store.createMotionTimelineForSelection([pill.id, knob.id]);

    // Hover mode: enter plays forward, leave plays reverse
    store.updateMotionSettings(switchId, { trigger: 'hover', mode: 'toggle' });
    let tl = store.nodes[switchId]!.motion!;
    let now = 0;
    let runtimes = createInitialMotionRuntimes(store.nodes, artboard.id, now);
    const rtEnter = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'hover-enter', now)!;
    runtimes = { ...runtimes, [switchId]: rtEnter };
    expect(runtimes[switchId]?.playing).toBe(true);
    expect(runtimes[switchId]?.direction).toBe(1);
    let step = stepRuntimesBy(store, runtimes, now, 150);
    runtimes = step.runtimes;
    now = step.nowMs;
    const rtLeave = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'hover-leave', now)!;
    runtimes = { ...runtimes, [switchId]: rtLeave };
    expect(runtimes[switchId]?.direction).toBe(-1);

    // Auto-play + ping-pong bounces smoothly between 0 and 300ms
    store.updateMotionSettings(switchId, { trigger: 'auto', mode: 'ping-pong' });
    now = 0;
    runtimes = createInitialMotionRuntimes(store.nodes, artboard.id, now);
    expect(runtimes[switchId]?.playing).toBe(true);
    step = stepRuntimesBy(store, runtimes, now, 350);
    runtimes = step.runtimes;
    expect(runtimes[switchId]?.direction).toBe(-1);
    expect(runtimes[switchId]?.currentMs).toBeCloseTo(250, 1);

    // Loop wraps around cleanly
    store.updateMotionSettings(switchId, { trigger: 'auto', mode: 'loop' });
    now = 0;
    runtimes = createInitialMotionRuntimes(store.nodes, artboard.id, now);
    step = stepRuntimesBy(store, runtimes, now, 350);
    runtimes = step.runtimes;
    expect(runtimes[switchId]?.currentMs).toBeCloseTo(50, 1);
    expect(runtimes[switchId]?.playing).toBe(true);
  });

  it('keeps duplicated animated components independent and root-position-aware', () => {
    const { store, artboard, pill, knob } = buildSwitchScene();
    const { nodeId: switchId } = store.createMotionTimelineForSelection([pill.id, knob.id]);
    const tl = store.nodes[switchId]!.motion!;
    const kfStart = tl.keyframes[0]!;
    const kfEnd = tl.keyframes[1]!;

    // Shift root itself slightly on End keyframe too (+10, 0) to verify relative delta recovery
    const startRootPos = { ...store.nodes[switchId]!.position };
    store.applyMotionKeyframeToScene(switchId, kfEnd.id, 'forward', kfStart.id, 'forward');
    store.update(switchId, { position: { x: startRootPos.x + 10, y: startRootPos.y } });
    store.syncActiveMotionKeyframe(switchId, kfEnd.id, 'forward');
    store.applyMotionKeyframeToScene(switchId, kfStart.id, 'forward', kfEnd.id, 'forward');
    expect(store.nodes[switchId]!.position.x).toBeCloseTo(startRootPos.x, 2);

    // Duplicate the switch and move the duplicate to a brand-new coordinate (50, 500)
    const [copyId] = duplicateRoots(store, [switchId]);
    expect(copyId).toBeDefined();
    store.update(copyId!, { position: { x: 50, y: 500 } });

    const copyNode = store.nodes[copyId!]!;
    expect(copyNode.motion).toBeDefined();
    // Internal keyframe node snapshots must be remapped to the copy's new IDs
    expect(copyNode.motion!.keyframes[0]!.nodes[copyId!]).toBeDefined();
    expect(copyNode.motion!.keyframes[0]!.nodes[switchId]).toBeUndefined();

    // Trigger ONLY the duplicate; original stays untouched and duplicate animates at (50..60, 500)
    let runtimes = createInitialMotionRuntimes(store.nodes, artboard.id, 0);
    const rtCopy = triggerMotionRuntime(copyNode.motion!, runtimes[copyId!], copyId!, 'click', 0)!;
    runtimes = { ...runtimes, [copyId!]: rtCopy };
    runtimes = stepRuntimesBy(store, runtimes, 0, 350).runtimes;

    const composed = composeFrameWithMotion(store.nodes, artboard.id, runtimes);
    expect(composed[switchId]!.position.x).toBeCloseTo(startRootPos.x, 2);
    expect(composed[copyId!]!.position.x).toBeCloseTo(60, 2);
    expect(composed[copyId!]!.position.y).toBeCloseTo(500, 2);
  });

  it('resolves hit-testing and hotspot rectangles for interactive motion components', () => {
    const { store, artboard, pill, knob } = buildSwitchScene();
    const { nodeId: switchId } = store.createMotionTimelineForSelection([pill.id, knob.id]);

    const hotspots = collectMotionHotspots(store.nodes, artboard.id);
    expect(hotspots.length).toBe(1);
    expect(hotspots[0]?.nodeId).toBe(switchId);
    expect(hotspots[0]?.rect.width).toBeGreaterThanOrEqual(100);

    // Clicking inside the knob hits the owning motion switch
    expect(resolveMotionHitNode(store.nodes, artboard.id, { x: 150, y: 230 })).toBe(switchId);
    // Clicking empty artboard background returns null
    expect(resolveMotionHitNode(store.nodes, artboard.id, { x: 20, y: 20 })).toBeNull();
  });

  it('persists motion timelines and hydrates PathNode mirrors across save/load', () => {
    const { store, pill, knob } = buildSwitchScene();
    const { nodeId: switchId, timeline } = store.createMotionTimelineForSelection([
      pill.id,
      knob.id,
    ]);
    const kfEnd = timeline.keyframes[1]!;
    store.applyMotionKeyframeToScene(switchId, kfEnd.id, 'forward', timeline.keyframes[0]!.id, 'forward');
    const liveKnob = store.nodes[knob.id]!;
    store.convertToPath(knob.id, [bezierEllipseContour(liveKnob)]);
    store.syncActiveMotionKeyframe(switchId, kfEnd.id, 'forward');
    store.applyMotionKeyframeToScene(switchId, timeline.keyframes[0]!.id, 'forward', kfEnd.id, 'forward');
    store.createReverseMotionTrack(switchId);

    const json = saveDocument(store.document);
    const loaded = loadDocument(json);
    const loadedSwitch = loaded.nodes[switchId];
    expect(loadedSwitch?.motion).toBeDefined();
    expect(loadedSwitch?.motion?.keyframes.length).toBe(2);
    expect(loadedSwitch?.motion?.reverseKeyframes?.length).toBe(2);

    const loadedEndKnob = loadedSwitch?.motion?.keyframes[1]?.nodes[knob.id] as PathNode | undefined;
    expect(loadedEndKnob?.type).toBe('path');
    expect(loadedEndKnob?.points.length).toBeGreaterThanOrEqual(4);
    expect(loadedEndKnob?.contours.length).toBeGreaterThan(0);
  });

  it('morphs Ellipse -> bezierEllipseContour Path with zero 90-degree twist and aligns reversed contours', () => {
    const { store, pill, knob } = buildSwitchScene();
    const { nodeId: switchId, timeline } = store.createMotionTimelineForSelection([pill.id, knob.id]);
    const kfStart = timeline.keyframes[0]!;
    const kfEnd = timeline.keyframes[1]!;

    // Convert End knob to Path via bezierEllipseContour (exact Node Edit path!) and pull ONLY the RIGHT anchor (idx 2)
    store.applyMotionKeyframeToScene(switchId, kfEnd.id, 'forward', kfStart.id, 'forward');
    const liveKnob = store.nodes[knob.id]!;
    store.convertToPath(knob.id, [bezierEllipseContour(liveKnob)]);
    const pathKnob = store.nodes[knob.id] as PathNode;
    const pulled = pathKnob.points.map((pt, idx) => (idx === 2 ? { ...pt, x: pt.x + 30 } : pt));
    store.update(knob.id, {
      points: pulled,
      contours: [{ points: pulled, closed: true }],
    });
    store.syncActiveMotionKeyframe(switchId, kfEnd.id, 'forward');
    store.applyMotionKeyframeToScene(switchId, kfStart.id, 'forward', kfEnd.id, 'forward');

    // Halfway through morph (t = 0.5 with linear easing): Left/Top/Bottom anchors stay stationary, ONLY Right moves +15!
    store.updateMotionKeyframe(switchId, kfEnd.id, { easing: 'linear' }, 'forward');
    const midNodes = evaluateMotionAtTime(
      store.nodes,
      switchId,
      store.nodes[switchId]!.motion!.keyframes,
      150,
    );
    const midKnob = midNodes[knob.id] as PathNode;
    expect(midKnob.type).toBe('path');
    // Left anchor (idx 0) must stay at (0, 24) — previously rotated 90° toward (24, 0)!
    expect(midKnob.points[0]!.x).toBeCloseTo(0, 1);
    expect(midKnob.points[0]!.y).toBeCloseTo(24, 1);
    // Top anchor (idx 1) must stay at (24, 0)
    expect(midKnob.points[1]!.x).toBeCloseTo(24, 1);
    expect(midKnob.points[1]!.y).toBeCloseTo(0, 1);
    // Right anchor (idx 2) smoothly stretched halfway (+15 from 48 -> 63)
    expect(midKnob.points[2]!.x).toBeCloseTo(63, 1);
    expect(midKnob.points[2]!.y).toBeCloseTo(24, 1);
  });

  it('captures exact interpolated pose when adding a midpoint keyframe and supports duplicating keyframes', () => {
    const { store, pill, knob } = buildSwitchScene();
    const { nodeId: switchId, timeline } = store.createMotionTimelineForSelection([pill.id, knob.id]);
    const kfStart = timeline.keyframes[0]!;
    const kfEnd = timeline.keyframes[1]!;

    // Configure End (300ms): knob shifted +60px right, linear easing so 150ms is exact +30px
    store.updateMotionKeyframe(switchId, kfEnd.id, { easing: 'linear' }, 'forward');
    store.applyMotionKeyframeToScene(switchId, kfEnd.id, 'forward', kfStart.id, 'forward');
    const startKnobX = store.nodes[knob.id]!.position.x;
    store.update(knob.id, {
      position: { x: startKnobX + 60, y: store.nodes[knob.id]!.position.y },
    });
    store.syncActiveMotionKeyframe(switchId, kfEnd.id, 'forward');

    // Insert Mid keyframe at 150ms while currently viewing End: MUST capture halfway (+30px), not Start or End!
    const kfMid = store.addMotionKeyframe(switchId, {
      name: 'Mid',
      timeMs: 150,
      captureInterpolated: true,
      fromKeyframeId: kfEnd.id,
    });
    expect(kfMid.nodes[knob.id]!.position.x).toBeCloseTo(startKnobX + 30, 1);

    // Duplicate End keyframe cleanly to 450ms
    const kfCopy = store.addMotionKeyframe(switchId, {
      name: 'End copy',
      timeMs: 450,
      copyFromKeyframeId: kfEnd.id,
    });
    expect(kfCopy.nodes[knob.id]!.position.x).toBeCloseTo(startKnobX + 60, 1);
  });
});

describe('Multi-Clip Motion System (v58.0)', () => {
  it('supports adding, duplicating, renaming, removing, and undoing multiple clips on one component', () => {
    const { store, pill, knob } = buildSwitchScene();
    const { nodeId: switchId } = store.createMotionTimelineForSelection([pill.id, knob.id]);

    // Primary clip exists by default
    const initialClips = getMotionClips(store.nodes[switchId]!.motion!);
    expect(initialClips.length).toBe(1);
    expect(initialClips[0]?.trigger).toBe('click');

    // Shift primary clip End knob +60px so we can test `startFrom: 'end'` chaining
    const primary = initialClips[0]!;
    const startX = store.nodes[knob.id]!.position.x;
    store.applyMotionKeyframeToScene(switchId, primary.keyframes[1]!.id, 'forward', primary.keyframes[0]!.id, 'forward', primary.id, primary.id);
    store.update(knob.id, { position: { x: startX + 60, y: store.nodes[knob.id]!.position.y } });
    store.syncActiveMotionKeyframe(switchId, primary.keyframes[1]!.id, 'forward', primary.id);

    // Add Hover clip (seeded from base pose)
    const hoverClip = store.addMotionClip(switchId, { trigger: 'hover', mode: 'toggle', startFrom: 'base' });
    expect(hoverClip.name).toBe('Hover');
    expect(hoverClip.trigger).toBe('hover');
    expect(hoverClip.keyframes[0]!.nodes[knob.id]!.position.x).toBeCloseTo(startX, 1);

    // Add chained Click clip starting from primary clip's End pose (+60px)
    const chainedClip = store.addMotionClip(switchId, {
      name: 'Step 2',
      trigger: 'click',
      mode: 'once',
      startFrom: 'end',
      sourceClipId: primary.id,
    });
    expect(chainedClip.keyframes[0]!.nodes[knob.id]!.position.x).toBeCloseTo(startX + 60, 1);

    // Duplicate Hover clip
    const hoverCopy = store.duplicateMotionClip(switchId, hoverClip.id);
    expect(hoverCopy).not.toBeNull();
    expect(hoverCopy?.name).toBe('Hover copy');
    expect(getMotionClips(store.nodes[switchId]!.motion!).length).toBe(4);

    // Rename & update settings on a non-primary clip without mutating primary clip
    store.updateMotionSettings(switchId, { name: 'Hover Glow', trigger: 'press' }, hoverCopy!.id);
    const afterUpdate = getMotionClips(store.nodes[switchId]!.motion!);
    expect(afterUpdate[0]?.trigger).toBe('click');
    expect(afterUpdate.find((c) => c.id === hoverCopy!.id)?.name).toBe('Hover Glow');
    expect(afterUpdate.find((c) => c.id === hoverCopy!.id)?.trigger).toBe('press');

    // Remove clip + Undo restores it cleanly
    expect(store.removeMotionClip(switchId, hoverCopy!.id)).toBe(true);
    expect(getMotionClips(store.nodes[switchId]!.motion!).length).toBe(3);
    store.undo();
    expect(getMotionClips(store.nodes[switchId]!.motion!).length).toBe(4);

    // Cannot remove the last remaining clip
    store.removeMotionClip(switchId, hoverCopy!.id);
    store.removeMotionClip(switchId, chainedClip.id);
    store.removeMotionClip(switchId, hoverClip.id);
    expect(getMotionClips(store.nodes[switchId]!.motion!).length).toBe(1);
    expect(store.removeMotionClip(switchId, primary.id)).toBe(false);
  });

  it('runs independent Click (with asymmetric Return) + Hover + Press clips on one component without hover-leave clobbering ON state', () => {
    const { store, artboard, pill, knob } = buildSwitchScene();
    const { nodeId: switchId } = store.createMotionTimelineForSelection([pill.id, knob.id]);
    const primary = getMotionClips(store.nodes[switchId]!.motion!)[0]!;
    const startX = store.nodes[knob.id]!.position.x;

    // Author Forward Click clip: knob moves +60px
    store.applyMotionKeyframeToScene(switchId, primary.keyframes[1]!.id, 'forward', primary.keyframes[0]!.id, 'forward', primary.id, primary.id);
    store.update(knob.id, { position: { x: startX + 60, y: store.nodes[knob.id]!.position.y } });
    store.syncActiveMotionKeyframe(switchId, primary.keyframes[1]!.id, 'forward', primary.id);
    // Enable asymmetric Return track on Click clip with a distinct Mid keyframe (+22px instead of +30px)
    store.createReverseMotionTrack(switchId, primary.id);
    const revKfs = store.nodes[switchId]!.motion!.clips![0]!.reverseKeyframes!;
    const revMid = store.addMotionKeyframe(switchId, {
      clipId: primary.id,
      track: 'reverse',
      timeMs: 150,
      name: 'Return Mid',
      easing: 'linear',
    });
    store.applyMotionKeyframeToScene(switchId, revMid.id, 'reverse', revKfs[0]!.id, 'reverse', primary.id, primary.id);
    store.update(knob.id, { position: { x: startX + 22, y: store.nodes[knob.id]!.position.y } });
    store.syncActiveMotionKeyframe(switchId, revMid.id, 'reverse', primary.id);

    // Author independent Hover clip: knob nudges +8px
    const hoverClip = store.addMotionClip(switchId, { trigger: 'hover', mode: 'toggle', durationMs: 160 });
    store.applyMotionKeyframeToScene(switchId, hoverClip.keyframes[1]!.id, 'forward', revMid.id, 'reverse', hoverClip.id, primary.id);
    store.update(knob.id, { position: { x: startX + 8, y: store.nodes[knob.id]!.position.y } });
    store.syncActiveMotionKeyframe(switchId, hoverClip.keyframes[1]!.id, 'forward', hoverClip.id);
    // Return to resting base pose
    store.applyMotionKeyframeToScene(switchId, primary.keyframes[0]!.id, 'forward', hoverClip.keyframes[1]!.id, 'forward', primary.id, hoverClip.id);

    const tl = store.nodes[switchId]!.motion!;
    expect(hasInteractiveMotionTrigger(tl)).toBe(true);

    let now = 0;
    let runtimes = createInitialMotionRuntimes(store.nodes, artboard.id, now);

    // 1. Hover enter -> activates Hover clip
    const rtHoverIn = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'hover-enter', now)!;
    expect(rtHoverIn.clipId).toBe(hoverClip.id);
    expect(rtHoverIn.playing).toBe(true);
    runtimes = { ...runtimes, [switchId]: rtHoverIn };
    let step = stepRuntimesBy(store, runtimes, now, 200);
    runtimes = step.runtimes;
    now = step.nowMs;
    const hoveredNodes = composeFrameWithMotion(store.nodes, artboard.id, runtimes);
    expect(hoveredNodes[knob.id]!.position.x).toBeCloseTo(startX + 8, 1);

    // 2. Click while hovered -> switches cleanly to Click Motion clip and toggles ON!
    const rtClick1 = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'click', now)!;
    expect(rtClick1.clipId).toBe(primary.id);
    expect(rtClick1.track).toBe('forward');
    expect(rtClick1.toggledOn).toBe(true);
    runtimes = { ...runtimes, [switchId]: rtClick1 };
    step = stepRuntimesBy(store, runtimes, now, 350);
    runtimes = step.runtimes;
    now = step.nowMs;
    const onNodes = composeFrameWithMotion(store.nodes, artboard.id, runtimes);
    expect(onNodes[knob.id]!.position.x).toBeCloseTo(startX + 60, 1);

    // 3. Pointer leaves AFTER clicking ON -> MUST NOT clobber the active Click ON state!
    const rtHoverLeaveAfterClick = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'hover-leave', now);
    expect(rtHoverLeaveAfterClick).toBeNull();
    expect(runtimes[switchId]?.clipId).toBe(primary.id);
    expect(runtimes[switchId]?.toggledOn).toBe(true);

    // 4. Second click -> plays custom asymmetric Return track (hitting +22px at 150ms, then resting at 0)
    const rtClick2 = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'click', now)!;
    expect(rtClick2.clipId).toBe(primary.id);
    expect(rtClick2.track).toBe('reverse');
    expect(rtClick2.toggledOn).toBe(false);
    runtimes = { ...runtimes, [switchId]: rtClick2 };
    step = stepRuntimesBy(store, runtimes, now, 150, 50);
    runtimes = step.runtimes;
    now = step.nowMs;
    const midReturnNodes = composeFrameWithMotion(store.nodes, artboard.id, runtimes);
    expect(midReturnNodes[knob.id]!.position.x).toBeCloseTo(startX + 22, 1);

    step = stepRuntimesBy(store, runtimes, now, 200, 50);
    runtimes = step.runtimes;
    const offNodes = composeFrameWithMotion(store.nodes, artboard.id, runtimes);
    expect(offNodes[knob.id]!.position.x).toBeCloseTo(startX, 1);
  });

  it('cycles across multiple Click clips in sequence on repeated clicks', () => {
    const { store, artboard, pill, knob } = buildSwitchScene();
    const { nodeId: switchId } = store.createMotionTimelineForSelection([pill.id, knob.id]);
    const clip1 = getMotionClips(store.nodes[switchId]!.motion!)[0]!;
    store.updateMotionSettings(switchId, { mode: 'once' }, clip1.id);
    const clip2 = store.addMotionClip(switchId, { name: 'Click 2', trigger: 'click', mode: 'once' });

    const tl = store.nodes[switchId]!.motion!;
    let now = 0;
    let runtimes = createInitialMotionRuntimes(store.nodes, artboard.id, now);

    // Click 1 plays clip 1
    const rt1 = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'click', now)!;
    expect(rt1.clipId).toBe(clip1.id);
    runtimes = { ...runtimes, [switchId]: rt1 };
    const s1 = stepRuntimesBy(store, runtimes, now, 350);
    runtimes = s1.runtimes;
    now = s1.nowMs;

    // Click 2 advances to clip 2!
    const rt2 = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'click', now)!;
    expect(rt2.clipId).toBe(clip2.id);
    runtimes = { ...runtimes, [switchId]: rt2 };
    const s2 = stepRuntimesBy(store, runtimes, now, 350);
    runtimes = s2.runtimes;
    now = s2.nowMs;

    // Click 3 wraps cleanly back to clip 1!
    const rt3 = triggerMotionRuntime(tl, runtimes[switchId], switchId, 'click', now)!;
    expect(rt3.clipId).toBe(clip1.id);
  });

  it('persists Multi-Clip timelines across save/load, remaps all clips on duplicate, and loads legacy v57 single-clip JSON', () => {
    const { store, pill, knob } = buildSwitchScene();
    const { nodeId: switchId } = store.createMotionTimelineForSelection([pill.id, knob.id]);
    const primary = getMotionClips(store.nodes[switchId]!.motion!)[0]!;
    store.createReverseMotionTrack(switchId, primary.id);
    const hoverClip = store.addMotionClip(switchId, { name: 'Hover Lift', trigger: 'hover', mode: 'toggle' });

    // Duplicate must remap node IDs inside EVERY clip and reverse track
    const [copyId] = duplicateRoots(store, [switchId]);
    expect(copyId).toBeDefined();
    const copyClips = getMotionClips(store.nodes[copyId!]!.motion!);
    expect(copyClips.length).toBe(2);
    expect(copyClips[0]?.reverseKeyframes?.[0]?.nodes[copyId!]).toBeDefined();
    expect(copyClips[1]?.keyframes[0]?.nodes[copyId!]).toBeDefined();
    expect(copyClips[1]?.keyframes[0]?.nodes[switchId]).toBeUndefined();

    // Save/load round-trip preserves all clips & reverse tracks
    const saved = saveDocument(store.document);
    const loaded = loadDocument(saved);
    const loadedClips = getMotionClips(loaded.nodes[switchId]!.motion!);
    expect(loadedClips.map((c) => [c.name, c.trigger])).toEqual([
      ['Click Motion', 'click'],
      ['Hover Lift', 'hover'],
    ]);
    expect(loadedClips[0]?.reverseKeyframes?.length).toBe(2);
    expect(loadedClips[1]?.id).toBe(hoverClip.id);

    // Backwards compatibility: strip `clips` (simulating a v57.0 saved document) and verify loadDocument normalizes cleanly
    const parsed = JSON.parse(saved) as { document: { nodes: Record<string, { motion?: { clips?: unknown } }> } };
    delete parsed.document.nodes[switchId]!.motion!.clips;
    const migrated = loadDocument(JSON.stringify(parsed));
    const migratedClips = getMotionClips(migrated.nodes[switchId]!.motion!);
    expect(migratedClips.length).toBe(1);
    expect(migratedClips[0]?.trigger).toBe('click');
    expect(migratedClips[0]?.reverseKeyframes?.length).toBe(2);
  });

  it('preserves motion timeline, interactions, and prototypeFixed when entering Node Edit (convertToPath) on a standalone animated shape', () => {
    const { store, knob } = buildSwitchScene();
    store.update(knob.id, { prototypeFixed: true });
    store.addInteraction(knob.id, { trigger: 'hover', action: 'back' });

    // Attach Keyframe Motion DIRECTLY to the standalone Ellipse (no wrapper Group)
    const { nodeId, timeline } = store.createMotionTimelineForSelection([knob.id]);
    expect(nodeId).toBe(knob.id);
    const kfStart = timeline.keyframes[0]!;
    const kfEnd = timeline.keyframes[1]!;

    // Animate End state (+60px)
    store.applyMotionKeyframeToScene(knob.id, kfEnd.id, 'forward', kfStart.id, 'forward');
    store.update(knob.id, { position: { x: knob.position.x + 60, y: knob.position.y } });
    store.syncActiveMotionKeyframe(knob.id, kfEnd.id, 'forward');

    // Add Mid keyframe at 150ms
    const kfMid = store.addMotionKeyframe(knob.id, {
      timeMs: 150,
      name: 'Mid',
      easing: 'ease-in-out',
      captureInterpolated: true,
      linearInterpolation: true,
      fromKeyframeId: kfEnd.id,
    });
    store.applyMotionKeyframeToScene(knob.id, kfMid.id, 'forward', kfEnd.id, 'forward');

    // Press Enter -> CanvasStage calls store.convertToPath on the standalone animated Ellipse!
    const liveMid = store.nodes[knob.id]!;
    expect(liveMid.type).toBe('ellipse');
    const converted = store.convertToPath(knob.id, [bezierEllipseContour(liveMid)], {
      shapeKind: 'ellipse',
    });

    // Motion timeline, interactions, and prototypeFixed MUST survive convertToPath!
    expect(converted.type).toBe('path');
    expect(converted.motion).toBeDefined();
    expect(converted.motion?.keyframes.length).toBe(3);
    expect(converted.interactions?.length).toBe(1);
    expect(converted.prototypeFixed).toBe(true);

    // Pull the right Bézier anchor to sculpt a droplet and sync into Mid
    const dropletPoints = converted.contours[0]!.points.map((pt, idx) =>
      idx === 2 ? { ...pt, x: pt.x + 28 } : pt,
    );
    store.update(knob.id, {
      contours: [{ points: dropletPoints, closed: true }],
    });
    store.syncActiveMotionKeyframe(knob.id, kfMid.id, 'forward');

    // Switch back to Start (Ellipse) and verify smooth Ellipse -> Droplet Path morphing at 150ms
    store.applyMotionKeyframeToScene(knob.id, kfStart.id, 'forward', kfMid.id, 'forward');
    const resting = store.nodes[knob.id]!;
    expect(resting.type).toBe('ellipse');
    expect(resting.motion?.keyframes.length).toBe(3);
    expect(resting.prototypeFixed).toBe(true);

    const evaluatedMid = evaluateMotionAtTime(
      store.nodes,
      knob.id,
      resting.motion!.keyframes,
      150,
      resting.motion!.keyframes[0],
      resting.motion!.keyframes[0],
    );
    const midNode = evaluatedMid[knob.id] as PathNode;
    expect(midNode.type).toBe('path');
    expect(midNode.motion).toBeDefined();
    expect(midNode.contours[0]!.points[2]!.x).toBeGreaterThan(knob.size.width + 20);
  });
});



