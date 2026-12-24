import assert from 'node:assert/strict';
import test from 'node:test';
import { DocumentStore } from '../document/store';
import { auditEcoFlowGraph } from '../prototype/ecoflowLayout';
import type { NodeId } from '../scene/ids';
import {
  normalizeColorValue,
  parseBooleanValue,
  parseNumericValue,
  parseToolArgumentsJson,
  sanitizeToolCallArgs,
} from './argSanitizer';
import { EcoBotOrchestrator } from './orchestrator';
import { EcoBotStateStore } from './stateMachine';
import { createEcoBotToolRegistry, findRegisteredTool, type EcoBotToolContext } from './tools';
import type {
  EcoBotModelProvider,
  EcoBotModelStreamEvent,
  EcoBotModelTurnRequest,
  EcoBotToolResult,
  EcoBotWorkspaceBridge,
  EcoBotWorkspaceTab,
} from './types';

function createQaHarness() {
  const store = new DocumentStore();
  let activeTab: EcoBotWorkspaceTab = 'design';
  let selectedIds: readonly NodeId[] = [];
  let presentOpen = false;
  let presentStartId: NodeId | undefined;
  let snapshotCount = 0;

  const bridge: EcoBotWorkspaceBridge = {
    getActiveTab: () => activeTab,
    setActiveTab: (tab) => {
      activeTab = tab;
    },
    getSelectedNodeIds: () => selectedIds,
    setSelectedNodeIds: (ids) => {
      selectedIds = ids;
    },
    isPresentOpen: () => presentOpen,
    openPresent: (startId) => {
      presentOpen = true;
      presentStartId = startId;
    },
    closePresent: () => {
      presentOpen = false;
    },
    captureArtboardSnapshot: async (artboardId, options) => {
      snapshotCount += 1;
      if (store.nodes[artboardId] === undefined) return null;
      return {
        mimeType: 'image/png',
        base64Data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        width: options?.maxWidth ?? 720,
        height: 480,
      };
    },
  };

  const registry = createEcoBotToolRegistry();
  const ctx: EcoBotToolContext = { store, bridge };
  let callSeq = 0;

  const runTool = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<EcoBotToolResult> => {
    const tool = findRegisteredTool(registry, name);
    assert.ok(tool !== undefined, `Tool "${name}" must exist in registry`);
    callSeq += 1;
    return await tool.execute(ctx, args, `qa_call_${callSeq}`);
  };

  return {
    store,
    bridge,
    registry,
    ctx,
    runTool,
    getState: () => ({ activeTab, selectedIds, presentOpen, presentStartId, snapshotCount }),
  };
}

// ============================================================================
// SCENARIO 1: Exact User Screenshot Regression — Gemini Flash-Lite Corrupted Args
// ============================================================================
test('QA Scenario 1: repairs Gemini Flash-Lite leaked keys, stringified numbers/booleans, and CSS colors', async () => {
  // Unit assertions on pure sanitizer & parsers
  assert.deepEqual(
    sanitizeToolCallArgs({ name: 'CalculatorArtboard,isStart:true', width: '390' }),
    { name: 'CalculatorArtboard', isStart: true, width: '390' },
  );
  assert.deepEqual(
    sanitizeToolCallArgs({ name: 'Btn7,parentId:node_5' }),
    { name: 'Btn7', parentId: 'node_5' },
  );
  assert.deepEqual(
    sanitizeToolCallArgs({ name: 'KeypadGrid,parentId:' }),
    { name: 'KeypadGrid' },
  );
  assert.deepEqual(
    sanitizeToolCallArgs({ name: 'DisplayText,parentId:DisplayContainer,text:0,fontSize:48' }),
    { name: 'DisplayText', parentId: 'DisplayContainer', text: '0', fontSize: 48 },
  );
  // Must NOT corrupt legitimate natural text containing commas & colons
  assert.deepEqual(
    sanitizeToolCallArgs({ text: 'Status: Ready, Next update: 10:30 AM' }),
    { text: 'Status: Ready, Next update: 10:30 AM' },
  );
  // Lenient JSON recovery on slightly truncated/trailing-comma tool calls
  assert.deepEqual(
    parseToolArgumentsJson('```json\n{"name":"Btn8,parentId:","parentId":"KeypadGrid",}\n```'),
    { name: 'Btn8', parentId: 'KeypadGrid' },
  );
  assert.deepEqual(
    parseToolArgumentsJson('{"name":"Btn9","parentId":"KeypadGrid"'),
    { name: 'Btn9', parentId: 'KeypadGrid' },
  );
  assert.equal(parseNumericValue('16px'), 16);
  assert.equal(parseNumericValue('390'), 390);
  assert.equal(parseBooleanValue('true'), true);
  assert.equal(parseBooleanValue('FALSE'), false);
  assert.deepEqual(normalizeColorValue('#fff'), { color: '#FFFFFF' });
  assert.deepEqual(normalizeColorValue('rgba(30, 41, 59, 0.5)'), { color: '#1E293B', alpha: 0.5 });
  assert.deepEqual(normalizeColorValue('emerald'), { color: '#10B981' });

  // Replay exact broken sequence from user's screenshot end-to-end
  const qa = createQaHarness();

  const ab = await qa.runTool('create_artboard', {
    name: 'CalculatorArtboard,isStart:true',
    width: '390',
    height: '844',
    fillColor: '#0f172a',
    layoutMode: 'vertical',
    padding: '24px',
    gap: '16px',
  });
  assert.equal(ab.ok, true, ab.error);
  assert.equal(ab.data?.name, 'CalculatorArtboard');

  const displayBox = await qa.runTool('create_frame', {
    name: 'DisplayContainer,isStart:true',
    parentId: 'CalculatorArtboard', // By name!
    width: '342',
    height: '140',
    fill: 'rgba(30, 41, 59, 0.9)',
    borderRadius: '20',
  });
  assert.equal(displayBox.ok, true, displayBox.error);
  assert.equal(displayBox.data?.name, 'DisplayContainer');

  const displayText = await qa.runTool('create_text', {
    name: 'DisplayText,parentId:DisplayContainer,text:0,fontSize:48',
    color: 'white',
    textAlign: 'right',
  });
  assert.equal(displayText.ok, true, displayText.error);
  const displayTextNode = qa.store.nodes[displayText.data?.nodeId as NodeId];
  assert.ok(displayTextNode !== undefined && displayTextNode.type === 'text');
  assert.equal(displayTextNode.name, 'DisplayText');
  assert.equal(displayTextNode.text, '0');
  assert.equal(displayTextNode.fontSize, 48);
  assert.equal(displayTextNode.color, '#FFFFFF');
  assert.equal(displayTextNode.parent, displayBox.data?.nodeId);

  const keypad = await qa.runTool('create_frame', {
    name: 'KeypadGrid,parentId:',
    parentId: 'CalculatorArtboard',
    layoutMode: 'grid',
    gridColumns: '4',
    gap: '12px',
  });
  assert.equal(keypad.ok, true, keypad.error);
  assert.equal(keypad.data?.name, 'KeypadGrid');

  const btn7 = await qa.runTool('create_frame', {
    name: 'Btn7,parentId:',
    parentId: 'KeypadGrid',
    width: '72',
    height: '72',
    cornerRadius: '16',
    fillColor: '#1E293B',
    layoutMode: 'horizontal',
    primaryAxisAlignItems: 'center',
    counterAxisAlignItems: 'center',
  });
  assert.equal(btn7.ok, true, btn7.error);
  const btn7Node = qa.store.nodes[btn7.data?.nodeId as NodeId];
  assert.ok(btn7Node !== undefined && btn7Node.type === 'frame');
  assert.equal(btn7Node.name, 'Btn7');
  assert.equal(btn7Node.primaryAxisAlignItems, 'center');
  assert.equal(btn7Node.counterAxisAlignItems, 'center');

  const label7 = await qa.runTool('create_text', {
    name: 'Label7,parentId:Btn7',
    text: '7',
    fontSize: '24',
    color: '#fff',
  });
  assert.equal(label7.ok, true, label7.error);
  const label7Node = qa.store.nodes[label7.data?.nodeId as NodeId];
  assert.ok(label7Node !== undefined && label7Node.type === 'text');
  assert.equal(label7Node.name, 'Label7');
  assert.equal(label7Node.parent, btn7.data?.nodeId);
  assert.ok(label7Node.size.width <= btn7Node.size.width, 'Button label should not overflow 72px button');
});

// ============================================================================
// SCENARIO 2: Full Working 16-Button Calculator Across Design + EcoFlow + Present
// ============================================================================
test('QA Scenario 2: full 16-button calculator builds, wires, auto-groups, and computes 7+5*2=17', async () => {
  const qa = createQaHarness();

  const ab = await qa.runTool('create_artboard', {
    name: 'Calculator',
    width: 390,
    height: 760,
    fillColor: '#0B1120',
    layoutMode: 'vertical',
    padding: 20,
    itemSpacing: 16,
  });
  assert.equal(ab.ok, true);

  const dispFrame = await qa.runTool('create_frame', {
    parentId: 'Calculator',
    name: 'DisplayFrame',
    width: 350,
    height: 120,
    fillColor: '#1E293B',
    cornerRadius: 20,
    layoutMode: 'horizontal',
    primaryAxisAlignItems: 'end',
    counterAxisAlignItems: 'center',
    padding: 20,
  });
  assert.equal(dispFrame.ok, true);

  const dispText = await qa.runTool('create_text', {
    parentId: 'DisplayFrame',
    name: 'DisplayText',
    text: '0',
    fontSize: 44,
    fontWeight: 700,
    color: '#F8FAFC',
    textAlign: 'right',
  });
  assert.equal(dispText.ok, true);

  const grid = await qa.runTool('create_frame', {
    parentId: 'Calculator',
    name: 'ButtonsGrid',
    width: 350,
    height: 440,
    layoutMode: 'grid',
    gridColumns: 4,
    itemSpacing: 12,
  });
  assert.equal(grid.ok, true);

  const buttons = [
    { key: '7', name: 'Btn7', label: 'Label7', action: 'append' },
    { key: '8', name: 'Btn8', label: 'Label8', action: 'append' },
    { key: '9', name: 'Btn9', label: 'Label9', action: 'append' },
    { key: '/', name: 'BtnDiv', label: 'LabelDiv', action: 'append' },
    { key: '4', name: 'Btn4', label: 'Label4', action: 'append' },
    { key: '5', name: 'Btn5', label: 'Label5', action: 'append' },
    { key: '6', name: 'Btn6', label: 'Label6', action: 'append' },
    { key: '*', name: 'BtnMul', label: 'LabelMul', action: 'append' },
    { key: '1', name: 'Btn1', label: 'Label1', action: 'append' },
    { key: '2', name: 'Btn2', label: 'Label2', action: 'append' },
    { key: '3', name: 'Btn3', label: 'Label3', action: 'append' },
    { key: '-', name: 'BtnSub', label: 'LabelSub', action: 'append' },
    { key: 'C', name: 'BtnClear', label: 'LabelClear', action: 'clear' },
    { key: '0', name: 'Btn0', label: 'Label0', action: 'append' },
    { key: '=', name: 'BtnEq', label: 'LabelEq', action: 'evaluate' },
    { key: '+', name: 'BtnPlus', label: 'LabelPlus', action: 'append' },
  ] as const;

  for (const b of buttons) {
    const f = await qa.runTool('create_frame', {
      parentId: 'ButtonsGrid',
      name: b.name,
      width: 78,
      height: 78,
      cornerRadius: 16,
      fillColor: b.key === '=' ? '#7C3AED' : '#1E293B',
      layoutMode: 'horizontal',
      primaryAxisAlignItems: 'center',
      counterAxisAlignItems: 'center',
    });
    assert.equal(f.ok, true, f.error);
    const t = await qa.runTool('create_text', {
      parentId: b.name,
      name: b.label,
      text: b.key,
      fontSize: 24,
      fontWeight: 600,
      color: '#FFFFFF',
    });
    assert.equal(t.ok, true, t.error);
  }

  // Switch to EcoFlow & wire full calculator using names & aliases
  assert.equal((await qa.runTool('switch_workspace_tab', { tab: 'ecoflow' })).ok, true);
  const vRes = await qa.runTool('upsert_variable', {
    name: 'calcExpr',
    type: 'string',
    value: '',
  });
  assert.equal(vRes.ok, true);

  const abFlow = await qa.runTool('add_ecoflow_node', {
    kind: 'artboard',
    label: 'Calculator Screen',
    config: { artboardId: 'Calculator', isStart: 'true' },
  });
  assert.equal(abFlow.ok, true, abFlow.error);

  const setDisplay = await qa.runTool('add_ecoflow_node', {
    kind: 'set-text',
    label: 'Update Display',
    config: { targetNodeId: 'DisplayText', text: '{value}' },
  });
  assert.equal(setDisplay.ok, true, setDisplay.error);

  // Wire each button: layer-event -> variable (append/clear/evaluate) -> Update Display
  for (const b of buttons) {
    const trig = await qa.runTool('add_ecoflow_node', {
      kind: 'layer-event',
      label: `Click ${b.name}`,
      config: { targetNodeId: b.name, event: 'click' },
    });
    assert.equal(trig.ok, true, trig.error);

    const varNode = await qa.runTool('add_ecoflow_node', {
      kind: 'variable',
      label: `Var ${b.name}`,
      config: {
        variableId: 'calcExpr', // Resolved by variable NAME!
        op: b.action,
        ...(b.action === 'append' ? { value: b.key } : {}),
      },
    });
    assert.equal(varNode.ok, true, varNode.error);

    const toPort =
      b.action === 'evaluate' ? 'eval' : b.action === 'clear' ? 'reset' : 'append';
    const w1 = await qa.runTool('connect_ecoflow_ports', {
      fromNodeId: `Click ${b.name}`, // By EcoFlow node label!
      fromPort: 'onClick', // Port alias -> trigger!
      toNodeId: `Var ${b.name}`,
      toPort,
    });
    assert.equal(w1.ok, true, w1.error);

    const w2 = await qa.runTool('connect_ecoflow_ports', {
      fromNodeId: `Var ${b.name}`,
      fromPort: 'changed', // Port alias -> onChange!
      toNodeId: 'Update Display',
      toPort: 'run',
    });
    assert.equal(w2.ok, true, w2.error);

    const w3 = await qa.runTool('connect_ecoflow_ports', {
      fromNodeId: `Var ${b.name}`,
      fromPort: 'value',
      toNodeId: 'Update Display',
      toPort: 'value',
    });
    assert.equal(w3.ok, true, w3.error);
  }

  // Auto-arrange & auto-group
  const arranged = await qa.runTool('arrange_ecoflow_graph', { autoGroup: 'true' });
  assert.equal(arranged.ok, true, arranged.error);
  assert.equal(arranged.data?.overlappingPairCount, 0);
  assert.equal(arranged.data?.unwiredCount, 0);
  assert.ok(Number(arranged.data?.groupCount) >= 3);

  // Simulate clicking Label7 (tests text -> button bubbling!) + 5 * 2 = -> 17
  const sim = await qa.runTool('simulate_ecoflow_interaction', {
    startArtboardId: 'Calculator',
    targetNodeIds: ['Label7', 'BtnPlus', 'Btn5', 'BtnMul', 'Btn2', 'BtnEq'],
    inspectNodeIds: ['DisplayText'],
  });
  assert.equal(sim.ok, true, sim.error);
  assert.equal(sim.data?.unhandledClickCount, 0);
  const inspected = sim.data?.inspected as Record<string, { text?: string }>;
  assert.equal(inspected.DisplayText?.text, '17');

  // Verify Clear button resets cleanly to "0"
  const simClear = await qa.runTool('simulate_ecoflow_interaction', {
    startArtboardId: 'Calculator',
    targetNodeIds: ['Btn9', 'BtnClear'],
    inspectNodeIds: ['DisplayText'],
  });
  assert.equal(simClear.ok, true);
  assert.equal(simClear.data?.unhandledClickCount, 0);
  assert.equal((simClear.data?.inspected as Record<string, { text?: string }>).DisplayText?.text, '0');
});

// ============================================================================
// SCENARIO 3: Multi-Screen SaaS Navigation, Overlay, Design Tokens & Reparent
// ============================================================================
test('QA Scenario 3: multi-screen Login -> Dashboard navigation, overlay, token upsert dedup & reparenting', async () => {
  const qa = createQaHarness();

  assert.equal((await qa.runTool('create_artboard', { name: 'LoginScreen', width: 1280, height: 800 })).ok, true);
  assert.equal((await qa.runTool('create_artboard', { name: 'DashboardScreen', width: 1280, height: 800 })).ok, true);
  assert.equal((await qa.runTool('create_artboard', { name: 'SettingsModal', width: 480, height: 360 })).ok, true);

  // Create & update design tokens (verifying no duplicate variables when updating by name)
  const tok1 = await qa.runTool('upsert_variable', { name: 'brandPrimary', type: 'color', value: '#7c3aed' });
  const tok2 = await qa.runTool('upsert_variable', { name: 'brandPrimary', type: 'color', value: 'violet' });
  assert.equal(tok1.ok, true);
  assert.equal(tok2.ok, true);
  assert.equal(tok1.data?.variableId, tok2.data?.variableId);
  assert.equal(Object.keys(qa.store.document.variables).length, 1);

  assert.equal((await qa.runTool('create_frame', { parentId: 'LoginScreen', name: 'Card', width: 420, height: 360 })).ok, true);
  assert.equal((await qa.runTool('create_frame', { parentId: 'LoginScreen', name: 'SignInBtn', width: 200, height: 48, fillColor: '#7C3AED' })).ok, true);
  assert.equal((await qa.runTool('create_text', { parentId: 'SignInBtn', name: 'SignInLabel', text: 'Sign In' })).ok, true);

  // Update typography including textAlign & fontFamily
  const updText = await qa.runTool('update_node', {
    nodeId: 'SignInLabel',
    text: 'Continue to Dashboard',
    textAlign: 'center',
    fontFamily: 'Inter',
    color: '#fff',
  });
  assert.equal(updText.ok, true, updText.error);

  // Reparent SignInBtn inside Card by names
  const rep = await qa.runTool('reparent_or_reorder_node', {
    nodeId: 'SignInBtn',
    newParentId: 'Card',
    index: '0',
  });
  assert.equal(rep.ok, true, rep.error);

  // Wire EcoFlow: LoginScreen -> SignInBtn click -> navigate to DashboardScreen
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'artboard', label: 'LoginAB', config: { artboardId: 'LoginScreen', isStart: true } })).ok, true);
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'artboard', label: 'DashAB', config: { artboardId: 'DashboardScreen' } })).ok, true);
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'layer-event', label: 'ClickSignIn', config: { targetNodeId: 'SignInBtn', event: 'click' } })).ok, true);
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'navigate', label: 'GoDash', config: { targetArtboardId: 'DashboardScreen', mode: 'navigate' } })).ok, true);
  assert.equal(
    (
      await qa.runTool('connect_ecoflow_ports', {
        fromNodeId: 'ClickSignIn',
        fromPort: 'trigger',
        toNodeId: 'GoDash',
        toPort: 'run',
      })
    ).ok,
    true,
  );

  const sim = await qa.runTool('simulate_ecoflow_interaction', {
    startArtboardId: 'LoginScreen',
    targetNodeIds: ['SignInLabel'], // Bubbled click!
  });
  assert.equal(sim.ok, true, sim.error);
  const dashNode = Object.values(qa.store.nodes).find((n) => n.name === 'DashboardScreen');
  assert.equal(sim.data?.activeArtboardId, dashNode?.id);
});

// ============================================================================
// SCENARIO 4: EcoMotion Studio + Motion Assets + EcoFlow State Toggle
// ============================================================================
test('QA Scenario 4: EcoMotion presets (auto-init timeline), motion assets, and EcoFlow toggle state', async () => {
  const qa = createQaHarness();

  assert.equal((await qa.runTool('switch_workspace_tab', { tab: 'motion' })).ok, true);
  assert.equal(qa.getState().activeTab, 'ecomotion');

  assert.equal((await qa.runTool('create_artboard', { name: 'SmartFan', width: 420, height: 640 })).ok, true);
  assert.equal((await qa.runTool('create_shape', { parentId: 'SmartFan', shape: 'circle', name: 'FanRotor', width: 160, height: 160, fillColor: 'cyan' })).ok, true);
  assert.equal((await qa.runTool('create_frame', { parentId: 'SmartFan', name: 'PowerBtn', width: 140, height: 52, fillColor: '#EF4444', cornerRadius: 26 })).ok, true);
  assert.equal((await qa.runTool('create_text', { parentId: 'PowerBtn', name: 'PowerLabel', text: 'Off' })).ok, true);

  // Direct apply_motion_preset WITHOUT create_motion_clip first -> must auto-init timeline!
  const directPreset = await qa.runTool('apply_motion_preset', {
    ownerNodeId: 'SmartFan',
    targetNodeId: 'FanRotor',
    presetId: 'pulse-glow',
    glowColor: 'cyan',
    durationMs: '800',
  });
  assert.equal(directPreset.ok, true, directPreset.error);

  // Named clip + spin-360 + register_motion_asset by name
  const clip = await qa.runTool('create_motion_clip', {
    ownerNodeId: 'SmartFan',
    name: 'TurboSpin',
    trigger: 'auto',
    mode: 'loop',
    durationMs: '1200',
  });
  assert.equal(clip.ok, true, clip.error);

  const spin = await qa.runTool('apply_motion_preset', {
    ownerNodeId: 'SmartFan',
    targetNodeId: 'FanRotor',
    clipId: 'TurboSpin', // Resolved by clip NAME!
    presetId: 'spin-360',
    degrees: '360',
    endMs: '1200',
  });
  assert.equal(spin.ok, true, spin.error);

  const asset = await qa.runTool('register_motion_asset', {
    sourceNodeId: 'SmartFan',
    clipId: 'TurboSpin',
    name: 'Fan Spin Asset',
  });
  assert.equal(asset.ok, true, asset.error);

  // Wire EcoFlow: PowerBtn -> state-switch -> (onA: Running + green + play motion, onB: Off + red + stop motion)
  assert.equal((await qa.runTool('switch_workspace_tab', { tab: 'flow' })).ok, true);
  assert.equal(qa.getState().activeTab, 'ecoflow');

  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'layer-event', label: 'ClickPower', config: { targetNodeId: 'PowerBtn', event: 'click' } })).ok, true);
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'state-switch', label: 'PowerSwitch', config: { initialState: 'a' } })).ok, true);
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'ecomotion-card', label: 'FanMotion', config: { assetId: 'Fan Spin Asset', sourceNodeId: 'SmartFan', clipId: 'TurboSpin' } })).ok, true);
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'set-text', label: 'TextOn', config: { targetNodeId: 'PowerLabel', text: 'Running' } })).ok, true);
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'set-style', label: 'StyleOn', config: { targetNodeId: 'PowerBtn', fillColor: 'emerald' } })).ok, true);
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'set-text', label: 'TextOff', config: { targetNodeId: 'PowerLabel', text: 'Off' } })).ok, true);
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'set-style', label: 'StyleOff', config: { targetNodeId: 'PowerBtn', fillColor: 'rgba(239, 68, 68, 1)' } })).ok, true);

  for (const [fn, fp, tn, tp] of [
    ['ClickPower', 'trigger', 'PowerSwitch', 'toggle'],
    ['PowerSwitch', 'onA', 'TextOn', 'run'],
    ['PowerSwitch', 'onA', 'StyleOn', 'run'],
    ['PowerSwitch', 'onA', 'FanMotion', 'play'], // Alias -> playForward!
    ['PowerSwitch', 'onB', 'TextOff', 'run'],
    ['PowerSwitch', 'onB', 'StyleOff', 'run'],
    ['PowerSwitch', 'onB', 'FanMotion', 'stop'], // Alias -> playReverse!
  ] as const) {
    const conn = await qa.runTool('connect_ecoflow_ports', {
      fromNodeId: fn,
      fromPort: fp,
      toNodeId: tn,
      toPort: tp,
    });
    assert.equal(conn.ok, true, conn.error);
  }

  // Click once -> 1st toggle fires onA -> "Running" + #10B981
  const sim1 = await qa.runTool('simulate_ecoflow_interaction', {
    targetNodeIds: ['PowerBtn'],
    inspectNodeIds: ['PowerLabel', 'PowerBtn'],
  });
  assert.equal(sim1.ok, true, sim1.error);
  const ins1 = sim1.data?.inspected as Record<string, { text?: string; fillColor?: string }>;
  assert.equal(ins1.PowerLabel?.text, 'Running');
  assert.equal(ins1.PowerBtn?.fillColor, '#10B981');

  // Click twice -> 2nd toggle fires onB -> "Off" + #EF4444
  const sim2 = await qa.runTool('simulate_ecoflow_interaction', {
    targetNodeIds: ['PowerBtn', 'PowerBtn'],
    inspectNodeIds: ['PowerLabel', 'PowerBtn'],
  });
  const ins2 = sim2.data?.inspected as Record<string, { text?: string; fillColor?: string }>;
  assert.equal(ins2.PowerLabel?.text, 'Off');
  assert.equal(ins2.PowerBtn?.fillColor, '#EF4444');
});

// ============================================================================
// SCENARIO 5: Counter, Condition Branching, Transform, Visibility & Grouping
// ============================================================================
test('QA Scenario 5: counter + condition + set-visibility + set-transform + custom group by labels', async () => {
  const qa = createQaHarness();

  assert.equal((await qa.runTool('create_artboard', { name: 'Thermostat', width: 400, height: 500 })).ok, true);
  assert.equal((await qa.runTool('create_text', { parentId: 'Thermostat', name: 'TempReadout', text: '20°C', fontSize: 36 })).ok, true);
  assert.equal((await qa.runTool('create_frame', { parentId: 'Thermostat', name: 'PlusBtn', width: 64, height: 64, fillColor: '#3B82F6' })).ok, true);
  assert.equal((await qa.runTool('create_frame', { parentId: 'Thermostat', name: 'HighTempBadge', width: 120, height: 32, fillColor: '#EF4444' })).ok, true);
  assert.equal((await qa.runTool('update_node', { nodeId: 'HighTempBadge', visible: 'false' })).ok, true);

  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'layer-event', label: 'ClickPlus', config: { targetNodeId: 'PlusBtn', event: 'click' } })).ok, true);
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'counter', label: 'TempCounter', config: { initial: '20', step: '2', useMax: 'true', max: '26' } })).ok, true);
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'set-text', label: 'ShowTemp', config: { targetNodeId: 'TempReadout', text: '{value}°C' } })).ok, true);
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'condition', label: 'IsHot', config: { op: '>=', compareValue: '24' } })).ok, true);
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'set-visibility', label: 'ShowAlert', config: { targetNodeId: 'HighTempBadge', mode: 'show' } })).ok, true);

  for (const [fn, fp, tn, tp] of [
    ['ClickPlus', 'trigger', 'TempCounter', 'inc'],
    ['TempCounter', 'onChange', 'ShowTemp', 'run'],
    ['TempCounter', 'value', 'ShowTemp', 'value'],
    ['TempCounter', 'onChange', 'IsHot', 'run'],
    ['TempCounter', 'value', 'IsHot', 'value'],
    ['IsHot', 'onTrue', 'ShowAlert', 'run'],
  ] as const) {
    const conn = await qa.runTool('connect_ecoflow_ports', {
      fromNodeId: fn,
      fromPort: fp,
      toNodeId: tn,
      toPort: tp,
    });
    assert.equal(conn.ok, true, conn.error);
  }

  // Group nodes by their labels
  const grp = await qa.runTool('group_ecoflow_nodes', {
    nodeIds: ['ClickPlus', 'TempCounter', 'IsHot'],
    title: 'Temperature Logic',
    color: 'amber',
  });
  assert.equal(grp.ok, true, grp.error);
  assert.equal(grp.data?.title, 'Temperature Logic');

  // Click PlusBtn 3 times: 20 -> 22 -> 24 -> 26 (>=24 triggers ShowAlert!)
  const sim = await qa.runTool('simulate_ecoflow_interaction', {
    targetNodeIds: ['PlusBtn', 'PlusBtn', 'PlusBtn'],
    inspectNodeIds: ['TempReadout', 'HighTempBadge'],
  });
  assert.equal(sim.ok, true, sim.error);
  const inspected = sim.data?.inspected as Record<string, { text?: string; visible?: boolean }>;
  assert.equal(inspected.TempReadout?.text, '26°C');
  assert.equal(inspected.HighTempBadge?.visible, true);

  const audit = auditEcoFlowGraph(qa.store.document.ecoFlow!);
  assert.equal(audit.unwiredCount, 0);
});

// ============================================================================
// SCENARIO 6: Error Recovery, Leaf Climbing, Undo/Redo, Snapshot & Present Bridge
// ============================================================================
test('QA Scenario 6: leaf-parent climbing, actionable errors, undo/redo, snapshot, select & Present control', async () => {
  const qa = createQaHarness();

  const ab = await qa.runTool('create_artboard', { name: 'MainBoard', width: 800, height: 600 });
  assert.equal(ab.ok, true);

  // Omitted parentId when only 1 container exists -> automatically resolves to MainBoard!
  const autoChild = await qa.runTool('create_text', { name: 'Headline', text: 'Hello World' });
  assert.equal(autoChild.ok, true, autoChild.error);
  assert.equal(autoChild.data?.parentId, ab.data?.nodeId);

  // Passing a leaf text node as parentId -> safely climbs to MainBoard!
  const climbed = await qa.runTool('create_shape', { parentId: 'Headline', shape: 'rect', name: 'AccentBar', width: 100, height: 8, fillColor: '#7C3AED' });
  assert.equal(climbed.ok, true, climbed.error);
  assert.equal(climbed.data?.parentId, ab.data?.nodeId);

  // Bogus parentId -> clear actionable error listing valid containers!
  const bad = await qa.runTool('create_frame', { parentId: 'DoesNotExist', name: 'Orphan' });
  assert.equal(bad.ok, false);
  assert.match(bad.error ?? '', /MainBoard/);

  // Inspect tree by name + snapshot with omitted artboardId on single-artboard doc
  const tree = await qa.runTool('inspect_node_tree', { nodeId: 'MainBoard' });
  assert.equal(tree.ok, true, tree.error);
  const snap = await qa.runTool('capture_artboard_snapshot', {});
  assert.equal(snap.ok, true, snap.error);
  assert.equal(qa.getState().snapshotCount, 1);

  // Select nodes by name & control Present with string boolean
  assert.equal((await qa.runTool('select_nodes', { nodeIds: ['Headline', 'AccentBar'] })).ok, true);
  assert.equal(qa.getState().selectedIds.length, 2);
  assert.equal((await qa.runTool('control_present', { open: 'true', startArtboardId: 'MainBoard' })).ok, true);
  assert.equal(qa.getState().presentOpen, true);
  assert.equal(qa.getState().presentStartId, ab.data?.nodeId);
  assert.equal((await qa.runTool('control_present', { open: 'false' })).ok, true);
  assert.equal(qa.getState().presentOpen, false);

  // Undo & Redo
  const beforeUndoCount = Object.keys(qa.store.nodes).length;
  const undoRes = await qa.runTool('undo_last_action', { steps: '1' });
  assert.equal(undoRes.ok, true, undoRes.error);
  assert.equal(Object.keys(qa.store.nodes).length, beforeUndoCount - 1);
  const redoRes = await qa.runTool('redo_action', { steps: '1' });
  assert.equal(redoRes.ok, true, redoRes.error);
  assert.equal(Object.keys(qa.store.nodes).length, beforeUndoCount);

  // Remove EcoFlow node by label
  assert.equal((await qa.runTool('add_ecoflow_node', { kind: 'delay', label: 'TempDelay', config: { delayMs: 500 } })).ok, true);
  const rem = await qa.runTool('remove_ecoflow_nodes', { nodeIds: ['TempDelay'] });
  assert.equal(rem.ok, true, rem.error);
  assert.equal(qa.store.document.ecoFlow?.nodes.length ?? 0, 0);
});

// ============================================================================
// SCENARIO 7: Full EcoBotOrchestrator Agent Loop (Corrupted Calls + Error Recovery + Approvals)
// ============================================================================
test('QA Scenario 7: full EcoBotOrchestrator run recovers from mid-turn errors without wiping progress and honors autonomy guards', async () => {
  const store = new DocumentStore();
  const stateStore = new EcoBotStateStore();
  let step = 0;

  const scriptedProvider: EcoBotModelProvider = {
    id: 'qa-scripted',
    name: 'QA Scripted Provider',
    async *runTurn(request: EcoBotModelTurnRequest): AsyncGenerator<EcoBotModelStreamEvent> {
      step += 1;
      if (step === 1) {
        yield { type: 'text-delta', delta: 'ساخت صفحه جدید را شروع می‌کنم...' };
        yield {
          type: 'tool-calls',
          calls: [
            {
              id: 'c1',
              name: 'create_artboard',
              args: { name: 'HeroLanding,isStart:true', width: '1440', height: '900', fillColor: '#0F172A' },
            },
            {
              id: 'c2',
              name: 'create_frame',
              args: { name: 'HeroBox,parentId:', parentId: 'HeroLanding', width: '900', height: '400', fillColor: '#1E293B' },
            },
            {
              id: 'c3',
              name: 'create_text',
              args: { name: 'HeroTitle,parentId:HeroBox,text:Welcome to EcoDesign,fontSize:48', color: 'white' },
            },
          ],
        };
        yield { type: 'done', fullText: 'ساخت صفحه جدید را شروع می‌کنم...' };
        return;
      }

      if (step === 2) {
        // Intentionally send a bad parentId -> must NOT erase HeroLanding/HeroBox/HeroTitle!
        yield {
          type: 'tool-calls',
          calls: [
            {
              id: 'c4',
              name: 'create_frame',
              args: { parentId: 'GhostContainer', name: 'BadChild' },
            },
          ],
        };
        yield { type: 'done', fullText: '' };
        return;
      }

      if (step === 3) {
        // Verify the model received the actionable error listing HeroBox in history!
        const lastToolTurn = request.history[request.history.length - 1];
        assert.equal(lastToolTurn?.role, 'tool');
        const errText = lastToolTurn?.results?.[0]?.error ?? '';
        assert.match(errText, /HeroBox/, 'Error feedback must list valid container names for self-correction');

        // Self-correct by targeting HeroBox cleanly
        yield {
          type: 'tool-calls',
          calls: [
            {
              id: 'c5',
              name: 'create_frame',
              args: { parentId: 'HeroBox', name: 'PrimaryCTA', width: 220, height: 56, fillColor: '#7C3AED', cornerRadius: 14 },
            },
          ],
        };
        yield { type: 'done', fullText: '' };
        return;
      }

      yield { type: 'text-delta', delta: 'لندینگ پیج با موفقیت ساخته و بررسی شد!' };
      yield { type: 'done', fullText: 'لندینگ پیج با موفقیت ساخته و بررسی شد!' };
    },
  };

  stateStore.updateConfig({ enabled: true, model: 'gemini-3.1-flash-lite', autonomy: 'full' });
  const orchestrator = new EcoBotOrchestrator({
    store,
    stateStore,
    bridge: {},
    provider: scriptedProvider,
  });

  await orchestrator.sendUserMessage('ی لندینگ پیج بساز');

  const snap = stateStore.getSnapshot();
  assert.equal(snap.state, 'done', snap.lastError ?? undefined);
  assert.equal(snap.lastError, null);

  // Verify ALL committed layers survived the Step-2 error and have clean names
  const names = Object.values(store.nodes).map((n) => n.name);
  assert.ok(names.includes('HeroLanding'));
  assert.ok(names.includes('HeroBox'));
  assert.ok(names.includes('HeroTitle'));
  assert.ok(names.includes('PrimaryCTA'));
  assert.ok(!names.some((n) => n.includes('parentId') || n.includes('isStart')));

  // Verify read-only autonomy blocks mutations cleanly
  stateStore.updateConfig({ enabled: true, model: 'gemini-3.1-flash-lite', autonomy: 'read-only' });
  let roStep = 0;
  const roOrchestrator = new EcoBotOrchestrator({
    store,
    stateStore,
    bridge: {},
    provider: {
      id: 'qa-readonly',
      name: 'QA ReadOnly Provider',
      async *runTurn(req) {
        roStep += 1;
        if (roStep === 1) {
          yield {
            type: 'tool-calls',
            calls: [
              { id: 'ro1', name: 'get_workspace_summary', args: {} },
              { id: 'ro2', name: 'delete_node', args: { nodeId: 'HeroLanding' } },
            ],
          };
          yield { type: 'done', fullText: '' };
          return;
        }
        const lastItem = req.history[req.history.length - 1];
        assert.equal(lastItem?.role, 'tool');
        const toolResults = lastItem?.role === 'tool' ? lastItem.results : [];
        assert.equal(toolResults[0]?.ok, true);
        assert.equal(toolResults[1]?.ok, false);
        assert.match(toolResults[1]?.error ?? '', /read-only/i);
        yield { type: 'done', fullText: 'Read-only verified.' };
      },
    },
  });
  await roOrchestrator.sendUserMessage('delete artboard');
  assert.ok(
    Object.values(store.nodes).some((n) => n.name === 'HeroLanding'),
    'Artboard must remain intact in read-only mode',
  );
});

test('QA Scenario v75: compact button create_text sets auto-width/center and EcoFlow normalizes set-text template & Counter port aliases', async () => {
  const qa = createQaHarness();
  const ab = await qa.runTool('create_artboard', { name: 'ChatUI', width: 390, height: 700 });
  assert.equal(ab.ok, true);

  const btn = await qa.runTool('create_frame', {
    parentId: 'ChatUI',
    name: 'SendBtn',
    width: 84,
    height: 44,
    layoutMode: 'horizontal',
    primaryAxisAlignItems: 'center',
    counterAxisAlignItems: 'center',
  });
  assert.equal(btn.ok, true);

  const lbl = await qa.runTool('create_text', {
    parentId: 'SendBtn',
    name: 'SendLabel',
    text: 'Send',
    fontSize: 14,
  });
  assert.equal(lbl.ok, true);
  const lblNode = qa.store.nodes[lbl.data?.nodeId as NodeId];
  assert.ok(lblNode && lblNode.type === 'text');
  assert.equal(lblNode.autoSize, 'auto-width');
  assert.equal(lblNode.textAlign, 'center');
  assert.ok(lblNode.size.width <= 40, `Expected compact width for "Send", got ${lblNode.size.width}`);

  const outText = await qa.runTool('create_text', {
    parentId: 'ChatUI',
    name: 'CounterOut',
    text: '0',
    fontSize: 16,
  });
  assert.equal(outText.ok, true);

  const clickEv = await qa.runTool('add_ecoflow_node', {
    kind: 'layer-event',
    config: { targetNodeId: btn.data?.nodeId, event: 'click' },
  });
  const counter = await qa.runTool('add_ecoflow_node', {
    kind: 'counter',
    config: { initial: 0, step: 1 },
  });
  const setText = await qa.runTool('add_ecoflow_node', {
    kind: 'set-text',
    config: { targetNodeId: outText.data?.nodeId, template: 'Count: {value}' },
  });
  assert.equal(clickEv.ok && counter.ok && setText.ok, true);

  const setTextEf = qa.store.document.ecoFlow?.nodes.find((n) => n.id === setText.data?.nodeId);
  assert.equal(setTextEf?.config.text, 'Count: {value}');

  const e1 = await qa.runTool('connect_ecoflow_ports', {
    fromNodeId: clickEv.data?.nodeId,
    fromPort: 'trigger',
    toNodeId: counter.data?.nodeId,
    toPort: 'increment',
  });
  const e2 = await qa.runTool('connect_ecoflow_ports', {
    fromNodeId: counter.data?.nodeId,
    fromPort: 'done',
    toNodeId: setText.data?.nodeId,
    toPort: 'run',
  });
  const e3 = await qa.runTool('connect_ecoflow_ports', {
    fromNodeId: counter.data?.nodeId,
    fromPort: 'num',
    toNodeId: setText.data?.nodeId,
    toPort: 'value',
  });
  assert.equal(e1.ok && e2.ok && e3.ok, true);
  assert.equal(e1.data?.toPort, 'inc');
  assert.equal(e2.data?.fromPort, 'onChange');
  assert.equal(e3.data?.fromPort, 'value');
});

test('EcoBot rejects reserved/invalid variables and unsafe http-fetch URLs cleanly', async () => {
  const qa = createQaHarness();
  const badProto = await qa.runTool('upsert_variable', {
    name: '__proto__',
    type: 'string',
    value: 'pollute',
  });
  assert.equal(badProto.ok, false);

  const badType = await qa.runTool('upsert_variable', {
    name: 'theme',
    type: 'unknown_type',
    value: 'dark',
  });
  assert.equal(badType.ok, false);

  const badJsUrl = await qa.runTool('add_ecoflow_node', {
    kind: 'http-fetch',
    config: { url: 'javascript:alert(1)' },
  });
  assert.equal(badJsUrl.ok, false);

  const badMetaUrl = await qa.runTool('add_ecoflow_node', {
    kind: 'http-fetch',
    config: { url: 'http://169.254.169.254/latest/meta-data/' },
  });
  assert.equal(badMetaUrl.ok, false);

  const goodUrl = await qa.runTool('add_ecoflow_node', {
    kind: 'http-fetch',
    config: { url: 'https://api.example.com/v1/chat' },
  });
  assert.equal(goodUrl.ok, true);
});

