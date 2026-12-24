import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyVariableOperation,
  buildScrolledFrameNodes,
  collectFrameHotspots,
  collectMotionHotspots,
  collectScrollThresholdMatches,
  computeFrameContentSize,
  computeScrollToTarget,
  computeSmartAnimateFrame,
  createDocument,
  createEllipse,
  createFrame,
  createPrototypeInteraction,
  createPrototypePlayerState,
  createRect,
  createText,
  DocumentStore,
  effectiveScrollBehavior,
  evaluateVariableCondition,
  findScrollableFrameAtPoint,
  goBackPrototypePlayer,
  loadDocument,
  normalizePrototypeSettings,
  pointHitsNode,
  resolveDevicePreset,
  resolveDragTriggerMatch,
  resolveEffectiveViewport,
  resolveInitialPrototypeScaleMode,
  resolveMotionHitTarget,
  resolveOverlayPlacement,
  resolveRuntimeVariables,
  saveDocument,
  stepPrototypePlayer,
  stepPrototypePlayerBatch,
  type FrameNode,
  type NodeMap,
  type SceneNode,
} from '../index';

function buildNodesMap(list: readonly SceneNode[]): NodeMap {
  const map: Record<string, SceneNode> = {};
  for (const n of list) map[n.id] = n;
  return map;
}

// ------------------------------------------------------------------ 2.1 Real Landing-Page Scroll

test('P2-01 & P2-02: Tall desktop landing page (1920x3000, viewportHeight 1080) scrolls naturally & fills width in Fit Width', () => {
  const root = createFrame({ id: 'root', name: 'Root', parent: null, children: ['landing'] });
  const landing = createFrame({
    id: 'landing',
    name: 'Landing',
    parent: 'root',
    isArtboard: true,
    size: { width: 1920, height: 3000 },
    viewportHeight: 1080,
  });
  const nodes = buildNodesMap([root, landing]);
  const vp = resolveEffectiveViewport(
    nodes,
    'landing',
    normalizePrototypeSettings({ device: 'none', scaleMode: 'fit-width' }),
    { width: 1316, height: 756 },
  );
  assert.equal(vp.screenWidth, 1920);
  assert.equal(vp.screenHeight, 1080, 'uses artboard viewportHeight fold height');
  assert.ok(vp.maxScrollY > 0, 'tall desktop artboard is scrollable with zero <= 480px cutoff');
  assert.equal(vp.maxScrollY, 3000 - 1080);
  assert.ok(
    Math.abs(vp.displayScale - 1280 / 1920) < 1e-4,
    'Fit Width fills available width cleanly',
  );
});

test('P2-03: Tall desktop artboard without explicit viewportHeight auto-scrolls inside available stage height', () => {
  const root = createFrame({ id: 'root', name: 'Root', parent: null, children: ['page'] });
  const page = createFrame({
    id: 'page',
    name: 'Tall Web Page',
    parent: 'root',
    isArtboard: true,
    size: { width: 1440, height: 3600 },
  });
  const nodes = buildNodesMap([root, page]);

  const vp = resolveEffectiveViewport(
    nodes,
    'page',
    normalizePrototypeSettings({ device: 'none', scaleMode: 'fit-width' }),
    { width: 1236, height: 786 },
  );
  assert.equal(vp.screenWidth, 1440);
  assert.equal(vp.screenHeight, 900, 'fits visible height at Fit Width ratio (750 / (1200/1440) = 900)');
  assert.equal(vp.maxScrollY, 3600 - 900);
});

test('P2-04: PrototypeSettings persist through DocumentStore (with Undo/Redo) and save/load round-trip', () => {
  const store = new DocumentStore();
  assert.equal(normalizePrototypeSettings(store.document.prototypeSettings).scaleMode, 'fit-width');

  store.setPrototypeSettings({
    device: 'desktop-1440',
    scaleMode: 'fit',
    backgroundColor: 'light',
  });
  assert.equal(store.document.prototypeSettings?.device, 'desktop-1440');
  assert.equal(store.document.prototypeSettings?.scaleMode, 'fit');
  assert.equal(store.document.prototypeSettings?.backgroundColor, 'light');

  const saved = saveDocument(store.document);
  const reloaded = loadDocument(saved);
  assert.deepEqual(reloaded.prototypeSettings, store.document.prototypeSettings);

  const getSettings = () => store.document.prototypeSettings;
  assert.equal(store.undo(), true);
  assert.equal(getSettings(), undefined);
  assert.equal(store.redo(), true);
  assert.equal(getSettings()?.device, 'desktop-1440');
});

// ------------------------------------------------------------------ 2.2 Complete Scroll Engine

test('P2-05 & P2-06: Horizontal scroll, Both scroll, and independent Nested Scroll Frames', () => {
  const root = createFrame({ id: 'root', name: 'Root', parent: null, children: ['art'] });
  const card1 = createRect({
    id: 'card1',
    name: 'Card 1',
    parent: 'carousel',
    position: { x: 0, y: 10 },
    size: { width: 400, height: 180 },
  });
  const card2 = createRect({
    id: 'card2',
    name: 'Card 2',
    parent: 'carousel',
    position: { x: 420, y: 10 },
    size: { width: 400, height: 180 },
  });
  const carousel = createFrame({
    id: 'carousel',
    name: 'Carousel',
    parent: 'art',
    position: { x: 40, y: 200 },
    size: { width: 500, height: 200 },
    overflowScroll: 'horizontal',
    clipsContent: false,
    children: ['card1', 'card2'],
  });
  const art = createFrame({
    id: 'art',
    name: 'Home',
    parent: 'root',
    isArtboard: true,
    size: { width: 1200, height: 2000 },
    viewportHeight: 800,
    children: ['carousel'],
  });
  const nodes = buildNodesMap([root, art, carousel, card1, card2]);

  // Point inside carousel finds the nested horizontal scrollable frame.
  const nestedTarget = findScrollableFrameAtPoint(nodes, 'art', { x: 100, y: 260 }, 0, 0, {});
  assert.ok(nestedTarget !== null);
  assert.equal(nestedTarget.frameId, 'carousel');
  assert.equal(nestedTarget.overflow, 'horizontal');
  assert.equal(nestedTarget.maxScrollX, 320); // 820 - 500
  assert.equal(nestedTarget.maxScrollY, 0);

  // Applying nested scroll shifts children by -nestedScrollX and enables clipping.
  const scrolled = buildScrolledFrameNodes(nodes, 'art', 0, 0, { carousel: { x: 200, y: 0 } });
  assert.equal((scrolled['carousel'] as FrameNode).clipsContent, true);
  assert.equal(scrolled['card1']!.position.x, -200);
  assert.equal(scrolled['card2']!.position.x, 220);
});

test('P2-07: Deep Fixed works at any nesting depth & Sticky sticks at offset and unsticks at parent bottom', () => {
  const root = createFrame({ id: 'root', name: 'Root', parent: null, children: ['art'] });
  const deepBadge = createRect({
    id: 'deep-fixed',
    name: 'Deep Fixed CTA',
    parent: 'section',
    position: { x: 20, y: 40 },
    size: { width: 100, height: 40 },
    scrollBehavior: 'fixed',
  });
  const stickyHeader = createRect({
    id: 'sticky-hdr',
    name: 'Sticky Subheader',
    parent: 'section',
    position: { x: 0, y: 0 },
    size: { width: 800, height: 60 },
    scrollBehavior: 'sticky',
    stickyOffset: 20,
  });
  const section = createFrame({
    id: 'section',
    name: 'Section',
    parent: 'art',
    position: { x: 0, y: 300 },
    size: { width: 800, height: 400 },
    children: ['sticky-hdr', 'deep-fixed'],
  });
  const art = createFrame({
    id: 'art',
    name: 'Artboard',
    parent: 'root',
    isArtboard: true,
    size: { width: 800, height: 2400 },
    viewportHeight: 800,
    children: ['section'],
  });
  const nodes = buildNodesMap([root, art, section, stickyHeader, deepBadge]);

  assert.equal(effectiveScrollBehavior(deepBadge), 'fixed');
  assert.equal(effectiveScrollBehavior(stickyHeader), 'sticky');

  // Scroll to y = 500:
  // - deepFixed stays visually pinned at its original artboard y (340), so its node y increases by +500!
  // - stickyHeader starts at artboard y = 300 with stickyOffset = 20 -> desired y = 520, clamped within section [300, 640] => shift +220!
  const at500 = buildScrolledFrameNodes(nodes, 'art', 500, 0);
  assert.equal(at500['deep-fixed']!.position.y, 40 + 500);
  assert.equal(at500['sticky-hdr']!.position.y, 220);

  // Scroll to y = 900 (past section bottom at y = 700):
  // - stickyHeader stops at parent bottom (700 - 60 = 640 -> local y = 340), never escapes parent section!
  const at900 = buildScrolledFrameNodes(nodes, 'art', 900, 0);
  assert.equal(at900['sticky-hdr']!.position.y, 340);
});

test('P2-08: Smooth animated Scroll To clamps cleanly to [0, maxScrollY]', () => {
  const root = createFrame({ id: 'root', name: 'Root', parent: null, children: ['art'] });
  const footer = createRect({
    id: 'footer',
    name: 'Footer',
    parent: 'art',
    position: { x: 0, y: 2600 },
    size: { width: 1200, height: 200 },
  });
  const art = createFrame({
    id: 'art',
    name: 'Landing',
    parent: 'root',
    isArtboard: true,
    size: { width: 1200, height: 2800 },
    viewportHeight: 800,
    children: ['footer'],
  });
  const nodes = buildNodesMap([root, art, footer]);

  const rawTarget = computeScrollToTarget(nodes, 'art', 'footer', 0, 2000);
  assert.deepEqual(rawTarget, { x: 0, y: 2000 }, 'clamps to maxScrollY = 2000 instead of 2600');

  const scrollAction = createPrototypeInteraction({
    trigger: 'click',
    action: 'scroll-to',
    targetId: 'footer',
    transition: { type: 'dissolve', durationMs: 400, easing: 'ease-out' },
  });
  const res = stepPrototypePlayer(
    createPrototypePlayerState('art'),
    scrollAction,
    nodes,
    undefined,
    { maxScrollX: 0, maxScrollY: 2000 },
  );
  assert.equal(res.changed, true);
  assert.equal(res.nextState.scrollOffsetY, 2000);
  assert.ok(res.scrollAnimation !== undefined, 'emits smooth scrollAnimation');
  assert.equal(res.scrollAnimation.fromY, 0);
  assert.equal(res.scrollAnimation.toY, 2000);
});

test('P2-09: Preserve Scroll Position keeps scroll offsets across Navigate and restores on Back', () => {
  const root = createFrame({ id: 'root', name: 'Root', parent: null, children: ['a', 'b'] });
  const a = createFrame({ id: 'a', name: 'Tab A', parent: 'root', isArtboard: true, size: { width: 1200, height: 2400 } });
  const b = createFrame({ id: 'b', name: 'Tab B', parent: 'root', isArtboard: true, size: { width: 1200, height: 2400 } });
  const nodes = buildNodesMap([root, a, b]);

  const initial = { ...createPrototypePlayerState('a'), scrollOffsetY: 640 };
  const navPreserve = createPrototypeInteraction({
    trigger: 'click',
    action: 'navigate',
    targetId: 'b',
    preserveScrollPosition: true,
  });
  const res1 = stepPrototypePlayer(initial, navPreserve, nodes);
  assert.equal(res1.nextState.currentFrameId, 'b');
  assert.equal(res1.nextState.scrollOffsetY, 640, 'preserves scrollOffsetY when checked');
  assert.equal(res1.animation?.fromScrollY, 640);
  assert.equal(res1.animation?.toScrollY, 640);

  // Back restores prior screen scroll position as well.
  const scrolledB = { ...res1.nextState, scrollOffsetY: 920 };
  const backRes = goBackPrototypePlayer(scrolledB);
  assert.equal(backRes.nextState.currentFrameId, 'a');
  assert.equal(backRes.nextState.scrollOffsetY, 640);
  assert.equal(backRes.animation?.fromScrollY, 920);
  assert.equal(backRes.animation?.toScrollY, 640);
});

// ------------------------------------------------------------------ 2.3 Live Overlays, Triggers, Variables, Smart Animate

test('P2-12: Overlay Manual & Relative-to-Trigger placement + Backdrop Blur persistence', () => {
  const placementManual = resolveOverlayPlacement(
    {
      frameId: 'menu',
      position: 'manual',
      overlayOffset: { x: 120, y: 240 },
      closeOnOutsideClick: true,
      backdropOpacity: 0.2,
      backdropBlur: 12,
      transition: { type: 'dissolve', durationMs: 200, easing: 'ease-out' },
    },
    1200,
    800,
    240,
    180,
  );
  assert.deepEqual(placementManual, { left: 120, top: 240 });

  const placementBelow = resolveOverlayPlacement(
    {
      frameId: 'dropdown',
      position: 'relative-below',
      overlayOffset: { x: 4, y: 0 },
      triggerRect: { x: 100, y: 60, width: 120, height: 40 },
      closeOnOutsideClick: true,
      backdropOpacity: 0,
      transition: { type: 'dissolve', durationMs: 150, easing: 'ease-out' },
    },
    1200,
    800,
    200,
    150,
  );
  // x = 100 + 4 = 104, y = 60 + 40 + 8 (gap) = 108
  assert.deepEqual(placementBelow, { left: 104, top: 108 });
});

test('P2-13: On Drag (direction + threshold) & On Scroll Threshold triggers', () => {
  const root = createFrame({ id: 'root', name: 'Root', parent: null, children: ['screen'] });
  const card = createRect({
    id: 'card',
    name: 'Swipe Card',
    parent: 'screen',
    position: { x: 50, y: 100 },
    size: { width: 300, height: 200 },
    interactions: [
      createPrototypeInteraction({
        id: 'drag-left',
        trigger: 'drag',
        dragDirection: 'left',
        dragThresholdPx: 60,
        action: 'navigate',
        targetId: 'screen',
      }),
    ],
  });
  const screen = createFrame({
    id: 'screen',
    name: 'Feed',
    parent: 'root',
    isArtboard: true,
    size: { width: 400, height: 1600 },
    children: ['card'],
    interactions: [
      createPrototypeInteraction({
        id: 'scroll-sticky-nav',
        trigger: 'scroll-threshold',
        scrollThresholdPx: 120,
        scrollDirection: 'down',
        action: 'set-variable',
        variableId: 'v1',
        variableOp: 'set',
        variableValue: true,
      }),
    ],
  });
  const nodes = buildNodesMap([root, screen, card]);

  // Drag too short -> null; wrong direction -> null; left >= 60px -> matches!
  assert.equal(resolveDragTriggerMatch(nodes, 'screen', { x: 120, y: 150 }, { x: -30, y: 0 }), null);
  assert.equal(resolveDragTriggerMatch(nodes, 'screen', { x: 120, y: 150 }, { x: 80, y: 0 }), null);
  const matchedDrag = resolveDragTriggerMatch(nodes, 'screen', { x: 120, y: 150 }, { x: -85, y: 10 });
  assert.ok(matchedDrag !== null);
  assert.equal(matchedDrag.interactions[0]?.id, 'drag-left');

  // Scroll threshold crossing 120 going down fires once; scrolling up does not fire 'down' trigger.
  assert.equal(collectScrollThresholdMatches(nodes, 'screen', 0, 100).length, 0);
  assert.equal(collectScrollThresholdMatches(nodes, 'screen', 100, 140).length, 1);
  assert.equal(collectScrollThresholdMatches(nodes, 'screen', 140, 200).length, 0);
  assert.equal(collectScrollThresholdMatches(nodes, 'screen', 140, 80).length, 0);
});

test('P2-14: Prototype <-> Variables (Set Variable + Conditional If / Else) with ephemeral runtime overrides', () => {
  const store = new DocumentStore();
  const countVar = store.createVariable({ name: 'cartCount', type: 'number', value: 0 });
  const darkVar = store.createVariable({ name: 'isDark', type: 'boolean', value: false });
  const artA = createFrame({
    name: 'Shop',
    parent: store.document.rootId,
    isArtboard: true,
    size: { width: 1200, height: 800 },
  });
  const artCheckout = createFrame({
    name: 'Checkout',
    parent: store.document.rootId,
    isArtboard: true,
    size: { width: 1200, height: 800 },
  });
  store.add(artA, store.document.rootId);
  store.add(artCheckout, store.document.rootId);

  const addAction = createPrototypeInteraction({
    trigger: 'click',
    action: 'set-variable',
    variableId: countVar.id,
    variableOp: 'add',
    variableValue: 2,
  });
  const toggleAction = createPrototypeInteraction({
    trigger: 'click',
    action: 'set-variable',
    variableId: darkVar.id,
    variableOp: 'toggle',
  });
  const condAction = createPrototypeInteraction({
    trigger: 'click',
    action: 'conditional',
    conditionVariableId: countVar.id,
    conditionOp: 'gte',
    conditionValue: 2,
    thenAction: { action: 'navigate', targetId: artCheckout.id },
    elseAction: { action: 'set-variable', variableId: countVar.id, variableOp: 'set', variableValue: 99 },
  });

  const start = createPrototypePlayerState(artA.id);
  const res = stepPrototypePlayerBatch(
    start,
    [addAction, toggleAction, condAction],
    store.nodes,
    undefined,
    { variables: store.variables },
  );

  assert.equal(res.changed, true);
  assert.equal(res.nextState.variableOverrides[countVar.id], 2);
  assert.equal(res.nextState.variableOverrides[darkVar.id], true);
  assert.equal(res.nextState.currentFrameId, artCheckout.id, 'Conditional navigated via Then branch');

  // Original document design variables remain untouched (ephemeral runtime overrides!).
  assert.equal(store.variables[countVar.id]?.value, 0);
  const merged = resolveRuntimeVariables(store.variables, res.nextState.variableOverrides);
  assert.equal(merged[countVar.id]?.value, 2);
  assert.equal(evaluateVariableCondition(merged, countVar.id, 'eq', 2), true);

  const sub = applyVariableOperation(store.variables, res.nextState.variableOverrides, countVar.id, 'subtract', 1);
  assert.equal(sub.nextOverrides[countVar.id], 1);
});

test('P2-15: Smart Animate uses hierarchical path matching (prevents duplicate Title collision) & interpolates backgroundBlur', () => {
  const root = createFrame({ id: 'root', name: 'Root', parent: null, children: ['f1', 'f2'] });

  const f1c1Title = createText({ id: 'f1c1t', name: 'Title', parent: 'f1c1', text: 'One', position: { x: 10, y: 10 }, size: { width: 100, height: 24 } });
  const f1c2Title = createText({ id: 'f1c2t', name: 'Title', parent: 'f1c2', text: 'Two', position: { x: 10, y: 10 }, size: { width: 100, height: 24 } });
  const f1c1 = createFrame({
    id: 'f1c1',
    name: 'Card 1',
    parent: 'f1',
    position: { x: 0, y: 0 },
    size: { width: 200, height: 100 },
    effects: { backgroundBlur: { radius: 4, visible: true, brightness: 100, opacity: 100, saturation: 100 } },
    children: ['f1c1t'],
  });
  const f1c2 = createFrame({ id: 'f1c2', name: 'Card 2', parent: 'f1', position: { x: 0, y: 120 }, size: { width: 200, height: 100 }, children: ['f1c2t'] });
  const f1 = createFrame({ id: 'f1', name: 'From', parent: 'root', isArtboard: true, size: { width: 400, height: 400 }, children: ['f1c1', 'f1c2'] });

  const f2c1Title = createText({ id: 'f2c1t', name: 'Title', parent: 'f2c1', text: 'One', position: { x: 50, y: 10 }, size: { width: 100, height: 24 } });
  const f2c2Title = createText({ id: 'f2c2t', name: 'Title', parent: 'f2c2', text: 'Two', position: { x: 90, y: 10 }, size: { width: 100, height: 24 } });
  const f2c1 = createFrame({
    id: 'f2c1',
    name: 'Card 1',
    parent: 'f2',
    position: { x: 0, y: 0 },
    size: { width: 200, height: 100 },
    effects: { backgroundBlur: { radius: 24, visible: true, brightness: 120, opacity: 80, saturation: 140 } },
    children: ['f2c1t'],
  });
  const f2c2 = createFrame({ id: 'f2c2', name: 'Card 2', parent: 'f2', position: { x: 0, y: 120 }, size: { width: 200, height: 100 }, children: ['f2c2t'] });
  const f2 = createFrame({ id: 'f2', name: 'To', parent: 'root', isArtboard: true, size: { width: 400, height: 400 }, children: ['f2c1', 'f2c2'] });

  const nodes = buildNodesMap([root, f1, f1c1, f1c2, f1c1Title, f1c2Title, f2, f2c1, f2c2, f2c1Title, f2c2Title]);
  const mid = computeSmartAnimateFrame(nodes, 'f1', 'f2', 0.5);
  assert.ok(mid !== null);

  // Each Card's Title interpolated with its OWN matching Card's Title (Card 1: 10->50 = 30, Card 2: 10->90 = 50)!
  assert.equal(mid.nodes['f2c1t']?.position.x, 30);
  assert.equal(mid.nodes['f2c2t']?.position.x, 50);

  // Card 1 backgroundBlur smoothly interpolated from radius 4 -> 24 = 14!
  const midCard1 = mid.nodes['f2c1'];
  assert.ok(midCard1?.effects?.backgroundBlur !== undefined);
  assert.equal(midCard1.effects.backgroundBlur.radius, 14);
  assert.equal(midCard1.effects.backgroundBlur.brightness, 110);
});

test('Persistence round-trip validates all Phase 2 interaction, node, and document fields', () => {
  const store = new DocumentStore();
  const v = store.createVariable({ name: 'openCount', type: 'number', value: 1 });
  const art = createFrame({
    name: 'Landing',
    parent: store.document.rootId,
    isArtboard: true,
    size: { width: 1440, height: 2800 },
    viewportHeight: 900,
  });
  store.add(art, store.document.rootId);
  const nav = createRect({
    parent: art.id,
    name: 'Sticky Nav',
    position: { x: 0, y: 100 },
    size: { width: 1440, height: 64 },
  });
  store.add(nav, art.id);
  store.update(nav.id, { scrollBehavior: 'sticky', stickyOffset: 16 });
  store.addInteraction(nav.id, {
    trigger: 'drag',
    dragDirection: 'left',
    dragThresholdPx: 50,
    action: 'open-overlay',
    targetId: art.id,
    overlayPosition: 'relative-below',
    overlayOffset: { x: 8, y: 12 },
    backdropBlur: 14,
  });
  store.addInteraction(art.id, {
    trigger: 'scroll-threshold',
    scrollThresholdPx: 200,
    scrollDirection: 'both',
    action: 'conditional',
    conditionVariableId: v.id,
    conditionOp: 'gte',
    conditionValue: 1,
    thenAction: {
      action: 'set-variable',
      variableId: v.id,
      variableOp: 'add',
      variableValue: 1,
    },
    elseAction: {
      action: 'navigate',
      targetId: art.id,
      preserveScrollPosition: true,
    },
  });
  store.setPrototypeSettings({
    device: 'custom',
    customWidth: 1600,
    customHeight: 950,
    scaleMode: 'fit-width',
    backgroundColor: 'charcoal',
  });

  const json = saveDocument(store.document);
  const loaded = loadDocument(json);

  assert.equal((loaded.nodes[art.id] as FrameNode).viewportHeight, 900);
  assert.equal(loaded.nodes[nav.id]?.scrollBehavior, 'sticky');
  assert.equal(loaded.nodes[nav.id]?.stickyOffset, 16);
  assert.equal(loaded.nodes[nav.id]?.interactions?.[0]?.dragDirection, 'left');
  assert.equal(loaded.nodes[nav.id]?.interactions?.[0]?.backdropBlur, 14);
  assert.deepEqual(loaded.nodes[nav.id]?.interactions?.[0]?.overlayOffset, { x: 8, y: 12 });
  assert.equal(loaded.nodes[art.id]?.interactions?.[0]?.trigger, 'scroll-threshold');
  assert.equal(loaded.nodes[art.id]?.interactions?.[0]?.thenAction?.action, 'set-variable');
  assert.equal(loaded.nodes[art.id]?.interactions?.[0]?.elseAction?.preserveScrollPosition, true);
  assert.equal(loaded.prototypeSettings?.customWidth, 1600);
  assert.equal(loaded.prototypeSettings?.customHeight, 950);
});

// ------------------------------------------------------------------ Phase 1 Present & Geometry Tests

test('Phase 1: resolveInitialPrototypeScaleMode picks Fit for single-screen artboards and Fit W for tall/scrollable artboards', () => {
  const root = createFrame({ id: 'root', name: 'Root', parent: null, children: ['desk', 'gallery', 'landing', 'scrollArt'] });
  const desk = createFrame({
    id: 'desk',
    name: 'Desktop',
    parent: 'root',
    isArtboard: true,
    size: { width: 1440, height: 1024 },
  });
  const gallery = createFrame({
    id: 'gallery',
    name: 'Wide Gallery',
    parent: 'root',
    isArtboard: true,
    size: { width: 3200, height: 1800 },
  });
  const landing = createFrame({
    id: 'landing',
    name: 'Landing Page',
    parent: 'root',
    isArtboard: true,
    size: { width: 1440, height: 3200 },
  });
  const scrollArt = createFrame({
    id: 'scrollArt',
    name: 'Explicit Scroll',
    parent: 'root',
    isArtboard: true,
    size: { width: 1440, height: 1024 },
    overflowScroll: 'vertical',
  });
  const nodes = buildNodesMap([root, desk, gallery, landing, scrollArt]);

  assert.equal(resolveInitialPrototypeScaleMode(nodes, 'desk', undefined), 'fit');
  assert.equal(resolveInitialPrototypeScaleMode(nodes, 'gallery', undefined), 'fit');
  assert.equal(resolveInitialPrototypeScaleMode(nodes, 'landing', undefined), 'fit-width');
  assert.equal(resolveInitialPrototypeScaleMode(nodes, 'scrollArt', undefined), 'fit-width');
  // Explicit saved user setting always wins
  assert.equal(
    resolveInitialPrototypeScaleMode(nodes, 'desk', { scaleMode: 'actual' }),
    'actual',
  );
});

test('Phase 1: Single-screen Desktop in Fit mode has zero spurious scrollbars, and Fit W + Phone never upscales above 1x', () => {
  const root = createFrame({ id: 'root', name: 'Root', parent: null, children: ['desk'] });
  const desk = createFrame({
    id: 'desk',
    name: 'Desktop',
    parent: 'root',
    isArtboard: true,
    size: { width: 1440, height: 1024 },
  });
  const nodes = buildNodesMap([root, desk]);

  const fitVp = resolveEffectiveViewport(
    nodes,
    'desk',
    normalizePrototypeSettings({ device: 'none', scaleMode: 'fit' }),
    { width: 1440, height: 840 },
  );
  assert.equal(fitVp.maxScrollX, 0, 'no phantom horizontal scrollbar in Fit mode');
  assert.equal(fitVp.maxScrollY, 0, 'no phantom vertical scrollbar in Fit mode');

  const phoneFitW = resolveEffectiveViewport(
    nodes,
    'desk',
    normalizePrototypeSettings({ device: 'iphone-15', scaleMode: 'fit-width' }),
    { width: 1440, height: 840 },
  );
  assert.ok(
    phoneFitW.displayScale <= 1,
    `Fit W + iPhone 15 Pro must not upscale above 1.0x (got ${phoneFitW.displayScale})`,
  );

  const androidFitW = resolveEffectiveViewport(
    nodes,
    'desk',
    normalizePrototypeSettings({ device: 'android', scaleMode: 'fit-width' }),
    { width: 1440, height: 840 },
  );
  assert.ok(
    androidFitW.displayScale <= 1,
    `Fit W + Android must not upscale above 1.0x (got ${androidFitW.displayScale})`,
  );
});

test('Phase 1: pointHitsNode, resolveMotionHitTarget, and hotspots honor rotated OBB, ellipse, and rounded corners', () => {
  const store = new DocumentStore();
  const art = createFrame({
    id: 'art',
    name: 'Artboard',
    parent: store.rootId,
    isArtboard: true,
    size: { width: 800, height: 600 },
  });
  store.add(art, store.rootId);
  // 200x60 rect rotated 45deg around its center (200, 200) -> empty AABB corners should MISS
  const rotRect = createRect({
    id: 'rot',
    name: 'Rotated Bar',
    parent: art.id,
    position: { x: 100, y: 170 },
    size: { width: 200, height: 60 },
    rotation: 45,
    cornerRadius: 20,
  });
  const circle = createEllipse({
    id: 'circ',
    name: 'Circle',
    parent: art.id,
    position: { x: 400, y: 100 },
    size: { width: 100, height: 100 },
  });
  store.add(rotRect, art.id);
  store.add(circle, art.id);

  store.addInteraction(rotRect.id, {
    trigger: 'click',
    action: 'navigate',
    targetId: art.id,
  });
  store.upsertMotionChannelKeyframe(rotRect.id, {
    targetNodeId: rotRect.id,
    channel: 'x',
    timeMs: 0,
    value: 100,
  });
  store.upsertMotionChannelKeyframe(rotRect.id, {
    targetNodeId: rotRect.id,
    channel: 'x',
    timeMs: 300,
    value: 150,
  });
  store.upsertMotionChannelKeyframe(circle.id, {
    targetNodeId: circle.id,
    channel: 'x',
    timeMs: 0,
    value: 400,
  });
  store.upsertMotionChannelKeyframe(circle.id, {
    targetNodeId: circle.id,
    channel: 'x',
    timeMs: 300,
    value: 460,
  });

  const nodes = store.nodes;

  // Center of rotated rect (200, 200) MUST hit
  assert.equal(pointHitsNode(nodes, 'rot', { x: 200, y: 200 }), true);
  assert.equal(resolveMotionHitTarget(nodes, 'art', { x: 200, y: 200 }, 'click')?.nodeId, 'rot');
  // Empty corner of 45deg rotated rect's AABB (125, 275) MUST miss!
  assert.equal(pointHitsNode(nodes, 'rot', { x: 125, y: 275 }), false);
  assert.equal(resolveMotionHitTarget(nodes, 'art', { x: 125, y: 275 }, 'click'), null);

  // Center of circle (450, 150) MUST hit; corner of circle's bounding square (405, 105) MUST miss!
  assert.equal(pointHitsNode(nodes, 'circ', { x: 450, y: 150 }), true);
  assert.equal(resolveMotionHitTarget(nodes, 'art', { x: 450, y: 150 }, 'click')?.nodeId, 'circ');
  assert.equal(pointHitsNode(nodes, 'circ', { x: 405, y: 105 }), false);
  assert.equal(resolveMotionHitTarget(nodes, 'art', { x: 405, y: 105 }, 'click'), null);

  // Hotspots expose exact shape & transform metadata for rotated OBB / ellipse drawing
  const protoSpots = collectFrameHotspots(nodes, 'art');
  assert.equal(protoSpots.length, 1);
  assert.equal(protoSpots[0]?.shape, 'rounded');
  assert.ok(protoSpots[0]?.frameMatrix !== undefined);
  assert.ok(protoSpots[0]?.cornerRadii !== undefined);

  const motionSpots = collectMotionHotspots(nodes, 'art');
  const circSpot = motionSpots.find((s) => s.nodeId === 'circ');
  assert.equal(circSpot?.shape, 'ellipse');
  assert.equal(circSpot?.kind, 'motion');
  assert.equal(circSpot?.motionOwnerId, 'circ');
});

test('v69.8: Standard mobile artboards default to Fit and overflowing clipped Auto Layout artboards remain scrollable & hittable', () => {
  const root = createFrame({ id: 'root', name: 'Root', parent: null, children: ['phone1080', 'iphone390', 'landing'] });
  const navBtn = createFrame({
    id: 'energy-nav-btn',
    name: 'EnergyNavBtn',
    parent: 'phone1080',
    position: { x: 48, y: 1920 },
    size: { width: 984, height: 110 },
  });
  const phone1080 = createFrame({
    id: 'phone1080',
    name: 'HomeHub',
    parent: 'root',
    isArtboard: true,
    layoutMode: 'vertical',
    clipsContent: true,
    size: { width: 1080, height: 1920 },
    children: ['energy-nav-btn'],
  });
  const iphone390 = createFrame({
    id: 'iphone390',
    name: 'iPhone',
    parent: 'root',
    isArtboard: true,
    size: { width: 390, height: 844 },
  });
  const landing = createFrame({
    id: 'landing',
    name: 'Long Landing',
    parent: 'root',
    isArtboard: true,
    size: { width: 1440, height: 3200 },
  });
  const nodes = buildNodesMap([root, phone1080, navBtn, iphone390, landing]);

  assert.equal(resolveInitialPrototypeScaleMode(nodes, 'phone1080', undefined), 'fit');
  assert.equal(resolveInitialPrototypeScaleMode(nodes, 'iphone390', undefined), 'fit');
  assert.equal(resolveInitialPrototypeScaleMode(nodes, 'landing', undefined), 'fit-width');

  // Auto Layout artboard with default clipsContent: true still exposes overflowing EnergyNavBtn!
  const content = computeFrameContentSize(nodes, 'phone1080');
  assert.equal(content.height, 2030);

  // Scrolled view unclips the overflowing root artboard so EnergyNavBtn at y=1950 is visible & hittable.
  const scrolled = buildScrolledFrameNodes(nodes, 'phone1080', 110, 0);
  assert.equal((scrolled['phone1080'] as FrameNode).clipsContent, false);
});
