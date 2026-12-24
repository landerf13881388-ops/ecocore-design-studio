import test from 'node:test';
import assert from 'node:assert/strict';
import { DocumentStore } from '../document/store';
import { duplicateRoots } from '../document/duplicate';
import { loadDocument, saveDocument } from '../document/persistence';
import { createEllipse, createFrame, createGroup, createRect, createText } from '../scene/factory';
import { hitTestAll } from '../input/hit';
import {
  advanceEcoFlowRuntime,
  areEcoFlowPortTypesCompatible,
  collectCompletedMotionClips,
  collectEcoFlowHotspots,
  collectEcoFlowTextInputOverlays,
  composePinnedLayersIntoArtboard,
  composeSceneWithEcoFlow,
  createEcoFlowRuntimeState,
  dispatchEcoFlowLayerEvent,
  dispatchEcoFlowLayerEventFromHits,
  dispatchEcoFlowPageLoad,
  dispatchEcoFlowTextInputEvent,
  evaluateStringOperation,
  executeEcoFlowFetchCommand,
  extractJsonPath,
  findNonOverlappingNodePosition,
  getEcoFlowNodeTargetStatus,
  getEcoFlowOwnedMotionKeys,
  getEcoFlowPinnedLayerIds,
  getEcoFlowPinnedMotionOwnerIds,
  isSafeEcoFlowFetchUrl,
  notifyEcoFlowMotionProgress,
  resetUnpinnedEcoFlowCardsOnArtboard,
  resolveEcoFlowFetchResult,
  resolveEcoFlowStartArtboard,
  resolveMotionAsset,
  resolvePresentStartArtboard,
  resolveSmartMotionPinLayerIds,
  transitionMotionRuntimesForArtboardEntry,
  triggerEcoFlowNodeManually,
  validateEcoFlowEdge,
} from './ecoflow';
import { computeFrameContentSize } from './prototype';
import {
  advanceMotionRuntimes,
  getMotionClips,
  triggerMotionRuntime,
  type MotionNodeRuntime,
} from './motion';

function setupAnimatedToggleStore() {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({
      name: 'Desktop',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 600 },
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
    }),
    store.rootId,
  );
  const toggleBtn = store.add(
    createRect({
      name: 'Toggle',
      position: { x: 140, y: 260 },
      size: { width: 80, height: 40 },
      cornerRadius: 20,
      fills: [{ type: 'solid', color: '#6366F1', opacity: 1 }],
    }),
    board.id,
  );
  const heading = store.add(
    createText({
      name: 'Status Label',
      text: 'Light Mode',
      position: { x: 100, y: 120 },
      size: { width: 200, height: 32 },
      color: '#111827',
    }),
    board.id,
  );
  store.createChannelMotionTimeline(toggleBtn.id);
  store.upsertMotionChannelKeyframe(toggleBtn.id, {
    targetNodeId: toggleBtn.id,
    channel: 'x',
    timeMs: 0,
    value: 140,
  });
  store.upsertMotionChannelKeyframe(toggleBtn.id, {
    targetNodeId: toggleBtn.id,
    channel: 'x',
    timeMs: 400,
    value: 180,
  });
  store.upsertMotionChannelKeyframe(
    toggleBtn.id,
    { targetNodeId: toggleBtn.id, channel: 'x', timeMs: 0, value: 180 },
    undefined,
    'reverse',
  );
  store.upsertMotionChannelKeyframe(
    toggleBtn.id,
    { targetNodeId: toggleBtn.id, channel: 'x', timeMs: 400, value: 140 },
    undefined,
    'reverse',
  );

  return { store, board, toggleBtn, heading };
}

test('MotionAssets: add, live-sync, rename, remove, undo/redo, and save/load round-trip', () => {
  const { store, toggleBtn } = setupAnimatedToggleStore();

  const asset = store.addOrUpdateMotionAsset(toggleBtn.id, undefined, 'Theme Toggle');
  assert.ok(asset !== null);
  assert.equal(asset.name, 'Theme Toggle');
  assert.equal(asset.sourceNodeId, toggleBtn.id);
  assert.equal(asset.playbackMode, 'toggle');
  assert.equal(asset.hasReturnTrack, true);
  assert.equal(store.motionAssets.length, 1);

  const resolved = resolveMotionAsset(store.document, asset);
  assert.equal(resolved.missing, false);
  assert.equal(resolved.node?.id, toggleBtn.id);

  assert.equal(store.renameMotionAsset(asset.id, 'Hero Theme Switch'), true);
  assert.equal(store.motionAssets[0]?.name, 'Hero Theme Switch');
  assert.equal(store.undo(), true);
  assert.equal(store.motionAssets[0]?.name, 'Theme Toggle');
  assert.equal(store.redo(), true);
  assert.equal(store.motionAssets[0]?.name, 'Hero Theme Switch');

  const serialized = saveDocument(store.document);
  const loaded = loadDocument(serialized);
  assert.equal(loaded.motionAssets?.length, 1);
  assert.equal(loaded.motionAssets?.[0]?.name, 'Hero Theme Switch');

  assert.equal(store.removeMotionAsset(asset.id), true);
  assert.equal(store.motionAssets.length, 0);
  assert.equal(store.undo(), true);
  assert.equal(store.motionAssets.length, 1);
});

test('EcoFlow type-safe port validation blocks mismatched types and self-loops', () => {
  const { store, toggleBtn, board } = setupAnimatedToggleStore();
  const card = store.addEcoFlowNode('ecomotion-card', 100, 100, { sourceNodeId: toggleBtn.id });
  const styleNode = store.addEcoFlowNode('set-style', 400, 100, { targetNodeId: board.id });
  const preview = store.addEcoFlowNode('live-preview', 700, 100, { artboardId: board.id });

  assert.equal(areEcoFlowPortTypesCompatible('signal', 'signal'), true);
  assert.equal(areEcoFlowPortTypesCompatible('signal', 'boolean'), false);
  assert.equal(areEcoFlowPortTypesCompatible('number', 'color'), false);
  assert.equal(areEcoFlowPortTypesCompatible('boolean', 'string'), true);

  const badType = validateEcoFlowEdge(store.ecoFlow, card.id, 'isOn', styleNode.id, 'run');
  assert.equal(badType.valid, false);
  assert.equal(store.connectEcoFlow(card.id, 'isOn', styleNode.id, 'run'), null);

  const selfLoop = validateEcoFlowEdge(store.ecoFlow, card.id, 'onOn', card.id, 'toggle');
  assert.equal(selfLoop.valid, false);

  assert.ok(store.connectEcoFlow(card.id, 'onOn', styleNode.id, 'run') !== null);
  assert.ok(store.connectEcoFlow(styleNode.id, 'done', preview.id, 'flow') !== null);
  assert.equal(store.ecoFlow.edges.length, 2);
});

test('EcoFlow Toggle -> 2 Artboards (A <-> B) with Pinned Layer & Present Output start authority', () => {
  const { store, board: boardA, toggleBtn } = setupAnimatedToggleStore();
  const boardB = store.add(
    createFrame({
      name: 'Desktop 2',
      isArtboard: true,
      position: { x: 600, y: 0 },
      size: { width: 400, height: 600 },
      fills: [{ type: 'solid', color: '#0F172A', opacity: 1 }],
    }),
    store.rootId,
  );
  // Also test duplicated same-name toggle on boardB
  const toggleCopyOnB = store.add(
    createRect({
      name: 'Toggle',
      position: { x: 140, y: 260 },
      size: { width: 80, height: 40 },
      fills: [{ type: 'solid', color: '#6366F1', opacity: 1 }],
    }),
    boardB.id,
  );

  const asset = store.addOrUpdateMotionAsset(toggleBtn.id, undefined, 'Theme Toggle')!;
  const card = store.addEcoFlowNode(
    'ecomotion-card',
    40,
    120,
    { assetId: asset.id, pinAcrossArtboards: true },
    'Theme Toggle',
  );
  const abANode = store.addEcoFlowNode('artboard', 360, 40, { artboardId: boardA.id }, 'Desktop');
  const abBNode = store.addEcoFlowNode('artboard', 360, 220, { artboardId: boardB.id }, 'Desktop 2');
  const output = store.addEcoFlowNode('live-preview', 680, 100, { artboardId: boardA.id });

  store.connectEcoFlow(card.id, 'onOn', abBNode.id, 'show');
  store.connectEcoFlow(card.id, 'onOff', abANode.id, 'show');
  store.connectEcoFlow(abBNode.id, 'onEnter', output.id, 'flow');
  store.connectEcoFlow(abANode.id, 'onEnter', output.id, 'flow');

  // Single Source of Truth start artboard resolves from Present Output
  assert.equal(resolveEcoFlowStartArtboard(store.document), boardA.id);

  // Pinned layer list contains toggleBtn
  const pinnedIds = getEcoFlowPinnedLayerIds(store.document);
  assert.deepEqual(pinnedIds, [toggleBtn.id]);

  // Grafting pinned layer onto boardB keeps exact relative position (140, 260) inside boardB
  const composedB = composePinnedLayersIntoArtboard(store.nodes, store.rootId, boardB.id, pinnedIds);
  assert.equal(composedB[boardB.id]?.children.includes(toggleBtn.id), true);
  assert.equal(composedB[toggleBtn.id]?.parent, boardB.id);
  assert.equal(composedB[toggleBtn.id]?.position.x, 140);
  assert.equal(composedB[toggleBtn.id]?.position.y, 260);

  let runtime = createEcoFlowRuntimeState(store.document);

  // Click 1 -> ON -> switches to boardB and pulses Present Output via onEnter!
  const click1 = dispatchEcoFlowLayerEvent(store.document, runtime, 'click', toggleBtn.id, 1000);
  runtime = click1.state;
  assert.equal(click1.handled, true);
  assert.equal(click1.motionCommands[0]?.command, 'forward');
  assert.equal(click1.navigationCommands[0]?.kind, 'navigate');
  if (click1.navigationCommands[0]?.kind === 'navigate') {
    assert.equal(click1.navigationCommands[0].targetArtboardId, boardB.id);
  }
  assert.equal(runtime.activeArtboardId, boardB.id);
  assert.equal(runtime.previewActiveCount, 1);

  // Click 2 on duplicated same-name button on boardB -> OFF -> switches BACK to boardA!
  const click2 = dispatchEcoFlowLayerEvent(store.document, runtime, 'click', toggleCopyOnB.id, 2000);
  runtime = click2.state;
  assert.equal(click2.handled, true);
  assert.equal(click2.motionCommands[0]?.command, 'reverse');
  assert.equal(click2.navigationCommands[0]?.kind, 'navigate');
  if (click2.navigationCommands[0]?.kind === 'navigate') {
    assert.equal(click2.navigationCommands[0].targetArtboardId, boardA.id);
  }
  assert.equal(runtime.activeArtboardId, boardA.id);
});

test('EcoFlow Counter -> Math -> Transform (rotation/scale/relative move) + Set Text template + Style FX', () => {
  const { store, toggleBtn, heading } = setupAnimatedToggleStore();

  const keyEvt = store.addEcoFlowNode('layer-event', 20, 100, { event: 'key', key: 'Space' });
  const counter = store.addEcoFlowNode('counter', 240, 100, {
    initial: 0,
    step: 1,
    useTarget: true,
    target: 2,
  });
  const mathMul = store.addEcoFlowNode('math', 480, 40, { op: 'multiply', b: 45 });
  const transform = store.addEcoFlowNode('set-transform', 720, 40, {
    targetNodeId: toggleBtn.id,
    relative: false,
    applyScale: true,
    scale: 150,
    durationMs: 200,
    easing: 'linear',
  });
  const setText = store.addEcoFlowNode('set-text', 720, 220, {
    targetNodeId: heading.id,
    text: 'Clicks: {{value}}',
  });
  const targetStyle = store.addEcoFlowNode('set-style', 480, 280, {
    targetNodeId: toggleBtn.id,
    applyFill: false,
    applyStroke: true,
    strokeColor: '#10B981',
    strokeWidth: 4,
    applyBlur: true,
    blurRadius: 8,
    durationMs: 0,
  });

  store.connectEcoFlow(keyEvt.id, 'trigger', counter.id, 'inc');
  store.connectEcoFlow(counter.id, 'value', mathMul.id, 'a');
  store.connectEcoFlow(mathMul.id, 'result', transform.id, 'rotation');
  store.connectEcoFlow(counter.id, 'onChange', transform.id, 'run');
  store.connectEcoFlow(counter.id, 'onChange', setText.id, 'run');
  store.connectEcoFlow(counter.id, 'text', setText.id, 'value');
  store.connectEcoFlow(counter.id, 'onTarget', targetStyle.id, 'run');

  let runtime = createEcoFlowRuntimeState(store.document);

  // Press Space #1 -> Counter = 1 -> Rotation = 45deg, Scale = 150% (center-preserving), Text = "Clicks: 1"
  const press1 = dispatchEcoFlowLayerEvent(store.document, runtime, 'key', null, 1000, ' ');
  runtime = press1.state;
  assert.equal(press1.handled, true);
  assert.equal(runtime.counters[counter.id], 1);

  const after1 = composeSceneWithEcoFlow(store.nodes, runtime, 1200);
  const btn1 = after1[toggleBtn.id]!;
  assert.ok(Math.abs(btn1.rotation - (45 * Math.PI) / 180) < 0.001);
  // Center-preserving 150% scale on 80x40 at (140, 260) -> 120x60 at (120, 250)
  assert.equal(btn1.size.width, 120);
  assert.equal(btn1.size.height, 60);
  assert.equal(btn1.position.x, 120);
  assert.equal(btn1.position.y, 250);
  const txt1 = after1[heading.id]!;
  assert.equal(txt1.type === 'text' ? txt1.text : '', 'Clicks: 1');

  // Press Space #2 -> Counter = 2 -> hits Target -> fires Stroke + Layer Blur!
  const press2 = dispatchEcoFlowLayerEvent(store.document, runtime, 'key', null, 2000, 'Space');
  runtime = press2.state;
  assert.equal(runtime.counters[counter.id], 2);
  const after2 = composeSceneWithEcoFlow(store.nodes, runtime, 2200);
  const btn2 = after2[toggleBtn.id]!;
  assert.ok(Math.abs(btn2.rotation - (90 * Math.PI) / 180) < 0.001);
  assert.equal(btn2.strokes[0]?.color, '#10B981');
  assert.equal(btn2.strokes[0]?.width, 4);
  assert.equal(btn2.effects?.layerBlur?.radius, 8);
  assert.equal(btn2.effects?.layerBlur?.visible, true);
  const txt2 = after2[heading.id]!;
  assert.equal(txt2.type === 'text' ? txt2.text : '', 'Clicks: 2');
});

test('EcoFlow Multi-State, Sequence (stagger), Interval Timer, Random, Variable increment/decrement, and Condition', () => {
  const { store, board, heading, toggleBtn } = setupAnimatedToggleStore();
  const scoreVar = store.createVariable({ name: 'Score', type: 'number', value: 10 });

  // 1. Variable increment & decrement (previously broken mismatch!)
  const incVar = store.addEcoFlowNode('variable', 40, 40, {
    variableId: scoreVar.id,
    op: 'increment',
    value: 5,
  });
  const decVar = store.addEcoFlowNode('variable', 40, 140, {
    variableId: scoreVar.id,
    op: 'decrement',
    value: 3,
  });

  // 2. Multi-State (3 states) + Random + Sequence + Interval
  const multi = store.addEcoFlowNode('multi-switch', 280, 40, { count: 3, initialIndex: 0, wrap: true });
  const textS1 = store.addEcoFlowNode('set-text', 520, 40, { targetNodeId: heading.id, text: 'Tab 2' });
  const textS2 = store.addEcoFlowNode('set-text', 520, 120, { targetNodeId: heading.id, text: 'Tab 3' });
  const seq = store.addEcoFlowNode('sequence', 280, 220, { mode: 'stagger', staggerMs: 100 });
  const textSeq0 = store.addEcoFlowNode('set-text', 520, 220, { targetNodeId: heading.id, text: 'Step 1' });
  const textSeq1 = store.addEcoFlowNode('set-text', 520, 300, { targetNodeId: heading.id, text: 'Step 2' });
  const rand = store.addEcoFlowNode('random', 280, 400, { min: 1, max: 6, integer: true });
  const randStyle = store.addEcoFlowNode('set-style', 520, 400, { targetNodeId: toggleBtn.id, durationMs: 0 });
  const timer = store.addEcoFlowNode('interval', 40, 300, { intervalMs: 100, autoStart: true, maxTicks: 2 });
  const cond = store.addEcoFlowNode('condition', 280, 520, { op: 'gte', compareValue: 12 });
  const condPassText = store.addEcoFlowNode('set-text', 520, 520, { targetNodeId: heading.id, text: 'Passed >= 12' });

  store.connectEcoFlow(multi.id, 'state1', textS1.id, 'run');
  store.connectEcoFlow(multi.id, 'state2', textS2.id, 'run');
  store.connectEcoFlow(seq.id, 'step0', textSeq0.id, 'run');
  store.connectEcoFlow(seq.id, 'step1', textSeq1.id, 'run');
  store.connectEcoFlow(rand.id, 'done', randStyle.id, 'run');
  store.connectEcoFlow(rand.id, 'color', randStyle.id, 'color');
  store.connectEcoFlow(timer.id, 'tick', incVar.id, 'run');
  store.connectEcoFlow(incVar.id, 'numValue', cond.id, 'value');
  store.connectEcoFlow(cond.id, 'ifTrue', condPassText.id, 'run');

  let runtime = createEcoFlowRuntimeState(store.document);

  // Page load auto-starts interval timer
  runtime = dispatchEcoFlowPageLoad(store.document, runtime, board.id, 1000).state;
  assert.equal(runtime.intervals[timer.id]?.running, true);

  // Tick 1 at 1100ms -> incVar (+5 -> 15)
  runtime = advanceEcoFlowRuntime(store.document, runtime, 1100).state;
  assert.equal(runtime.variables[scoreVar.id], 15);
  assert.equal(runtime.intervals[timer.id]?.count, 1);

  // Tick 2 at 1200ms -> incVar (+5 -> 20) & stops because maxTicks = 2
  runtime = advanceEcoFlowRuntime(store.document, runtime, 1200).state;
  assert.equal(runtime.variables[scoreVar.id], 20);
  assert.equal(runtime.intervals[timer.id]?.running, false);

  // Decrement (-3 -> 17)
  runtime = triggerEcoFlowNodeManually(store.document, runtime, decVar.id, 'run', 1250).state;
  assert.equal(runtime.variables[scoreVar.id], 17);

  // Condition with wired `value` (17 >= 12 -> True!)
  runtime = triggerEcoFlowNodeManually(store.document, runtime, cond.id, 'run', 1260).state;
  assert.equal(composeSceneWithEcoFlow(store.nodes, runtime, 1260)[heading.id]?.type === 'text' && (composeSceneWithEcoFlow(store.nodes, runtime, 1260)[heading.id] as { text: string }).text, 'Passed >= 12');

  // Multi-State next -> index 1 ("Tab 2") -> next -> index 2 ("Tab 3")
  runtime = triggerEcoFlowNodeManually(store.document, runtime, multi.id, 'next', 1300).state;
  assert.equal(runtime.multiSwitchStates[multi.id], 1);
  assert.equal((composeSceneWithEcoFlow(store.nodes, runtime, 1300)[heading.id] as { text: string }).text, 'Tab 2');
  runtime = triggerEcoFlowNodeManually(store.document, runtime, multi.id, 'next', 1310).state;
  assert.equal(runtime.multiSwitchStates[multi.id], 2);
  assert.equal((composeSceneWithEcoFlow(store.nodes, runtime, 1310)[heading.id] as { text: string }).text, 'Tab 3');

  // Sequence stagger -> step0 immediately, step1 after 100ms
  runtime = triggerEcoFlowNodeManually(store.document, runtime, seq.id, 'run', 1400).state;
  assert.equal((composeSceneWithEcoFlow(store.nodes, runtime, 1400)[heading.id] as { text: string }).text, 'Step 1');
  runtime = advanceEcoFlowRuntime(store.document, runtime, 1500).state;
  assert.equal((composeSceneWithEcoFlow(store.nodes, runtime, 1500)[heading.id] as { text: string }).text, 'Step 2');

  // Random deterministic roll -> updates fill color via color wire
  runtime = triggerEcoFlowNodeManually(store.document, runtime, rand.id, 'run', 1600, () => 0.5).state;
  const randFill = composeSceneWithEcoFlow(store.nodes, runtime, 1600)[toggleBtn.id]?.fills[0];
  assert.ok(randFill && randFill.type === 'solid' && randFill.color.startsWith('#'));

  // Full Save/Load round-trip with all new node kinds!
  const serialized = saveDocument(store.document);
  const reloaded = loadDocument(serialized);
  assert.equal(reloaded.ecoFlow?.nodes.length, store.ecoFlow.nodes.length);
  assert.equal(reloaded.ecoFlow?.edges.length, store.ecoFlow.edges.length);
});

test('EcoFlow Loop Guard, On Complete, Owned Motion Keys, and Missing Target Safety', () => {
  const { store, board, toggleBtn, heading } = setupAnimatedToggleStore();
  const asset = store.addOrUpdateMotionAsset(toggleBtn.id, undefined, 'Toggle')!;
  const card = store.addEcoFlowNode('ecomotion-card', 10, 10, { assetId: asset.id });
  const completeText = store.addEcoFlowNode('set-text', 260, 10, {
    targetNodeId: heading.id,
    text: 'Done!',
  });
  store.connectEcoFlow(card.id, 'onComplete', completeText.id, 'run');

  const owned = getEcoFlowOwnedMotionKeys(store.document);
  assert.equal(owned.has(`${toggleBtn.id}::${asset.clipId}`), true);

  let runtime = createEcoFlowRuntimeState(store.document);
  runtime = notifyEcoFlowMotionProgress(store.document, runtime, toggleBtn.id, asset.clipId, 1, true, 500).state;
  assert.equal((composeSceneWithEcoFlow(store.nodes, runtime, 500)[heading.id] as { text: string }).text, 'Done!');

  // Infinite cycle halted safely by Loop Guard
  const sw1 = store.addEcoFlowNode('state-switch', 100, 200);
  const sw2 = store.addEcoFlowNode('state-switch', 320, 200);
  store.connectEcoFlow(sw1.id, 'onB', sw2.id, 'toggle');
  store.connectEcoFlow(sw1.id, 'onA', sw2.id, 'toggle');
  store.connectEcoFlow(sw2.id, 'onB', sw1.id, 'toggle');
  store.connectEcoFlow(sw2.id, 'onA', sw1.id, 'toggle');

  const cycleRes = triggerEcoFlowNodeManually(store.document, runtime, sw1.id, 'toggle', 700);
  assert.equal(cycleRes.handled, true);
  assert.ok(Object.keys(cycleRes.state.loopGuardWarnings).length > 0);

  // Missing target safety
  const tempRect = store.add(createRect({ name: 'Temp', position: { x: 0, y: 0 }, size: { width: 20, height: 20 } }), board.id);
  const trNode = store.addEcoFlowNode('set-transform', 500, 200, { targetNodeId: tempRect.id });
  store.remove(tempRect.id);
  const status = getEcoFlowNodeTargetStatus(store.document, trNode);
  assert.equal(status.missing, true);
  assert.equal(status.message, 'Target missing');
});

test('EcoFlow Artboard-Owned Clip: smart auto-pinning lifts Ellipse -> Group, grafts animated pose, and ignores empty artboard clicks', () => {
  const store = new DocumentStore();
  const boardA = store.add(
    createFrame({
      name: 'Desktop',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      fills: [{ type: 'solid', color: '#000000', opacity: 1 }],
    }),
    store.rootId,
  );
  const toggleGroup = store.add(
    createGroup({
      name: 'Group',
      position: { x: 340, y: 270 },
      size: { width: 120, height: 60 },
    }),
    boardA.id,
  );
  const track = store.add(
    createRect({
      name: 'Rectangle',
      position: { x: 0, y: 0 },
      size: { width: 120, height: 60 },
      cornerRadius: 30,
      fills: [{ type: 'solid', color: '#E2E8F0', opacity: 1 }],
    }),
    toggleGroup.id,
  );
  const knob = store.add(
    createEllipse({
      name: 'Ellipse',
      position: { x: 8, y: 8 },
      size: { width: 44, height: 44 },
      fills: [{ type: 'solid', color: '#0F172A', opacity: 1 }],
    }),
    toggleGroup.id,
  );

  const boardB = store.add(
    createFrame({
      name: 'Desktop 2',
      isArtboard: true,
      position: { x: 900, y: 0 },
      size: { width: 800, height: 600 },
      fills: [{ type: 'solid', color: '#EF4444', opacity: 1 }],
    }),
    store.rootId,
  );

  // Motion timeline is owned by Desktop (artboard-owned clip!), animating child Ellipse.x
  store.createChannelMotionTimeline(boardA.id);
  store.upsertMotionChannelKeyframe(boardA.id, {
    targetNodeId: knob.id,
    channel: 'x',
    timeMs: 0,
    value: 8,
  });
  store.upsertMotionChannelKeyframe(boardA.id, {
    targetNodeId: knob.id,
    channel: 'x',
    timeMs: 300,
    value: 68,
  });

  const clip = getMotionClips(store.nodes[boardA.id]!.motion!)[0];
  assert.ok(clip !== undefined);

  // 1. Smart pinning lifts animated Ellipse -> top-most direct artboard child Group (NOT Desktop!)
  assert.deepEqual(resolveSmartMotionPinLayerIds(store.document, boardA.id, clip), [toggleGroup.id]);

  const asset = store.addOrUpdateMotionAsset(boardA.id, clip.id, 'Desktop · Click Motion')!;
  const card = store.addEcoFlowNode(
    'ecomotion-card',
    60,
    120,
    { assetId: asset.id, pinAcrossArtboards: true },
    'Desktop · Click Motion',
  );
  const abANode = store.addEcoFlowNode('artboard', 360, 40, { artboardId: boardA.id }, 'Desktop');
  const abBNode = store.addEcoFlowNode('artboard', 360, 220, { artboardId: boardB.id }, 'Desktop 2');
  const preview = store.addEcoFlowNode('live-preview', 660, 120, { artboardId: boardA.id });
  store.connectEcoFlow(card.id, 'onOn', abBNode.id, 'show');
  store.connectEcoFlow(card.id, 'onOff', abANode.id, 'show');
  store.connectEcoFlow(abANode.id, 'onEnter', preview.id, 'flow');
  store.connectEcoFlow(abBNode.id, 'onEnter', preview.id, 'flow');

  // 2. Pinned layers = [Group], and pinned motion owners include Desktop so its motion runtime survives switches
  const pinnedIds = getEcoFlowPinnedLayerIds(store.document);
  assert.deepEqual(pinnedIds, [toggleGroup.id]);
  const pinnedOwners = getEcoFlowPinnedMotionOwnerIds(store.document);
  assert.equal(pinnedOwners.has(boardA.id), true);
  assert.equal(pinnedOwners.has(toggleGroup.id), true);

  // 3. Clicking empty Desktop background does NOT trigger the artboard-owned Toggle clip
  let runtime = createEcoFlowRuntimeState(store.document);
  const bgClick = dispatchEcoFlowLayerEvent(store.document, runtime, 'click', boardA.id, 100);
  assert.equal(bgClick.handled, false);
  assert.equal(bgClick.motionCommands.length, 0);

  // 4. Clicking Rectangle or Ellipse inside Group DOES trigger ON -> switches to Desktop 2
  const click1 = dispatchEcoFlowLayerEvent(store.document, runtime, 'click', track.id, 200);
  runtime = click1.state;
  assert.equal(click1.handled, true);
  assert.equal(click1.motionCommands[0]?.ownerNodeId, boardA.id);
  assert.equal(click1.motionCommands[0]?.command, 'forward');
  assert.equal(runtime.activeArtboardId, boardB.id);

  // 5. Animate Desktop motion runtime to 300ms and graft Group onto Desktop 2:
  //    Desktop 2 keeps its red fill AND shows Group with Ellipse animated to x = 68!
  const boardATimeline = store.nodes[boardA.id]!.motion!;
  const startedA = triggerMotionRuntime(boardATimeline, undefined, boardA.id, 'click', 200, clip.id);
  assert.ok(startedA !== null);
  let steppedA: Readonly<Record<string, MotionNodeRuntime>> = { [boardA.id]: startedA };
  for (const t of [300, 400, 500, 600]) {
    steppedA = advanceMotionRuntimes(store.nodes, steppedA, t).runtimes;
  }
  const composedB = composePinnedLayersIntoArtboard(
    store.nodes,
    store.rootId,
    boardB.id,
    pinnedIds,
    steppedA,
  );
  const boardBFill = composedB[boardB.id]?.fills[0];
  assert.equal(boardBFill?.type === 'solid' ? boardBFill.color : '', '#EF4444');
  assert.equal(composedB[boardB.id]?.children.includes(toggleGroup.id), true);
  assert.equal(composedB[toggleGroup.id]?.parent, boardB.id);
  assert.equal(composedB[knob.id]?.position.x, 68);

  // 6. Clicking grafted Ellipse on Desktop 2 toggles OFF -> switches cleanly back to Desktop!
  const click2 = dispatchEcoFlowLayerEvent(store.document, runtime, 'click', knob.id, 600);
  runtime = click2.state;
  assert.equal(click2.handled, true);
  assert.equal(click2.motionCommands[0]?.command, 'reverse');
  assert.equal(runtime.activeArtboardId, boardA.id);
});

test('EcoFlow 2-Button / 2-Artboard On Complete: clean unpinned card reset on re-entry and multi-clip completion detection', () => {
  const store = new DocumentStore();
  const boardA = store.add(
    createFrame({
      name: 'Desktop',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      fills: [{ type: 'solid', color: '#000000', opacity: 1 }],
    }),
    store.rootId,
  );
  const groupA = store.add(
    createGroup({ name: 'Group', position: { x: 340, y: 270 }, size: { width: 120, height: 60 } }),
    boardA.id,
  );
  const knobA = store.add(
    createEllipse({ name: 'Ellipse', position: { x: 68, y: 8 }, size: { width: 44, height: 44 } }),
    groupA.id,
  );

  const boardB = store.add(
    createFrame({
      name: 'Desktop 2',
      isArtboard: true,
      position: { x: 900, y: 0 },
      size: { width: 800, height: 600 },
      fills: [{ type: 'solid', color: '#EF4444', opacity: 1 }],
    }),
    store.rootId,
  );
  const groupB = store.add(
    createGroup({ name: 'Group 2', position: { x: 340, y: 270 }, size: { width: 120, height: 60 } }),
    boardB.id,
  );
  const knobB = store.add(
    createEllipse({ name: 'Ellipse 2', position: { x: 8, y: 8 }, size: { width: 44, height: 44 } }),
    groupB.id,
  );

  // Two separate artboard-owned clips: Desktop animates knobA R->L, Desktop 2 animates knobB L->R
  store.createChannelMotionTimeline(boardA.id);
  store.upsertMotionChannelKeyframe(boardA.id, { targetNodeId: knobA.id, channel: 'x', timeMs: 0, value: 68 });
  store.upsertMotionChannelKeyframe(boardA.id, { targetNodeId: knobA.id, channel: 'x', timeMs: 250, value: 8 });

  store.createChannelMotionTimeline(boardB.id);
  store.upsertMotionChannelKeyframe(boardB.id, { targetNodeId: knobB.id, channel: 'x', timeMs: 0, value: 8 });
  store.upsertMotionChannelKeyframe(boardB.id, { targetNodeId: knobB.id, channel: 'x', timeMs: 250, value: 68 });

  const clipA = getMotionClips(store.nodes[boardA.id]!.motion!)[0]!;
  const clipB = getMotionClips(store.nodes[boardB.id]!.motion!)[0]!;
  const assetA = store.addOrUpdateMotionAsset(boardA.id, clipA.id, 'Desktop Motion')!;
  const assetB = store.addOrUpdateMotionAsset(boardB.id, clipB.id, 'Desktop 2 Motion')!;

  // Neither card is pinned across artboards; each switches artboard via On Complete -> Show
  const cardA = store.addEcoFlowNode('ecomotion-card', 40, 60, { assetId: assetA.id, pinAcrossArtboards: false });
  const cardB = store.addEcoFlowNode('ecomotion-card', 40, 260, { assetId: assetB.id, pinAcrossArtboards: false });
  const abANode = store.addEcoFlowNode('artboard', 340, 60, { artboardId: boardA.id });
  const abBNode = store.addEcoFlowNode('artboard', 340, 260, { artboardId: boardB.id });
  const preview = store.addEcoFlowNode('live-preview', 640, 140, { artboardId: boardA.id });

  store.connectEcoFlow(cardA.id, 'onComplete', abBNode.id, 'show');
  store.connectEcoFlow(cardB.id, 'onComplete', abANode.id, 'show');
  store.connectEcoFlow(abANode.id, 'onEnter', preview.id, 'flow');
  store.connectEcoFlow(abBNode.id, 'onEnter', preview.id, 'flow');

  // Non-pinned cards MUST NOT be preserved in pinned motion owners
  assert.equal(getEcoFlowPinnedMotionOwnerIds(store.document).size, 0);

  let runtime = createEcoFlowRuntimeState(store.document);
  // Click knobA on Desktop -> triggers forward playback
  const clickA = dispatchEcoFlowLayerEvent(store.document, runtime, 'click', knobA.id, 100);
  runtime = clickA.state;
  assert.equal(clickA.handled, true);
  assert.equal(runtime.motionCards[cardA.id]?.isOn, true);

  // Step motion runtime past 250ms and verify collectCompletedMotionClips detects clip completion
  const timelineA = store.nodes[boardA.id]!.motion!;
  const startedRtA = triggerMotionRuntime(timelineA, undefined, boardA.id, 'click', 100, clipA.id);
  assert.ok(startedRtA !== null);
  let prevRtA: Readonly<Record<string, MotionNodeRuntime>> = { [boardA.id]: startedRtA };
  let completedA: readonly { readonly ownerNodeId: string; readonly clipId: string }[] = [];
  for (const t of [200, 300, 400]) {
    const nextRtA = advanceMotionRuntimes(store.nodes, prevRtA, t).runtimes;
    completedA = [...completedA, ...collectCompletedMotionClips(prevRtA, nextRtA)];
    prevRtA = nextRtA;
  }
  assert.deepEqual(completedA, [{ ownerNodeId: boardA.id, clipId: clipA.id }]);

  // Notify completion -> On Complete navigates to Desktop 2
  const doneA = notifyEcoFlowMotionProgress(store.document, runtime, boardA.id, clipA.id, 1, true, 400);
  runtime = doneA.state;
  assert.equal(runtime.activeArtboardId, boardB.id);

  // Also test multi-clip clipStates completion detection directly
  const multiPrev: Readonly<Record<string, MotionNodeRuntime>> = {
    [boardB.id]: {
      nodeId: boardB.id,
      currentMs: 100,
      direction: 1,
      playing: true,
      toggledOn: true,
      track: 'forward',
      lastTickMs: 100,
      clipId: clipB.id,
      clipStates: {
        [clipB.id]: {
          clipId: clipB.id,
          currentMs: 100,
          direction: 1,
          playing: true,
          toggledOn: true,
          track: 'forward',
          lastTickMs: 100,
        },
      },
    },
  };
  const multiNext: Readonly<Record<string, MotionNodeRuntime>> = {
    [boardB.id]: {
      nodeId: boardB.id,
      currentMs: 250,
      direction: 1,
      playing: false,
      toggledOn: true,
      track: 'forward',
      lastTickMs: 360,
      clipId: clipB.id,
      clipStates: {
        [clipB.id]: {
          clipId: clipB.id,
          currentMs: 250,
          direction: 1,
          playing: false,
          toggledOn: true,
          track: 'forward',
          lastTickMs: 360,
        },
      },
    },
  };
  const multiCompleted = collectCompletedMotionClips(multiPrev, multiNext);
  assert.deepEqual(multiCompleted, [{ ownerNodeId: boardB.id, clipId: clipB.id }]);

  // Click knobB on Desktop 2 -> completes -> returns to Desktop
  const clickB = dispatchEcoFlowLayerEvent(store.document, runtime, 'click', knobB.id, 500);
  runtime = clickB.state;
  assert.equal(clickB.handled, true);
  assert.equal(runtime.motionCards[cardB.id]?.isOn, true);

  const doneB = notifyEcoFlowMotionProgress(store.document, runtime, boardB.id, clipB.id, 1, true, 800);
  runtime = doneB.state;
  assert.equal(runtime.activeArtboardId, boardA.id);

  // Re-entering Desktop calls resetUnpinnedEcoFlowCardsOnArtboard -> resets cardA to clean rest pose!
  runtime = resetUnpinnedEcoFlowCardsOnArtboard(store.document, runtime, boardA.id);
  assert.equal(runtime.motionCards[cardA.id]?.isOn, false);
  assert.equal(runtime.motionCards[cardA.id]?.progress, 0);

  // Clicking knobA a second time on Desktop fires forward again cleanly (not stuck in reverse!)
  const clickA2 = dispatchEcoFlowLayerEvent(store.document, runtime, 'click', knobA.id, 900);
  assert.equal(clickA2.handled, true);
  assert.equal(clickA2.motionCommands[0]?.command, 'forward');
});

test('EcoFlow Duplicated Artboard workflow: identical layer names never cross-fire sibling cards & outgoing artboard keeps end pose during dissolve', () => {
  const store = new DocumentStore();
  const boardA = store.add(
    createFrame({
      name: 'Desktop',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 800, height: 500 },
      fills: [{ type: 'solid', color: '#000000', opacity: 1 }],
    }),
    store.rootId,
  );
  const groupA = store.add(
    createGroup({ name: 'Group', position: { x: 340, y: 220 }, size: { width: 120, height: 60 } }),
    boardA.id,
  );
  store.add(
    createRect({ name: 'Rectangle', position: { x: 0, y: 0 }, size: { width: 120, height: 60 }, cornerRadius: 30 }),
    groupA.id,
  );
  const knobA = store.add(
    createEllipse({ name: 'Ellipse', position: { x: 68, y: 8 }, size: { width: 44, height: 44 } }),
    groupA.id,
  );

  // Animate inside Desktop (artboard-owned EcoMotion composition, matching user's exact workflow!)
  store.createChannelMotionTimeline(boardA.id);
  store.upsertMotionChannelKeyframe(boardA.id, { targetNodeId: knobA.id, channel: 'x', timeMs: 0, value: 68 });
  store.upsertMotionChannelKeyframe(boardA.id, { targetNodeId: knobA.id, channel: 'x', timeMs: 260, value: 8 });

  // Duplicate Desktop via real duplicateRoots() (Ctrl+D) -> identical child names ('Group', 'Rectangle', 'Ellipse')!
  const dupIds = duplicateRoots(store, [boardA.id], { x: 900, y: 0 });
  assert.equal(dupIds.length, 1);
  const boardBId = dupIds[0]!;
  store.update(boardBId, {
    name: 'Desktop 2',
    fills: [{ type: 'solid', color: '#DC2626', opacity: 1 }],
  });
  const groupBId = store.nodes[boardBId]!.children[0]!;
  const knobBId = store.nodes[groupBId]!.children.find((id) => store.nodes[id]?.type === 'ellipse')!;
  assert.equal(store.nodes[groupBId]?.name, 'Group');
  assert.equal(store.nodes[knobBId]?.name, 'Ellipse');

  // Reverse animation on duplicated Desktop 2
  store.update(knobBId, { position: { x: 8, y: 8 } });
  store.upsertMotionChannelKeyframe(boardBId, { targetNodeId: knobBId, channel: 'x', timeMs: 0, value: 8 });
  store.upsertMotionChannelKeyframe(boardBId, { targetNodeId: knobBId, channel: 'x', timeMs: 260, value: 68 });

  const clipA = getMotionClips(store.nodes[boardA.id]!.motion!)[0]!;
  const clipB = getMotionClips(store.nodes[boardBId]!.motion!)[0]!;
  const assetA = store.addOrUpdateMotionAsset(boardA.id, clipA.id, 'Desktop Motion')!;
  const assetB = store.addOrUpdateMotionAsset(boardBId, clipB.id, 'Desktop 2 Motion')!;

  // Add BOTH cards with DEFAULT matchByNameAcrossArtboards: true!
  const cardA = store.addEcoFlowNode('ecomotion-card', 40, 60, { assetId: assetA.id });
  const cardB = store.addEcoFlowNode('ecomotion-card', 40, 260, { assetId: assetB.id });
  const abA = store.addEcoFlowNode('artboard', 340, 60, { artboardId: boardA.id });
  const abB = store.addEcoFlowNode('artboard', 340, 260, { artboardId: boardBId });
  const out = store.addEcoFlowNode('live-preview', 640, 120, { artboardId: boardA.id });
  store.connectEcoFlow(cardA.id, 'onComplete', abB.id, 'show');
  store.connectEcoFlow(cardB.id, 'onComplete', abA.id, 'show');
  store.connectEcoFlow(abA.id, 'onEnter', out.id, 'flow');
  store.connectEcoFlow(abB.id, 'onEnter', out.id, 'flow');

  let runtime = createEcoFlowRuntimeState(store.document);

  // Clicking Ellipse on Desktop MUST trigger ONLY cardA (NOT cardB despite identical names!)
  const clickA = dispatchEcoFlowLayerEvent(store.document, runtime, 'click', knobA.id, 100);
  runtime = clickA.state;
  assert.equal(clickA.handled, true);
  assert.equal(clickA.motionCommands.length, 1);
  assert.equal(clickA.motionCommands[0]?.ownerNodeId, boardA.id);
  assert.equal(runtime.motionCards[cardA.id]?.isOn, true);
  assert.equal(runtime.motionCards[cardB.id]?.isOn ?? false, false);

  // Outgoing artboard Desktop keeps its finished 260ms pose during dissolve into Desktop 2!
  const finishedA = {
    [boardA.id]: {
      nodeId: boardA.id,
      clipId: clipA.id,
      track: 'forward' as const,
      direction: 1 as const,
      currentMs: 260,
      playing: false,
      toggledOn: true,
      lastTickMs: 360,
    },
  };
  const onEnterB = transitionMotionRuntimesForArtboardEntry(
    store.nodes,
    store.rootId,
    finishedA,
    boardBId,
    new Set(),
    360,
  );
  assert.equal(onEnterB[boardA.id]?.currentMs, 260);
  assert.equal(onEnterB[boardBId]?.currentMs, 0);

  // Clicking Ellipse on Desktop 2 MUST trigger ONLY cardB (NOT cardA!)
  const clickB = dispatchEcoFlowLayerEvent(store.document, runtime, 'click', knobBId, 500);
  assert.equal(clickB.handled, true);
  assert.equal(clickB.motionCommands.length, 1);
  assert.equal(clickB.motionCommands[0]?.ownerNodeId, boardBId);

  // Returning to Desktop resets Desktop cleanly back to 0ms while keeping Desktop 2's end pose during dissolve!
  const finishedB = {
    ...onEnterB,
    [boardBId]: {
      nodeId: boardBId,
      clipId: clipB.id,
      track: 'forward' as const,
      direction: 1 as const,
      currentMs: 260,
      playing: false,
      toggledOn: true,
      lastTickMs: 760,
    },
  };
  const onReenterA = transitionMotionRuntimesForArtboardEntry(
    store.nodes,
    store.rootId,
    finishedB,
    boardA.id,
    new Set(),
    760,
  );
  assert.equal(onReenterA[boardA.id]?.currentMs, 0);
  assert.equal(onReenterA[boardBId]?.currentMs, 260);
});

test('EcoFlow v69.4: On ON -> Artboard.Show keeps outgoing EcoMotion playing while suppressing stale outgoing onComplete', () => {
  const store = new DocumentStore();
  const boardA = store.add(
    createFrame({
      name: 'Desktop',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      fills: [{ type: 'solid', color: '#09090B', opacity: 1 }],
    }),
    store.rootId,
  );
  const knobA = store.add(
    createEllipse({
      name: 'Ellipse',
      position: { x: 80, y: 80 },
      size: { width: 48, height: 48 },
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
    }),
    boardA.id,
  );
  store.createChannelMotionTimeline(boardA.id);
  store.upsertMotionChannelKeyframe(boardA.id, { targetNodeId: knobA.id, channel: 'x', timeMs: 0, value: 80 });
  store.upsertMotionChannelKeyframe(boardA.id, { targetNodeId: knobA.id, channel: 'x', timeMs: 250, value: 12 });

  const boardB = store.add(
    createFrame({
      name: 'Desktop 2',
      isArtboard: true,
      position: { x: 900, y: 0 },
      size: { width: 800, height: 600 },
      fills: [{ type: 'solid', color: '#DC2626', opacity: 1 }],
    }),
    store.rootId,
  );

  const clipA = getMotionClips(store.nodes[boardA.id]!.motion!)[0]!;
  const playingA: Readonly<Record<string, MotionNodeRuntime>> = {
    [boardA.id]: {
      nodeId: boardA.id,
      clipId: clipA.id,
      track: 'forward',
      direction: 1,
      currentMs: 0,
      playing: true,
      toggledOn: true,
      clipStates: {
        [clipA.id]: {
          clipId: clipA.id,
          track: 'forward',
          direction: 1,
          currentMs: 0,
          playing: true,
          toggledOn: true,
          lastTickMs: 1000,
        },
      },
      lastTickMs: 1000,
    },
  };

  // Navigating to Desktop 2 at t=0ms MUST NOT freeze Desktop's playing EcoMotion clip!
  const afterNav = transitionMotionRuntimesForArtboardEntry(
    store.nodes,
    store.rootId,
    playingA,
    boardB.id,
    new Set(),
    1000,
  );
  assert.equal(afterNav[boardA.id]?.playing, true);
  assert.equal(afterNav[boardA.id]?.clipStates?.[clipA.id]?.playing, true);

  // Stepping forward advances Desktop's animation cleanly during the transition.
  const midStep = advanceMotionRuntimes(store.nodes, afterNav, 1100);
  assert.equal(midStep.runtimes[boardA.id]?.currentMs, 100);
  const doneStep = advanceMotionRuntimes(
    store.nodes,
    advanceMotionRuntimes(store.nodes, midStep.runtimes, 1200).runtimes,
    1300,
  );
  assert.equal(doneStep.runtimes[boardA.id]?.playing, false);

  // Stale onComplete from outgoing Desktop is suppressed while Desktop 2 is active...
  const suppressed = collectCompletedMotionClips(midStep.runtimes, doneStep.runtimes, {
    nodes: store.nodes,
    rootId: store.rootId,
    activeArtboardId: boardB.id,
    pinnedMotionOwnerIds: new Set(),
  });
  assert.equal(suppressed.length, 0);

  // ...but IS emitted when Desktop itself is active OR pinned!
  const activeDone = collectCompletedMotionClips(midStep.runtimes, doneStep.runtimes, {
    nodes: store.nodes,
    rootId: store.rootId,
    activeArtboardId: boardA.id,
    pinnedMotionOwnerIds: new Set(),
  });
  assert.equal(activeDone.length, 1);
  assert.equal(activeDone[0]?.ownerNodeId, boardA.id);

  const pinnedDone = collectCompletedMotionClips(midStep.runtimes, doneStep.runtimes, {
    nodes: store.nodes,
    rootId: store.rootId,
    activeArtboardId: boardB.id,
    pinnedMotionOwnerIds: new Set([boardA.id]),
  });
  assert.equal(pinnedDone.length, 1);
});

test('EcoFlow v69.4: resolvePresentStartArtboard enforces clear zero-conflict priority (explicit > ecoflow > flow > selected > first)', () => {
  const store = new DocumentStore();
  const boardA = store.add(
    createFrame({ name: 'Desktop', isArtboard: true, position: { x: 0, y: 0 }, size: { width: 800, height: 600 } }),
    store.rootId,
  );
  const boardB = store.add(
    createFrame({ name: 'Desktop 2', isArtboard: true, position: { x: 900, y: 0 }, size: { width: 800, height: 600 } }),
    store.rootId,
  );

  // 1. Without EcoFlow or Prototype Flows, selected artboard wins over first artboard
  const rSelected = resolvePresentStartArtboard(store.document, { selectedArtboardId: boardB.id });
  assert.equal(rSelected.artboardId, boardB.id);
  assert.equal(rSelected.source, 'selected');

  // 2. Without selection either, first artboard wins
  const rFirst = resolvePresentStartArtboard(store.document);
  assert.equal(rFirst.artboardId, boardA.id);
  assert.equal(rFirst.source, 'first');

  // 3. Once Prototype Flow is authored, Flow Start wins over selected artboard
  store.addFlow(boardA.id, 'Main Flow');
  const rFlow = resolvePresentStartArtboard(store.document, { selectedArtboardId: boardB.id });
  assert.equal(rFlow.artboardId, boardA.id);
  assert.equal(rFlow.source, 'flow');

  // 4. Once EcoFlow Present Output is configured, EcoFlow wins over BOTH Flow Start and selected artboard
  store.addEcoFlowNode('live-preview', 400, 80, { artboardId: boardB.id });
  const rEcoFlow = resolvePresentStartArtboard(store.document, { selectedArtboardId: boardA.id });
  assert.equal(rEcoFlow.artboardId, boardB.id);
  assert.equal(rEcoFlow.source, 'ecoflow');

  // 5. Explicit "Preview Selected Artboard" override ALWAYS wins when explicitly requested
  const rExplicit = resolvePresentStartArtboard(store.document, {
    explicitArtboardId: boardA.id,
    selectedArtboardId: boardA.id,
  });
  assert.equal(rExplicit.artboardId, boardA.id);
  assert.equal(rExplicit.source, 'explicit');
});

test('EcoFlow v69.5: explicit hitTargetNodeId matches ONLY that target layer (ignores sibling capsule clicks)', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Desktop', isArtboard: true, position: { x: 0, y: 0 }, size: { width: 800, height: 600 } }),
    store.rootId,
  );
  const toggleGroup = store.add(
    createGroup({ name: 'Toggle', position: { x: 200, y: 200 }, size: { width: 120, height: 60 } }),
    board.id,
  );
  const capsule = store.add(
    createRect({ name: 'Capsule', position: { x: 0, y: 0 }, size: { width: 120, height: 60 } }),
    toggleGroup.id,
  );
  const knob = store.add(
    createRect({ name: 'Knob', position: { x: 64, y: 6 }, size: { width: 48, height: 48 } }),
    toggleGroup.id,
  );

  store.createChannelMotionTimeline(board.id);
  const clip = getMotionClips(store.nodes[board.id]!.motion!)[0]!;
  store.updateMotionSettings(board.id, { trigger: 'click', hitTargetNodeId: knob.id }, clip.id);
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: knob.id, channel: 'x', timeMs: 0, value: 64 },
    clip.id,
    'forward',
  );
  store.upsertMotionChannelKeyframe(
    board.id,
    { targetNodeId: knob.id, channel: 'x', timeMs: 300, value: 8 },
    clip.id,
    'forward',
  );

  const asset = store.addOrUpdateMotionAsset(board.id, clip.id, 'Knob Motion')!;
  store.addEcoFlowNode('ecomotion-card', 100, 100, { assetId: asset.id }, 'Knob Motion');

  const runtime = createEcoFlowRuntimeState(store.document);

  // Clicking the capsule must NOT trigger the card when hitTargetNodeId is explicitly set to knob!
  const capsuleClick = dispatchEcoFlowLayerEvent(store.document, runtime, 'click', capsule.id, 100);
  assert.equal(capsuleClick.handled, false);
  assert.equal(capsuleClick.motionCommands.length, 0);

  // Clicking the knob itself MUST trigger the card!
  const knobClick = dispatchEcoFlowLayerEvent(store.document, runtime, 'click', knob.id, 200);
  assert.equal(knobClick.handled, true);
  assert.equal(knobClick.motionCommands.length, 1);
  assert.equal(knobClick.motionCommands[0]?.clipId, clip.id);
});

test('EcoFlow v69.6: AeroHome Present flow — multi-hit child-to-frame bubbling, {value} & {{value}} Set Text templates, and collectEcoFlowHotspots', () => {
  const store = new DocumentStore();
  const homeHub = store.add(
    createFrame({ name: 'HomeHub', isArtboard: true, position: { x: 0, y: 0 }, size: { width: 1080, height: 1920 } }),
    store.rootId,
  );
  const energyScreen = store.add(
    createFrame({ name: 'EnergyScreen', isArtboard: true, position: { x: 1200, y: 0 }, size: { width: 1080, height: 1920 } }),
    store.rootId,
  );
  const tempPlusBtn = store.add(
    createFrame({ name: 'TempPlusBtn', position: { x: 700, y: 300 }, size: { width: 120, height: 120 } }),
    homeHub.id,
  );
  const plusText = store.add(
    createText({ name: 'PlusLabel', text: '+', position: { x: 40, y: 30 }, size: { width: 40, height: 50 } }),
    tempPlusBtn.id,
  );
  // Non-interactive decorative overlay sitting above the button
  store.add(
    createRect({ name: 'GlassHighlight', position: { x: 680, y: 280 }, size: { width: 160, height: 160 } }),
    homeHub.id,
  );
  const tempValueText = store.add(
    createText({ name: 'TempValueText', text: '22°C', position: { x: 400, y: 300 }, size: { width: 200, height: 80 } }),
    homeHub.id,
  );
  const wattText = store.add(
    createText({ name: 'LiveWattText', text: '300 W', position: { x: 400, y: 300 }, size: { width: 200, height: 80 } }),
    energyScreen.id,
  );

  // Wire TempPlusBtn -> Counter (init 22) -> Set Text ({value}°C) & Set Text ({{value}} W)
  const clickEvt = store.addEcoFlowNode('layer-event', 40, 80, {
    event: 'click',
    targetNodeId: tempPlusBtn.id,
  });
  const keyEvt = store.addEcoFlowNode('layer-event', 40, 220, {
    event: 'key',
    key: 'Space',
  });
  const counter = store.addEcoFlowNode('counter', 320, 80, { initial: 22, step: 1 });
  const setTemp = store.addEcoFlowNode('set-text', 600, 60, {
    targetNodeId: tempValueText.id,
    text: '{value}°C',
  });
  const setWatt = store.addEcoFlowNode('set-text', 600, 200, {
    targetNodeId: wattText.id,
    text: '{{value}} W',
  });

  store.connectEcoFlow(clickEvt.id, 'trigger', counter.id, 'inc');
  store.connectEcoFlow(keyEvt.id, 'trigger', counter.id, 'inc');
  store.connectEcoFlow(counter.id, 'onChange', setTemp.id, 'run');
  store.connectEcoFlow(counter.id, 'text', setTemp.id, 'value');
  store.connectEcoFlow(counter.id, 'onChange', setWatt.id, 'run');
  store.connectEcoFlow(counter.id, 'text', setWatt.id, 'value');

  // 1. Hotspots include TempPlusBtn on HomeHub, exclude key-only events and EnergyScreen
  const homeHotspots = collectEcoFlowHotspots(store.document, store.nodes, homeHub.id);
  assert.equal(homeHotspots.length, 1);
  assert.equal(homeHotspots[0]?.nodeId, tempPlusBtn.id);
  const energyHotspots = collectEcoFlowHotspots(store.document, store.nodes, energyScreen.id);
  assert.equal(energyHotspots.length, 0);

  // 2. Clicking at (755, 355) hits GlassHighlight (topmost), PlusLabel (child text), AND TempPlusBtn.
  //    dispatchEcoFlowLayerEventFromHits must bubble through cleanly and fire ONCE -> 23°C & 23 W!
  const hits = hitTestAll(store.nodes, homeHub.id, { x: 755, y: 355 }, { includeLocked: true, tolerance: 2 });
  assert.equal(hits.includes(plusText.id), true);
  assert.equal(hits.includes(tempPlusBtn.id), true);

  let runtime = createEcoFlowRuntimeState(store.document);
  const res1 = dispatchEcoFlowLayerEventFromHits(store.document, runtime, 'click', hits, 100);
  assert.equal(res1.handled, true);
  runtime = res1.state;
  const composed1 = composeSceneWithEcoFlow(store.nodes, runtime, 100);
  const tempNode1 = composed1[tempValueText.id];
  const wattNode1 = composed1[wattText.id];
  assert.equal(tempNode1?.type === 'text' ? tempNode1.text : '', '23°C');
  assert.equal(wattNode1?.type === 'text' ? wattNode1.text : '', '23 W');

  // 3. Second click increments again to 24°C (confirming no double-fire!)
  const res2 = dispatchEcoFlowLayerEventFromHits(store.document, runtime, 'click', hits, 200);
  assert.equal(res2.handled, true);
  const composed2 = composeSceneWithEcoFlow(store.nodes, res2.state, 200);
  const tempNode2 = composed2[tempValueText.id];
  assert.equal(tempNode2?.type === 'text' ? tempNode2.text : '', '24°C');
});

test('v69.7: explicit isStart artboard wins over live-preview, page-load stops old intervals, Auto Layout content scrolls, and Add Node never stacks', () => {
  const store = new DocumentStore();
  const home = store.add(
    createFrame({
      name: 'HomeHub',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 1080, height: 1920 },
      clipsContent: false,
      layoutMode: 'vertical',
      itemSpacing: 24,
      padding: [40, 40, 40, 40],
    }),
    store.rootId,
  );
  const energy = store.add(
    createFrame({
      name: 'EnergyScreen',
      isArtboard: true,
      position: { x: 1200, y: 0 },
      size: { width: 1080, height: 1920 },
    }),
    store.rootId,
  );
  store.add(
    createFrame({
      name: 'BodyStack',
      size: { width: 1000, height: 1900 },
    }),
    home.id,
  );
  const navBtn = store.add(
    createFrame({
      name: 'EnergyNavBtn',
      size: { width: 1000, height: 120 },
    }),
    home.id,
  );
  // Overflowing unclipped Auto Layout artboard exposes full height so bottom EnergyNavBtn is reachable.
  const homeContent = computeFrameContentSize(store.nodes, home.id);
  assert.equal(homeContent.height >= 2080, true);
  assert.ok(navBtn.id);

  // Explicit isStart on HomeHub wins even if Present Output dropdown was switched to EnergyScreen.
  const abHome = store.addEcoFlowNode('artboard', 40, 40, { artboardId: home.id, isStart: true }, 'HomeHub');
  const abEnergy = store.addEcoFlowNode('artboard', 40, 260, { artboardId: energy.id, isStart: false }, 'EnergyScreen');
  store.addEcoFlowNode('live-preview', 600, 40, { artboardId: energy.id });
  assert.equal(resolveEcoFlowStartArtboard(store.document), home.id);

  // Interval started by EnergyScreen.onEnter stops cleanly when returning to HomeHub via page-load.
  const timer = store.addEcoFlowNode('interval', 320, 260, { intervalMs: 1200, autoStart: false });
  store.connectEcoFlow(abEnergy.id, 'onEnter', timer.id, 'start');
  assert.ok(abHome.id);

  let runtime = createEcoFlowRuntimeState(store.document, undefined, energy.id);
  runtime = dispatchEcoFlowPageLoad(store.document, runtime, energy.id, 1000).state;
  assert.equal(runtime.intervals[timer.id]?.running, true);

  runtime = dispatchEcoFlowPageLoad(store.document, runtime, home.id, 2000).state;
  assert.equal(runtime.intervals[timer.id]?.running, false);

  // Smart pin lifting never lifts a full-page Auto Layout wrapper onto destination artboards.
  const pageCol = store.add(
    createFrame({
      name: 'PageColumn',
      position: { x: 0, y: 0 },
      size: { width: 1000, height: 1800 },
    }),
    home.id,
  );
  const ring = store.add(
    createEllipse({
      name: 'PurifierRing',
      position: { x: 100, y: 100 },
      size: { width: 80, height: 80 },
    }),
    pageCol.id,
  );
  const spinKeyframes = [
    { id: 'kf1', name: 'Start', timeMs: 0, easing: 'linear' as const, nodes: { [ring.id]: ring } },
    { id: 'kf2', name: 'End', timeMs: 1000, easing: 'linear' as const, nodes: { [ring.id]: { ...ring, rotation: 360 } } },
  ];
  store.update(home.id, {
    motion: {
      trigger: 'auto',
      mode: 'loop',
      keyframes: spinKeyframes,
      clips: [
        {
          id: 'clip-spin',
          name: 'PurifierSpin',
          trigger: 'auto',
          mode: 'loop',
          keyframes: spinKeyframes,
        },
      ],
    },
  });
  const homeMotion = store.nodes[home.id]?.motion;
  assert.ok(homeMotion);
  const clip = getMotionClips(homeMotion)[0];
  const smartPins = resolveSmartMotionPinLayerIds(store.document, home.id, clip);
  assert.deepEqual(smartPins, [ring.id]);

  // Consecutive Add Node placements always cascade to unique non-overlapping coordinates (even >64 nodes).
  const placed: { x: number; y: number }[] = [];
  for (let i = 0; i < 70; i += 1) {
    const pos = findNonOverlappingNodePosition(placed, 200, 140);
    for (const prev of placed) {
      const overlapped = Math.abs(prev.x - pos.x) < 32 && Math.abs(prev.y - pos.y) < 32;
      assert.equal(overlapped, false, `Node ${i} overlapped previous node at (${prev.x},${prev.y})`);
    }
    placed.push({ x: pos.x, y: pos.y });
  }
});

test('EcoFlow v69.8: artboard clip snapshots never pin static sibling cards onto EnergyScreen and layer-event aliases fire', () => {
  const store = new DocumentStore();
  const home = store.add(
    createFrame({
      name: 'HomeHub',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 1080, height: 1920 },
      layoutMode: 'vertical',
      clipsContent: true,
    }),
    store.document.rootId,
  );
  const energy = store.add(
    createFrame({
      name: 'EnergyScreen',
      isArtboard: true,
      position: { x: 1200, y: 0 },
      size: { width: 1080, height: 1920 },
      layoutMode: 'vertical',
      clipsContent: true,
    }),
    store.document.rootId,
  );
  const climateCard = store.add(
    createFrame({ name: 'ClimateCard', position: { x: 48, y: 120 }, size: { width: 984, height: 320 } }),
    home.id,
  );
  const lightsCard = store.add(
    createFrame({ name: 'MainLightsCard', position: { x: 48, y: 480 }, size: { width: 472, height: 280 } }),
    home.id,
  );
  const purifierCard = store.add(
    createFrame({ name: 'PurifierCard', position: { x: 560, y: 480 }, size: { width: 472, height: 280 } }),
    home.id,
  );
  const ring = store.add(
    createEllipse({ name: 'PurifierRing', position: { x: 160, y: 80 }, size: { width: 120, height: 120 } }),
    purifierCard.id,
  );

  // Full-artboard keyframe snapshot containing ALL cards, while ONLY PurifierRing animates!
  const kf1 = {
    id: 'kf1',
    name: 'Start',
    timeMs: 0,
    easing: 'linear' as const,
    nodes: {
      [climateCard.id]: climateCard,
      [lightsCard.id]: lightsCard,
      [purifierCard.id]: purifierCard,
      [ring.id]: ring,
    },
  };
  const kf2 = {
    id: 'kf2',
    name: 'End',
    timeMs: 1000,
    easing: 'linear' as const,
    nodes: {
      [climateCard.id]: { ...climateCard },
      [lightsCard.id]: { ...lightsCard },
      [purifierCard.id]: { ...purifierCard },
      [ring.id]: { ...ring, rotation: Math.PI * 2 },
    },
  };
  store.update(home.id, {
    motion: {
      trigger: 'auto',
      mode: 'loop',
      keyframes: [kf1, kf2],
      clips: [
        {
          id: 'clip-spin',
          name: 'PurifierSpin',
          trigger: 'auto',
          mode: 'loop',
          keyframes: [kf1, kf2],
        },
      ],
    },
  });
  const clip = getMotionClips(store.nodes[home.id]!.motion!)[0];
  assert.ok(clip);

  // Only PurifierCard (containing the actually animated PurifierRing) is eligible; ClimateCard & MainLightsCard MUST NOT be pinned!
  const smartPins = resolveSmartMotionPinLayerIds(store.document, home.id, clip);
  assert.deepEqual(smartPins, [purifierCard.id]);
  assert.equal(smartPins.includes(climateCard.id), false);
  assert.equal(smartPins.includes(lightsCard.id), false);

  // Composing onto EnergyScreen never drags ClimateCard or MainLightsCard across artboards.
  const composedEnergy = composePinnedLayersIntoArtboard(
    store.nodes,
    store.document.rootId,
    energy.id,
    smartPins,
  );
  assert.equal(composedEnergy[energy.id]!.children.includes(climateCard.id), false);
  assert.equal(composedEnergy[energy.id]!.children.includes(lightsCard.id), false);

  // Normalized layer-event trigger aliases ('Click' / 'onClick' / 'tap') dispatch cleanly via hit stack.
  const evNode = store.addEcoFlowNode('layer-event', 40, 40, {
    event: 'onClick',
    targetNodeId: climateCard.id,
  });
  const counter = store.addEcoFlowNode('counter', 280, 40, { initial: 22, step: 1 });
  store.connectEcoFlow(evNode.id, 'trigger', counter.id, 'inc');
  const rt0 = createEcoFlowRuntimeState(store.document, undefined, home.id);
  const res = dispatchEcoFlowLayerEventFromHits(
    store.document,
    rt0,
    'click',
    [climateCard.id],
    100,
  );
  assert.equal(res.handled, true);
  assert.equal(res.state.counters[counter.id], 23);
});

test('EcoFlow nested Auto Layout AeroHome: legacy auto pinAcrossArtboards never leaks HomeHub onto EnergyScreen & LightCard toggles over gradient fill', () => {
  const store = new DocumentStore();
  const home = store.add(
    createFrame({
      name: 'HomeHub',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 1080, height: 1920 },
      layoutMode: 'vertical',
      itemSpacing: 28,
      padding: [48, 64, 48, 64],
    }),
    store.document.rootId,
  );
  const energy = store.add(
    createFrame({
      name: 'EnergyScreen',
      isArtboard: true,
      position: { x: 1200, y: 0 },
      size: { width: 1080, height: 1920 },
      layoutMode: 'vertical',
      itemSpacing: 28,
      padding: [48, 64, 48, 64],
    }),
    store.document.rootId,
  );

  // Nested Auto Layout body container (< 0.75 * boardH so older 75% heuristic failed to catch it!)
  const contentStack = store.add(
    createFrame({
      name: 'ContentStack',
      position: { x: 64, y: 220 },
      size: { width: 952, height: 1320 },
      layoutMode: 'vertical',
      itemSpacing: 28,
    }),
    home.id,
  );
  const climateCard = store.add(
    createFrame({
      name: 'ClimateCard',
      position: { x: 0, y: 0 },
      size: { width: 952, height: 340 },
    }),
    contentStack.id,
  );
  const tempPlusBtn = store.add(
    createFrame({ name: 'TempPlusBtn', position: { x: 760, y: 120 }, size: { width: 120, height: 96 } }),
    climateCard.id,
  );
  const devicesRow = store.add(
    createFrame({
      name: 'DevicesRow',
      position: { x: 0, y: 368 },
      size: { width: 952, height: 380 },
      layoutMode: 'horizontal',
      itemSpacing: 24,
    }),
    contentStack.id,
  );
  const lightCard = store.add(
    createFrame({
      name: 'LightCard',
      position: { x: 0, y: 0 },
      size: { width: 464, height: 380 },
    }),
    devicesRow.id,
  );
  const lightOrb = store.add(
    createEllipse({
      name: 'LightOrb',
      position: { x: 40, y: 40 },
      size: { width: 96, height: 96 },
      fills: [
        {
          type: 'gradient',
          opacity: 1,
          gradient: { type: 'linear', start: { x: 0, y: 0 }, end: { x: 1, y: 1 } },
          stops: [
            { position: 0, color: '#334155', alpha: 1 },
            { position: 1, color: '#1E293B', alpha: 1 },
          ],
        },
      ],
    }),
    lightCard.id,
  );
  const lightStatusText = store.add(
    createText({
      name: 'LightStatusText',
      text: 'OFF • Tap to toggle',
      position: { x: 40, y: 260 },
      size: { width: 340, height: 48 },
    }),
    lightCard.id,
  );
  const purifierCard = store.add(
    createFrame({
      name: 'PurifierCard',
      position: { x: 488, y: 0 },
      size: { width: 464, height: 380 },
    }),
    devicesRow.id,
  );
  const purifierRing = store.add(
    createEllipse({
      name: 'PurifierRing',
      position: { x: 170, y: 90 },
      size: { width: 124, height: 124 },
    }),
    purifierCard.id,
  );

  // Full-artboard Auto Loop clip where ONLY PurifierRing rotates.
  const kfStart = {
    id: 'kf-start',
    name: 'Start',
    timeMs: 0,
    easing: 'linear' as const,
    nodes: {
      [contentStack.id]: contentStack,
      [climateCard.id]: climateCard,
      [devicesRow.id]: devicesRow,
      [lightCard.id]: lightCard,
      [purifierCard.id]: purifierCard,
      [purifierRing.id]: purifierRing,
    },
  };
  const kfEnd = {
    id: 'kf-end',
    name: 'End',
    timeMs: 1000,
    easing: 'linear' as const,
    nodes: {
      [contentStack.id]: { ...contentStack },
      [climateCard.id]: { ...climateCard },
      [devicesRow.id]: { ...devicesRow },
      [lightCard.id]: { ...lightCard },
      [purifierCard.id]: { ...purifierCard },
      [purifierRing.id]: { ...purifierRing, rotation: Math.PI * 2 },
    },
  };
  store.update(home.id, {
    motion: {
      trigger: 'auto',
      mode: 'loop',
      keyframes: [kfStart, kfEnd],
      clips: [
        {
          id: 'clip-purifier',
          name: 'PurifierSpin',
          trigger: 'auto',
          mode: 'loop',
          keyframes: [kfStart, kfEnd],
        },
      ],
    },
  });

  // Legacy `.studio` file with `pinAcrossArtboards: true` on artboard-owned Auto loop clip.
  store.addEcoFlowNode('ecomotion-card', 40, 40, {
    sourceNodeId: home.id,
    clipId: 'clip-purifier',
    triggerOverride: 'auto',
    pinAcrossArtboards: true,
  });
  store.addEcoFlowNode('layer-event', 40, 200, {
    event: 'click',
    targetNodeId: tempPlusBtn.id,
  });

  // 1) Artboard-owned Auto loop clip NEVER leaks HomeHub layers onto EnergyScreen.
  const pinnedIds = getEcoFlowPinnedLayerIds(store.document);
  assert.deepEqual(pinnedIds, []);

  // 2) Even for an explicit click-triggered clip, smart pin resolution MUST NOT lift
  //    PurifierRing up to ContentStack (an Auto Layout multi-child container with unrelated cards).
  const clip = getMotionClips(store.nodes[home.id]!.motion!)[0]!;
  const smartPins = resolveSmartMotionPinLayerIds(store.document, home.id, clip);
  assert.deepEqual(smartPins, [purifierRing.id]);
  assert.equal(smartPins.includes(contentStack.id), false);
  assert.equal(smartPins.includes(climateCard.id), false);
  assert.equal(smartPins.includes(lightCard.id), false);

  // 3) Clicking a child (`LightStatusText`) inside `LightCard` toggles `State Switch` using
  //    Flip-Flop semantics (idle -> 1st click State A ON -> 2nd click State B OFF -> Reset -> idle).
  const lightEv = store.addEcoFlowNode('layer-event', 40, 400, {
    event: 'click',
    targetNodeId: lightCard.id,
  });
  const lightSwitch = store.addEcoFlowNode('state-switch', 260, 400, { initialState: 'a' });
  const orbOn = store.addEcoFlowNode('set-style', 520, 340, {
    targetNodeId: lightOrb.id,
    applyFill: true,
    fillColor: '#F59E0B',
    durationMs: 0,
  });
  const textOn = store.addEcoFlowNode('set-text', 520, 420, {
    targetNodeId: lightStatusText.id,
    text: 'ON • 100%',
  });
  const orbOff = store.addEcoFlowNode('set-style', 520, 500, {
    targetNodeId: lightOrb.id,
    applyFill: true,
    fillColor: '#334155',
    durationMs: 0,
  });
  const textOff = store.addEcoFlowNode('set-text', 520, 580, {
    targetNodeId: lightStatusText.id,
    text: 'OFF • Tap to toggle',
  });
  store.connectEcoFlow(lightEv.id, 'trigger', lightSwitch.id, 'toggle');
  store.connectEcoFlow(lightSwitch.id, 'onA', orbOn.id, 'run');
  store.connectEcoFlow(lightSwitch.id, 'onA', textOn.id, 'run');
  store.connectEcoFlow(lightSwitch.id, 'onB', orbOff.id, 'run');
  store.connectEcoFlow(lightSwitch.id, 'onB', textOff.id, 'run');

  const rt0 = createEcoFlowRuntimeState(store.document, undefined, home.id);
  assert.equal(rt0.switchStates[lightSwitch.id], 'idle');

  // Click #1 -> State A (ON immediately on first click!)
  const hitStack = [lightStatusText.id, lightCard.id, devicesRow.id, contentStack.id, home.id];
  const res1 = dispatchEcoFlowLayerEventFromHits(store.document, rt0, 'click', hitStack, 500);
  assert.equal(res1.handled, true);
  assert.equal(res1.state.switchStates[lightSwitch.id], 'a');

  const composed1 = composeSceneWithEcoFlow(store.nodes, res1.state, 600);
  const updatedText1 = composed1[lightStatusText.id];
  assert.ok(updatedText1 && updatedText1.type === 'text');
  assert.equal(updatedText1.text, 'ON • 100%');

  const updatedOrb1 = composed1[lightOrb.id];
  assert.ok(updatedOrb1);
  const primaryFill1 = updatedOrb1.fills[0];
  assert.ok(primaryFill1 && primaryFill1.type === 'solid');
  assert.equal(primaryFill1.color, '#F59E0B');
  assert.equal(primaryFill1.opacity, 1);

  // Click #2 -> State B (OFF cleanly!)
  const res2 = dispatchEcoFlowLayerEventFromHits(store.document, res1.state, 'click', hitStack, 700);
  assert.equal(res2.handled, true);
  assert.equal(res2.state.switchStates[lightSwitch.id], 'b');
  const composed2 = composeSceneWithEcoFlow(store.nodes, res2.state, 800);
  assert.equal((composed2[lightStatusText.id] as { text: string }).text, 'OFF • Tap to toggle');
  assert.equal((composed2[lightOrb.id]!.fills[0] as { color: string }).color, '#334155');

  // Reset -> idle, and next click fires State A (ON) again
  const resReset = triggerEcoFlowNodeManually(store.document, res2.state, lightSwitch.id, 'reset', 900);
  assert.equal(resReset.state.switchStates[lightSwitch.id], 'idle');
  const res3 = dispatchEcoFlowLayerEventFromHits(store.document, resReset.state, 'click', hitStack, 1000);
  assert.equal(res3.state.switchStates[lightSwitch.id], 'a');

  // Confirm EnergyScreen composition remains completely clean.
  const composedEnergy = composePinnedLayersIntoArtboard(
    store.nodes,
    store.document.rootId,
    energy.id,
    pinnedIds,
  );
  assert.equal(composedEnergy[energy.id]!.children.includes(contentStack.id), false);
});

test('EcoFlow App Engine: all 18 String Ops, JSON Path safety, safe HTTP fetch, List Ops, and Text Input overlays', async () => {
  // 1. All 18 string operations
  assert.equal(evaluateStringOperation('contains', 'User@Domain.com', '@domain', {}).matches, true);
  assert.equal(evaluateStringOperation('contains', 'User@Domain.com', '@DOMAIN', { caseSensitive: true }).matches, false);
  assert.equal(evaluateStringOperation('not-contains', 'hello world', 'xyz', {}).matches, true);
  assert.equal(evaluateStringOperation('starts-with', 'https://ecocore.ai', 'https://', {}).matches, true);
  assert.equal(evaluateStringOperation('ends-with', 'photo.png', '.png', {}).matches, true);
  assert.equal(evaluateStringOperation('equals', 'Admin', 'admin', {}).matches, true);
  assert.equal(evaluateStringOperation('not-equals', 'Admin', 'Guest', {}).matches, true);
  assert.equal(evaluateStringOperation('is-empty', '   ', '', {}).matches, true);
  assert.equal(evaluateStringOperation('not-empty', 'hi', '', {}).matches, true);
  assert.equal(evaluateStringOperation('min-length', '12345', '', { minLength: 6 }).matches, false);
  assert.equal(evaluateStringOperation('min-length', '123456', '', { minLength: 6 }).matches, true);
  assert.deepEqual(evaluateStringOperation('length', 'abcde', '', {}), { result: '5', matches: true, length: 5 });
  assert.equal(evaluateStringOperation('concat', 'Hello ', 'EcoFlow', {}).result, 'Hello EcoFlow');
  assert.equal(evaluateStringOperation('template', 'Sara', '99', { template: 'Hi {a}, score={b}' }).result, 'Hi Sara, score=99');
  assert.equal(evaluateStringOperation('trim', '  spaced  ', '', {}).result, 'spaced');
  assert.equal(evaluateStringOperation('lower', 'HeLLo', '', {}).result, 'hello');
  assert.equal(evaluateStringOperation('upper', 'HeLLo', '', {}).result, 'HELLO');
  assert.equal(evaluateStringOperation('replace', 'foo bar foo', 'foo', { replacement: 'baz' }).result, 'baz bar baz');
  assert.equal(evaluateStringOperation('slice', 'abcdef', '', { startIndex: 1, endIndex: 4 }).result, 'bcd');
  assert.equal(evaluateStringOperation('regex-match', 'Order #4281 ready', '#\\d+', {}).result, '#4281');

  // 2. JSON Path dot/bracket extraction + prototype pollution guards
  const payload = { user: { name: 'Nima', roles: ['editor', 'admin'] }, count: 2 };
  assert.deepEqual(extractJsonPath(payload, 'user.roles[1]'), { found: true, value: 'admin' });
  assert.deepEqual(extractJsonPath(payload, 'user.__proto__.polluted'), { found: false, value: undefined });
  assert.deepEqual(extractJsonPath(payload, 'constructor.prototype'), { found: false, value: undefined });
  assert.deepEqual(extractJsonPath(payload, 'missing.field'), { found: false, value: undefined });

  // 3. URL safety checks
  assert.equal(isSafeEcoFlowFetchUrl('https://api.example.com/login'), true);
  assert.equal(isSafeEcoFlowFetchUrl('/api/chat'), true);
  assert.equal(isSafeEcoFlowFetchUrl('javascript:alert(1)'), false);
  assert.equal(isSafeEcoFlowFetchUrl('file:///etc/passwd'), false);
  assert.equal(isSafeEcoFlowFetchUrl('data:text/html,hi'), false);

  // 4. Async executeEcoFlowFetchCommand (blocked unsafe URL + success + HTTP error)
  const blocked = await executeEcoFlowFetchCommand({
    nodeId: 'n1',
    url: 'javascript:alert(1)',
    method: 'GET',
    headers: {},
    timeoutMs: 1000,
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /Unsafe URL/i);

  const okFetch = await executeEcoFlowFetchCommand(
    {
      nodeId: 'n2',
      url: '/api/ping',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"hello":"world"}',
      timeoutMs: 1000,
    },
    async () => new Response('{"pong":true}', { status: 200 }),
  );
  assert.equal(okFetch.ok, true);
  assert.equal(okFetch.status, 200);
  assert.equal(okFetch.response, '{"pong":true}');

  const errFetch = await executeEcoFlowFetchCommand(
    { nodeId: 'n3', url: 'https://api.test/fail', method: 'GET', headers: {}, timeoutMs: 1000 },
    async () => new Response('Unauthorized', { status: 401 }),
  );
  assert.equal(errFetch.ok, false);
  assert.equal(errFetch.status, 401);
  assert.equal(errFetch.error, 'Unauthorized');

  // 5. List Ops (all ops + shared listKey + variable JSON sync) & Text Input overlay extraction
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'Main', isArtboard: true, position: { x: 0, y: 0 }, size: { width: 400, height: 600 } }),
    store.rootId,
  );
  const inputBox = store.add(
    createFrame({
      name: 'EmailBox',
      position: { x: 24, y: 40 },
      size: { width: 300, height: 48 },
      cornerRadius: 12,
      fills: [{ type: 'solid', color: '#F8FAFC', opacity: 1 }],
      padding: [8, 12, 8, 12],
    }),
    board.id,
  );
  const placeholderTxt = store.add(
    createText({
      name: 'Placeholder',
      text: 'name@company.com',
      position: { x: 12, y: 12 },
      size: { width: 260, height: 24 },
      color: '#0F172A',
      fontSize: 15,
    }),
    inputBox.id,
  );
  const outputTxt = store.add(
    createText({ name: 'ListOut', text: '', position: { x: 24, y: 120 }, size: { width: 340, height: 100 } }),
    board.id,
  );
  const listVar = store.createVariable({ name: 'ItemsJson', type: 'string', value: '[]' });

  const inputNode = store.addEcoFlowNode('text-input', 40, 40, {
    targetNodeId: inputBox.id,
    inputType: 'email',
  });
  const listA = store.addEcoFlowNode('list-ops', 260, 40, {
    op: 'push',
    listKey: 'sharedItems',
    variableId: listVar.id,
    itemTemplate: '#{index}: {item}',
    separator: ' | ',
  });
  const listB = store.addEcoFlowNode('list-ops', 500, 40, {
    op: 'get-at',
    listKey: 'sharedItems',
    index: 1,
    separator: ' | ',
  });
  const setOut = store.addEcoFlowNode('set-text', 740, 40, { targetNodeId: outputTxt.id, text: '{value}' });

  store.connectEcoFlow(inputNode.id, 'text', listA.id, 'item');
  store.connectEcoFlow(listB.id, 'joined', setOut.id, 'value');

  // Text Input overlay inherits placeholderTextNodeId & visual geometry when placeholder is default/empty
  const overlays = collectEcoFlowTextInputOverlays(store.document, store.nodes, board.id);
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0]?.placeholderTextNodeId, placeholderTxt.id);
  assert.equal(overlays[0]?.placeholder, 'name@company.com');
  assert.equal(overlays[0]?.bounds.x, 24);
  assert.equal(overlays[0]?.bounds.width, 300);

  // Explicit non-default placeholder overrides child TextNode text
  store.updateEcoFlowNode(inputNode.id, { config: { ...inputNode.config, placeholder: 'Custom Override' } });
  const overridden = collectEcoFlowTextInputOverlays(store.document, store.nodes, board.id);
  assert.equal(overridden[0]?.placeholder, 'Custom Override');

  let rt = createEcoFlowRuntimeState(store.document);
  rt = dispatchEcoFlowTextInputEvent(store.document, rt, inputNode.id, 'change', 'alpha', 100).state;
  rt = triggerEcoFlowNodeManually(store.document, rt, listA.id, 'push', 110).state;
  rt = dispatchEcoFlowTextInputEvent(store.document, rt, inputNode.id, 'change', 'beta', 120).state;
  rt = triggerEcoFlowNodeManually(store.document, rt, listA.id, 'push', 130).state;
  rt = triggerEcoFlowNodeManually(store.document, rt, listA.id, 'prepend', 140).state; // ['#3: beta', '#1: alpha', '#2: beta']

  assert.equal(rt.lists.sharedItems?.length, 3);
  assert.equal(rt.variables[listVar.id], JSON.stringify(rt.lists.sharedItems));

  // Reverse via listB shares the exact same `sharedItems` array!
  store.updateEcoFlowNode(listB.id, { config: { ...listB.config, op: 'reverse' } });
  rt = triggerEcoFlowNodeManually(store.document, rt, listB.id, 'run', 150).state;
  assert.deepEqual(rt.lists.sharedItems, ['#2: beta', '#1: alpha', '#3: beta']);

  // Unique dedupes identical strings cleanly
  store.updateEcoFlowNode(listB.id, { config: { ...listB.config, op: 'load-json', item: '["alpha","beta","alpha"]' } });
  rt = triggerEcoFlowNodeManually(store.document, rt, listB.id, 'run', 155).state;
  store.updateEcoFlowNode(listB.id, { config: { ...listB.config, op: 'unique' } });
  rt = triggerEcoFlowNodeManually(store.document, rt, listB.id, 'run', 160).state;
  assert.deepEqual(rt.lists.sharedItems, ['alpha', 'beta']);

  // Set-at, pop, remove-at, load-json, clear
  store.updateEcoFlowNode(listB.id, { config: { ...listB.config, op: 'load-json', item: '["one","two","three"]' } });
  rt = triggerEcoFlowNodeManually(store.document, rt, listB.id, 'run', 170).state;
  assert.deepEqual(rt.lists.sharedItems, ['one', 'two', 'three']);

  store.updateEcoFlowNode(listB.id, { config: { ...listB.config, op: 'set-at', index: 1, item: 'TWO' } });
  rt = triggerEcoFlowNodeManually(store.document, rt, listB.id, 'run', 180).state;
  assert.deepEqual(rt.lists.sharedItems, ['one', 'TWO', 'three']);

  rt = triggerEcoFlowNodeManually(store.document, rt, listB.id, 'removeAt', 190).state;
  assert.deepEqual(rt.lists.sharedItems, ['one', 'three']);

  store.updateEcoFlowNode(listB.id, { config: { ...listB.config, op: 'pop' } });
  rt = triggerEcoFlowNodeManually(store.document, rt, listB.id, 'run', 200).state;
  assert.deepEqual(rt.lists.sharedItems, ['one']);

  store.updateEcoFlowNode(listB.id, { config: { ...listB.config, op: 'get-at', index: 0 } });
  rt = triggerEcoFlowNodeManually(store.document, rt, listB.id, 'run', 210).state;
  rt = triggerEcoFlowNodeManually(store.document, rt, setOut.id, 'run', 220).state;
  assert.equal((composeSceneWithEcoFlow(store.nodes, rt, 220)[outputTxt.id] as { text: string }).text, 'one');

  rt = triggerEcoFlowNodeManually(store.document, rt, listB.id, 'clear', 230).state;
  assert.deepEqual(rt.lists.sharedItems, []);
});

test('EcoFlow E2E Login Flow: Email/Password typing + String Ops validation + HTTP Fetch POST + JSON Parse -> Dashboard navigation', () => {
  const store = new DocumentStore();
  const loginBoard = store.add(
    createFrame({ name: 'LoginScreen', isArtboard: true, position: { x: 0, y: 0 }, size: { width: 400, height: 640 } }),
    store.rootId,
  );
  const dashBoard = store.add(
    createFrame({ name: 'DashboardScreen', isArtboard: true, position: { x: 500, y: 0 }, size: { width: 400, height: 640 } }),
    store.rootId,
  );
  const emailBox = store.add(createFrame({ name: 'EmailInput', position: { x: 24, y: 120 }, size: { width: 320, height: 44 } }), loginBoard.id);
  const passBox = store.add(createFrame({ name: 'PasswordInput', position: { x: 24, y: 180 }, size: { width: 320, height: 44 } }), loginBoard.id);
  const signInBtn = store.add(createFrame({ name: 'SignInBtn', position: { x: 24, y: 240 }, size: { width: 320, height: 44 } }), loginBoard.id);
  const errorTxt = store.add(createText({ name: 'ErrorText', text: '', position: { x: 24, y: 300 }, size: { width: 320, height: 24 } }), loginBoard.id);
  const welcomeTxt = store.add(createText({ name: 'WelcomeText', text: '', position: { x: 24, y: 80 }, size: { width: 320, height: 32 } }), dashBoard.id);

  const emailIn = store.addEcoFlowNode('text-input', 40, 40, { targetNodeId: emailBox.id, inputType: 'email' });
  const passIn = store.addEcoFlowNode('text-input', 40, 220, { targetNodeId: passBox.id, inputType: 'password' });
  const clickLogin = store.addEcoFlowNode('layer-event', 40, 380, { targetNodeId: signInBtn.id, event: 'click' });

  const checkEmail = store.addEcoFlowNode('string-ops', 280, 80, { op: 'contains', b: '@' });
  const checkPass = store.addEcoFlowNode('string-ops', 280, 240, { op: 'min-length', minLength: 6 });
  const formatBody = store.addEcoFlowNode('string-ops', 520, 240, {
    op: 'template',
    template: '{"email":"{a}","password":"{b}"}',
  });
  const setEmailErr = store.addEcoFlowNode('set-text', 520, 40, { targetNodeId: errorTxt.id, text: 'Enter a valid email with @' });
  const setPassErr = store.addEcoFlowNode('set-text', 520, 120, { targetNodeId: errorTxt.id, text: 'Password must be at least 6 chars' });

  const loginFetch = store.addEcoFlowNode('http-fetch', 760, 200, {
    method: 'POST',
    url: '/api/login',
    headersJson: '{"Content-Type":"application/json"}',
  });
  const parseName = store.addEcoFlowNode('json-parse', 1000, 140, { path: 'user.name', fallback: 'User' });
  const parseErr = store.addEcoFlowNode('json-parse', 1000, 320, { path: 'message', fallback: 'Invalid credentials' });
  const setFetchErr = store.addEcoFlowNode('set-text', 1240, 320, { targetNodeId: errorTxt.id, text: '{value}' });
  const setWelcome = store.addEcoFlowNode('set-text', 1240, 140, { targetNodeId: welcomeTxt.id, text: 'Welcome, {value}' });
  const goDash = store.addEcoFlowNode('navigate', 1480, 140, { targetArtboardId: dashBoard.id, mode: 'navigate' });

  store.connectEcoFlow(clickLogin.id, 'trigger', checkEmail.id, 'run');
  store.connectEcoFlow(emailIn.id, 'text', checkEmail.id, 'a');
  store.connectEcoFlow(checkEmail.id, 'ifFalse', setEmailErr.id, 'run');
  store.connectEcoFlow(checkEmail.id, 'ifTrue', checkPass.id, 'run');
  store.connectEcoFlow(passIn.id, 'text', checkPass.id, 'a');
  store.connectEcoFlow(checkPass.id, 'ifFalse', setPassErr.id, 'run');
  store.connectEcoFlow(checkPass.id, 'ifTrue', formatBody.id, 'run');
  store.connectEcoFlow(emailIn.id, 'text', formatBody.id, 'a');
  store.connectEcoFlow(passIn.id, 'text', formatBody.id, 'b');
  store.connectEcoFlow(formatBody.id, 'done', loginFetch.id, 'send');
  store.connectEcoFlow(formatBody.id, 'result', loginFetch.id, 'body');

  store.connectEcoFlow(loginFetch.id, 'onSuccess', parseName.id, 'run');
  store.connectEcoFlow(loginFetch.id, 'response', parseName.id, 'json');
  store.connectEcoFlow(parseName.id, 'done', setWelcome.id, 'run');
  store.connectEcoFlow(parseName.id, 'value', setWelcome.id, 'value');
  store.connectEcoFlow(setWelcome.id, 'done', goDash.id, 'run');

  store.connectEcoFlow(loginFetch.id, 'onError', parseErr.id, 'run');
  store.connectEcoFlow(loginFetch.id, 'error', parseErr.id, 'json');
  store.connectEcoFlow(parseErr.id, 'done', setFetchErr.id, 'run');
  store.connectEcoFlow(parseErr.id, 'value', setFetchErr.id, 'value');

  let rt = createEcoFlowRuntimeState(store.document, undefined, loginBoard.id);

  // Case 1: Invalid email -> rejected without queueing any HTTP fetch!
  rt = dispatchEcoFlowTextInputEvent(store.document, rt, emailIn.id, 'change', 'ali-invalid', 100).state;
  rt = dispatchEcoFlowTextInputEvent(store.document, rt, passIn.id, 'change', 'secret123', 110).state;
  const r1 = dispatchEcoFlowLayerEventFromHits(store.document, rt, 'click', [signInBtn.id, loginBoard.id], 120);
  rt = r1.state;
  assert.equal(r1.fetchCommands?.length ?? 0, 0);
  assert.equal(rt.activeArtboardId, loginBoard.id);
  assert.equal((composeSceneWithEcoFlow(store.nodes, rt, 130)[errorTxt.id] as { text: string }).text, 'Enter a valid email with @');

  // Case 2: Valid email, short password -> rejected locally
  rt = dispatchEcoFlowTextInputEvent(store.document, rt, emailIn.id, 'change', 'ali@ecocore.ai', 200).state;
  rt = dispatchEcoFlowTextInputEvent(store.document, rt, passIn.id, 'change', '123', 210).state;
  const r2 = dispatchEcoFlowLayerEventFromHits(store.document, rt, 'click', [signInBtn.id, loginBoard.id], 220);
  rt = r2.state;
  assert.equal(r2.fetchCommands?.length ?? 0, 0);
  assert.equal((composeSceneWithEcoFlow(store.nodes, rt, 230)[errorTxt.id] as { text: string }).text, 'Password must be at least 6 chars');

  // Case 3: Valid email & password -> POST /api/login queued with exact JSON body -> 401 server error shown
  rt = dispatchEcoFlowTextInputEvent(store.document, rt, passIn.id, 'change', 'wrongpass', 300).state;
  const r3 = dispatchEcoFlowLayerEventFromHits(store.document, rt, 'click', [signInBtn.id, loginBoard.id], 310);
  rt = r3.state;
  assert.equal(r3.fetchCommands?.length, 1);
  assert.equal(r3.fetchCommands?.[0]?.method, 'POST');
  assert.equal(r3.fetchCommands?.[0]?.body, '{"email":"ali@ecocore.ai","password":"wrongpass"}');
  const fErr = resolveEcoFlowFetchResult(
    store.document,
    rt,
    loginFetch.id,
    { status: 401, ok: false, response: '{"message":"Wrong password"}', error: '{"message":"Wrong password"}' },
    350,
  );
  rt = fErr.state;
  assert.equal(rt.activeArtboardId, loginBoard.id);
  assert.equal((composeSceneWithEcoFlow(store.nodes, rt, 360)[errorTxt.id] as { text: string }).text, 'Wrong password');

  // Case 4: Valid credentials -> 200 OK -> parses user.name & navigates to Dashboard!
  rt = dispatchEcoFlowTextInputEvent(store.document, rt, passIn.id, 'change', 'hunter22', 400).state;
  const r4 = dispatchEcoFlowLayerEventFromHits(store.document, rt, 'click', [signInBtn.id, loginBoard.id], 410);
  rt = r4.state;
  assert.equal(r4.fetchCommands?.length, 1);
  const fOk = resolveEcoFlowFetchResult(
    store.document,
    rt,
    loginFetch.id,
    { status: 200, ok: true, response: '{"token":"jwt-abc","user":{"name":"Ali"}}' },
    460,
  );
  rt = fOk.state;
  assert.equal(rt.activeArtboardId, dashBoard.id);
  assert.equal((composeSceneWithEcoFlow(store.nodes, rt, 470)[welcomeTxt.id] as { text: string }).text, 'Welcome, Ali');
});

test('EcoFlow E2E Multi-turn QA Bot: Question typing -> shared list history -> HTTP Fetch POST -> JSON Parse Bot reply -> clear input', () => {
  const store = new DocumentStore();
  const chatBoard = store.add(
    createFrame({ name: 'ChatBot', isArtboard: true, position: { x: 0, y: 0 }, size: { width: 420, height: 700 } }),
    store.rootId,
  );
  const qBox = store.add(createFrame({ name: 'QuestionBox', position: { x: 20, y: 620 }, size: { width: 290, height: 48 } }), chatBoard.id);
  const sendBtn = store.add(createFrame({ name: 'SendBtn', position: { x: 320, y: 620 }, size: { width: 80, height: 48 } }), chatBoard.id);
  const transcriptTxt = store.add(createText({ name: 'Transcript', text: '', position: { x: 20, y: 40 }, size: { width: 380, height: 540 } }), chatBoard.id);

  const qInput = store.addEcoFlowNode('text-input', 40, 40, { targetNodeId: qBox.id, placeholder: 'Ask anything...', submitOnEnter: true });
  const sendEvt = store.addEcoFlowNode('layer-event', 40, 220, { targetNodeId: sendBtn.id, event: 'click' });
  const nonEmpty = store.addEcoFlowNode('string-ops', 260, 80, { op: 'not-empty' });
  const pushUser = store.addEcoFlowNode('list-ops', 480, 80, { op: 'push', listKey: 'qaChat', itemTemplate: 'You: {item}', separator: '\n' });
  const askFetch = store.addEcoFlowNode('http-fetch', 480, 280, {
    method: 'POST',
    url: '/api/qa',
    bodyTemplate: '{"question":"{bodyJson}"}',
  });
  const parseReply = store.addEcoFlowNode('json-parse', 720, 280, { path: 'reply', fallback: 'Sorry, try again.' });
  const pushBot = store.addEcoFlowNode('list-ops', 960, 280, { op: 'push', listKey: 'qaChat', itemTemplate: 'Bot: {item}', separator: '\n' });
  const updateTranscriptUser = store.addEcoFlowNode('set-text', 720, 40, { targetNodeId: transcriptTxt.id, text: '{value}' });
  const updateTranscriptBot = store.addEcoFlowNode('set-text', 1200, 280, { targetNodeId: transcriptTxt.id, text: '{value}' });

  store.connectEcoFlow(qInput.id, 'onSubmit', nonEmpty.id, 'run');
  store.connectEcoFlow(sendEvt.id, 'trigger', nonEmpty.id, 'run');
  store.connectEcoFlow(qInput.id, 'text', nonEmpty.id, 'a');

  store.connectEcoFlow(nonEmpty.id, 'ifTrue', pushUser.id, 'push');
  store.connectEcoFlow(qInput.id, 'text', pushUser.id, 'item');
  store.connectEcoFlow(pushUser.id, 'onChange', updateTranscriptUser.id, 'run');
  store.connectEcoFlow(pushUser.id, 'joined', updateTranscriptUser.id, 'value');
  store.connectEcoFlow(nonEmpty.id, 'ifTrue', askFetch.id, 'send');
  store.connectEcoFlow(qInput.id, 'text', askFetch.id, 'body');
  store.connectEcoFlow(askFetch.id, 'onFinally', qInput.id, 'clear');

  store.connectEcoFlow(askFetch.id, 'onSuccess', parseReply.id, 'run');
  store.connectEcoFlow(askFetch.id, 'response', parseReply.id, 'json');
  store.connectEcoFlow(parseReply.id, 'done', pushBot.id, 'push');
  store.connectEcoFlow(parseReply.id, 'value', pushBot.id, 'item');
  store.connectEcoFlow(pushBot.id, 'onChange', updateTranscriptBot.id, 'run');
  store.connectEcoFlow(pushBot.id, 'joined', updateTranscriptBot.id, 'value');

  let rt = createEcoFlowRuntimeState(store.document);

  // Turn 1: User submits via Enter key
  const sub1 = dispatchEcoFlowTextInputEvent(store.document, rt, qInput.id, 'submit', 'What is "EcoFlow"?', 100);
  rt = sub1.state;
  assert.equal(sub1.fetchCommands?.length, 1);
  // `{bodyJson}` properly escapes quotes inside the question!
  assert.equal(sub1.fetchCommands?.[0]?.body, '{"question":"What is \\"EcoFlow\\"?\\n"}'.replace('\\n', ''));
  assert.equal((composeSceneWithEcoFlow(store.nodes, rt, 110)[transcriptTxt.id] as { text: string }).text, 'You: What is "EcoFlow"?');

  const botRes1 = resolveEcoFlowFetchResult(
    store.document,
    rt,
    askFetch.id,
    { status: 200, ok: true, response: '{"reply":"Visual logic engine!"}' },
    160,
  );
  rt = botRes1.state;
  // onFinally cleared input box!
  assert.equal(rt.textInputs[qInput.id], '');
  assert.equal(
    (composeSceneWithEcoFlow(store.nodes, rt, 170)[transcriptTxt.id] as { text: string }).text,
    'You: What is "EcoFlow"?\nBot: Visual logic engine!',
  );

  // Turn 2: User clicks Send with another question -> history appends cleanly
  rt = dispatchEcoFlowTextInputEvent(store.document, rt, qInput.id, 'change', 'Can it fetch APIs?', 200).state;
  const send2 = dispatchEcoFlowLayerEventFromHits(store.document, rt, 'click', [sendBtn.id, chatBoard.id], 210);
  rt = send2.state;
  assert.equal(send2.fetchCommands?.length, 1);
  rt = resolveEcoFlowFetchResult(
    store.document,
    rt,
    askFetch.id,
    { status: 200, ok: true, response: '{"reply":"Yes, with HTTP / Fetch!"}' },
    260,
  ).state;

  assert.deepEqual(rt.lists.qaChat, [
    'You: What is "EcoFlow"?',
    'Bot: Visual logic engine!',
    'You: Can it fetch APIs?',
    'Bot: Yes, with HTTP / Fetch!',
  ]);
  assert.equal(
    (composeSceneWithEcoFlow(store.nodes, rt, 270)[transcriptTxt.id] as { text: string }).text,
    'You: What is "EcoFlow"?\nBot: Visual logic engine!\nYou: Can it fetch APIs?\nBot: Yes, with HTTP / Fetch!',
  );
});

test('EcoFlow v75: suppresses nested & multi-child placeholder text overlays and honors set-text config.template / config.value fallbacks', () => {
  const store = new DocumentStore();
  const board = store.add(
    createFrame({ name: 'LoginBoard', isArtboard: true, position: { x: 0, y: 0 }, size: { width: 400, height: 600 } }),
    store.rootId,
  );
  const inputBox = store.add(
    createFrame({ name: 'EmailField', position: { x: 20, y: 80 }, size: { width: 320, height: 48 } }),
    board.id,
  );
  const nestedWrap = store.add(
    createGroup({ name: 'InnerWrap', position: { x: 12, y: 8 }, size: { width: 280, height: 32 } }),
    inputBox.id,
  );
  const badgeTxt = store.add(
    createText({ name: 'FieldHint', text: 'Required', position: { x: 0, y: 0 }, size: { width: 70, height: 18 } }),
    nestedWrap.id,
  );
  const phTxt = store.add(
    createText({ name: 'EmailPlaceholder', text: 'you@company.com', position: { x: 0, y: 12 }, size: { width: 200, height: 22 } }),
    nestedWrap.id,
  );
  const siblingActionBtn = store.add(
    createFrame({ name: 'ClearInputBtn', position: { x: 270, y: 8 }, size: { width: 40, height: 32 } }),
    inputBox.id,
  );
  const siblingBtnLabel = store.add(
    createText({ name: 'ClearLabel', text: '×', position: { x: 12, y: 4 }, size: { width: 16, height: 20 } }),
    siblingActionBtn.id,
  );

  const labelOutA = store.add(createText({ name: 'OutA', text: 'initialA', position: { x: 20, y: 160 }, size: { width: 260, height: 24 } }), board.id);
  const labelOutB = store.add(createText({ name: 'OutB', text: 'initialB', position: { x: 20, y: 200 }, size: { width: 260, height: 24 } }), board.id);
  const labelOutClear = store.add(createText({ name: 'OutClear', text: 'non-empty', position: { x: 20, y: 240 }, size: { width: 260, height: 24 } }), board.id);

  store.addEcoFlowNode('text-input', 40, 40, { targetNodeId: inputBox.id, placeholder: 'you@company.com' });
  store.addEcoFlowNode('layer-event', 40, 160, { targetNodeId: siblingActionBtn.id, event: 'click' });

  const setFromTpl = store.addEcoFlowNode('set-text', 280, 40, { targetNodeId: labelOutA.id, text: undefined as unknown as string, template: 'Hello from template' });
  const setFromVal = store.addEcoFlowNode('set-text', 280, 160, { targetNodeId: labelOutB.id, text: undefined as unknown as string, value: 'Hello from value' });
  const setClear = store.addEcoFlowNode('set-text', 280, 280, { targetNodeId: labelOutClear.id, text: '', template: 'Should not override explicit empty' });

  // Collect overlays: both nested placeholder texts are suppressed, while sibling interactive button's text stays visible!
  const overlays = collectEcoFlowTextInputOverlays(store.document, store.nodes, board.id);
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0]?.placeholderTextNodeId, phTxt.id);
  assert.equal(overlays[0]?.suppressedTextNodeIds?.includes(phTxt.id), true);
  assert.equal(overlays[0]?.suppressedTextNodeIds?.includes(badgeTxt.id), true);
  assert.equal(overlays[0]?.suppressedTextNodeIds?.includes(siblingBtnLabel.id), false);

  let rt = createEcoFlowRuntimeState(store.document);
  rt = triggerEcoFlowNodeManually(store.document, rt, setFromTpl.id, 'run', 10).state;
  rt = triggerEcoFlowNodeManually(store.document, rt, setFromVal.id, 'run', 20).state;
  rt = triggerEcoFlowNodeManually(store.document, rt, setClear.id, 'run', 30).state;

  const composed = composeSceneWithEcoFlow(store.nodes, rt, 40);
  assert.equal((composed[labelOutA.id] as { text: string }).text, 'Hello from template');
  assert.equal((composed[labelOutB.id] as { text: string }).text, 'Hello from value');
  assert.equal((composed[labelOutClear.id] as { text: string }).text, '');
});

test('EcoFlow SSRF guard blocks private, metadata, obfuscated IPv4, IPv6, credentials, and control chars', () => {
  const blocked = [
    'http://169.254.169.254/latest/meta-data/',
    'http://127.0.0.1:3000/api/secret',
    'http://localhost/admin',
    'http://0.0.0.0/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://[fc00::1]/',
    'http://[fe80::1]/',
    'http://0x7f000001/',
    'http://2130706433/',
    'http://0177.0.0.1/',
    'http://127.1/',
    'http://10.0.0.1/',
    'http://172.16.0.1/',
    'http://192.168.1.1/',
    'http://100.64.0.1/',
    'https://user:pass@api.example.com/login',
    'https://api.example.com/\nX-Evil: 1',
    '//evil.example.com/steal',
    '/\\evil.example.com/steal',
    'javascript:alert(1)',
  ];
  for (const url of blocked) {
    assert.equal(isSafeEcoFlowFetchUrl(url), false, `expected blocked: ${url}`);
  }
  assert.equal(isSafeEcoFlowFetchUrl('https://api.example.com/v1/login'), true);
  assert.equal(isSafeEcoFlowFetchUrl('/api/chat'), true);
  assert.equal(isSafeEcoFlowFetchUrl('./data.json'), true);
});






