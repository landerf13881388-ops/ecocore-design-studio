import type { DocumentStore } from '../document/store';
import type { NodeId, VariableId } from '../scene/ids';
import type { SceneNode, TextNode } from '../scene/node';
import {
  connectEcoFlowEdge,
  createEcoFlowNode,
  createEmptyEcoFlowGraph,
  type EcoFlowGraph,
  type EcoFlowNode,
} from '../prototype/ecoflow';
import { autoLayoutEcoFlowGraph } from '../prototype/ecoflowLayout';
import { parseCssColorToHex } from './syncToDesign';

export interface SyncedElementBinding {
  readonly nodeId: NodeId;
  readonly parentNodeId: NodeId;
  readonly tag: string;
  readonly name: string;
  readonly isText: boolean;
  readonly text: string;
  readonly domId?: string;
  readonly classList: readonly string[];
  readonly dataAttrs: Readonly<Record<string, string>>;
  readonly onclickAttr?: string;
  readonly fontSize?: number;
  readonly inputType?: string;
  readonly placeholder?: string;
  readonly inputName?: string;
  readonly defaultValue?: string;
  readonly initiallyHidden?: boolean;
}

export interface SynthesizeEcoFlowResult {
  readonly nodesCreated: number;
  readonly edgesCreated: number;
  readonly pattern: 'calculator' | 'counter' | 'login' | 'form' | 'chat' | 'events' | 'none';
}

interface CalcButtonAction {
  readonly binding: SyncedElementBinding;
  readonly op: 'append' | 'evaluate' | 'clear' | 'backspace' | 'percent' | 'negate';
  readonly value?: string;
  readonly displayLabel: string;
}

function normalizeDigits(raw: string): string {
  return raw
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[،٫]/g, '.');
}

function extractInlineScripts(html: string): string {
  const chunks: string[] = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1] ?? '';
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const body = (m[2] ?? '').trim();
    if (body) chunks.push(body);
  }
  return chunks.join('\n');
}

function getBindingLabelText(
  binding: SyncedElementBinding,
  allBindings: readonly SyncedElementBinding[],
): string {
  if (binding.text.trim().length > 0) return binding.text.trim();
  // Collect leaf text from direct child text layers (e.g. <button> -> FrameNode + child TextNode)
  const childTexts = allBindings
    .filter((b) => b.parentNodeId === binding.nodeId && b.isText && b.text.trim().length > 0)
    .map((b) => b.text.trim());
  return childTexts.join(' ').trim();
}

function resolveTextTargetId(
  store: DocumentStore,
  nodeId: NodeId,
): NodeId | null {
  const node = store.document.nodes[nodeId];
  if (!node) return null;
  if (node.type === 'text') return node.id;
  // Find first descendant TextNode
  const queue: NodeId[] = [...node.children];
  while (queue.length > 0) {
    const cid = queue.shift()!;
    const child = store.document.nodes[cid];
    if (!child) continue;
    if (child.type === 'text') return child.id;
    queue.push(...child.children);
  }
  return null;
}

function isInteractiveButtonLike(b: SyncedElementBinding): boolean {
  if (b.isText) return false;
  if (b.tag === 'button' || b.tag === 'a') return true;
  if (b.onclickAttr) return true;
  if (b.dataAttrs['action'] || b.dataAttrs['value'] || b.dataAttrs['key'] || b.dataAttrs['op']) {
    return true;
  }
  return b.classList.some((c) => /(^|[-_])(btn|button|key|pad)([-_]|$)/i.test(c));
}

function classifyCalcButton(
  binding: SyncedElementBinding,
  allBindings: readonly SyncedElementBinding[],
): CalcButtonAction | null {
  if (!isInteractiveButtonLike(binding)) return null;

  const rawLabel = getBindingLabelText(binding, allBindings);
  const label = normalizeDigits(rawLabel).trim();
  const upper = label.toUpperCase();
  const dataAction = (binding.dataAttrs['action'] ?? binding.dataAttrs['op'] ?? '').toLowerCase();
  const dataVal = normalizeDigits(
    binding.dataAttrs['value'] ?? binding.dataAttrs['key'] ?? binding.dataAttrs['num'] ?? '',
  ).trim();
  const onclick = (binding.onclickAttr ?? '').toLowerCase();

  // Clear / AC
  if (
    upper === 'AC' ||
    upper === 'C' ||
    upper === 'CE' ||
    upper === 'CLR' ||
    upper === 'CLEAR' ||
    label === 'پاک' ||
    dataAction === 'clear' ||
    dataAction === 'ac' ||
    /\bclear\w*\s*\(/.test(onclick)
  ) {
    return { binding, op: 'clear', value: '0', displayLabel: label || 'AC' };
  }

  // Evaluate (=)
  if (
    label === '=' ||
    dataAction === 'equals' ||
    dataAction === 'calculate' ||
    dataAction === 'eval' ||
    dataVal === '=' ||
    /\b(calc|calculate|compute|evaluate|equals)\w*\s*\(/.test(onclick)
  ) {
    return { binding, op: 'evaluate', displayLabel: '=' };
  }

  // Backspace
  if (
    label === '⌫' ||
    label === '←' ||
    label === '⟵' ||
    upper === 'DEL' ||
    upper === 'BS' ||
    upper === 'BACK' ||
    dataAction === 'backspace' ||
    dataAction === 'delete' ||
    dataAction === 'del' ||
    /\b(backspace|del|delete\w*)\s*\(/.test(onclick)
  ) {
    return { binding, op: 'backspace', displayLabel: label || '⌫' };
  }

  // Percent
  if (label === '%' || dataAction === 'percent' || dataVal === '%') {
    return { binding, op: 'percent', displayLabel: '%' };
  }

  // Sign negate
  if (
    label === '±' ||
    label === '+/-' ||
    label === '⁺/−' ||
    dataAction === 'negate' ||
    dataAction === 'sign' ||
    dataAction === 'toggle-sign'
  ) {
    return { binding, op: 'negate', displayLabel: '±' };
  }

  // Operators
  const opToken = dataVal || label;
  if (opToken === '+' || dataAction === 'add') {
    return { binding, op: 'append', value: '+', displayLabel: '+' };
  }
  if (opToken === '-' || opToken === '−' || opToken === '–' || dataAction === 'subtract') {
    return { binding, op: 'append', value: '-', displayLabel: '−' };
  }
  if (opToken === '*' || opToken === '×' || opToken === 'x' || opToken === 'X' || dataAction === 'multiply') {
    return { binding, op: 'append', value: '*', displayLabel: '×' };
  }
  if (opToken === '/' || opToken === '÷' || dataAction === 'divide') {
    return { binding, op: 'append', value: '/', displayLabel: '÷' };
  }

  // Decimal point
  if (opToken === '.' || dataAction === 'decimal' || dataAction === 'dot') {
    return { binding, op: 'append', value: '.', displayLabel: '.' };
  }

  // Digits (0-9 or 00)
  if (/^[0-9]$/.test(opToken) || opToken === '00') {
    return { binding, op: 'append', value: opToken, displayLabel: rawLabel || opToken };
  }

  // Inline onclick append('7') fallback
  const appendMatch = /\bappend\w*\(\s*['"]([0-9.+\-*/×÷])['"]\s*\)/i.exec(onclick);
  if (appendMatch) {
    const ch = normalizeDigits(appendMatch[1]!)
      .replace('×', '*')
      .replace('÷', '/');
    return { binding, op: 'append', value: ch, displayLabel: rawLabel || ch };
  }

  return null;
}

function findCalculatorDisplayTextNodes(
  store: DocumentStore,
  allBindings: readonly SyncedElementBinding[],
  buttonNodeIds: ReadonlySet<NodeId>,
): { readonly primaryId: NodeId | null; readonly secondaryId: NodeId | null } {
  const isInsideButton = (b: SyncedElementBinding): boolean =>
    buttonNodeIds.has(b.nodeId) || buttonNodeIds.has(b.parentNodeId);

  const candidates: { readonly id: NodeId; readonly score: number; readonly fontSize: number; readonly text: string }[] = [];

  for (const b of allBindings) {
    if (isInsideButton(b)) continue;
    const textNodeId = b.isText ? b.nodeId : resolveTextTargetId(store, b.nodeId);
    if (!textNodeId) continue;
    const textNode = store.document.nodes[textNodeId] as TextNode | undefined;
    if (!textNode || textNode.type !== 'text') continue;
    // Skip text nodes that belong to a button
    if (textNode.parent && buttonNodeIds.has(textNode.parent)) continue;

    const meta = `${b.domId ?? ''} ${b.classList.join(' ')} ${b.name}`.toLowerCase();
    const normText = normalizeDigits(textNode.text).trim();
    const isNumericLike = /^[0-9.,+\-*/×÷−=()%\s]+$/.test(normText) && /[0-9]/.test(normText);

    let score = 0;
    if (/(display|result|output|current|value|screen|readout)/.test(meta)) score += 60;
    if (/(expr|history|prev|formula|sub)/.test(meta)) score += 20;
    if (isNumericLike) score += 40;
    score += Math.min(45, textNode.fontSize);

    if (score >= 45) {
      const existing = candidates.find((c) => c.id === textNodeId);
      if (!existing) {
        candidates.push({ id: textNodeId, score, fontSize: textNode.fontSize, text: normText });
      } else if (score > existing.score) {
        candidates.splice(candidates.indexOf(existing), 1, {
          id: textNodeId,
          score,
          fontSize: textNode.fontSize,
          text: normText,
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score || b.fontSize - a.fontSize);
  const primary = candidates[0] ?? null;
  const secondary =
    candidates.find(
      (c) => primary && c.id !== primary.id && c.fontSize < primary.fontSize,
    ) ?? null;

  return {
    primaryId: primary?.id ?? null,
    secondaryId: secondary?.id ?? null,
  };
}

/**
 * Ensures dynamic `set-text` readout layers (such as calculator displays or counters) span
 * their parent container's full inner width with `autoSize: 'fixed'` and stable alignment,
 * preventing multi-digit values (`12`, `7+5`, `123456`) from overflowing the right border
 * when EcoFlow updates text at runtime in Present mode.
 */
function stabilizeDynamicReadoutTextNode(
  store: DocumentStore,
  textNodeId: NodeId,
  preferredAlign?: 'left' | 'center' | 'right',
): void {
  const node = store.document.nodes[textNodeId];
  if (!node || node.type !== 'text') return;
  const parent = node.parent ? store.document.nodes[node.parent] : undefined;
  if (!parent || parent.type !== 'frame') return;

  const padRight = parent.padding?.[1] ?? 0;
  const padLeft = parent.padding?.[3] ?? 0;
  const innerWidth = Math.max(node.size.width, Math.round((parent.size.width - padLeft - padRight) * 100) / 100);
  if (innerWidth <= 8) return;

  const lineH = Math.max(1.1, node.lineHeight || 1.25);
  const stableHeight = Math.max(node.size.height, Math.ceil(node.fontSize * lineH));
  const resolvedAlign: 'left' | 'center' | 'right' =
    preferredAlign ??
    (parent.counterAxisAlignItems === 'end'
      ? 'right'
      : parent.counterAxisAlignItems === 'center'
        ? 'center'
        : node.textAlign);

  const parentUsesAutoLayout = (parent.layoutMode ?? 'none') !== 'none';
  store.update(
    textNodeId,
    {
      autoSize: 'fixed',
      textAlign: resolvedAlign,
      size: { width: innerWidth, height: stableHeight },
      ...(parentUsesAutoLayout
        ? { layoutAlignSelf: 'stretch' as const }
        : { position: { x: padLeft, y: node.position.y } }),
    } as Partial<TextNode>,
    'Stabilize Dynamic Readout Box',
  );
}

function upsertStringVariable(
  store: DocumentStore,
  name: string,
  initialValue: string,
): VariableId {
  const existing = Object.values(store.document.variables).find(
    (v) => v.name.toLowerCase() === name.toLowerCase() && v.type === 'string',
  );
  if (existing) {
    store.updateVariable(existing.id, { value: initialValue }, 'Update EcoCode Variable');
    return existing.id;
  }
  const created = store.createVariable(
    { name, type: 'string', value: initialValue },
    'Create EcoCode Variable',
  );
  return created.id;
}

function buildElementLookupMap(
  allBindings: readonly SyncedElementBinding[],
  scriptSource: string,
): {
  readonly byId: ReadonlyMap<string, SyncedElementBinding>;
  readonly byClass: ReadonlyMap<string, SyncedElementBinding>;
  readonly byVarName: ReadonlyMap<string, SyncedElementBinding>;
} {
  const byId = new Map<string, SyncedElementBinding>();
  const byClass = new Map<string, SyncedElementBinding>();
  for (const b of allBindings) {
    if (b.domId) byId.set(b.domId, b);
    for (const cls of b.classList) {
      if (!byClass.has(cls)) byClass.set(cls, b);
    }
  }

  const byVarName = new Map<string, SyncedElementBinding>();
  const assignRe =
    /(?:const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*document\.(getElementById|querySelector)\(\s*['"`]([^'"`]+)['"`]\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = assignRe.exec(scriptSource)) !== null) {
    const varName = m[1]!;
    const method = m[2]!;
    const selector = m[3]!.trim();
    let target: SyncedElementBinding | undefined;
    if (method === 'getElementById') {
      target = byId.get(selector);
    } else if (selector.startsWith('#')) {
      target = byId.get(selector.slice(1));
    } else if (selector.startsWith('.')) {
      target = byClass.get(selector.slice(1).split(/[\s.:]/)[0]!);
    }
    if (target) byVarName.set(varName, target);
  }

  return { byId, byClass, byVarName };
}

function resolveJsRefToBinding(
  expr: string,
  lookup: ReturnType<typeof buildElementLookupMap>,
): SyncedElementBinding | undefined {
  const trimmed = expr.trim();
  if (lookup.byVarName.has(trimmed)) return lookup.byVarName.get(trimmed);

  const byIdCall = /document\.getElementById\(\s*['"`]([^'"`]+)['"`]\s*\)/.exec(trimmed);
  if (byIdCall) return lookup.byId.get(byIdCall[1]!);

  const qsCall = /document\.querySelector\(\s*['"`]([^'"`]+)['"`]\s*\)/.exec(trimmed);
  if (qsCall) {
    const sel = qsCall[1]!.trim();
    if (sel.startsWith('#')) return lookup.byId.get(sel.slice(1));
    if (sel.startsWith('.')) return lookup.byClass.get(sel.slice(1).split(/[\s.:]/)[0]!);
  }
  return undefined;
}

function addTaggedNode(
  graph: EcoFlowGraph,
  artboardId: NodeId,
  kind: EcoFlowNode['kind'],
  config: Readonly<Record<string, unknown>>,
  label: string,
): { readonly graph: EcoFlowGraph; readonly node: EcoFlowNode } {
  const node = createEcoFlowNode(
    kind,
    120,
    120,
    { ...config, __codeSyncArtboardId: artboardId },
    label,
  );
  return {
    graph: { ...graph, nodes: [...graph.nodes, node] },
    node,
  };
}

function wire(
  graph: EcoFlowGraph,
  fromNodeId: string,
  fromPort: string,
  toNodeId: string,
  toPort: string,
): { readonly graph: EcoFlowGraph; readonly connected: boolean } {
  const res = connectEcoFlowEdge(graph, fromNodeId, fromPort, toNodeId, toPort);
  return { graph: res.graph, connected: res.edge !== null };
}

function stripPriorCodeSyncedNodes(graph: EcoFlowGraph, artboardId: NodeId): EcoFlowGraph {
  const removedIds = new Set(
    graph.nodes
      .filter((n) => n.config.__codeSyncArtboardId === artboardId)
      .map((n) => n.id),
  );
  if (removedIds.size === 0) return graph;
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => !removedIds.has(n.id)),
    edges: graph.edges.filter((e) => !removedIds.has(e.fromNodeId) && !removedIds.has(e.toNodeId)),
  };
}

/**
 * Analyzes synced EcoCode DOM bindings + JavaScript (`script.js` / inline `<script>` / `onclick`)
 * and synthesizes clean, native, executable EcoFlow node graphs:
 * - Full Arithmetic Calculators (`0-9`, `.`, `+`, `−`, `×`, `÷`, `%`, `±`, `⌫`, `AC`, `=`)
 * - Stateful Counters (`+`, `−`, `Reset`)
 * - General JS click/hover/press handlers (`textContent`, visibility toggles, styles, screen navigation)
 *
 * Must be called inside an active `store` transaction (or standalone; `store.setEcoFlowGraph` is transactional).
 */
export function synthesizeEcoFlowFromCode(
  store: DocumentStore,
  artboardId: NodeId,
  bindings: readonly SyncedElementBinding[],
  options: { readonly previewHtml?: string; readonly scriptSource?: string } = {},
): SynthesizeEcoFlowResult {
  const combinedScript = [
    options.scriptSource ?? '',
    options.previewHtml ? extractInlineScripts(options.previewHtml) : '',
  ]
    .filter(Boolean)
    .join('\n');

  let graph = stripPriorCodeSyncedNodes(store.ecoFlow ?? createEmptyEcoFlowGraph(), artboardId);
  const initialNodeCount = graph.nodes.length;
  const initialEdgeCount = graph.edges.length;

  const ensureLivePreview = (g: EcoFlowGraph): EcoFlowGraph => {
    const existingPreview = g.nodes.find((n) => n.kind === 'live-preview');
    if (existingPreview) {
      return {
        ...g,
        nodes: g.nodes.map((n) =>
          n.id === existingPreview.id
            ? { ...n, config: { ...n.config, artboardId } }
            : n,
        ),
      };
    }
    return addTaggedNode(g, artboardId, 'live-preview', { artboardId }, 'Live Preview').graph;
  };

  // =========================================================================
  // PATTERN 1: Full Native Calculator (English & Persian digits + arithmetic)
  // =========================================================================
  const calcButtons: CalcButtonAction[] = [];
  for (const b of bindings) {
    const classified = classifyCalcButton(b, bindings);
    if (classified) calcButtons.push(classified);
  }
  const digitCount = new Set(
    calcButtons.filter((c) => c.op === 'append' && /^[0-9]$/.test(c.value ?? '')).map((c) => c.value),
  ).size;
  const opCount = calcButtons.filter(
    (c) => c.op === 'append' && /^[+\-*/]$/.test(c.value ?? ''),
  ).length;
  const hasEval = calcButtons.some((c) => c.op === 'evaluate');
  const hasClear = calcButtons.some((c) => c.op === 'clear');

  if (digitCount >= 4 && opCount >= 1 && (hasEval || hasClear)) {
    const buttonIdSet = new Set(calcButtons.map((c) => c.binding.nodeId));
    const displays = findCalculatorDisplayTextNodes(store, bindings, buttonIdSet);
    if (displays.primaryId) {
      stabilizeDynamicReadoutTextNode(store, displays.primaryId, 'right');
      if (displays.secondaryId) {
        stabilizeDynamicReadoutTextNode(store, displays.secondaryId, 'right');
      }
      const varId = upsertStringVariable(store, 'calcDisplay', '0');

      let step = addTaggedNode(
        graph,
        artboardId,
        'variable',
        { variableId: varId, op: 'read' },
        'Read Display',
      );
      graph = step.graph;
      const readerNode = step.node;

      step = addTaggedNode(
        graph,
        artboardId,
        'set-text',
        { targetNodeId: displays.primaryId, text: '{value}' },
        'Update Display',
      );
      graph = step.graph;
      const setDisplayNode = step.node;
      graph = wire(graph, readerNode.id, 'textValue', setDisplayNode.id, 'value').graph;

      let clearSecondaryNode: EcoFlowNode | null = null;
      if (displays.secondaryId) {
        step = addTaggedNode(
          graph,
          artboardId,
          'set-text',
          { targetNodeId: displays.secondaryId, text: '' },
          'Clear Expression',
        );
        graph = step.graph;
        clearSecondaryNode = step.node;
      }

      for (const btn of calcButtons) {
        const evStep = addTaggedNode(
          graph,
          artboardId,
          'layer-event',
          { event: 'click', targetNodeId: btn.binding.nodeId },
          `Click ${btn.displayLabel}`,
        );
        graph = evStep.graph;

        const opLabel =
          btn.op === 'append'
            ? `Append ${btn.displayLabel}`
            : btn.op === 'evaluate'
              ? 'Calculate (=)'
              : btn.op === 'clear'
                ? 'Clear (AC)'
                : btn.op === 'backspace'
                  ? 'Backspace'
                  : btn.op === 'percent'
                    ? 'Percent (%)'
                    : 'Toggle Sign (±)';

        const varStep = addTaggedNode(
          graph,
          artboardId,
          'variable',
          {
            variableId: varId,
            op: btn.op,
            ...(btn.value !== undefined ? { value: btn.value } : {}),
          },
          opLabel,
        );
        graph = varStep.graph;

        graph = wire(graph, evStep.node.id, 'trigger', varStep.node.id, 'run').graph;
        graph = wire(graph, varStep.node.id, 'done', setDisplayNode.id, 'run').graph;
        if (btn.op === 'clear' && clearSecondaryNode) {
          graph = wire(graph, varStep.node.id, 'done', clearSecondaryNode.id, 'run').graph;
        }
      }

      graph = ensureLivePreview(graph);
      graph = autoLayoutEcoFlowGraph(graph, { autoGroup: true });
      store.setEcoFlowGraph(graph, 'Sync Calculator EcoFlow');
      return {
        nodesCreated: Math.max(0, graph.nodes.length - initialNodeCount),
        edgesCreated: Math.max(0, graph.edges.length - initialEdgeCount),
        pattern: 'calculator',
      };
    }
  }

  // =========================================================================
  // PATTERN 2: Stateful Counter (+ / - / Reset + numeric readout)
  // =========================================================================
  const buttonBindings = bindings.filter(isInteractiveButtonLike);
  const incBtn = buttonBindings.find((b) => {
    const lbl = normalizeDigits(getBindingLabelText(b, bindings)).trim().toLowerCase();
    const meta = `${b.domId ?? ''} ${b.classList.join(' ')} ${b.dataAttrs['action'] ?? ''} ${b.onclickAttr ?? ''}`.toLowerCase();
    return lbl === '+' || lbl === '+1' || /\b(inc|increment|plus|add)\b/.test(meta);
  });
  const decBtn = buttonBindings.find((b) => {
    const lbl = normalizeDigits(getBindingLabelText(b, bindings)).trim().toLowerCase();
    const meta = `${b.domId ?? ''} ${b.classList.join(' ')} ${b.dataAttrs['action'] ?? ''} ${b.onclickAttr ?? ''}`.toLowerCase();
    return lbl === '-' || lbl === '−' || lbl === '-1' || /\b(dec|decrement|minus|sub)\b/.test(meta);
  });
  const resetBtn = buttonBindings.find((b) => {
    const lbl = getBindingLabelText(b, bindings).trim().toLowerCase();
    const meta = `${b.domId ?? ''} ${b.classList.join(' ')} ${b.dataAttrs['action'] ?? ''} ${b.onclickAttr ?? ''}`.toLowerCase();
    return lbl === 'reset' || lbl === 'ریست' || /\breset\b/.test(meta);
  });

  if (incBtn && decBtn && digitCount < 4) {
    const btnSet = new Set<NodeId>([incBtn.nodeId, decBtn.nodeId, ...(resetBtn ? [resetBtn.nodeId] : [])]);
    const numericTarget = bindings.find((b) => {
      if (btnSet.has(b.nodeId) || btnSet.has(b.parentNodeId)) return false;
      const tid = b.isText ? b.nodeId : resolveTextTargetId(store, b.nodeId);
      if (!tid) return false;
      const tn = store.document.nodes[tid] as TextNode | undefined;
      if (!tn || tn.type !== 'text') return false;
      return /^-?\d+$/.test(normalizeDigits(tn.text).trim());
    });
    const displayTid = numericTarget
      ? numericTarget.isText
        ? numericTarget.nodeId
        : resolveTextTargetId(store, numericTarget.nodeId)
      : null;

    if (displayTid) {
      stabilizeDynamicReadoutTextNode(store, displayTid);
      const initText = (store.document.nodes[displayTid] as TextNode | undefined)?.text ?? '0';
      const initNum = parseInt(normalizeDigits(initText).trim(), 10);

      let step = addTaggedNode(
        graph,
        artboardId,
        'counter',
        { initial: Number.isFinite(initNum) ? initNum : 0, step: 1 },
        'Counter',
      );
      graph = step.graph;
      const counterNode = step.node;

      step = addTaggedNode(
        graph,
        artboardId,
        'set-text',
        { targetNodeId: displayTid, text: '{value}' },
        'Update Counter Text',
      );
      graph = step.graph;
      const setTextNode = step.node;
      graph = wire(graph, counterNode.id, 'onChange', setTextNode.id, 'run').graph;
      graph = wire(graph, counterNode.id, 'text', setTextNode.id, 'value').graph;

      step = addTaggedNode(
        graph,
        artboardId,
        'layer-event',
        { event: 'click', targetNodeId: incBtn.nodeId },
        'Click +',
      );
      graph = step.graph;
      graph = wire(graph, step.node.id, 'trigger', counterNode.id, 'inc').graph;

      step = addTaggedNode(
        graph,
        artboardId,
        'layer-event',
        { event: 'click', targetNodeId: decBtn.nodeId },
        'Click −',
      );
      graph = step.graph;
      graph = wire(graph, step.node.id, 'trigger', counterNode.id, 'dec').graph;

      if (resetBtn) {
        step = addTaggedNode(
          graph,
          artboardId,
          'layer-event',
          { event: 'click', targetNodeId: resetBtn.nodeId },
          'Click Reset',
        );
        graph = step.graph;
        graph = wire(graph, step.node.id, 'trigger', counterNode.id, 'reset').graph;
      }

      graph = ensureLivePreview(graph);
      graph = autoLayoutEcoFlowGraph(graph, { autoGroup: true });
      store.setEcoFlowGraph(graph, 'Sync Counter EcoFlow');
      return {
        nodesCreated: Math.max(0, graph.nodes.length - initialNodeCount),
        edgesCreated: Math.max(0, graph.edges.length - initialEdgeCount),
        pattern: 'counter',
      };
    }
  }

  // =========================================================================
  // PATTERN 4: Interactive Forms, Login / Auth, Fetch API + JSON, QA Chat / List
  // =========================================================================
  const inputBindings = bindings.filter((b) => b.tag === 'input' || b.tag === 'textarea');
  if (inputBindings.length > 0 && digitCount < 4) {
    const inputNodeIds = new Set<NodeId>(inputBindings.map((b) => b.nodeId));
    const buttonNodeIds = new Set<NodeId>(buttonBindings.map((b) => b.nodeId));
    const excludedTextOrContainerIds = new Set<NodeId>([...inputNodeIds, ...buttonNodeIds]);
    for (const b of bindings) {
      if (inputNodeIds.has(b.parentNodeId) || buttonNodeIds.has(b.parentNodeId)) {
        excludedTextOrContainerIds.add(b.nodeId);
      }
    }

    const inputMeta = (b: SyncedElementBinding) =>
      `${b.domId ?? ''} ${b.inputName ?? ''} ${b.placeholder ?? ''} ${b.classList.join(' ')} ${b.name}`.toLowerCase();

    const confirmInput = inputBindings.find(
      (b) => (b.inputType === 'password' || /(pass|pwd|رمز)/.test(inputMeta(b))) && /(confirm|repeat|retype|again|تکرار)/.test(inputMeta(b)),
    );
    const passwordInput = inputBindings.find(
      (b) => b.nodeId !== confirmInput?.nodeId && (b.inputType === 'password' || /(pass|pwd|secret|رمز)/.test(inputMeta(b))),
    );
    const emailInput =
      inputBindings.find(
        (b) =>
          b.nodeId !== passwordInput?.nodeId &&
          b.nodeId !== confirmInput?.nodeId &&
          (b.inputType === 'email' || /(email|mail|user|username|account|phone|login|ایمیل|نام کاربری)/.test(inputMeta(b))),
      ) ??
      (passwordInput ? inputBindings.find((b) => b.nodeId !== passwordInput.nodeId && b.nodeId !== confirmInput?.nodeId) : undefined);

    const primaryInput = emailInput ?? inputBindings[0]!;

    const pickSubmitButton = (): SyncedElementBinding | undefined => {
      if (buttonBindings.length === 0) return undefined;
      const scored = buttonBindings
        .map((b) => {
          const lbl = getBindingLabelText(b, bindings).toLowerCase();
          const meta = `${b.domId ?? ''} ${b.classList.join(' ')} ${b.onclickAttr ?? ''} ${b.name}`.toLowerCase();
          let score = 0;
          if (b.tag === 'button') score += 10;
          if (b.dataAttrs['type'] === 'submit') score += 40;
          if (/(sign.?in|log.?in|login|sign.?up|register|submit|continue|enter|send|ask|chat|save|ورود|ثبت|ارسال)/.test(`${lbl} ${meta}`)) {
            score += 50;
          }
          if (/(toggle|show.?pass|eye|close|cancel|forgot|reset)/.test(`${lbl} ${meta}`)) {
            score -= 40;
          }
          return { b, score };
        })
        .sort((a, b) => b.score - a.score);
      return scored[0] && scored[0].score > 0 ? scored[0].b : buttonBindings[0];
    };
    const submitButton = pickSubmitButton();
    const submitLabel = submitButton ? getBindingLabelText(submitButton, bindings) : '';

    const combinedLower = `${combinedScript} ${submitLabel} ${inputBindings.map(inputMeta).join(' ')}`.toLowerCase();
    const hasFetchCall = /\bfetch\s*\(/.test(combinedScript);
    const hasChatListCue =
      !passwordInput &&
      (/\.(?:push|unshift)\s*\(|setMessages|setTranscript|chatMessages|messages\.length/i.test(combinedScript) ||
        bindings.some((b) => /(chat|transcript|messages|conversation|qa|bot|assistant|todo)/i.test(`${b.domId ?? ''} ${b.classList.join(' ')} ${b.name}`)) ||
        /(send|ask|chat|message|prompt|question|ارسال|پرسش)/i.test(`${submitLabel} ${inputMeta(primaryInput)}`));
    const isLoginFlow = Boolean(
      passwordInput ||
        emailInput ||
        /(login|signin|sign.?in|auth|credential|ورود)/.test(combinedLower),
    );

    // Resolve UI feedback targets (error box, welcome/status box, toggled panels, second artboard)
    const resolveTextBoxAndContainer = (
      b: SyncedElementBinding,
    ): { readonly textNodeId: NodeId; readonly containerNodeId: NodeId; readonly containerInitiallyHidden: boolean } | null => {
      if (b.isText) {
        return {
          textNodeId: b.nodeId,
          containerNodeId: b.nodeId,
          containerInitiallyHidden: Boolean(b.initiallyHidden),
        };
      }
      const tid = resolveTextTargetId(store, b.nodeId);
      if (!tid) return null;
      return {
        textNodeId: tid,
        containerNodeId: b.nodeId,
        containerInitiallyHidden: Boolean(b.initiallyHidden),
      };
    };

    const lookupForForm = buildElementLookupMap(bindings, combinedScript);
    const errorBindingCandidate =
      bindings.find(
        (b) =>
          !excludedTextOrContainerIds.has(b.nodeId) &&
          /(error|err|alert|warning|invalid|fail|خطا)/i.test(`${b.domId ?? ''} ${b.classList.join(' ')} ${b.name}`) &&
          (b.isText || resolveTextTargetId(store, b.nodeId) !== null),
      ) ??
      (() => {
        const errAssign = /\b([a-zA-Z_$][a-zA-Z0-9_$]*err[a-zA-Z0-9_$]*|err[a-zA-Z0-9_$]*)\.(?:textContent|innerText)\s*=/i.exec(combinedScript);
        if (errAssign) {
          const b = lookupForForm.byVarName.get(errAssign[1]!);
          if (b && !excludedTextOrContainerIds.has(b.nodeId)) return b;
        }
        return undefined;
      })();
    const errorTarget = errorBindingCandidate ? resolveTextBoxAndContainer(errorBindingCandidate) : null;

    const welcomeBindingCandidate =
      bindings.find(
        (b) =>
          !excludedTextOrContainerIds.has(b.nodeId) &&
          b.nodeId !== errorBindingCandidate?.nodeId &&
          b.nodeId !== errorTarget?.textNodeId &&
          /(welcome|status|result|success|reply|answer|output|greeting|message|transcript|logged|notice|toast|خوش)/i.test(
            `${b.domId ?? ''} ${b.classList.join(' ')} ${b.name}`,
          ) &&
          (b.isText || resolveTextTargetId(store, b.nodeId) !== null),
      ) ??
      (() => {
        const statAssign =
          /\b([a-zA-Z_$]*(?:status|welcome|result|success|reply|answer|output|msg|message|transcript)[a-zA-Z0-9_$]*)\.(?:textContent|innerText)\s*=/i.exec(
            combinedScript,
          );
        if (statAssign) {
          const b = lookupForForm.byVarName.get(statAssign[1]!);
          if (b && !excludedTextOrContainerIds.has(b.nodeId) && b.nodeId !== errorBindingCandidate?.nodeId) return b;
        }
        return undefined;
      })() ??
      // Fallback: non-label subtitle/text node when no dedicated status or dashboard exists
      bindings.find(
        (b) =>
          b.isText &&
          !excludedTextOrContainerIds.has(b.nodeId) &&
          b.nodeId !== errorTarget?.textNodeId &&
          b.tag !== 'label' &&
          !/(email|password|username|confirm|ایمیل|رمز)/i.test(b.text) &&
          (b.fontSize ?? 16) <= 20,
      );
    const welcomeTarget = welcomeBindingCandidate ? resolveTextBoxAndContainer(welcomeBindingCandidate) : null;

    const dashboardContainer = bindings.find(
      (b) =>
        !b.isText &&
        !excludedTextOrContainerIds.has(b.nodeId) &&
        b.nodeId !== errorTarget?.containerNodeId &&
        b.nodeId !== welcomeTarget?.containerNodeId &&
        (b.initiallyHidden || /(dashboard|logged|welcome-panel|home-panel|success-panel)/i.test(`${b.domId ?? ''} ${b.classList.join(' ')} ${b.name}`)) &&
        /(dashboard|success|home|profile|logged|welcome|panel|result|output|chat)/i.test(`${b.domId ?? ''} ${b.classList.join(' ')} ${b.name}`),
    );

    const isAncestorOf = (ancestorId: NodeId, descendantId: NodeId): boolean => {
      let cur = store.document.nodes[descendantId];
      while (cur?.parent) {
        if (cur.parent === ancestorId) return true;
        cur = store.document.nodes[cur.parent];
      }
      return false;
    };
    const loginCardContainer = dashboardContainer
      ? bindings.find(
          (b) =>
            !b.isText &&
            !excludedTextOrContainerIds.has(b.nodeId) &&
            b.nodeId !== dashboardContainer.nodeId &&
            !isAncestorOf(b.nodeId, dashboardContainer.nodeId) &&
            /(login|auth|signin|sign-in|form-card|auth-card)/i.test(`${b.domId ?? ''} ${b.classList.join(' ')} ${b.name}`),
        )
      : undefined;

    const otherArtboards = Object.values(store.document.nodes).filter(
      (n): n is import('../scene/node').FrameNode =>
        n.id !== artboardId && n.type === 'frame' && Boolean(n.isArtboard) && n.visible,
    );
    const dashboardArtboard =
      otherArtboards.find((n) => /(dash|home|app|welcome|profile|main)/i.test(n.name)) ??
      (/showScreen|navigate\s*\(/i.test(combinedScript) ? otherArtboards[0] : undefined);

    const hasAnyOutput = Boolean(
      errorTarget || welcomeTarget || dashboardContainer || dashboardArtboard || hasFetchCall,
    );

    if (hasAnyOutput) {
      if (errorTarget) stabilizeDynamicReadoutTextNode(store, errorTarget.textNodeId);
      if (welcomeTarget) stabilizeDynamicReadoutTextNode(store, welcomeTarget.textNodeId);

      // Extract user-authored error / success messages and fetch/json details from JS/TSX
      const extractStringLiteralsFromScript = (src: string): string[] => {
        const out: string[] = [];
        const re = /(?:textContent|innerText|setError|setStatus|setMessage|setReply|alert|throw new Error)\s*(?:=|\()\s*(['"`])((?:\\.|(?!\1)[^\\]){2,140})\1/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(src)) !== null) {
          const lit = m[2]!.trim();
          if (lit && !lit.startsWith('$') && !lit.startsWith('{')) out.push(lit);
        }
        return out;
      };
      const scriptMessages = extractStringLiteralsFromScript(combinedScript);
      const findMsg = (pattern: RegExp, fallback: string): string =>
        scriptMessages.find((msg) => pattern.test(msg)) ?? fallback;

      const emailErrMsg = findMsg(/(email|@|ایمیل)/i, 'Please enter a valid email address');
      const passErrMsg = findMsg(/(password|pass|char|least|رمز|کاراکتر|کوتاه)/i, 'Password must be at least 6 characters');
      const emptyErrMsg = findMsg(/(empty|required|enter|fill|missing|please|وارد|خالی)/i, 'Please enter a value before submitting');
      const authErrMsg = findMsg(/(invalid|wrong|incorrect|denied|failed|خطا|اشتباه)/i, 'Invalid email or password');
      const successMsg = findMsg(/(welcome|success|signed in|logged in|authenticated|done|hello|خوش|موفق)/i, isLoginFlow ? 'Welcome back!' : 'Submitted!');

      // 1. Bind Text Input EcoFlow nodes
      const textInputNodeByBindingId = new Map<NodeId, EcoFlowNode>();
      for (const inp of inputBindings) {
        const labelBase = inp.placeholder || inp.name || (inp.inputType === 'password' ? 'Password' : 'Input');
        const step = addTaggedNode(
          graph,
          artboardId,
          'text-input',
          {
            targetNodeId: inp.nodeId,
            placeholder: inp.placeholder ?? 'Type here...',
            inputType: inp.inputType ?? 'text',
            initialValue: inp.defaultValue ?? '',
            multiline: inp.tag === 'textarea',
            submitOnEnter: true,
          },
          `Input: ${labelBase.slice(0, 20)}`,
        );
        graph = step.graph;
        textInputNodeByBindingId.set(inp.nodeId, step.node);
      }

      const emailInputNode = emailInput ? textInputNodeByBindingId.get(emailInput.nodeId) : undefined;
      const passwordInputNode = passwordInput ? textInputNodeByBindingId.get(passwordInput.nodeId) : undefined;
      const primaryInputNode = textInputNodeByBindingId.get(primaryInput.nodeId)!;

      // 2. Determine trigger node(s)
      let submitLayerEvent: EcoFlowNode | null = null;
      if (submitButton) {
        const evStep = addTaggedNode(
          graph,
          artboardId,
          'layer-event',
          { event: 'click', targetNodeId: submitButton.nodeId },
          `Click ${submitLabel || submitButton.name}`,
        );
        graph = evStep.graph;
        submitLayerEvent = evStep.node;
      }

      // 3. Build String Validation Chain (`string-ops`)
      interface ValidationRule {
        readonly sourceInput: EcoFlowNode;
        readonly op: 'contains' | 'min-length' | 'equals' | 'not-empty';
        readonly b?: string;
        readonly minLength?: number;
        readonly label: string;
        readonly errorMsg: string;
      }
      const validations: ValidationRule[] = [];

      const literalEqRe = /\b([a-zA-Z_$][a-zA-Z0-9_$]*)(?:\.value|\.trim\(\))*\s*===\s*(['"])([^'"]{2,60})\2/g;
      const literalChecks = new Map<string, string>();
      let leMatch: RegExpExecArray | null;
      while ((leMatch = literalEqRe.exec(combinedScript)) !== null) {
        literalChecks.set(leMatch[1]!.toLowerCase(), leMatch[3]!);
      }

      if (emailInputNode) {
        const matchedLit = [...literalChecks.entries()].find(([k]) => /(email|mail|user|login)/.test(k))?.[1];
        if (matchedLit) {
          validations.push({
            sourceInput: emailInputNode,
            op: 'equals',
            b: matchedLit,
            label: `Match Email (${matchedLit})`,
            errorMsg: authErrMsg,
          });
        } else if (emailInput?.inputType === 'email' || /\.includes\(\s*['"]@['"]\s*\)|indexOf\(\s*['"]@['"]\s*\)|\/@/.test(combinedScript)) {
          validations.push({
            sourceInput: emailInputNode,
            op: 'contains',
            b: '@',
            label: 'Check Email Has @',
            errorMsg: emailErrMsg,
          });
        } else {
          validations.push({
            sourceInput: emailInputNode,
            op: 'not-empty',
            label: 'Check Email Not Empty',
            errorMsg: emptyErrMsg,
          });
        }
      }

      if (passwordInputNode) {
        const matchedPass = [...literalChecks.entries()].find(([k]) => /(pass|pwd|secret)/.test(k))?.[1];
        const minLenMatch = /(?:pass\w*|pwd)\b[^;{}\n]*\.length\s*(?:<|>=)\s*(\d+)/i.exec(combinedScript) ??
          /\.length\s*<\s*(\d+)/i.exec(combinedScript);
        const minLen = minLenMatch ? Math.max(1, parseInt(minLenMatch[1]!, 10)) : 6;
        if (matchedPass) {
          validations.push({
            sourceInput: passwordInputNode,
            op: 'equals',
            b: matchedPass,
            label: 'Verify Password',
            errorMsg: authErrMsg,
          });
        } else if (minLenMatch || isLoginFlow) {
          validations.push({
            sourceInput: passwordInputNode,
            op: 'min-length',
            minLength: minLen,
            label: `Password >= ${minLen} chars`,
            errorMsg: passErrMsg,
          });
        } else {
          validations.push({
            sourceInput: passwordInputNode,
            op: 'not-empty',
            label: 'Check Password Not Empty',
            errorMsg: emptyErrMsg,
          });
        }
      }

      if (!emailInputNode && !passwordInputNode) {
        validations.push({
          sourceInput: primaryInputNode,
          op: 'not-empty',
          label: 'Check Input Not Empty',
          errorMsg: emptyErrMsg,
        });
      }

      const validationNodes: { readonly node: EcoFlowNode; readonly rule: ValidationRule }[] = [];
      for (const rule of validations) {
        const vStep = addTaggedNode(
          graph,
          artboardId,
          'string-ops',
          {
            op: rule.op,
            ...(rule.b !== undefined ? { b: rule.b } : {}),
            ...(rule.minLength !== undefined ? { minLength: rule.minLength } : {}),
          },
          rule.label,
        );
        graph = vStep.graph;
        graph = wire(graph, rule.sourceInput.id, 'text', vStep.node.id, 'a').graph;
        validationNodes.push({ node: vStep.node, rule });
      }

      // Wire triggers to the entry step
      const firstValidationNode = validationNodes[0]!.node;
      if (submitLayerEvent) {
        graph = wire(graph, submitLayerEvent.id, 'trigger', firstValidationNode.id, 'run').graph;
      }
      const lastInputNode = textInputNodeByBindingId.get(inputBindings[inputBindings.length - 1]!.nodeId)!;
      graph = wire(graph, lastInputNode.id, 'onSubmit', firstValidationNode.id, 'run').graph;
      // Ensure any extra unbound input node (e.g. confirm password) still triggers cleanly on Enter so 0 unwired nodes remain
      for (const [bid, tNode] of textInputNodeByBindingId.entries()) {
        const alreadyOut = graph.edges.some((e) => e.fromNodeId === tNode.id);
        if (!alreadyOut && bid !== lastInputNode.id) {
          graph = wire(graph, tNode.id, 'onSubmit', firstValidationNode.id, 'run').graph;
        }
      }

      // Chain validation passes + failure error reporting
      const errorFeedbackTargetId = errorTarget?.textNodeId ?? welcomeTarget?.textNodeId ?? null;
      let showErrVisNode: EcoFlowNode | null = null;
      if (errorTarget && (errorTarget.containerInitiallyHidden || /classList\.(remove|toggle)|style\.display/.test(combinedScript))) {
        const visStep = addTaggedNode(
          graph,
          artboardId,
          'set-visibility',
          { targetNodeId: errorTarget.containerNodeId, mode: 'show' },
          'Show Error Banner',
        );
        graph = visStep.graph;
        showErrVisNode = visStep.node;
      }

      for (let i = 0; i < validationNodes.length; i += 1) {
        const cur = validationNodes[i]!;
        if (i + 1 < validationNodes.length) {
          graph = wire(graph, cur.node.id, 'ifTrue', validationNodes[i + 1]!.node.id, 'run').graph;
        }
        if (errorFeedbackTargetId) {
          const errSetStep = addTaggedNode(
            graph,
            artboardId,
            'set-text',
            { targetNodeId: errorFeedbackTargetId, text: cur.rule.errorMsg },
            `Show Error: ${cur.rule.label}`,
          );
          graph = errSetStep.graph;
          graph = wire(graph, cur.node.id, 'ifFalse', errSetStep.node.id, 'run').graph;
          if (showErrVisNode) {
            graph = wire(graph, errSetStep.node.id, 'done', showErrVisNode.id, 'run').graph;
          }
        }
      }

      const lastValidationNode = validationNodes[validationNodes.length - 1]!.node;

      // 4. Success entry: clear error first if an error box exists
      let successEntryNodeId = lastValidationNode.id;
      let successEntryPort: 'ifTrue' | 'done' = 'ifTrue';

      if (errorTarget) {
        if (errorTarget.containerInitiallyHidden || /classList\.add\(\s*['"]hidden['"]|style\.display\s*=\s*['"]none['"]/i.test(combinedScript)) {
          const hideErr = addTaggedNode(
            graph,
            artboardId,
            'set-visibility',
            { targetNodeId: errorTarget.containerNodeId, mode: 'hide' },
            'Hide Error Banner',
          );
          graph = hideErr.graph;
          graph = wire(graph, successEntryNodeId, successEntryPort, hideErr.node.id, 'run').graph;
          successEntryNodeId = hideErr.node.id;
          successEntryPort = 'done';
        } else {
          const clearErr = addTaggedNode(
            graph,
            artboardId,
            'set-text',
            { targetNodeId: errorTarget.textNodeId, text: '' },
            'Clear Error Message',
          );
          graph = clearErr.graph;
          graph = wire(graph, successEntryNodeId, successEntryPort, clearErr.node.id, 'run').graph;
          successEntryNodeId = clearErr.node.id;
          successEntryPort = 'done';
        }
      }

      // 5. Network API (`http-fetch` + `json-parse`) OR Client-Side Action (`list-ops` / `set-text` / `set-visibility` / `navigate`)
      const fetchMatch = /\bfetch\s*\(\s*(['"`])([^'"`]+)\1(?:\s*,\s*(\{[\s\S]{0,400}))?/i.exec(combinedScript);
      if (fetchMatch) {
        const fetchUrl = fetchMatch[2]!.trim();
        const fetchOpts = fetchMatch[3] ?? '';
        const methodMatch = /\bmethod\s*:\s*['"]([a-zA-Z]+)['"]/i.exec(fetchOpts);
        const method = (methodMatch?.[1] ?? (/body\s*:/.test(fetchOpts) ? 'POST' : 'GET')).toUpperCase();
        const jsonPathMatch = /\b(?:data|res|resp|json|result|payload|body)\.([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*)\b(?!\s*\()/.exec(combinedScript);
        const jsonPath = jsonPathMatch?.[1] ?? (hasChatListCue ? 'reply' : 'message');

        const fetchStep = addTaggedNode(
          graph,
          artboardId,
          'http-fetch',
          {
            url: fetchUrl,
            method,
            headersJson: '{"Content-Type":"application/json"}',
            bodyTemplate: method === 'GET' || (emailInputNode && passwordInputNode) ? '' : '{"message":"{bodyJson}"}',
          },
          `${method} ${fetchUrl.slice(0, 20)}`,
        );
        graph = fetchStep.graph;

        if (method !== 'GET') {
          if (emailInputNode && passwordInputNode) {
            const payloadTpl = addTaggedNode(
              graph,
              artboardId,
              'string-ops',
              { op: 'template', template: '{"email":"{a}","password":"{b}"}' },
              'Build JSON Body',
            );
            graph = payloadTpl.graph;
            graph = wire(graph, emailInputNode.id, 'text', payloadTpl.node.id, 'a').graph;
            graph = wire(graph, passwordInputNode.id, 'text', payloadTpl.node.id, 'b').graph;
            graph = wire(graph, payloadTpl.node.id, 'result', fetchStep.node.id, 'body').graph;
          } else {
            graph = wire(graph, primaryInputNode.id, 'text', fetchStep.node.id, 'body').graph;
          }
        }

        graph = wire(graph, successEntryNodeId, successEntryPort, fetchStep.node.id, 'send').graph;

        const jsonStep = addTaggedNode(
          graph,
          artboardId,
          'json-parse',
          { path: jsonPath, fallback: successMsg },
          `Parse ${jsonPath}`,
        );
        graph = jsonStep.graph;
        graph = wire(graph, fetchStep.node.id, 'onSuccess', jsonStep.node.id, 'run').graph;
        graph = wire(graph, fetchStep.node.id, 'response', jsonStep.node.id, 'json').graph;

        if (errorFeedbackTargetId) {
          const fetchErrSet = addTaggedNode(
            graph,
            artboardId,
            'set-text',
            { targetNodeId: errorFeedbackTargetId, text: '{value}' },
            'Show API Error',
          );
          graph = fetchErrSet.graph;
          graph = wire(graph, fetchStep.node.id, 'onError', fetchErrSet.node.id, 'run').graph;
          graph = wire(graph, fetchStep.node.id, 'error', fetchErrSet.node.id, 'value').graph;
          if (showErrVisNode) {
            graph = wire(graph, fetchErrSet.node.id, 'done', showErrVisNode.id, 'run').graph;
          }
        }

        if (hasChatListCue && welcomeTarget) {
          const listStep = addTaggedNode(
            graph,
            artboardId,
            'list-ops',
            { op: 'push', listKey: 'chatHistory', separator: '\n', itemTemplate: '{item}' },
            'Append Reply',
          );
          graph = listStep.graph;
          const setChatText = addTaggedNode(
            graph,
            artboardId,
            'set-text',
            { targetNodeId: welcomeTarget.textNodeId, text: '{value}' },
            'Update Chat Transcript',
          );
          graph = setChatText.graph;
          graph = wire(graph, jsonStep.node.id, 'done', listStep.node.id, 'push').graph;
          graph = wire(graph, jsonStep.node.id, 'value', listStep.node.id, 'item').graph;
          graph = wire(graph, listStep.node.id, 'onChange', setChatText.node.id, 'run').graph;
          graph = wire(graph, listStep.node.id, 'joined', setChatText.node.id, 'value').graph;
        } else if (welcomeTarget) {
          const setResText = addTaggedNode(
            graph,
            artboardId,
            'set-text',
            { targetNodeId: welcomeTarget.textNodeId, text: '{value}' },
            'Show API Response',
          );
          graph = setResText.graph;
          graph = wire(graph, jsonStep.node.id, 'done', setResText.node.id, 'run').graph;
          graph = wire(graph, jsonStep.node.id, 'value', setResText.node.id, 'value').graph;
          if (welcomeTarget.containerInitiallyHidden) {
            const showWelcome = addTaggedNode(
              graph,
              artboardId,
              'set-visibility',
              { targetNodeId: welcomeTarget.containerNodeId, mode: 'show' },
              'Show Result Box',
            );
            graph = showWelcome.graph;
            graph = wire(graph, setResText.node.id, 'done', showWelcome.node.id, 'run').graph;
          }
        }
        if (dashboardContainer) {
          const showDash = addTaggedNode(
            graph,
            artboardId,
            'set-visibility',
            { targetNodeId: dashboardContainer.nodeId, mode: 'show' },
            `Show ${dashboardContainer.name}`,
          );
          graph = showDash.graph;
          graph = wire(graph, jsonStep.node.id, 'done', showDash.node.id, 'run').graph;
          if (loginCardContainer) {
            const hideLogin = addTaggedNode(
              graph,
              artboardId,
              'set-visibility',
              { targetNodeId: loginCardContainer.nodeId, mode: 'hide' },
              `Hide ${loginCardContainer.name}`,
            );
            graph = hideLogin.graph;
            graph = wire(graph, showDash.node.id, 'done', hideLogin.node.id, 'run').graph;
          }
        }
        if (dashboardArtboard) {
          const navStep = addTaggedNode(
            graph,
            artboardId,
            'navigate',
            { targetArtboardId: dashboardArtboard.id, mode: 'navigate', transitionType: 'dissolve', durationMs: 280 },
            `Go to ${dashboardArtboard.name}`,
          );
          graph = navStep.graph;
          graph = wire(graph, jsonStep.node.id, 'done', navStep.node.id, 'run').graph;
        }
      } else if (hasChatListCue && welcomeTarget) {
        const listStep = addTaggedNode(
          graph,
          artboardId,
          'list-ops',
          { op: 'push', listKey: 'messages', separator: '\n', itemTemplate: 'You: {item}' },
          'Append Message',
        );
        graph = listStep.graph;
        const setChatText = addTaggedNode(
          graph,
          artboardId,
          'set-text',
          { targetNodeId: welcomeTarget.textNodeId, text: '{value}' },
          'Update Messages',
        );
        graph = setChatText.graph;
        graph = wire(graph, successEntryNodeId, successEntryPort, listStep.node.id, 'push').graph;
        graph = wire(graph, primaryInputNode.id, 'text', listStep.node.id, 'item').graph;
        graph = wire(graph, listStep.node.id, 'onChange', setChatText.node.id, 'run').graph;
        graph = wire(graph, listStep.node.id, 'joined', setChatText.node.id, 'value').graph;
      } else {
        if (welcomeTarget) {
          const usesDynamicWelcome = /\$\{[^}]*(email|user|name)/i.test(combinedScript);
          if (usesDynamicWelcome) {
            const greetTpl = addTaggedNode(
              graph,
              artboardId,
              'string-ops',
              { op: 'template', template: 'Welcome, {a}!' },
              'Format Welcome',
            );
            graph = greetTpl.graph;
            graph = wire(graph, primaryInputNode.id, 'text', greetTpl.node.id, 'a').graph;
            const setWelcome = addTaggedNode(
              graph,
              artboardId,
              'set-text',
              { targetNodeId: welcomeTarget.textNodeId, text: '{value}' },
              'Show Welcome',
            );
            graph = setWelcome.graph;
            graph = wire(graph, successEntryNodeId, successEntryPort, setWelcome.node.id, 'run').graph;
            graph = wire(graph, greetTpl.node.id, 'result', setWelcome.node.id, 'value').graph;
            successEntryNodeId = setWelcome.node.id;
            successEntryPort = 'done';
          } else {
            const setWelcome = addTaggedNode(
              graph,
              artboardId,
              'set-text',
              { targetNodeId: welcomeTarget.textNodeId, text: successMsg },
              'Show Success State',
            );
            graph = setWelcome.graph;
            graph = wire(graph, successEntryNodeId, successEntryPort, setWelcome.node.id, 'run').graph;
            successEntryNodeId = setWelcome.node.id;
            successEntryPort = 'done';
          }
          if (welcomeTarget.containerInitiallyHidden) {
            const showWelcome = addTaggedNode(
              graph,
              artboardId,
              'set-visibility',
              { targetNodeId: welcomeTarget.containerNodeId, mode: 'show' },
              'Show Status Banner',
            );
            graph = showWelcome.graph;
            graph = wire(graph, successEntryNodeId, successEntryPort, showWelcome.node.id, 'run').graph;
            successEntryNodeId = showWelcome.node.id;
            successEntryPort = 'done';
          }
        }
        if (dashboardContainer) {
          const showDash = addTaggedNode(
            graph,
            artboardId,
            'set-visibility',
            { targetNodeId: dashboardContainer.nodeId, mode: 'show' },
            `Show ${dashboardContainer.name}`,
          );
          graph = showDash.graph;
          graph = wire(graph, successEntryNodeId, successEntryPort, showDash.node.id, 'run').graph;
          successEntryNodeId = showDash.node.id;
          successEntryPort = 'done';
          if (loginCardContainer) {
            const hideLogin = addTaggedNode(
              graph,
              artboardId,
              'set-visibility',
              { targetNodeId: loginCardContainer.nodeId, mode: 'hide' },
              `Hide ${loginCardContainer.name}`,
            );
            graph = hideLogin.graph;
            graph = wire(graph, successEntryNodeId, successEntryPort, hideLogin.node.id, 'run').graph;
            successEntryNodeId = hideLogin.node.id;
            successEntryPort = 'done';
          }
        }
        if (dashboardArtboard) {
          const navStep = addTaggedNode(
            graph,
            artboardId,
            'navigate',
            { targetArtboardId: dashboardArtboard.id, mode: 'navigate', transitionType: 'dissolve', durationMs: 280 },
            `Go to ${dashboardArtboard.name}`,
          );
          graph = navStep.graph;
          graph = wire(graph, successEntryNodeId, successEntryPort, navStep.node.id, 'run').graph;
        }
      }

      const detectedPattern: SynthesizeEcoFlowResult['pattern'] = hasChatListCue
        ? 'chat'
        : isLoginFlow
          ? 'login'
          : 'form';

      graph = ensureLivePreview(graph);
      graph = autoLayoutEcoFlowGraph(graph, { autoGroup: true });
      store.setEcoFlowGraph(
        graph,
        `Sync ${detectedPattern === 'login' ? 'Login' : detectedPattern === 'chat' ? 'Chat' : 'Form'} EcoFlow`,
      );
      return {
        nodesCreated: Math.max(0, graph.nodes.length - initialNodeCount),
        edgesCreated: Math.max(0, graph.edges.length - initialEdgeCount),
        pattern: detectedPattern,
      };
    }
  }

  // =========================================================================
  // PATTERN 3: General JS addEventListener / onclick / data-nav Handlers
  // =========================================================================
  const lookup = buildElementLookupMap(bindings, combinedScript);
  let matchedAnyEvent = false;

  const wireStatementsFromHandler = (
    triggerBinding: SyncedElementBinding,
    eventKind: 'click' | 'hover-enter' | 'press',
    body: string,
  ) => {
    const actionsToWire: { readonly kind: EcoFlowNode['kind']; readonly config: Record<string, unknown>; readonly label: string }[] = [];

    // 1. target.textContent = '...' or target.innerText = '...'
    const textAssignRe =
      /([a-zA-Z_$][a-zA-Z0-9_$]*|document\.(?:getElementById|querySelector)\([^)]+\))\.(?:textContent|innerText)\s*=\s*['"`]([^'"`]*)['"`]/g;
    let tm: RegExpExecArray | null;
    while ((tm = textAssignRe.exec(body)) !== null) {
      const targetBinding = resolveJsRefToBinding(tm[1]!, lookup);
      if (!targetBinding) continue;
      const textNodeId = targetBinding.isText
        ? targetBinding.nodeId
        : resolveTextTargetId(store, targetBinding.nodeId);
      if (!textNodeId) continue;
      actionsToWire.push({
        kind: 'set-text',
        config: { targetNodeId: textNodeId, text: tm[2]! },
        label: `Set Text "${tm[2]!.slice(0, 18)}"`,
      });
    }

    // 2. Visibility toggle: target.classList.toggle('hidden'|...) / target.hidden = !...
    const toggleVisRe =
      /([a-zA-Z_$][a-zA-Z0-9_$]*|document\.(?:getElementById|querySelector)\([^)]+\))\.classList\.(toggle|add|remove)\(\s*['"`](hidden|is-hidden|d-none|invisible|collapsed|open|active|show)['"`]\s*\)/g;
    let vm: RegExpExecArray | null;
    while ((vm = toggleVisRe.exec(body)) !== null) {
      const targetBinding = resolveJsRefToBinding(vm[1]!, lookup);
      if (!targetBinding) continue;
      const method = vm[2]!;
      const clsName = vm[3]!;
      const isHideClass = ['hidden', 'is-hidden', 'd-none', 'invisible', 'collapsed'].includes(clsName);
      const mode: 'toggle' | 'show' | 'hide' =
        method === 'toggle'
          ? 'toggle'
          : method === 'add'
            ? isHideClass
              ? 'hide'
              : 'show'
            : isHideClass
              ? 'show'
              : 'hide';
      actionsToWire.push({
        kind: 'set-visibility',
        config: { targetNodeId: targetBinding.nodeId, mode },
        label: `${mode === 'toggle' ? 'Toggle' : mode === 'show' ? 'Show' : 'Hide'} ${targetBinding.name}`,
      });
    }

    // 3. target.style.display = 'none' | 'block' | 'flex'
    const displayRe =
      /([a-zA-Z_$][a-zA-Z0-9_$]*|document\.(?:getElementById|querySelector)\([^)]+\))\.style\.display\s*=\s*['"`](none|block|flex|grid|inline-flex)['"`]/g;
    let dm: RegExpExecArray | null;
    while ((dm = displayRe.exec(body)) !== null) {
      const targetBinding = resolveJsRefToBinding(dm[1]!, lookup);
      if (!targetBinding) continue;
      const mode = dm[2] === 'none' ? 'hide' : 'show';
      actionsToWire.push({
        kind: 'set-visibility',
        config: { targetNodeId: targetBinding.nodeId, mode },
        label: `${mode === 'show' ? 'Show' : 'Hide'} ${targetBinding.name}`,
      });
    }

    // 4. target.style.backgroundColor = '#...' or opacity = '...'
    const styleBgRe =
      /([a-zA-Z_$][a-zA-Z0-9_$]*|document\.(?:getElementById|querySelector)\([^)]+\))\.style\.background(?:Color)?\s*=\s*['"`]([^'"`]+)['"`]/g;
    let sm: RegExpExecArray | null;
    while ((sm = styleBgRe.exec(body)) !== null) {
      const targetBinding = resolveJsRefToBinding(sm[1]!, lookup);
      const col = parseCssColorToHex(sm[2]!);
      if (!targetBinding || !col) continue;
      actionsToWire.push({
        kind: 'set-style',
        config: {
          targetNodeId: targetBinding.nodeId,
          applyFill: true,
          fillColor: col.hex,
          durationMs: 220,
        },
        label: `Fill ${targetBinding.name}`,
      });
    }

    if (actionsToWire.length === 0) return;

    matchedAnyEvent = true;
    const evStep = addTaggedNode(
      graph,
      artboardId,
      'layer-event',
      { event: eventKind, targetNodeId: triggerBinding.nodeId },
      `On ${eventKind === 'click' ? 'Click' : eventKind === 'press' ? 'Press' : 'Hover'} ${triggerBinding.name}`,
    );
    graph = evStep.graph;

    for (const act of actionsToWire) {
      const actStep = addTaggedNode(graph, artboardId, act.kind, act.config, act.label);
      graph = actStep.graph;
      graph = wire(graph, evStep.node.id, 'trigger', actStep.node.id, 'run').graph;
    }
  };

  // Scan JS addEventListener blocks (including form submit + async arrow/fn)
  if (combinedScript.length > 0) {
    const listenerRe =
      /([a-zA-Z_$][a-zA-Z0-9_$]*|document\.(?:getElementById|querySelector)\([^)]+\))\.addEventListener\(\s*['"`](click|mouseenter|mousedown|submit)['"`]\s*,\s*(?:async\s+)?(?:function\s*\([^)]*\)|(?:\([^)]*\)|[a-zA-Z_$][a-zA-Z0-9_$]*)\s*=>)\s*\{([\s\S]*?)\}\s*\)/g;
    let lm: RegExpExecArray | null;
    while ((lm = listenerRe.exec(combinedScript)) !== null) {
      let triggerBinding = resolveJsRefToBinding(lm[1]!, lookup);
      const rawEvent = lm[2]!;
      if (triggerBinding && rawEvent === 'submit' && triggerBinding.tag === 'form') {
        const submitChild = bindings.find(
          (b) => b.parentNodeId === triggerBinding!.nodeId && isInteractiveButtonLike(b),
        );
        if (submitChild) triggerBinding = submitChild;
      }
      if (!triggerBinding) continue;
      const evMap: Record<string, 'click' | 'hover-enter' | 'press'> = {
        click: 'click',
        submit: 'click',
        mouseenter: 'hover-enter',
        mousedown: 'press',
      };
      wireStatementsFromHandler(triggerBinding, evMap[rawEvent] ?? 'click', lm[3]!);
    }
  }

  // Scan inline onclick="..." attributes
  for (const b of bindings) {
    if (b.onclickAttr) {
      wireStatementsFromHandler(b, 'click', b.onclickAttr);
    }
    // Scan declarative data-nav="<artboardId>"
    const navTarget = b.dataAttrs['nav'] as NodeId | undefined;
    if (navTarget && store.document.nodes[navTarget]?.type === 'frame') {
      matchedAnyEvent = true;
      const evStep = addTaggedNode(
        graph,
        artboardId,
        'layer-event',
        { event: 'click', targetNodeId: b.nodeId },
        `Click ${b.name}`,
      );
      graph = evStep.graph;
      const navStep = addTaggedNode(
        graph,
        artboardId,
        'navigate',
        { targetArtboardId: navTarget, mode: 'navigate', transitionType: 'dissolve', durationMs: 280 },
        `Go to ${(store.document.nodes[navTarget] as SceneNode).name}`,
      );
      graph = navStep.graph;
      graph = wire(graph, evStep.node.id, 'trigger', navStep.node.id, 'run').graph;
    }
  }

  if (matchedAnyEvent) {
    graph = ensureLivePreview(graph);
    graph = autoLayoutEcoFlowGraph(graph, { autoGroup: true });
    store.setEcoFlowGraph(graph, 'Sync EcoCode Events to EcoFlow');
    return {
      nodesCreated: Math.max(0, graph.nodes.length - initialNodeCount),
      edgesCreated: Math.max(0, graph.edges.length - initialEdgeCount),
      pattern: 'events',
    };
  }

  // If old code-synced nodes were removed (e.g. user replaced an interactive app with static UI), persist cleanup
  if (graph.nodes.length !== (store.ecoFlow?.nodes.length ?? 0)) {
    store.setEcoFlowGraph(graph, 'Clean Up Removed EcoCode Flow');
  }
  return { nodesCreated: 0, edgesCreated: 0, pattern: 'none' };
}
