import test from 'node:test';
import assert from 'node:assert/strict';
import { transformSync } from 'esbuild';
import {
  advanceMotionRuntimes,
  applyPresetBlockToStore,
  clipDurationMs,
  createDocumentWithArtboard,
  createEllipse,
  createFrame,
  createInitialMotionRuntimes,
  createRect,
  createText,
  DocumentStore,
  evaluateMotionClipAtTime,
  exportMotionToCssKeyframes,
  exportMotionToFramerMotion,
  exportMotionToGsapTimeline,
  exportMotionToLottieJson,
  getMotionClip,
  loadDocument,
  resolveClipPlaybackRate,
  resolveTrimDashPattern,
  sampleChannelTrackAtTime,
  sampleSpatialPositionAndTangent,
  saveDocument,
  triggerMotionRuntime,
} from '../index';
import { bezierEllipseContour } from '../boolean/geometry';
import type { MotionClip, NodeMap, PathNode } from '../index';

function assertValidSyntax(code: string, loader: 'ts' | 'tsx', label: string): void {
  try {
    transformSync(code, { loader, target: 'es2022', jsx: 'automatic' });
  } catch (err) {
    throw new Error(`${label} failed ${loader.toUpperCase()} syntax check:\n${String(err)}\n---\n${code}`);
  }
}

function assertAllNumbersFinite(value: unknown, path = '$'): void {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `Non-finite number ${value} at ${path}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertAllNumbersFinite(item, `${path}[${idx}]`));
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      assertAllNumbersFinite(v, `${path}.${k}`);
    }
  }
}

function assertBalancedBraces(css: string, label: string): void {
  let depth = 0;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      assert.ok(depth >= 0, `${label}: unexpected closing brace at index ${i}`);
    }
  }
  assert.equal(depth, 0, `${label}: unbalanced CSS braces (depth=${depth})`);
}

function assertFramerTimesValid(framer: string, label: string): void {
  const regex = /"times":\[([^\]]+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(framer)) !== null) {
    const nums = match[1]!.split(',').map((s) => Number(s.trim()));
    assert.ok(nums.length >= 2, `${label}: times array must have >= 2 stops`);
    for (let i = 0; i < nums.length; i++) {
      const n = nums[i]!;
      assert.ok(Number.isFinite(n), `${label}: non-finite Framer time at ${i}: ${n}`);
      assert.ok(n >= 0 && n <= 1, `${label}: Framer time out of [0, 1] at ${i}: ${n}`);
      if (i > 0) {
        assert.ok(
          n >= nums[i - 1]!,
          `${label}: Framer times NOT monotonic at ${i}: ${nums[i - 1]} -> ${n}\n${match[0]}`,
        );
      }
    }
  }
}

function assertCssNoNaN(css: string, label: string): void {
  assert.ok(!/\bNaN\b/.test(css), `${label}: CSS contains NaN`);
  assert.ok(!/\bInfinity\b/.test(css), `${label}: CSS contains Infinity`);
  assert.ok(!/\bundefined\b/.test(css), `${label}: CSS contains undefined`);
  assertBalancedBraces(css, label);
}

function assertExportAllFour(
  nodes: NodeMap,
  boardId: string,
  clip: MotionClip,
  label: string,
) {
  const css = exportMotionToCssKeyframes(nodes, boardId, clip);
  assertCssNoNaN(css, `${label} CSS`);

  const framer = exportMotionToFramerMotion(nodes, boardId, clip);
  assertValidSyntax(framer, 'tsx', `${label} Framer`);
  assert.ok(!/\bNaN\b/.test(framer), `${label} Framer contains NaN`);
  assertFramerTimesValid(framer, `${label} Framer`);

  const gsap = exportMotionToGsapTimeline(nodes, boardId, clip);
  assertValidSyntax(gsap, 'ts', `${label} GSAP`);
  assert.ok(!/\bNaN\b/.test(gsap), `${label} GSAP contains NaN`);
  assert.ok(!/\bInfinity\b/.test(gsap), `${label} GSAP contains Infinity`);

  const lottie = exportMotionToLottieJson(nodes, boardId, clip);
  assertAllNumbersFinite(lottie, `${label} Lottie`);
  assert.ok(lottie.op > lottie.ip, `${label} Lottie op (${lottie.op}) must exceed ip (${lottie.ip})`);

  return { css, framer, gsap, lottie };
}

test('Stress Project 1: Kinetic Brand Intro — Trim Paths, off-center Pivot, Hold strobe, special-char & beyond-duration Markers, 1.5x speed', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'BrandIntro',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 1280, height: 720 },
      fills: [{ type: 'solid', color: '#09090B', opacity: 1 }],
    }),
    store.rootId,
  );
  const logoRing = store.add(
    {
      ...createRect({
        name: 'LogoRing',
        position: { x: 540, y: 260 },
        size: { width: 200, height: 200 },
      }),
      type: 'path',
      contours: [bezierEllipseContour({ size: { width: 200, height: 200 } })],
      fills: [],
      strokes: [{ color: '#8B5CF6', width: 6, align: 'center' }],
      trimStart: 0,
      trimEnd: 0,
      trimOffset: 0,
    } as unknown as PathNode,
    board.id,
  );
  const badge = store.add(
    createRect({
      name: 'StrobeBadge',
      position: { x: 590, y: 310 },
      size: { width: 100, height: 100 },
      cornerRadius: 20,
      fills: [{ type: 'solid', color: '#22C55E', opacity: 1 }],
    }),
    board.id,
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(
    board.id,
    { name: 'BrandIntro', durationMs: 1200, trigger: 'auto', playbackRate: 1.5 },
    clipId,
  );
  store.setMotionLayerBar(
    board.id,
    logoRing.id,
    { anchorPoint: { x: 0, y: 1 }, inMs: 0, outMs: 1200 },
    clipId,
  );

  // Trim draw-on + offset sweep + hold flash.
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: logoRing.id, channel: 'trimEnd', timeMs: 0, value: 0 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: logoRing.id, channel: 'trimEnd', timeMs: 600, value: 100, easing: 'ease-out' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: logoRing.id, channel: 'trimStart', timeMs: 600, value: 0 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: logoRing.id, channel: 'trimStart', timeMs: 1200, value: 85, easing: 'ease-in-out' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: logoRing.id, channel: 'trimOffset', timeMs: 0, value: 0 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: logoRing.id, channel: 'trimOffset', timeMs: 1200, value: 360, easing: 'linear' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: logoRing.id, channel: 'rotation', timeMs: 0, value: 0 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: logoRing.id, channel: 'rotation', timeMs: 1200, value: Math.PI * 2, easing: 'ease-in-out' }, clipId, 'forward');

  // Hold strobe on badge color & opacity.
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: badge.id, channel: 'opacity', timeMs: 0, value: 0, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: badge.id, channel: 'opacity', timeMs: 300, value: 1, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: badge.id, channel: 'opacity', timeMs: 450, value: 0.2, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: badge.id, channel: 'opacity', timeMs: 600, value: 1 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: badge.id, channel: 'fill', timeMs: 0, value: '#22C55E', hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: badge.id, channel: 'fill', timeMs: 450, value: '#F59E0B', hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: badge.id, channel: 'fill', timeMs: 900, value: '#EF4444' }, clipId, 'forward');

  // Stress markers: duplicates, quotes, backslashes, newline, Persian Unicode, and beyond durationMs.
  store.addMotionMarker(board.id, { timeMs: 1500, label: 'After "End"\\Cue\nشروع' }, clipId);
  store.addMotionMarker(board.id, { timeMs: 300, label: "Drop'1" }, clipId);
  store.addMotionMarker(board.id, { timeMs: 300, label: 'Drop 2' }, clipId);
  store.addMotionMarker(board.id, { timeMs: 0, label: '   ' }, clipId); // empty trimmed -> "Marker"

  const reloaded = loadDocument(saveDocument(store.document));
  const clip = getMotionClip(reloaded.nodes[board.id]!.motion!, clipId);
  assert.equal(resolveClipPlaybackRate(clip), 1.5);
  assert.equal(clip.markers?.length, 4);
  assert.equal(clip.markers?.[0]?.label, 'Marker');

  // Runtime stepping at 1.5x speed: 800ms real time (16 ticks * 50ms) = 1200ms clip time (completed!).
  let runtimes = createInitialMotionRuntimes(reloaded.nodes, board.id, 0);
  for (let t = 50; t <= 800; t += 50) {
    runtimes = advanceMotionRuntimes(reloaded.nodes, runtimes, t).runtimes;
  }
  assert.ok(Math.abs(runtimes[board.id]!.clipStates![clipId]!.currentMs - 1200) < 1e-6);

  // Trim pattern sanity at 600ms.
  const ev600 = evaluateMotionClipAtTime(reloaded.nodes, board.id, clip, 'forward', 600);
  const pat = resolveTrimDashPattern(
    100,
    (ev600[logoRing.id] as PathNode).trimStart,
    (ev600[logoRing.id] as PathNode).trimEnd,
    (ev600[logoRing.id] as PathNode).trimOffset,
  );
  assert.ok(pat !== null && Number.isFinite(pat.dashArray[0]) && Number.isFinite(pat.dashOffset));

  // Hold badge color must stay #22C55E right up to 449ms and snap to #F59E0B at 450ms.
  const b449 = evaluateMotionClipAtTime(reloaded.nodes, board.id, clip, 'forward', 449)[badge.id]!;
  const b450 = evaluateMotionClipAtTime(reloaded.nodes, board.id, clip, 'forward', 450)[badge.id]!;
  assert.equal(b449.fills[0]?.type === 'solid' ? b449.fills[0].color.toUpperCase() : '', '#22C55E');
  assert.equal(b450.fills[0]?.type === 'solid' ? b450.fills[0].color.toUpperCase() : '', '#F59E0B');

  const exported = assertExportAllFour(reloaded.nodes, board.id, clip, 'Stress1');

  // Verify Lottie duration scaled by 1/1.5 (1.2s / 1.5 = 0.8s * 60fps = 48 frames).
  assert.equal(exported.lottie.op, 48);
  // Verify Lottie marker timestamps scaled by 1/1.5 (300ms / 1.5 = 200ms = 12 frames).
  const dropMarker = exported.lottie.markers?.find((m) => m.cm === "Drop'1");
  assert.ok(dropMarker !== undefined && Math.abs(dropMarker.tm - 12) < 0.05, `Expected marker tm=12, got ${dropMarker?.tm}`);

  // Verify GSAP scaled marker label (300ms / 1.5 = 0.2s? Wait: GSAP uses tl.timeScale(1.5) so labels stay in unscaled timeline seconds 0.3!).
  assert.ok(exported.gsap.includes('tl.timeScale(1.5);'));
  assert.ok(exported.gsap.includes('tl.addLabel('));
});

test('Stress Project 2: Curved Drone Flight — Spatial Bezier, Auto-Orient, mixed-axis Hold teleport, Return track & 0.5x speed', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'DroneHUD',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      fills: [{ type: 'solid', color: '#020617', opacity: 1 }],
    }),
    store.rootId,
  );
  const drone = store.add(
    createEllipse({
      name: 'Drone',
      position: { x: 40, y: 280 },
      size: { width: 32, height: 32 },
      fills: [{ type: 'solid', color: '#38BDF8', opacity: 1 }],
    }),
    board.id,
  );
  const hiddenGuide = store.add(
    createRect({
      name: 'HiddenGuide',
      position: { x: 0, y: 0 },
      size: { width: 40, height: 40 },
      fills: [{ type: 'solid', color: '#64748B', opacity: 0.5 }],
    }),
    board.id,
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(
    board.id,
    { name: 'FlightPath', durationMs: 1000, trigger: 'click', mode: 'toggle', playbackRate: 0.5 },
    clipId,
  );
  store.setMotionLayerBar(
    board.id,
    drone.id,
    { autoOrient: true, inMs: 200, outMs: 1000, anchorPoint: { x: 0.5, y: 0.5 } },
    clipId,
  );
  store.setMotionLayerBar(board.id, hiddenGuide.id, { hidden: true }, clipId);

  // Curved S-path 200..600 -> Hold teleport on X only (mixed-axis hold!) 600..800 -> curved landing 800..1000.
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: drone.id, channel: 'x', timeMs: 200, value: 40, spatialOut: { x: 100, y: -150 } }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: drone.id, channel: 'y', timeMs: 200, value: 280 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: drone.id, channel: 'x', timeMs: 600, value: 400, hold: true, spatialIn: { x: -80, y: 120 }, spatialOut: { x: 60, y: -60 } }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: drone.id, channel: 'y', timeMs: 600, value: 200 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: drone.id, channel: 'x', timeMs: 800, value: 650 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: drone.id, channel: 'y', timeMs: 800, value: 420 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: drone.id, channel: 'x', timeMs: 1000, value: 740 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: drone.id, channel: 'y', timeMs: 1000, value: 280 }, clipId, 'forward');

  // Return track with its own duration and hold keyframe!
  store.updateMotionSettings(board.id, { durationMs: 600, track: 'reverse' }, clipId);
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: drone.id, channel: 'x', timeMs: 0, value: 740, hold: true }, clipId, 'reverse');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: drone.id, channel: 'x', timeMs: 300, value: 300 }, clipId, 'reverse');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: drone.id, channel: 'x', timeMs: 600, value: 40, easing: 'ease-in-out' }, clipId, 'reverse');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: drone.id, channel: 'y', timeMs: 0, value: 280 }, clipId, 'reverse');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: drone.id, channel: 'y', timeMs: 600, value: 280 }, clipId, 'reverse');

  // Hidden guide animation (must stay hidden / not blow up exporters).
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: hiddenGuide.id, channel: 'opacity', timeMs: 0, value: 0 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: hiddenGuide.id, channel: 'opacity', timeMs: 1000, value: 1 }, clipId, 'forward');

  const reloaded = loadDocument(saveDocument(store.document));
  const clip = getMotionClip(reloaded.nodes[board.id]!.motion!, clipId);
  assert.equal(clipDurationMs(clip, 'forward'), 1000);
  assert.equal(clipDurationMs(clip, 'reverse'), 600);

  // Mixed-axis hold segment (600..800): sampleSpatialPositionAndTangent must hold X=400, Y=200 cleanly without curve sweep.
  const xTr = clip.channelTracks!.find((t) => t.nodeId === drone.id && t.channel === 'x')!;
  const yTr = clip.channelTracks!.find((t) => t.nodeId === drone.id && t.channel === 'y')!;
  const holdMid = sampleSpatialPositionAndTangent(xTr, yTr, 700, 40, 280);
  assert.ok(holdMid !== null);
  assert.equal(holdMid.x, 400);
  assert.equal(holdMid.y, 200);
  assert.equal(holdMid.hasCurve, false);

  // Check evaluateMotionClipAtTime on both forward and reverse — no NaN positions or rotations.
  for (const ms of [0, 199, 200, 400, 599, 600, 700, 799, 800, 900, 1000]) {
    const snap = evaluateMotionClipAtTime(reloaded.nodes, board.id, clip, 'forward', ms)[drone.id]!;
    assert.ok(Number.isFinite(snap.position.x) && Number.isFinite(snap.position.y) && Number.isFinite(snap.rotation));
  }
  for (const ms of [0, 150, 299, 300, 450, 600]) {
    const snap = evaluateMotionClipAtTime(reloaded.nodes, board.id, clip, 'reverse', ms)[drone.id]!;
    assert.ok(Number.isFinite(snap.position.x) && Number.isFinite(snap.position.y) && Number.isFinite(snap.rotation));
  }

  // Interactive click trigger forward at 0.5x speed: 400ms real -> 200ms clip.
  const initRt = createInitialMotionRuntimes(reloaded.nodes, board.id, 0);
  const triggered = triggerMotionRuntime(reloaded.nodes[board.id]!.motion!, initRt[board.id], board.id, 'click', 0, clipId);
  assert.ok(triggered !== null);
  let rts: typeof initRt = { ...initRt, [board.id]: triggered };
  for (let t = 50; t <= 400; t += 50) {
    rts = advanceMotionRuntimes(reloaded.nodes, rts, t).runtimes;
  }
  assert.ok(Math.abs(rts[board.id]!.clipStates![clipId]!.currentMs - 200) < 1e-6);

  const exported = assertExportAllFour(reloaded.nodes, board.id, clip, 'Stress2');
  assert.ok(exported.gsap.includes('tl.timeScale(0.5);'));
  assert.ok(exported.css.includes('2000ms'), 'Forward duration 1000ms at 0.5x must be 2000ms in CSS');
  assert.ok(exported.css.includes('1200ms'), 'Reverse duration 600ms at 0.5x must be 1200ms in CSS');
  assert.equal(exported.lottie.op, 120, 'Lottie op at 0.5x speed must double from 60 to 120 frames');
});

test('Stress Project 3: SaaS Interactive Card — All 16 channels, Preset Block + Manual Override, Hold snaps, Work Area & 2x speed', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'SaaSBoard',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 1024, height: 768 },
      fills: [{ type: 'solid', color: '#F8FAFC', opacity: 1 }],
    }),
    store.rootId,
  );
  const card = store.add(
    createRect({
      name: 'PricingCard',
      position: { x: 100, y: 100 },
      size: { width: 320, height: 220 },
      cornerRadius: 16,
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
      strokes: [{ color: '#E2E8F0', width: 1, align: 'center' }],
    }),
    board.id,
  );
  const headline = store.add(
    createText({
      name: 'PriceText',
      text: '$49/mo Pro Plan',
      position: { x: 124, y: 140 },
      size: { width: 260, height: 48 },
      fontSize: 28,
      fills: [{ type: 'solid', color: '#0F172A', opacity: 1 }],
    }),
    board.id,
  );
  const cta = store.add(
    createRect({
      name: 'CTABtn',
      position: { x: 124, y: 240 },
      size: { width: 160, height: 44 },
      cornerRadius: 10,
      fills: [{ type: 'solid', color: '#4F46E5', opacity: 1 }],
    }),
    board.id,
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(
    board.id,
    {
      name: 'CardUpgrade',
      durationMs: 800,
      trigger: 'click',
      mode: 'toggle',
      hitTargetNodeId: cta.id,
      playbackRate: 2,
    },
    clipId,
  );
  store.setMotionClipWorkArea(board.id, { startMs: 100, endMs: 700 }, clipId);

  // Layer a preset block AND manual keyframes on the same card.
  applyPresetBlockToStore(store, {
    targetNodeId: board.id,
    layerNodeId: card.id,
    clipId,
    track: 'forward',
    presetId: 'pop-in',
    startMs: 0,
    mode: 'drop',
  });
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'x', timeMs: 0, value: 100 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'x', timeMs: 400, value: 120, easing: 'ease-out' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'y', timeMs: 0, value: 100 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'y', timeMs: 400, value: 84 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'width', timeMs: 0, value: 320 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'width', timeMs: 800, value: 360 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'height', timeMs: 0, value: 220 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'height', timeMs: 800, value: 260 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'cornerRadius', timeMs: 0, value: 16 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'cornerRadius', timeMs: 800, value: 28 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'stroke', timeMs: 0, value: '#E2E8F0', hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'stroke', timeMs: 400, value: '#4F46E5' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'strokeWidth', timeMs: 0, value: 1 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'strokeWidth', timeMs: 400, value: 3 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'layerBlur', timeMs: 0, value: 8, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'layerBlur', timeMs: 300, value: 0 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'backgroundBlur', timeMs: 0, value: 0 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'backgroundBlur', timeMs: 800, value: 12 }, clipId, 'forward');

  // Text hold typewriter steps.
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: headline.id, channel: 'textReveal', timeMs: 0, value: 0, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: headline.id, channel: 'textReveal', timeMs: 200, value: 35, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: headline.id, channel: 'textReveal', timeMs: 400, value: 70, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: headline.id, channel: 'textReveal', timeMs: 600, value: 100 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: headline.id, channel: 'letterSpacing', timeMs: 0, value: -0.5 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: headline.id, channel: 'letterSpacing', timeMs: 600, value: 2 }, clipId, 'forward');

  store.addMotionMarker(board.id, { timeMs: 200, label: 'Step1' }, clipId);
  store.addMotionMarker(board.id, { timeMs: 400, label: 'Highlight' }, clipId);
  store.addMotionMarker(board.id, { timeMs: 600, label: 'Ready' }, clipId);

  const reloaded = loadDocument(saveDocument(store.document));
  const clip = getMotionClip(reloaded.nodes[board.id]!.motion!, clipId);
  assert.equal(clip.hitTargetNodeId, cta.id);
  assert.equal(clip.workArea?.startMs, 100);
  assert.equal(clip.workArea?.endMs, 700);
  assert.equal(resolveClipPlaybackRate(clip), 2);

  // Evaluate across the whole timeline — zero NaN values.
  for (let ms = 0; ms <= 800; ms += 50) {
    const ev = evaluateMotionClipAtTime(reloaded.nodes, board.id, clip, 'forward', ms);
    const c = ev[card.id]!;
    assert.ok(Number.isFinite(c.position.x) && Number.isFinite(c.size.width) && Number.isFinite(c.opacity));
  }

  const exported = assertExportAllFour(reloaded.nodes, board.id, clip, 'Stress3');
  assert.ok(exported.css.includes('400ms'));
  assert.ok(exported.gsap.includes('tl.timeScale(2);'));
  assert.equal(exported.lottie.markers?.length, 3);
});

test('Stress Project 4: Stop-motion Hold edge cases — tight 1ms/2ms gaps, trailing Hold, single-kf Hold, ping-pong & loop at 3x', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'StopMotion',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 320, height: 320 },
      fills: [{ type: 'solid', color: '#18181B', opacity: 1 }],
    }),
    store.rootId,
  );
  const sprite = store.add(
    createRect({
      name: 'Sprite',
      position: { x: 10, y: 10 },
      size: { width: 48, height: 48 },
      fills: [{ type: 'solid', color: '#FACC15', opacity: 1 }],
    }),
    board.id,
  );
  const single = store.add(
    createRect({
      name: 'SingleKf',
      position: { x: 100, y: 100 },
      size: { width: 32, height: 32 },
      fills: [{ type: 'solid', color: '#A855F7', opacity: 1 }],
    }),
    board.id,
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(
    board.id,
    { name: 'PixelLoop', durationMs: 600, trigger: 'auto', mode: 'ping-pong', playbackRate: 3 },
    clipId,
  );

  // Rapid 60fps-style Hold gaps (17ms spacing) + trailing Hold keyframe at 600ms + spring easing on Hold!
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: sprite.id, channel: 'x', timeMs: 0, value: 10, hold: true, easing: 'spring' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: sprite.id, channel: 'x', timeMs: 17, value: 40, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: sprite.id, channel: 'x', timeMs: 34, value: 80, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: sprite.id, channel: 'x', timeMs: 51, value: 120, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: sprite.id, channel: 'x', timeMs: 300, value: 220, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: sprite.id, channel: 'x', timeMs: 600, value: 10, hold: true }, clipId, 'forward');

  // Single-keyframe Hold track.
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: single.id, channel: 'opacity', timeMs: 250, value: 0.5, hold: true }, clipId, 'forward');

  const reloaded = loadDocument(saveDocument(store.document));
  const clip = getMotionClip(reloaded.nodes[board.id]!.motion!, clipId);
  const xTr = clip.channelTracks!.find((t) => t.nodeId === sprite.id && t.channel === 'x')!;
  assert.equal(sampleChannelTrackAtTime(xTr, 0), 10);
  assert.equal(sampleChannelTrackAtTime(xTr, 16), 10);
  assert.equal(sampleChannelTrackAtTime(xTr, 17), 40);
  assert.equal(sampleChannelTrackAtTime(xTr, 33), 40);
  assert.equal(sampleChannelTrackAtTime(xTr, 34), 80);
  assert.equal(sampleChannelTrackAtTime(xTr, 50), 80);
  assert.equal(sampleChannelTrackAtTime(xTr, 51), 120);
  assert.equal(sampleChannelTrackAtTime(xTr, 299), 120);
  assert.equal(sampleChannelTrackAtTime(xTr, 300), 220);
  assert.equal(sampleChannelTrackAtTime(xTr, 599), 220);
  assert.equal(sampleChannelTrackAtTime(xTr, 600), 10);

  // Ping-pong at 3x speed: 600ms clip plays forward in 200ms real time, then bounces backward!
  let rts = createInitialMotionRuntimes(reloaded.nodes, board.id, 0);
  for (const t of [50, 100, 150, 200]) {
    rts = advanceMotionRuntimes(reloaded.nodes, rts, t).runtimes;
  }
  const atPeak = rts[board.id]!.clipStates![clipId]!;
  assert.ok(atPeak.currentMs >= 599 && atPeak.currentMs <= 600, `Expected near 600ms peak, got ${atPeak.currentMs}`);
  rts = advanceMotionRuntimes(reloaded.nodes, rts, 250).runtimes;
  const bouncing = rts[board.id]!.clipStates![clipId]!;
  assert.ok(bouncing.direction === -1, `Expected ping-pong direction=-1 after peak, got ${bouncing.direction}`);
  assert.ok(Math.abs(bouncing.currentMs - 450) < 1e-6, `Expected 450ms bouncing back (600 - 50*3), got ${bouncing.currentMs}`);

  // Switch to loop at 3x speed and confirm wrap-around stays in [0, 600].
  store.updateMotionSettings(board.id, { mode: 'loop' }, clipId);
  let loopRts = createInitialMotionRuntimes(store.document.nodes, board.id, 0);
  for (let t = 50; t <= 450; t += 50) {
    loopRts = advanceMotionRuntimes(store.document.nodes, loopRts, t).runtimes;
    const cm = loopRts[board.id]!.clipStates![clipId]!.currentMs;
    assert.ok(cm >= 0 && cm <= 600 && Number.isFinite(cm), `Loop currentMs out of bounds: ${cm}`);
  }

  assertExportAllFour(reloaded.nodes, board.id, clip, 'Stress4-PingPong');
  const loopClip = getMotionClip(store.document.nodes[board.id]!.motion!, clipId);
  assertExportAllFour(store.document.nodes, board.id, loopClip, 'Stress4-Loop');
});

test('Stress Project 5: Extreme 12-layer Multi-Clip Chaos — boundary rates 0.1x/5x, NaN/Infinity guards, zero-span bars, Undo/Redo & delete pruning', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'ChaosBoard',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 1440, height: 900 },
      fills: [{ type: 'solid', color: '#0B1120', opacity: 1 }],
    }),
    store.rootId,
  );

  const layers = Array.from({ length: 12 }, (_, idx) =>
    store.add(
      createRect({
        name: `Layer_${idx}`,
        position: { x: 40 + idx * 90, y: 100 + (idx % 3) * 140 },
        size: { width: 64, height: 64 },
        fills: [{ type: 'solid', color: idx % 2 === 0 ? '#3B82F6' : '#EC4899', opacity: 1 }],
      }),
      board.id,
    ),
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipA = getMotionClip(tl).id;
  const clipB = store.addMotionClip(board.id, { name: 'HoverClip', trigger: 'hover', mode: 'toggle', durationMs: 400, channelOnly: true }).id;
  const clipC = store.addMotionClip(board.id, { name: 'ClickClip', trigger: 'click', mode: 'once', durationMs: 200, channelOnly: true }).id;

  // Boundary rates including NaN, Infinity, negative, 0.
  assert.equal(resolveClipPlaybackRate({ playbackRate: Number.NaN }), 1);
  assert.equal(resolveClipPlaybackRate({ playbackRate: Number.POSITIVE_INFINITY }), 1);
  assert.equal(resolveClipPlaybackRate({ playbackRate: -5 }), 0.1);
  assert.equal(resolveClipPlaybackRate({ playbackRate: 0 }), 0.1);
  assert.equal(resolveClipPlaybackRate({ playbackRate: 999 }), 5);

  store.updateMotionSettings(board.id, { name: 'UltraSlow', durationMs: 1000, trigger: 'auto', playbackRate: 0.1 }, clipA);
  store.updateMotionSettings(board.id, { playbackRate: 5, hitTargetNodeId: layers[11]!.id }, clipB);
  store.updateMotionSettings(board.id, { playbackRate: 0.25 }, clipC);

  // Zero-duration layer bar & out-of-range bar.
  store.setMotionLayerBar(board.id, layers[0]!.id, { inMs: 500, outMs: 500 }, clipA);
  store.setMotionLayerBar(board.id, layers[1]!.id, { inMs: 1200, outMs: 1400 }, clipA);

  // Animate all 12 layers across Clip A with alternating Hold & smooth keyframes + markers.
  for (let i = 0; i < layers.length; i++) {
    const node = layers[i]!;
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: node.id, channel: 'x', timeMs: 0, value: node.position.x, hold: i % 2 === 0 }, clipA, 'forward');
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: node.id, channel: 'x', timeMs: 500, value: node.position.x + 80, easing: i % 3 === 0 ? 'spring' : 'ease-in-out' }, clipA, 'forward');
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: node.id, channel: 'opacity', timeMs: 0, value: 0.2, hold: i % 3 === 1 }, clipA, 'forward');
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: node.id, channel: 'opacity', timeMs: 1000, value: 1 }, clipA, 'forward');
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: node.id, channel: 'rotation', timeMs: 0, value: 0 }, clipB, 'forward');
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: node.id, channel: 'rotation', timeMs: 400, value: Math.PI / 4 }, clipB, 'forward');
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: node.id, channel: 'width', timeMs: 0, value: 64, hold: true }, clipC, 'forward');
    store.upsertMotionChannelKeyframe(board.id, { targetNodeId: node.id, channel: 'width', timeMs: 200, value: 96 }, clipC, 'forward');
  }
  for (let m = 0; m < 10; m++) {
    store.addMotionMarker(board.id, { timeMs: m * 100, label: `Beat ${m}` }, clipA);
  }

  // Delete animated layer & hitTargetNodeId -> verify pruning leaves no dangling references.
  store.remove(layers[11]!.id);
  const clipBAfterDel = getMotionClip(store.document.nodes[board.id]!.motion!, clipB);
  assert.equal(clipBAfterDel.hitTargetNodeId, undefined, 'Deleting hitTargetNodeId must prune reference');

  // Undo deletion restores layer cleanly, redo removes again.
  store.undo();
  assert.ok(store.document.nodes[layers[11]!.id] !== undefined);
  store.redo();

  // Save/load round-trip across all 3 clips + extreme speeds.
  const reloaded = loadDocument(saveDocument(store.document));
  const rA = getMotionClip(reloaded.nodes[board.id]!.motion!, clipA);
  const rB = getMotionClip(reloaded.nodes[board.id]!.motion!, clipB);
  const rC = getMotionClip(reloaded.nodes[board.id]!.motion!, clipC);

  assert.equal(resolveClipPlaybackRate(rA), 0.1);
  assert.equal(resolveClipPlaybackRate(rB), 5);
  assert.equal(resolveClipPlaybackRate(rC), 0.25);

  // Run all 3 clips through all 4 exporters with full AST, brace, NaN, times, and Lottie checks.
  const expA = assertExportAllFour(reloaded.nodes, board.id, rA, 'Stress5-ClipA-0.1x');
  const expB = assertExportAllFour(reloaded.nodes, board.id, rB, 'Stress5-ClipB-5x');
  const expC = assertExportAllFour(reloaded.nodes, board.id, rC, 'Stress5-ClipC-0.25x');

  // Layer 1 has outMs=1400ms, so Clip A effective span is 1400ms (at 0.1x = 14s = 840 frames).
  assert.equal(expA.lottie.op, 840, '1400ms effective span at 0.1x speed = 14s = 840 frames');
  assert.equal(expB.lottie.op, 5, '400ms at 5x speed = 0.08s = 5 frames (rounded from 4.8)');
  assert.equal(expC.lottie.op, 48, '200ms at 0.25x speed = 0.8s = 48 frames');
  assert.ok(expA.css.includes('14000ms'));
  assert.ok(expB.css.includes('80ms'));
  assert.ok(expC.css.includes('800ms'));
  assert.ok(expA.gsap.includes('tl.timeScale(0.1);'));
  assert.ok(expB.gsap.includes('tl.timeScale(5);'));
  assert.ok(expC.gsap.includes('tl.timeScale(0.25);'));
  assert.equal(expA.lottie.markers?.length, 10);
});

test('Stress Project 6: Forensic Hold Parity — Lottie h:1 on all properties, GSAP per-channel Hold isolation, textReveal Hold, duplicate clip marker IDs', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'ParityBoard',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 500, height: 400 },
      fills: [{ type: 'solid', color: '#0F172A', opacity: 1 }],
    }),
    store.rootId,
  );
  const card = store.add(
    createRect({
      name: 'HybridCard',
      position: { x: 40, y: 40 },
      size: { width: 120, height: 80 },
      cornerRadius: 8,
      fills: [{ type: 'solid', color: '#22C55E', opacity: 1 }],
      strokes: [{ color: '#E2E8F0', width: 2, align: 'center' }],
    }),
    board.id,
  );
  const caption = store.add(
    createText({
      name: 'Caption',
      text: 'Hello World',
      position: { x: 40, y: 160 },
      size: { width: 200, height: 40 },
      fontSize: 20,
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
    }),
    board.id,
  );
  const ring = store.add(
    {
      ...createRect({
        name: 'Ring',
        position: { x: 260, y: 60 },
        size: { width: 120, height: 120 },
      }),
      type: 'path',
      contours: [bezierEllipseContour({ size: { width: 120, height: 120 } })],
      fills: [],
      strokes: [{ color: '#A855F7', width: 4, align: 'center' }],
      trimStart: 0,
      trimEnd: 100,
      trimOffset: 0,
    } as unknown as PathNode,
    board.id,
  );

  const tl = store.createChannelMotionTimeline(board.id);
  const clipId = getMotionClip(tl).id;
  store.updateMotionSettings(board.id, { name: 'ParityClip', durationMs: 600, playbackRate: 1.5 }, clipId);

  // HybridCard: smooth X (NO hold!) + Hold on opacity, width, fill, stroke, strokeWidth, cornerRadius!
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'x', timeMs: 0, value: 40 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'x', timeMs: 600, value: 240, easing: 'linear' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'opacity', timeMs: 0, value: 0.2, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'opacity', timeMs: 600, value: 1 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'width', timeMs: 0, value: 120, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'width', timeMs: 600, value: 200 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'fill', timeMs: 0, value: '#22C55E', hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'fill', timeMs: 600, value: '#EF4444' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'stroke', timeMs: 0, value: '#E2E8F0', hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'stroke', timeMs: 600, value: '#38BDF8' }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'strokeWidth', timeMs: 0, value: 2, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'strokeWidth', timeMs: 600, value: 8 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'cornerRadius', timeMs: 0, value: 8, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: card.id, channel: 'cornerRadius', timeMs: 600, value: 32 }, clipId, 'forward');

  // Caption: Hold on textReveal.
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: caption.id, channel: 'textReveal', timeMs: 0, value: 0, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: caption.id, channel: 'textReveal', timeMs: 300, value: 50, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: caption.id, channel: 'textReveal', timeMs: 600, value: 100 }, clipId, 'forward');

  // Ring: Hold on trimEnd & trimOffset.
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: ring.id, channel: 'trimEnd', timeMs: 0, value: 20, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: ring.id, channel: 'trimEnd', timeMs: 600, value: 100 }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: ring.id, channel: 'trimOffset', timeMs: 0, value: 0, hold: true }, clipId, 'forward');
  store.upsertMotionChannelKeyframe(board.id, { targetNodeId: ring.id, channel: 'trimOffset', timeMs: 600, value: 180 }, clipId, 'forward');

  store.addMotionMarker(board.id, { timeMs: 300, label: 'Half' }, clipId);

  // Duplicate clip must produce independent marker IDs while keeping playbackRate.
  const dup = store.duplicateMotionClip(board.id, clipId);
  assert.ok(dup !== null);
  assert.equal(resolveClipPlaybackRate(dup), 1.5);
  assert.equal(dup.markers?.length, 1);
  const orig = getMotionClip(store.document.nodes[board.id]!.motion!, clipId);
  assert.notEqual(dup.markers![0]!.id, orig.markers![0]!.id, 'Duplicated clip must clone fresh marker IDs');

  const exported = assertExportAllFour(store.document.nodes, board.id, orig, 'Stress6-Parity');

  // Verify GSAP keeps smooth X as tl.to while putting held opacity/width/borderRadius into tl.set!
  assert.ok(
    exported.gsap.includes('tl.to(q(\'[data-layer="hybridcard"]\'), {"x":200'),
    `Expected smooth X to stay in tl.to, got:\n${exported.gsap}`,
  );
  assert.ok(
    exported.gsap.includes('tl.set(q(\'[data-layer="hybridcard"]\'), {"opacity":1,"width":200'),
    `Expected held opacity/width in tl.set, got:\n${exported.gsap}`,
  );
  // Verify GSAP textReveal uses tl.set instead of tl.to!
  assert.ok(
    exported.gsap.includes('tl.set(__reveal_caption_0, { p: 50 }, 0.3);'),
    `Expected held textReveal to emit tl.set, got:\n${exported.gsap}`,
  );

  // Verify Lottie emits h:1 on opacity, scale, fill, stroke, strokeWidth, cornerRadius, trimEnd, trimOffset!
  const cardLayer = exported.lottie.layers.find((l) => (l as { nm: string }).nm === 'HybridCard') as {
    ks: { o: { k: { h?: number }[] }; s: { k: { h?: number }[] } };
    shapes: { it: { ty: string; r?: { k: { h?: number }[] }; c?: { k: { h?: number }[] }; w?: { k: { h?: number }[] } }[] }[];
  };
  assert.equal(cardLayer.ks.o.k[0]?.h, 1, 'Lottie opacity Hold must emit h: 1');
  assert.equal(cardLayer.ks.s.k[0]?.h, 1, 'Lottie scale Hold must emit h: 1');
  const rc = cardLayer.shapes[0]!.it.find((i) => i.ty === 'rc')!;
  const st = cardLayer.shapes[0]!.it.find((i) => i.ty === 'st')!;
  const fl = cardLayer.shapes[0]!.it.find((i) => i.ty === 'fl')!;
  assert.equal(rc.r?.k[0]?.h, 1, 'Lottie cornerRadius Hold must emit h: 1');
  assert.equal(st.c?.k[0]?.h, 1, 'Lottie stroke color Hold must emit h: 1');
  assert.equal(st.w?.k[0]?.h, 1, 'Lottie stroke width Hold must emit h: 1');
  assert.equal(fl.c?.k[0]?.h, 1, 'Lottie fill color Hold must emit h: 1');

  const ringLayer = exported.lottie.layers.find((l) => (l as { nm: string }).nm === 'Ring') as {
    shapes: { it: { ty: string; e?: { k: { h?: number }[] }; o?: { k: { h?: number }[] } }[] }[];
  };
  const tm = ringLayer.shapes[0]!.it.find((i) => i.ty === 'tm')!;
  assert.equal(tm.e?.k[0]?.h, 1, 'Lottie Trim End Hold must emit h: 1');
  assert.equal(tm.o?.k[0]?.h, 1, 'Lottie Trim Offset Hold must emit h: 1');
});

