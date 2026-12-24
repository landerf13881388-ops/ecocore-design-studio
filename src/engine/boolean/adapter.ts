import polygonClipping from 'polygon-clipping';
import { applyToPoint, invert } from '../math/matrix';
import type { NodeId } from '../scene/ids';
import type { PathNode, SceneNode } from '../scene/node';
import { createPath } from '../scene/factory';
import {
  nodeToMultiPolygon,
  multiPolygonBounds,
  multiPolygonToContours,
  transformMultiPolygon,
  type AdaptiveFlattenOptions,
  type BooleanInputNode,
  type MultiPolygon,
} from './geometry';
import { worldMatrix, type NodeMap } from '../scene/scene';

export type BooleanOperation = 'union' | 'subtract' | 'intersect' | 'exclude';

export interface BooleanRequest extends AdaptiveFlattenOptions {
  readonly nodes: NodeMap;
  readonly sourceIds: readonly NodeId[];
  readonly operation: BooleanOperation;
  /** Optional deterministic output id for callers that own id allocation. */
  readonly outputId?: NodeId;
  /** Defaults to a readable operation name. */
  readonly outputName?: string;
}

/**
 * A destructive Boolean is returned as a replacement plan. The Store layer will
 * later apply `removeIds` and add `output` in one transaction; this adapter does
 * not mutate the scene map or create a second source of truth.
 */
export interface BooleanPlan {
  readonly operation: BooleanOperation;
  readonly sourceIds: readonly NodeId[];
  readonly removeIds: readonly NodeId[];
  readonly parentId: NodeId;
  readonly output: PathNode | null;
}

function supportedBooleanNode(node: SceneNode): node is BooleanInputNode {
  return node.type === 'rect' || node.type === 'ellipse' || node.type === 'path';
}

function requireInputs(request: BooleanRequest): {
  readonly nodes: readonly BooleanInputNode[];
  readonly parentId: NodeId;
} {
  if (request.sourceIds.length < 2) {
    throw new RangeError('Boolean requires at least two source nodes');
  }
  const unique = new Set(request.sourceIds);
  if (unique.size !== request.sourceIds.length) {
    throw new Error('Boolean sourceIds must be unique');
  }
  const nodes: BooleanInputNode[] = [];
  let parentId: NodeId | undefined;
  for (const id of request.sourceIds) {
    const node = request.nodes[id];
    if (node === undefined) throw new Error(`Boolean source node not found: ${id}`);
    if (!supportedBooleanNode(node)) {
      throw new Error(`Boolean does not support node type ${node.type}`);
    }
    if (node.parent === null) throw new Error(`Boolean source ${id} must have a parent`);
    if (parentId === undefined) parentId = node.parent;
    nodes.push(node);
  }
  if (parentId === undefined) throw new Error('Boolean could not determine a target parent');
  return { nodes, parentId };
}

function sourceGeometry(
  request: BooleanRequest,
  sourceId: NodeId,
  parentToWorld: ReturnType<typeof worldMatrix>,
): MultiPolygon {
  const node = request.nodes[sourceId];
  if (node === undefined || !supportedBooleanNode(node)) {
    throw new Error(`Boolean source node not found or unsupported: ${sourceId}`);
  }
  const localGeometry = nodeToMultiPolygon(node, request);
  if (localGeometry.length === 0) {
    throw new Error(`Boolean source ${sourceId} has no closed, non-degenerate fill geometry`);
  }
  const worldToParent = invert(parentToWorld);
  if (worldToParent === null) throw new Error('Boolean parent transform is singular');
  const sourceToWorld = worldMatrix(request.nodes, sourceId);
  return transformMultiPolygon(localGeometry, (point) =>
    applyToPoint(worldToParent, applyToPoint(sourceToWorld, point)),
  );
}

function clip(
  operation: BooleanOperation,
  geometries: readonly MultiPolygon[],
): MultiPolygon {
  const first = geometries[0];
  if (first === undefined) return [];
  switch (operation) {
    case 'union':
      return polygonClipping.union(first, ...geometries.slice(1));
    case 'intersect':
      return polygonClipping.intersection(first, ...geometries.slice(1));
    case 'subtract':
      return polygonClipping.difference(first, ...geometries.slice(1));
    case 'exclude':
      return polygonClipping.xor(first, ...geometries.slice(1));
  }
}

/**
 * Runs a destructive Boolean over Rect, Ellipse and Path nodes (same or mixed
 * parents — results land in the first source's parent). Curves are adaptively
 * flattened before the only polygon-clipping call; the result is always one
 * multi-contour PathNode, including disconnected pieces and hole contours.
 */
export function runDestructiveBoolean(request: BooleanRequest): BooleanPlan {
  const { nodes, parentId } = requireInputs(request);
  const parentToWorld = worldMatrix(request.nodes, parentId);
  const geometries = request.sourceIds.map((sourceId) => sourceGeometry(request, sourceId, parentToWorld));
  const clipped = clip(request.operation, geometries);
  const bounds = multiPolygonBounds(clipped);
  const first = nodes[0];
  if (first === undefined) throw new Error('Boolean requires at least one source');

  let output: PathNode | null = null;
  if (bounds !== null) {
    const localGeometry = transformMultiPolygon(clipped, (point) => ({
      x: point.x - bounds.minX,
      y: point.y - bounds.minY,
    }));
    const contours = multiPolygonToContours(localGeometry);
    if (contours.length > 0) {
      output = createPath({
        ...(request.outputId === undefined ? {} : { id: request.outputId }),
        name: request.outputName ?? `${request.operation[0]!.toUpperCase()}${request.operation.slice(1)} result`,
        parent: parentId,
        children: [],
        position: { x: bounds.minX, y: bounds.minY },
        size: {
          width: Math.max(0, bounds.maxX - bounds.minX),
          height: Math.max(0, bounds.maxY - bounds.minY),
        },
        rotation: 0,
        visible: first.visible,
        locked: false,
        opacity: first.opacity,
        fills: first.fills,
        strokes: first.strokes,
        cornerRadius: 0,
        contours,
      });
    }
  }

  return {
    operation: request.operation,
    sourceIds: Object.freeze([...request.sourceIds]),
    removeIds: Object.freeze([...request.sourceIds]),
    parentId,
    output,
  };
}

/** Alias kept short for command/Store layers that already call this a Boolean. */
export const runBoolean = runDestructiveBoolean;

/**
 * Convenience API for callers that only need the replacement PathNode. Empty
 * intersections return null; callers that need destructive bookkeeping should
 * use `runDestructiveBoolean` and its `removeIds` field.
 */
export function booleanPath(request: BooleanRequest): PathNode | null {
  return runDestructiveBoolean(request).output;
}
