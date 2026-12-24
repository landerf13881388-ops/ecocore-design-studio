import test from 'node:test';
import assert from 'node:assert/strict';
import { DocumentStore } from '../document/store';
import { createFrame, createRect } from '../scene/factory';
import { sortChannelKeyframes } from './channelMotion';
import { evaluateMotionClipAtTime, getMotionClips } from './motion';
import {
  collectAnimatedClipRoots,
  computePlaybackStaticOccluders,
  MotionPlaybackClock,
  playbackFrameHasOrderOverlap,
  prepareClipPlaybackPlan,
} from './playbackClock';

test('MotionPlaybackClock: emits timestamps, deduplicates identical ticks, and cleans up subscribers', () => {
  const clock = new MotionPlaybackClock();
  const seen: Array<{ ms: number; playing: boolean }> = [];
  const unsub = clock.subscribe((ms, playing) => {
    seen.push({ ms, playing });
  });

  assert.equal(clock.listenerCount(), 1);
  assert.equal(clock.getMs(), 0);
  assert.equal(clock.isPlaying(), false);

  clock.emit(120, true);
  clock.emit(120, true); // deduplicated
  clock.emit(240, true);
  clock.emit(240, false);

  assert.deepEqual(seen, [
    { ms: 120, playing: true },
    { ms: 240, playing: true },
    { ms: 240, playing: false },
  ]);
  assert.equal(clock.getMs(), 240);
  assert.equal(clock.isPlaying(), false);

  unsub();
  assert.equal(clock.listenerCount(), 0);
  clock.emit(300, true);
  assert.equal(seen.length, 3);
});

test('sortChannelKeyframes: returns original array reference without allocation when already normalized and sorted', () => {
  const sorted = [
    { id: 'k1', timeMs: 0, value: 10, easing: 'linear' as const },
    { id: 'k2', timeMs: 150, value: 50, easing: 'ease-out' as const },
    { id: 'k3', timeMs: 300, value: 100, easing: 'ease-in-out' as const },
  ];
  assert.equal(sortChannelKeyframes(sorted), sorted);

  const unsorted = [
    { id: 'k2', timeMs: 300.4, value: 100, easing: 'ease-out' as const },
    { id: 'k1', timeMs: 0, value: 10, easing: 'linear' as const },
  ];
  const normalized = sortChannelKeyframes(unsorted);
  assert.notEqual(normalized, unsorted);
  assert.deepEqual(
    normalized.map((k) => k.timeMs),
    [0, 300],
  );
});

test('prepareClipPlaybackPlan: matches evaluateMotionClipAtTime 100% while leaving static siblings untouched on prototype', () => {
  const store = new DocumentStore();
  const ab = createFrame({
    name: 'Artboard',
    position: { x: 0, y: 0 },
    size: { width: 800, height: 600 },
  });
  store.add(ab, store.rootId);

  const staticBg = createRect({
    name: 'Static Card',
    position: { x: 40, y: 40 },
    size: { width: 300, height: 200 },
  });
  const mover = createRect({
    name: 'Animated Pill',
    position: { x: 100, y: 120 },
    size: { width: 120, height: 48 },
  });
  const fxNode = createRect({
    name: 'FX Badge',
    position: { x: 420, y: 120 },
    size: { width: 80, height: 80 },
  });
  store.add(staticBg, ab.id);
  store.add(mover, ab.id);
  store.add(fxNode, ab.id);

  const tl = store.createChannelMotionTimeline(ab.id);
  const clipId = getMotionClips(tl)[0]!.id;

  store.upsertMotionChannelKeyframe(
    ab.id,
    { targetNodeId: mover.id, channel: 'x', timeMs: 0, value: 100 },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    ab.id,
    { targetNodeId: mover.id, channel: 'x', timeMs: 300, value: 340, easing: 'ease-out' },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    ab.id,
    { targetNodeId: mover.id, channel: 'opacity', timeMs: 0, value: 0.2 },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    ab.id,
    { targetNodeId: mover.id, channel: 'opacity', timeMs: 300, value: 1 },
    clipId,
    'forward',
  );
  store.upsertMotionPresetBlock(
    ab.id,
    {
      id: 'blk-pop',
      nodeId: fxNode.id,
      presetId: 'pop-in',
      startMs: 50,
      endMs: 300,
      easing: 'ease-out',
    },
    clipId,
    'forward',
  );

  const clip = getMotionClips(store.nodes[ab.id]!.motion!)[0]!;
  // DocumentStore freezes `doc.nodes` in production/dev — verify prototype overlay never throws on frozen maps!
  const frozenNodes = Object.freeze({ ...store.nodes });
  const plan = prepareClipPlaybackPlan(frozenNodes, ab.id, clip, 'forward');

  assert.equal(plan.isEmpty, false);
  assert.equal(plan.backdropEligible, true);
  assert.deepEqual([...plan.minimalRoots].sort(), [fxNode.id, mover.id].sort());

  for (const t of [0, 75, 150, 225, 300]) {
    const expected = evaluateMotionClipAtTime(frozenNodes, ab.id, clip, 'forward', t);
    const fast = plan.evaluate(t)!;

    // 100% parity on animated nodes
    assert.ok(Math.abs(fast[mover.id]!.position.x - expected[mover.id]!.position.x) < 1e-6);
    assert.ok(Math.abs(fast[mover.id]!.opacity - expected[mover.id]!.opacity) < 1e-6);
    assert.ok(Math.abs(fast[fxNode.id]!.size.width - expected[fxNode.id]!.size.width) < 1e-6);
    assert.ok(Math.abs(fast[fxNode.id]!.opacity - expected[fxNode.id]!.opacity) < 1e-6);

    // Static sibling is read straight through the prototype chain without per-frame copying
    assert.equal(fast[staticBg.id], frozenNodes[staticBg.id]);
    assert.equal(Object.prototype.hasOwnProperty.call(fast, staticBg.id), false);
  }
});

test('Playback static backdrop occlusion detector catches static foreground layers painted above moving layers', () => {
  const store = new DocumentStore();
  const ab = createFrame({
    name: 'Artboard',
    position: { x: 0, y: 0 },
    size: { width: 800, height: 600 },
  });
  store.add(ab, store.rootId);

  const backStatic = createRect({
    name: 'Background',
    position: { x: 0, y: 0 },
    size: { width: 800, height: 600 },
  });
  const movingLayer = createRect({
    name: 'Mover',
    position: { x: 50, y: 100 },
    size: { width: 100, height: 100 },
  });
  const frontStatic = createRect({
    name: 'Foreground Banner',
    position: { x: 300, y: 80 },
    size: { width: 160, height: 160 },
  });
  store.add(backStatic, ab.id);
  store.add(movingLayer, ab.id);
  store.add(frontStatic, ab.id);

  const tl = store.createChannelMotionTimeline(ab.id);
  const clipId = getMotionClips(tl)[0]!.id;
  store.upsertMotionChannelKeyframe(
    ab.id,
    { targetNodeId: movingLayer.id, channel: 'x', timeMs: 0, value: 50 },
    clipId,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    ab.id,
    { targetNodeId: movingLayer.id, channel: 'x', timeMs: 300, value: 320, easing: 'linear' },
    clipId,
    'forward',
  );

  const clip = getMotionClips(store.nodes[ab.id]!.motion!)[0]!;
  const roots = collectAnimatedClipRoots(store.nodes, ab.id, clip, 'forward');
  assert.equal(roots.backdropEligible, true);

  const occluders = computePlaybackStaticOccluders(store.nodes, store.rootId, roots.minimalRoots);
  // Only `frontStatic` is painted AFTER `movingLayer`; `backStatic` is behind so it does not occlude.
  assert.equal(occluders.length, 1);

  const plan = prepareClipPlaybackPlan(store.nodes, ab.id, clip, 'forward');
  // At 0ms, movingLayer is at x=50..150 — clear of frontStatic (x=300..460): safe to use backdrop!
  assert.equal(
    playbackFrameHasOrderOverlap(occluders, plan.evaluate(0)!, roots.minimalRoots),
    false,
  );
  // At 300ms, movingLayer slides behind frontStatic (x=320..420): MUST fall back to full Z-order paint!
  assert.equal(
    playbackFrameHasOrderOverlap(occluders, plan.evaluate(300)!, roots.minimalRoots),
    true,
  );
});

test('playbackFrameHasOrderOverlap expands bounds by DropShadow / Glow bleed so halo never paints over foreground occluder', () => {
  const store = new DocumentStore();
  const ab = createFrame({
    name: 'Glow Stage',
    isArtboard: true,
    position: { x: 0, y: 0 },
    size: { width: 800, height: 600 },
  });
  store.add(ab, store.rootId);
  // Layer sits 12px left of foreground occluder (x=100..200 vs x=212..312): geometry doesn't touch,
  // but a 28px Glow Pulse halo bleeds 16px across the occluder edge!
  const glowCard = createRect({
    name: 'Glow Card',
    position: { x: 100, y: 100 },
    size: { width: 100, height: 100 },
  });
  const frontCard = createRect({
    name: 'Foreground Card',
    position: { x: 212, y: 100 },
    size: { width: 100, height: 100 },
  });
  store.add(glowCard, ab.id);
  store.add(frontCard, ab.id);

  const occluders = computePlaybackStaticOccluders(store.nodes, store.rootId, [glowCard.id]);
  assert.equal(occluders.length, 1);
  // Without shadow: no overlap
  assert.equal(playbackFrameHasOrderOverlap(occluders, store.nodes, [glowCard.id]), false);

  // With 28px visible drop shadow: bleed reaches x=228 -> overlaps frontCard (x=212)!
  const withGlow = {
    ...store.nodes,
    [glowCard.id]: {
      ...store.nodes[glowCard.id]!,
      effects: {
        dropShadow: { color: '#22C55E', opacity: 0.7, x: 0, y: 4, blur: 28, visible: true },
      },
    },
  };
  assert.equal(playbackFrameHasOrderOverlap(occluders, withGlow, [glowCard.id]), true);
});

