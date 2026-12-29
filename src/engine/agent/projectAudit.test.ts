import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DocumentStore } from '../document/store';
import {
  createEcoFlowNode,
  createEmptyEcoFlowGraph,
} from '../prototype/ecoflow';
import {
  createFrame,
  createImage,
  createRect,
  createText,
} from '../scene/factory';
import type { NodeId } from '../scene/ids';
import { EcoBotOrchestrator } from './orchestrator';
import { auditProject } from './projectAudit';
import { MockEcoBotProvider } from './providers';
import { EcoBotStateStore } from './stateMachine';
import { createEcoBotToolRegistry, findRegisteredTool } from './tools';
import type { EcoBotWorkspaceBridge } from './types';

function makeStore(): DocumentStore {
  return new DocumentStore();
}

describe('projectAudit — unified deterministic auditor', () => {
  it('passes cleanly on a well-formed document across all 4 domains', () => {
    const store = makeStore();
    const board = store.add(
      createFrame({ name: 'Home', size: { width: 800, height: 600 }, clipsContent: true }),
      store.document.rootId,
    );
    store.add(
      createRect({
        name: 'Card',
        position: { x: 40, y: 40 },
        size: { width: 200, height: 120 },
      }),
      board.id,
    );
    store.add(
      createText({
        name: 'Title',
        text: 'Hello',
        fontSize: 20,
        position: { x: 60, y: 60 },
        size: { width: 140, height: 32 },
      }),
      board.id,
    );

    const report = auditProject(store.document, {
      codeFiles: [
        {
          path: 'index.html',
          language: 'html',
          content: '<!doctype html><html><body><div data-node-id="a">Hi</div></body></html>',
          lineCount: 1,
          modified: false,
          added: false,
        },
        {
          path: 'styles.css',
          language: 'css',
          content: '.card { color: #fff; }',
          lineCount: 1,
          modified: false,
          added: false,
        },
        {
          path: 'script.js',
          language: 'javascript',
          content: 'const greet = () => { return "ok"; };',
          lineCount: 1,
          modified: false,
          added: false,
        },
      ],
    });

    assert.equal(report.ok, true);
    assert.equal(report.counts.total, 0);
  });

  it('catches Design issues: empty artboard, invalid size, missing image asset, clipping, outside bounds, duplicates', () => {
    const store = makeStore();
    store.add(
      createFrame({ name: 'Empty Board', size: { width: 400, height: 300 } }),
      store.document.rootId,
    );
    const board = store.add(
      createFrame({ name: 'Main', size: { width: 400, height: 300 }, clipsContent: true }),
      store.document.rootId,
    );
    store.add(
      createRect({ name: 'BadRect', size: { width: 0, height: 40 } }),
      board.id,
    );
    store.add(
      createImage({ name: 'EmptyImg', src: '', size: { width: 100, height: 100 } }),
      board.id,
    );
    store.add(
      createImage({
        name: 'MissingAssetImg',
        assetId: 'sha256:gone',
        size: { width: 100, height: 100 },
      }),
      board.id,
    );
    store.add(
      createText({
        name: 'ClippedText',
        text: 'Hello World',
        fontSize: 24,
        size: { width: 120, height: 8 },
      }),
      board.id,
    );
    store.add(
      createRect({
        name: 'OutsideBox',
        position: { x: 900, y: 900 },
        size: { width: 60, height: 60 },
      }),
      board.id,
    );
    store.add(
      createRect({
        name: 'Dup A',
        position: { x: 10, y: 10 },
        size: { width: 50, height: 50 },
      }),
      board.id,
    );
    store.add(
      createRect({
        name: 'Dup B',
        position: { x: 10, y: 10 },
        size: { width: 50, height: 50 },
      }),
      board.id,
    );

    const report = auditProject(store.document, {
      domains: ['design'],
      hasAsset: () => false,
    });
    const codes = new Set(report.issues.map((i) => i.code));
    assert.equal(report.ok, false);
    assert.ok(codes.has('EMPTY_ARTBOARD'));
    assert.ok(codes.has('INVALID_NODE_SIZE'));
    assert.ok(codes.has('IMAGE_MISSING_SOURCE'));
    assert.ok(codes.has('IMAGE_ASSET_MISSING'));
    assert.ok(codes.has('TEXT_HEIGHT_CLIPPED'));
    assert.ok(codes.has('NODE_OUTSIDE_CLIPPING_PARENT'));
    assert.ok(codes.has('DUPLICATE_OVERLAPPING_SIBLING'));
  });

  it('catches EcoMotion issues: invalid duration, deleted track/hit targets, empty clip, nested click conflict, invisible trigger', () => {
    const store = makeStore();
    const board = store.add(
      createFrame({ name: 'Stage', size: { width: 400, height: 300 } }),
      store.document.rootId,
    );
    const parent = store.add(
      createFrame({
        name: 'ParentBtn',
        size: { width: 120, height: 50 },
        motion: {
          trigger: 'click',
          mode: 'toggle',
          keyframes: [],
          clips: [
            {
              id: 'clip-parent',
              name: 'Parent Click',
              trigger: 'click',
              mode: 'toggle',
              keyframes: [],
              durationMs: -100,
              hitTargetNodeId: 'deleted_hit' as NodeId,
              channelTracks: [
                {
                  id: 'tr1',
                  nodeId: 'deleted_node' as NodeId,
                  channel: 'opacity',
                  keyframes: [{ id: 'k1', timeMs: 0, value: 1, easing: 'linear' }],
                },
                {
                  id: 'tr2',
                  nodeId: 'deleted_node' as NodeId,
                  channel: 'opacity',
                  keyframes: [{ id: 'k2', timeMs: 100, value: 0, easing: 'linear' }],
                },
              ],
            },
          ],
        },
      }),
      board.id,
    );
    store.add(
      createRect({
        name: 'ChildBtn',
        opacity: 0,
        size: { width: 40, height: 40 },
        motion: {
          trigger: 'click',
          mode: 'toggle',
          keyframes: [],
          clips: [
            {
              id: 'clip-child',
              name: 'Empty Child Clip',
              trigger: 'click',
              mode: 'toggle',
              keyframes: [],
            },
          ],
        },
      }),
      parent.id,
    );

    const report = auditProject(store.document, { domains: ['ecomotion'] });
    const codes = new Set(report.issues.map((i) => i.code));
    assert.equal(report.ok, false);
    assert.ok(codes.has('MOTION_INVALID_DURATION'));
    assert.ok(codes.has('MOTION_DELETED_HIT_TARGET'));
    assert.ok(codes.has('MOTION_DELETED_TRACK_NODE'));
    assert.ok(codes.has('MOTION_DUPLICATE_CHANNEL_TRACK'));
    assert.ok(codes.has('MOTION_EMPTY_CLIP'));
    assert.ok(codes.has('MOTION_NESTED_CLICK_CONFLICT'));
    assert.ok(codes.has('MOTION_INVISIBLE_TRIGGER'));
  });

  it('catches EcoFlow issues: dangling edges, invalid ports, deleted refs, unwired nodes, cycles, duplicate cards', () => {
    const store = makeStore();
    const graph = createEmptyEcoFlowGraph();
    const n1 = createEcoFlowNode('set-text', 0, 0, { targetNodeId: 'missing_layer' });
    const n2 = createEcoFlowNode('condition', 260, 0, { variableId: 'missing_var' });
    const n3 = createEcoFlowNode('counter', 520, 0, {});
    const n4 = createEcoFlowNode('ecomotion-card', 0, 220, { sourceNodeId: 'missing_src' });
    const n5 = createEcoFlowNode('ecomotion-card', 260, 220, { sourceNodeId: 'missing_src' });
    const n6 = createEcoFlowNode('navigate', 520, 220, { targetArtboardId: 'missing_board' });
    const ecoFlow = {
      ...graph,
      nodes: [n1, n2, n3, n4, n5, n6],
      edges: [
        {
          id: 'e-dangling',
          fromNodeId: n1.id,
          fromPort: 'done',
          toNodeId: 'ghost-node',
          toPort: 'run',
        },
        {
          id: 'e-badport',
          fromNodeId: n1.id,
          fromPort: 'nonexistent',
          toNodeId: n2.id,
          toPort: 'evaluate',
        },
        {
          id: 'e-cycle-1',
          fromNodeId: n2.id,
          fromPort: 'ifTrue',
          toNodeId: n3.id,
          toPort: 'inc',
        },
        {
          id: 'e-cycle-2',
          fromNodeId: n3.id,
          fromPort: 'onChange',
          toNodeId: n2.id,
          toPort: 'evaluate',
        },
      ],
    };
    store.setEcoFlowGraph(ecoFlow, 'Seed broken graph');

    const report = auditProject(store.document, { domains: ['ecoflow'] });
    const codes = new Set(report.issues.map((i) => i.code));
    assert.equal(report.ok, false);
    assert.ok(codes.has('ECOFLOW_DANGLING_EDGE'));
    assert.ok(codes.has('ECOFLOW_INVALID_PORT'));
    assert.ok(codes.has('ECOFLOW_DELETED_TARGET_NODE'));
    assert.ok(codes.has('ECOFLOW_DELETED_VARIABLE'));
    assert.ok(codes.has('ECOFLOW_DELETED_SOURCE_NODE'));
    assert.ok(codes.has('ECOFLOW_DELETED_TARGET_ARTBOARD'));
    assert.ok(codes.has('ECOFLOW_DUPLICATE_MOTION_CARD'));
    assert.ok(codes.has('ECOFLOW_IMMEDIATE_CYCLE'));
    assert.ok(codes.has('ECOFLOW_UNWIRED_NODES'));
  });

  it('catches EcoCode issues: syntax balance, HTML mismatch, missing asset, blob URL, duplicate data-node-id', () => {
    const store = makeStore();
    const report = auditProject(store.document, {
      domains: ['ecocode'],
      codeFiles: [
        {
          path: 'index.html',
          language: 'html',
          content:
            '<!doctype html><html><body><div data-node-id="x"><span data-node-id="x">Hi</div><img src="./assets/missing.png" /></body></html>',
          lineCount: 1,
          modified: true,
          added: false,
        },
        {
          path: 'styles.css',
          language: 'css',
          content: '.hero { color: red;',
          lineCount: 1,
          modified: true,
          added: false,
        },
        {
          path: 'script.js',
          language: 'javascript',
          content: 'const url = "blob:http://localhost/123"; function f( { return 1; }',
          lineCount: 1,
          modified: true,
          added: false,
        },
      ],
    });

    const codes = new Set(report.issues.map((i) => i.code));
    assert.equal(report.ok, false);
    assert.ok(codes.has('ECOCODE_HTML_TAG'));
    assert.ok(codes.has('ECOCODE_CSS_SYNTAX'));
    assert.ok(codes.has('ECOCODE_SCRIPT_SYNTAX'));
    assert.ok(codes.has('ECOCODE_MISSING_ASSET_FILE'));
    assert.ok(codes.has('ECOCODE_STALE_BLOB_URL'));
    assert.ok(codes.has('ECOCODE_DUPLICATE_NODE_ID'));
  });
});

describe('EcoBot tools: audit_project & render_code_asset', () => {
  it('executes audit_project using bridge code files and hasAsset', async () => {
    const store = makeStore();
    const board = store.add(createFrame({ name: 'B', size: { width: 300, height: 200 } }), store.document.rootId);
    store.add(createImage({ name: 'Broken', assetId: 'sha256:nope', size: { width: 100, height: 100 } }), board.id);
    const registry = createEcoBotToolRegistry();
    const tool = findRegisteredTool(registry, 'audit_project')!;
    assert.ok(tool);
    const res = await tool.execute(
      {
        store,
        bridge: { hasAsset: () => false },
      },
      { domains: ['design'] },
      'c1',
    );
    assert.equal(res.ok, true);
    assert.equal(res.data?.ok, false);
    assert.ok(Number((res.data?.counts as { error: number }).error) >= 1);
  });

  it('executes render_code_asset for background, center, and library-only placements', async () => {
    const store = makeStore();
    const board = store.add(
      createFrame({ name: 'Poster', size: { width: 800, height: 600 } }),
      store.document.rootId,
    );
    store.add(createText({ name: 'Headline', text: 'Aurora' }), board.id);

    const calls: string[] = [];
    const bridge: EcoBotWorkspaceBridge = {
      renderCodeAsset: async (req) => {
        calls.push(`${req.name}:${req.mode}:${req.width}x${req.height}`);
        return {
          ok: true,
          assetId: `sha256:${calls.length}`,
          name: req.name,
          mime: 'image/png',
          width: req.width * req.scale,
          height: req.height * req.scale,
          byteLength: 4096,
          addedToLibrary: true,
        };
      },
    };

    const registry = createEcoBotToolRegistry();
    const tool = findRegisteredTool(registry, 'render_code_asset')!;
    assert.ok(tool);

    const bgRes = await tool.execute(
      { store, bridge },
      { name: 'Night Sky', mode: 'svg', code: '<svg></svg>', placement: 'background' },
      'r1',
    );
    assert.equal(bgRes.ok, true);
    assert.equal(store.nodes[board.id]!.children[0], bgRes.data?.placedNodeId);

    const libRes = await tool.execute(
      { store, bridge },
      { name: 'Moon Texture', mode: 'html', code: '<canvas></canvas>', width: 256, height: 256, placement: 'library-only' },
      'r2',
    );
    assert.equal(libRes.ok, true);
    assert.equal(libRes.data?.placedNodeId, null);
    assert.equal(store.nodes[board.id]!.children.length, 2);

    const badMode = await tool.execute(
      { store, bridge },
      { name: 'Bad', mode: 'python', code: 'print(1)' },
      'r3',
    );
    assert.equal(badMode.ok, false);
  });
});

describe('EcoBotOrchestrator Quality Gate', () => {
  it('triggers exactly 1 repair pass on newly introduced errors and stops without looping', async () => {
    const store = makeStore();
    const board = store.add(
      createFrame({ name: 'Home', size: { width: 400, height: 300 } }),
      store.document.rootId,
    );
    // Pre-existing error should NOT trigger a quality gate retry by itself
    store.add(createImage({ name: 'OldBroken', src: '', size: { width: 50, height: 50 } }), board.id);

    const stateStore = new EcoBotStateStore({ enabled: true, autonomy: 'full' });
    const provider = new MockEcoBotProvider([
      // Turn 1: create an invalid-size rect (newly introduced error)
      [
        {
          type: 'tool-calls',
          calls: [
            {
              id: 'tc1',
              name: 'make_zero_rect',
              args: {},
            },
          ],
        },
      ],
      // Turn 2: model attempts to finish while ZeroRect error still exists -> Quality Gate intercepts!
      [{ type: 'done', fullText: 'Done!' }],
      // Turn 3 (repair pass #1): model STILL does not fix it -> Quality Gate stops cleanly (max 1 retry)
      [{ type: 'done', fullText: 'Still done.' }],
    ]);

    const brokenTool = {
      declaration: {
        name: 'make_zero_rect',
        category: 'design' as const,
        description: 'Creates a zero-width rect for testing quality gate',
        mutatesDocument: true,
        runningLabelFa: 'در حال ساخت…',
        runningLabelEn: 'Creating…',
        parameters: { type: 'object' as const, properties: {} },
      },
      execute: (ctx: { store: DocumentStore }, _args: Readonly<Record<string, unknown>>, callId: string) => {
        ctx.store.add(
          createRect({ name: 'ZeroRect', size: { width: 0, height: 40 } }),
          board.id,
        );
        return { callId, name: 'make_zero_rect', ok: true, summary: 'Added ZeroRect' };
      },
    };

    const orchestrator = new EcoBotOrchestrator({
      store,
      stateStore,
      provider,
      tools: [brokenTool],
      runQualityGate: true,
    });

    const outcome = await orchestrator.sendUserMessage('Add a box');
    assert.equal(outcome.ok, true);
    assert.equal(provider.receivedRequests.length, 3);
    const gateMsg = provider.receivedRequests[2]!.history.find(
      (h) => h.role === 'user' && h.text.includes('[Quality Gate]'),
    );
    assert.ok(gateMsg, 'Expected Quality Gate diagnostic message before repair pass');
    assert.ok(
      gateMsg.role === 'user' && gateMsg.text.includes('INVALID_NODE_SIZE'),
      'Expected newly introduced INVALID_NODE_SIZE in Quality Gate message',
    );
    assert.ok(
      gateMsg.role === 'user' && !gateMsg.text.includes('IMAGE_MISSING_SOURCE'),
      'Pre-existing IMAGE_MISSING_SOURCE should NOT trigger Quality Gate retry',
    );
    const activities = stateStore.getSnapshot().activities;
    assert.ok(activities.some((a) => a.label.includes('Quality gate: fixing')));
    assert.ok(activities.some((a) => a.label.includes('remain')));
  });

  it('passes immediately without retry when no new errors are introduced', async () => {
    const store = makeStore();
    const board = store.add(
      createFrame({ name: 'Home', size: { width: 400, height: 300 } }),
      store.document.rootId,
    );
    const stateStore = new EcoBotStateStore({ enabled: true, autonomy: 'full' });
    const provider = new MockEcoBotProvider([
      [
        {
          type: 'tool-calls',
          calls: [
            {
              id: 'tc1',
              name: 'create_shape',
              args: { shape: 'rect', parent_id: board.id, name: 'GoodRect', width: 120, height: 60 },
            },
          ],
        },
      ],
      [{ type: 'done', fullText: 'All set!' }],
    ]);

    const orchestrator = new EcoBotOrchestrator({
      store,
      stateStore,
      provider,
      runQualityGate: true,
    });

    const outcome = await orchestrator.sendUserMessage('Add a good box');
    assert.equal(outcome.ok, true);
    assert.equal(provider.receivedRequests.length, 2);
    assert.ok(
      !stateStore.getSnapshot().activities.some((a) => a.label.includes('Quality gate')),
      'Clean turns should stay silent without extra Quality Gate activity noise',
    );
  });
});
