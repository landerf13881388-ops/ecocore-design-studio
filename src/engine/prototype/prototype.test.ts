import { describe, expect, it } from 'vitest';
import {
  bezierEllipseContour,
  buildScrolledFrameNodes,
  collectFrameHotspots,
  collectKeyInteractions,
  collectPrototypeConnections,
  collectVariantInstanceAfterDelays,
  collectVariantInstanceHotspots,
  composeFrameWithVariantInstances,
  computeConnectionGeometry,
  computeSmartAnimateFrame,
  createEllipse,
  createFrame,
  createGroup,
  createPath,
  createPrototypePlayerState,
  createRect,
  createText,
  DocumentStore,
  evaluateEasing,
  goBackPrototypePlayer,
  hitTestPrototypeConnection,
  hitTestPrototypeHandle,
  hitTestPrototypeWireEndpoint,
  interpolatePathContours,
  listPrototypeFrames,
  listVariantSets,
  listVariantStates,
  loadDocument,
  owningVariantSet,
  prototypeHandleWorldPosition,
  resampleContourToCount,
  resolveInteractiveHotspot,
  resolveInteractiveHotspotMatches,
  resolvePrototypeFlows,
  resolveVariantInstanceHotspotMatches,
  restartPrototypePlayer,
  saveDocument,
  stepPrototypePlayer,
  stepPrototypePlayerBatch,
} from '../index';

function buildTwoScreenStore() {
  const store = new DocumentStore();
  const home = store.add(
    createFrame({
      name: 'Home',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 390, height: 844 },
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
    }),
    store.rootId,
  );
  const details = store.add(
    createFrame({
      name: 'Details',
      isArtboard: true,
      position: { x: 520, y: 0 },
      size: { width: 390, height: 844 },
      fills: [{ type: 'solid', color: '#F8FAFC', opacity: 1 }],
    }),
    store.rootId,
  );
  const modal = store.add(
    createFrame({
      name: 'Confirm Modal',
      isArtboard: true,
      position: { x: 1040, y: 120 },
      size: { width: 300, height: 220 },
      fills: [{ type: 'solid', color: '#111827', opacity: 1 }],
    }),
    store.rootId,
  );
  const heroCardHome = store.add(
    createRect({
      name: 'Hero Card',
      position: { x: 24, y: 80 },
      size: { width: 342, height: 180 },
      cornerRadius: 12,
      fills: [{ type: 'solid', color: '#000000', opacity: 1 }],
    }),
    home.id,
  );
  const ctaBtn = store.add(
    createFrame({
      name: 'CTA Button',
      position: { x: 24, y: 300 },
      size: { width: 342, height: 52 },
      cornerRadius: 10,
      fills: [{ type: 'solid', color: '#2563EB', opacity: 1 }],
    }),
    home.id,
  );
  const ctaLabel = store.add(
    createText({
      name: 'CTA Label',
      text: 'Open Details',
      position: { x: 110, y: 16 },
      size: { width: 120, height: 20 },
    }),
    ctaBtn.id,
  );
  const heroCardDetails = store.add(
    createRect({
      name: 'Hero Card',
      position: { x: 0, y: 0 },
      size: { width: 390, height: 320 },
      cornerRadius: 0,
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
    }),
    details.id,
  );
  const openModalBtn = store.add(
    createRect({
      name: 'Open Modal Button',
      position: { x: 24, y: 400 },
      size: { width: 160, height: 44 },
      fills: [{ type: 'solid', color: '#7C3AED', opacity: 1 }],
    }),
    details.id,
  );
  const closeModalBtn = store.add(
    createRect({
      name: 'Close Modal',
      position: { x: 220, y: 16 },
      size: { width: 64, height: 32 },
      fills: [{ type: 'solid', color: '#EF4444', opacity: 1 }],
    }),
    modal.id,
  );
  return {
    store,
    home,
    details,
    modal,
    heroCardHome,
    heroCardDetails,
    ctaBtn,
    ctaLabel,
    openModalBtn,
    closeModalBtn,
  };
}

describe('Prototype Mode Engine (v55 / v55.1 Pro)', () => {
  it('supports undoable flow and interaction CRUD plus dangling-target cleanup on delete', () => {
    const { store, home, details, ctaBtn } = buildTwoScreenStore();

    const flow = store.addFlow(home.id, 'Onboarding');
    expect(store.getFlow(flow.id)?.name).toBe('Onboarding');
    expect(store.getFlowForFrame(home.id)?.id).toBe(flow.id);

    const interaction = store.addInteraction(ctaBtn.id, {
      trigger: 'click',
      action: 'navigate',
      targetId: details.id,
      transition: { type: 'smart-animate', durationMs: 350, easing: 'spring' },
    });
    expect(store.getNode(ctaBtn.id)?.interactions).toHaveLength(1);
    expect(store.getNode(ctaBtn.id)?.interactions?.[0]?.transition.type).toBe('smart-animate');

    // Update interaction
    store.updateInteraction(ctaBtn.id, interaction.id, {
      transition: { type: 'push', direction: 'left', durationMs: 280, easing: 'ease-out' },
    });
    expect(store.getNode(ctaBtn.id)?.interactions?.[0]?.transition.type).toBe('push');
    expect(store.getNode(ctaBtn.id)?.interactions?.[0]?.transition.direction).toBe('left');

    // Undo restores previous transition
    expect(store.undo()).toBe(true);
    expect(store.getNode(ctaBtn.id)?.interactions?.[0]?.transition.type).toBe('smart-animate');
    expect(store.redo()).toBe(true);
    expect(store.getNode(ctaBtn.id)?.interactions?.[0]?.transition.type).toBe('push');

    // Deleting target artboard prunes dangling interactions atomically — and Undo restores both!
    store.remove(details.id);
    expect(store.getNode(details.id)).toBeUndefined();
    expect(store.getNode(ctaBtn.id)?.interactions).toBeUndefined();

    expect(store.undo()).toBe(true);
    expect(store.getNode(details.id)).toBeDefined();
    expect(store.getNode(ctaBtn.id)?.interactions).toHaveLength(1);

    // Deleting flow start artboard prunes the flow — and Undo restores it!
    store.remove(home.id);
    expect(Object.keys(store.flows)).toHaveLength(0);
    expect(store.undo()).toBe(true);
    expect(store.getFlow(flow.id)?.startFrameId).toBe(home.id);
  });

  it('persists flows, interactions, keyTrigger, prototypeFixed, and overflowScroll across round-trips', () => {
    const { store, home, details, modal, ctaBtn, openModalBtn } = buildTwoScreenStore();
    store.addFlow(home.id, 'Main Flow');
    store.update(home.id, { overflowScroll: 'vertical' }, 'Set vertical scroll');
    store.update(ctaBtn.id, { prototypeFixed: true }, 'Pin CTA');
    store.addInteraction(ctaBtn.id, {
      trigger: 'key-down',
      keyTrigger: 'Space',
      action: 'navigate',
      targetId: details.id,
      transition: { type: 'smart-animate', durationMs: 400, easing: 'ease-in-out' },
    });
    store.addInteraction(openModalBtn.id, {
      trigger: 'click',
      action: 'open-overlay',
      targetId: modal.id,
      overlayPosition: 'bottom-center',
      closeOnOutsideClick: true,
      backdropOpacity: 0.45,
      transition: { type: 'move-in', direction: 'top', durationMs: 250, easing: 'ease-out' },
    });

    const json = saveDocument(store.document);
    const loaded = loadDocument(json);

    expect(Object.values(loaded.flows ?? {})).toHaveLength(1);
    expect(Object.values(loaded.flows ?? {})[0]?.name).toBe('Main Flow');
    const loadedHome = loaded.nodes[home.id];
    expect(loadedHome?.type === 'frame' ? loadedHome.overflowScroll : undefined).toBe('vertical');
    const loadedCta = loaded.nodes[ctaBtn.id];
    expect(loadedCta?.prototypeFixed).toBe(true);
    expect(loadedCta?.interactions?.[0]?.trigger).toBe('key-down');
    expect(loadedCta?.interactions?.[0]?.keyTrigger).toBe('Space');
    expect(loadedCta?.interactions?.[0]?.action).toBe('navigate');
    expect(loadedCta?.interactions?.[0]?.transition.type).toBe('smart-animate');
    const loadedModalBtn = loaded.nodes[openModalBtn.id];
    expect(loadedModalBtn?.interactions?.[0]?.overlayPosition).toBe('bottom-center');
    expect(loadedModalBtn?.interactions?.[0]?.backdropOpacity).toBeCloseTo(0.45);
  });

  it('computes Bézier connection geometry and hit-tests noodles, wire endpoints, and connector ports', () => {
    const { store, home, details, ctaBtn } = buildTwoScreenStore();
    const interaction = store.addInteraction(ctaBtn.id, {
      trigger: 'click',
      action: 'navigate',
      targetId: details.id,
    });

    const frames = listPrototypeFrames(store.nodes, store.rootId);
    expect(frames.map((f) => f.id)).toContain(home.id);
    expect(frames.map((f) => f.id)).toContain(details.id);

    const connections = collectPrototypeConnections(store.nodes, store.rootId);
    expect(connections).toHaveLength(1);
    expect(connections[0]?.interactionId).toBe(interaction.id);

    const geom = computeConnectionGeometry(store.nodes, ctaBtn.id, details.id);
    expect(geom).not.toBeNull();
    expect(geom!.start.x).toBeCloseTo(24 + 342);
    expect(geom!.end.x).toBeCloseTo(520);

    // Hit test wire right at its midpoint
    const hitWire = hitTestPrototypeConnection(store.nodes, connections, geom!.midpoint, 10);
    expect(hitWire?.interactionId).toBe(interaction.id);
    // Miss far away
    expect(hitTestPrototypeConnection(store.nodes, connections, { x: -500, y: -500 }, 10)).toBeNull();

    // Hit test destination arrowhead endpoint for re-wiring/detaching
    const hitEnd = hitTestPrototypeWireEndpoint(
      store.nodes,
      connections,
      geom!.end,
      12,
      interaction.id,
    );
    expect(hitEnd?.interactionId).toBe(interaction.id);
    expect(
      hitTestPrototypeWireEndpoint(store.nodes, connections, { x: 0, y: 0 }, 12, interaction.id),
    ).toBeNull();

    // Hit test right-edge `+` connector port handle
    const port = prototypeHandleWorldPosition(store.nodes, ctaBtn.id)!;
    expect(hitTestPrototypeHandle(store.nodes, ctaBtn.id, port, 1)).toBe(true);
    expect(hitTestPrototypeHandle(store.nodes, ctaBtn.id, { x: port.x + 80, y: port.y }, 1)).toBe(
      false,
    );
  });

  it('runs interactive Player state machine with reverse-transition Back, multi-action batching, press & key triggers', () => {
    const { store, home, details, modal, ctaBtn, openModalBtn, closeModalBtn } =
      buildTwoScreenStore();
    const navInt = store.addInteraction(ctaBtn.id, {
      trigger: 'click',
      action: 'navigate',
      targetId: details.id,
      transition: { type: 'push', direction: 'left', durationMs: 320, easing: 'ease-out' },
    });
    const overlayInt = store.addInteraction(openModalBtn.id, {
      trigger: 'click',
      action: 'open-overlay',
      targetId: modal.id,
      overlayPosition: 'center',
      closeOnOutsideClick: true,
      backdropOpacity: 0.5,
    });
    // Multi-action on Close Modal button: close overlay AND open URL banner
    const closeInt = store.addInteraction(closeModalBtn.id, {
      trigger: 'click',
      action: 'close-overlay',
    });
    const urlInt = store.addInteraction(closeModalBtn.id, {
      trigger: 'click',
      action: 'open-url',
      url: 'https://example.com/done',
    });
    // Key press trigger on Home artboard
    store.addInteraction(home.id, {
      trigger: 'key-down',
      keyTrigger: 'Enter',
      action: 'navigate',
      targetId: details.id,
      transition: { type: 'dissolve', durationMs: 200, easing: 'linear' },
    });

    // Clicking on the child text label inside CTA Button bubbles up to the button's interaction!
    const hit = resolveInteractiveHotspot(store.nodes, home.id, { x: 150, y: 325 }, 'click');
    expect(hit?.nodeId).toBe(ctaBtn.id);
    expect(hit?.interaction.id).toBe(navInt.id);

    // Multi-action hotspot resolution returns BOTH actions on Close Modal button
    const closeBatch = resolveInteractiveHotspotMatches(
      store.nodes,
      modal.id,
      { x: 240, y: 28 },
      'click',
    );
    expect(closeBatch?.interactions.map((i) => i.id)).toEqual([closeInt.id, urlInt.id]);

    // Key press trigger matching
    const keyHits = collectKeyInteractions(store.nodes, home.id, 'Enter');
    expect(keyHits).toHaveLength(1);
    expect(keyHits[0]?.targetId).toBe(details.id);
    expect(collectKeyInteractions(store.nodes, home.id, 'x')).toHaveLength(0);

    // Hotspots list for Home includes CTA Button
    const hotspots = collectFrameHotspots(store.nodes, home.id);
    expect(hotspots.map((h) => h.nodeId)).toContain(ctaBtn.id);

    // Implicit flow fallback works even when no explicit flows were added
    const resolvedFlows = resolvePrototypeFlows(store.nodes, store.rootId, store.flows);
    expect(resolvedFlows[0]?.startFrameId).toBe(home.id);

    // Navigate Home -> Details with Push Left
    let state = createPrototypePlayerState(home.id, resolvedFlows[0]!.id);
    const step1 = stepPrototypePlayer(state, navInt, store.nodes);
    expect(step1.changed).toBe(true);
    expect(step1.nextState.currentFrameId).toBe(details.id);
    expect(step1.nextState.history).toHaveLength(1);
    expect(step1.nextState.history[0]?.frameId).toBe(home.id);
    expect(step1.nextState.history[0]?.transition.type).toBe('push');
    expect(step1.animation?.fromFrameId).toBe(home.id);
    expect(step1.animation?.toFrameId).toBe(details.id);
    expect(step1.animation?.reversed).toBe(false);
    state = step1.nextState;

    // Open overlay on Details
    const step2 = stepPrototypePlayer(state, overlayInt, store.nodes);
    expect(step2.nextState.overlays).toHaveLength(1);
    expect(step2.nextState.overlays[0]?.frameId).toBe(modal.id);
    state = step2.nextState;

    // Multi-action batch: closes overlay AND sets pendingUrl
    const step3 = stepPrototypePlayerBatch(state, closeBatch!.interactions, store.nodes);
    expect(step3.changed).toBe(true);
    expect(step3.nextState.overlays).toHaveLength(0);
    expect(step3.nextState.pendingUrl).toBe('https://example.com/done');
    state = step3.nextState;

    // Back replays exact forward transition (`push` `left`) in REVERSE (`reversed: true`)!
    const backStep = goBackPrototypePlayer(state);
    expect(backStep.changed).toBe(true);
    expect(backStep.nextState.currentFrameId).toBe(home.id);
    expect(backStep.nextState.history).toEqual([]);
    expect(backStep.animation?.transition.type).toBe('push');
    expect(backStep.animation?.transition.direction).toBe('left');
    expect(backStep.animation?.reversed).toBe(true);

    // Restart resets cleanly
    const restarted = restartPrototypePlayer(step1.nextState, home.id);
    expect(restarted.currentFrameId).toBe(home.id);
    expect(restarted.history).toEqual([]);
  });

  it('pins prototypeFixed layers on top when scrolling via buildScrolledFrameNodes', () => {
    const { store, home, ctaBtn, heroCardHome } = buildTwoScreenStore();
    store.update(ctaBtn.id, { prototypeFixed: true }, 'Pin CTA');

    const scrolled = buildScrolledFrameNodes(store.nodes, home.id, 240);
    // Fixed layer is counter-shifted by +240 so it stays pinned at its viewport Y
    expect(scrolled[ctaBtn.id]?.position.y).toBe(300 + 240);
    // Non-fixed layer stays at its authored coordinate
    expect(scrolled[heroCardHome.id]?.position.y).toBe(80);
    // Fixed layer is moved to the end of frame.children so it paints above scrolling content
    const children = scrolled[home.id]?.children ?? [];
    expect(children[children.length - 1]).toBe(ctaBtn.id);

    // collectFrameHotspots marks fixed hotspots so overlays render at viewport Y
    store.addInteraction(ctaBtn.id, { trigger: 'press', action: 'back' });
    const spots = collectFrameHotspots(store.nodes, home.id);
    const ctaSpot = spots.find((s) => s.nodeId === ctaBtn.id);
    expect(ctaSpot?.fixed).toBe(true);
  });

  it('interpolates matching-named layers AND deeply clones unmatched Groups fading out in Smart Animate', () => {
    const { store, home, details, heroCardDetails } = buildTwoScreenStore();
    // Add an unmatched Group containing a child rect inside Home so we verify deep fade-out cloning
    const badgeGroup = store.add(
      createGroup({ name: 'Old Promo Group', position: { x: 20, y: 20 } }),
      home.id,
    );
    const badgeChild = store.add(
      createRect({
        name: 'Promo Pill',
        position: { x: 0, y: 0 },
        size: { width: 90, height: 24 },
        fills: [{ type: 'solid', color: '#F59E0B', opacity: 1 }],
      }),
      badgeGroup.id,
    );

    expect(evaluateEasing('linear', 0.5)).toBeCloseTo(0.5);
    expect(evaluateEasing('ease-in', 0)).toBe(0);
    expect(evaluateEasing('ease-out', 1)).toBe(1);
    expect(evaluateEasing('ease-in-out', 0.5)).toBeCloseTo(0.5);
    expect(evaluateEasing('spring', 1)).toBe(1);

    const mid = computeSmartAnimateFrame(store.nodes, home.id, details.id, 0.5);
    expect(mid).not.toBeNull();
    const midCard = mid!.nodes[heroCardDetails.id]!;
    // Interpolated halfway between (24, 80, 342x180, r=12, #000000) and (0, 0, 390x320, r=0, #ffffff)
    expect(midCard.position.x).toBeCloseTo(12);
    expect(midCard.position.y).toBeCloseTo(40);
    expect(midCard.size.width).toBeCloseTo(366);
    expect(midCard.size.height).toBeCloseTo(250);
    expect(midCard.cornerRadius).toBeCloseTo(6);
    expect(midCard.fills[0]?.type === 'solid' ? midCard.fills[0].color : '').toBe('#808080');

    // Unmatched source Group was deeply cloned with remapped child ids and faded to 0.5 opacity
    const ghostGroup = mid!.nodes[`__sa_out_${badgeGroup.id}`];
    const ghostChild = mid!.nodes[`__sa_out_${badgeChild.id}`];
    expect(ghostGroup).toBeDefined();
    expect(ghostGroup?.opacity).toBeCloseTo(0.5);
    expect(ghostGroup?.children).toEqual([`__sa_out_${badgeChild.id}`]);
    expect(ghostChild?.parent).toBe(`__sa_out_${badgeGroup.id}`);
  });

  it('morphs Ellipse <-> Path water-droplet contours and resamples mismatched anchor counts via de Casteljau', () => {
    const store = new DocumentStore();
    const stateOff = store.add(
      createFrame({
        name: 'Off',
        isArtboard: true,
        position: { x: 0, y: 0 },
        size: { width: 100, height: 50 },
      }),
      store.rootId,
    );
    const stateDroplet = store.add(
      createFrame({
        name: 'Droplet',
        isArtboard: true,
        position: { x: 160, y: 0 },
        size: { width: 100, height: 50 },
      }),
      store.rootId,
    );

    // State 1 uses a plain Ellipse named "Knob"
    store.add(
      createEllipse({
        name: 'Knob',
        position: { x: 5, y: 5 },
        size: { width: 40, height: 40 },
        fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
      }),
      stateOff.id,
    );

    // State 2 uses a Node-Edited Bézier Path named "Knob" with a pulled right tip (idx 2 in bezierEllipseContour: Left, Top, Right, Bottom)
    const baseCircle = bezierEllipseContour({ size: { width: 40, height: 40 } });
    const dropletPoints = baseCircle.points.map((pt, idx) =>
      idx === 2 ? { ...pt, x: 58 } : pt,
    );
    const dropletKnob = store.add(
      createPath({
        name: 'Knob',
        position: { x: 25, y: 5 },
        size: { width: 58, height: 40 },
        contours: [{ points: dropletPoints, closed: true }],
        fills: [{ type: 'solid', color: '#E0F2FE', opacity: 1 }],
      }),
      stateDroplet.id,
    );

    // Morph halfway (t = 0.5): Ellipse converts to 4-anchor cubic Bézier and morphs smoothly into the droplet with zero twist!
    const mid = computeSmartAnimateFrame(store.nodes, stateOff.id, stateDroplet.id, 0.5);
    expect(mid).not.toBeNull();
    const morphed = mid!.nodes[dropletKnob.id];
    expect(morphed?.type).toBe('path');
    if (morphed?.type === 'path') {
      expect(morphed.contours[0]?.points).toHaveLength(4);
      // Right anchor (idx 2) interpolated halfway between 40 (circle) and 58 (droplet) => 49, with Left (0) & Top (20) un-twisted!
      expect(morphed.contours[0]?.points[0]?.x).toBeCloseTo(0, 1);
      expect(morphed.contours[0]?.points[1]?.x).toBeCloseTo(20, 1);
      expect(morphed.contours[0]?.points[2]?.x).toBeCloseTo(49, 1);
      // Path mirrors stay synchronized for the painter
      expect(morphed.points).toHaveLength(4);
      expect(morphed.closed).toBe(true);
    }

    // Mismatched anchor count resampling (3-point triangle -> 6-point contour via de Casteljau subdivision)
    const triangle = {
      closed: true,
      points: [
        { x: 0, y: 0 },
        { x: 40, y: 0 },
        { x: 20, y: 40 },
      ],
    };
    const resampled = resampleContourToCount(triangle, 6);
    expect(resampled.points).toHaveLength(6);
    const blended = interpolatePathContours([triangle], [baseCircle], 0.5);
    expect(blended[0]?.points).toHaveLength(4);
  });

  it('interpolates rich Smart Animate properties: cornerRadii, strokes, linear gradients, effects, and TextNode', () => {
    const store = new DocumentStore();
    const a = store.add(
      createFrame({ name: 'A', isArtboard: true, position: { x: 0, y: 0 }, size: { width: 200, height: 200 } }),
      store.rootId,
    );
    const b = store.add(
      createFrame({ name: 'B', isArtboard: true, position: { x: 260, y: 0 }, size: { width: 200, height: 200 } }),
      store.rootId,
    );

    store.add(
      createRect({
        name: 'Pill',
        position: { x: 10, y: 10 },
        size: { width: 80, height: 40 },
        cornerRadius: 8,
        cornerRadii: [4, 4, 4, 4],
        fills: [
          {
            type: 'gradient',
            opacity: 1,
            gradient: { type: 'linear', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } },
            stops: [
              { position: 0, color: '#000000', alpha: 1 },
              { position: 1, color: '#222222', alpha: 1 },
            ],
          },
        ],
        strokes: [{ color: '#000000', width: 2, align: 'inside' }],
        effects: {
          dropShadow: { color: '#000000', opacity: 0.2, x: 0, y: 2, blur: 4, visible: true },
          layerBlur: { radius: 2, visible: true },
        },
      }),
      a.id,
    );
    const pillB = store.add(
      createRect({
        name: 'Pill',
        position: { x: 10, y: 10 },
        size: { width: 80, height: 40 },
        cornerRadius: 20,
        cornerRadii: [20, 12, 20, 12],
        fills: [
          {
            type: 'gradient',
            opacity: 1,
            gradient: { type: 'linear', start: { x: 0, y: 1 }, end: { x: 1, y: 1 } },
            stops: [
              { position: 0, color: '#FFFFFF', alpha: 1 },
              { position: 1, color: '#FFFFFF', alpha: 1 },
            ],
          },
        ],
        strokes: [{ color: '#FFFFFF', width: 6, align: 'inside' }],
        effects: {
          dropShadow: { color: '#FFFFFF', opacity: 0.8, x: 4, y: 10, blur: 16, visible: true },
          layerBlur: { radius: 10, visible: true },
        },
      }),
      b.id,
    );

    store.add(
      createText({ name: 'Label', text: 'Off', color: '#000000', fontSize: 12, position: { x: 10, y: 80 } }),
      a.id,
    );
    const labelB = store.add(
      createText({ name: 'Label', text: 'On', color: '#FFFFFF', fontSize: 20, position: { x: 10, y: 80 } }),
      b.id,
    );

    const mid = computeSmartAnimateFrame(store.nodes, a.id, b.id, 0.5);
    expect(mid).not.toBeNull();
    const midPill = mid!.nodes[pillB.id]!;
    expect(midPill.cornerRadii).toEqual([12, 8, 12, 8]);
    expect(midPill.strokes[0]?.width).toBeCloseTo(4);
    expect(midPill.strokes[0]?.color).toBe('#808080');
    expect(midPill.fills[0]?.type).toBe('gradient');
    if (midPill.fills[0]?.type === 'gradient') {
      expect(midPill.fills[0].stops[0]?.color).toBe('#808080');
      if (midPill.fills[0].gradient.type === 'linear') {
        expect(midPill.fills[0].gradient.start.y).toBeCloseTo(0.5);
      }
    }
    expect(midPill.effects?.dropShadow?.y).toBeCloseTo(6);
    expect(midPill.effects?.dropShadow?.blur).toBeCloseTo(10);
    expect(midPill.effects?.dropShadow?.opacity).toBeCloseTo(0.5);
    expect(midPill.effects?.layerBlur?.radius).toBeCloseTo(6);

    const midLabel = mid!.nodes[labelB.id]!;
    expect(midLabel.type).toBe('text');
    if (midLabel.type === 'text') {
      expect(midLabel.fontSize).toBeCloseTo(16);
      expect(midLabel.color).toBe('#808080');
    }
  });

  it('supports Variant Set creation, Add State, Place Instance, Undo/Redo, persistence, and independent in-place Change to switches', () => {
    const store = new DocumentStore();
    const hostScreen = store.add(
      createFrame({
        name: 'Settings Screen',
        isArtboard: true,
        position: { x: 0, y: 0 },
        size: { width: 390, height: 844 },
        fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
      }),
      store.rootId,
    );
    const rawKnob = store.add(
      createEllipse({
        name: 'Knob',
        position: { x: 40, y: 40 },
        size: { width: 32, height: 32 },
        fills: [{ type: 'solid', color: '#94A3B8', opacity: 1 }],
      }),
      hostScreen.id,
    );

    // 1. Create Variant Set from raw shape (produces 2 initial states inside a purple Variant Set container)
    const created = store.createVariantSet([rawKnob.id], 'Liquid Switch');
    expect(created).not.toBeNull();
    const setId = created!.variantSetId;
    expect(listVariantSets(store.nodes, store.rootId)).toHaveLength(1);
    expect(listVariantStates(store.nodes, setId)).toHaveLength(2);
    // Variant Set itself is NOT treated as a top-level screen in listPrototypeFrames
    expect(listPrototypeFrames(store.nodes, store.rootId).map((f) => f.id)).toEqual([hostScreen.id]);

    // 2. Add a 3rd intermediate droplet state & verify owningVariantSet
    const state3Id = store.addVariantState(setId);
    expect(state3Id).not.toBeNull();
    const states = listVariantStates(store.nodes, setId);
    expect(states).toHaveLength(3);
    const [stateOff, stateDroplet, stateOn] = states as [typeof states[0], typeof states[0], typeof states[0]];
    expect(owningVariantSet(store.nodes, stateDroplet.id)).toEqual({
      variantSetId: setId,
      variantFrameId: stateDroplet.id,
    });

    // Wire 3-stage liquid switch: Off --(Click, Change to)--> Droplet --(After delay 0ms, Change to)--> On --(Click, Change to)--> Off
    store.addInteraction(stateOff.id, {
      trigger: 'click',
      action: 'change-to',
      targetId: stateDroplet.id,
      transition: { type: 'smart-animate', durationMs: 140, easing: 'ease-out' },
    });
    store.addInteraction(stateDroplet.id, {
      trigger: 'after-delay',
      delayMs: 0,
      action: 'change-to',
      targetId: stateOn.id,
      transition: { type: 'smart-animate', durationMs: 260, easing: 'spring' },
    });
    store.addInteraction(stateOn.id, {
      trigger: 'click',
      action: 'change-to',
      targetId: stateOff.id,
      transition: { type: 'smart-animate', durationMs: 220, easing: 'ease-in-out' },
    });

    // 3. Place TWO independent interactive instances inside Settings Screen
    const inst1Id = store.placeVariantInstance(setId, hostScreen.id, { x: 40, y: 100 });
    const inst2Id = store.placeVariantInstance(setId, hostScreen.id, { x: 40, y: 200 });
    expect(inst1Id).toBeTruthy();
    expect(inst2Id).toBeTruthy();

    // Persistence round-trip check
    const saved = saveDocument(store.document);
    const reloaded = loadDocument(saved);
    expect(listVariantSets(reloaded.nodes, reloaded.rootId)).toHaveLength(1);
    const reloadedInst = reloaded.nodes[inst1Id];
    expect(reloadedInst?.type === 'frame' ? reloadedInst.variantSetId : undefined).toBe(setId);
    expect(reloadedInst?.type === 'frame' ? reloadedInst.activeVariantId : undefined).toBe(stateOff.id);

    // 4. Hit-test & execute Click on Instance #1 ONLY
    let player = createPrototypePlayerState(hostScreen.id);
    const hotspots = collectVariantInstanceHotspots(store.nodes, hostScreen.id, player.variantStates);
    expect(hotspots).toHaveLength(2);

    const hit1 = resolveVariantInstanceHotspotMatches(
      store.nodes,
      hostScreen.id,
      { x: 56, y: 116 },
      'click',
      player.variantStates,
    );
    expect(hit1?.instanceId).toBe(inst1Id);

    const step1 = stepPrototypePlayerBatch(player, hit1!.interactions, store.nodes, hit1!.instanceId);
    expect(step1.changed).toBe(true);
    // Host screen did NOT navigate away!
    expect(step1.nextState.currentFrameId).toBe(hostScreen.id);
    expect(step1.nextState.variantStates[inst1Id]).toBe(stateDroplet.id);
    // Instance #2 remains untouched!
    expect(step1.nextState.variantStates[inst2Id]).toBeUndefined();
    expect(step1.variantAnimation).toMatchObject({
      kind: 'variant',
      instanceId: inst1Id,
      fromVariantId: stateOff.id,
      toVariantId: stateDroplet.id,
    });
    player = step1.nextState;

    // 5. Mid-transition composition grafts morphed frame onto Instance #1 while Instance #2 stays Off
    const activeAnimMap = new Map([
      [
        inst1Id,
        { fromVariantId: stateOff.id, toVariantId: stateDroplet.id, easedT: 0.5 },
      ],
    ]);
    const composedMid = composeFrameWithVariantInstances(
      store.nodes,
      hostScreen.id,
      player.variantStates,
      activeAnimMap,
    );
    expect(composedMid[inst1Id]?.children.length).toBeGreaterThan(0);

    // 6. Chained After delay (0ms) fires ONLY for Instance #1 (now in Droplet state) -> transitions to On!
    const delays = collectVariantInstanceAfterDelays(store.nodes, hostScreen.id, player.variantStates);
    expect(delays).toHaveLength(1);
    expect(delays[0]?.instanceId).toBe(inst1Id);
    const step2 = stepPrototypePlayerBatch(player, delays[0]!.interactions, store.nodes, inst1Id);
    expect(step2.changed).toBe(true);
    expect(step2.nextState.variantStates[inst1Id]).toBe(stateOn.id);
    expect(step2.nextState.variantStates[inst2Id]).toBeUndefined();

    // Undo / Redo cleanly reverses & restores instance placement
    expect(store.undo()).toBe(true);
    expect(store.redo()).toBe(true);
  });
});
