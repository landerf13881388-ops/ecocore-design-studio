import type { ComponentId, ComponentMap } from './component';
import { descendantsOf, type NodeMap } from '../scene/scene';
import type { NodeId } from '../scene/ids';
import type { SceneNode } from '../scene/node';

export type StructuralConflictPolicy = 'cancel' | 'remove-source-match' | 'keep-local';

export interface StructuralSyncConflict {
  readonly type: 'local-structural-override' | 'removed-overridden-node';
  readonly instanceNodeId?: NodeId;
  readonly sourceId?: NodeId;
  readonly overrideKeys: readonly string[];
}

export interface InstanceStructureSyncResult {
  readonly applied: boolean;
  readonly policy: StructuralConflictPolicy;
  readonly conflicts: readonly StructuralSyncConflict[];
  readonly discardedOverrideKeys: readonly string[];
  readonly before: InstanceStructureStatus | undefined;
  readonly after: InstanceStructureStatus | undefined;
}

export type InstanceStructureReason =
  | 'source-changed'
  | 'missing-clone'
  | 'orphan-clone'
  | 'duplicate-source-mapping'
  | 'parent-mismatch'
  | 'order-mismatch'
  | 'missing-source'
  | 'missing-component'
  | 'local-structural-override';

export interface InstanceStructureIssue {
  readonly reason: InstanceStructureReason;
  readonly sourceId?: NodeId;
  readonly instanceNodeId?: NodeId;
}

export interface InstanceStructureStatus {
  readonly status: 'in-sync' | 'out-of-sync';
  readonly instanceId: string;
  readonly rootId: NodeId;
  readonly componentId?: ComponentId;
  readonly sourceVersion?: number;
  readonly instanceStructureVersion?: number;
  readonly reasons: readonly InstanceStructureReason[];
  readonly issues: readonly InstanceStructureIssue[];
}

function pushIssue(
  issues: InstanceStructureIssue[],
  reason: InstanceStructureReason,
  sourceId?: NodeId,
  instanceNodeId?: NodeId,
): void {
  issues.push({
    reason,
    ...(sourceId === undefined ? {} : { sourceId }),
    ...(instanceNodeId === undefined ? {} : { instanceNodeId }),
  });
}

function statusFor(
  root: SceneNode,
  issues: readonly InstanceStructureIssue[],
  componentId?: ComponentId,
  sourceVersion?: number,
): InstanceStructureStatus {
  const reasons = [...new Set(issues.map((issue) => issue.reason))];
  return Object.freeze({
    status: reasons.length === 0 ? 'in-sync' : 'out-of-sync',
    instanceId: root.instanceId as string,
    rootId: root.id,
    ...(componentId === undefined ? {} : { componentId }),
    ...(sourceVersion === undefined ? {} : { sourceVersion }),
    ...(root.instanceStructureVersion === undefined
      ? {}
      : { instanceStructureVersion: root.instanceStructureVersion }),
    reasons: Object.freeze(reasons),
    issues: Object.freeze([...issues]),
  });
}

/**
 * Pure topology comparator for one instance root. Properties are deliberately
 * ignored: this function only compares source mappings, parent mappings and
 * ordered children. It returns a fresh immutable status for a document
 * snapshot; the store owns any memoization around it.
 */
export function compareInstanceStructure(
  nodes: NodeMap,
  components: ComponentMap,
  instanceRootId: NodeId,
): InstanceStructureStatus | undefined {
  const root = nodes[instanceRootId];
  if (root?.instanceId === undefined || root.instanceOf === undefined) return undefined;

  const issues: InstanceStructureIssue[] = [];
  const componentId = root.instanceOf;
  const component = components[componentId];
  if (component === undefined) {
    pushIssue(issues, 'missing-component', undefined, root.id);
    return statusFor(root, issues, componentId);
  }

  const sourceRoot = nodes[component.rootId];
  if (sourceRoot === undefined) {
    pushIssue(issues, 'missing-source', component.rootId, root.id);
    return statusFor(root, issues, componentId, component.structureVersion);
  }

  if (root.instanceStructureVersion !== component.structureVersion) {
    pushIssue(issues, 'source-changed', component.rootId, root.id);
  }
  if (root.instanceStructuralOverride === true) {
    pushIssue(issues, 'local-structural-override', undefined, root.id);
  }

  const sourceIds = descendantsOf(nodes, component.rootId, true);
  const sourceSet = new Set(sourceIds);
  const members = Object.values(nodes).filter((node) => node.instanceId === root.instanceId);
  const mapping = new Map<NodeId, SceneNode>();
  for (const member of members) {
    const sourceId = member.instanceSourceId;
    if (sourceId === undefined) {
      pushIssue(issues, 'local-structural-override', undefined, member.id);
      continue;
    }
    if (!sourceSet.has(sourceId)) {
      pushIssue(issues, 'orphan-clone', sourceId, member.id);
    }
    if (mapping.has(sourceId)) {
      pushIssue(issues, 'duplicate-source-mapping', sourceId, member.id);
    } else {
      mapping.set(sourceId, member);
    }
  }

  for (const sourceId of sourceIds) {
    const source = nodes[sourceId];
    const clone = mapping.get(sourceId);
    if (source === undefined) {
      pushIssue(issues, 'missing-source', sourceId);
      continue;
    }
    if (clone === undefined) {
      pushIssue(issues, 'missing-clone', sourceId);
      continue;
    }

    // The instance root is free to be placed under any document parent.
    if (sourceId !== component.rootId) {
      const sourceParent = source.parent === null ? undefined : mapping.get(source.parent);
      if (sourceParent === undefined || clone.parent !== sourceParent.id) {
        pushIssue(issues, 'parent-mismatch', sourceId, clone.id);
      }
    }

    const expectedChildren = source.children;
    const actualChildren = clone.children.map((childId) => {
      const child = nodes[childId];
      if (
        child === undefined ||
        child.instanceId !== root.instanceId ||
        child.instanceSourceId === undefined
      ) {
        pushIssue(issues, 'local-structural-override', undefined, childId);
        return null;
      }
      return child.instanceSourceId;
    });
    if (
      actualChildren.length !== expectedChildren.length ||
      actualChildren.some((childId, index) => childId !== expectedChildren[index])
    ) {
      pushIssue(issues, 'order-mismatch', sourceId, clone.id);
    }
  }

  return statusFor(root, issues, componentId, component.structureVersion);
}
