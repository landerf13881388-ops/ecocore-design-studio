import { createId, type NodeId } from './ids';
import type { Vec2 } from '../math/vec2';
import { withPathMirrors } from './node';
import { pathLocalBounds } from './path';
import type {
  EllipseNode,
  FrameNode,
  GroupNode,
  ImageNode,
  LineNode,
  PathNode,
  PathPoint,
  NodeBase,
  NodeType,
  RectNode,
  SceneNode,
  TextNode,
} from './node';

export const DEFAULT_FILL_COLOR = '#D9D9D9';
export const DEFAULT_LINE_COLOR = '#1A1A1A';
export const DEFAULT_LINE_WIDTH = 2;
export const DEFAULT_STROKE_COLOR = '#1A1A1A';

type Shape = SceneNode & { id: NodeId };

/** Optional fields accepted by a factory; `id` may be supplied for imports/tests. */
export type NodeOverrides<T extends Shape> = Partial<Omit<T, 'type' | 'id'>> & { id?: NodeId };

function baseDefaults(id: NodeId, type: NodeType, name: string): NodeBase {
  return {
    id,
    type,
    name,
    parent: null,
    children: [],
    visible: true,
    locked: false,
    position: { x: 0, y: 0 },
    size: { width: 100, height: 100 },
    rotation: 0,
    opacity: 1,
    fills: [],
    strokes: [],
    cornerRadius: 0,
  };
}

function normalizeCornerRadius<T extends NodeBase>(node: T): T {
  const max = Math.max(0, Math.min(node.size.width, node.size.height) / 2);
  const requested = Number.isFinite(node.cornerRadius) ? node.cornerRadius : 0;
  return {
    ...node,
    cornerRadius: Math.max(0, Math.min(max, requested)),
  };
}

export function createFrame(overrides: NodeOverrides<FrameNode> = {}): FrameNode {
  const id = overrides.id ?? createId('frame');
  return normalizeCornerRadius({
    ...baseDefaults(id, 'frame', 'Frame'),
    size: { width: 1440, height: 1024 },
    isArtboard: false,
    clipsContent: true,
    ...overrides,
    type: 'frame',
    id,
  });
}

export function createGroup(overrides: NodeOverrides<GroupNode> = {}): GroupNode {
  const id = overrides.id ?? createId('group');
  return { ...baseDefaults(id, 'group', 'Group'), ...overrides, type: 'group', id };
}

export function createRect(overrides: NodeOverrides<RectNode> = {}): RectNode {
  const id = overrides.id ?? createId('rect');
  return normalizeCornerRadius({
    ...baseDefaults(id, 'rect', 'Rectangle'),
    fills: [{ type: 'solid', color: DEFAULT_FILL_COLOR, opacity: 1 }],
    ...overrides,
    type: 'rect',
    id,
  });
}

export function createEllipse(overrides: NodeOverrides<EllipseNode> = {}): EllipseNode {
  const id = overrides.id ?? createId('ellipse');
  return {
    ...baseDefaults(id, 'ellipse', 'Ellipse'),
    size: { width: 120, height: 120 },
    fills: [{ type: 'solid', color: DEFAULT_FILL_COLOR, opacity: 1 }],
    ...overrides,
    type: 'ellipse',
    id,
  };
}

export function createText(overrides: NodeOverrides<TextNode> = {}): TextNode {
  const id = overrides.id ?? createId('text');
  return {
    ...baseDefaults(id, 'text', 'Text'),
    size: { width: 160, height: 24 },
    text: 'Text',
    autoSize: 'auto-height',
    fontFamily: 'Inter, system-ui, sans-serif',
    fontSize: 16,
    fontWeight: 400,
    lineHeight: 1.2,
    letterSpacing: 0,
    textAlign: 'left',
    color: '#1A1A1A',
    ...overrides,
    type: 'text',
    id,
  };
}

export function createLine(overrides: NodeOverrides<LineNode> = {}): LineNode {
  const id = overrides.id ?? createId('line');
  return {
    ...baseDefaults(id, 'line', 'Line'),
    // A fresh line points right: 100 long, exactly as thick as its stroke.
    size: { width: 100, height: DEFAULT_LINE_WIDTH },
    fills: [],
    strokes: [{ color: DEFAULT_LINE_COLOR, width: DEFAULT_LINE_WIDTH, align: 'center' }],
    // Flat ends by default — the historical look; Round/Projecting are opt-in.
    capStyle: 'butt',
    ...overrides,
    type: 'line',
    id,
  };
}

export function createPath(overrides: NodeOverrides<PathNode> = {}): PathNode {
  const id = overrides.id ?? createId('path');
  const defaultPoints: readonly PathNode['points'][number][] = [
    { x: 0, y: 0 },
    { x: 100, y: 100 },
  ];
  const defaultClosed = false;
  const raw = {
    ...baseDefaults(id, 'path', 'Vector'),
    size: { width: 100, height: 100 },
    points: defaultPoints,
    closed: defaultClosed,
    contours: [{ points: defaultPoints, closed: defaultClosed }],
    fills: [],
    strokes: [{ color: DEFAULT_LINE_COLOR, width: DEFAULT_LINE_WIDTH, align: 'center' as const }],
    ...overrides,
    type: 'path' as const,
    id,
  };
  const contours =
    overrides.contours ?? [{ points: raw.points, closed: raw.closed }];
  const first = contours[0];
  if (first === undefined) throw new RangeError('A path needs at least one contour');
  return withPathMirrors({
    ...raw,
    contours,
    points: first.points,
    closed: first.closed,
  });
}

/**
 * Creates a path from parent-local points (with optional Bézier handles) and
 * normalises them into the node's local coordinate space. The returned position
 * is the geometry bounds' origin, which keeps generic move/resize/rotate math
 * accurate for both straight and curved pen-created paths.
 */
export function createPathFromPoints(
  points: readonly PathPoint[],
  overrides: NodeOverrides<PathNode> = {},
): PathNode {
  if (points.length < 2) throw new RangeError('A path needs at least two points');
  const closed = overrides.closed ?? false;
  const hasHandles = points.some((p) => p.handleIn !== undefined || p.handleOut !== undefined);
  let minX: number;
  let minY: number;
  let width: number;
  let height: number;
  if (hasHandles) {
    const bounds = pathLocalBounds({ contours: [{ points, closed }] });
    if (bounds !== null) {
      minX = bounds.x;
      minY = bounds.y;
      width = Math.max(1, bounds.width);
      height = Math.max(1, bounds.height);
    } else {
      minX = Math.min(...points.map((point) => point.x));
      minY = Math.min(...points.map((point) => point.y));
      const maxX = Math.max(...points.map((point) => point.x));
      const maxY = Math.max(...points.map((point) => point.y));
      width = Math.max(1, maxX - minX);
      height = Math.max(1, maxY - minY);
    }
  } else {
    minX = Math.min(...points.map((point) => point.x));
    minY = Math.min(...points.map((point) => point.y));
    const maxX = Math.max(...points.map((point) => point.x));
    const maxY = Math.max(...points.map((point) => point.y));
    width = Math.max(1, maxX - minX);
    height = Math.max(1, maxY - minY);
  }
  const shift = (p: Vec2): Vec2 => ({ x: p.x - minX, y: p.y - minY });
  return createPath({
    ...overrides,
    position: overrides.position ?? { x: minX, y: minY },
    size: overrides.size ?? { width, height },
    points: points.map((point) => ({
      x: point.x - minX,
      y: point.y - minY,
      ...(point.handleIn === undefined ? {} : { handleIn: shift(point.handleIn) }),
      ...(point.handleOut === undefined ? {} : { handleOut: shift(point.handleOut) }),
    })),
  });
}

export function createImage(overrides: NodeOverrides<ImageNode> = {}): ImageNode {
  const id = overrides.id ?? createId('image');
  return {
    ...baseDefaults(id, 'image', 'Image'),
    size: { width: 320, height: 200 },
    src: '',
    fit: 'cover',
    ...overrides,
    type: 'image',
    id,
  };
}

/** Deep-ish clone of any node with a fresh or supplied id. */
export function cloneNode(node: SceneNode, overrides: NodeOverrides<Shape> = {}): SceneNode {
  const id = overrides.id ?? createId(node.type);
  const cloned = {
    ...node,
    ...overrides,
    children: [...node.children],
    position: { ...node.position },
    size: { ...node.size },
    fills: [...node.fills],
    strokes: [...node.strokes],
    ...(node.constraints === undefined ? {} : { constraints: { ...node.constraints } }),
    ...(node.type === 'frame' && node.padding !== undefined
      ? { padding: [...node.padding] as [number, number, number, number] }
      : {}),
    ...(node.type === 'path'
      ? (() => {
          const contours = node.contours.map((contour) => ({
            ...contour,
            points: contour.points.map((point) => ({
              ...point,
              ...(point.handleIn === undefined ? {} : { handleIn: { ...point.handleIn } }),
              ...(point.handleOut === undefined ? {} : { handleOut: { ...point.handleOut } }),
            })),
          }));
          const first = contours[0];
          return {
            contours,
            points: first?.points ?? [],
            closed: first?.closed ?? false,
          };
        })()
      : {}),
    type: node.type,
    id,
  } as SceneNode;
  return cloned.type === 'path' ? withPathMirrors(cloned) : cloned;
}
