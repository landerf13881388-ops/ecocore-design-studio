import test from 'node:test';
import assert from 'node:assert/strict';
import { DocumentStore } from '../document/store';
import type { NodeId } from '../scene/ids';
import type { FrameNode } from '../scene/node';
import {
  buildEcoBotSystemPrompt,
  describeToolGroupStatus,
  EcoBotOrchestrator,
  EcoBotStateStore,
  filterEcoBotLlmModels,
  isEligibleEcoBotLlmModel,
  MockEcoBotProvider,
  resolveDisplaySegments,
  sanitizeModelHistory,
  type EcoBotExportRequest,
  type EcoBotModelHistoryItem,
  type EcoBotModelTurnRequest,
  type EcoBotState,
  type EcoBotWorkspaceTab,
} from './index';

test('EcoBot Phase 1.1: Agent Mode is OFF by default and blocks turns until explicitly enabled', async () => {
  const store = new DocumentStore();
  const stateStore = new EcoBotStateStore();
  assert.equal(stateStore.getSnapshot().config.enabled, false);
  assert.equal(stateStore.getSnapshot().state, 'off');

  const provider = new MockEcoBotProvider([[{ type: 'done', fullText: 'Should not run' }]]);
  const orchestrator = new EcoBotOrchestrator({ store, stateStore, provider });

  const blocked = await orchestrator.sendUserMessage('Build a login page');
  assert.equal(blocked.ok, false);
  assert.match(blocked.error ?? '', /disabled/i);
  assert.equal(provider.receivedRequests.length, 0);
  assert.equal(stateStore.getSnapshot().state, 'off');

  // Enabling Agent Mode transitions cleanly to idle
  stateStore.setEnabled(true);
  assert.equal(stateStore.getSnapshot().state, 'idle');
  assert.equal(stateStore.getSnapshot().config.enabled, true);
});

test('EcoBot Phase 1.2: Full 3-Tab build (Design + EcoMotion + EcoFlow + Present Sim + Vision) with live moods and 1-click Atomic Turn Undo', async () => {
  const store = new DocumentStore();
  const stateStore = new EcoBotStateStore({ enabled: true, language: 'auto' });

  const observedMoods: EcoBotState[] = [];
  stateStore.subscribe((snap) => {
    if (observedMoods[observedMoods.length - 1] !== snap.state) {
      observedMoods.push(snap.state);
    }
  });

  let activeTab: EcoBotWorkspaceTab = 'design';
  let selectedIds: readonly NodeId[] = [];
  let presentOpen = false;
  let capturedArtboardId: NodeId | null = null;

  // Dynamic scripted provider that reads tool outputs from history and builds a real 3-tab app!
  let ids: Record<string, string> = {};
  const extractResultData = (req: EcoBotModelTurnRequest, toolName: string): Record<string, unknown> => {
    for (let i = req.history.length - 1; i >= 0; i -= 1) {
      const item = req.history[i]!;
      if (item.role === 'tool') {
        const match = item.results.find((r) => r.name === toolName && r.ok);
        if (match?.data) return match.data as Record<string, unknown>;
      }
    }
    return {};
  };

  const provider = new MockEcoBotProvider([
    // Step 1: Inspect workspace + create HomeHub artboard + design variable
    [
      { type: 'thinking', text: 'در حال برنامه‌ریزی صفحه AeroHome...' },
      {
        type: 'tool-calls',
        calls: [
          { id: 'c1', name: 'get_workspace_summary', args: {} },
          {
            id: 'c2',
            name: 'create_artboard',
            args: { name: 'HomeHub', width: 1080, height: 1920, fillColor: '#0B1120', layoutMode: 'vertical', itemSpacing: 28, padding: 48 },
          },
          {
            id: 'c3',
            name: 'upsert_variable',
            args: { name: 'AccentAmber', type: 'color', value: '#F59E0B' },
          },
        ],
      },
    ],
    // Step 2: Create ClimateCard, TempValueText, TempPlusBtn, LightCard, LightOrb, PurifierRing
    (req) => {
      const board = extractResultData(req, 'create_artboard');
      ids.homeId = String(board.nodeId);
      return [
        {
          type: 'tool-calls',
          calls: [
            { id: 'c4', name: 'create_frame', args: { parentId: ids.homeId, name: 'ClimateCard', width: 984, height: 300, fillColor: '#1E293B', cornerRadius: 32 } },
            { id: 'c5', name: 'create_frame', args: { parentId: ids.homeId, name: 'LightCard', width: 460, height: 320, fillColor: '#1E293B', cornerRadius: 32 } },
            { id: 'c6', name: 'create_shape', args: { parentId: ids.homeId, shape: 'ellipse', name: 'PurifierRing', width: 120, height: 120, fillColor: '#10B981' } },
          ],
        },
      ];
    },
    // Step 3: Add child text/buttons/orb + EcoMotion clip + Spin 360° preset + Motion Asset
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      ids.climateId = String(toolTurn.results[0]!.data!.nodeId);
      ids.lightCardId = String(toolTurn.results[1]!.data!.nodeId);
      ids.purifierRingId = String(toolTurn.results[2]!.data!.nodeId);
      return [
        {
          type: 'tool-calls',
          calls: [
            { id: 'c7', name: 'create_text', args: { parentId: ids.climateId, name: 'TempValueText', text: '22°C', fontSize: 72, color: '#FFFFFF' } },
            { id: 'c8', name: 'create_frame', args: { parentId: ids.climateId, name: 'TempPlusBtn', width: 110, height: 96, fillColor: '#2563EB', cornerRadius: 20 } },
            { id: 'c9', name: 'create_shape', args: { parentId: ids.lightCardId, shape: 'ellipse', name: 'LightOrb', width: 96, height: 96, fillColor: '#334155' } },
            { id: 'c10', name: 'switch_workspace_tab', args: { tab: 'ecomotion' } },
            { id: 'c11', name: 'create_motion_clip', args: { ownerNodeId: ids.homeId, name: 'PurifierSpin', trigger: 'auto', mode: 'loop', durationMs: 1000 } },
          ],
        },
      ];
    },
    // Step 4: Apply Spin 360° preset, register Motion Asset, switch to EcoFlow & add nodes
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      ids.tempTextId = String(toolTurn.results[0]!.data!.nodeId);
      ids.tempPlusId = String(toolTurn.results[1]!.data!.nodeId);
      ids.lightOrbId = String(toolTurn.results[2]!.data!.nodeId);
      ids.clipId = String(toolTurn.results[4]!.data!.clipId);
      return [
        {
          type: 'tool-calls',
          calls: [
            { id: 'c12', name: 'apply_motion_preset', args: { ownerNodeId: ids.homeId, targetNodeId: ids.purifierRingId, clipId: ids.clipId, presetId: 'spin-360', startMs: 0, endMs: 1000 } },
            { id: 'c13', name: 'register_motion_asset', args: { sourceNodeId: ids.homeId, clipId: ids.clipId, name: 'PurifierSpin' } },
            { id: 'c14', name: 'switch_workspace_tab', args: { tab: 'ecoflow' } },
            { id: 'c15', name: 'add_ecoflow_node', args: { kind: 'layer-event', config: { event: 'click', targetNodeId: ids.tempPlusId } } },
            { id: 'c16', name: 'add_ecoflow_node', args: { kind: 'counter', config: { initial: 22, step: 1 } } },
            { id: 'c17', name: 'add_ecoflow_node', args: { kind: 'set-text', config: { targetNodeId: ids.tempTextId, text: '{value}°C' } } },
            { id: 'c18', name: 'add_ecoflow_node', args: { kind: 'layer-event', config: { event: 'click', targetNodeId: ids.lightCardId } } },
            { id: 'c19', name: 'add_ecoflow_node', args: { kind: 'state-switch', config: { initialState: 'a' } } },
            { id: 'c20', name: 'add_ecoflow_node', args: { kind: 'set-style', config: { targetNodeId: ids.lightOrbId, applyFill: true, fillColor: '#F59E0B', durationMs: 0 } } },
          ],
        },
      ];
    },
    // Step 5: Wire EcoFlow ports
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      ids.efTempEv = String(toolTurn.results[3]!.data!.nodeId);
      ids.efCounter = String(toolTurn.results[4]!.data!.nodeId);
      ids.efSetText = String(toolTurn.results[5]!.data!.nodeId);
      ids.efLightEv = String(toolTurn.results[6]!.data!.nodeId);
      ids.efSwitch = String(toolTurn.results[7]!.data!.nodeId);
      ids.efOrbOn = String(toolTurn.results[8]!.data!.nodeId);
      return [
        {
          type: 'tool-calls',
          calls: [
            { id: 'c21', name: 'connect_ecoflow_ports', args: { fromNodeId: ids.efTempEv, fromPort: 'trigger', toNodeId: ids.efCounter, toPort: 'inc' } },
            { id: 'c22', name: 'connect_ecoflow_ports', args: { fromNodeId: ids.efCounter, fromPort: 'onChange', toNodeId: ids.efSetText, toPort: 'run' } },
            { id: 'c23', name: 'connect_ecoflow_ports', args: { fromNodeId: ids.efCounter, fromPort: 'value', toNodeId: ids.efSetText, toPort: 'value' } },
            { id: 'c24', name: 'connect_ecoflow_ports', args: { fromNodeId: ids.efLightEv, fromPort: 'trigger', toNodeId: ids.efSwitch, toPort: 'toggle' } },
            { id: 'c25', name: 'connect_ecoflow_ports', args: { fromNodeId: ids.efSwitch, fromPort: 'onA', toNodeId: ids.efOrbOn, toPort: 'run' } },
          ],
        },
      ];
    },
    // Step 6: Self-verify Present simulation + capture visual snapshot!
    () => [
      {
        type: 'tool-calls',
        calls: [
          {
            id: 'c26',
            name: 'simulate_ecoflow_interaction',
            args: {
              startArtboardId: ids.homeId,
              targetNodeIds: [ids.tempPlusId, ids.lightCardId],
              inspectNodeIds: [ids.tempTextId, ids.lightOrbId],
            },
          },
          {
            id: 'c27',
            name: 'capture_artboard_snapshot',
            args: { artboardId: ids.homeId, maxWidth: 640 },
          },
        ],
      },
    ],
    // Step 7: Final Persian streamed reply after seeing simulation & visual snapshot
    (req) => {
      // Verify the multimodal image snapshot was appended to model history for Vision critique!
      const lastHistory = req.history[req.history.length - 1]!;
      assert.equal(lastHistory.role, 'user');
      assert.equal(lastHistory.images?.length, 1);
      assert.equal(lastHistory.images?.[0]?.mimeType, 'image/png');

      // Verify headless simulation confirmed 23°C + #F59E0B on Click #1!
      const sim = extractResultData(req, 'simulate_ecoflow_interaction');
      const inspected = sim.inspected as Record<string, { text?: string; fillColor?: string }>;
      assert.equal(inspected[ids.tempTextId!]!.text, '23°C');
      assert.equal(inspected[ids.lightOrbId!]!.fillColor, '#F59E0B');

      return [
        { type: 'text-delta', delta: 'صفحه HomeHub با انیمیشن و گراف EcoFlow ' },
        { type: 'text-delta', delta: 'ساخته و تست شد!' },
        { type: 'done', fullText: 'صفحه HomeHub با انیمیشن و گراف EcoFlow ساخته و تست شد!' },
      ];
    },
  ]);

  const orchestrator = new EcoBotOrchestrator({
    store,
    stateStore,
    provider,
    bridge: {
      getActiveTab: () => activeTab,
      setActiveTab: (tab) => { activeTab = tab; },
      getSelectedNodeIds: () => selectedIds,
      setSelectedNodeIds: (next) => { selectedIds = next; },
      isPresentOpen: () => presentOpen,
      openPresent: () => { presentOpen = true; },
      closePresent: () => { presentOpen = false; },
      captureArtboardSnapshot: async (artboardId) => {
        capturedArtboardId = artboardId;
        return { mimeType: 'image/png', base64Data: 'iVBORw0KGgoAAAANSUhEUg==', width: 640, height: 1138 };
      },
    },
  });

  const outcome = await orchestrator.sendUserMessage('یک صفحه خانه هوشمند AeroHome بساز');
  assert.equal(outcome.ok, true);
  assert.equal(outcome.aborted, false);
  assert.equal(outcome.mutatedDocument, true);
  assert.equal(outcome.toolCallsExecuted, 27);
  assert.equal(outcome.text, 'صفحه HomeHub با انیمیشن و گراف EcoFlow ساخته و تست شد!');
  assert.equal(activeTab, 'ecoflow');
  assert.equal(capturedArtboardId, ids.homeId);

  // Verify live mood progression included thinking -> inspecting -> working -> done
  assert.ok(observedMoods.includes('thinking'));
  assert.ok(observedMoods.includes('inspecting'));
  assert.ok(observedMoods.includes('working'));
  assert.equal(stateStore.getSnapshot().state, 'done');

  // Verify created document artifacts exist
  assert.ok(store.nodes[ids.homeId as NodeId]);
  assert.equal((store.document.motionAssets ?? []).length, 1);
  assert.equal((store.document.ecoFlow?.nodes ?? []).length, 6);
  assert.equal((store.document.ecoFlow?.edges ?? []).length, 5);
  assert.equal(Object.keys(store.document.variables).length, 1);

  // Verify 1-CLICK ATOMIC TURN UNDO rolls back ALL 27 tool mutations cleanly!
  const reverted = orchestrator.revertLastTurn();
  assert.equal(reverted, true);
  assert.equal(store.nodes[ids.homeId as NodeId], undefined);
  assert.equal((store.document.motionAssets ?? []).length, 0);
  assert.equal((store.document.ecoFlow?.nodes ?? []).length, 0);
  assert.equal(Object.keys(store.document.variables).length, 0);
  const assistantMsg = stateStore.getSnapshot().messages.find((m) => m.role === 'assistant');
  assert.equal(assistantMsg?.reverted, true);
});

test('EcoBot Phase 1.3: Read-only mode, destructive approval gate, invalid EcoFlow port error, Abort rollback, and maxSteps guard', async () => {
  const store = new DocumentStore();
  const stateStore = new EcoBotStateStore({ enabled: true, autonomy: 'read-only', language: 'en' });

  // 1) Read-only blocks create_artboard cleanly
  const roProvider = new MockEcoBotProvider([
    [{ type: 'tool-calls', calls: [{ id: 'r1', name: 'create_artboard', args: { name: 'Blocked' } }] }],
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      assert.equal(toolTurn.results[0]!.ok, false);
      assert.match(toolTurn.results[0]!.error ?? '', /read-only/i);
      return [{ type: 'done', fullText: 'I am in read-only mode.' }];
    },
  ]);
  const orchestrator = new EcoBotOrchestrator({ store, stateStore, provider: roProvider });
  const roRes = await orchestrator.sendUserMessage('Create an artboard');
  assert.equal(roRes.ok, true);
  assert.equal(roRes.mutatedDocument, false);
  assert.equal(store.nodes[store.document.rootId]!.children.length, 0);

  // 2) Confirm-destructive pauses on artboard delete; declining keeps artboard intact
  stateStore.updateConfig({ autonomy: 'confirm-destructive' });
  const createProvider = new MockEcoBotProvider([
    [{ type: 'tool-calls', calls: [{ id: 'a1', name: 'create_artboard', args: { name: 'ImportantBoard' } }] }],
    [{ type: 'done', fullText: 'Created.' }],
  ]);
  orchestrator.setProvider(createProvider);
  await orchestrator.sendUserMessage('Create ImportantBoard');
  const boardId = store.nodes[store.document.rootId]!.children[0]!;
  assert.ok(boardId);

  const deleteProvider = new MockEcoBotProvider([
    [{ type: 'tool-calls', calls: [{ id: 'd1', name: 'delete_node', args: { nodeId: boardId } }] }],
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      assert.equal(toolTurn.results[0]!.ok, false);
      return [{ type: 'done', fullText: 'Kept ImportantBoard safe.' }];
    },
  ]);
  orchestrator.setProvider(deleteProvider);

  // Wait for pendingApproval to appear, then decline it!
  const unsubscribe = stateStore.subscribe((snap) => {
    if (snap.pendingApproval !== null) {
      assert.match(snap.pendingApproval.reason, /ImportantBoard/);
      orchestrator.resolvePendingApproval(false);
    }
  });
  const delRes = await orchestrator.sendUserMessage('Delete ImportantBoard');
  unsubscribe();
  assert.equal(delRes.ok, true);
  assert.ok(store.nodes[boardId], 'Declining destructive delete MUST keep the artboard!');

  // 3) Invalid EcoFlow wire returns clean validation error
  const wireProvider = new MockEcoBotProvider([
    [
      {
        type: 'tool-calls',
        calls: [
          { id: 'w1', name: 'add_ecoflow_node', args: { kind: 'counter' } },
          { id: 'w2', name: 'add_ecoflow_node', args: { kind: 'navigate' } },
        ],
      },
    ],
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      const counterId = String(toolTurn.results[0]!.data!.nodeId);
      const navId = String(toolTurn.results[1]!.data!.nodeId);
      // Number port -> Signal port is type-incompatible!
      return [
        {
          type: 'tool-calls',
          calls: [{ id: 'w3', name: 'connect_ecoflow_ports', args: { fromNodeId: counterId, fromPort: 'value', toNodeId: navId, toPort: 'run' } }],
        },
      ];
    },
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      assert.equal(toolTurn.results[0]!.ok, false);
      return [{ type: 'done', fullText: 'Caught incompatible port.' }];
    },
  ]);
  orchestrator.setProvider(wireProvider);
  const wireRes = await orchestrator.sendUserMessage('Test bad wire');
  assert.equal(wireRes.ok, true);

  // 4) Abort mid-turn preserves completed edits (zero-wipe!) while keeping 1-click Undo working
  const beforeAbortCount = store.nodes[store.document.rootId]!.children.length;
  const abortProvider = new MockEcoBotProvider([
    [{ type: 'tool-calls', calls: [{ id: 'ab1', name: 'create_artboard', args: { name: 'HalfBuilt' } }] }],
    async function* (req) {
      orchestrator.stopActiveTurn();
      await new Promise((r) => setTimeout(r, 10));
      if (!req.signal.aborted) {
        yield { type: 'done', fullText: 'Never reached' };
      }
    },
  ]);
  orchestrator.setProvider(abortProvider);
  const abortRes = await orchestrator.sendUserMessage('Build then abort');
  assert.equal(abortRes.aborted, true);
  assert.equal(abortRes.mutatedDocument, true);
  assert.equal(
    store.nodes[store.document.rootId]!.children.length,
    beforeAbortCount + 1,
    'Aborting mid-turn MUST preserve already-completed HalfBuilt artboard (zero-wipe)!',
  );
  // And the user can still undo the entire aborted turn in 1 click if desired
  assert.equal(orchestrator.revertLastTurn(), true);
  assert.equal(
    store.nodes[store.document.rootId]!.children.length,
    beforeAbortCount,
    '1-click revertLastTurn MUST cleanly undo HalfBuilt after Stop!',
  );

  // 5) Loop guard stops infinite tool cycles cleanly at maxSteps
  stateStore.updateConfig({ maxSteps: 2 });
  const loopProvider = new MockEcoBotProvider([
    [{ type: 'tool-calls', calls: [{ id: 'l1', name: 'get_workspace_summary', args: {} }] }],
    [{ type: 'tool-calls', calls: [{ id: 'l2', name: 'get_workspace_summary', args: {} }] }],
    [{ type: 'tool-calls', calls: [{ id: 'l3', name: 'get_workspace_summary', args: {} }] }],
  ]);
  orchestrator.setProvider(loopProvider);
  const loopRes = await orchestrator.sendUserMessage('Loop forever');
  assert.equal(loopRes.ok, false);
  assert.match(loopRes.error ?? '', /maximum tool step limit/i);
  assert.equal(stateStore.getSnapshot().state, 'error');
});

test('EcoBot Phase 2.2: Edit & Resend, Retry failed turn, and instant Abort on stalled HTTP stream', async () => {
  const store = new DocumentStore();
  const stateStore = new EcoBotStateStore({ enabled: true, autonomy: 'confirm-destructive' });

  // 1) Initial turn fails, then Retry succeeds cleanly and replaces the failed turn
  let attempt = 0;
  const retryProvider = new MockEcoBotProvider([
    () => {
      attempt += 1;
      return [{ type: 'error', message: 'Upstream 503 timeout' }];
    },
    () => {
      attempt += 1;
      return [{ type: 'done', fullText: 'Recovered on retry!' }];
    },
  ]);

  const orchestrator = new EcoBotOrchestrator({ store, stateStore, provider: retryProvider });
  const firstRes = await orchestrator.sendUserMessage('Design a card');
  assert.equal(firstRes.ok, false);
  const failedAssistant = stateStore.getSnapshot().messages.find((m) => m.role === 'assistant');
  assert.equal(failedAssistant?.failed, true);

  const retryRes = await orchestrator.retryTurn(failedAssistant!.turnId);
  assert.equal(retryRes.ok, true);
  assert.equal(attempt, 2);
  assert.equal(retryRes.text, 'Recovered on retry!');
  assert.equal(stateStore.getSnapshot().messages.length, 2);
  assert.equal(stateStore.getSnapshot().messages[1]?.text, 'Recovered on retry!');

  // 2) Edit & Resend truncates history and sends the updated prompt
  const editProvider = new MockEcoBotProvider([
    (req) => {
      const lastUser = req.history[req.history.length - 1];
      assert.equal(lastUser?.role, 'user');
      assert.match(lastUser?.text ?? '', /Updated prompt/);
      return [{ type: 'done', fullText: 'Edited reply ready.' }];
    },
  ]);
  orchestrator.setProvider(editProvider);
  const userMsg = stateStore.getSnapshot().messages[0]!;
  const editRes = await orchestrator.editAndResendMessage(userMsg.id, 'Updated prompt');
  assert.equal(editRes.ok, true);
  assert.equal(stateStore.getSnapshot().messages.length, 2);
  assert.equal(stateStore.getSnapshot().messages[0]?.text, 'Updated prompt');
  assert.equal(stateStore.getSnapshot().messages[1]?.text, 'Edited reply ready.');

  // 3) HttpProxyEcoBotProvider immediately aborts a hung stream when AbortSignal fires
  const { HttpProxyEcoBotProvider } = await import('./providers');
  let readerCancelled = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        // Simulate a hung OpenRouter keep-alive stream that never sends another chunk
        return new Promise(() => {});
      },
      cancel() {
        readerCancelled = true;
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson' },
    });
  }) as typeof fetch;

  try {
    const httpProvider = new HttpProxyEcoBotProvider('/api/ecobot/turn');
    orchestrator.setProvider(httpProvider);
    const startMs = Date.now();
    setTimeout(() => orchestrator.stopActiveTurn(), 30);

    const stopOutcome = await orchestrator.sendUserMessage('Build with hung stream');
    const elapsedMs = Date.now() - startMs;
    assert.equal(stopOutcome.aborted, true, 'Stop MUST abort a hung stream cleanly');
    assert.equal(readerCancelled, true, 'Underlying stream reader MUST be cancelled');
    assert.equal(stateStore.getSnapshot().activeTurnId, null, 'activeTurnId MUST reset to null immediately');
    const lastMsg = stateStore.getSnapshot().messages[stateStore.getSnapshot().messages.length - 1];
    assert.equal(lastMsg?.aborted, true, 'Finalized assistant message MUST be marked aborted for Retry');
    assert.ok(elapsedMs < 400, `Stop should finish fast, took ${elapsedMs}ms`);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('EcoBot Phase 2.3: Gemini history sanitizer, error-aware in-place Retry, and EcoFlow typed config + port discovery', async () => {
  // 1) History sanitizer guarantees valid Gemini turn ordering even on 60+ step turns & broken tails
  const longHistory: EcoBotModelHistoryItem[] = [
    { role: 'user', text: 'Build a complex Timer app with EcoFlow' },
  ];
  for (let i = 0; i < 45; i += 1) {
    longHistory.push({
      role: 'model',
      toolCalls: [{ id: `c${i}`, name: 'get_workspace_summary', args: {} }],
    });
    longHistory.push({
      role: 'tool',
      results: [{ callId: `c${i}`, name: 'get_workspace_summary', ok: true, summary: 'ok' }],
    });
  }
  // Append a dangling model toolCall (simulating abrupt mid-step abort) and a follow-up user turn
  longHistory.push({
    role: 'model',
    toolCalls: [{ id: 'dangling', name: 'connect_ecoflow_ports', args: {} }],
  });
  longHistory.push({ role: 'user', text: 'Continue please' });

  const sanitized = sanitizeModelHistory(longHistory, { maxItems: 40 });
  assert.equal(sanitized[0]?.role, 'user', 'Sanitized history MUST always start with a user turn');
  assert.equal(sanitized[0]?.text, 'Build a complex Timer app with EcoFlow');
  for (let i = 0; i < sanitized.length; i += 1) {
    const cur = sanitized[i]!;
    const prev = i > 0 ? sanitized[i - 1] : undefined;
    if (cur.role === 'model' && (cur.toolCalls?.length ?? 0) > 0) {
      assert.ok(
        prev !== undefined && (prev.role === 'user' || prev.role === 'tool'),
        `Function call turn at ${i} must immediately follow user or tool turn`,
      );
      assert.equal(
        sanitized[i + 1]?.role,
        'tool',
        `Function call turn at ${i} must be immediately followed by a tool response turn`,
      );
    }
    if (cur.role === 'tool') {
      assert.equal(prev?.role, 'model', `Tool turn at ${i} must follow a model turn`);
    }
    if (cur.role === 'user' && prev !== undefined) {
      assert.equal(prev.role, 'model', `User turn at ${i} must follow a model turn (no tool->user collision)`);
    }
  }
  assert.equal(
    sanitized.some((item) => item.role === 'model' && item.toolCalls?.some((c) => c.id === 'dangling')),
    false,
    'Dangling unmatched functionCall MUST be stripped',
  );

  // 2) Smart Retry preserves completed canvas/EcoFlow edits & activities and informs model of exact error
  const store = new DocumentStore();
  const stateStore = new EcoBotStateStore({ enabled: true, autonomy: 'full' });

  let createdBoardId = '';
  let switchNodeId = '';
  let setTextNodeId = '';
  let sawErrorInRetryPrompt = false;

  const provider = new MockEcoBotProvider([
    // Step 1: Create artboard, text layer, and EcoFlow nodes (using label/alias config & auto applyFill)
    [
      {
        type: 'tool-calls',
        calls: [
          { id: 't1', name: 'create_artboard', args: { name: 'TimerScreen', width: 390, height: 844 } },
        ],
      },
    ],
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      createdBoardId = String(toolTurn.results[0]!.data!.nodeId);
      return [
        {
          type: 'tool-calls',
          calls: [
            { id: 't2', name: 'create_text', args: { parentId: createdBoardId, name: 'StartBtnText', text: 'Start' } },
            { id: 't3', name: 'add_ecoflow_node', args: { kind: 'state-switch', label: 'Start / Pause Toggle' } },
          ],
        },
      ];
    },
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      const textNodeId = String(toolTurn.results[0]!.data!.nodeId);
      const swData = toolTurn.results[1]!.data as {
        nodeId: string;
        inputs: Array<{ id: string }>;
        outputs: Array<{ id: string }>;
      };
      switchNodeId = swData.nodeId;
      // Verify add_ecoflow_node returns exact port specs!
      assert.ok(swData.inputs.some((p) => p.id === 'toggle'));
      assert.ok(swData.outputs.some((p) => p.id === 'onA'));

      return [
        {
          type: 'tool-calls',
          calls: [
            {
              id: 't4',
              name: 'add_ecoflow_node',
              args: {
                kind: 'set-text',
                label: 'Change Start Text',
                config: { targetId: textNodeId, text: 'Pause' },
              },
            },
            {
              id: 't5',
              name: 'add_ecoflow_node',
              args: {
                kind: 'set-style',
                label: 'Change Button Color',
                config: { targetNodeId: textNodeId, fillColor: '#EF4444' },
              },
            },
          ],
        },
      ];
    },
    // Step 4: Deliberate bad port name -> verify rich diagnostic error, THEN upstream failure!
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      setTextNodeId = String(toolTurn.results[0]!.data!.nodeId);
      const styleData = toolTurn.results[1]!.data as { config: Record<string, unknown> };
      assert.equal(styleData.config.applyFill, true, 'fillColor should auto-enable applyFill');
      return [
        {
          type: 'tool-calls',
          calls: [
            {
              id: 't6',
              name: 'connect_ecoflow_ports',
              args: { fromNodeId: switchNodeId, fromPort: 'wrong_port', toNodeId: setTextNodeId, toPort: 'run' },
            },
          ],
        },
      ];
    },
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      assert.equal(toolTurn.results[0]!.ok, false);
      assert.match(toolTurn.results[0]!.error ?? '', /Valid outputs on .*onA/i);
      assert.match(toolTurn.results[0]!.error ?? '', /Valid inputs on .*run/i);
      // Now simulate an upstream provider error mid-turn
      return [{ type: 'error', message: 'Upstream 503 model overloaded' }];
    },
    // Step 5 (after Retry!): model receives error context, keeps prior work, wires using visible label "State A" -> "Run"!
    (req) => {
      const lastUser = req.history[req.history.length - 1]!;
      assert.equal(lastUser.role, 'user');
      if (lastUser.text.includes('Upstream 503 model overloaded')) {
        sawErrorInRetryPrompt = true;
      }
      return [
        {
          type: 'tool-calls',
          calls: [
            {
              id: 't7',
              name: 'connect_ecoflow_ports',
              args: { fromNodeId: switchNodeId, fromPort: 'State A', toNodeId: setTextNodeId, toPort: 'Run' },
            },
            { id: 't8', name: 'list_ecoflow_graph', args: {} },
          ],
        },
      ];
    },
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      assert.equal(toolTurn.results[0]!.ok, true, 'Fuzzy label match ("State A" -> "onA") MUST succeed');
      assert.equal(toolTurn.results[0]!.data?.fromPort, 'onA');
      assert.equal(toolTurn.results[0]!.data?.toPort, 'run');
      const graphNodes = (toolTurn.results[1]!.data?.nodes as Array<{ inputs?: unknown[]; outputs?: unknown[] }>) ?? [];
      assert.ok(graphNodes.length >= 3);
      assert.ok(Array.isArray(graphNodes[0]?.outputs), 'list_ecoflow_graph MUST include port definitions');
      return [{ type: 'done', fullText: 'Recovered and wired EcoFlow cleanly!' }];
    },
  ]);

  const orchestrator = new EcoBotOrchestrator({ store, stateStore, provider });
  const initialOutcome = await orchestrator.sendUserMessage('Build interactive Timer EcoFlow');
  assert.equal(initialOutcome.ok, false);
  assert.equal(initialOutcome.mutatedDocument, true);
  assert.ok(store.nodes[createdBoardId as NodeId], 'Completed artboard MUST remain after mid-turn API error');
  assert.equal((store.document.ecoFlow?.nodes ?? []).length, 3);
  const actsBeforeRetry = stateStore.getSnapshot().activities.length;
  assert.equal(actsBeforeRetry, 6);

  // Now click Retry -> MUST keep all 3 EcoFlow nodes, the artboard, and all 6 prior activities!
  const resumed = await orchestrator.retryTurn(initialOutcome.turnId);
  assert.equal(resumed.ok, true);
  assert.equal(sawErrorInRetryPrompt, true, 'Retry MUST inform the model about the exact error');
  assert.equal(resumed.text, 'Recovered and wired EcoFlow cleanly!');
  assert.ok(store.nodes[createdBoardId as NodeId], 'Artboard MUST NOT be wiped on Retry');
  assert.equal((store.document.ecoFlow?.nodes ?? []).length, 3, 'Existing EcoFlow nodes MUST NOT be wiped or duplicated');
  assert.equal((store.document.ecoFlow?.edges ?? []).length, 1, 'New EcoFlow wire MUST be connected');
  assert.equal(stateStore.getSnapshot().messages.length, 2, 'Retry resumes in-place inside the same turn');
  assert.equal(stateStore.getSnapshot().activities.length, 8, 'Prior 6 activities preserved + 2 new activities appended');
});

test('EcoBot Model Filter: strictly keeps ONLY tool-capable chat LLMs across Gemini, OpenRouter, OpenAI, and Groq', () => {
  const geminiRaw = [
    { id: 'antigravity-preview-latest', label: 'Antigravity Agent Preview Latest', supportedGenerationMethods: ['generateContent'] },
    { id: 'deep-research-preview-04-2026', label: 'Deep Research Preview', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-2.5-flash-image', label: 'Nano Banana', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-2.5-flash-preview-tts', label: 'Gemini 2.5 Flash Preview TTS', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-2.5-computer-use-preview-10-2025', label: 'Gemini 2.5 Computer Use', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-3.1-flash-lite-image', label: 'Nano Banana 2 Lite', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-3.5-transcribe', label: 'Gemini 3.5 Transcribe', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-3.8-flash-tts', label: 'Gemini 3.8 Flash TTS', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-nano-banana-3', label: 'Nano Banana 3', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-omni-1.2-flash', label: 'Gemini Omni 1.2 Flash', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemini-robotics-er-2-preview', label: 'Gemini Robotics-ER 2 Preview', supportedGenerationMethods: ['generateContent'] },
    { id: 'gemma-4-31b-it', label: 'Gemma 4 31B IT', supportedGenerationMethods: ['generateContent'] },
    { id: 'genie-4', label: 'Genie 4', supportedGenerationMethods: ['generateContent'] },
    { id: 'lyria-3.5', label: 'Lyria 3.5', supportedGenerationMethods: ['generateContent'] },
    { id: 'imagen-4.0-generate-001', label: 'Imagen 4', supportedGenerationMethods: ['predict'] },
    { id: 'veo-3.0-generate-001', label: 'Veo 3', supportedGenerationMethods: ['predict'] },
    { id: 'gemini-embedding-001', label: 'Gemini Embedding', supportedGenerationMethods: ['embedContent'] },
  ];

  const geminiFiltered = filterEcoBotLlmModels('gemini', geminiRaw);
  const geminiIds = geminiFiltered.map((m) => m.id);
  assert.deepEqual(geminiIds, [
    'gemini-4-hydrogen',
    'gemini-4-neon',
    'gemini-3.8-flash',
    'gemini-3.5-flash-lite',
    'gemini-2.5-pro',
    'gemini-2.5-flash',
  ]);

  const openRouterRaw = [
    { id: 'openai/gpt-6.3-astra', label: 'OpenAI: GPT-6.3 Astra', modality: 'text+image->text', outputModalities: ['text'], supportedParameters: ['tools', 'temperature'] },
    { id: 'openai/gpt-6.3-astra:batch', label: 'OpenAI: GPT-6.3 Astra (Batch)', modality: 'text+image->text', outputModalities: ['text'], supportedParameters: ['tools'] },
    { id: 'google/gemini-nano-banana-3', label: 'Google: Nano Banana 3', modality: 'text+image->text+image', outputModalities: ['image', 'text'], supportedParameters: ['tools'] },
    { id: 'google/gemini-omni-1.2-flash', label: 'Google: Gemini Omni 1.2 Flash', modality: 'text+image+video->text+video', outputModalities: ['text', 'video'], supportedParameters: ['tools'] },
    { id: 'some-org/no-tools-chat', label: 'No Tools Chat', modality: 'text->text', outputModalities: ['text'], supportedParameters: ['temperature', 'max_tokens'] },
    { id: 'anthropic/claude-sonnet-5.5', label: 'Anthropic: Claude Sonnet 5.5', modality: 'text+image->text', outputModalities: ['text'], supportedParameters: ['tools'] },
    { id: 'black-forest-labs/flux-pro', label: 'Flux Pro', modality: 'text->image', outputModalities: ['image'], supportedParameters: [] },
    { id: 'qwen/qwen4-35b-a3b', label: 'Qwen: Qwen4 35B', modality: 'text->text', outputModalities: ['text'], supportedParameters: ['tools'] },
  ];

  const openRouterFiltered = filterEcoBotLlmModels('openrouter', openRouterRaw);
  assert.deepEqual(
    openRouterFiltered.map((m) => m.id),
    ['openai/gpt-6.3-astra', 'anthropic/claude-sonnet-5.5', 'qwen/qwen4-35b-a3b'],
  );

  const openAiRaw = [
    { id: 'gpt-4.1' },
    { id: 'gpt-4o' },
    { id: 'o4-mini' },
    { id: 'dall-e-3' },
    { id: 'gpt-image-1' },
    { id: 'whisper-1' },
    { id: 'tts-1-hd' },
    { id: 'gpt-4o-realtime-preview' },
    { id: 'gpt-4o-audio-preview' },
    { id: 'text-embedding-3-large' },
    { id: 'omni-moderation-latest' },
  ];
  assert.deepEqual(
    filterEcoBotLlmModels('openai', openAiRaw).map((m) => m.id),
    ['gpt-4.1', 'gpt-4o', 'o4-mini'],
  );

  const groqRaw = [
    { id: 'llama-3.3-70b-versatile' },
    { id: 'whisper-large-v3' },
    { id: 'distil-whisper-large-v3-en' },
    { id: 'playai-tts' },
    { id: 'llama-guard-3-8b' },
  ];
  assert.deepEqual(
    filterEcoBotLlmModels('groq', groqRaw).map((m) => m.id),
    ['llama-3.3-70b-versatile'],
  );

  assert.equal(isEligibleEcoBotLlmModel('gemini', { id: 'lyria-3.5' }).eligible, false);
  assert.equal(isEligibleEcoBotLlmModel('openrouter', { id: 'openai/gpt-4.1', outputModalities: ['text'], supportedParameters: ['tools'] }).eligible, true);
});

test('EcoBot System Prompt: includes live interactive timer EcoFlow loop and centered typography rules', () => {
  const prompt = buildEcoBotSystemPrompt('auto');
  assert.match(prompt, /interval\(1000\)\.start/i);
  assert.match(prompt, /counter\.inc/i);
  assert.match(prompt, /textAlign.*center/i);
});

test('EcoBot Stop & Timeout: exits immediately even when stream reader.cancel() hangs forever and recovers cleanly from stalled streams', async () => {
  const { HttpProxyEcoBotProvider } = await import('./providers');
  const store = new DocumentStore();
  const stateStore = new EcoBotStateStore({ enabled: true, autonomy: 'full' });

  // 1) Simulate Chromium fetch stream where BOTH read() AND cancel() hang forever
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise(() => {});
      },
      cancel() {
        // Simulate hung stream teardown
        return new Promise(() => {});
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' },
    });
  }) as typeof fetch;

  try {
    const orchestrator = new EcoBotOrchestrator({
      store,
      stateStore,
      provider: new HttpProxyEcoBotProvider('/api/ecobot/turn', undefined, 5000),
    });

    const startedAt = Date.now();
    const turnPromise = orchestrator.sendUserMessage('Build a timer');
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(stateStore.getSnapshot().activeTurnId !== null);

    // Click Stop while stream read() & cancel() both hang
    orchestrator.stopActiveTurn();
    const res = await turnPromise;
    const elapsed = Date.now() - startedAt;

    assert.equal(res.aborted, true);
    assert.equal(stateStore.getSnapshot().activeTurnId, null);
    assert.equal(stateStore.getSnapshot().state, 'idle');
    assert.ok(elapsed < 400, `Stop MUST exit immediately even if cancel() hangs (took ${elapsed}ms)`);

    // 2) Stalled stream without Stop triggers clean STREAM_TIMEOUT error (never stuck on Thinking...)
    const timeoutOrchestrator = new EcoBotOrchestrator({
      store,
      stateStore: new EcoBotStateStore({ enabled: true, autonomy: 'full' }),
      provider: new HttpProxyEcoBotProvider('/api/ecobot/turn', undefined, 60),
    });
    const timeoutRes = await timeoutOrchestrator.sendUserMessage('Stalled model turn');
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.aborted, false);
    assert.match(timeoutRes.error ?? '', /stalled|timed out/i);

    // 3) Server keepalive `{ type: "ping" }` frames are ignored cleanly while text streams normally
    globalThis.fetch = (async () => {
      const enc = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(enc.encode('{"type":"ping"}\n'));
          controller.enqueue(enc.encode('{"type":"text-delta","delta":"Hello!"}\n'));
          controller.enqueue(enc.encode('{"type":"done","fullText":"Hello!"}\n'));
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' },
      });
    }) as typeof fetch;

    const pingOrchestrator = new EcoBotOrchestrator({
      store,
      stateStore: new EcoBotStateStore({ enabled: true, autonomy: 'full' }),
      provider: new HttpProxyEcoBotProvider('/api/ecobot/turn', undefined, 5000),
    });
    const pingRes = await pingOrchestrator.sendUserMessage('Say hello');
    assert.equal(pingRes.ok, true);
    assert.equal(pingRes.text, 'Hello!');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('EcoBot Ping-Resistant Timeout: repeated server keepalive pings NEVER reset idle timeout forever', async () => {
  const { HttpProxyEcoBotProvider } = await import('./providers');
  const origFetch = globalThis.fetch;
  let pingTimer: ReturnType<typeof setInterval> | null = null;

  globalThis.fetch = (async () => {
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        pingTimer = setInterval(() => {
          try {
            controller.enqueue(enc.encode('{"type":"ping"}\n'));
          } catch {
            if (pingTimer !== null) clearInterval(pingTimer);
          }
        }, 18);
      },
      cancel() {
        if (pingTimer !== null) clearInterval(pingTimer);
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' },
    });
  }) as typeof fetch;

  try {
    const store = new DocumentStore();
    const stateStore = new EcoBotStateStore({ enabled: true, autonomy: 'full' });
    const orchestrator = new EcoBotOrchestrator({
      store,
      stateStore,
      provider: new HttpProxyEcoBotProvider('/api/ecobot/turn', undefined, 90, 500),
    });

    const startedAt = Date.now();
    const res = await orchestrator.sendUserMessage('Ping flood stall test');
    const elapsed = Date.now() - startedAt;

    assert.equal(res.ok, false);
    assert.equal(res.aborted, false);
    assert.match(res.error ?? '', /stalled|timed out/i);
    assert.equal(stateStore.getSnapshot().activeTurnId, null);
    assert.ok(elapsed < 450, `Expected ping-resistant timeout < 450ms, took ${elapsed}ms`);
  } finally {
    if (pingTimer !== null) clearInterval(pingTimer);
    globalThis.fetch = origFetch;
  }
});

test('EcoBot Auto-Retry: recovers from transient network/stream drop while preserving committed edits and clearing partial text', async () => {
  const { HttpProxyEcoBotProvider } = await import('./providers');
  const origFetch = globalThis.fetch;
  let fetchCount = 0;

  globalThis.fetch = (async () => {
    fetchCount += 1;
    const enc = new TextEncoder();

    if (fetchCount === 1) {
      // Step 1 succeeds with a mutating tool call (creates an artboard).
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            enc.encode(
              JSON.stringify({
                type: 'tool-calls',
                calls: [{ id: 'retry-ab-1', name: 'create_artboard', args: { name: 'ResilientCard', width: 320, height: 240 } }],
              }) + '\n',
            ),
          );
          controller.enqueue(enc.encode('{"type":"done","fullText":""}\n'));
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' },
      });
    }

    if (fetchCount === 2) {
      // Step 2 emits partial text then hits a transient network error mid-stream.
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(enc.encode('{"type":"text-delta","delta":"Half-writt"}\n'));
          controller.enqueue(enc.encode('{"type":"error","code":"502","message":"Bad Gateway"}\n'));
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' },
      });
    }

    // Step 2 retry succeeds cleanly — artboard from Step 1 must NOT be recreated!
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode('{"type":"text-delta","delta":"Created ResilientCard successfully!"}\n'));
        controller.enqueue(enc.encode('{"type":"done","fullText":"Created ResilientCard successfully!"}\n'));
        controller.close();
      },
    });
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' },
    });
  }) as typeof fetch;

  try {
    const store = new DocumentStore();
    const stateStore = new EcoBotStateStore({ enabled: true, autonomy: 'full', provider: 'openrouter' });
    const seenStatuses: string[] = [];
    stateStore.subscribe((snap) => {
      if (seenStatuses[seenStatuses.length - 1] !== snap.statusText) {
        seenStatuses.push(snap.statusText);
      }
    });

    const orchestrator = new EcoBotOrchestrator({
      store,
      stateStore,
      provider: new HttpProxyEcoBotProvider(
        '/api/ecobot/turn',
        undefined,
        5_000,
        30_000,
        5_000,
        { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 25 },
      ),
    });

    const res = await orchestrator.sendUserMessage('Create a resilient card');
    assert.equal(res.ok, true, res.error ?? 'Expected turn to recover via auto-retry');
    assert.equal(fetchCount, 3);
    assert.equal(res.text, 'Created ResilientCard successfully!');
    assert.equal(res.text.includes('Half-writt'), false, 'Partial text from failed attempt MUST be cleared on retry');
    const createdBoards = Object.values(store.nodes).filter((n) => n.name === 'ResilientCard');
    assert.equal(createdBoards.length, 1, 'Earlier committed tool edit must be preserved without double-executing');
    assert.ok(
      seenStatuses.some((s) => s.includes('Reconnecting to OpenRouter (1/2)')),
      `Expected live reconnect status in ${JSON.stringify(seenStatuses)}`,
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('EcoBot Synchronous Stop: clears activeTurnId on the exact same tick even if provider, tool, or cancelTransaction fails', async () => {
  // 1) Permanently hung provider stream (ignores AbortSignal completely!)
  const hungProvider = {
    id: 'hung-test',
    name: 'Hung Provider',
    async *runTurn() {
      await new Promise(() => {});
      yield { type: 'done' as const, fullText: '' };
    },
  };
  const store1 = new DocumentStore();
  const stateStore1 = new EcoBotStateStore({ enabled: true, autonomy: 'full' });
  const orch1 = new EcoBotOrchestrator({
    store: store1,
    stateStore: stateStore1,
    provider: hungProvider,
  });

  const p1 = orch1.sendUserMessage('Never resolves');
  assert.ok(stateStore1.getSnapshot().activeTurnId !== null);

  // Call stopActiveTurn() and assert SYNCHRONOUSLY before awaiting anything!
  orch1.stopActiveTurn();
  const snapAfterStop1 = stateStore1.getSnapshot();
  assert.equal(snapAfterStop1.activeTurnId, null);
  assert.equal(snapAfterStop1.state, 'idle');
  assert.equal(snapAfterStop1.statusText, 'Stopped');
  const lastMsg1 = snapAfterStop1.messages[snapAfterStop1.messages.length - 1];
  assert.equal(lastMsg1?.streaming, false);
  assert.equal(lastMsg1?.aborted, true);

  const outcome1 = await p1;
  assert.equal(outcome1.aborted, true);

  // 2) Permanently hung async tool + throwing cancelTransaction() NEVER bricks Stop
  const store2 = new DocumentStore();
  const stateStore2 = new EcoBotStateStore({ enabled: true, autonomy: 'full' });
  const hungTool = {
    declaration: {
      name: 'hung_mutating_tool',
      description: 'Hangs forever',
      category: 'design' as const,
      mutatesDocument: true,
      runningLabelEn: 'Running hung tool...',
      runningLabelFa: 'در حال اجرا...',
      parameters: { type: 'object' as const, properties: {} },
    },
    execute: () => new Promise<never>(() => {}),
  };
  const toolProvider = new MockEcoBotProvider([
    [
      {
        type: 'tool-calls',
        calls: [{ id: 'c_hung', name: 'hung_mutating_tool', args: {} }],
      },
      { type: 'done', fullText: '' },
    ],
  ]);
  const orch2 = new EcoBotOrchestrator({
    store: store2,
    stateStore: stateStore2,
    provider: toolProvider,
    tools: [hungTool],
  });

  const p2 = orch2.sendUserMessage('Run hung tool');
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(stateStore2.getSnapshot().activeTurnId !== null);
  // Externally close the transaction so store.cancelTransaction() will throw inside finalize!
  store2.cancelTransaction();

  orch2.stopActiveTurn();
  const snapAfterStop2 = stateStore2.getSnapshot();
  assert.equal(snapAfterStop2.activeTurnId, null);
  assert.equal(snapAfterStop2.state, 'idle');
  assert.equal(snapAfterStop2.activities[0]?.status, 'aborted');

  const outcome2 = await p2;
  assert.equal(outcome2.aborted, true);

  // 3) Failsafe recovery if stateStore.activeTurnId is ever non-null with no activeRun
  const stateStore3 = new EcoBotStateStore({ enabled: true, autonomy: 'full' });
  const orch3 = new EcoBotOrchestrator({
    store: new DocumentStore(),
    stateStore: stateStore3,
    provider: new MockEcoBotProvider([]),
  });
  stateStore3.addMessage({
    id: 'stuck_msg',
    turnId: 'stuck_turn',
    role: 'assistant',
    text: '',
    createdAt: Date.now(),
    streaming: true,
  });
  stateStore3.setActiveTurn('stuck_turn');
  stateStore3.setMood('thinking');
  orch3.stopActiveTurn();
  assert.equal(stateStore3.getSnapshot().activeTurnId, null);
  assert.equal(stateStore3.getSnapshot().state, 'idle');
  assert.equal(stateStore3.getSnapshot().messages[0]?.streaming, false);
  assert.equal(stateStore3.getSnapshot().messages[0]?.aborted, true);
});

test('EcoBot NDJSON Parser: ignores pings and malformed events without crashing or appending undefined', async () => {
  const { parseEcoBotNdjsonLine } = await import('./providers');
  assert.equal(parseEcoBotNdjsonLine('{"type":"ping"}'), null);
  assert.equal(parseEcoBotNdjsonLine('{"type":"text-delta"}'), null);
  assert.equal(parseEcoBotNdjsonLine('{"type":"tool-calls","calls":"bad"}'), null);
  assert.deepEqual(parseEcoBotNdjsonLine('{"type":"done"}'), { type: 'done', fullText: '' });
  assert.deepEqual(parseEcoBotNdjsonLine('{"type":"thinking","text":"Reasoning…"}'), {
    type: 'thinking',
    text: 'Reasoning…',
  });
  assert.deepEqual(parseEcoBotNdjsonLine('{"type":"text-delta","delta":"OK"}'), {
    type: 'text-delta',
    delta: 'OK',
  });
});

test('Local LLM (LM Studio / Ollama): URL normalization, strict string content (no null), and text-only fallback retry', async () => {
  const {
    convertHistoryToStrictOpenAiMessages,
    isDirectLocalProvider,
    resolveLocalBaseUrl,
    runDirectLocalOpenAiTurn,
  } = await import('./localLlm');

  assert.equal(isDirectLocalProvider('lmstudio'), true);
  assert.equal(isDirectLocalProvider('ollama'), true);
  assert.equal(isDirectLocalProvider('custom', 'http://localhost:1234/v1'), true);
  assert.equal(isDirectLocalProvider('custom', 'http://127.0.0.1:8080'), true);
  assert.equal(isDirectLocalProvider('openrouter'), false);
  assert.equal(isDirectLocalProvider('custom', 'https://api.example.com/v1'), false);

  assert.equal(resolveLocalBaseUrl('lmstudio'), 'http://localhost:1234/v1');
  assert.equal(resolveLocalBaseUrl('lmstudio', 'http://localhost:1234'), 'http://localhost:1234/v1');
  assert.equal(resolveLocalBaseUrl('ollama'), 'http://localhost:11434/v1');
  assert.equal(resolveLocalBaseUrl('ollama', 'http://127.0.0.1:11434/'), 'http://127.0.0.1:11434/v1');

  const strictMsgs = convertHistoryToStrictOpenAiMessages(
    [
      {
        role: 'user',
        text: 'Inspect canvas',
        images: [{ mimeType: 'image/png', base64Data: 'AAAA' }],
      },
      {
        role: 'model',
        toolCalls: [{ id: 'c1', name: 'get_workspace_summary', args: {} }],
      },
      {
        role: 'tool',
        results: [{ callId: 'c1', name: 'get_workspace_summary', ok: true, summary: '1 artboard' }],
      },
    ],
    'You are EcoBot',
    { stripImages: false },
  );
  const assistantMsg = strictMsgs.find((m) => m.role === 'assistant');
  assert.equal(typeof assistantMsg?.content, 'string');
  assert.equal(assistantMsg?.content, '');

  const strippedMsgs = convertHistoryToStrictOpenAiMessages(
    [
      {
        role: 'user',
        text: 'Inspect canvas',
        images: [{ mimeType: 'image/png', base64Data: 'AAAA' }],
      },
    ],
    undefined,
    { stripImages: true },
  );
  assert.equal(typeof strippedMsgs[0]?.content, 'string');

  const originalFetch = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = (async (_url, init) => {
    attempts += 1;
    const headers = init?.headers as Record<string, string> | undefined;
    assert.equal(headers?.Authorization, undefined, 'Local LLM call should not send empty Authorization header');
    if (attempts === 1) {
      return new Response('messages[1].content must be a string', { status: 400 });
    }
    const encoder = new TextEncoder();
    const sse = [
      'data: {"choices":[{"delta":{"reasoning_content":"planning"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"Hello from LM Studio"}}]}\n\n',
      'data: [DONE]\n\n',
    ].join('');
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(sse));
          controller.close();
        },
      }),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    );
  }) as typeof fetch;

  try {
    const events = [];
    for await (const ev of runDirectLocalOpenAiTurn({
      request: {
        provider: 'lmstudio',
        model: 'qwen2.5-coder-7b',
        customBaseUrl: 'http://localhost:1234',
        systemInstruction: 'You are EcoBot.',
        history: [
          {
            role: 'user',
            text: 'Say hi',
            images: [{ mimeType: 'image/png', base64Data: 'AAAA' }],
          },
        ],
        tools: [],
        signal: new AbortController().signal,
      },
      streamIdleTimeoutMs: 5_000,
      maxStepDurationMs: 10_000,
    })) {
      events.push(ev);
    }
    assert.equal(attempts, 2);
    assert.ok(events.some((e) => e.type === 'thinking' && e.text === 'Reasoning…'));
    assert.ok(events.some((e) => e.type === 'text-delta' && e.delta === 'Hello from LM Studio'));
    assert.ok(events.some((e) => e.type === 'done' && e.fullText === 'Hello from LM Studio'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('EcoBotStateStore heals duplicate message & activity IDs and createEcoBotId never collides', () => {
  const stateStore = new EcoBotStateStore({ enabled: true });
  stateStore.restoreConversation({
    messages: [
      { id: 'ebmsg298', turnId: 't1', role: 'user', text: 'First', createdAt: 1 },
      { id: 'ebmsg299', turnId: 't1', role: 'assistant', text: 'Reply 1', createdAt: 2 },
      { id: 'ebmsg298', turnId: 't2', role: 'user', text: 'Second', createdAt: 3 },
      { id: 'ebmsg299', turnId: 't2', role: 'assistant', text: 'Reply 2', createdAt: 4 },
    ],
    activities: [
      {
        id: 'ebact1',
        turnId: 't1',
        toolCallId: 'c1',
        toolName: 'get_workspace_summary',
        category: 'inspect',
        label: 'Inspecting',
        status: 'success',
        startedAt: 1,
      },
      {
        id: 'ebact1',
        turnId: 't2',
        toolCallId: 'c2',
        toolName: 'get_workspace_summary',
        category: 'inspect',
        label: 'Inspecting again',
        status: 'success',
        startedAt: 2,
      },
    ],
  });

  const restored = stateStore.getSnapshot();
  const msgIds = restored.messages.map((m) => m.id);
  const actIds = restored.activities.map((a) => a.id);
  assert.equal(new Set(msgIds).size, 4, 'All restored message IDs must be unique');
  assert.equal(new Set(actIds).size, 2, 'All restored activity IDs must be unique');

  stateStore.addMessage({ id: 'ebmsg298', turnId: 't3', role: 'user', text: 'Third', createdAt: 5 });
  const afterAdd = stateStore.getSnapshot().messages.map((m) => m.id);
  assert.equal(new Set(afterAdd).size, 5);
});

test('EcoBotOrchestrator fails fast when unconfigured and emits rich dynamic statuses across steps', async () => {
  const store1 = new DocumentStore();
  const stateStore1 = new EcoBotStateStore({ enabled: true, provider: 'openrouter', model: 'qwen/qwen3' });
  const seenStates1: string[] = [];
  stateStore1.subscribe((snap) => seenStates1.push(`${snap.state}:${snap.statusText}`));

  const unconfiguredOrch = new EcoBotOrchestrator({
    store: store1,
    stateStore: stateStore1,
    provider: new MockEcoBotProvider([]),
    checkReady: () => 'OpenRouter is not configured yet. Add an API key in EcoBot Settings.',
  });

  const failOutcome = await unconfiguredOrch.sendUserMessage('Build a button');
  assert.equal(failOutcome.ok, false);
  assert.equal(stateStore1.getSnapshot().state, 'error');
  assert.equal(stateStore1.getSnapshot().activeTurnId, null);
  assert.ok(
    !seenStates1.some((entry) => entry.startsWith('thinking:')),
    'Unconfigured provider must never enter fake Thinking state',
  );

  const store2 = new DocumentStore();
  const stateStore2 = new EcoBotStateStore({
    enabled: true,
    provider: 'lmstudio',
    model: 'qwen2.5-coder',
    autonomy: 'full',
  });
  const statusLog: string[] = [];
  stateStore2.subscribe((snap) => {
    const entry = `${snap.state}:${snap.statusText}`;
    if (statusLog[statusLog.length - 1] !== entry) {
      statusLog.push(entry);
    }
  });

  const provider2 = new MockEcoBotProvider([
    [
      { type: 'thinking', text: 'Reasoning…' },
      {
        type: 'tool-calls',
        calls: [{ id: 'tc1', name: 'get_workspace_summary', args: {} }],
      },
      { type: 'done', fullText: '' },
    ],
    [
      { type: 'text-delta', delta: 'All set!' },
      { type: 'done', fullText: 'All set!' },
    ],
  ]);
  const orch2 = new EcoBotOrchestrator({
    store: store2,
    stateStore: stateStore2,
    provider: provider2,
  });

  const okOutcome = await orch2.sendUserMessage('Check my workspace');
  assert.equal(okOutcome.ok, true);
  assert.ok(
    statusLog.some((s) => s === 'thinking:Connecting to LM Studio…'),
    `Expected Connecting to LM Studio… in ${JSON.stringify(statusLog)}`,
  );
  assert.ok(
    statusLog.some((s) => s === 'thinking:Reasoning…'),
    `Expected Reasoning… in ${JSON.stringify(statusLog)}`,
  );
  assert.ok(
    statusLog.some((s) => s.startsWith('inspecting:')),
    `Expected inspecting tool mood in ${JSON.stringify(statusLog)}`,
  );
  assert.ok(
    statusLog.some((s) => s === 'thinking:Reviewed workspace · designing next step…'),
    `Expected contextual post-tool summary in ${JSON.stringify(statusLog)}`,
  );
  assert.ok(
    statusLog.some((s) => s === 'working:Writing reply…'),
    `Expected Writing reply… in ${JSON.stringify(statusLog)}`,
  );
  assert.equal(statusLog[statusLog.length - 1], 'done:Done');
});

test('EcoBotOrchestrator retryTurn after Stop clears the aborted placeholder text and streams fresh reply cleanly', async () => {
  const store = new DocumentStore();
  const stateStore = new EcoBotStateStore({
    enabled: true,
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    autonomy: 'full',
  });

  // First turn: executes a tool (so it has prior progress), then hangs on step 2 until user clicks Stop
  let stepCount = 0;
  const pauseThenResumeProvider = {
    id: 'pause-resume',
    name: 'Pause Resume Provider',
    async *runTurn() {
      stepCount += 1;
      if (stepCount === 1) {
        yield {
          type: 'tool-calls' as const,
          calls: [{ id: 'c_inspect', name: 'get_workspace_summary', args: {} }],
        };
        yield { type: 'done' as const, fullText: '' };
        return;
      }
      if (stepCount === 2) {
        await new Promise(() => {});
        return;
      }
      yield { type: 'text-delta' as const, delta: 'Finished building the hero section!' };
      yield { type: 'done' as const, fullText: 'Finished building the hero section!' };
    },
  };

  const orchestrator = new EcoBotOrchestrator({
    store,
    stateStore,
    provider: pauseThenResumeProvider,
  });

  const firstRun = orchestrator.sendUserMessage('Build a hero section');
  await new Promise((r) => setTimeout(r, 25));
  orchestrator.stopActiveTurn();
  await firstRun;

  const afterStopMsg = stateStore.getSnapshot().messages.find((m) => m.role === 'assistant');
  assert.ok(afterStopMsg !== undefined);
  assert.equal(afterStopMsg.aborted, true);
  assert.equal(afterStopMsg.text, 'Stopped by user.');

  // User clicks Continue / Retry -> aborted placeholder MUST be cleared immediately & NOT stay in final reply!
  const resumed = await orchestrator.retryTurn(afterStopMsg.turnId);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.text, 'Finished building the hero section!');
  const finalMsg = stateStore.getSnapshot().messages.find((m) => m.id === afterStopMsg.id);
  assert.equal(finalMsg?.text, 'Finished building the hero section!');
  assert.ok(!finalMsg?.text.includes('Stopped by user'));
});

test('Local LLM slow prompt prefill emits live elapsed progress without stalling and compacts tool schemas significantly', async () => {
  const {
    buildCompactLocalSystemPrompt,
    convertToolsToOpenAiSpec,
    runDirectLocalOpenAiTurn,
  } = await import('./localLlm');
  const { buildEcoBotSystemPrompt } = await import('./providers');
  const { createEcoBotToolRegistry } = await import('./tools');

  const fullSys = buildEcoBotSystemPrompt('en');
  const compactSys = buildCompactLocalSystemPrompt(fullSys);
  const decls = createEcoBotToolRegistry().map((t) => t.declaration);
  const fullSpec = convertToolsToOpenAiSpec(decls);
  const compactSpec = convertToolsToOpenAiSpec(decls, { compact: true });

  assert.equal(compactSpec.length, fullSpec.length, 'All tools must remain available for local LLMs');
  const beforeSize = fullSys.length + JSON.stringify(fullSpec).length;
  const afterSize = compactSys.length + JSON.stringify(compactSpec).length;
  assert.ok(afterSize < beforeSize * 0.65, `Expected compact local payload (${afterSize}) < 65% of full (${beforeSize})`);

  // Simulate LM Studio taking 160ms to prefill (longer than streamIdleTimeoutMs=80ms!)
  // while firstTokenTimeoutMs=500ms allows it to finish and progressHeartbeatMs=50ms emits live ticks.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(controller) {
          setTimeout(() => {
            controller.enqueue(
              encoder.encode('data: {"choices":[{"delta":{"content":"Prefill complete!"}}]}\n\ndata: [DONE]\n\n'),
            );
            controller.close();
          }, 160);
        },
      }),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    );
  }) as typeof fetch;

  try {
    const events = [];
    for await (const ev of runDirectLocalOpenAiTurn({
      request: {
        provider: 'lmstudio',
        model: 'qwen2.5-coder-7b',
        customBaseUrl: 'http://localhost:1234/v1',
        systemInstruction: fullSys,
        history: [{ role: 'user', text: 'Hello' }],
        tools: decls,
        signal: new AbortController().signal,
      },
      firstTokenTimeoutMs: 600,
      streamIdleTimeoutMs: 80,
      maxStepDurationMs: 2_000,
      progressHeartbeatMs: 50,
    })) {
      events.push(ev);
    }
    assert.ok(
      events.some((e) => e.type === 'thinking' && e.text?.startsWith('Processing prompt locally')),
      `Expected live prefill progress event in ${JSON.stringify(events)}`,
    );
    assert.ok(
      events.some((e) => e.type === 'done' && e.fullText === 'Prefill complete!'),
      `Expected completed response after slow prefill in ${JSON.stringify(events)}`,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('EcoBot Zero-Wipe Per-Tool Isolation: throwing or failing tools NEVER wipe prior canvas work', async () => {
  const { createEcoBotToolRegistry } = await import('./tools');
  const { createFrame } = await import('../scene/factory');
  const store = new DocumentStore();
  const stateStore = new EcoBotStateStore({ enabled: true, autonomy: 'full' });

  let artboardId = '';
  const throwingTool = {
    declaration: {
      name: 'explode_mid_edit',
      description: 'Mutates canvas then throws an error',
      category: 'design' as const,
      mutatesDocument: true,
      runningLabelEn: 'Running risky edit…',
      runningLabelFa: 'در حال ویرایش…',
      parameters: { type: 'object' as const, properties: {} },
    },
    execute: (ctx: { store: DocumentStore }) => {
      // Real partial mutation before throwing — should be cancelled ONLY for this failed tool
      ctx.store.add(
        createFrame({
          name: 'ShouldBeCancelledOnThrow',
          isArtboard: true,
          size: { width: 200, height: 200 },
        }),
        ctx.store.document.rootId,
      );
      throw new Error('Simulated crash inside tool');
    },
  };

  const provider = new MockEcoBotProvider([
    [
      {
        type: 'tool-calls',
        calls: [
          { id: 'z1', name: 'create_artboard', args: { name: 'LandingPage', width: 1440, height: 900 } },
        ],
      },
    ],
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      artboardId = String(toolTurn.results[0]!.data!.nodeId);
      return [
        {
          type: 'tool-calls',
          calls: [
            { id: 'z2', name: 'create_frame', args: { parentId: artboardId, name: 'HeroCard', width: 640, height: 320 } },
            { id: 'z3', name: 'explode_mid_edit', args: {} },
            { id: 'z4', name: 'create_text', args: { parentId: artboardId, name: 'Headline', text: 'Welcome', textAlign: 'justify' } },
          ],
        },
      ];
    },
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      assert.equal(toolTurn.results[0]!.ok, true, 'HeroCard should succeed');
      assert.equal(toolTurn.results[1]!.ok, false, 'explode_mid_edit should report error cleanly');
      assert.equal(toolTurn.results[2]!.ok, true, 'create_text with unsupported justify should clamp safely');
      return [{ type: 'done', fullText: 'Kept everything safe despite the tool error.' }];
    },
  ]);

  const orchestrator = new EcoBotOrchestrator({
    store,
    stateStore,
    provider,
    tools: [...createEcoBotToolRegistry(), throwingTool],
  });

  const outcome = await orchestrator.sendUserMessage('Build a landing page');
  assert.equal(outcome.ok, true);
  assert.equal(outcome.mutatedDocument, true);
  assert.ok(store.nodes[artboardId as NodeId], 'LandingPage artboard MUST remain committed');
  const rootChildren = store.nodes[store.document.rootId]!.children.map((id) => store.nodes[id]?.name);
  assert.deepEqual(
    rootChildren,
    ['LandingPage'],
    'Only the throwing tool partial artboard is rolled back; LandingPage survives!',
  );
  assert.equal(
    store.nodes[artboardId as NodeId]!.children.length,
    2,
    'Both HeroCard and Headline survive inside LandingPage!',
  );
});

test('EcoBot Agent Undo/Redo tools work mid-turn while preserving 1-click turn revert', async () => {
  const store = new DocumentStore();
  const stateStore = new EcoBotStateStore({ enabled: true, autonomy: 'full' });

  let boardId = '';
  const provider = new MockEcoBotProvider([
    [
      {
        type: 'tool-calls',
        calls: [
          { id: 'u1', name: 'create_artboard', args: { name: 'HeroBoard', width: 1200, height: 800 } },
        ],
      },
    ],
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      boardId = String(toolTurn.results[0]!.data!.nodeId);
      return [
        {
          type: 'tool-calls',
          calls: [
            { id: 'u2', name: 'create_frame', args: { parentId: boardId, name: 'AccidentalBox', width: 200, height: 200 } },
            { id: 'u3', name: 'undo_last_action', args: { steps: 1 } },
            { id: 'u4', name: 'create_frame', args: { parentId: boardId, name: 'IntendedHero', width: 900, height: 420 } },
          ],
        },
      ];
    },
    (req) => {
      const toolTurn = req.history[req.history.length - 1]!;
      assert.equal(toolTurn.role, 'tool');
      assert.equal(toolTurn.results[1]!.ok, true, 'undo_last_action MUST succeed mid-turn');
      assert.equal(toolTurn.results[1]!.data?.undoneSteps, 1);
      return [{ type: 'done', fullText: 'Undid AccidentalBox and created IntendedHero.' }];
    },
  ]);

  const orchestrator = new EcoBotOrchestrator({ store, stateStore, provider });
  const res = await orchestrator.sendUserMessage('Build hero and fix mistake');
  assert.equal(res.ok, true);
  assert.ok(store.nodes[boardId as NodeId]);
  const childNames = store.nodes[boardId as NodeId]!.children.map((id) => store.nodes[id]?.name);
  assert.deepEqual(childNames, ['IntendedHero'], 'AccidentalBox was undone cleanly mid-turn');

  // 1-click user Undo turn should undo HeroBoard + IntendedHero (net 2 steps) cleanly!
  assert.equal(orchestrator.revertLastTurn(), true);
  assert.equal(store.nodes[store.document.rootId]!.children.length, 0);
});

test('EcoBot Chronological Interleaved Timeline: preserves text -> tools -> text -> tools -> text order and morphs status labels', async () => {
  const store = new DocumentStore();
  const stateStore = new EcoBotStateStore({ enabled: true, autonomy: 'full' });

  const provider = new MockEcoBotProvider([
    [
      { type: 'text-delta', delta: 'حتما! بذار اول محیط پروژه رو بررسی کنم.' },
      {
        type: 'tool-calls',
        calls: [{ id: 's1', name: 'get_workspace_summary', args: {} }],
      },
      { type: 'done', fullText: 'حتما! بذار اول محیط پروژه رو بررسی کنم.' },
    ],
    [
      { type: 'text-delta', delta: 'عالیه، الان صفحه لندینگ و دکمه CTA رو می‌سازم.' },
      {
        type: 'tool-calls',
        calls: [
          { id: 's2', name: 'create_artboard', args: { name: 'Landing', width: 1440, height: 900 } },
          { id: 's3', name: 'upsert_variable', args: { name: 'BrandPurple', type: 'color', value: '#7C3AED' } },
        ],
      },
      { type: 'done', fullText: 'عالیه، الان صفحه لندینگ و دکمه CTA رو می‌سازم.' },
    ],
    [
      { type: 'text-delta', delta: 'لندینگ پیج آماده شد!' },
      { type: 'done', fullText: 'لندینگ پیج آماده شد!' },
    ],
  ]);

  const orchestrator = new EcoBotOrchestrator({ store, stateStore, provider });
  const outcome = await orchestrator.sendUserMessage('سلام یه لندینگ پیج بساز');
  assert.equal(outcome.ok, true);

  const snap = stateStore.getSnapshot();
  const assistantMsg = snap.messages.find((m) => m.role === 'assistant')!;
  const turnActs = snap.activities.filter((a) => a.turnId === assistantMsg.turnId);
  const resolved = resolveDisplaySegments(assistantMsg, turnActs);

  assert.deepEqual(
    resolved.map((s) => s.type),
    ['text', 'tools', 'text', 'tools', 'text'],
    'Segments MUST stay interleaved chronologically: text -> tools -> text -> tools -> text',
  );
  assert.equal(resolved[0]?.text, 'حتما! بذار اول محیط پروژه رو بررسی کنم.');
  assert.equal(resolved[1]?.activities?.length, 1);
  assert.equal(resolved[2]?.text, 'عالیه، الان صفحه لندینگ و دکمه CTA رو می‌سازم.');
  assert.equal(resolved[3]?.activities?.length, 2, 'Consecutive tools without intervening text merge into one block');
  assert.equal(resolved[4]?.text, 'لندینگ پیج آماده شد!');

  // Verify dynamic morphing status presentation (active vs settled)
  const settledGroup1 = describeToolGroupStatus(resolved[1]!.activities!, {
    isTailOfStreamingTurn: false,
  });
  assert.equal(settledGroup1.isActive, false);
  assert.equal(settledGroup1.label, 'Analyzed project environment');

  const settledGroup2 = describeToolGroupStatus(resolved[3]!.activities!, {
    isTailOfStreamingTurn: false,
  });
  assert.equal(settledGroup2.isActive, false);
  assert.equal(settledGroup2.label, 'Edited canvas design · 2 steps');

  const activeRunning = describeToolGroupStatus(
    [
      { ...resolved[3]!.activities![0]!, status: 'success' },
      { ...resolved[3]!.activities![1]!, toolName: 'update_node', status: 'running' },
    ],
    { isTailOfStreamingTurn: true, liveStatusText: 'Working…' },
  );
  assert.equal(activeRunning.isActive, true);
  assert.equal(activeRunning.label, 'Editing layer properties…');
});

test('EcoBot Behavior Control & Long-Task Cloud Reasoning: enforces clarifying questions on broad prompts and tolerates slow cloud reasoning', async () => {
  const { buildCompactLocalSystemPrompt } = await import('./localLlm');
  const { HttpProxyEcoBotProvider } = await import('./providers');

  // 1) System prompts (full & compact local) allow natural clarification on Turn 1 and enforce BUILD_NOW on follow-ups
  const fullPrompt = buildEcoBotSystemPrompt('auto', { allowDiscoveryQuestions: true });
  assert.match(fullPrompt, /Natural Clarification/i);
  assert.match(fullPrompt, /never paste a rigid boilerplate checklist/i);
  assert.match(fullPrompt, /Execute immediately WITHOUT asking questions/i);

  const buildNowPrompt = buildEcoBotSystemPrompt('auto', { allowDiscoveryQuestions: false });
  assert.match(buildNowPrompt, /\[EXECUTION_MODE: BUILD_NOW\]/);
  assert.match(buildNowPrompt, /DO NOT ask any clarifying questions/i);

  const compactPrompt = buildCompactLocalSystemPrompt(fullPrompt);
  assert.match(compactPrompt, /Clarify naturally/i);
  const compactBuildNow = buildCompactLocalSystemPrompt(buildNowPrompt);
  assert.match(compactBuildNow, /\[EXECUTION_MODE: BUILD_NOW\]/);

  // 2) Cloud provider waits through slow reasoning (> streamIdleTimeoutMs, < firstTokenTimeoutMs) with live heartbeats
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        setTimeout(() => {
          controller.enqueue(enc.encode('{"type":"thinking","text":"Reasoning with Gemini… (6s)"}\n'));
        }, 40);
        setTimeout(() => {
          controller.enqueue(enc.encode('{"type":"thinking","text":"Reasoning with Gemini… (12s)"}\n'));
        }, 90);
        setTimeout(() => {
          controller.enqueue(enc.encode('{"type":"text-delta","delta":"باشه، قبل از شروع ۳ سوال کوتاه دارم:"}\n'));
          controller.enqueue(enc.encode('{"type":"done","fullText":"باشه، قبل از شروع ۳ سوال کوتاه دارم:"}\n'));
          controller.close();
        }, 150);
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' },
    });
  }) as typeof fetch;

  try {
    const store = new DocumentStore();
    const stateStore = new EcoBotStateStore({ enabled: true, autonomy: 'full' });
    const seenStatuses: string[] = [];
    stateStore.subscribe((snap) => {
      if (seenStatuses[seenStatuses.length - 1] !== snap.statusText) {
        seenStatuses.push(snap.statusText);
      }
    });

    // streamIdleTimeoutMs = 70ms, maxStepDurationMs = 2000ms, firstTokenTimeoutMs = 500ms
    const orchestrator = new EcoBotOrchestrator({
      store,
      stateStore,
      provider: new HttpProxyEcoBotProvider('/api/ecobot/turn', undefined, 70, 2000, 500),
    });

    const res = await orchestrator.sendUserMessage('سلام میخوام برام یه لندینگ پیج حرفه‌ای بسازی');
    assert.equal(res.ok, true, `Slow cloud reasoning within firstTokenTimeoutMs must not time out: ${res.error ?? ''}`);
    assert.equal(res.text, 'باشه، قبل از شروع ۳ سوال کوتاه دارم:');
    assert.ok(
      seenStatuses.some((s) => s.includes('Reasoning with Gemini')),
      `Expected live elapsed reasoning status in ${JSON.stringify(seenStatuses)}`,
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('EcoBot Code Workspace Tools: inspect, switch format, write, patch, and reset code files live via bridge', async () => {
  const { generateCodeProject } = await import('../codegen/generator');
  const { mergeCodeBundleWithOverrides } = await import('../codegen/overrides');
  const store = new DocumentStore();
  const stateStore = new EcoBotStateStore({ enabled: true, autonomy: 'full' });

  let activeTab: 'design' | 'ecomotion' | 'ecoflow' | 'code' = 'design';
  let codeFormat: 'react-tailwind' | 'html-css-js' = 'react-tailwind';
  let overrides: Record<string, string> = {};
  let activeFilePath: string | null = 'src/App.tsx';

  const getMerged = () => {
    const base = generateCodeProject(store.document, { format: codeFormat, projectName: 'AgentCodeTest' });
    return mergeCodeBundleWithOverrides(base, overrides);
  };

  const bridge = {
    getActiveTab: () => activeTab,
    setActiveTab: (tab: 'design' | 'ecomotion' | 'ecoflow' | 'code') => {
      activeTab = tab;
    },
    getCodeState: () => {
      const merged = getMerged();
      return {
        format: codeFormat,
        activeFilePath,
        modifiedCount: merged.modifiedCount,
        files: merged.files.map((f) => ({
          path: f.path,
          language: f.language,
          content: f.content,
          lineCount: f.lineCount,
          modified: f.modified,
          added: f.added,
        })),
      };
    },
    setCodeFormat: (fmt: 'react-tailwind' | 'html-css-js') => {
      codeFormat = fmt;
      overrides = {};
      activeFilePath = fmt === 'html-css-js' ? 'index.html' : 'src/App.tsx';
    },
    writeCodeFile: (path: string, content: string, opts?: { readonly focusFile?: boolean }) => {
      overrides = { ...overrides, [path]: content };
      if (opts?.focusFile) activeFilePath = path;
    },
    resetCodeFiles: (path?: string) => {
      if (!path) {
        overrides = {};
      } else {
        const next = { ...overrides };
        delete next[path];
        overrides = next;
      }
    },
  };

  const provider = new MockEcoBotProvider([
    [
      {
        type: 'tool-calls',
        calls: [
          { id: 'cd1', name: 'switch_workspace_tab', args: { tab: 'code' } },
          { id: 'cd2', name: 'set_code_format', args: { format: 'html-css-js' } },
          { id: 'cd3', name: 'get_code_files', args: { paths: ['index.html'] } },
        ],
      },
    ],
    [
      {
        type: 'tool-calls',
        calls: [
          {
            id: 'cd4',
            name: 'patch_code_file',
            args: {
              path: 'index.html',
              search: '<main class="ec-app">',
              replace: '<main class="ec-app"><section class="hero-banner">Built by EcoBot</section>',
            },
          },
          {
            id: 'cd5',
            name: 'write_code_file',
            args: {
              path: 'styles.css',
              content: '.hero-banner { color: #a78bfa; font-weight: 700; }',
              openCodeTab: true,
            },
          },
        ],
      },
    ],
    [
      {
        type: 'tool-calls',
        calls: [{ id: 'cd6', name: 'reset_code_file', args: { path: 'styles.css' } }],
      },
    ],
    [{ type: 'done', fullText: 'Updated the Code workspace files and verified preview.' }],
  ]);

  const orchestrator = new EcoBotOrchestrator({ store, stateStore, provider, bridge });
  const res = await orchestrator.sendUserMessage('Edit the exported code directly');

  assert.equal(res.ok, true);
  assert.equal(activeTab, 'code');
  assert.equal(codeFormat, 'html-css-js');
  assert.ok(overrides['index.html']?.includes('Built by EcoBot'));
  assert.equal(overrides['styles.css'], undefined, 'reset_code_file should clear styles.css override');
  const finalMerged = getMerged();
  assert.equal(finalMerged.modifiedCount, 1);
  assert.ok(finalMerged.previewHtml.includes('Built by EcoBot'));
});

test('EcoBot Code-to-Design Tool: write_code_file + sync_code_to_design converts code edits into real native Design layers', async () => {
  const { createFrame } = await import('../scene/factory');
  const { generateCodeProject } = await import('../codegen/generator');
  const { mergeCodeBundleWithOverrides } = await import('../codegen/overrides');
  const store = new DocumentStore();
  const artboard = createFrame({
    name: 'LoginBoard',
    isArtboard: true,
    size: { width: 1280, height: 800 },
    fills: [{ type: 'solid', color: '#0B0D14', opacity: 1 }],
  });
  store.add(artboard, store.rootId);

  const stateStore = new EcoBotStateStore({
    enabled: true,
    autonomy: 'full',
    provider: 'gemini',
  });

  let activeTab: 'design' | 'ecomotion' | 'ecoflow' | 'code' = 'code';
  let codeFormat: 'react-tailwind' | 'html-css-js' = 'html-css-js';
  let overrides: Record<string, string> = {};

  const bridge = {
    getActiveTab: () => activeTab,
    setActiveTab: (t: 'design' | 'ecomotion' | 'ecoflow' | 'code') => {
      activeTab = t;
    },
    getCodeState: () => {
      const base = generateCodeProject(store.document, { format: codeFormat });
      const merged = mergeCodeBundleWithOverrides(base, overrides);
      return {
        format: codeFormat,
        activeFilePath: 'index.html',
        modifiedCount: merged.modifiedCount,
        files: merged.files.map((f) => ({
          path: f.path,
          language: f.language,
          content: f.content,
          lineCount: f.lineCount,
          modified: f.modified,
          added: f.added,
        })),
      };
    },
    setCodeFormat: (fmt: 'react-tailwind' | 'html-css-js') => {
      codeFormat = fmt;
    },
    writeCodeFile: (path: string, content: string) => {
      overrides = { ...overrides, [path]: content };
    },
    resetCodeFiles: (path?: string) => {
      if (!path) overrides = {};
    },
  };

  const customHtml = `<!doctype html><html><head><link rel="stylesheet" href="./styles.css" /></head><body>
    <main class="ec-app"><section class="ec-screen is-active">
      <div class="login-stage" data-node-id="${artboard.id}">
        <div class="login-card" aria-label="Login Card">
          <h1 class="login-title">Welcome Back</h1>
          <button class="login-btn" aria-label="Sign In Button">Sign In</button>
        </div>
      </div>
    </section></main>
  </body></html>`;
  const customCss = `
    .login-stage { width: 1280px; height: 800px; background: #09090B; }
    .login-card { left: 440px; top: 200px; width: 400px; height: 320px; background: #18181B; border-radius: 16px; }
    .login-title { left: 32px; top: 32px; width: 300px; height: 36px; font-size: 24px; color: #FFFFFF; }
    .login-btn { left: 32px; top: 220px; width: 336px; height: 48px; background: #7C3AED; border-radius: 10px; color: #FFFFFF; }
  `;

  const provider = new MockEcoBotProvider([
    [
      {
        type: 'tool-calls',
        calls: [
          { id: 'sc1', name: 'write_code_file', args: { path: 'index.html', content: customHtml } },
          { id: 'sc2', name: 'write_code_file', args: { path: 'styles.css', content: customCss } },
        ],
      },
    ],
    [
      {
        type: 'tool-calls',
        calls: [
          {
            id: 'sc3',
            name: 'sync_code_to_design',
            args: { mode: 'sync', targetArtboardId: artboard.id, openDesignTab: true },
          },
        ],
      },
    ],
    [{ type: 'done', fullText: 'Synced the login card from EcoCode onto your Design artboard.' }],
  ]);

  const orchestrator = new EcoBotOrchestrator({ store, stateStore, provider, bridge });
  const res = await orchestrator.sendUserMessage('Build a login card in code and sync it to the Design canvas');

  assert.equal(res.ok, true);
  assert.equal(activeTab, 'design', 'openDesignTab: true should return to Design');
  assert.equal(Object.keys(overrides).length, 0, 'Overrides should clear cleanly after sync');

  const syncedBoard = store.document.nodes[artboard.id] as FrameNode;
  const loginCard = syncedBoard.children
    .map((id) => store.document.nodes[id])
    .find((n) => n?.name === 'Login Card') as FrameNode | undefined;
  assert.ok(loginCard, 'Login Card Frame should exist on the Design artboard');
  assert.equal(loginCard.cornerRadius, 16);
  assert.ok(
    loginCard.children.some((id) => {
      const n = store.document.nodes[id];
      return n?.type === 'text' && n.text === 'Welcome Back';
    }),
    'Heading text should exist as a real TextNode inside Login Card',
  );
  assert.ok(
    loginCard.children.some((id) => store.document.nodes[id]?.name === 'Sign In Button'),
    'Sign In button should exist as a real FrameNode inside Login Card',
  );
});

test('EcoBot App-Engine Tools: documents new nodes and builds + simulates Real Login & Multi-Turn QA Bot with typing and mocked HTTP', async () => {
  const { createFrame, createText } = await import('../scene/factory');
  const { createEcoBotToolRegistry, findRegisteredTool } = await import('./tools');
  const prompt = buildEcoBotSystemPrompt('en');
  for (const needle of ['text-input', 'string-ops', 'http-fetch', 'json-parse', 'list-ops', 'Real Login', 'QA Bot']) {
    assert.ok(prompt.includes(needle), `System prompt should document ${needle}`);
  }

  // --- Scenario A: Real Login Form via EcoBot tools ---
  const loginStore = new DocumentStore();
  const loginScreen = loginStore.add(
    createFrame({ name: 'LoginScreen', isArtboard: true, size: { width: 390, height: 844 } }),
    loginStore.rootId,
  );
  const dashScreen = loginStore.add(
    createFrame({ name: 'DashboardScreen', isArtboard: true, position: { x: 500, y: 0 }, size: { width: 390, height: 844 } }),
    loginStore.rootId,
  );
  const emailBox = loginStore.add(createFrame({ name: 'EmailInput', position: { x: 24, y: 120 }, size: { width: 340, height: 44 } }), loginScreen.id);
  const passBox = loginStore.add(createFrame({ name: 'PasswordInput', position: { x: 24, y: 180 }, size: { width: 340, height: 44 } }), loginScreen.id);
  const signInBtn = loginStore.add(createFrame({ name: 'SignInBtn', position: { x: 24, y: 240 }, size: { width: 340, height: 48 } }), loginScreen.id);
  const statusLbl = loginStore.add(createText({ name: 'StatusLabel', text: 'Idle', position: { x: 24, y: 300 }, size: { width: 340, height: 28 } }), loginScreen.id);

  const registry = createEcoBotToolRegistry();
  const runTool = async (name: string, args: Record<string, unknown>) => {
    const tool = findRegisteredTool(registry, name)!;
    const res = await tool.execute({ store: loginStore, bridge: {} }, args, `call_${name}`);
    assert.equal(res.ok, true, `${name} failed: ${res.error ?? res.summary}`);
    return (res.data ?? {}) as Record<string, unknown>;
  };

  const nEmail = (await runTool('add_ecoflow_node', { kind: 'text-input', label: 'EmailField', config: { targetNodeId: 'EmailInput', inputType: 'email' } })).nodeId as string;
  const nPass = (await runTool('add_ecoflow_node', { kind: 'text-input', label: 'PassField', config: { targetNodeId: 'PasswordInput', inputType: 'password' } })).nodeId as string;
  const nBtn = (await runTool('add_ecoflow_node', { kind: 'layer-event', label: 'SignInClick', config: { targetNodeId: 'SignInBtn', event: 'click' } })).nodeId as string;
  const nCheckEmail = (await runTool('add_ecoflow_node', { kind: 'string-ops', label: 'CheckEmail', config: { op: 'contains', b: '@' } })).nodeId as string;
  // Verify '@' was NOT stripped or converted to NaN by numeric coercion!
  const emailNode = loginStore.document.ecoFlow?.nodes.find((n) => n.id === nCheckEmail);
  assert.equal(emailNode?.config.b, '@');

  const nCheckPass = (await runTool('add_ecoflow_node', { kind: 'string-ops', label: 'CheckPass', config: { op: 'minLength', minLength: '6' } })).nodeId as string;
  assert.equal(loginStore.document.ecoFlow?.nodes.find((n) => n.id === nCheckPass)?.config.op, 'min-length');
  assert.equal(loginStore.document.ecoFlow?.nodes.find((n) => n.id === nCheckPass)?.config.minLength, 6);

  const nErrText = (await runTool('add_ecoflow_node', { kind: 'set-text', label: 'ShowError', config: { targetNodeId: 'StatusLabel', text: 'Valid email with @ required' } })).nodeId as string;
  const nFetch = (await runTool('add_ecoflow_node', {
    kind: 'http-fetch',
    label: 'LoginAPI',
    config: { method: 'post', url: '/api/login', bodyTemplate: '{"email":"{bodyJson}"}' },
  })).nodeId as string;
  const nParse = (await runTool('add_ecoflow_node', { kind: 'json-parse', label: 'ParseToken', config: { path: 'token' } })).nodeId as string;
  const nNav = (await runTool('add_ecoflow_node', { kind: 'navigate', label: 'GoDash', config: { targetArtboardId: 'DashboardScreen' } })).nodeId as string;

  // Test semantic port aliases when connecting!
  await runTool('connect_ecoflow_ports', { fromNodeId: nBtn, fromPort: 'trigger', toNodeId: nCheckEmail, toPort: 'run' });
  await runTool('connect_ecoflow_ports', { fromNodeId: nEmail, fromPort: 'value', toNodeId: nCheckEmail, toPort: 'textA' });
  await runTool('connect_ecoflow_ports', { fromNodeId: nCheckEmail, fromPort: 'false', toNodeId: nErrText, toPort: 'run' });
  await runTool('connect_ecoflow_ports', { fromNodeId: nCheckEmail, fromPort: 'true', toNodeId: nCheckPass, toPort: 'run' });
  await runTool('connect_ecoflow_ports', { fromNodeId: nPass, fromPort: 'text', toNodeId: nCheckPass, toPort: 'a' });
  await runTool('connect_ecoflow_ports', { fromNodeId: nCheckPass, fromPort: 'ifTrue', toNodeId: nFetch, toPort: 'fetch' });
  await runTool('connect_ecoflow_ports', { fromNodeId: nEmail, fromPort: 'text', toNodeId: nFetch, toPort: 'payload' });
  await runTool('connect_ecoflow_ports', { fromNodeId: nFetch, fromPort: 'success', toNodeId: nParse, toPort: 'parse' });
  await runTool('connect_ecoflow_ports', { fromNodeId: nFetch, fromPort: 'body', toNodeId: nParse, toPort: 'data' });
  await runTool('connect_ecoflow_ports', { fromNodeId: nParse, fromPort: 'done', toNodeId: nNav, toPort: 'run' });

  // Invalid email stops on LoginScreen with validation text
  const badSim = await runTool('simulate_ecoflow_interaction', {
    startArtboardId: loginScreen.id,
    steps: [
      { kind: 'type', targetNodeId: emailBox.id, text: 'invalid-email' },
      { kind: 'type', targetNodeId: passBox.id, text: 'secret123' },
      { kind: 'click', targetNodeId: signInBtn.id },
    ],
    inspectNodeIds: [statusLbl.id],
  });
  assert.equal(badSim.activeArtboardId, loginScreen.id);
  assert.equal((badSim.inspected as Record<string, { text: string }>)[statusLbl.id]?.text, 'Valid email with @ required');
  assert.equal((badSim.fetchRequests as unknown[]).length, 0);

  // Valid email + password hits mockFetchResponses and navigates to DashboardScreen!
  const goodSim = await runTool('simulate_ecoflow_interaction', {
    startArtboardId: loginScreen.id,
    steps: [
      { kind: 'type', targetNodeId: 'EmailInput', text: 'sara@ecocore.ai' },
      { kind: 'type', targetNodeId: 'PasswordInput', text: 'secret123' },
      { kind: 'click', targetNodeId: 'SignInBtn' },
    ],
    mockFetchResponses: {
      '/api/login': { status: 200, ok: true, body: { token: 'jwt-ok-777' } },
    },
  });
  assert.equal(goodSim.activeArtboardId, dashScreen.id);
  assert.equal((goodSim.fetchRequests as Record<string, unknown>[]).length, 1);
  assert.equal((goodSim.jsonResults as Record<string, { value: string }>)[nParse]?.value, 'jwt-ok-777');

  // --- Scenario B: Multi-Turn QA Bot Chat via simulate_ecoflow_interaction ---
  const qaStore = new DocumentStore();
  const qaBoard = qaStore.add(
    createFrame({ name: 'QAChat', isArtboard: true, size: { width: 400, height: 700 } }),
    qaStore.rootId,
  );
  const qBox = qaStore.add(createFrame({ name: 'PromptBox', position: { x: 20, y: 620 }, size: { width: 280, height: 44 } }), qaBoard.id);
  const qBtn = qaStore.add(createFrame({ name: 'AskBtn', position: { x: 310, y: 620 }, size: { width: 70, height: 44 } }), qaBoard.id);
  const qLog = qaStore.add(createText({ name: 'ChatLog', text: '', position: { x: 20, y: 20 }, size: { width: 360, height: 580 } }), qaBoard.id);

  const runQa = async (name: string, args: Record<string, unknown>) => {
    const tool = findRegisteredTool(registry, name)!;
    const res = await tool.execute({ store: qaStore, bridge: {} }, args, `qa_${name}`);
    assert.equal(res.ok, true, `${name} failed: ${res.error ?? res.summary}`);
    return (res.data ?? {}) as Record<string, unknown>;
  };

  const qInput = (await runQa('add_ecoflow_node', { kind: 'text-input', config: { targetNodeId: qBox.id, submitOnEnter: true } })).nodeId as string;
  const qClick = (await runQa('add_ecoflow_node', { kind: 'layer-event', config: { targetNodeId: qBtn.id, event: 'click' } })).nodeId as string;
  const qValid = (await runQa('add_ecoflow_node', { kind: 'string-ops', config: { op: 'not-empty' } })).nodeId as string;
  const qListUser = (await runQa('add_ecoflow_node', { kind: 'list-ops', config: { op: 'push', listKey: 'botHistory', itemTemplate: 'U: {item}' } })).nodeId as string;
  const qApi = (await runQa('add_ecoflow_node', { kind: 'http-fetch', config: { method: 'POST', url: '/api/qa-bot', bodyTemplate: '{"q":"{bodyJson}"}' } })).nodeId as string;
  const qJson = (await runQa('add_ecoflow_node', { kind: 'json-parse', config: { path: 'answer' } })).nodeId as string;
  const qListBot = (await runQa('add_ecoflow_node', { kind: 'list-ops', config: { op: 'push', listKey: 'botHistory', itemTemplate: 'B: {item}' } })).nodeId as string;
  const qText = (await runQa('add_ecoflow_node', { kind: 'set-text', config: { targetNodeId: qLog.id, text: '{value}' } })).nodeId as string;

  await runQa('connect_ecoflow_ports', { fromNodeId: qClick, fromPort: 'trigger', toNodeId: qValid, toPort: 'run' });
  await runQa('connect_ecoflow_ports', { fromNodeId: qInput, fromPort: 'text', toNodeId: qValid, toPort: 'a' });
  await runQa('connect_ecoflow_ports', { fromNodeId: qValid, fromPort: 'ifTrue', toNodeId: qListUser, toPort: 'push' });
  await runQa('connect_ecoflow_ports', { fromNodeId: qInput, fromPort: 'text', toNodeId: qListUser, toPort: 'item' });
  await runQa('connect_ecoflow_ports', { fromNodeId: qValid, fromPort: 'ifTrue', toNodeId: qApi, toPort: 'send' });
  await runQa('connect_ecoflow_ports', { fromNodeId: qInput, fromPort: 'text', toNodeId: qApi, toPort: 'body' });
  await runQa('connect_ecoflow_ports', { fromNodeId: qApi, fromPort: 'onFinally', toNodeId: qInput, toPort: 'clear' });
  await runQa('connect_ecoflow_ports', { fromNodeId: qApi, fromPort: 'onSuccess', toNodeId: qJson, toPort: 'run' });
  await runQa('connect_ecoflow_ports', { fromNodeId: qApi, fromPort: 'response', toNodeId: qJson, toPort: 'json' });
  await runQa('connect_ecoflow_ports', { fromNodeId: qJson, fromPort: 'done', toNodeId: qListBot, toPort: 'push' });
  await runQa('connect_ecoflow_ports', { fromNodeId: qJson, fromPort: 'value', toNodeId: qListBot, toPort: 'item' });
  await runQa('connect_ecoflow_ports', { fromNodeId: qListBot, fromPort: 'onChange', toNodeId: qText, toPort: 'run' });
  await runQa('connect_ecoflow_ports', { fromNodeId: qListBot, fromPort: 'joined', toNodeId: qText, toPort: 'value' });

  const qaSim = await runQa('simulate_ecoflow_interaction', {
    steps: [
      { kind: 'type', targetNodeId: qBox.id, text: 'Hello EcoBot?' },
      { kind: 'click', targetNodeId: qBtn.id },
      { kind: 'type', targetNodeId: qBox.id, text: 'Status?' },
      { kind: 'click', targetNodeId: qBtn.id },
    ],
    mockFetchResponses: {
      '/api/qa-bot': { status: 200, ok: true, body: { answer: 'Online!' } },
    },
    inspectNodeIds: [qLog.id],
  });

  assert.equal(qaSim.unhandledClickCount, 0);
  assert.deepEqual((qaSim.lists as Record<string, string[]>).botHistory, [
    'U: Hello EcoBot?',
    'B: Online!',
    'U: Status?',
    'B: Online!',
  ]);
  assert.equal(
    (qaSim.inspected as Record<string, { text: string }>)[qLog.id]?.text,
    'U: Hello EcoBot?\nB: Online!\nU: Status?\nB: Online!',
  );
  assert.equal((qaSim.textInputs as Record<string, string>)[qInput], '');
});

test('EcoBot Interleaved Thinking Blocks: emits separate Thinking blocks before and after tools without merging', async () => {
  const store = new DocumentStore();
  const stateStore = new EcoBotStateStore({ enabled: true, autonomy: 'full' });

  const provider = new MockEcoBotProvider([
    [
      { type: 'thinking', text: 'First I should inspect the project summary.' },
      { type: 'text-delta', delta: 'بذار اول پروژه رو بررسی کنم.' },
      {
        type: 'tool-calls',
        calls: [{ id: 't1', name: 'get_workspace_summary', args: {} }],
      },
      { type: 'done', fullText: 'بذار اول پروژه رو بررسی کنم.' },
    ],
    [
      { type: 'thinking', text: 'Now that I know the project name, I can reply clearly.' },
      { type: 'text-delta', delta: 'پروژه آماده است!' },
      { type: 'done', fullText: 'پروژه آماده است!' },
    ],
  ]);

  const orchestrator = new EcoBotOrchestrator({ store, stateStore, provider });
  const outcome = await orchestrator.sendUserMessage('بررسی کن');
  assert.equal(outcome.ok, true);

  const snap = stateStore.getSnapshot();
  const assistantMsg = snap.messages.find((m) => m.role === 'assistant')!;
  const turnActs = snap.activities.filter((a) => a.turnId === assistantMsg.turnId);
  const resolved = resolveDisplaySegments(assistantMsg, turnActs);

  assert.deepEqual(
    resolved.map((s) => s.type),
    ['thinking', 'text', 'tools', 'thinking', 'text'],
  );
  assert.equal(resolved[0]?.text, 'First I should inspect the project summary.');
  assert.equal(resolved[0]?.active, false);
  assert.equal(resolved[3]?.text, 'Now that I know the project name, I can reply clearly.');
  assert.equal(resolved[3]?.active, false);
  assert.notEqual(resolved[0]?.id, resolved[3]?.id);

  // Legacy saved message with only thinkingText still resolves a thinking block at top
  const legacyResolved = resolveDisplaySegments(
    {
      ...assistantMsg,
      segments: [{ id: 'legacy_txt', type: 'text', text: 'Hello' }],
      thinkingText: 'Legacy thought',
    },
    [],
  );
  assert.deepEqual(
    legacyResolved.map((s) => s.type),
    ['thinking', 'text'],
  );
  assert.equal(legacyResolved[0]?.text, 'Legacy thought');
});

test('EcoBot Project Awareness & Export Tool: reads real project name/recent projects and exports to requested folder', async () => {
  const { createEcoBotToolRegistry, findRegisteredTool } = await import('./tools');
  const store = new DocumentStore();
  let capturedExportReq: EcoBotExportRequest | null = null;
  const bridge = {
    getProjectInfo: () => ({
      name: 'Nilofar',
      fileName: 'Nilofar.studio',
      documentName: 'Untitled',
      isDirty: true,
      isDesktopApp: true,
    }),
    listRecentProjects: async () => [
      {
        id: 'rec-1',
        name: 'Nilofar',
        fileName: 'Nilofar.studio',
        lastOpenedAt: 1000,
        lastSavedAt: 900,
        state: 'ready',
      },
      {
        id: 'rec-2',
        name: 'Shop UI',
        fileName: 'Shop UI.studio',
        lastOpenedAt: 800,
        lastSavedAt: 700,
        state: 'ready',
      },
    ],
    exportProject: async (req: EcoBotExportRequest) => {
      capturedExportReq = req;
      return {
        ok: true,
        mode: 'native-folder' as const,
        outputDir: String(req.outputDir ?? 'Desktop'),
        files: [{ fileName: 'Artboard-1.png', bytes: 12345, format: 'png' as const }],
      };
    },
  };

  const registry = createEcoBotToolRegistry();
  const summaryRes = await findRegisteredTool(registry, 'get_workspace_summary')!.execute(
    { store, bridge },
    {},
    'c_sum',
  );
  assert.equal(summaryRes.ok, true);
  assert.equal(summaryRes.data?.projectName, 'Nilofar');
  assert.equal(summaryRes.data?.projectFileName, 'Nilofar.studio');
  assert.equal(summaryRes.data?.isDirty, true);

  const listRes = await findRegisteredTool(registry, 'list_projects')!.execute(
    { store, bridge },
    {},
    'c_list',
  );
  assert.equal(listRes.ok, true);
  assert.equal((listRes.data?.recentProjects as unknown[]).length, 2);

  const expRes = await findRegisteredTool(registry, 'export_project')!.execute(
    { store, bridge },
    { format: 'png', scale: 2, transparent: true, outputDir: 'Desktop/Exports' },
    'c_exp',
  );
  assert.equal(expRes.ok, true);
  assert.ok(capturedExportReq !== null);
  const req = capturedExportReq as EcoBotExportRequest;
  assert.equal(req.format, 'png');
  assert.equal(req.scale, 2);
  assert.equal(req.transparent, true);
  assert.equal(req.outputDir, 'Desktop/Exports');
  assert.equal(expRes.data?.outputDir, 'Desktop/Exports');
});
