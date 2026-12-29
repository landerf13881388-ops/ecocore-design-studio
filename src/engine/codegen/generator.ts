import type { DesignDocument } from '../document/document';
import {
  resolveVariable,
  type VariableBindingKey,
  type VariableDefinition,
  type VariableMap,
} from '../document/variables';
import {
  exportMotionClipCssDetailed,
  type ExportedMotionClipCss,
} from '../prototype/motionExport';
import type { PrototypeInteraction } from '../prototype/prototype';
import type { NodeId, VariableId } from '../scene/ids';
import type {
  FrameNode,
  GradientPaint,
  ImageNode,
  NodeEffects,
  Paint,
  PathContour,
  PathNode,
  SceneNode,
  SolidPaint,
  TextNode,
} from '../scene/node';
import { linearAngleDeg, sortedGradientStops, stopCss } from '../scene/paint';
import type { NodeMap } from '../scene/scene';
import type {
  CodegenFileLanguage,
  CodegenOptions,
  GeneratedCodeFile,
  GeneratedProjectBundle,
} from './types';
import {
  buildEcoFlowCodegenData,
  type EcoFlowCodegenData,
} from './ecoflowCodegen';

const RTL_CHAR_RE = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function px(n: number): string {
  const r = round2(n);
  return r === 0 ? '0' : `${r}px`;
}

function slugify(raw: string, fallback: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean.length > 0 ? clean : fallback;
}

function toPascalCase(raw: string, fallback: string): string {
  const words = raw
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return fallback;
  const joined = words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
  return /^[A-Za-z]/.test(joined) ? joined : `${fallback}${joined}`;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeJsxText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\{/g, '&#123;')
    .replace(/\}/g, '&#125;');
}

function escapeAttr(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
}

function hexToRgba(hex: string, opacity: number): string {
  const clean = hex.trim().replace(/^#/, '');
  if (opacity >= 0.999) {
    return clean.length === 6 || clean.length === 3 ? `#${clean}` : hex;
  }
  let r = 0;
  let g = 0;
  let b = 0;
  if (clean.length === 3) {
    r = parseInt(clean[0]! + clean[0]!, 16);
    g = parseInt(clean[1]! + clean[1]!, 16);
    b = parseInt(clean[2]! + clean[2]!, 16);
  } else if (clean.length >= 6) {
    r = parseInt(clean.slice(0, 2), 16);
    g = parseInt(clean.slice(2, 4), 16);
    b = parseInt(clean.slice(4, 6), 16);
  } else {
    return hex;
  }
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return hex;
  return `rgba(${r}, ${g}, ${b}, ${round2(Math.max(0, Math.min(1, opacity)))})`;
}

function paintToCss(paint: Paint, size: { width: number; height: number }): string {
  if (paint.type === 'solid') {
    return hexToRgba(paint.color, paint.opacity);
  }
  return gradientToCss(paint, size);
}

function gradientToCss(paint: GradientPaint, size: { width: number; height: number }): string {
  const ordered = sortedGradientStops(paint.stops);
  const stops = ordered
    .map((s) => `${stopCss({ ...s, alpha: s.alpha * paint.opacity })} ${round2(s.position * 100)}%`)
    .join(', ');
  if (paint.gradient.type === 'radial') {
    const cx = round2(paint.gradient.center.x * 100);
    const cy = round2(paint.gradient.center.y * 100);
    const radiusPx = paint.gradient.radius * Math.hypot(size.width, size.height);
    if (radiusPx > 1e-6 && Number.isFinite(radiusPx)) {
      return `radial-gradient(circle ${px(radiusPx)} at ${cx}% ${cy}%, ${stops})`;
    }
    return `radial-gradient(circle at ${cx}% ${cy}%, ${stops})`;
  }
  const rawDeg = linearAngleDeg(paint.gradient, size) + 90;
  const deg = round2(((rawDeg % 360) + 360) % 360);
  return `linear-gradient(${deg}deg, ${stops})`;
}

function buildSvgGradientDef(
  paint: GradientPaint,
  size: { width: number; height: number },
  gradId: string,
  jsxAttrs: boolean,
): string {
  const stops = sortedGradientStops(paint.stops)
    .map((s) => {
      const alpha = round2(Math.max(0, Math.min(1, s.alpha * paint.opacity)));
      const offset = round2(Math.max(0, Math.min(1, s.position)) * 100);
      return jsxAttrs
        ? `<stop offset="${offset}%" stopColor="${escapeAttr(s.color)}" stopOpacity={${alpha}} />`
        : `<stop offset="${offset}%" stop-color="${escapeAttr(s.color)}" stop-opacity="${alpha}" />`;
    })
    .join('');
  if (paint.gradient.type === 'radial') {
    const cx = round2(paint.gradient.center.x * size.width);
    const cy = round2(paint.gradient.center.y * size.height);
    const r = round2(Math.max(0.01, paint.gradient.radius * Math.hypot(size.width, size.height)));
    return `<radialGradient id="${escapeAttr(gradId)}" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${cy}" r="${r}">${stops}</radialGradient>`;
  }
  const { start, end } = paint.gradient;
  const x1 = round2(start.x * size.width);
  const y1 = round2(start.y * size.height);
  const x2 = round2(end.x * size.width);
  const y2 = round2(end.y * size.height);
  return `<linearGradient id="${escapeAttr(gradId)}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${stops}</linearGradient>`;
}

function contoursToSvgPathD(contours: readonly PathContour[]): string {
  const parts: string[] = [];
  for (const contour of contours) {
    const pts = contour.points;
    if (pts.length === 0) continue;
    const p0 = pts[0]!;
    parts.push(`M ${round2(p0.x)} ${round2(p0.y)}`);
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1]!;
      const curr = pts[i]!;
      if (prev.handleOut !== undefined || curr.handleIn !== undefined) {
        const c1 = prev.handleOut ?? { x: prev.x, y: prev.y };
        const c2 = curr.handleIn ?? { x: curr.x, y: curr.y };
        parts.push(
          `C ${round2(c1.x)} ${round2(c1.y)}, ${round2(c2.x)} ${round2(c2.y)}, ${round2(curr.x)} ${round2(curr.y)}`,
        );
      } else {
        parts.push(`L ${round2(curr.x)} ${round2(curr.y)}`);
      }
    }
    if (contour.closed && pts.length > 1) {
      const last = pts[pts.length - 1]!;
      if (last.handleOut !== undefined || p0.handleIn !== undefined) {
        const c1 = last.handleOut ?? { x: last.x, y: last.y };
        const c2 = p0.handleIn ?? { x: p0.x, y: p0.y };
        parts.push(
          `C ${round2(c1.x)} ${round2(c1.y)}, ${round2(c2.x)} ${round2(c2.y)}, ${round2(p0.x)} ${round2(p0.y)}`,
        );
      }
      parts.push('Z');
    }
  }
  return parts.join(' ');
}

function isEllipseLikePathNode(node: PathNode): boolean {
  if (node.shapeKind === 'ellipse') return true;
  if (node.contours.length !== 1) return false;
  const contour = node.contours[0]!;
  if (!contour.closed || contour.points.length !== 4) return false;
  const w = node.size.width;
  const h = node.size.height;
  if (!(w > 0) || !(h > 0)) return false;
  const tol = Math.max(1, Math.min(w, h) * 0.04);
  const rx = w / 2;
  const ry = h / 2;
  const pts = contour.points;
  const targets = [
    { x: rx, y: 0 },
    { x: w, y: ry },
    { x: rx, y: h },
    { x: 0, y: ry },
  ];
  // All 4 anchor points must have cubic handles and lie on the cardinal midpoints (either winding)
  if (!pts.every((p) => p.handleIn !== undefined && p.handleOut !== undefined)) return false;
  const matchAt = (startIdx: number, dir: 1 | -1): boolean => {
    for (let i = 0; i < 4; i++) {
      const p = pts[(startIdx + dir * i + 4) % 4]!;
      const t = targets[i]!;
      if (Math.abs(p.x - t.x) > tol || Math.abs(p.y - t.y) > tol) return false;
      const isHoriz = i % 2 === 0;
      const axisLen = isHoriz ? rx : ry;
      const hInDx = Math.abs(p.handleIn!.x - p.x);
      const hInDy = Math.abs(p.handleIn!.y - p.y);
      const hOutDx = Math.abs(p.handleOut!.x - p.x);
      const hOutDy = Math.abs(p.handleOut!.y - p.y);
      const inAlong = isHoriz ? hInDx : hInDy;
      const inPerp = isHoriz ? hInDy : hInDx;
      const outAlong = isHoriz ? hOutDx : hOutDy;
      const outPerp = isHoriz ? hOutDy : hOutDx;
      if (inPerp > tol || outPerp > tol) return false;
      if (inAlong < axisLen * 0.45 || inAlong > axisLen * 0.65) return false;
      if (outAlong < axisLen * 0.45 || outAlong > axisLen * 0.65) return false;
    }
    return true;
  };
  for (let start = 0; start < 4; start++) {
    if (matchAt(start, 1) || matchAt(start, -1)) return true;
  }
  return false;
}

function makeFile(
  path: string,
  language: CodegenFileLanguage,
  content: string,
): GeneratedCodeFile {
  const normalized = content.endsWith('\n') ? content : `${content}\n`;
  const lineCount = normalized.split('\n').length - 1;
  return { path, language, content: normalized, lineCount };
}

interface TokenCssEntry {
  readonly id: VariableId;
  readonly cssVarName: string;
  readonly rawValue: string;
  readonly type: VariableDefinition['type'];
}

function buildTokenEntries(variables: VariableMap | undefined): {
  readonly entries: readonly TokenCssEntry[];
  readonly byId: ReadonlyMap<VariableId, TokenCssEntry>;
  readonly css: string;
} {
  const byId = new Map<VariableId, TokenCssEntry>();
  const entries: TokenCssEntry[] = [];
  if (!variables) {
    return { entries, byId, css: '/* No design tokens defined in this document yet. */\n' };
  }

  const usedNames = new Set<string>();
  const sorted = Object.values(variables).sort((a, b) => a.name.localeCompare(b.name));

  for (const variable of sorted) {
    const resolved = resolveVariable(variables, variable.id) ?? variable;
    if (resolved.type === 'boolean') continue;

    let baseSlug = slugify(variable.name, 'token');
    let candidate = `--${baseSlug}`;
    let suffix = 2;
    while (usedNames.has(candidate)) {
      candidate = `--${baseSlug}-${suffix++}`;
    }
    usedNames.add(candidate);

    const rawValue =
      resolved.type === 'number'
        ? `${round2(resolved.value)}px`
        : resolved.type === 'color'
          ? resolved.value
          : `"${escapeAttr(String(resolved.value))}"`;

    const entry: TokenCssEntry = {
      id: variable.id,
      cssVarName: candidate,
      rawValue,
      type: resolved.type,
    };
    entries.push(entry);
    byId.set(variable.id, entry);
  }

  if (entries.length === 0) {
    return { entries, byId, css: '/* No color, spacing, or typography tokens defined yet. */\n' };
  }

  const lines = [
    '/* Auto-generated Design Tokens from EcoCore Design Studio */',
    ':root {',
    ...entries.map((e) => `  ${e.cssVarName}: ${e.rawValue};`),
    '}',
    '',
  ];
  return { entries, byId, css: lines.join('\n') };
}

function resolveTokenRef(
  node: SceneNode,
  key: VariableBindingKey,
  tokenMap: ReadonlyMap<VariableId, TokenCssEntry>,
): string | null {
  const varId = node.variableBindings?.[key];
  if (!varId) return null;
  const entry = tokenMap.get(varId);
  return entry ? `var(${entry.cssVarName})` : null;
}

interface CollectedMotion {
  readonly css: string;
  readonly count: number;
  readonly clips: readonly ExportedMotionClipCss[];
  readonly layerClassesByNodeId: ReadonlyMap<NodeId, readonly string[]>;
  readonly ownerClipsByNodeId: ReadonlyMap<NodeId, readonly ExportedMotionClipCss[]>;
  readonly triggersByNodeId: ReadonlyMap<NodeId, readonly ExportedMotionClipCss[]>;
}

function collectMotionAnimations(
  nodes: NodeMap,
  rootIds: readonly NodeId[],
): CollectedMotion {
  const cssBlocks: string[] = [];
  const clips: ExportedMotionClipCss[] = [];
  const layerClassesByNodeId = new Map<NodeId, string[]>();
  const ownerClipsByNodeId = new Map<NodeId, ExportedMotionClipCss[]>();
  const triggersByNodeId = new Map<NodeId, ExportedMotionClipCss[]>();
  const usedClipKeys = new Set<string>();
  const visited = new Set<NodeId>();
  let count = 0;

  const walk = (id: NodeId) => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = nodes[id];
    if (!node || !node.visible) return;
    const motionClips = node.motion?.clips ?? [];
    if (motionClips.length > 0) {
      for (const clip of motionClips) {
        const baseSlug = slugify(clip.name, 'clip');
        let suffix: string | undefined;
        let candidate = baseSlug;
        let seq = 2;
        while (usedClipKeys.has(candidate)) {
          suffix = String(seq++);
          candidate = `${baseSlug}-${suffix}`;
        }
        const detailed = exportMotionClipCssDetailed(nodes, node.id, clip, {
          ...(suffix ? { clipKeySuffix: suffix } : {}),
          stateDrivenInteractive: true,
        });
        if (!detailed) continue;
        usedClipKeys.add(detailed.clipKey);
        count += 1;
        clips.push(detailed);
        cssBlocks.push(detailed.css.trim());

        const ownerList = ownerClipsByNodeId.get(detailed.ownerNodeId) ?? [];
        ownerList.push(detailed);
        ownerClipsByNodeId.set(detailed.ownerNodeId, ownerList);

        for (const [targetId, cls] of detailed.layerClasses.entries()) {
          const list = layerClassesByNodeId.get(targetId) ?? [];
          if (!list.includes(cls)) list.push(cls);
          layerClassesByNodeId.set(targetId, list);
        }

        if (detailed.trigger !== 'auto') {
          for (const triggerId of detailed.triggerTargetIds) {
            const list = triggersByNodeId.get(triggerId) ?? [];
            list.push(detailed);
            triggersByNodeId.set(triggerId, list);
          }
        }
      }
    }
    for (const childId of node.children) {
      walk(childId);
    }
  };

  for (const rid of rootIds) walk(rid);

  const css =
    cssBlocks.length > 0
      ? [
          '/* Auto-generated EcoMotion Bidirectional Keyframes & State Rules */',
          ...cssBlocks,
          '',
          '@media (prefers-reduced-motion: reduce) {',
          '  [class*="ecomotion-"], [class*="eco-anim-"] {',
          '    animation-duration: 0.01ms !important;',
          '    animation-iteration-count: 1 !important;',
          '  }',
          '}',
          '',
        ].join('\n\n')
      : '/* No EcoMotion clips defined on the selected artboards. */\n';

  return {
    css,
    count,
    clips,
    layerClassesByNodeId,
    ownerClipsByNodeId,
    triggersByNodeId,
  };
}

interface NodeInteractionMeta {
  readonly navigateTargetId?: NodeId;
  readonly overlayTargetId?: NodeId;
  readonly closeOverlay?: boolean;
  readonly scrollToTargetId?: NodeId;
  readonly openUrl?: string;
  readonly motionClickClips?: readonly ExportedMotionClipCss[];
  readonly motionHoverClips?: readonly ExportedMotionClipCss[];
  readonly motionPressClips?: readonly ExportedMotionClipCss[];
  readonly setTextTargetId?: NodeId;
  readonly setTextValue?: string;
  readonly ecoFlowClick?: boolean;
  readonly ecoFlowHover?: boolean;
  readonly ecoFlowPress?: boolean;
}

function collectInteractions(
  doc: DesignDocument,
  scopeIds: readonly NodeId[],
  motion: CollectedMotion,
  ecoFlowData: EcoFlowCodegenData,
): {
  readonly byNodeId: ReadonlyMap<NodeId, NodeInteractionMeta>;
  readonly overlayArtboardIds: ReadonlySet<NodeId>;
  readonly count: number;
} {
  const byNodeId = new Map<NodeId, NodeInteractionMeta>();
  const overlayArtboardIds = new Set<NodeId>(ecoFlowData.overlayArtboardIds);
  let count = ecoFlowData.interactionCount;

  const mergeMeta = (id: NodeId, patch: Partial<NodeInteractionMeta>) => {
    const prev = byNodeId.get(id) ?? {};
    byNodeId.set(id, { ...prev, ...patch });
  };

  for (const [nodeId, info] of ecoFlowData.interactiveNodes.entries()) {
    mergeMeta(nodeId, {
      ...(info.click ? { ecoFlowClick: true } : {}),
      ...(info.hover ? { ecoFlowHover: true } : {}),
      ...(info.press ? { ecoFlowPress: true } : {}),
    });
  }

  // 1. Prototype interactions + EcoMotion interactive clip triggers
  const visited = new Set<NodeId>();
  const walk = (id: NodeId) => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = doc.nodes[id];
    if (!node) return;

    const interactions: readonly PrototypeInteraction[] = node.interactions ?? [];
    for (const inter of interactions) {
      if (inter.trigger !== 'click' && inter.trigger !== 'press') continue;
      count += 1;
      if (inter.action === 'navigate' && inter.targetId && doc.nodes[inter.targetId]) {
        mergeMeta(node.id, { navigateTargetId: inter.targetId });
      } else if (inter.action === 'open-overlay' && inter.targetId && doc.nodes[inter.targetId]) {
        mergeMeta(node.id, { overlayTargetId: inter.targetId });
        overlayArtboardIds.add(inter.targetId);
      } else if (inter.action === 'close-overlay') {
        mergeMeta(node.id, { closeOverlay: true });
      } else if (inter.action === 'scroll-to' && inter.targetId && doc.nodes[inter.targetId]) {
        mergeMeta(node.id, { scrollToTargetId: inter.targetId });
      } else if (inter.action === 'open-url' && typeof inter.url === 'string' && /^https?:\/\//i.test(inter.url)) {
        mergeMeta(node.id, { openUrl: inter.url });
      } else if (inter.action === 'play-motion' && inter.targetId) {
        const ownerClips = motion.ownerClipsByNodeId.get(inter.targetId) ?? [];
        const matchedClip = inter.motionClipId
          ? ownerClips.find(
              (c) =>
                c.clipId === inter.motionClipId ||
                c.clipName === inter.motionClipId ||
                c.clipKey === inter.motionClipId,
            ) ?? ownerClips[0]
          : ownerClips[0];
        if (matchedClip) {
          const prev = byNodeId.get(node.id)?.motionClickClips ?? [];
          if (!prev.some((c) => c.clipKey === matchedClip.clipKey && c.ownerNodeId === matchedClip.ownerNodeId)) {
            mergeMeta(node.id, { motionClickClips: [...prev, matchedClip] });
          }
        }
      }
    }

    const triggerClips = motion.triggersByNodeId.get(node.id) ?? [];
    if (triggerClips.length > 0) {
      const clickClips = triggerClips.filter((c) => c.trigger === 'click');
      const hoverClips = triggerClips.filter((c) => c.trigger === 'hover');
      const pressClips = triggerClips.filter((c) => c.trigger === 'press');
      if (clickClips.length > 0) {
        const prev = byNodeId.get(node.id)?.motionClickClips ?? [];
        const merged = [...prev];
        for (const c of clickClips) {
          if (!merged.some((p) => p.clipKey === c.clipKey && p.ownerNodeId === c.ownerNodeId)) {
            merged.push(c);
          }
        }
        mergeMeta(node.id, { motionClickClips: merged });
        count += clickClips.length;
      }
      if (hoverClips.length > 0) {
        mergeMeta(node.id, { motionHoverClips: hoverClips });
        count += hoverClips.length;
      }
      if (pressClips.length > 0) {
        mergeMeta(node.id, { motionPressClips: pressClips });
        count += pressClips.length;
      }
    }

    for (const childId of node.children) walk(childId);
  };
  for (const rid of scopeIds) walk(rid);

  // 2. EcoFlow simple layer-event -> navigate / set-text fallback (only when 1-hop simple wires exist)
  const graph = doc.ecoFlow;
  if (graph && graph.nodes.length > 0 && graph.edges.length > 0) {
    const efNodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    for (const edge of graph.edges) {
      const src = efNodeById.get(edge.fromNodeId);
      const dst = efNodeById.get(edge.toNodeId);
      if (!src || !dst || src.kind !== 'layer-event') continue;
      const triggerLayerId =
        typeof src.config.targetNodeId === 'string' && src.config.targetNodeId.length > 0
          ? src.config.targetNodeId
          : typeof src.config.layerNodeId === 'string'
            ? src.config.layerNodeId
            : '';
      if (!triggerLayerId || !doc.nodes[triggerLayerId]) continue;
      const targetArtboardId =
        typeof dst.config.targetArtboardId === 'string' ? dst.config.targetArtboardId : '';
      const artboardId = typeof dst.config.artboardId === 'string' ? dst.config.artboardId : '';
      const targetNodeId = typeof dst.config.targetNodeId === 'string' ? dst.config.targetNodeId : '';
      if (dst.kind === 'navigate' && targetArtboardId && doc.nodes[targetArtboardId]) {
        mergeMeta(triggerLayerId, { navigateTargetId: targetArtboardId });
      } else if (dst.kind === 'artboard' && artboardId && doc.nodes[artboardId]) {
        mergeMeta(triggerLayerId, { navigateTargetId: artboardId });
      } else if (
        dst.kind === 'set-text' &&
        targetNodeId &&
        doc.nodes[targetNodeId] &&
        typeof dst.config.text === 'string' &&
        !ecoFlowData.hasActiveLogic
      ) {
        mergeMeta(triggerLayerId, {
          setTextTargetId: targetNodeId,
          setTextValue: dst.config.text,
        });
      }
    }
  }

  return { byNodeId, overlayArtboardIds, count };
}

function getPrimaryAlignCss(align: FrameNode['primaryAxisAlignItems']): string {
  switch (align) {
    case 'center':
      return 'center';
    case 'end':
      return 'flex-end';
    case 'space-between':
      return 'space-between';
    case 'space-around':
      return 'space-around';
    case 'space-evenly':
      return 'space-evenly';
    default:
      return 'flex-start';
  }
}

function getPrimaryAlignTw(align: FrameNode['primaryAxisAlignItems']): string {
  switch (align) {
    case 'center':
      return 'justify-center';
    case 'end':
      return 'justify-end';
    case 'space-between':
      return 'justify-between';
    case 'space-around':
      return 'justify-around';
    case 'space-evenly':
      return 'justify-evenly';
    default:
      return 'justify-start';
  }
}

function getCounterAlignCss(align: FrameNode['counterAxisAlignItems']): string {
  switch (align) {
    case 'center':
      return 'center';
    case 'end':
      return 'flex-end';
    case 'stretch':
      return 'stretch';
    default:
      return 'flex-start';
  }
}

function getCounterAlignTw(align: FrameNode['counterAxisAlignItems']): string {
  switch (align) {
    case 'center':
      return 'items-center';
    case 'end':
      return 'items-end';
    case 'stretch':
      return 'items-stretch';
    default:
      return 'items-start';
  }
}

function formatEffectsCss(effects: NodeEffects | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!effects) return out;
  if (effects.dropShadow?.visible) {
    const s = effects.dropShadow;
    out['box-shadow'] = `${px(s.x)} ${px(s.y)} ${px(s.blur)} ${hexToRgba(s.color, s.opacity)}`;
  }
  if (effects.layerBlur?.visible && effects.layerBlur.radius > 0) {
    out['filter'] = `blur(${px(effects.layerBlur.radius)})`;
  }
  if (effects.backgroundBlur?.visible && effects.backgroundBlur.radius > 0) {
    const bg = effects.backgroundBlur;
    const parts = [`blur(${px(bg.radius)})`];
    if (bg.brightness !== undefined && bg.brightness !== 100) {
      parts.push(`brightness(${round2(bg.brightness)}%)`);
    }
    if (bg.saturation !== undefined && bg.saturation !== 100) {
      parts.push(`saturate(${round2(bg.saturation)}%)`);
    }
    const val = parts.join(' ');
    out['backdrop-filter'] = val;
    out['-webkit-backdrop-filter'] = val;
  }
  return out;
}

function getEffectiveWrapAlignContent(node: FrameNode): FrameNode['primaryAxisAlignItems'] {
  if (node.counterAxisAlignContent !== undefined) return node.counterAxisAlignContent;
  const counter = node.counterAxisAlignItems ?? 'start';
  if (counter === 'center' || counter === 'end') return counter;
  return 'start';
}

function getWrapAlignContentTw(align: FrameNode['primaryAxisAlignItems']): string {
  switch (align) {
    case 'center':
      return 'content-center';
    case 'end':
      return 'content-end';
    case 'space-between':
      return 'content-between';
    case 'space-around':
      return 'content-around';
    case 'space-evenly':
      return 'content-evenly';
    default:
      return 'content-start';
  }
}

function computeGridRowInfo(
  doc: DesignDocument,
  frame: FrameNode,
): { readonly rowCount: number; readonly equalRowTracks: boolean } {
  const cols = Math.max(1, Math.min(12, Math.round(frame.gridColumns ?? 3)));
  const inFlow = frame.children
    .map((cid) => doc.nodes[cid])
    .filter(
      (n): n is SceneNode =>
        n !== undefined && n.visible && n.layoutPositioning !== 'absolute',
    );
  const occupied: boolean[][] = [];
  const ensureRow = (r: number): boolean[] => {
    while (occupied.length <= r) occupied.push(new Array<boolean>(cols).fill(false));
    return occupied[r]!;
  };
  let maxRowUsed = 0;
  let anyVerticalFill = false;
  const frameCounterAlign = frame.counterAxisAlignItems ?? 'start';

  for (const child of inFlow) {
    const colSpan = Math.max(1, Math.min(cols, Math.round(child.gridColumnSpan ?? 1)));
    const rowSpan = Math.max(1, Math.min(12, Math.round(child.gridRowSpan ?? 1)));
    let placedRow = 0;
    let found = false;
    for (let r = 0; !found; r += 1) {
      for (let c = 0; c <= cols - colSpan; c += 1) {
        let fits = true;
        for (let dr = 0; dr < rowSpan && fits; dr += 1) {
          const row = ensureRow(r + dr);
          for (let dc = 0; dc < colSpan; dc += 1) {
            if (row[c + dc]) {
              fits = false;
              break;
            }
          }
        }
        if (fits) {
          placedRow = r;
          found = true;
          for (let dr = 0; dr < rowSpan; dr += 1) {
            const row = ensureRow(r + dr);
            for (let dc = 0; dc < colSpan; dc += 1) row[c + dc] = true;
          }
          break;
        }
      }
    }
    maxRowUsed = Math.max(maxRowUsed, placedRow + rowSpan);

    const vSizing = child.layoutSizingVertical ?? 'fixed';
    const effAlign =
      child.layoutAlignSelf && child.layoutAlignSelf !== 'auto'
        ? child.layoutAlignSelf
        : frameCounterAlign;
    if (vSizing === 'fill' || vSizing === 'percent' || effAlign === 'stretch') {
      anyVerticalFill = true;
    }
  }

  const explicitRows =
    frame.gridRows !== undefined && Number.isFinite(frame.gridRows) && frame.gridRows >= 1
      ? Math.round(frame.gridRows)
      : 0;
  const rowCount = Math.max(maxRowUsed, explicitRows, inFlow.length > 0 ? 1 : 0);
  const frameVSizing = frame.layoutSizingVertical ?? 'fixed';
  const equalRowTracks =
    frameVSizing !== 'hug' && rowCount > 0 && (explicitRows > 0 || anyVerticalFill);
  return { rowCount, equalRowTracks };
}

function rootNeedsDefiniteHeight(doc: DesignDocument, node: FrameNode): boolean {
  if ((node.layoutSizingVertical ?? 'fixed') === 'hug') return false;
  if (node.overflowScroll && node.overflowScroll !== 'none') return false;
  if (
    node.primaryAxisAlignItems === 'center' ||
    node.primaryAxisAlignItems === 'end' ||
    node.primaryAxisAlignItems === 'space-between' ||
    node.primaryAxisAlignItems === 'space-around' ||
    node.primaryAxisAlignItems === 'space-evenly'
  ) {
    return true;
  }
  const hasDescendantFillV = (id: NodeId, depth: number): boolean => {
    if (depth > 4) return false;
    const n = doc.nodes[id];
    if (!n || !n.visible) return false;
    if (n.layoutSizingVertical === 'fill' || n.layoutSizingVertical === 'percent') return true;
    if (n.type === 'frame' && n.layoutMode === 'grid' && computeGridRowInfo(doc, n).equalRowTracks) {
      return true;
    }
    return n.children.some((cid) => hasDescendantFillV(cid, depth + 1));
  };
  return node.children.some((cid) => hasDescendantFillV(cid, 0));
}

function computeCssDeclarations(
  doc: DesignDocument,
  node: SceneNode,
  parent: SceneNode | null,
  isRootArtboard: boolean,
  tokenMap: ReadonlyMap<VariableId, TokenCssEntry>,
): Record<string, string> {
  const css: Record<string, string> = {};
  const parentIsAutoLayout =
    parent !== null &&
    parent.type === 'frame' &&
    parent.layoutMode !== undefined &&
    parent.layoutMode !== 'none';
  const parentLayoutMode = parentIsAutoLayout ? parent.layoutMode! : 'none';
  const isAbsoluteInParent =
    !isRootArtboard &&
    (!parentIsAutoLayout || node.layoutPositioning === 'absolute');

  // Position & Scroll Behavior
  const scrollBehavior = node.scrollBehavior ?? (node.prototypeFixed ? 'fixed' : 'scroll');
  if (scrollBehavior === 'sticky') {
    css['position'] = 'sticky';
    css['top'] = px(node.stickyOffset ?? 0);
    css['z-index'] = '20';
  } else if (scrollBehavior === 'fixed') {
    css['position'] = 'fixed';
    css['left'] = px(node.position.x);
    css['top'] = px(node.position.y);
    css['z-index'] = '30';
  } else if (isAbsoluteInParent) {
    css['position'] = 'absolute';
    css['left'] = px(node.position.x);
    css['top'] = px(node.position.y);
  } else {
    css['position'] = 'relative';
  }

  // Compensate CSS border-box stroke width against frame padding so child box space matches Design exact pixels
  const activeStroke =
    node.type !== 'text' && node.type !== 'path' && node.type !== 'line' && node.strokes.length > 0
      ? node.strokes[0]!
      : undefined;
  const strokeInsetCompensation =
    activeStroke && activeStroke.width > 0 && activeStroke.align !== 'outside'
      ? activeStroke.align === 'center'
        ? activeStroke.width / 2
        : activeStroke.width
      : 0;

  // Layout container properties (Auto Layout Pro: Flexbox + 2D Grid)
  if (node.type === 'frame') {
    const mode = node.layoutMode ?? 'none';
    if (mode === 'grid') {
      const cols = Math.max(1, Math.min(12, Math.round(node.gridColumns ?? 3)));
      const gridInfo = computeGridRowInfo(doc, node);
      css['display'] = 'grid';
      css['grid-template-columns'] = `repeat(${cols}, minmax(0, 1fr))`;
      if (gridInfo.equalRowTracks) {
        css['grid-template-rows'] = `repeat(${Math.min(12, gridInfo.rowCount)}, minmax(0, 1fr))`;
      }
      const colGap = resolveTokenRef(node, 'itemSpacing', tokenMap) ?? px(node.itemSpacing ?? 0);
      const rowGap =
        resolveTokenRef(node, 'counterAxisSpacing', tokenMap) ??
        px(node.counterAxisSpacing ?? node.itemSpacing ?? 0);
      if (colGap === rowGap) {
        if (colGap !== '0') css['gap'] = colGap;
      } else {
        css['column-gap'] = colGap;
        css['row-gap'] = rowGap;
      }
      if (node.primaryAxisAlignItems === 'center') {
        css['justify-items'] = 'center';
      } else if (node.primaryAxisAlignItems === 'end') {
        css['justify-items'] = 'end';
      }
      if (node.counterAxisAlignItems && node.counterAxisAlignItems !== 'start') {
        css['align-items'] = getCounterAlignCss(node.counterAxisAlignItems);
      }
    } else if (mode === 'horizontal' || mode === 'vertical' || mode === 'wrap') {
      css['display'] = 'flex';
      if (mode === 'vertical') {
        css['flex-direction'] = node.layoutReverse ? 'column-reverse' : 'column';
      } else {
        css['flex-direction'] = node.layoutReverse ? 'row-reverse' : 'row';
      }
      if (mode === 'wrap') {
        css['flex-wrap'] = 'wrap';
        css['align-content'] = getPrimaryAlignCss(getEffectiveWrapAlignContent(node));
      }
      css['justify-content'] = getPrimaryAlignCss(node.primaryAxisAlignItems);
      css['align-items'] = getCounterAlignCss(node.counterAxisAlignItems);
      const gap = resolveTokenRef(node, 'itemSpacing', tokenMap) ?? px(node.itemSpacing ?? 0);
      if (mode === 'wrap' && node.counterAxisSpacing !== undefined) {
        const rowGap =
          resolveTokenRef(node, 'counterAxisSpacing', tokenMap) ?? px(node.counterAxisSpacing);
        css['column-gap'] = gap;
        css['row-gap'] = rowGap;
      } else if (gap !== '0') {
        css['gap'] = gap;
      }
    }

    // Padding
    if (node.padding) {
      const [pt, pr, pb, pl] = node.padding;
      const adj = (val: number) => Math.max(0, round2(val - strokeInsetCompensation));
      const tVal = resolveTokenRef(node, 'paddingTop', tokenMap) ?? px(adj(pt));
      const rVal = resolveTokenRef(node, 'paddingRight', tokenMap) ?? px(adj(pr));
      const bVal = resolveTokenRef(node, 'paddingBottom', tokenMap) ?? px(adj(pb));
      const lVal = resolveTokenRef(node, 'paddingLeft', tokenMap) ?? px(adj(pl));
      if (tVal !== '0' || rVal !== '0' || bVal !== '0' || lVal !== '0') {
        if (tVal === rVal && rVal === bVal && bVal === lVal) {
          css['padding'] = tVal;
        } else if (tVal === bVal && rVal === lVal) {
          css['padding'] = `${tVal} ${rVal}`;
        } else {
          css['padding'] = `${tVal} ${rVal} ${bVal} ${lVal}`;
        }
      }
    }

    // Overflow & Scroll (Phase 2)
    if (node.overflowScroll === 'vertical') {
      css['overflow-y'] = 'auto';
      css['overflow-x'] = 'hidden';
    } else if (node.overflowScroll === 'horizontal') {
      css['overflow-x'] = 'auto';
      css['overflow-y'] = 'hidden';
    } else if (node.overflowScroll === 'both') {
      css['overflow'] = 'auto';
    } else if (node.clipsContent) {
      css['overflow'] = 'hidden';
    }
  }

  // Sizing (Fixed / Hug / Fill / Percent + Min/Max + Grid Spans)
  const wSizing = node.layoutSizingHorizontal ?? 'fixed';
  const hSizing = node.layoutSizingVertical ?? 'fixed';

  if (isRootArtboard) {
    const rootIsAutoLayout =
      node.type === 'frame' && node.layoutMode !== undefined && node.layoutMode !== 'none';
    if (rootIsAutoLayout) {
      css['width'] = '100%';
      css['max-width'] = px(node.size.width);
      if (node.type === 'frame' && rootNeedsDefiniteHeight(doc, node)) {
        css['height'] = px(node.size.height);
      } else {
        css['min-height'] = px(node.size.height);
      }
      css['margin'] = 'auto';
      css['flex-shrink'] = '0';
    } else {
      css['width'] = px(node.size.width);
      css['height'] = px(node.size.height);
      css['margin'] = 'auto';
      css['flex-shrink'] = '0';
    }
  } else {
    if (parentLayoutMode === 'grid') {
      if (node.gridColumnSpan && node.gridColumnSpan > 1) {
        css['grid-column'] = `span ${Math.round(node.gridColumnSpan)} / span ${Math.round(node.gridColumnSpan)}`;
      }
      if (node.gridRowSpan && node.gridRowSpan > 1) {
        css['grid-row'] = `span ${Math.round(node.gridRowSpan)} / span ${Math.round(node.gridRowSpan)}`;
      }
    }

    const isCompactButtonLabel =
      node.type === 'text' &&
      !node.text.includes('\n') &&
      wSizing !== 'fill' &&
      wSizing !== 'percent' &&
      parent !== null &&
      parent.type === 'frame' &&
      parent.primaryAxisAlignItems === 'center' &&
      parent.size.width <= 260 &&
      /btn|button|cta|send|submit|chip|pill|tab/i.test(parent.name);

    // Width
    if (wSizing === 'percent' && node.layoutWidthPercent !== undefined) {
      css['width'] = `${round2(node.layoutWidthPercent)}%`;
    } else if (wSizing === 'fill') {
      if (parentLayoutMode === 'horizontal' || parentLayoutMode === 'wrap') {
        css['flex'] = `${round2(node.layoutGrow ?? 1)} 1 0%`;
        css['min-width'] = '0';
      } else {
        css['width'] = '100%';
      }
    } else if (
      wSizing === 'hug' ||
      isCompactButtonLabel ||
      (node.type === 'text' && node.autoSize === 'auto-width')
    ) {
      css['width'] = 'fit-content';
      if (parentLayoutMode === 'horizontal') css['flex-shrink'] = '0';
    } else if (parentLayoutMode === 'grid' && node.layoutSizingHorizontal === undefined) {
      css['width'] = '100%';
    } else {
      css['width'] = px(node.size.width);
      if (parentLayoutMode === 'horizontal') {
        css['flex-shrink'] = '0';
      }
    }

    // Height
    if (hSizing === 'percent' && node.layoutHeightPercent !== undefined) {
      css['height'] = `${round2(node.layoutHeightPercent)}%`;
    } else if (hSizing === 'fill') {
      if (parentLayoutMode === 'vertical') {
        css['flex'] = `${round2(node.layoutGrow ?? 1)} 1 0%`;
        css['min-height'] = '0';
      } else {
        css['height'] = '100%';
      }
    } else if (hSizing === 'hug' || (node.type === 'text' && node.autoSize !== 'fixed')) {
      css['height'] = 'auto';
      if (parentLayoutMode === 'vertical') css['flex-shrink'] = '0';
    } else {
      css['height'] = px(node.size.height);
      if (parentLayoutMode === 'vertical') css['flex-shrink'] = '0';
    }

    if (node.layoutAlignSelf && node.layoutAlignSelf !== 'auto' && parentIsAutoLayout) {
      css['align-self'] = getCounterAlignCss(node.layoutAlignSelf);
    }
  }

  if (node.minWidth !== undefined) css['min-width'] = px(node.minWidth);
  if (node.maxWidth !== undefined) {
    css['max-width'] = px(node.maxWidth);
    if (!isRootArtboard && wSizing === 'fill') {
      css['margin-left'] = 'auto';
      css['margin-right'] = 'auto';
    }
  }
  if (node.minHeight !== undefined) css['min-height'] = px(node.minHeight);
  if (node.maxHeight !== undefined) css['max-height'] = px(node.maxHeight);

  // Fill (non-text, non-path, non-line)
  if (node.type !== 'text' && node.type !== 'path' && node.type !== 'line' && node.fills.length > 0) {
    const tokenFill = resolveTokenRef(node, 'fill.color', tokenMap);
    const primaryFill = node.fills[0]!;
    if (tokenFill && primaryFill.type === 'solid') {
      css['background-color'] = tokenFill;
    } else if (primaryFill.type === 'solid') {
      css['background-color'] = paintToCss(primaryFill, node.size);
    } else {
      css['background'] = paintToCss(primaryFill, node.size);
    }
  }

  // Stroke (non-text, non-path, non-line)
  let outsideStrokeShadow: string | null = null;
  if (activeStroke && activeStroke.width > 0) {
    const strokeColor = resolveTokenRef(node, 'stroke.color', tokenMap) ?? activeStroke.color;
    const strokeW = resolveTokenRef(node, 'stroke.width', tokenMap) ?? px(activeStroke.width);
    if (activeStroke.align === 'outside') {
      outsideStrokeShadow = `0 0 0 ${strokeW} ${strokeColor}`;
    } else {
      css['border'] = `${strokeW} solid ${strokeColor}`;
    }
  }

  // Corner Radius
  if (node.type === 'ellipse') {
    css['border-radius'] = '50%';
  } else if (
    node.type === 'path' &&
    node.effects?.backgroundBlur?.visible &&
    node.effects.backgroundBlur.radius > 0 &&
    isEllipseLikePathNode(node)
  ) {
    // Clip SVG backdrop-filter to the ellipse contour (CSS ignores <path> alpha).
    css['border-radius'] = '50%';
  } else if (node.type !== 'text' && node.type !== 'line' && node.type !== 'path') {
    const tokenRadius = resolveTokenRef(node, 'cornerRadius', tokenMap);
    if (tokenRadius) {
      css['border-radius'] = tokenRadius;
    } else if (node.cornerRadii) {
      const [tl, tr, br, bl] = node.cornerRadii;
      if (tl > 0 || tr > 0 || br > 0 || bl > 0) {
        css['border-radius'] = `${px(tl)} ${px(tr)} ${px(br)} ${px(bl)}`;
      } else if (node.cornerRadius > 0) {
        css['border-radius'] = px(node.cornerRadius);
      }
    } else if (node.cornerRadius > 0) {
      css['border-radius'] = px(node.cornerRadius);
    }
  }

  // Opacity & Rotation
  if (node.opacity < 0.999) {
    css['opacity'] = String(round2(node.opacity));
  }
  if (Math.abs(node.rotation) > 0.0005) {
    const deg = round2((node.rotation * 180) / Math.PI);
    css['transform'] = `rotate(${deg}deg)`;
  }

  // Effects
  const effectsCss = formatEffectsCss(node.effects);
  if (node.type === 'path' && node.effects?.dropShadow?.visible) {
    const s = node.effects.dropShadow;
    delete effectsCss['box-shadow'];
    const dsFilter = `drop-shadow(${px(s.x)} ${px(s.y)} ${px(s.blur)} ${hexToRgba(s.color, s.opacity)})`;
    effectsCss['filter'] = effectsCss['filter'] ? `${effectsCss['filter']} ${dsFilter}` : dsFilter;
  } else if (outsideStrokeShadow) {
    effectsCss['box-shadow'] = effectsCss['box-shadow']
      ? `${outsideStrokeShadow}, ${effectsCss['box-shadow']}`
      : outsideStrokeShadow;
  }
  Object.assign(css, effectsCss);

  // Typography
  if (node.type === 'text') {
    const textColor = resolveTokenRef(node, 'text.color', tokenMap) ?? node.color;
    css['color'] = textColor;
    css['font-family'] = `'${node.fontFamily}', system-ui, -apple-system, sans-serif`;
    css['font-size'] = px(node.fontSize);
    css['font-weight'] = String(node.fontWeight);
    if (node.fontStyle === 'italic') css['font-style'] = 'italic';
    css['line-height'] = String(round2(node.lineHeight));
    if (Math.abs(node.letterSpacing) > 0.001) {
      css['letter-spacing'] = px(node.letterSpacing);
    }
    css['text-align'] = node.textAlign;
    if (
      (node.verticalAlign === 'middle' || node.verticalAlign === 'bottom') &&
      (hSizing === 'fill' || hSizing === 'percent' || (hSizing !== 'hug' && node.autoSize === 'fixed'))
    ) {
      css['display'] = 'flex';
      css['flex-direction'] = 'column';
      css['justify-content'] = node.verticalAlign === 'middle' ? 'center' : 'flex-end';
    }
    if (node.textDecoration && node.textDecoration !== 'none') {
      css['text-decoration'] = node.textDecoration;
    }
    if (node.textTransform && node.textTransform !== 'none') {
      css['text-transform'] = node.textTransform;
    }
    css['white-space'] = node.autoSize === 'auto-width' ? 'pre' : 'pre-wrap';
    css['margin'] = '0';
  }

  // Line node
  if (node.type === 'line') {
    const stroke = node.strokes[0];
    css['height'] = px(Math.max(1, stroke?.width ?? 1));
    css['background-color'] = stroke?.color ?? '#94a3b8';
    if (node.capStyle === 'round') css['border-radius'] = '9999px';
  }

  return css;
}

function cssDeclsToTailwind(
  doc: DesignDocument,
  node: SceneNode,
  parent: SceneNode | null,
  isRootArtboard: boolean,
  tokenMap: ReadonlyMap<VariableId, TokenCssEntry>,
): { readonly classNames: string[]; readonly inlineStyle: Record<string, string> } {
  const tw: string[] = [];
  const style: Record<string, string> = {};

  const parentIsAutoLayout =
    parent !== null &&
    parent.type === 'frame' &&
    parent.layoutMode !== undefined &&
    parent.layoutMode !== 'none';
  const parentLayoutMode = parentIsAutoLayout ? parent.layoutMode! : 'none';
  const isAbsoluteInParent =
    !isRootArtboard &&
    (!parentIsAutoLayout || node.layoutPositioning === 'absolute');

  // Position & Scroll Behavior
  const scrollBehavior = node.scrollBehavior ?? (node.prototypeFixed ? 'fixed' : 'scroll');
  if (scrollBehavior === 'sticky') {
    tw.push('sticky', `top-[${px(node.stickyOffset ?? 0)}]`, 'z-20');
  } else if (scrollBehavior === 'fixed') {
    tw.push('fixed', `left-[${px(node.position.x)}]`, `top-[${px(node.position.y)}]`, 'z-30');
  } else if (isAbsoluteInParent) {
    tw.push('absolute', `left-[${px(node.position.x)}]`, `top-[${px(node.position.y)}]`);
  } else {
    tw.push('relative');
  }

  const activeStroke =
    node.type !== 'text' && node.type !== 'path' && node.type !== 'line' && node.strokes.length > 0
      ? node.strokes[0]!
      : undefined;
  const strokeInsetCompensation =
    activeStroke && activeStroke.width > 0 && activeStroke.align !== 'outside'
      ? activeStroke.align === 'center'
        ? activeStroke.width / 2
        : activeStroke.width
      : 0;

  // Auto Layout Container
  if (node.type === 'frame') {
    const mode = node.layoutMode ?? 'none';
    if (mode === 'grid') {
      const cols = Math.max(1, Math.min(12, Math.round(node.gridColumns ?? 3)));
      const gridInfo = computeGridRowInfo(doc, node);
      tw.push('grid', `grid-cols-${cols}`);
      if (gridInfo.equalRowTracks) {
        tw.push(`grid-rows-${Math.min(12, gridInfo.rowCount)}`);
      }
      const colGap = resolveTokenRef(node, 'itemSpacing', tokenMap) ?? px(node.itemSpacing ?? 0);
      const rowGap =
        resolveTokenRef(node, 'counterAxisSpacing', tokenMap) ??
        px(node.counterAxisSpacing ?? node.itemSpacing ?? 0);
      if (colGap === rowGap) {
        if (colGap !== '0') tw.push(`gap-[${colGap}]`);
      } else {
        if (colGap !== '0') tw.push(`gap-x-[${colGap}]`);
        if (rowGap !== '0') tw.push(`gap-y-[${rowGap}]`);
      }
      if (node.primaryAxisAlignItems === 'center') tw.push('justify-items-center');
      else if (node.primaryAxisAlignItems === 'end') tw.push('justify-items-end');
      if (node.counterAxisAlignItems) tw.push(getCounterAlignTw(node.counterAxisAlignItems));
    } else if (mode === 'horizontal' || mode === 'vertical' || mode === 'wrap') {
      tw.push('flex');
      if (mode === 'vertical') {
        tw.push(node.layoutReverse ? 'flex-col-reverse' : 'flex-col');
      } else {
        tw.push(node.layoutReverse ? 'flex-row-reverse' : 'flex-row');
      }
      if (mode === 'wrap') {
        tw.push('flex-wrap', getWrapAlignContentTw(getEffectiveWrapAlignContent(node)));
      }
      tw.push(getPrimaryAlignTw(node.primaryAxisAlignItems));
      tw.push(getCounterAlignTw(node.counterAxisAlignItems));
      const gap = resolveTokenRef(node, 'itemSpacing', tokenMap) ?? px(node.itemSpacing ?? 0);
      if (mode === 'wrap' && node.counterAxisSpacing !== undefined) {
        const rowGap =
          resolveTokenRef(node, 'counterAxisSpacing', tokenMap) ?? px(node.counterAxisSpacing);
        if (gap !== '0') tw.push(`gap-x-[${gap}]`);
        if (rowGap !== '0') tw.push(`gap-y-[${rowGap}]`);
      } else if (gap !== '0') {
        tw.push(`gap-[${gap}]`);
      }
    }

    if (node.padding) {
      const [pt, pr, pb, pl] = node.padding;
      const adj = (val: number) => Math.max(0, round2(val - strokeInsetCompensation));
      const tVal = resolveTokenRef(node, 'paddingTop', tokenMap) ?? px(adj(pt));
      const rVal = resolveTokenRef(node, 'paddingRight', tokenMap) ?? px(adj(pr));
      const bVal = resolveTokenRef(node, 'paddingBottom', tokenMap) ?? px(adj(pb));
      const lVal = resolveTokenRef(node, 'paddingLeft', tokenMap) ?? px(adj(pl));
      if (tVal === rVal && rVal === bVal && bVal === lVal) {
        if (tVal !== '0') tw.push(`p-[${tVal}]`);
      } else if (tVal === bVal && rVal === lVal) {
        if (tVal !== '0') tw.push(`py-[${tVal}]`);
        if (rVal !== '0') tw.push(`px-[${rVal}]`);
      } else {
        if (tVal !== '0') tw.push(`pt-[${tVal}]`);
        if (rVal !== '0') tw.push(`pr-[${rVal}]`);
        if (bVal !== '0') tw.push(`pb-[${bVal}]`);
        if (lVal !== '0') tw.push(`pl-[${lVal}]`);
      }
    }

    if (node.overflowScroll === 'vertical') tw.push('overflow-y-auto', 'overflow-x-hidden');
    else if (node.overflowScroll === 'horizontal') tw.push('overflow-x-auto', 'overflow-y-hidden');
    else if (node.overflowScroll === 'both') tw.push('overflow-auto');
    else if (node.clipsContent) tw.push('overflow-hidden');
  }

  // Sizing
  const wSizing = node.layoutSizingHorizontal ?? 'fixed';
  const hSizing = node.layoutSizingVertical ?? 'fixed';

  if (isRootArtboard) {
    const rootIsAutoLayout =
      node.type === 'frame' && node.layoutMode !== undefined && node.layoutMode !== 'none';
    if (rootIsAutoLayout) {
      const definiteH = node.type === 'frame' && rootNeedsDefiniteHeight(doc, node);
      tw.push(
        'w-full',
        `max-w-[${px(node.size.width)}]`,
        definiteH ? `h-[${px(node.size.height)}]` : `min-h-[${px(node.size.height)}]`,
        'm-auto',
        'shrink-0',
      );
    } else {
      tw.push(`w-[${px(node.size.width)}]`, `h-[${px(node.size.height)}]`, 'm-auto', 'shrink-0');
    }
  } else {
    if (parentLayoutMode === 'grid') {
      if (node.gridColumnSpan && node.gridColumnSpan > 1) {
        tw.push(`col-span-${Math.min(12, Math.round(node.gridColumnSpan))}`);
      }
      if (node.gridRowSpan && node.gridRowSpan > 1) {
        tw.push(`row-span-${Math.min(12, Math.round(node.gridRowSpan))}`);
      }
    }

    const isCompactButtonLabel =
      node.type === 'text' &&
      !node.text.includes('\n') &&
      wSizing !== 'fill' &&
      wSizing !== 'percent' &&
      parent !== null &&
      parent.type === 'frame' &&
      parent.primaryAxisAlignItems === 'center' &&
      parent.size.width <= 260 &&
      /btn|button|cta|send|submit|chip|pill|tab/i.test(parent.name);

    if (wSizing === 'percent' && node.layoutWidthPercent !== undefined) {
      tw.push(`w-[${round2(node.layoutWidthPercent)}%]`);
    } else if (wSizing === 'fill') {
      if (parentLayoutMode === 'horizontal' || parentLayoutMode === 'wrap') {
        tw.push('flex-1', 'min-w-0');
        if (node.layoutGrow !== undefined && node.layoutGrow !== 1) {
          style['flexGrow'] = String(round2(node.layoutGrow));
        }
      } else {
        tw.push('w-full');
      }
    } else if (
      wSizing === 'hug' ||
      isCompactButtonLabel ||
      (node.type === 'text' && node.autoSize === 'auto-width')
    ) {
      tw.push('w-fit');
      if (parentLayoutMode === 'horizontal') tw.push('shrink-0');
    } else if (parentLayoutMode === 'grid' && node.layoutSizingHorizontal === undefined) {
      tw.push('w-full');
    } else {
      tw.push(`w-[${px(node.size.width)}]`);
      if (parentLayoutMode === 'horizontal') tw.push('shrink-0');
    }

    if (hSizing === 'percent' && node.layoutHeightPercent !== undefined) {
      tw.push(`h-[${round2(node.layoutHeightPercent)}%]`);
    } else if (hSizing === 'fill') {
      if (parentLayoutMode === 'vertical') tw.push('flex-1', 'min-h-0');
      else tw.push('h-full');
    } else if (hSizing === 'hug' || (node.type === 'text' && node.autoSize !== 'fixed')) {
      tw.push('h-auto');
      if (parentLayoutMode === 'vertical') tw.push('shrink-0');
    } else {
      tw.push(`h-[${px(node.size.height)}]`);
      if (parentLayoutMode === 'vertical') tw.push('shrink-0');
    }

    if (node.layoutAlignSelf && node.layoutAlignSelf !== 'auto' && parentIsAutoLayout) {
      const map: Record<string, string> = {
        start: 'self-start',
        center: 'self-center',
        end: 'self-end',
        stretch: 'self-stretch',
      };
      if (map[node.layoutAlignSelf]) tw.push(map[node.layoutAlignSelf]!);
    }
  }

  if (node.minWidth !== undefined) tw.push(`min-w-[${px(node.minWidth)}]`);
  if (node.maxWidth !== undefined) {
    tw.push(`max-w-[${px(node.maxWidth)}]`);
    if (!isRootArtboard && wSizing === 'fill') tw.push('mx-auto');
  }
  if (node.minHeight !== undefined) tw.push(`min-h-[${px(node.minHeight)}]`);
  if (node.maxHeight !== undefined) tw.push(`max-h-[${px(node.maxHeight)}]`);

  // Visual fills
  if (node.type !== 'text' && node.type !== 'path' && node.type !== 'line' && node.fills.length > 0) {
    const tokenFill = resolveTokenRef(node, 'fill.color', tokenMap);
    const primaryFill = node.fills[0]!;
    if (tokenFill && primaryFill.type === 'solid') {
      tw.push(`bg-[${tokenFill}]`);
    } else if (primaryFill.type === 'solid') {
      const colorCss = paintToCss(primaryFill, node.size).replace(/\s+/g, '');
      tw.push(`bg-[${colorCss}]`);
    } else {
      style['background'] = paintToCss(primaryFill, node.size);
    }
  }

  // Strokes
  let outsideStrokeShadow: string | null = null;
  if (activeStroke && activeStroke.width > 0) {
    const strokeColor = resolveTokenRef(node, 'stroke.color', tokenMap) ?? activeStroke.color;
    const strokeW = resolveTokenRef(node, 'stroke.width', tokenMap) ?? px(activeStroke.width);
    if (activeStroke.align === 'outside') {
      outsideStrokeShadow = `0 0 0 ${strokeW} ${strokeColor}`;
    } else {
      tw.push('border-solid', `border-[${strokeW}]`, `border-[${strokeColor}]`);
    }
  }

  // Radii
  if (node.type === 'ellipse') {
    const isCircle = Math.abs(node.size.width - node.size.height) < 0.5;
    tw.push(isCircle ? 'rounded-full' : 'rounded-[50%]');
  } else if (
    node.type === 'path' &&
    node.effects?.backgroundBlur?.visible &&
    node.effects.backgroundBlur.radius > 0 &&
    isEllipseLikePathNode(node)
  ) {
    // Use 50% so animated width/height morphs stay elliptical rather than stadium-flat.
    tw.push('rounded-[50%]');
  } else if (node.type !== 'text' && node.type !== 'line' && node.type !== 'path') {
    const tokenRadius = resolveTokenRef(node, 'cornerRadius', tokenMap);
    if (tokenRadius) {
      tw.push(`rounded-[${tokenRadius}]`);
    } else if (node.cornerRadii) {
      const [tl, tr, br, bl] = node.cornerRadii;
      if (tl > 0 || tr > 0 || br > 0 || bl > 0) {
        style['borderRadius'] = `${px(tl)} ${px(tr)} ${px(br)} ${px(bl)}`;
      } else if (node.cornerRadius > 0) {
        tw.push(`rounded-[${px(node.cornerRadius)}]`);
      }
    } else if (node.cornerRadius > 0) {
      tw.push(`rounded-[${px(node.cornerRadius)}]`);
    }
  }

  if (node.opacity < 0.999) {
    tw.push(`opacity-[${round2(node.opacity)}]`);
  }
  if (Math.abs(node.rotation) > 0.0005) {
    const deg = round2((node.rotation * 180) / Math.PI);
    tw.push(`rotate-[${deg}deg]`);
  }

  // Effects
  const hasLayerBlur = Boolean(node.effects?.layerBlur?.visible && node.effects.layerBlur.radius > 0);
  if (node.type === 'path' && node.effects?.dropShadow?.visible) {
    const s = node.effects.dropShadow;
    const dsFilter = `drop-shadow(${px(s.x)} ${px(s.y)} ${px(s.blur)} ${hexToRgba(s.color, s.opacity)})`;
    style['filter'] = hasLayerBlur
      ? `blur(${px(node.effects!.layerBlur!.radius)}) ${dsFilter}`
      : dsFilter;
  } else {
    const shadowParts: string[] = [];
    if (outsideStrokeShadow) shadowParts.push(outsideStrokeShadow);
    if (node.effects?.dropShadow?.visible) {
      const s = node.effects.dropShadow;
      shadowParts.push(`${px(s.x)} ${px(s.y)} ${px(s.blur)} ${hexToRgba(s.color, s.opacity)}`);
    }
    if (shadowParts.length > 0) {
      style['boxShadow'] = shadowParts.join(', ');
    }
    if (hasLayerBlur) {
      tw.push(`blur-[${px(node.effects!.layerBlur!.radius)}]`);
    }
  }
  if (node.effects?.backgroundBlur?.visible && node.effects.backgroundBlur.radius > 0) {
    const bg = node.effects.backgroundBlur;
    const parts = [`blur(${px(bg.radius)})`];
    if (bg.brightness !== undefined && bg.brightness !== 100) parts.push(`brightness(${round2(bg.brightness)}%)`);
    if (bg.saturation !== undefined && bg.saturation !== 100) parts.push(`saturate(${round2(bg.saturation)}%)`);
    style['backdropFilter'] = parts.join(' ');
    style['WebkitBackdropFilter'] = parts.join(' ');
  }

  // Typography
  if (node.type === 'text') {
    const textColor = resolveTokenRef(node, 'text.color', tokenMap) ?? node.color;
    tw.push(`text-[${textColor}]`, `text-[${px(node.fontSize)}]`, `font-[${node.fontWeight}]`);
    if (node.fontStyle === 'italic') tw.push('italic');
    tw.push(`leading-[${round2(node.lineHeight)}]`);
    if (Math.abs(node.letterSpacing) > 0.001) tw.push(`tracking-[${px(node.letterSpacing)}]`);
    tw.push(
      node.textAlign === 'center'
        ? 'text-center'
        : node.textAlign === 'right'
          ? 'text-right'
          : 'text-left',
    );
    if (
      (node.verticalAlign === 'middle' || node.verticalAlign === 'bottom') &&
      (hSizing === 'fill' || hSizing === 'percent' || (hSizing !== 'hug' && node.autoSize === 'fixed'))
    ) {
      tw.push('flex', 'flex-col', node.verticalAlign === 'middle' ? 'justify-center' : 'justify-end');
    }
    if (node.textDecoration === 'underline') tw.push('underline');
    else if (node.textDecoration === 'line-through') tw.push('line-through');
    if (node.textTransform === 'uppercase') tw.push('uppercase');
    else if (node.textTransform === 'lowercase') tw.push('lowercase');
    else if (node.textTransform === 'capitalize') tw.push('capitalize');
    tw.push(node.autoSize === 'auto-width' ? 'whitespace-pre' : 'whitespace-pre-wrap');
    if (node.fontFamily && node.fontFamily !== 'Inter') {
      style['fontFamily'] = `'${node.fontFamily}', system-ui, sans-serif`;
    }
  }

  if (node.type === 'line') {
    const stroke = node.strokes[0];
    tw.push(`h-[${px(Math.max(1, stroke?.width ?? 1))}]`, `bg-[${stroke?.color ?? '#94a3b8'}]`);
    if (node.capStyle === 'round') tw.push('rounded-full');
  }

  return { classNames: tw, inlineStyle: style };
}

function isButtonCandidate(node: SceneNode, interaction: NodeInteractionMeta | undefined): boolean {
  if (interaction?.openUrl) return false;
  if (
    interaction &&
    (interaction.navigateTargetId ||
      interaction.overlayTargetId ||
      interaction.closeOverlay ||
      interaction.scrollToTargetId ||
      interaction.ecoFlowClick ||
      interaction.ecoFlowPress ||
      (interaction.motionClickClips && interaction.motionClickClips.length > 0) ||
      (interaction.motionPressClips && interaction.motionPressClips.length > 0) ||
      interaction.setTextTargetId)
  ) {
    return true;
  }
  if (node.type === 'frame' && /^(btn|button|cta)\b/i.test(node.name)) return true;
  return false;
}

function hasInteractiveButtonOrLinkDescendant(
  doc: DesignDocument,
  node: SceneNode,
  byNodeId: ReadonlyMap<NodeId, NodeInteractionMeta>,
  depth = 0,
): boolean {
  if (depth > 8 || node.children.length === 0) return false;
  for (const cid of node.children) {
    const child = doc.nodes[cid];
    if (!child || !child.visible) continue;
    const inter = byNodeId.get(child.id);
    if (inter?.openUrl || isButtonCandidate(child, inter)) return true;
    if (hasInteractiveButtonOrLinkDescendant(doc, child, byNodeId, depth + 1)) return true;
  }
  return false;
}

function inferSemanticTag(
  doc: DesignDocument,
  node: SceneNode,
  interaction: NodeInteractionMeta | undefined,
  byNodeId: ReadonlyMap<NodeId, NodeInteractionMeta>,
): string {
  if (interaction?.openUrl && !hasInteractiveButtonOrLinkDescendant(doc, node, byNodeId)) {
    return 'a';
  }
  if (isButtonCandidate(node, interaction) && !hasInteractiveButtonOrLinkDescendant(doc, node, byNodeId)) {
    return 'button';
  }
  const lowerName = node.name.toLowerCase();
  if (node.type === 'text') {
    if (node.fontSize >= 34) return 'h1';
    if (node.fontSize >= 24) return 'h2';
    if (node.fontSize >= 18 && node.fontWeight >= 600) return 'h3';
    if (node.text.length > 48 || node.text.includes('\n')) return 'p';
    return 'span';
  }
  if (node.type === 'frame') {
    if (/^(nav|navbar|navigation)\b/.test(lowerName)) return 'nav';
    if (/^(header|topbar)\b/.test(lowerName)) return 'header';
    if (/^(footer)\b/.test(lowerName)) return 'footer';
    if (/^(section|hero)\b/.test(lowerName)) return 'section';
  }
  return 'div';
}

function formatTextDirection(node: TextNode): 'rtl' | 'ltr' | null {
  if (node.textDirection === 'rtl') return 'rtl';
  if (node.textDirection === 'ltr') return 'ltr';
  if (RTL_CHAR_RE.test(node.text)) return 'rtl';
  return null;
}

function resolveImageSource(
  node: ImageNode,
  resolveAssetUrl?: (assetId: string) => string | undefined,
): string | null {
  if (node.assetId && resolveAssetUrl) {
    const resolved = resolveAssetUrl(node.assetId);
    if (resolved) return resolved;
  }
  if (typeof node.src === 'string' && node.src.trim().length > 0) {
    return node.src;
  }
  return null;
}

function formatReactInlineStyle(style: Record<string, string>): string {
  const entries = Object.entries(style);
  if (entries.length === 0) return '';
  const body = entries.map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ');
  return ` style={{ ${body} }}`;
}

function selectTargetRoots(
  doc: DesignDocument,
  targetNodeId?: NodeId | null,
): {
  readonly roots: readonly SceneNode[];
  readonly artboards: readonly FrameNode[];
  readonly initialScreenId: NodeId | null;
} {
  const root = doc.nodes[doc.rootId];
  const allArtboards: FrameNode[] = [];
  if (root) {
    for (const cid of root.children) {
      const child = doc.nodes[cid];
      if (child && child.visible && child.type === 'frame' && child.isArtboard) {
        allArtboards.push(child);
      }
    }
  }

  if (targetNodeId && doc.nodes[targetNodeId]) {
    const target = doc.nodes[targetNodeId]!;
    return {
      roots: [target],
      artboards: allArtboards,
      initialScreenId: target.id,
    };
  }

  if (allArtboards.length > 0) {
    const flows = Object.values(doc.flows ?? {});
    const startFlow = flows.find((f) => doc.nodes[f.startFrameId]);
    const firstPopulated = allArtboards.find((b) => b.children.length > 0);
    const initial = startFlow?.startFrameId ?? firstPopulated?.id ?? allArtboards[0]!.id;
    return {
      roots: allArtboards,
      artboards: allArtboards,
      initialScreenId: initial,
    };
  }

  // Fallback: top-level visible children of document root
  const fallbackRoots = (root?.children ?? [])
    .map((id) => doc.nodes[id])
    .filter((n): n is SceneNode => n !== undefined && n.visible);
  return {
    roots: fallbackRoots,
    artboards: [],
    initialScreenId: fallbackRoots[0]?.id ?? null,
  };
}

function countSubtreeNodes(nodes: NodeMap, rootIds: readonly NodeId[]): number {
  let total = 0;
  const seen = new Set<NodeId>();
  const walk = (id: NodeId) => {
    if (seen.has(id)) return;
    seen.add(id);
    const n = nodes[id];
    if (!n || !n.visible) return;
    total += 1;
    for (const c of n.children) walk(c);
  };
  for (const r of rootIds) walk(r);
  return total;
}

/**
 * Generates a complete, clean, production-grade code bundle (`React + Tailwind CSS` or
 * `HTML + CSS + JS`) plus a self-contained runnable `previewHtml` document.
 */
export function generateCodeProject(
  doc: DesignDocument,
  options: CodegenOptions,
): GeneratedProjectBundle {
  const projectName = (options.projectName?.trim() || 'EcoCore Export').slice(0, 80);
  const projectSlug = slugify(projectName, 'ecocore-export');
  const includeTokens = options.includeTokens !== false;
  const includeAnimations = options.includeAnimations !== false;

  const { roots, initialScreenId } = selectTargetRoots(doc, options.targetNodeId);
  const rootIds = roots.map((r) => r.id);
  const nodeCount = countSubtreeNodes(doc.nodes, rootIds);

  const tokens = includeTokens
    ? buildTokenEntries(doc.variables)
    : { entries: [], byId: new Map<VariableId, TokenCssEntry>(), css: '' };

  const motion: CollectedMotion = includeAnimations
    ? collectMotionAnimations(doc.nodes, rootIds)
    : {
        css: '',
        count: 0,
        clips: [],
        layerClassesByNodeId: new Map(),
        ownerClipsByNodeId: new Map(),
        triggersByNodeId: new Map(),
      };

  const ecoFlowData = buildEcoFlowCodegenData(doc, rootIds, motion);
  const interactions = collectInteractions(doc, rootIds, motion, ecoFlowData);

  // Separate primary screens from overlay artboards when exporting multiple artboards
  const primaryScreens = roots.filter((r) => !interactions.overlayArtboardIds.has(r.id));
  const activeScreens = primaryScreens.length > 0 ? primaryScreens : roots;
  const overlayRoots = roots.filter((r) => interactions.overlayArtboardIds.has(r.id));
  const effectiveInitialScreenId =
    activeScreens.find((s) => s.id === initialScreenId)?.id ?? activeScreens[0]?.id ?? null;

  // Deterministic unique CSS class slugs per node for HTML+CSS+JS and Live Preview
  const cssClassByNodeId = new Map<NodeId, string>();
  const usedCssClasses = new Set<string>();
  const getNodeClassName = (node: SceneNode): string => {
    const existing = cssClassByNodeId.get(node.id);
    if (existing) return existing;
    const base = slugify(node.name, node.type);
    let candidate = `ec-${base}`;
    let i = 2;
    while (usedCssClasses.has(candidate)) {
      candidate = `ec-${base}-${i++}`;
    }
    usedCssClasses.add(candidate);
    cssClassByNodeId.set(node.id, candidate);
    return candidate;
  };

  // --- 1. Build HTML + CSS + JS representation (also powers Live Preview!) ---
  const cssRules: string[] = [];

  const renderHtmlNode = (
    node: SceneNode,
    parent: SceneNode | null,
    isRootArtboard: boolean,
    indent: string,
  ): string => {
    if (!node.visible) return '';
    const cls = getNodeClassName(node);
    const decls = computeCssDeclarations(doc, node, parent, isRootArtboard, tokens.byId);
    const inter = interactions.byNodeId.get(node.id);
    const tag = inferSemanticTag(doc, node, inter, interactions.byNodeId);

    const motionLayerClasses = motion.layerClassesByNodeId.get(node.id) ?? [];

    if (tag === 'button') {
      decls['cursor'] = 'pointer';
      if (!decls['display']) decls['display'] = 'block';
      if (!decls['background-color'] && !decls['background']) decls['background'] = 'transparent';
      if (!decls['border']) decls['border'] = 'none';
    } else if (tag === 'a') {
      decls['text-decoration'] = decls['text-decoration'] ?? 'none';
      decls['cursor'] = 'pointer';
    } else if (
      inter?.ecoFlowClick ||
      inter?.ecoFlowHover ||
      inter?.ecoFlowPress ||
      (inter?.motionHoverClips && inter.motionHoverClips.length > 0)
    ) {
      decls['cursor'] = 'pointer';
    }

    const isSuppressedPlaceholder = ecoFlowData.suppressedPlaceholderIds.has(node.id);
    if (isSuppressedPlaceholder) {
      decls['visibility'] = 'hidden';
      decls['opacity'] = '0';
      decls['pointer-events'] = 'none';
    }

    const needsArbitraryPathClip =
      node.type === 'path' &&
      Boolean(node.effects?.backgroundBlur?.visible && node.effects.backgroundBlur.radius > 0) &&
      !isEllipseLikePathNode(node);
    const clipId = `${cls}-clip`;
    if (needsArbitraryPathClip) {
      decls['clip-path'] = `url(#${clipId})`;
    }

    const ruleBody = Object.entries(decls)
      .map(([k, v]) => `  ${k}: ${v};`)
      .join('\n');
    cssRules.push(`.${cls} {\n${ruleBody}\n}`);

    const attrs: string[] = [`id="${cls}"`];
    const classList = [cls, ...motionLayerClasses];
    attrs.push(`class="${classList.join(' ')}"`);
    attrs.push(`data-node-id="${escapeAttr(node.id)}"`);
    if (isSuppressedPlaceholder) {
      attrs.push('data-ef-input-placeholder="true"');
    }

    if (tag === 'button') {
      if (node.type === 'path') attrs.push('role="button"', 'tabindex="0"');
      else attrs.push('type="button"');
    }
    if (tag === 'a' && inter?.openUrl) {
      attrs.push(`href="${escapeAttr(inter.openUrl)}"`, 'target="_blank"', 'rel="noopener noreferrer"');
    }
    if (inter?.navigateTargetId) {
      attrs.push(`data-action-navigate="${escapeAttr(inter.navigateTargetId)}"`);
    }
    if (inter?.overlayTargetId) {
      attrs.push(`data-action-overlay="${escapeAttr(inter.overlayTargetId)}"`);
    }
    if (inter?.closeOverlay) {
      attrs.push('data-action-close-overlay="true"');
    }
    if (inter?.scrollToTargetId) {
      const targetNode = doc.nodes[inter.scrollToTargetId];
      if (targetNode) {
        attrs.push(`data-action-scroll-to="${getNodeClassName(targetNode)}"`);
      }
    }
    if (inter?.motionClickClips && inter.motionClickClips.length > 0) {
      const spec = inter.motionClickClips
        .map((c) => `${c.clipKey}|${c.ownerNodeId}|${c.hasReverse ? 'toggle' : c.mode}`)
        .join(',');
      attrs.push(`data-motion-click="${escapeAttr(spec)}"`);
      attrs.push('aria-pressed="false"');
    }
    if (inter?.motionHoverClips && inter.motionHoverClips.length > 0) {
      const spec = inter.motionHoverClips.map((c) => `${c.clipKey}|${c.ownerNodeId}`).join(',');
      attrs.push(`data-motion-hover="${escapeAttr(spec)}"`);
    }
    if (inter?.motionPressClips && inter.motionPressClips.length > 0) {
      const spec = inter.motionPressClips.map((c) => `${c.clipKey}|${c.ownerNodeId}`).join(',');
      attrs.push(`data-motion-press="${escapeAttr(spec)}"`);
    }
    if (inter?.setTextTargetId && inter.setTextValue !== undefined) {
      attrs.push(
        `data-action-set-text-target="${escapeAttr(inter.setTextTargetId)}"`,
        `data-action-set-text-value="${escapeAttr(inter.setTextValue)}"`,
      );
    }

    if (node.type === 'text') {
      const dir = formatTextDirection(node);
      if (dir) attrs.push(`dir="${dir}"`);
      return `${indent}<${tag} ${attrs.join(' ')}>${escapeHtml(node.text)}</${tag}>`;
    }

    if (node.type === 'path') {
      const d = contoursToSvgPathD(node.contours);
      const fillPaint = node.fills[0];
      const isGradFill = fillPaint !== undefined && fillPaint.type === 'gradient';
      const gradId = `${cls}-grad`;
      const fill = !fillPaint
        ? 'none'
        : isGradFill
          ? `url(#${gradId})`
          : paintToCss(fillPaint, node.size);
      const stroke = node.strokes[0];
      const strokeColor = stroke ? stroke.color : 'none';
      const strokeWidth = stroke ? round2(stroke.width) : 0;
      const w = Math.max(1, round2(node.size.width));
      const h = Math.max(1, round2(node.size.height));
      const preserveRatioAttr = isEllipseLikePathNode(node) ? ' preserveAspectRatio="none"' : '';
      const defItems: string[] = [];
      if (isGradFill) defItems.push(buildSvgGradientDef(fillPaint, node.size, gradId, false));
      if (needsArbitraryPathClip) {
        defItems.push(`<clipPath id="${escapeAttr(clipId)}"><path d="${d}" /></clipPath>`);
      }
      return [
        `${indent}<svg ${attrs.join(' ')} viewBox="0 0 ${w} ${h}"${preserveRatioAttr} fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="${escapeAttr(node.name)}">`,
        ...(defItems.length > 0 ? [`${indent}  <defs>${defItems.join('')}</defs>`] : []),
        `${indent}  <path d="${d}" fill="${escapeAttr(fill)}"${strokeWidth > 0 ? ` stroke="${escapeAttr(strokeColor)}" stroke-width="${strokeWidth}"` : ''} />`,
        `${indent}</svg>`,
      ].join('\n');
    }

    if (node.type === 'image') {
      const src = resolveImageSource(node, options.resolveAssetUrl);
      if (src) {
        return `${indent}<img ${attrs.join(' ')} src="${escapeAttr(src)}" alt="${escapeAttr(node.name)}" style="object-fit: ${node.fit};" />`;
      }
      return `${indent}<div ${attrs.join(' ')} role="img" aria-label="${escapeAttr(node.name)}" style="display:flex;align-items:center;justify-content:center;background:rgba(148,163,184,0.16);color:#94a3b8;font-size:12px;">${escapeHtml(node.name)}</div>`;
    }

    const childBlocks = node.children
      .map((cid) => doc.nodes[cid])
      .filter((c): c is SceneNode => c !== undefined && c.visible)
      .map((child) => renderHtmlNode(child, node, false, `${indent}  `))
      .filter(Boolean);

    if (childBlocks.length === 0) {
      return `${indent}<${tag} ${attrs.join(' ')}></${tag}>`;
    }
    return [
      `${indent}<${tag} ${attrs.join(' ')}>`,
      ...childBlocks,
      `${indent}</${tag}>`,
    ].join('\n');
  };

  const screenHtmlBlocks = activeScreens.map((screen) => {
    const isInitial = screen.id === effectiveInitialScreenId;
    const inner = renderHtmlNode(screen, null, true, '      ');
    return [
      `    <section class="ec-screen${isInitial ? ' is-active' : ''}" data-screen-id="${escapeAttr(screen.id)}"${isInitial ? '' : ' hidden'}>`,
      inner,
      `    </section>`,
    ].join('\n');
  });

  const overlayHtmlBlocks = overlayRoots.map((ov) => {
    const inner = renderHtmlNode(ov, null, true, '        ');
    return [
      `    <div class="ec-overlay-backdrop" data-overlay-id="${escapeAttr(ov.id)}" hidden>`,
      `      <div class="ec-overlay-dialog" role="dialog" aria-modal="true" aria-label="${escapeAttr(ov.name)}">`,
      inner,
      `      </div>`,
      `    </div>`,
    ].join('\n');
  });

  const initialScreenNode =
    activeScreens.find((s) => s.id === effectiveInitialScreenId) ?? activeScreens[0] ?? null;
  const pageBgCss =
    initialScreenNode && initialScreenNode.fills.length > 0
      ? paintToCss(initialScreenNode.fills[0]!, initialScreenNode.size)
      : '#0b0d14';

  const baseResetCss = [
    '*, *::before, *::after {',
    '  box-sizing: border-box;',
    '}',
    'button, input, select, textarea {',
    '  font: inherit;',
    '  color: inherit;',
    '  letter-spacing: inherit;',
    '  text-align: inherit;',
    '  background: transparent;',
    '  border: none;',
    '  margin: 0;',
    '  padding: 0;',
    '}',
    'button {',
    '  appearance: none;',
    '  -webkit-appearance: none;',
    '}',
    'html {',
    '  scrollbar-width: thin;',
    '  scrollbar-color: rgba(148, 163, 184, 0.28) transparent;',
    '}',
    '::-webkit-scrollbar {',
    '  width: 6px;',
    '  height: 6px;',
    '}',
    '::-webkit-scrollbar-track {',
    '  background: transparent;',
    '}',
    '::-webkit-scrollbar-thumb {',
    '  background: rgba(148, 163, 184, 0.28);',
    '  border-radius: 999px;',
    '}',
    '::-webkit-scrollbar-thumb:hover {',
    '  background: rgba(148, 163, 184, 0.48);',
    '}',
    'html, body {',
    '  margin: 0;',
    '  padding: 0;',
    '  min-height: 100%;',
    `  background: ${pageBgCss};`,
    "  font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;",
    '  -webkit-font-smoothing: antialiased;',
    '}',
    '.ec-app {',
    '  min-height: 100vh;',
    '  width: 100%;',
    '}',
    '.ec-screen.is-active {',
    '  min-height: 100vh;',
    '  width: 100%;',
    '  display: flex;',
    '  flex-direction: column;',
    '}',
    '.ec-screen[hidden], .ec-overlay-backdrop[hidden] {',
    '  display: none !important;',
    '}',
    '.ec-overlay-backdrop {',
    '  position: fixed;',
    '  inset: 0;',
    '  z-index: 100;',
    '  display: flex;',
    '  align-items: center;',
    '  justify-content: center;',
    '  background: rgba(9, 11, 18, 0.56);',
    '  backdrop-filter: blur(8px);',
    '}',
    '',
  ].join('\n');

  const fullStylesCss = [
    includeTokens && tokens.entries.length > 0 ? tokens.css : '',
    baseResetCss,
    cssRules.join('\n\n'),
    includeAnimations && motion.count > 0 ? `\n${motion.css}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const vanillaEcoFlowBlock = ecoFlowData.buildVanillaJsEcoFlowBlock();

  const vanillaJs = [
    '// Auto-generated interactive runtime from EcoCore Design Studio',
    '(() => {',
    '  const screens = Array.from(document.querySelectorAll("[data-screen-id]"));',
    '  const overlays = Array.from(document.querySelectorAll("[data-overlay-id]"));',
    '',
    '  function showScreen(screenId) {',
    '    screens.forEach((el) => {',
    '      const match = el.getAttribute("data-screen-id") === screenId;',
    '      el.hidden = !match;',
    '      el.classList.toggle("is-active", match);',
    '    });',
    '    try { window.scrollTo({ top: 0, behavior: "instant" }); } catch (_e) {}',
    '  }',
    '',
    '  function openOverlay(overlayId) {',
    '    overlays.forEach((el) => {',
    '      el.hidden = el.getAttribute("data-overlay-id") !== overlayId;',
    '    });',
    '  }',
    '',
    '  function closeOverlays() {',
    '    overlays.forEach((el) => { el.hidden = true; });',
    '  }',
    '',
    '  function resolveMotionOwner(ownerId, fallbackEl) {',
    '    if (ownerId) {',
    '      const owner = document.querySelector(`[data-node-id="${ownerId}"]`);',
    '      if (owner) return owner;',
    '    }',
    '    return fallbackEl;',
    '  }',
    '',
    '  function setMotionClipState(clipKey, ownerId, nextState, fallbackEl, forceRestart) {',
    '    const owner = resolveMotionOwner(ownerId, fallbackEl);',
    '    if (!owner || !clipKey) return null;',
    '    const attr = `data-motion-${clipKey}`;',
    '    if (forceRestart) {',
    '      owner.removeAttribute(attr);',
    '      void owner.offsetWidth;',
    '    }',
    '    owner.setAttribute(attr, nextState);',
    '    return nextState;',
    '  }',
    '',
    '  function parseMotionSpecs(raw) {',
    '    return (raw || "")',
    '      .split(",")',
    '      .map((entry) => entry.trim())',
    '      .filter(Boolean)',
    '      .map((entry) => {',
    '        const [clipKey, ownerId, mode] = entry.split("|");',
    '        return { clipKey, ownerId, mode: mode || "toggle" };',
    '      });',
    '  }',
    ...(vanillaEcoFlowBlock ? [vanillaEcoFlowBlock] : []),
    '',
    '  document.addEventListener("click", (event) => {',
    '    const target = event.target instanceof Element ? event.target : null;',
    '    if (!target) return;',
    '',
    '    const navEl = target.closest("[data-action-navigate]");',
    '    if (navEl) {',
    '      const screenId = navEl.getAttribute("data-action-navigate");',
    '      if (screenId) showScreen(screenId);',
    '    }',
    '',
    '    const overlayEl = target.closest("[data-action-overlay]");',
    '    if (overlayEl) {',
    '      const overlayId = overlayEl.getAttribute("data-action-overlay");',
    '      if (overlayId) openOverlay(overlayId);',
    '    }',
    '',
    '    if (target.closest("[data-action-close-overlay]") || target.classList.contains("ec-overlay-backdrop")) {',
    '      closeOverlays();',
    '    }',
    '',
    '    const scrollEl = target.closest("[data-action-scroll-to]");',
    '    if (scrollEl) {',
    '      const targetId = scrollEl.getAttribute("data-action-scroll-to");',
    '      if (targetId) document.getElementById(targetId)?.scrollIntoView({ behavior: "smooth" });',
    '    }',
    '',
    '    const toggledClipKeys = Array.isArray(event.__ecToggledClips) ? [...event.__ecToggledClips] : [];',
    '    const handledMotionSpecs = new Set();',
    '    let motionClickEl = target.closest("[data-motion-click]");',
    '    while (motionClickEl) {',
    '      const specs = parseMotionSpecs(motionClickEl.getAttribute("data-motion-click"));',
    '      let lastState = null;',
    '      for (const spec of specs) {',
    '        const specToken = `${spec.clipKey}|${spec.ownerId}`;',
    '        if (handledMotionSpecs.has(specToken)) continue;',
    '        handledMotionSpecs.add(specToken);',
    '        const owner = resolveMotionOwner(spec.ownerId, motionClickEl);',
    '        const attr = `data-motion-${spec.clipKey}`;',
    '        const current = owner ? owner.getAttribute(attr) : null;',
    '        if (spec.clipKey) toggledClipKeys.push(spec.clipKey);',
    '        const next = spec.mode === "toggle" ? (current === "forward" ? "reverse" : "forward") : "forward";',
    '        lastState = setMotionClipState(spec.clipKey, spec.ownerId, next, motionClickEl, spec.mode !== "toggle") || next;',
    '        document.querySelectorAll("[data-motion-click]").forEach((cand) => {',
    '          if (parseMotionSpecs(cand.getAttribute("data-motion-click")).some((cs) => cs.clipKey === spec.clipKey && cs.ownerId === spec.ownerId)) {',
    '            cand.setAttribute("aria-pressed", String(lastState === "forward"));',
    '          }',
    '        });',
    '      }',
    '      motionClickEl = motionClickEl.parentElement ? motionClickEl.parentElement.closest("[data-motion-click]") : null;',
    '    }',
    '',
    '    const setTextEl = target.closest("[data-action-set-text-target]");',
    '    if (setTextEl) {',
    '      const targetNodeId = setTextEl.getAttribute("data-action-set-text-target");',
    '      const nextValue = setTextEl.getAttribute("data-action-set-text-value") ?? "";',
    '      if (targetNodeId) {',
    '        const dest = document.querySelector(`[data-node-id="${targetNodeId}"]`);',
    '        if (dest) dest.textContent = nextValue;',
    '      }',
    '    }',
    ...(ecoFlowData.hasActiveLogic
      ? [
          '',
          '    const hitIds = [];',
          '    let cursor = target.closest("[data-node-id]");',
          '    while (cursor) {',
          '      const nid = cursor.getAttribute("data-node-id");',
          '      if (nid) hitIds.push(nid);',
          '      cursor = cursor.parentElement ? cursor.parentElement.closest("[data-node-id]") : null;',
          '    }',
          '    if (hitIds.length > 0) {',
          '      efRunWave(efCollectLayerSeeds("click", hitIds, null, toggledClipKeys));',
          '    }',
        ]
      : ['    void toggledClipKeys;']),
    '  });',
    '',
    '  document.querySelectorAll("[data-motion-hover]").forEach((el) => {',
    '    const specs = (el.getAttribute("data-motion-hover") || "")',
    '      .split(",")',
    '      .map((entry) => entry.trim())',
    '      .filter(Boolean)',
    '      .map((entry) => {',
    '        const [clipKey, ownerId] = entry.split("|");',
    '        return { clipKey, ownerId };',
    '      });',
    '    const applyHover = (state) => {',
    '      for (const spec of specs) {',
    '        const owner = (spec.ownerId && document.querySelector(`[data-node-id="${spec.ownerId}"]`)) || el;',
    '        if (owner && spec.clipKey) owner.setAttribute(`data-motion-${spec.clipKey}`, state);',
    '      }',
    '    };',
    '    el.addEventListener("mouseenter", () => applyHover("forward"));',
    '    el.addEventListener("mouseleave", () => applyHover("reverse"));',
    '  });',
    '',
    '  document.querySelectorAll("[data-motion-press]").forEach((el) => {',
    '    const specs = (el.getAttribute("data-motion-press") || "")',
    '      .split(",")',
    '      .map((entry) => entry.trim())',
    '      .filter(Boolean)',
    '      .map((entry) => {',
    '        const [clipKey, ownerId] = entry.split("|");',
    '        return { clipKey, ownerId };',
    '      });',
    '    const applyPress = (state) => {',
    '      for (const spec of specs) {',
    '        const owner = (spec.ownerId && document.querySelector(`[data-node-id="${spec.ownerId}"]`)) || el;',
    '        if (owner && spec.clipKey) owner.setAttribute(`data-motion-${spec.clipKey}`, state);',
    '      }',
    '    };',
    '    el.addEventListener("pointerdown", () => applyPress("forward"));',
    '    el.addEventListener("pointerup", () => applyPress("reverse"));',
    '    el.addEventListener("pointerleave", () => applyPress("reverse"));',
    '    el.addEventListener("pointercancel", () => applyPress("reverse"));',
    '  });',
    '',
    '  document.addEventListener("keydown", (event) => {',
    '    if (event.key === "Escape") closeOverlays();',
    '    if (event.key === "Enter" || event.key === " ") {',
    '      const focused = document.activeElement instanceof Element ? document.activeElement : null;',
    '      if (focused && focused.getAttribute("role") === "button" && focused.tagName !== "BUTTON" && focused.hasAttribute("data-motion-click")) {',
    '        event.preventDefault();',
    '        focused.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));',
    '      }',
    '    }',
    ...(ecoFlowData.hasActiveLogic
      ? [
          '    const activeEl = document.activeElement;',
          '    const isTyping = activeEl && (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA" || activeEl.isContentEditable);',
          '    if (!isTyping) {',
          '      efRunWave(efCollectLayerSeeds("key", ["__key__"], event.key, []));',
          '    }',
        ]
      : []),
    '  });',
    '})();',
    '',
  ].join('\n');

  const bodyContent =
    roots.length === 0
      ? '    <div style="display:flex;align-items:center;justify-content:center;min-height:100vh;color:#94a3b8;font-size:14px;">Add an artboard or layer in Design to generate code.</div>'
      : [...screenHtmlBlocks, ...overlayHtmlBlocks].join('\n');

  const htmlFileContent = [
    '<!doctype html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="UTF-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `    <title>${escapeHtml(projectName)}</title>`,
    '    <link rel="stylesheet" href="./styles.css" />',
    '  </head>',
    '  <body>',
    '    <main class="ec-app">',
    bodyContent,
    '    </main>',
    '    <script src="./script.js"></script>',
    '  </body>',
    '</html>',
    '',
  ].join('\n');

  const previewHtml = [
    '<!doctype html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="UTF-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `    <title>${escapeHtml(projectName)} — Live Preview</title>`,
    '    <style>',
    fullStylesCss,
    '    </style>',
    '  </head>',
    '  <body>',
    '    <main class="ec-app">',
    bodyContent,
    '    </main>',
    '    <script>',
    vanillaJs,
    '    </script>',
    '  </body>',
    '</html>',
  ].join('\n');

  if (options.format === 'html-css-js') {
    const readme = [
      `# ${projectName}`,
      '',
      'Exported from **EcoCore Design Studio** (HTML + CSS + JS).',
      '',
      '## Usage',
      'Open `index.html` directly in any modern browser or serve the folder with any static file server.',
      '',
      '## Included',
      `- ${activeScreens.length} screen(s)${overlayRoots.length > 0 ? ` + ${overlayRoots.length} overlay(s)` : ''}`,
      `- ${tokens.entries.length} CSS custom property token(s)`,
      `- ${motion.count} EcoMotion CSS animation(s)`,
      '',
    ].join('\n');

    const files: GeneratedCodeFile[] = [
      makeFile('index.html', 'html', htmlFileContent),
      makeFile('styles.css', 'css', fullStylesCss),
      makeFile('script.js', 'js', vanillaJs),
      makeFile('README.md', 'markdown', readme),
    ];

    return {
      format: 'html-css-js',
      projectName,
      slug: projectSlug,
      files,
      previewHtml,
      stats: {
        artboardCount: roots.length,
        nodeCount,
        tokenCount: tokens.entries.length,
        animationCount: motion.count,
        interactionCount: interactions.count,
        fileCount: files.length,
        totalLines: files.reduce((acc, f) => acc + f.lineCount, 0),
      },
    };
  }

  // --- 2. Build React + Tailwind CSS Project Bundle ---
  const hasMultipleScreens = activeScreens.length > 1;
  const hasOverlays = overlayRoots.length > 0;
  const hasTextOverrides =
    ecoFlowData.textTargetIds.size > 0 ||
    [...interactions.byNodeId.values()].some((m) => m.setTextTargetId !== undefined);
  const hasInteractiveMotion = motion.clips.some((c) => c.trigger !== 'auto');
  const reactEcoFlow = ecoFlowData.buildReactEcoFlowRuntimeBlock({
    hasMultipleScreens,
    hasOverlays,
    hasInteractiveMotion,
    initialScreenId: effectiveInitialScreenId ?? '',
  });

  const renderReactNode = (
    node: SceneNode,
    parent: SceneNode | null,
    isRootArtboard: boolean,
    indent: string,
  ): string => {
    if (!node.visible) return '';
    const inter = interactions.byNodeId.get(node.id);
    const tag = inferSemanticTag(doc, node, inter, interactions.byNodeId);
    const { classNames, inlineStyle } = cssDeclsToTailwind(
      doc,
      node,
      parent,
      isRootArtboard,
      tokens.byId,
    );

    const motionLayerClasses = motion.layerClassesByNodeId.get(node.id) ?? [];
    for (const cls of motionLayerClasses) {
      classNames.push(cls);
    }

    const hasVisibleStroke =
      node.type !== 'text' &&
      node.type !== 'path' &&
      node.type !== 'line' &&
      node.strokes.some((s) => s.width > 0);
    const hasVisibleFill =
      node.type !== 'text' &&
      node.type !== 'path' &&
      node.type !== 'line' &&
      node.fills.length > 0;

    if (tag === 'button') {
      classNames.push('cursor-pointer');
      if (node.type === 'frame' && (node.layoutMode === undefined || node.layoutMode === 'none')) {
        classNames.push('block');
      }
      if (!hasVisibleStroke) classNames.push('border-0');
      if (!hasVisibleFill) classNames.push('bg-transparent');
    } else if (tag === 'a') {
      classNames.push('cursor-pointer', 'no-underline');
    } else if (
      inter?.ecoFlowClick ||
      inter?.ecoFlowHover ||
      inter?.ecoFlowPress ||
      (inter?.motionHoverClips && inter.motionHoverClips.length > 0)
    ) {
      classNames.push('cursor-pointer');
    }

    const isSuppressedPlaceholder = ecoFlowData.suppressedPlaceholderIds.has(node.id);
    if (isSuppressedPlaceholder) {
      classNames.push('invisible', 'opacity-0', 'pointer-events-none');
    }

    const attrs: string[] = [`data-node-id="${escapeAttr(node.id)}"`];
    if (isSuppressedPlaceholder) {
      attrs.push('data-ef-input-placeholder="true"');
    }
    if (inter?.scrollToTargetId || hasTextOverrides) {
      attrs.push(`id="${getNodeClassName(node)}"`);
    }
    if (tag === 'button') {
      if (node.type === 'path') attrs.push('role="button"', 'tabIndex={0}');
      else attrs.push('type="button"');
    }
    if (tag === 'a' && inter?.openUrl) {
      attrs.push(`href="${escapeAttr(inter.openUrl)}"`, 'target="_blank"', 'rel="noopener noreferrer"');
    }

    const hasVisOverride = reactEcoFlow.usesEcoFlow && ecoFlowData.visibilityTargetIds.has(node.id);
    if (hasVisOverride) {
      attrs.push(`hidden={efVisibilityOverrides[${JSON.stringify(node.id)}] === false}`);
    }

    // Bind bidirectional motion state attributes on the clip owner node
    const ownedClips = (motion.ownerClipsByNodeId.get(node.id) ?? []).filter(
      (c) => c.trigger !== 'auto',
    );
    for (const clip of ownedClips) {
      attrs.push(`data-motion-${clip.clipKey}={motionStates[${JSON.stringify(clip.clipKey)}]}`);
    }

    if (classNames.length > 0) {
      attrs.push(`className="${classNames.join(' ')}"`);
    }

    const clipId = `${getNodeClassName(node)}-clip`;
    const needsArbitraryPathClip =
      node.type === 'path' &&
      Boolean(node.effects?.backgroundBlur?.visible && node.effects.backgroundBlur.radius > 0) &&
      !isEllipseLikePathNode(node);
    const mergedInlineStyle = needsArbitraryPathClip
      ? { ...inlineStyle, clipPath: `url(#${clipId})` }
      : inlineStyle;

    const styleAttr = formatReactInlineStyle(mergedInlineStyle);
    const hasStyleOverride = reactEcoFlow.usesEcoFlow && ecoFlowData.styleTargetIds.has(node.id);
    if (hasStyleOverride) {
      const baseEntries = Object.entries(mergedInlineStyle).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
      const spreadPart = `...(efStyleOverrides[${JSON.stringify(node.id)}] ?? {})`;
      attrs.push(`style={{ ${[...baseEntries, spreadPart].join(', ')} }}`);
    } else if (styleAttr) {
      attrs.push(styleAttr.trim());
    }

    // Build interactive event handlers (click / hover / press)
    const clickStmts: string[] = [];
    const toggledKeys: string[] = [];
    if (inter?.navigateTargetId && hasMultipleScreens && !reactEcoFlow.usesEcoFlow) {
      clickStmts.push(`setActiveScreen(${JSON.stringify(inter.navigateTargetId)})`);
    }
    if (inter?.overlayTargetId && hasOverlays && !reactEcoFlow.usesEcoFlow) {
      clickStmts.push(`setActiveOverlay(${JSON.stringify(inter.overlayTargetId)})`);
    }
    if (inter?.closeOverlay && hasOverlays && !reactEcoFlow.usesEcoFlow) {
      clickStmts.push('setActiveOverlay(null)');
    }
    if (inter?.scrollToTargetId) {
      const targetNode = doc.nodes[inter.scrollToTargetId];
      if (targetNode) {
        clickStmts.push(
          `document.getElementById(${JSON.stringify(getNodeClassName(targetNode))})?.scrollIntoView({ behavior: "smooth" })`,
        );
      }
    }
    if (inter?.motionClickClips && inter.motionClickClips.length > 0) {
      for (const clip of inter.motionClickClips) {
        toggledKeys.push(clip.clipKey);
        clickStmts.push(
          clip.hasReverse
            ? `if (claimMotionEvent(e, ${JSON.stringify(clip.clipKey)})) toggleMotionClip(${JSON.stringify(clip.clipKey)})`
            : `if (claimMotionEvent(e, ${JSON.stringify(clip.clipKey)})) triggerMotionClip(${JSON.stringify(clip.clipKey)})`,
        );
      }
    }
    if (inter?.setTextTargetId && inter.setTextValue !== undefined && !reactEcoFlow.usesEcoFlow) {
      clickStmts.push(
        `setTextOverrides((prev) => ({ ...prev, ${JSON.stringify(inter.setTextTargetId)}: ${JSON.stringify(inter.setTextValue)} }))`,
      );
    }
    if (reactEcoFlow.usesEcoFlow && inter?.ecoFlowClick) {
      clickStmts.push(
        toggledKeys.length > 0
          ? `dispatchEcoFlow("click", ${JSON.stringify(node.id)}, undefined, ${JSON.stringify(toggledKeys)})`
          : `dispatchEcoFlow("click", ${JSON.stringify(node.id)})`,
      );
    }
    if (clickStmts.length > 0) {
      const hasMotionClaim = clickStmts.some((s) => s.includes('claimMotionEvent('));
      attrs.push(`onClick={(${hasMotionClaim ? 'e' : ''}) => { ${clickStmts.join('; ')}; }}`);
    }

    const enterStmts: string[] = [];
    const leaveStmts: string[] = [];
    if (inter?.motionHoverClips && inter.motionHoverClips.length > 0) {
      for (const c of inter.motionHoverClips) {
        enterStmts.push(`setMotionClipState(${JSON.stringify(c.clipKey)}, "forward")`);
        leaveStmts.push(`setMotionClipState(${JSON.stringify(c.clipKey)}, "reverse")`);
      }
    }
    if (reactEcoFlow.usesEcoFlow && inter?.ecoFlowHover) {
      enterStmts.push(`dispatchEcoFlow("hover-enter", ${JSON.stringify(node.id)})`);
      leaveStmts.push(`dispatchEcoFlow("hover-leave", ${JSON.stringify(node.id)})`);
    }
    if (enterStmts.length > 0) attrs.push(`onMouseEnter={() => { ${enterStmts.join('; ')}; }}`);
    if (leaveStmts.length > 0) attrs.push(`onMouseLeave={() => { ${leaveStmts.join('; ')}; }}`);

    const downStmts: string[] = [];
    const upStmts: string[] = [];
    if (inter?.motionPressClips && inter.motionPressClips.length > 0) {
      for (const c of inter.motionPressClips) {
        downStmts.push(`setMotionClipState(${JSON.stringify(c.clipKey)}, "forward")`);
        upStmts.push(`setMotionClipState(${JSON.stringify(c.clipKey)}, "reverse")`);
      }
    }
    if (reactEcoFlow.usesEcoFlow && inter?.ecoFlowPress) {
      downStmts.push(`dispatchEcoFlow("press", ${JSON.stringify(node.id)})`);
    }
    if (downStmts.length > 0) attrs.push(`onPointerDown={() => { ${downStmts.join('; ')}; }}`);
    if (upStmts.length > 0) {
      attrs.push(`onPointerUp={() => { ${upStmts.join('; ')}; }}`);
      attrs.push(`onPointerLeave={() => { ${upStmts.join('; ')}; }}`);
    }

    if (node.type === 'text') {
      const dir = formatTextDirection(node);
      if (dir) attrs.push(`dir="${dir}"`);
      const textExpr =
        hasTextOverrides && (ecoFlowData.textTargetIds.has(node.id) || !reactEcoFlow.usesEcoFlow)
          ? `{textOverrides[${JSON.stringify(node.id)}] ?? ${JSON.stringify(node.text)}}`
          : escapeJsxText(node.text);
      return `${indent}<${tag} ${attrs.join(' ')}>${textExpr}</${tag}>`;
    }

    if (node.type === 'path') {
      const d = contoursToSvgPathD(node.contours);
      const fillPaint = node.fills[0];
      const isGradFill = fillPaint !== undefined && fillPaint.type === 'gradient';
      const gradId = `${getNodeClassName(node)}-grad`;
      const fill = !fillPaint
        ? 'none'
        : isGradFill
          ? `url(#${gradId})`
          : paintToCss(fillPaint, node.size);
      const stroke = node.strokes[0];
      const strokeColor = stroke ? stroke.color : 'none';
      const strokeWidth = stroke ? round2(stroke.width) : 0;
      const w = Math.max(1, round2(node.size.width));
      const h = Math.max(1, round2(node.size.height));
      const preserveRatioAttr = isEllipseLikePathNode(node) ? ' preserveAspectRatio="none"' : '';
      const defItems: string[] = [];
      if (isGradFill) defItems.push(buildSvgGradientDef(fillPaint, node.size, gradId, true));
      if (needsArbitraryPathClip) {
        defItems.push(`<clipPath id="${escapeAttr(clipId)}"><path d="${d}" /></clipPath>`);
      }
      const pathOverrideAttr = hasStyleOverride
        ? ` style={efStyleOverrides[${JSON.stringify(node.id)}]?.fill ? { fill: efStyleOverrides[${JSON.stringify(node.id)}].fill, transition: efStyleOverrides[${JSON.stringify(node.id)}].transition } : undefined}`
        : '';
      return [
        `${indent}<svg ${attrs.join(' ')} viewBox="0 0 ${w} ${h}"${preserveRatioAttr} fill="none" aria-label="${escapeAttr(node.name)}">`,
        ...(defItems.length > 0 ? [`${indent}  <defs>${defItems.join('')}</defs>`] : []),
        `${indent}  <path d="${d}" fill="${escapeAttr(fill)}"${strokeWidth > 0 ? ` stroke="${escapeAttr(strokeColor)}" strokeWidth={${strokeWidth}}` : ''}${pathOverrideAttr} />`,
        `${indent}</svg>`,
      ].join('\n');
    }

    if (node.type === 'image') {
      const src = resolveImageSource(node, options.resolveAssetUrl);
      const fitClass =
        node.fit === 'contain' ? 'object-contain' : node.fit === 'fill' ? 'object-fill' : 'object-cover';
      const imgAttrs = attrs.map((a) =>
        a.startsWith('className="')
          ? `className="${[...classNames, src ? fitClass : 'flex items-center justify-center bg-slate-500/15 text-slate-400 text-xs'].join(' ')}"`
          : a,
      );
      if (!classNames.length) {
        imgAttrs.push(
          `className="${src ? fitClass : 'flex items-center justify-center bg-slate-500/15 text-slate-400 text-xs'}"`,
        );
      }
      if (src) {
        return `${indent}<img ${imgAttrs.join(' ')} src="${escapeAttr(src)}" alt="${escapeAttr(node.name)}" />`;
      }
      return `${indent}<div ${imgAttrs.join(' ')} role="img" aria-label="${escapeAttr(node.name)}">${escapeJsxText(node.name)}</div>`;
    }

    const childrenJsx = node.children
      .map((cid) => doc.nodes[cid])
      .filter((c): c is SceneNode => c !== undefined && c.visible)
      .map((child) => renderReactNode(child, node, false, `${indent}  `))
      .filter(Boolean);

    if (childrenJsx.length === 0) {
      return `${indent}<${tag} ${attrs.join(' ')} />`;
    }
    return [
      `${indent}<${tag} ${attrs.join(' ')}>`,
      ...childrenJsx,
      `${indent}</${tag}>`,
    ].join('\n');
  };

  const usesState =
    hasMultipleScreens ||
    hasOverlays ||
    hasTextOverrides ||
    hasInteractiveMotion ||
    reactEcoFlow.usesEcoFlow;
  const componentName = toPascalCase(projectName, 'App');

  const stateDeclarations: string[] = [];
  if (hasMultipleScreens) {
    stateDeclarations.push(
      `  const [activeScreen, setActiveScreen] = useState<string>(${JSON.stringify(effectiveInitialScreenId ?? '')});`,
    );
  }
  if (hasOverlays) {
    stateDeclarations.push('  const [activeOverlay, setActiveOverlay] = useState<string | null>(null);');
  }
  if (hasTextOverrides) {
    stateDeclarations.push('  const [textOverrides, setTextOverrides] = useState<Record<string, string>>({});');
  }
  if (hasInteractiveMotion) {
    stateDeclarations.push(
      '  const [motionStates, setMotionStates] = useState<Record<string, "forward" | "reverse">>({});',
      '  const motionEventClaimRef = useRef<{ ev: Event | null; keys: Set<string> }>({ ev: null, keys: new Set() });',
      '  const claimMotionEvent = (e: { readonly nativeEvent: Event }, clipKey: string): boolean => {',
      '    const ev = e.nativeEvent;',
      '    if (motionEventClaimRef.current.ev !== ev) {',
      '      motionEventClaimRef.current = { ev, keys: new Set() };',
      '    }',
      '    if (motionEventClaimRef.current.keys.has(clipKey)) return false;',
      '    motionEventClaimRef.current.keys.add(clipKey);',
      '    return true;',
      '  };',
      '  const toggleMotionClip = (clipKey: string) => {',
      ...(reactEcoFlow.usesEcoFlow
        ? [
            '    const next: "forward" | "reverse" = efRtRef.current.motionStates[clipKey] === "forward" ? "reverse" : "forward";',
            '    efRtRef.current.motionStates[clipKey] = next;',
            '    setMotionStates((prev) => ({ ...prev, [clipKey]: next }));',
          ]
        : [
            '    setMotionStates((prev) => ({',
            '      ...prev,',
            '      [clipKey]: prev[clipKey] === "forward" ? "reverse" : "forward",',
            '    }));',
          ]),
      '  };',
      '  const triggerMotionClip = (clipKey: string) => {',
      ...(reactEcoFlow.usesEcoFlow ? ['    efRtRef.current.motionStates[clipKey] = "forward";'] : []),
      '    setMotionStates((prev) => {',
      '      if (prev[clipKey] === "forward") {',
      '        const cleared = { ...prev };',
      '        delete cleared[clipKey];',
      '        requestAnimationFrame(() => {',
      '          setMotionStates((latest) => ({ ...latest, [clipKey]: "forward" }));',
      '        });',
      '        return cleared;',
      '      }',
      '      return { ...prev, [clipKey]: "forward" };',
      '    });',
      '  };',
      '  const setMotionClipState = (clipKey: string, next: "forward" | "reverse") => {',
      ...(reactEcoFlow.usesEcoFlow ? ['    efRtRef.current.motionStates[clipKey] = next;'] : []),
      '    setMotionStates((prev) => ({ ...prev, [clipKey]: next }));',
      '  };',
    );
  }
  if (reactEcoFlow.usesEcoFlow) {
    stateDeclarations.push(reactEcoFlow.stateAndEffectsBlock);
  }

  const reactScreenBlocks =
    activeScreens.length === 0
      ? ['      <div className="flex min-h-screen items-center justify-center text-sm text-slate-400">Add an artboard in Design to generate React + Tailwind code.</div>']
      : activeScreens.map((screen) => {
          const jsx = renderReactNode(screen, null, true, hasMultipleScreens ? '        ' : '      ');
          if (!hasMultipleScreens) return jsx;
          return [
            `      {activeScreen === ${JSON.stringify(screen.id)} && (`,
            jsx,
            '      )}',
          ].join('\n');
        });

  const reactOverlayBlocks = overlayRoots.map((ov) => {
    const jsx = renderReactNode(ov, null, true, '          ');
    return [
      `      {activeOverlay === ${JSON.stringify(ov.id)} && (`,
      '        <div',
      '          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-md"',
      '          onClick={(e) => { if (e.target === e.currentTarget) setActiveOverlay(null); }}',
      '        >',
      jsx,
      '        </div>',
      '      )}',
    ].join('\n');
  });

  const appTsxLines: string[] = [];
  if (reactEcoFlow.usesEcoFlow && reactEcoFlow.hookImports.length > 0) {
    const mergedHooks = hasInteractiveMotion && !reactEcoFlow.hookImports.includes('useRef')
      ? [...reactEcoFlow.hookImports, 'useRef']
      : reactEcoFlow.hookImports;
    appTsxLines.push(`import { ${mergedHooks.join(', ')} } from 'react';`);
  } else if (usesState) {
    appTsxLines.push(
      hasInteractiveMotion
        ? "import { useRef, useState } from 'react';"
        : "import { useState } from 'react';",
    );
  }
  if (includeTokens && tokens.entries.length > 0) appTsxLines.push("import './styles/tokens.css';");
  if (includeAnimations && motion.count > 0) appTsxLines.push("import './styles/animations.css';");
  if (appTsxLines.length > 0) appTsxLines.push('');

  appTsxLines.push(`export function ${componentName}() {`);
  if (stateDeclarations.length > 0) {
    appTsxLines.push(...stateDeclarations, '');
  }
  appTsxLines.push(
    '  return (',
    '    <main className="min-h-screen w-full flex flex-col">',
    ...reactScreenBlocks,
    ...reactOverlayBlocks,
    '    </main>',
    '  );',
    '}',
    '',
    `export default ${componentName};`,
    '',
  );

  const reactIndexCss = [
    '@import "tailwindcss";',
    includeTokens && tokens.entries.length > 0 ? '@import "./styles/tokens.css";' : '',
    includeAnimations && motion.count > 0 ? '@import "./styles/animations.css";' : '',
    '',
    'html, body {',
    '  margin: 0;',
    '  padding: 0;',
    '  min-height: 100%;',
    `  background: ${pageBgCss};`,
    '  scrollbar-width: thin;',
    '  scrollbar-color: rgba(148, 163, 184, 0.28) transparent;',
    '}',
    '',
  ]
    .filter((l, i, arr) => l !== '' || i === arr.length - 1 || arr[i - 1] !== '')
    .join('\n');

  const reactMainTsx = [
    "import { StrictMode } from 'react';",
    "import { createRoot } from 'react-dom/client';",
    "import './index.css';",
    "import App from './App';",
    '',
    "createRoot(document.getElementById('root')!).render(",
    '  <StrictMode>',
    '    <App />',
    '  </StrictMode>,',
    ');',
    '',
  ].join('\n');

  const reactIndexHtml = [
    '<!doctype html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="UTF-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `    <title>${escapeHtml(projectName)}</title>`,
    '  </head>',
    '  <body>',
    '    <div id="root"></div>',
    '    <script type="module" src="/src/main.tsx"></script>',
    '  </body>',
    '</html>',
    '',
  ].join('\n');

  const reactPackageJson = JSON.stringify(
    {
      name: projectSlug,
      private: true,
      version: '1.0.0',
      type: 'module',
      scripts: {
        dev: 'vite',
        build: 'vite build',
        preview: 'vite preview',
      },
      dependencies: {
        react: '^19.0.0',
        'react-dom': '^19.0.0',
      },
      devDependencies: {
        '@tailwindcss/vite': '^4.1.0',
        '@types/react': '^19.0.0',
        '@types/react-dom': '^19.0.0',
        '@vitejs/plugin-react': '^5.0.0',
        tailwindcss: '^4.1.0',
        typescript: '^5.8.0',
        vite: '^6.3.0',
      },
    },
    null,
    2,
  );

  const viteConfigTs = [
    "import { defineConfig } from 'vite';",
    "import react from '@vitejs/plugin-react';",
    "import tailwindcss from '@tailwindcss/vite';",
    '',
    'export default defineConfig({',
    '  plugins: [react(), tailwindcss()],',
    '});',
    '',
  ].join('\n');

  const files: GeneratedCodeFile[] = [
    makeFile('src/App.tsx', 'tsx', appTsxLines.join('\n')),
    makeFile('src/index.css', 'css', reactIndexCss),
    ...(includeTokens ? [makeFile('src/styles/tokens.css', 'css', tokens.css)] : []),
    ...(includeAnimations ? [makeFile('src/styles/animations.css', 'css', motion.css)] : []),
    makeFile('src/main.tsx', 'tsx', reactMainTsx),
    makeFile('index.html', 'html', reactIndexHtml),
    makeFile('vite.config.ts', 'tsx', viteConfigTs),
    makeFile('package.json', 'json', reactPackageJson),
  ];

  return {
    format: 'react-tailwind',
    projectName,
    slug: projectSlug,
    files,
    previewHtml,
    stats: {
      artboardCount: roots.length,
      nodeCount,
      tokenCount: tokens.entries.length,
      animationCount: motion.count,
      interactionCount: interactions.count,
      fileCount: files.length,
      totalLines: files.reduce((acc, f) => acc + f.lineCount, 0),
    },
  };
}
