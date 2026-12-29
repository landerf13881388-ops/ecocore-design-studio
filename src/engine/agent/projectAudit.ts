import type { DesignDocument } from '../document/document';
import {
  ECOFLOW_NODE_REGISTRY,
  type EcoFlowEdge,
  type EcoFlowGraph,
  type EcoFlowNode,
} from '../prototype/ecoflow';
import { auditEcoFlowGraph } from '../prototype/ecoflowLayout';
import { clipHasAnimation, getMotionClips } from '../prototype/motion';
import type { NodeId } from '../scene/ids';
import type { SceneNode } from '../scene/node';
import type { EcoBotCodeFileSnapshot } from './types';

export type ProjectAuditDomain = 'design' | 'ecomotion' | 'ecoflow' | 'ecocode';
export type ProjectAuditSeverity = 'error' | 'warning' | 'info';

export interface ProjectAuditIssue {
  readonly domain: ProjectAuditDomain;
  readonly severity: ProjectAuditSeverity;
  readonly code: string;
  readonly message: string;
  readonly targetId?: string | undefined;
  readonly targetName?: string | undefined;
  readonly suggestedFix?: string | undefined;
}

export interface ProjectAuditOptions {
  readonly domains?: readonly ProjectAuditDomain[];
  readonly focusNodeId?: NodeId | string;
  readonly maxIssues?: number;
  readonly hasAsset?: (assetId: string) => boolean;
  readonly codeFiles?: readonly EcoBotCodeFileSnapshot[];
  readonly previewHtml?: string;
}

export interface ProjectAuditDomainCounts {
  readonly error: number;
  readonly warning: number;
  readonly info: number;
  readonly total: number;
}

export interface ProjectAuditReport {
  readonly ok: boolean;
  readonly counts: {
    readonly error: number;
    readonly warning: number;
    readonly info: number;
    readonly total: number;
  };
  readonly byDomain: Readonly<Record<ProjectAuditDomain, ProjectAuditDomainCounts>>;
  readonly issues: readonly ProjectAuditIssue[];
  readonly truncated: boolean;
  readonly summary: string;
}

const ALL_DOMAINS: readonly ProjectAuditDomain[] = ['design', 'ecomotion', 'ecoflow', 'ecocode'];

const SEVERITY_RANK: Readonly<Record<ProjectAuditSeverity, number>> = {
  error: 0,
  warning: 1,
  info: 2,
};

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

/** Stable identity key for baseline vs post-edit diffing in the Quality Gate. */
export function auditIssueKey(issue: ProjectAuditIssue): string {
  return `${issue.domain}|${issue.severity}|${issue.code}|${issue.targetId ?? ''}`;
}

export function formatAuditIssuesForPrompt(issues: readonly ProjectAuditIssue[], max = 12): string {
  const shown = issues.slice(0, max);
  const lines = shown.map((issue, idx) => {
    const target = issue.targetId ? ` [${issue.targetId}]` : '';
    const fix = issue.suggestedFix ? ` Fix: ${issue.suggestedFix}` : '';
    return `${idx + 1}. (${issue.domain}/${issue.code})${target} ${issue.message}${fix}`;
  });
  if (issues.length > shown.length) {
    lines.push(`...and ${issues.length - shown.length} more issue(s).`);
  }
  return lines.join('\n');
}

function collectFocusSubtree(doc: DesignDocument, focusNodeId: string): Set<string> | null {
  if (!(focusNodeId in doc.nodes)) return null;
  const set = new Set<string>();
  const stack: string[] = [focusNodeId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (set.has(id)) continue;
    set.add(id);
    const node = doc.nodes[id as NodeId];
    if (node === undefined) continue;
    for (const childId of node.children) {
      stack.push(childId);
    }
  }
  return set;
}

function isTopLevelArtboard(doc: DesignDocument, node: SceneNode): boolean {
  return node.parent === doc.rootId && node.type === 'frame';
}

function firstSolidFillColor(node: SceneNode): string | null {
  for (const fill of node.fills) {
    if (fill.type === 'solid') return `${fill.color}@${fill.opacity}`;
  }
  return null;
}

function auditDesign(
  doc: DesignDocument,
  issues: ProjectAuditIssue[],
  focusSet: Set<string> | null,
  hasAsset?: (assetId: string) => boolean,
): void {
  const nodes = Object.values(doc.nodes);
  for (const node of nodes) {
    if (node.id === doc.rootId) continue;
    if (focusSet !== null && !focusSet.has(node.id)) continue;

    // 1. Empty top-level artboards
    if (isTopLevelArtboard(doc, node) && node.children.length === 0) {
      issues.push({
        domain: 'design',
        severity: 'warning',
        code: 'EMPTY_ARTBOARD',
        message: `Artboard "${node.name}" has no layers inside it.`,
        targetId: node.id,
        targetName: node.name,
        suggestedFix: 'Add UI layers to this artboard or remove it if unused.',
      });
    }

    // 2. Zero or negative dimensions on visible nodes
    if (node.visible && node.type !== 'line' && node.type !== 'path') {
      const w = node.size.width;
      const h = node.size.height;
      if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
        issues.push({
          domain: 'design',
          severity: 'error',
          code: 'INVALID_NODE_SIZE',
          message: `Visible layer "${node.name}" (${node.type}) has invalid size (${w}×${h}).`,
          targetId: node.id,
          targetName: node.name,
          suggestedFix: 'Update width and height to positive finite values.',
        });
      }
    }

    // 3. Image layers missing source or missing from assetStore
    if (node.type === 'image') {
      const hasAssetId = typeof node.assetId === 'string' && node.assetId.trim().length > 0;
      const hasSrc = typeof node.src === 'string' && node.src.trim().length > 0;
      if (!hasAssetId && !hasSrc) {
        issues.push({
          domain: 'design',
          severity: 'error',
          code: 'IMAGE_MISSING_SOURCE',
          message: `Image layer "${node.name}" has no assetId or src.`,
          targetId: node.id,
          targetName: node.name,
          suggestedFix: 'Assign a valid image asset or remove the empty image layer.',
        });
      } else if (hasAssetId && hasAsset !== undefined && !hasAsset(node.assetId!)) {
        issues.push({
          domain: 'design',
          severity: 'error',
          code: 'IMAGE_ASSET_MISSING',
          message: `Image layer "${node.name}" references missing asset "${node.assetId}".`,
          targetId: node.id,
          targetName: node.name,
          suggestedFix: 'Re-import/regenerate the asset or remove the broken image layer.',
        });
      }
    }

    // 4. Text vertical clipping / overflow heuristic on fixed-height text nodes
    if (node.visible && node.type === 'text' && node.text.trim().length > 0) {
      const lineHeightPx =
        Number.isFinite(node.lineHeight) && node.lineHeight > 0
          ? node.fontSize * node.lineHeight
          : node.fontSize * 1.2;
      const lines = node.text.split('\n');
      const explicitLines = lines.length;
      const approxCharsPerLine = Math.max(1, Math.floor(node.size.width / Math.max(4, node.fontSize * 0.56)));
      const longestLine = lines.reduce((max, line) => Math.max(max, line.length), 0);
      const wrappedLines = Math.max(explicitLines, Math.ceil(longestLine / approxCharsPerLine));
      if (node.size.height > 0 && node.size.height < lineHeightPx * 0.85) {
        issues.push({
          domain: 'design',
          severity: 'warning',
          code: 'TEXT_HEIGHT_CLIPPED',
          message: `Text "${node.name}" height (${Math.round(node.size.height)}px) is smaller than one line (${Math.round(lineHeightPx)}px).`,
          targetId: node.id,
          targetName: node.name,
          suggestedFix: 'Increase text layer height or reduce fontSize.',
        });
      } else if (
        node.autoSize === 'fixed' &&
        wrappedLines > 1 &&
        node.size.height < wrappedLines * lineHeightPx * 0.8
      ) {
        issues.push({
          domain: 'design',
          severity: 'warning',
          code: 'TEXT_LIKELY_OVERFLOW',
          message: `Fixed text box "${node.name}" (~${wrappedLines} lines) may overflow height ${Math.round(node.size.height)}px.`,
          targetId: node.id,
          targetName: node.name,
          suggestedFix: 'Increase height/width or switch autoSize mode so text is not clipped.',
        });
      }
    }

    // 5. Visible child completely outside its clipping parent frame
    if (node.visible && node.parent !== null && node.parent !== doc.rootId) {
      const parent = doc.nodes[node.parent];
      if (parent !== undefined && parent.type === 'frame' && parent.clipsContent) {
        const px = node.position.x;
        const py = node.position.y;
        const pw = Math.max(0, node.size.width);
        const ph = Math.max(0, node.size.height);
        const outside =
          px + pw < -1 ||
          py + ph < -1 ||
          px > parent.size.width + 1 ||
          py > parent.size.height + 1;
        if (outside) {
          issues.push({
            domain: 'design',
            severity: 'warning',
            code: 'NODE_OUTSIDE_CLIPPING_PARENT',
            message: `Layer "${node.name}" lies completely outside clipping container "${parent.name}".`,
            targetId: node.id,
            targetName: node.name,
            suggestedFix: 'Move the layer inside parent bounds or disable clipsContent if intentional.',
          });
        }
      }
    }

    // 6. Exact duplicate overlapping siblings
    if (node.children.length >= 2) {
      const seen = new Map<string, SceneNode>();
      for (const childId of node.children) {
        const child = doc.nodes[childId];
        if (child === undefined || !child.visible) continue;
        if (focusSet !== null && !focusSet.has(child.id)) continue;
        const contentKey =
          child.type === 'text'
            ? child.text
            : child.type === 'image'
              ? child.assetId ?? child.src
              : firstSolidFillColor(child) ?? '';
        const sig = [
          child.type,
          Math.round(child.position.x),
          Math.round(child.position.y),
          Math.round(child.size.width),
          Math.round(child.size.height),
          contentKey,
        ].join('|');
        const prev = seen.get(sig);
        if (prev !== undefined) {
          issues.push({
            domain: 'design',
            severity: 'warning',
            code: 'DUPLICATE_OVERLAPPING_SIBLING',
            message: `Layer "${child.name}" duplicates "${prev.name}" at the exact same position and size.`,
            targetId: child.id,
            targetName: child.name,
            suggestedFix: 'Remove the duplicate layer or reposition it.',
          });
        } else {
          seen.set(sig, child);
        }
      }
    }
  }
}

function hasAncestorClickTrigger(doc: DesignDocument, node: SceneNode, clipMode: string): string | null {
  let parentId = node.parent;
  const visited = new Set<string>();
  while (parentId !== null && parentId !== doc.rootId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = doc.nodes[parentId];
    if (parent === undefined) break;
    if (parent.motion !== undefined) {
      for (const pClip of getMotionClips(parent.motion)) {
        if (pClip.trigger === 'click' && pClip.mode === clipMode) {
          return parent.name;
        }
      }
    }
    parentId = parent.parent;
  }
  return null;
}

function auditEcoMotion(
  doc: DesignDocument,
  issues: ProjectAuditIssue[],
  focusSet: Set<string> | null,
): void {
  for (const node of Object.values(doc.nodes)) {
    if (node.motion === undefined) continue;
    if (focusSet !== null && !focusSet.has(node.id)) continue;

    const clips = getMotionClips(node.motion);
    for (const clip of clips) {
      // 1. Invalid explicit duration
      if (clip.durationMs !== undefined && (!Number.isFinite(clip.durationMs) || clip.durationMs <= 0)) {
        issues.push({
          domain: 'ecomotion',
          severity: 'error',
          code: 'MOTION_INVALID_DURATION',
          message: `Motion clip "${clip.name}" on "${node.name}" has invalid duration (${clip.durationMs}ms).`,
          targetId: node.id,
          targetName: node.name,
          suggestedFix: 'Set clip durationMs to a positive number (e.g. 300).',
        });
      }

      // 2. Deleted hitTargetNodeId
      if (clip.hitTargetNodeId !== undefined && !(clip.hitTargetNodeId in doc.nodes)) {
        issues.push({
          domain: 'ecomotion',
          severity: 'error',
          code: 'MOTION_DELETED_HIT_TARGET',
          message: `Motion clip "${clip.name}" on "${node.name}" references deleted hit target "${clip.hitTargetNodeId}".`,
          targetId: node.id,
          targetName: node.name,
          suggestedFix: 'Update or clear hitTargetNodeId on the clip.',
        });
      }

      // 3. Empty clip (no keyframes, channels, or preset blocks)
      if (!clipHasAnimation(clip)) {
        issues.push({
          domain: 'ecomotion',
          severity: 'warning',
          code: 'MOTION_EMPTY_CLIP',
          message: `Motion clip "${clip.name}" on "${node.name}" has no animation keyframes, tracks, or presets.`,
          targetId: node.id,
          targetName: node.name,
          suggestedFix: 'Add keyframes/preset blocks or delete the empty clip.',
        });
      }

      // 4. Channel tracks referencing deleted nodes or duplicate (nodeId, channel) pairs
      const seenChannelKeys = new Set<string>();
      const allTracks = [
        ...(clip.channelTracks ?? []),
        ...(clip.reverseChannelTracks ?? []).map((t) => ({ ...t, __rev: true })),
      ];
      for (const track of allTracks) {
        if (!(track.nodeId in doc.nodes)) {
          issues.push({
            domain: 'ecomotion',
            severity: 'error',
            code: 'MOTION_DELETED_TRACK_NODE',
            message: `Motion clip "${clip.name}" on "${node.name}" animates deleted layer "${track.nodeId}".`,
            targetId: node.id,
            targetName: node.name,
            suggestedFix: 'Remove the stale channel track referencing the deleted node.',
          });
        }
        const trackSide = '__rev' in track ? 'rev' : 'fwd';
        const dedupeKey = `${trackSide}|${track.nodeId}|${track.channel}`;
        if (seenChannelKeys.has(dedupeKey)) {
          issues.push({
            domain: 'ecomotion',
            severity: 'warning',
            code: 'MOTION_DUPLICATE_CHANNEL_TRACK',
            message: `Motion clip "${clip.name}" on "${node.name}" has duplicate "${track.channel}" tracks for node "${track.nodeId}".`,
            targetId: node.id,
            targetName: node.name,
            suggestedFix: 'Merge or remove the duplicate channel track.',
          });
        } else {
          seenChannelKeys.add(dedupeKey);
        }
      }

      // 5. Preset blocks referencing deleted nodes
      const allPresets = [...(clip.presetBlocks ?? []), ...(clip.reversePresetBlocks ?? [])];
      for (const block of allPresets) {
        if (!(block.nodeId in doc.nodes)) {
          issues.push({
            domain: 'ecomotion',
            severity: 'error',
            code: 'MOTION_DELETED_PRESET_NODE',
            message: `Preset "${block.presetId}" in clip "${clip.name}" on "${node.name}" references deleted layer "${block.nodeId}".`,
            targetId: node.id,
            targetName: node.name,
            suggestedFix: 'Remove the stale preset block referencing the deleted node.',
          });
        }
      }

      // 6. Ancestor + descendant both defining click trigger with same mode
      if (clip.trigger === 'click') {
        const conflictParent = hasAncestorClickTrigger(doc, node, clip.mode);
        if (conflictParent !== null) {
          issues.push({
            domain: 'ecomotion',
            severity: 'warning',
            code: 'MOTION_NESTED_CLICK_CONFLICT',
            message: `Click clip "${clip.name}" on "${node.name}" is nested inside "${conflictParent}" which also has a click (${clip.mode}) trigger.`,
            targetId: node.id,
            targetName: node.name,
            suggestedFix: 'Keep the click trigger on either the parent or the child to avoid double toggles.',
          });
        }
      }

      // 7. Interactive layer resting invisible at opacity 0
      if (
        (clip.trigger === 'click' || clip.trigger === 'hover' || clip.trigger === 'press') &&
        node.opacity <= 0
      ) {
        issues.push({
          domain: 'ecomotion',
          severity: 'warning',
          code: 'MOTION_INVISIBLE_TRIGGER',
          message: `Interactive layer "${node.name}" (${clip.trigger}) rests at opacity 0 and may be unclickable/invisible.`,
          targetId: node.id,
          targetName: node.name,
          suggestedFix: 'Set base opacity > 0 or bind hitTargetNodeId to a visible trigger layer.',
        });
      }
    }
  }
}

const PURE_CYCLE_BREAKERS = new Set([
  'delay',
  'interval',
  'layer-event',
  'text-input',
  'page-load',
  'artboard',
]);

function detectImmediateCycle(graph: EcoFlowGraph, nodeById: Map<string, EcoFlowNode>): string[] | null {
  const adjacency = new Map<string, string[]>();
  for (const e of graph.edges) {
    const from = nodeById.get(e.fromNodeId);
    const to = nodeById.get(e.toNodeId);
    if (!from || !to) continue;
    if (PURE_CYCLE_BREAKERS.has(from.kind) || PURE_CYCLE_BREAKERS.has(to.kind)) continue;
    const list = adjacency.get(from.id);
    if (list) list.push(to.id);
    else adjacency.set(from.id, [to.id]);
  }

  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];

  const dfs = (id: string): string[] | null => {
    state.set(id, 1);
    stack.push(id);
    for (const next of adjacency.get(id) ?? []) {
      const nextState = state.get(next) ?? 0;
      if (nextState === 1) {
        const startIdx = stack.indexOf(next);
        return stack.slice(startIdx);
      }
      if (nextState === 0) {
        const found = dfs(next);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };

  for (const id of adjacency.keys()) {
    if ((state.get(id) ?? 0) === 0) {
      const cycle = dfs(id);
      if (cycle) return cycle;
    }
  }
  return null;
}

function validateEdgePorts(
  edge: EcoFlowEdge,
  nodeById: Map<string, EcoFlowNode>,
): string | null {
  const fromNode = nodeById.get(edge.fromNodeId);
  const toNode = nodeById.get(edge.toNodeId);
  if (!fromNode || !toNode) return null; // handled as dangling edge
  const fromDef = ECOFLOW_NODE_REGISTRY[fromNode.kind];
  const toDef = ECOFLOW_NODE_REGISTRY[toNode.kind];
  if (fromDef && !fromDef.outputs.some((p) => p.id === edge.fromPort)) {
    return `Edge "${edge.id}" uses unknown output port "${edge.fromPort}" on node "${fromNode.kind}" (${fromNode.id}).`;
  }
  if (toDef && !toDef.inputs.some((p) => p.id === edge.toPort)) {
    return `Edge "${edge.id}" uses unknown input port "${edge.toPort}" on node "${toNode.kind}" (${toNode.id}).`;
  }
  return null;
}

function auditEcoFlow(doc: DesignDocument, issues: ProjectAuditIssue[]): void {
  const graph = doc.ecoFlow;
  if (graph === undefined || (graph.nodes.length === 0 && graph.edges.length === 0)) return;

  const nodeById = new Map<string, EcoFlowNode>();
  for (const node of graph.nodes) {
    nodeById.set(node.id, node);
  }

  // 1. Reuse existing EcoFlow layout & unwired-node auditor
  const baseAudit = auditEcoFlowGraph(graph);
  if (baseAudit.unwiredNodeIds.length > 0) {
    issues.push({
      domain: 'ecoflow',
      severity: 'warning',
      code: 'ECOFLOW_UNWIRED_NODES',
      message: `${baseAudit.unwiredCount} EcoFlow node(s) are not wired (${baseAudit.unwiredNodeIds.slice(0, 6).join(', ')}${baseAudit.unwiredNodeIds.length > 6 ? ', …' : ''}).`,
      targetId: baseAudit.unwiredNodeIds[0],
      suggestedFix: 'Connect unwired nodes with connect_ecoflow_ports or remove unused nodes.',
    });
  }
  if (baseAudit.overlappingPairCount > 0) {
    issues.push({
      domain: 'ecoflow',
      severity: 'info',
      code: 'ECOFLOW_OVERLAPPING_CARDS',
      message: `${baseAudit.overlappingPairCount} pair(s) of EcoFlow cards overlap visually.`,
      suggestedFix: 'Run arrange_ecoflow_graph to tidy card layout.',
    });
  }

  // 2. Dangling edges & invalid ports
  for (const edge of graph.edges) {
    if (!nodeById.has(edge.fromNodeId) || !nodeById.has(edge.toNodeId)) {
      issues.push({
        domain: 'ecoflow',
        severity: 'error',
        code: 'ECOFLOW_DANGLING_EDGE',
        message: `EcoFlow edge "${edge.id}" points to a missing node (${edge.fromNodeId} → ${edge.toNodeId}).`,
        targetId: edge.id,
        suggestedFix: 'Delete the dangling edge or restore the missing node.',
      });
      continue;
    }
    const portErr = validateEdgePorts(edge, nodeById);
    if (portErr !== null) {
      issues.push({
        domain: 'ecoflow',
        severity: 'error',
        code: 'ECOFLOW_INVALID_PORT',
        message: portErr,
        targetId: edge.id,
        suggestedFix: 'Reconnect using valid port IDs for those node kinds.',
      });
    }
  }

  // 3. Broken references to deleted document nodes, artboards, clips, or variables
  const motionAssetIds = new Set((doc.motionAssets ?? []).map((a) => a.id));
  const seenMotionBindings = new Map<string, string>();
  for (const node of graph.nodes) {
    const cfg = node.config;
    const targetNodeId = typeof cfg.targetNodeId === 'string' && cfg.targetNodeId.length > 0 ? cfg.targetNodeId : null;
    if (targetNodeId !== null && !(targetNodeId in doc.nodes)) {
      issues.push({
        domain: 'ecoflow',
        severity: 'error',
        code: 'ECOFLOW_DELETED_TARGET_NODE',
        message: `EcoFlow "${node.kind}" node (${node.id}) targets deleted layer "${targetNodeId}".`,
        targetId: node.id,
        targetName: node.label ?? node.kind,
        suggestedFix: 'Update targetNodeId to an existing layer or remove this EcoFlow node.',
      });
    }

    const sourceNodeId = typeof cfg.sourceNodeId === 'string' && cfg.sourceNodeId.length > 0 ? cfg.sourceNodeId : null;
    if (sourceNodeId !== null && !(sourceNodeId in doc.nodes)) {
      issues.push({
        domain: 'ecoflow',
        severity: 'error',
        code: 'ECOFLOW_DELETED_SOURCE_NODE',
        message: `EcoFlow "${node.kind}" node (${node.id}) references deleted source layer "${sourceNodeId}".`,
        targetId: node.id,
        targetName: node.label ?? node.kind,
        suggestedFix: 'Update sourceNodeId or remove the orphaned EcoFlow node.',
      });
    }

    const artboardId = typeof cfg.artboardId === 'string' && cfg.artboardId.length > 0 ? cfg.artboardId : null;
    if (artboardId !== null && !(artboardId in doc.nodes)) {
      issues.push({
        domain: 'ecoflow',
        severity: 'error',
        code: 'ECOFLOW_DELETED_ARTBOARD',
        message: `EcoFlow "${node.kind}" node (${node.id}) references deleted artboard "${artboardId}".`,
        targetId: node.id,
        targetName: node.label ?? node.kind,
        suggestedFix: 'Point this node to a valid artboard ID.',
      });
    }

    const targetArtboardId =
      typeof cfg.targetArtboardId === 'string' && cfg.targetArtboardId.length > 0
        ? cfg.targetArtboardId
        : null;
    if (targetArtboardId !== null && !(targetArtboardId in doc.nodes)) {
      issues.push({
        domain: 'ecoflow',
        severity: 'error',
        code: 'ECOFLOW_DELETED_TARGET_ARTBOARD',
        message: `EcoFlow "${node.kind}" node (${node.id}) navigates to deleted artboard "${targetArtboardId}".`,
        targetId: node.id,
        targetName: node.label ?? node.kind,
        suggestedFix: 'Point targetArtboardId to an existing artboard.',
      });
    }

    const variableId = typeof cfg.variableId === 'string' && cfg.variableId.length > 0 ? cfg.variableId : null;
    if (variableId !== null && !(variableId in doc.variables)) {
      issues.push({
        domain: 'ecoflow',
        severity: 'error',
        code: 'ECOFLOW_DELETED_VARIABLE',
        message: `EcoFlow "${node.kind}" node (${node.id}) references missing variable "${variableId}".`,
        targetId: node.id,
        targetName: node.label ?? node.kind,
        suggestedFix: 'Create the variable with upsert_variable or update variableId.',
      });
    }

    if (node.kind === 'ecomotion-card') {
      const clipId = typeof cfg.clipId === 'string' && cfg.clipId.length > 0 ? cfg.clipId : null;
      const assetId = typeof cfg.assetId === 'string' && cfg.assetId.length > 0 ? cfg.assetId : null;
      if (assetId !== null && !motionAssetIds.has(assetId)) {
        issues.push({
          domain: 'ecoflow',
          severity: 'warning',
          code: 'ECOFLOW_MISSING_MOTION_ASSET',
          message: `EcoMotion card (${node.id}) references missing motionAsset "${assetId}".`,
          targetId: node.id,
          suggestedFix: 'Re-link to an active motion asset or source layer.',
        });
      }
      if (sourceNodeId !== null && clipId !== null && sourceNodeId in doc.nodes) {
        const srcNode = doc.nodes[sourceNodeId as NodeId]!;
        const clips = srcNode.motion ? getMotionClips(srcNode.motion) : [];
        if (!clips.some((c) => c.id === clipId)) {
          issues.push({
            domain: 'ecoflow',
            severity: 'error',
            code: 'ECOFLOW_DELETED_CLIP',
            message: `EcoMotion card (${node.id}) references missing clip "${clipId}" on "${srcNode.name}".`,
            targetId: node.id,
            suggestedFix: 'Update clipId to an existing clip on that layer.',
          });
        }
      }
      const bindingKey = assetId ? `asset:${assetId}` : sourceNodeId ? `src:${sourceNodeId}|${clipId ?? ''}` : null;
      if (bindingKey !== null) {
        const prev = seenMotionBindings.get(bindingKey);
        if (prev !== undefined) {
          issues.push({
            domain: 'ecoflow',
            severity: 'warning',
            code: 'ECOFLOW_DUPLICATE_MOTION_CARD',
            message: `EcoMotion card (${node.id}) binds the same animation as (${prev}).`,
            targetId: node.id,
            suggestedFix: 'Consider merging into one EcoMotion card unless intentional.',
          });
        } else {
          seenMotionBindings.set(bindingKey, node.id);
        }
      }
    }
  }

  // 4. Immediate feedback cycle check
  const cycle = detectImmediateCycle(graph, nodeById);
  if (cycle !== null) {
    issues.push({
      domain: 'ecoflow',
      severity: 'warning',
      code: 'ECOFLOW_IMMEDIATE_CYCLE',
      message: `Potential immediate feedback loop detected among EcoFlow nodes: ${cycle.join(' → ')}.`,
      targetId: cycle[0],
      suggestedFix: 'Insert a delay/interval or remove the cyclic edge to avoid infinite re-triggers.',
    });
  }
}

/** Zero-exec bracket/quote/comment balance check for JS/TS/JSX/CSS source text. */
function checkBalancedSyntax(code: string, isCss: boolean): string | null {
  const stack: string[] = [];
  let i = 0;
  let line = 1;
  while (i < code.length) {
    const ch = code[i]!;
    const next = code[i + 1];
    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    // Line comment (JS/TS only)
    if (!isCss && ch === '/' && next === '/') {
      while (i < code.length && code[i] !== '\n') i += 1;
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      if (end === -1) return `Unclosed block comment starting around line ${line}.`;
      for (let k = i + 2; k < end; k += 1) {
        if (code[k] === '\n') line += 1;
      }
      i = end + 2;
      continue;
    }
    // Quotes (single / double / backtick)
    if (ch === '"' || ch === "'" || (!isCss && ch === '`')) {
      const quote = ch;
      const startLine = line;
      i += 1;
      let closed = false;
      while (i < code.length) {
        const c = code[i]!;
        if (c === '\\') {
          if (code[i + 1] === '\n') line += 1;
          i += 2;
          continue;
        }
        if (c === '\n') {
          if (quote !== '`') {
            return `Unclosed string literal (${quote}) at line ${startLine}.`;
          }
          line += 1;
          i += 1;
          continue;
        }
        if (quote === '`' && c === '$' && code[i + 1] === '{') {
          stack.push('${');
          i += 2;
          closed = true; // resume outer brace scanning; template resumes on '}'
          break;
        }
        if (c === quote) {
          closed = true;
          i += 1;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return `Unclosed string literal (${quote}) starting at line ${startLine}.`;
      }
      continue;
    }
    // Openers
    if (ch === '{' || ch === '(' || ch === '[') {
      stack.push(ch);
      i += 1;
      continue;
    }
    // Closers
    if (ch === '}' || ch === ')' || ch === ']') {
      const top = stack.pop();
      if (ch === '}' && top === '${') {
        // Resume scanning inside template literal
        const startLine = line;
        i += 1;
        let closed = false;
        while (i < code.length) {
          const c = code[i]!;
          if (c === '\\') {
            if (code[i + 1] === '\n') line += 1;
            i += 2;
            continue;
          }
          if (c === '\n') {
            line += 1;
            i += 1;
            continue;
          }
          if (c === '$' && code[i + 1] === '{') {
            stack.push('${');
            i += 2;
            closed = true;
            break;
          }
          if (c === '`') {
            closed = true;
            i += 1;
            break;
          }
          i += 1;
        }
        if (!closed) return `Unclosed template literal after line ${startLine}.`;
        continue;
      }
      const expected = top === '{' ? '}' : top === '(' ? ')' : top === '[' ? ']' : null;
      if (expected !== ch) {
        return `Unexpected "${ch}" at line ${line}${expected ? ` (expected "${expected}")` : ''}.`;
      }
    }
    i += 1;
  }
  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1]!;
    return `Unclosed "${unclosed}" at end of file.`;
  }
  return null;
}

/** Lightweight zero-exec HTML tag mismatch checker (skips script/style bodies, comments, void tags). */
function checkHtmlTags(html: string): string | null {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  const stack: string[] = [];
  const tagRegex = /<\/?([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>]*?)?\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(cleaned)) !== null) {
    const full = match[0];
    const tag = match[1]!.toLowerCase();
    if (full.startsWith('<!') || full.startsWith('<?')) continue;
    if (VOID_HTML_TAGS.has(tag) || full.endsWith('/>')) continue;
    if (full.startsWith('</')) {
      const top = stack[stack.length - 1];
      if (top === undefined) {
        return `Unexpected closing tag </${tag}>.`;
      }
      if (top !== tag) {
        return `Mismatched closing tag </${tag}> (expected </${top}>).`;
      }
      stack.pop();
    } else {
      stack.push(tag);
    }
  }
  if (stack.length > 0) {
    const last = stack[stack.length - 1]!;
    if (last !== 'html' && last !== 'body') {
      return `Unclosed HTML tag <${last}>.`;
    }
  }
  return null;
}

function auditEcoCode(
  codeFiles: readonly EcoBotCodeFileSnapshot[] | undefined,
  previewHtml: string | undefined,
  issues: ProjectAuditIssue[],
): void {
  const filePaths = new Set((codeFiles ?? []).map((f) => f.path.replace(/^\.\//, '')));

  if (codeFiles !== undefined) {
    for (const file of codeFiles) {
      const lower = file.path.toLowerCase();
      // Only run strict syntax checks on JS/TS/CSS/HTML files
      if (lower.endsWith('.css')) {
        const err = checkBalancedSyntax(file.content, true);
        if (err !== null) {
          issues.push({
            domain: 'ecocode',
            severity: 'error',
            code: 'ECOCODE_CSS_SYNTAX',
            message: `${file.path}: ${err}`,
            targetId: file.path,
            suggestedFix: 'Fix unbalanced braces, comments, or quotes in CSS.',
          });
        }
      } else if (
        lower.endsWith('.js') ||
        lower.endsWith('.mjs') ||
        lower.endsWith('.ts') ||
        lower.endsWith('.jsx') ||
        lower.endsWith('.tsx')
      ) {
        // Skip balance check on JSX/TSX if regex literals could skew false positives?
        // Still catch gross unclosed braces/parens safely on pure .js/.ts or when clearly broken.
        if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.ts')) {
          const err = checkBalancedSyntax(file.content, false);
          if (err !== null) {
            issues.push({
              domain: 'ecocode',
              severity: 'error',
              code: 'ECOCODE_SCRIPT_SYNTAX',
              message: `${file.path}: ${err}`,
              targetId: file.path,
              suggestedFix: 'Fix the unbalanced bracket, string, or comment in the script.',
            });
          }
        }
      } else if (lower.endsWith('.html')) {
        const err = checkHtmlTags(file.content);
        if (err !== null) {
          issues.push({
            domain: 'ecocode',
            severity: 'error',
            code: 'ECOCODE_HTML_TAG',
            message: `${file.path}: ${err}`,
            targetId: file.path,
            suggestedFix: 'Close or fix the mismatched HTML tag.',
          });
        }
      }

      // Check for unresolved relative asset references in edited files
      if (file.modified || file.added) {
        const assetRefs = file.content.matchAll(/(?:src|href)\s*=\s*["'](\.\/assets\/[^"']+)["']/gi);
        for (const m of assetRefs) {
          const normalized = m[1]!.replace(/^\.\//, '');
          if (!filePaths.has(normalized)) {
            issues.push({
              domain: 'ecocode',
              severity: 'warning',
              code: 'ECOCODE_MISSING_ASSET_FILE',
              message: `${file.path} references "${m[1]}" which is not listed in project files.`,
              targetId: file.path,
              suggestedFix: 'Use a valid project asset path or regenerate the asset.',
            });
          }
        }
        if (/blob:/i.test(file.content)) {
          issues.push({
            domain: 'ecocode',
            severity: 'warning',
            code: 'ECOCODE_STALE_BLOB_URL',
            message: `${file.path} contains a hardcoded blob: URL that may fail after reload or export.`,
            targetId: file.path,
            suggestedFix: 'Reference a stable asset path or data URI instead of a blob: URL.',
          });
        }
      }
    }
  }

  // Inspect preview HTML or index.html for duplicate data-node-id
  const htmlToInspect =
    previewHtml ?? codeFiles?.find((f) => f.path.toLowerCase().endsWith('index.html'))?.content;
  if (htmlToInspect !== undefined && htmlToInspect.length > 0) {
    const idMatches = htmlToInspect.matchAll(/data-node-id\s*=\s*["']([^"']+)["']/gi);
    const seenIds = new Set<string>();
    const dupIds = new Set<string>();
    for (const m of idMatches) {
      const id = m[1]!;
      if (seenIds.has(id)) dupIds.add(id);
      else seenIds.add(id);
    }
    if (dupIds.size > 0) {
      const sample = [...dupIds].slice(0, 4).join(', ');
      issues.push({
        domain: 'ecocode',
        severity: 'warning',
        code: 'ECOCODE_DUPLICATE_NODE_ID',
        message: `HTML contains duplicate data-node-id values (${sample}).`,
        suggestedFix: 'Ensure each rendered element maps to a unique data-node-id.',
      });
    }
  }
}

/**
 * Unified deterministic auditor across Design, EcoMotion, EcoFlow, and EcoCode.
 * Safe to run anywhere (Node tests, headless agent loops, browser UI) with zero code execution.
 */
export function auditProject(
  doc: DesignDocument,
  options: ProjectAuditOptions = {},
): ProjectAuditReport {
  const activeDomains = new Set<ProjectAuditDomain>(options.domains ?? ALL_DOMAINS);
  const focusSet =
    options.focusNodeId !== undefined && options.focusNodeId.length > 0
      ? collectFocusSubtree(doc, options.focusNodeId)
      : null;

  const allIssues: ProjectAuditIssue[] = [];

  if (activeDomains.has('design')) {
    auditDesign(doc, allIssues, focusSet, options.hasAsset);
  }
  if (activeDomains.has('ecomotion')) {
    auditEcoMotion(doc, allIssues, focusSet);
  }
  if (activeDomains.has('ecoflow')) {
    auditEcoFlow(doc, allIssues);
  }
  if (activeDomains.has('ecocode')) {
    auditEcoCode(options.codeFiles, options.previewHtml, allIssues);
  }

  allIssues.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    return a.domain.localeCompare(b.domain);
  });

  const byDomain: Record<ProjectAuditDomain, ProjectAuditDomainCounts> = {
    design: { error: 0, warning: 0, info: 0, total: 0 },
    ecomotion: { error: 0, warning: 0, info: 0, total: 0 },
    ecoflow: { error: 0, warning: 0, info: 0, total: 0 },
    ecocode: { error: 0, warning: 0, info: 0, total: 0 },
  };

  let error = 0;
  let warning = 0;
  let info = 0;
  for (const issue of allIssues) {
    const d = byDomain[issue.domain];
    byDomain[issue.domain] = {
      error: d.error + (issue.severity === 'error' ? 1 : 0),
      warning: d.warning + (issue.severity === 'warning' ? 1 : 0),
      info: d.info + (issue.severity === 'info' ? 1 : 0),
      total: d.total + 1,
    };
    if (issue.severity === 'error') error += 1;
    else if (issue.severity === 'warning') warning += 1;
    else info += 1;
  }

  const maxIssues = Math.max(1, Math.min(200, options.maxIssues ?? 40));
  const truncated = allIssues.length > maxIssues;
  const issues = truncated ? allIssues.slice(0, maxIssues) : allIssues;

  const summary =
    allIssues.length === 0
      ? 'Project audit passed with 0 issues.'
      : `Found ${error} error(s), ${warning} warning(s), ${info} info note(s) across ${[...activeDomains].join(', ')}.`;

  return {
    ok: error === 0,
    counts: {
      error,
      warning,
      info,
      total: allIssues.length,
    },
    byDomain,
    issues,
    truncated,
    summary,
  };
}
