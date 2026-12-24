import assert from 'node:assert/strict';
import test from 'node:test';
import {
  auditEcoFlowGraph,
  autoLayoutEcoFlowGraph,
  composeSceneWithEcoFlow,
  createEcoFlowRuntimeState,
  createFrame,
  createText,
  dispatchEcoFlowLayerEventFromHits,
  DocumentStore,
  doEcoFlowRectsOverlap,
  evaluateSafeArithmeticExpression,
  findNonOverlappingNodePosition,
  findNonOverlappingNodeRectPosition,
  getEcoFlowNodeRect,
  getNodesInsideEcoFlowGroup,
  loadDocument,
  saveDocument,
  type EcoFlowNode,
} from '../index';
import { buildCompactLocalSystemPrompt } from '../agent/localLlm';
import { EcoBotOrchestrator } from '../agent/orchestrator';
import {
  buildEcoBotSystemPrompt,
  isImmediateBuildDelegationPrompt,
  MockEcoBotProvider,
} from '../agent/providers';
import { EcoBotStateStore } from '../agent/stateMachine';
import { createEcoBotToolRegistry, findRegisteredTool } from '../agent/tools';

test('findNonOverlappingNodeRectPosition places 15 nodes with zero AABB overlap', () => {
  const placed: EcoFlowNode[] = [];
  for (let i = 0; i < 15; i += 1) {
    const pos = findNonOverlappingNodeRectPosition(placed, 'layer-event', 80, 80);
    placed.push({
      id: `efnode_${i}`,
      kind: 'layer-event',
      x: pos.x,
      y: pos.y,
      config: { event: 'click' },
    });
  }

  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      assert.equal(
        doEcoFlowRectsOverlap(getEcoFlowNodeRect(placed[i]!), getEcoFlowNodeRect(placed[j]!)),
        false,
        `Nodes ${i} and ${j} should not overlap`,
      );
    }
  }

  // Also verify legacy findNonOverlappingNodePosition prevents piling
  const legacyPlaced: { x: number; y: number }[] = [];
  for (let i = 0; i < 12; i += 1) {
    const p = findNonOverlappingNodePosition(legacyPlaced, 80, 80);
    legacyPlaced.push(p);
  }
  for (let i = 0; i < legacyPlaced.length; i += 1) {
    for (let j = i + 1; j < legacyPlaced.length; j += 1) {
      const dx = Math.abs(legacyPlaced[i]!.x - legacyPlaced[j]!.x);
      const dy = Math.abs(legacyPlaced[i]!.y - legacyPlaced[j]!.y);
      assert.equal(dx < 230 && dy < 150, false, `Legacy positions ${i} and ${j} piled up`);
    }
  }
});

test('autoLayoutEcoFlowGraph tidies a piled 15-node graph left-to-right and auto-groups by role', () => {
  const store = new DocumentStore();
  // Intentionally pile 15 nodes at the same coordinate (80, 80)
  const triggers: string[] = [];
  const vars: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    triggers.push(store.addEcoFlowNode('layer-event', 80, 80, { event: 'click' }, `Btn ${i}`).id);
    vars.push(store.addEcoFlowNode('variable', 80, 80, { op: 'append', value: String(i) }, `Var ${i}`).id);
  }
  const setText = store.addEcoFlowNode('set-text', 80, 80, { text: '{value}' }, 'Display');
  const setStyle = store.addEcoFlowNode('set-style', 80, 80, { fillColor: '#7C3AED' }, 'Glow');
  const preview = store.addEcoFlowNode('live-preview', 80, 80, { width: 372, height: 300 }, 'Preview');

  for (let i = 0; i < 6; i += 1) {
    store.connectEcoFlow(triggers[i]!, 'trigger', vars[i]!, 'run');
    store.connectEcoFlow(vars[i]!, 'done', setText.id, 'run');
  }
  store.connectEcoFlow(setText.id, 'done', setStyle.id, 'run');

  const beforeAudit = auditEcoFlowGraph(store.ecoFlow);
  assert.equal(beforeAudit.hasOverlappingNodes, true);

  // 1. Topological auto-layout
  const topo = autoLayoutEcoFlowGraph(store.ecoFlow, { autoGroup: false });
  const topoAudit = auditEcoFlowGraph(topo);
  assert.equal(topoAudit.overlappingPairCount, 0, 'Topological layout must have 0 overlaps');

  const byId = new Map(topo.nodes.map((n) => [n.id, n]));
  assert.ok(
    byId.get(triggers[0]!)!.x < byId.get(vars[0]!)!.x,
    'Triggers should sit to the left of Logic variables',
  );
  assert.ok(
    byId.get(vars[0]!)!.x < byId.get(setText.id)!.x,
    'Logic variables should sit to the left of Set Text actions',
  );
  assert.ok(
    byId.get(setStyle.id)!.x < byId.get(preview.id)!.x,
    'Live Preview should sit on the far right',
  );

  // 2. Auto-group by functional role
  const grouped = store.arrangeEcoFlowGraph({ autoGroup: true });
  const groupedAudit = auditEcoFlowGraph(grouped);
  assert.equal(groupedAudit.overlappingPairCount, 0, 'Auto-grouped layout must have 0 overlaps');
  assert.equal(grouped.groups?.length, 4, 'Should create 4 role groups (Triggers, Logic, Actions, Preview)');

  const titles = (grouped.groups ?? []).map((g) => g.title);
  assert.deepEqual(titles, [
    'Triggers & Events',
    'Logic & State',
    'Actions & Visuals',
    'Live Preview',
  ]);
  for (const grp of grouped.groups ?? []) {
    const inside = getNodesInsideEcoFlowGroup(grouped.nodes, grp);
    assert.ok(inside.length > 0, `Group "${grp.title}" should contain its nodes`);
  }
});

test('EcoFlow groups move enclosed nodes together, ungroup safely, and survive serialization round-trip', () => {
  const store = new DocumentStore();
  const n1 = store.addEcoFlowNode('layer-event', 100, 100, { event: 'click' }, 'Click A');
  const n2 = store.addEcoFlowNode('set-text', 420, 100, { text: 'Hi' }, 'Text B');
  const grp = store.groupEcoFlowNodes([n1.id], 'Buttons', 'blue');
  assert.ok(grp !== null);

  // Move group + enclosed member by (+120, +60)
  const members = getNodesInsideEcoFlowGroup(store.ecoFlow.nodes, grp).map((n) => n.id);
  assert.deepEqual(members, [n1.id]);
  store.moveEcoFlowGroupWithNodes(grp.id, 120, 60, members);

  const movedN1 = store.ecoFlow.nodes.find((n) => n.id === n1.id)!;
  const untouchedN2 = store.ecoFlow.nodes.find((n) => n.id === n2.id)!;
  assert.equal(movedN1.x, 220);
  assert.equal(movedN1.y, 160);
  assert.equal(untouchedN2.x, 420);

  // Persistence round-trip preserves groups
  const rawJson = saveDocument(store.document);
  const restored = loadDocument(rawJson);
  assert.equal(restored.ecoFlow?.groups?.length, 1);
  assert.equal(restored.ecoFlow?.groups?.[0]?.title, 'Buttons');
  assert.equal(restored.ecoFlow?.groups?.[0]?.color, 'blue');

  // Ungroup removes ONLY the group frame, never the enclosed nodes
  store.removeEcoFlowGroup(grp.id);
  assert.equal(store.ecoFlow.groups?.length ?? 0, 0);
  assert.equal(store.ecoFlow.nodes.length, 2);
});

test('safe arithmetic evaluator and wired EcoFlow calculator compute real expressions end-to-end', () => {
  assert.equal(evaluateSafeArithmeticExpression('7 + 5 * 2'), 17);
  assert.equal(evaluateSafeArithmeticExpression('(7 + 5) × 2 ÷ 4'), 6);
  assert.equal(evaluateSafeArithmeticExpression('0.1 + 0.2'), 0.3);
  assert.equal(evaluateSafeArithmeticExpression('10 / 0'), null);
  assert.equal(evaluateSafeArithmeticExpression('alert(1)'), null);

  const store = new DocumentStore();
  const ab = createFrame({ name: 'Calculator', position: { x: 0, y: 0 }, size: { width: 320, height: 480 } });
  const display = createText({ name: 'Display', position: { x: 20, y: 20 }, size: { width: 280, height: 60 }, text: '0' });
  const btn7 = createFrame({ name: 'Btn 7', position: { x: 20, y: 100 }, size: { width: 60, height: 60 } });
  const btnPlus = createFrame({ name: 'Btn +', position: { x: 90, y: 100 }, size: { width: 60, height: 60 } });
  const btn5 = createFrame({ name: 'Btn 5', position: { x: 160, y: 100 }, size: { width: 60, height: 60 } });
  const btnMul = createFrame({ name: 'Btn *', position: { x: 230, y: 100 }, size: { width: 60, height: 60 } });
  const btn2 = createFrame({ name: 'Btn 2', position: { x: 20, y: 170 }, size: { width: 60, height: 60 } });
  const btnEq = createFrame({ name: 'Btn =', position: { x: 90, y: 170 }, size: { width: 60, height: 60 } });
  const btnBack = createFrame({ name: 'Btn Back', position: { x: 160, y: 170 }, size: { width: 60, height: 60 } });
  const btnClear = createFrame({ name: 'Btn C', position: { x: 230, y: 170 }, size: { width: 60, height: 60 } });

  store.add(ab, store.rootId);
  for (const child of [display, btn7, btnPlus, btn5, btnMul, btn2, btnEq, btnBack, btnClear]) {
    store.add(child, ab.id);
  }

  const calcVar = store.createVariable({ name: 'calcDisplay', type: 'string', value: '0' });
  const setDisplay = store.addEcoFlowNode('set-text', 760, 80, {
    targetNodeId: display.id,
    text: '{value}',
  });
  const reader = store.addEcoFlowNode('variable', 420, 80, {
    variableId: calcVar.id,
    op: 'read',
  });
  store.connectEcoFlow(reader.id, 'textValue', setDisplay.id, 'value');

  const wireButton = (layerId: string, op: string, value?: string) => {
    const ev = store.addEcoFlowNode('layer-event', 80, 80, { targetNodeId: layerId, event: 'click' });
    const v = store.addEcoFlowNode('variable', 420, 80, {
      variableId: calcVar.id,
      op,
      ...(value !== undefined ? { value } : {}),
    });
    store.connectEcoFlow(ev.id, 'trigger', v.id, 'run');
    store.connectEcoFlow(v.id, 'done', setDisplay.id, 'run');
  };

  wireButton(btn7.id, 'append', '7');
  wireButton(btnPlus.id, 'append', '+');
  wireButton(btn5.id, 'append', '5');
  wireButton(btnMul.id, 'append', '*');
  wireButton(btn2.id, 'append', '2');
  wireButton(btnEq.id, 'evaluate');
  wireButton(btnBack.id, 'backspace');
  wireButton(btnClear.id, 'clear', '0');

  // Verify via EcoFlow runtime: 7 + 5 * 2 = 17 -> backspace -> 1 -> clear -> 0
  const doc = store.document;
  let rt = createEcoFlowRuntimeState(doc, undefined, ab.id);
  const click = (id: typeof btn7.id, t: number) => {
    const r = dispatchEcoFlowLayerEventFromHits(doc, rt, 'click', [id], t);
    assert.equal(r.handled, true);
    rt = r.state;
  };
  click(btn7.id, 100);
  click(btnPlus.id, 200);
  click(btn5.id, 300);
  click(btnMul.id, 400);
  click(btn2.id, 500);
  assert.equal(
    (composeSceneWithEcoFlow(doc.nodes, rt, 550)[display.id] as { text?: string }).text,
    '7+5*2',
  );

  click(btnEq.id, 600);
  assert.equal(
    (composeSceneWithEcoFlow(doc.nodes, rt, 650)[display.id] as { text?: string }).text,
    '17',
  );

  click(btnBack.id, 700);
  assert.equal(
    (composeSceneWithEcoFlow(doc.nodes, rt, 750)[display.id] as { text?: string }).text,
    '1',
  );

  click(btnClear.id, 800);
  assert.equal(
    (composeSceneWithEcoFlow(doc.nodes, rt, 850)[display.id] as { text?: string }).text,
    '0',
  );

  // Also verify graph audit reports 0 unwired nodes!
  const audit = auditEcoFlowGraph(store.ecoFlow);
  assert.equal(audit.unwiredCount, 0);
});

test('EcoBot tools flag unwired EcoFlow graphs and arrange_ecoflow_graph removes all overlaps', async () => {
  const store = new DocumentStore();
  const ab = createFrame({ name: 'App', position: { x: 0, y: 0 }, size: { width: 320, height: 480 } });
  const btn = createFrame({ name: 'Btn 1', position: { x: 20, y: 20 }, size: { width: 80, height: 40 } });
  const txt = createText({ name: 'Out', position: { x: 20, y: 80 }, size: { width: 200, height: 40 }, text: '0' });
  store.add(ab, store.rootId);
  store.add(btn, ab.id);
  store.add(txt, ab.id);

  // Add unwired nodes directly at same spot
  store.addEcoFlowNode('layer-event', 80, 80, { targetNodeId: btn.id, event: 'click' });
  store.addEcoFlowNode('set-text', 80, 80, { targetNodeId: txt.id, text: '1' });

  const registry = createEcoBotToolRegistry();
  const ctx = { store, bridge: {} };

  const simTool = findRegisteredTool(registry, 'simulate_ecoflow_interaction')!;
  const simRes = await simTool.execute(
    ctx,
    { startArtboardId: ab.id, targetNodeIds: [btn.id], inspectNodeIds: [txt.id] },
    'call_sim',
  );
  assert.equal(simRes.ok, true);
  assert.match(simRes.summary, /WARNING/);
  assert.equal((simRes.data as { graphAudit: { unwiredCount: number } }).graphAudit.unwiredCount, 2);

  const arrangeTool = findRegisteredTool(registry, 'arrange_ecoflow_graph')!;
  const arrRes = await arrangeTool.execute(ctx, { autoGroup: true }, 'call_arr');
  assert.equal(arrRes.ok, true);
  assert.equal((arrRes.data as { overlappingPairCount: number }).overlappingPairCount, 0);
  assert.ok((arrRes.data as { groupCount: number }).groupCount >= 2);
});

test('EcoBot never repeats clarifying questions on follow-up turns or delegation replies like "خودت"', async () => {
  assert.equal(isImmediateBuildDelegationPrompt('خودت'), true);
  assert.equal(isImmediateBuildDelegationPrompt('خودت انتخاب کن و بساز!'), true);
  assert.equal(isImmediateBuildDelegationPrompt('ok'), true);
  assert.equal(isImmediateBuildDelegationPrompt('سلام ی صفحه لاگین مدرن میخوام بسازی'), false);

  const firstPrompt = buildEcoBotSystemPrompt('fa', { allowDiscoveryQuestions: true });
  assert.ok(!firstPrompt.includes('[EXECUTION_MODE: BUILD_NOW]'));

  const buildNowPrompt = buildEcoBotSystemPrompt('fa', { allowDiscoveryQuestions: false });
  assert.ok(buildNowPrompt.includes('[EXECUTION_MODE: BUILD_NOW]'));
  assert.match(buildNowPrompt, /DO NOT ask any clarifying questions/);

  const compactBuildNow = buildCompactLocalSystemPrompt(buildNowPrompt);
  assert.ok(compactBuildNow.includes('[EXECUTION_MODE: BUILD_NOW]'));
  assert.match(compactBuildNow, /Do NOT ask clarifying questions/);

  // End-to-end orchestrator check: Turn 1 asks a question -> Turn 2 user says "خودت" -> system prompt switches to BUILD_NOW!
  const store = new DocumentStore();
  const stateStore = new EcoBotStateStore({ enabled: true, model: 'gemini-2.5-flash' });
  const mockProvider = new MockEcoBotProvider([
    [{ type: 'text-delta', delta: 'برای چه برندی و چه تمی باشه؟' }, { type: 'done', fullText: 'برای چه برندی و چه تمی باشه؟' }],
    [{ type: 'text-delta', delta: 'در حال ساخت صفحه لاگین مدرن!' }, { type: 'done', fullText: 'در حال ساخت صفحه لاگین مدرن!' }],
  ]);
  const orchestrator = new EcoBotOrchestrator({
    store,
    stateStore,
    provider: mockProvider,
    bridge: {},
  });

  await orchestrator.sendUserMessage('سلام ی صفحه لاگین شیک میخوام');
  await orchestrator.sendUserMessage('خودت');

  assert.equal(mockProvider.receivedRequests.length, 2);
  assert.ok(!mockProvider.receivedRequests[0]!.systemInstruction.includes('[EXECUTION_MODE: BUILD_NOW]'));
  assert.ok(mockProvider.receivedRequests[1]!.systemInstruction.includes('[EXECUTION_MODE: BUILD_NOW]'));
});

test('selectEcoFlowNodesInMarquee selects intersecting nodes and supports additive Shift selection', async () => {
  const { selectEcoFlowNodesInMarquee } = await import('./ecoflowLayout');
  const nodes: EcoFlowNode[] = [
    { id: 'n1', kind: 'layer-event', label: 'A', x: 100, y: 100, config: {} },
    { id: 'n2', kind: 'math', label: 'B', x: 400, y: 120, config: {} },
    { id: 'n3', kind: 'set-text', label: 'C', x: 900, y: 600, config: {} },
  ];

  // Single hit
  assert.deepEqual(
    selectEcoFlowNodesInMarquee(nodes, { x: 80, y: 80, width: 60, height: 60 }),
    ['n1'],
  );

  // Multi hit spanning n1 and n2
  assert.deepEqual(
    selectEcoFlowNodesInMarquee(nodes, { x: 220, y: 110, width: 220, height: 40 }),
    ['n1', 'n2'],
  );

  // Additive Shift selection merges without duplicates
  assert.deepEqual(
    selectEcoFlowNodesInMarquee(nodes, { x: 220, y: 110, width: 220, height: 40 }, ['n3', 'n1'], true),
    ['n3', 'n1', 'n2'],
  );

  // Empty marquee
  assert.deepEqual(
    selectEcoFlowNodesInMarquee(nodes, { x: 0, y: 0, width: 40, height: 40 }),
    [],
  );
});
