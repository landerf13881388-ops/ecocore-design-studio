import { createId } from '../scene/ids';
import {
  ECOFLOW_NODE_REGISTRY,
  type EcoFlowCategory,
  type EcoFlowGraph,
  type EcoFlowGroup,
  type EcoFlowGroupColor,
  type EcoFlowNode,
  type EcoFlowNodeKind,
} from './ecoflow';

const NODE_HEADER_H = 36;
const NODE_PORT_ROW_H = 24;
const NODE_PORTS_PADDING_Y = 12;
const NODE_SUMMARY_STRIP_H = 34;

export interface EcoFlowNodeRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Estimates rendered EcoFlow node card dimensions so collision checks,
 * auto-layout, and group framing match the real canvas geometry with zero overlap.
 */
export function estimateEcoFlowNodeDimensions(
  node: Pick<EcoFlowNode, 'kind' | 'config'>,
): { readonly width: number; readonly height: number } {
  if (node.kind === 'live-preview') {
    const rawW = typeof node.config.width === 'number' ? node.config.width : 372;
    const rawH = typeof node.config.height === 'number' ? node.config.height : 300;
    return {
      width: Math.max(260, Math.min(720, Math.round(rawW))),
      height: Math.max(200, Math.min(640, Math.round(rawH))) + 76,
    };
  }
  const def = ECOFLOW_NODE_REGISTRY[node.kind];
  const width = def.defaultWidth;
  const portRows = Math.max(def.inputs.length, def.outputs.length);
  const portsH = portRows > 0 ? portRows * NODE_PORT_ROW_H + NODE_PORTS_PADDING_Y : 0;
  const height = NODE_HEADER_H + portsH + NODE_SUMMARY_STRIP_H;
  return { width, height };
}

export function getEcoFlowNodeRect(node: EcoFlowNode): EcoFlowNodeRect {
  const dims = estimateEcoFlowNodeDimensions(node);
  return {
    x: node.x,
    y: node.y,
    width: dims.width,
    height: dims.height,
  };
}

export function doEcoFlowRectsOverlap(
  a: EcoFlowNodeRect,
  b: EcoFlowNodeRect,
  gapX = 0,
  gapY = 0,
): boolean {
  return (
    a.x < b.x + b.width + gapX &&
    a.x + a.width + gapX > b.x &&
    a.y < b.y + b.height + gapY &&
    a.y + a.height + gapY > b.y
  );
}

/** Semantic left-to-right column index for a node kind when laying out or auto-placing. */
export function getCategoryColumnIndex(category: EcoFlowCategory): number {
  switch (category) {
    case 'events':
    case 'scene':
      return 0;
    case 'logic':
      return 1;
    case 'appearance':
    case 'ecomotion':
    case 'navigation':
      return 2;
    case 'preview':
      return 3;
    default:
      return 1;
  }
}

export function getDefaultColumnXForKind(kind: EcoFlowNodeKind): number {
  const col = getCategoryColumnIndex(ECOFLOW_NODE_REGISTRY[kind].category);
  return 80 + col * 340;
}

/**
 * Finds a guaranteed non-overlapping canvas coordinate using real AABB node bounding boxes.
 * Packs downwards inside the desired column first (up to 6 rows per column) before
 * stepping to an adjacent column, so newly added nodes form clean visual grids instead of piling up.
 */
export function findNonOverlappingNodeRectPosition(
  existingNodes: readonly EcoFlowNode[],
  kind: EcoFlowNodeKind,
  desiredX: number,
  desiredY: number,
  config: Readonly<Record<string, unknown>> = {},
): { readonly x: number; readonly y: number } {
  const dims = estimateEcoFlowNodeDimensions({ kind, config });
  const gapX = 36;
  const gapY = 26;
  const existingRects = existingNodes.map(getEcoFlowNodeRect);

  const collides = (px: number, py: number): boolean => {
    const candidate: EcoFlowNodeRect = {
      x: px,
      y: py,
      width: dims.width,
      height: dims.height,
    };
    return existingRects.some((r) => doEcoFlowRectsOverlap(candidate, r, gapX, gapY));
  };

  const baseX = Math.round(desiredX);
  const baseY = Math.round(desiredY);
  if (!collides(baseX, baseY)) return { x: baseX, y: baseY };

  const rowStride = dims.height + gapY;
  const colStride = dims.width + gapX + 20;
  const maxRowsPerCol = 6;
  const maxCols = Math.max(12, Math.ceil((existingNodes.length + 4) / maxRowsPerCol) + 4);

  for (let col = 0; col < maxCols; col += 1) {
    const candX = Math.round(baseX + col * colStride);
    for (let row = 0; row < maxRowsPerCol; row += 1) {
      const candY = Math.round(baseY + row * rowStride);
      if (!collides(candX, candY)) {
        return { x: candX, y: candY };
      }
    }
  }

  let maxRight = baseX;
  for (const r of existingRects) {
    if (r.x + r.width > maxRight) maxRight = r.x + r.width;
  }
  return { x: Math.round(maxRight + gapX + 20), y: baseY };
}

/** Returns all EcoFlow nodes whose center falls inside a visual group frame. */
export function getNodesInsideEcoFlowGroup(
  nodes: readonly EcoFlowNode[],
  group: EcoFlowGroup,
): readonly EcoFlowNode[] {
  const minX = group.x;
  const maxX = group.x + group.width;
  const minY = group.y;
  const maxY = group.y + group.height;
  return nodes.filter((node) => {
    const rect = getEcoFlowNodeRect(node);
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    return cx >= minX && cx <= maxX && cy >= minY && cy <= maxY;
  });
}

/** Computes a tidy padded frame enclosing a non-empty list of EcoFlow nodes. */
export function computeEcoFlowGroupBounds(
  nodes: readonly EcoFlowNode[],
  options: {
    readonly padX?: number;
    readonly padTop?: number;
    readonly padBottom?: number;
  } = {},
): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
  const padX = options.padX ?? 26;
  const padTop = options.padTop ?? 50;
  const padBottom = options.padBottom ?? 24;

  if (nodes.length === 0) {
    return { x: 80, y: 80, width: 320, height: 220 };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const node of nodes) {
    const r = getEcoFlowNodeRect(node);
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.width > maxX) maxX = r.x + r.width;
    if (r.y + r.height > maxY) maxY = r.y + r.height;
  }

  return {
    x: Math.round(minX - padX),
    y: Math.round(minY - padTop),
    width: Math.max(276, Math.round(maxX - minX + padX * 2)),
    height: Math.max(150, Math.round(maxY - minY + padTop + padBottom)),
  };
}

export function createEcoFlowGroup(
  title: string,
  color: EcoFlowGroupColor,
  bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): EcoFlowGroup {
  return {
    id: createId('efgrp'),
    title: title.trim().length > 0 ? title.trim() : 'Group',
    color,
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.max(200, Math.round(bounds.width)),
    height: Math.max(120, Math.round(bounds.height)),
  };
}

interface RoleBucket {
  readonly key: string;
  readonly title: string;
  readonly color: EcoFlowGroupColor;
  readonly nodes: EcoFlowNode[];
}

function roleKeyForNode(node: EcoFlowNode): { key: string; title: string; color: EcoFlowGroupColor } {
  const cat = ECOFLOW_NODE_REGISTRY[node.kind].category;
  if (cat === 'events' || cat === 'scene') {
    return { key: 'triggers', title: 'Triggers & Events', color: 'blue' };
  }
  if (cat === 'logic') {
    return { key: 'logic', title: 'Logic & State', color: 'violet' };
  }
  if (cat === 'preview') {
    return { key: 'preview', title: 'Live Preview', color: 'amber' };
  }
  return { key: 'actions', title: 'Actions & Visuals', color: 'emerald' };
}

/**
 * Arranges an EcoFlow graph cleanly left-to-right with zero overlapping nodes.
 * - When `autoGroup: true`: clusters nodes by functional role (Triggers & Events,
 *   Logic & State, Actions & Visuals, Live Preview), lays them out in balanced sub-grids
 *   (max 6 rows per sub-column), and creates labeled translucent `EcoFlowGroup` frames.
 * - When `autoGroup: false` (default): performs topological longest-path column layout
 *   with barycenter ordering to minimize wire crossings, wraps tall columns into tidy
 *   sub-columns, and preserves/re-fits any existing user groups.
 */
export function autoLayoutEcoFlowGraph(
  graph: EcoFlowGraph,
  options: { readonly autoGroup?: boolean } = {},
): EcoFlowGraph {
  if (graph.nodes.length === 0) return graph;

  const startX = 80;
  const startY = 80;
  const nodeGapX = 44;
  const nodeGapY = 28;
  const colGapX = 88;
  const maxRowsPerSubCol = 6;

  if (options.autoGroup === true) {
    const order = ['triggers', 'logic', 'actions', 'preview'];
    const bucketMap = new Map<string, RoleBucket>();
    for (const node of graph.nodes) {
      const info = roleKeyForNode(node);
      let bucket = bucketMap.get(info.key);
      if (bucket === undefined) {
        bucket = { ...info, nodes: [] };
        bucketMap.set(info.key, bucket);
      }
      bucket.nodes.push(node);
    }

    const orderedBuckets = order
      .map((k) => bucketMap.get(k))
      .filter((b): b is RoleBucket => b !== undefined && b.nodes.length > 0);

    const positionedById = new Map<string, EcoFlowNode>();
    const nextGroups: EcoFlowGroup[] = [];
    let cursorX = startX;
    const groupPadX = 28;
    const groupPadTop = 52;
    const groupPadBottom = 26;
    const groupGapX = 72;

    for (const bucket of orderedBuckets) {
      // Sort nodes stably inside the bucket by label/y for predictable layout
      const sorted = [...bucket.nodes].sort((a, b) => {
        if (a.y !== b.y) return a.y - b.y;
        return (a.label ?? a.kind).localeCompare(b.label ?? b.kind);
      });

      const subCols = Math.max(1, Math.ceil(sorted.length / maxRowsPerSubCol));
      const rowsPerSubCol = Math.ceil(sorted.length / subCols);
      let subCursorX = cursorX + groupPadX;
      const bucketPlaced: EcoFlowNode[] = [];

      for (let sc = 0; sc < subCols; sc += 1) {
        const slice = sorted.slice(sc * rowsPerSubCol, (sc + 1) * rowsPerSubCol);
        let maxColW = 0;
        let cursorY = startY + groupPadTop;
        for (const node of slice) {
          const dims = estimateEcoFlowNodeDimensions(node);
          const placed: EcoFlowNode = {
            ...node,
            x: Math.round(subCursorX),
            y: Math.round(cursorY),
          };
          positionedById.set(node.id, placed);
          bucketPlaced.push(placed);
          cursorY += dims.height + nodeGapY;
          if (dims.width > maxColW) maxColW = dims.width;
        }
        subCursorX += maxColW + nodeGapX;
      }

      const bounds = computeEcoFlowGroupBounds(bucketPlaced, {
        padX: groupPadX,
        padTop: groupPadTop,
        padBottom: groupPadBottom,
      });
      nextGroups.push(createEcoFlowGroup(bucket.title, bucket.color, bounds));
      cursorX = bounds.x + bounds.width + groupGapX;
    }

    return {
      ...graph,
      nodes: graph.nodes.map((n) => positionedById.get(n.id) ?? n),
      groups: nextGroups,
    };
  }

  // Record existing group membership before repositioning so user groups re-fit cleanly.
  const existingGroups = graph.groups ?? [];
  const priorGroupMembers = existingGroups.map((group) => ({
    group,
    memberIds: getNodesInsideEcoFlowGroup(graph.nodes, group).map((n) => n.id),
  }));

  // Build adjacency & degree maps
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  for (const n of graph.nodes) {
    incoming.set(n.id, []);
    outgoing.set(n.id, []);
  }
  for (const e of graph.edges) {
    if (!nodeIds.has(e.fromNodeId) || !nodeIds.has(e.toNodeId)) continue;
    outgoing.get(e.fromNodeId)!.push(e.toNodeId);
    incoming.get(e.toNodeId)!.push(e.fromNodeId);
  }

  // Compute topological column index via Bellman-Ford style longest-path relaxation
  // capped safely to handle cycles cleanly.
  const colIndex = new Map<string, number>();
  for (const n of graph.nodes) {
    const hasEdges = (incoming.get(n.id)?.length ?? 0) > 0 || (outgoing.get(n.id)?.length ?? 0) > 0;
    if (!hasEdges) {
      colIndex.set(n.id, getCategoryColumnIndex(ECOFLOW_NODE_REGISTRY[n.kind].category));
    } else if ((incoming.get(n.id)?.length ?? 0) === 0) {
      colIndex.set(n.id, 0);
    } else {
      colIndex.set(n.id, 1);
    }
  }

  const maxRelaxIters = Math.min(graph.nodes.length, 16);
  for (let iter = 0; iter < maxRelaxIters; iter += 1) {
    let changed = false;
    for (const e of graph.edges) {
      const fromCol = colIndex.get(e.fromNodeId);
      const toCol = colIndex.get(e.toNodeId);
      if (fromCol === undefined || toCol === undefined) continue;
      if (toCol <= fromCol && fromCol + 1 <= maxRelaxIters) {
        colIndex.set(e.toNodeId, fromCol + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Keep live-preview nodes at the rightmost column so preview sits cleanly on the right
  let maxNonPreviewCol = 0;
  for (const n of graph.nodes) {
    if (n.kind !== 'live-preview') {
      const c = colIndex.get(n.id) ?? 0;
      if (c > maxNonPreviewCol) maxNonPreviewCol = c;
    }
  }
  for (const n of graph.nodes) {
    if (n.kind === 'live-preview') {
      colIndex.set(n.id, Math.max(colIndex.get(n.id) ?? 0, maxNonPreviewCol + 1));
    }
  }

  // Group nodes by column index
  const columnsMap = new Map<number, EcoFlowNode[]>();
  for (const n of graph.nodes) {
    const c = colIndex.get(n.id) ?? 0;
    const list = columnsMap.get(c);
    if (list === undefined) columnsMap.set(c, [n]);
    else list.push(n);
  }
  const sortedColKeys = [...columnsMap.keys()].sort((a, b) => a - b);

  // Place columns left-to-right; sort each column by average upstream Y (barycenter)
  const placedMap = new Map<string, EcoFlowNode>();
  let cursorX = startX;

  for (const colKey of sortedColKeys) {
    const colNodes = columnsMap.get(colKey)!;
    colNodes.sort((a, b) => {
      const avgParentY = (node: EcoFlowNode): number => {
        const parents = incoming.get(node.id) ?? [];
        const ys: number[] = [];
        for (const pid of parents) {
          const p = placedMap.get(pid);
          if (p !== undefined) ys.push(p.y);
        }
        if (ys.length === 0) return node.y;
        return ys.reduce((acc, v) => acc + v, 0) / ys.length;
      };
      const ya = avgParentY(a);
      const yb = avgParentY(b);
      if (ya !== yb) return ya - yb;
      return (a.label ?? a.kind).localeCompare(b.label ?? b.kind);
    });

    const subCols = Math.max(1, Math.ceil(colNodes.length / maxRowsPerSubCol));
    const rowsPerSubCol = Math.ceil(colNodes.length / subCols);

    for (let sc = 0; sc < subCols; sc += 1) {
      const slice = colNodes.slice(sc * rowsPerSubCol, (sc + 1) * rowsPerSubCol);
      let maxW = 0;
      let cursorY = startY;
      for (const node of slice) {
        const dims = estimateEcoFlowNodeDimensions(node);
        const placed: EcoFlowNode = {
          ...node,
          x: Math.round(cursorX),
          y: Math.round(cursorY),
        };
        placedMap.set(node.id, placed);
        cursorY += dims.height + nodeGapY;
        if (dims.width > maxW) maxW = dims.width;
      }
      cursorX += maxW + (sc < subCols - 1 ? nodeGapX : colGapX);
    }
  }

  const nextNodes = graph.nodes.map((n) => placedMap.get(n.id) ?? n);

  // Re-fit any existing user groups around their repositioned member nodes
  const nextGroups = priorGroupMembers.map(({ group, memberIds }) => {
    if (memberIds.length === 0) return group;
    const memberNodes = memberIds
      .map((id) => placedMap.get(id))
      .filter((n): n is EcoFlowNode => n !== undefined);
    if (memberNodes.length === 0) return group;
    const bounds = computeEcoFlowGroupBounds(memberNodes);
    return {
      ...group,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    };
  });

  return {
    ...graph,
    nodes: nextNodes,
    ...(nextGroups.length > 0 ? { groups: nextGroups } : {}),
  };
}

export interface EcoFlowGraphAudit {
  readonly totalNodes: number;
  readonly totalEdges: number;
  readonly totalGroups: number;
  readonly unwiredNodeIds: readonly string[];
  readonly unwiredCount: number;
  readonly overlappingPairCount: number;
  readonly hasOverlappingNodes: boolean;
  readonly issues: readonly string[];
}

/**
 * Audits an EcoFlow graph for unwired logic nodes and overlapping cards so
 * EcoBot (and the UI) can detect incomplete wiring or messy layouts before claiming success.
 */
export function auditEcoFlowGraph(graph: EcoFlowGraph): EcoFlowGraphAudit {
  const inDegree = new Map<string, number>();
  const outDegree = new Map<string, number>();
  for (const n of graph.nodes) {
    inDegree.set(n.id, 0);
    outDegree.set(n.id, 0);
  }
  for (const e of graph.edges) {
    if (outDegree.has(e.fromNodeId)) {
      outDegree.set(e.fromNodeId, (outDegree.get(e.fromNodeId) ?? 0) + 1);
    }
    if (inDegree.has(e.toNodeId)) {
      inDegree.set(e.toNodeId, (inDegree.get(e.toNodeId) ?? 0) + 1);
    }
  }

  const unwiredNodeIds: string[] = [];
  const issues: string[] = [];

  for (const node of graph.nodes) {
    if (node.kind === 'live-preview' || node.kind === 'artboard') continue;
    const inc = inDegree.get(node.id) ?? 0;
    const out = outDegree.get(node.id) ?? 0;
    if (node.kind === 'layer-event' || node.kind === 'text-input') {
      if (out === 0) {
        unwiredNodeIds.push(node.id);
      }
    } else if (
      node.kind === 'set-text' ||
      node.kind === 'set-style' ||
      node.kind === 'set-transform' ||
      node.kind === 'set-visibility' ||
      node.kind === 'navigate' ||
      node.kind === 'overlay'
    ) {
      if (inc === 0) {
        unwiredNodeIds.push(node.id);
      }
    } else if (inc === 0 && out === 0) {
      unwiredNodeIds.push(node.id);
    }
  }

  if (unwiredNodeIds.length > 0) {
    issues.push(
      `${unwiredNodeIds.length} EcoFlow node(s) are not wired (${unwiredNodeIds.slice(0, 6).join(', ')}${unwiredNodeIds.length > 6 ? ', …' : ''}). Connect them with connect_ecoflow_ports before claiming interactions work.`,
    );
  }

  const rects = graph.nodes.map(getEcoFlowNodeRect);
  let overlappingPairCount = 0;
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      if (doEcoFlowRectsOverlap(rects[i]!, rects[j]!, 0, 0)) {
        overlappingPairCount += 1;
      }
    }
  }
  if (overlappingPairCount > 0) {
    issues.push(
      `${overlappingPairCount} pair(s) of EcoFlow nodes overlap on the canvas. Call arrange_ecoflow_graph to organize them cleanly.`,
    );
  }

  return {
    totalNodes: graph.nodes.length,
    totalEdges: graph.edges.length,
    totalGroups: graph.groups?.length ?? 0,
    unwiredNodeIds,
    unwiredCount: unwiredNodeIds.length,
    overlappingPairCount,
    hasOverlappingNodes: overlappingPairCount > 0,
    issues,
  };
}

/**
 * Pure, safe recursive-descent arithmetic evaluator (`+`, `-`, `*`, `×`, `/`, `÷`, `(`, `)`, decimals, unary +/-).
 * Never uses `eval` or `Function`. Returns `null` on syntax error, division by zero, or non-finite output.
 */
export function evaluateSafeArithmeticExpression(raw: string): number | null {
  const normalized = raw
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[،٫]/g, '.')
    .replace(/[×xX]/g, '*')
    .replace(/[÷]/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/\s+/g, '');

  if (normalized.length === 0 || normalized.length > 128) return null;
  if (!/^[0-9+\-*/().%]+$/.test(normalized)) return null;

  let pos = 0;
  const peek = (): string => normalized[pos] ?? '';
  const consume = (): string => normalized[pos++] ?? '';

  const parseExpression = (): number | null => {
    let left = parseTerm();
    if (left === null) return null;
    while (peek() === '+' || peek() === '-') {
      const op = consume();
      const right = parseTerm();
      if (right === null) return null;
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseTerm = (): number | null => {
    let left = parseFactor();
    if (left === null) return null;
    while (peek() === '*' || peek() === '/') {
      const op = consume();
      const right = parseFactor();
      if (right === null) return null;
      if (op === '/') {
        if (Math.abs(right) < 1e-12) return null;
        left /= right;
      } else {
        left *= right;
      }
    }
    return left;
  };

  const parseFactor = (): number | null => {
    if (peek() === '+') {
      consume();
      return parseFactor();
    }
    if (peek() === '-') {
      consume();
      const val = parseFactor();
      return val === null ? null : -val;
    }
    let val: number | null;
    if (peek() === '(') {
      consume();
      const inner = parseExpression();
      if (inner === null || peek() !== ')') return null;
      consume();
      val = inner;
    } else {
      const start = pos;
      let sawDot = false;
      let sawDigit = false;
      while (pos < normalized.length) {
        const ch = peek();
        if (ch >= '0' && ch <= '9') {
          sawDigit = true;
          consume();
        } else if (ch === '.' && !sawDot) {
          sawDot = true;
          consume();
        } else {
          break;
        }
      }
      if (!sawDigit) return null;
      const num = Number(normalized.slice(start, pos));
      val = Number.isFinite(num) ? num : null;
    }
    if (val === null) return null;
    while (peek() === '%') {
      consume();
      val /= 100;
    }
    return val;
  };

  const result = parseExpression();
  if (result === null || pos !== normalized.length || !Number.isFinite(result)) {
    return null;
  }
  // Eliminate classic IEEE-754 noise such as 0.1 + 0.2 = 0.30000000000000004
  const rounded = Number(result.toPrecision(12));
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Formats a calculator/expression result cleanly without trailing float artifacts. */
export function formatArithmeticResult(value: number): string {
  if (!Number.isFinite(value)) return 'Error';
  const cleaned = Number(value.toPrecision(12));
  return String(Object.is(cleaned, -0) ? 0 : cleaned);
}

/**
 * Returns the ordered list of EcoFlow node IDs intersecting a world-space
 * marquee rectangle, optionally merged additively with `baseSelectedIds`.
 */
export function selectEcoFlowNodesInMarquee(
  nodes: readonly EcoFlowNode[],
  marqueeWorldRect: EcoFlowNodeRect,
  baseSelectedIds: readonly string[] = [],
  additive = false,
): readonly string[] {
  const hits: string[] = [];
  for (const node of nodes) {
    if (doEcoFlowRectsOverlap(getEcoFlowNodeRect(node), marqueeWorldRect)) {
      hits.push(node.id);
    }
  }
  if (!additive || baseSelectedIds.length === 0) {
    return hits;
  }
  const seen = new Set(baseSelectedIds);
  const merged = [...baseSelectedIds];
  for (const id of hits) {
    if (!seen.has(id)) {
      seen.add(id);
      merged.push(id);
    }
  }
  return merged;
}
