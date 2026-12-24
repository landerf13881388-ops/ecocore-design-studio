import type { ComponentDefinition, ComponentId, ComponentMap } from './component';
import type { VariableDefinition, VariableId, VariableMap } from './variables';
import type { NodeId } from '../scene/ids';
import type { SceneNode } from '../scene/node';
import type { NodeMap } from '../scene/scene';
import type { PrototypeFlow, PrototypeFlowMap } from '../prototype/prototype';

/**
 * A sparse set of node writes.
 *
 * `null` means "this node was deleted"; an absent key means "untouched".
 * Deltas are the single currency of mutation: they are what operations produce,
 * what the store applies, and what the history stack stores for undo/redo.
 * Because a delta is a plain serialisable object, history entries can later be
 * persisted or sent over the wire without any extra plumbing.
 */
export type NodeDelta = Readonly<Record<NodeId, SceneNode | null>>;

/** Mutable accumulator used while a transaction is open. */
export type MutableDelta = Record<NodeId, SceneNode | null>;

export function mergeInto(target: MutableDelta, source: NodeDelta, mode: 'first' | 'last'): void {
  for (const [id, value] of Object.entries(source)) {
    if (mode === 'first' && id in target) continue;
    target[id] = value;
  }
}

/** Applies `delta` to `nodes`, returning a new map (never mutates the input). */
export function applyDelta(nodes: NodeMap, delta: NodeDelta): NodeMap {
  const next: Record<NodeId, SceneNode> = { ...nodes };
  for (const [id, value] of Object.entries(delta)) {
    if (value === null) delete next[id];
    else next[id] = value;
  }
  return next;
}

export function applyWrites(
  nodes: NodeMap,
  writes: ReadonlyMap<NodeId, SceneNode | null>,
): NodeMap {
  const next: Record<NodeId, SceneNode> = { ...nodes };
  for (const [id, value] of writes) {
    if (value === null) delete next[id];
    else next[id] = value;
  }
  return next;
}

export function deltaKeys(delta: NodeDelta): NodeId[] {
  return Object.keys(delta);
}

/** Sparse before/after writes for document-level component definitions. */
export type ComponentDelta = Readonly<Record<ComponentId, ComponentDefinition | null>>;

export type MutableComponentDelta = Record<ComponentId, ComponentDefinition | null>;

export function mergeComponentsInto(
  target: MutableComponentDelta,
  source: ComponentDelta,
  mode: 'first' | 'last',
): void {
  for (const [id, value] of Object.entries(source)) {
    if (mode === 'first' && id in target) continue;
    target[id] = value;
  }
}

export function applyComponentDelta(
  components: ComponentMap,
  delta: ComponentDelta,
): ComponentMap {
  const next: Record<ComponentId, ComponentDefinition> = { ...components };
  for (const [id, value] of Object.entries(delta)) {
    if (value === null) delete next[id];
    else next[id] = value;
  }
  return next;
}

export function applyComponentWrites(
  components: ComponentMap,
  writes: ReadonlyMap<ComponentId, ComponentDefinition | null>,
): ComponentMap {
  const next: Record<ComponentId, ComponentDefinition> = { ...components };
  for (const [id, value] of writes) {
    if (value === null) delete next[id];
    else next[id] = value;
  }
  return next;
}

/** Sparse before/after writes for document-level variables/tokens. */
export type VariableDelta = Readonly<Record<VariableId, VariableDefinition | null>>;

export type MutableVariableDelta = Record<VariableId, VariableDefinition | null>;

export function mergeVariablesInto(
  target: MutableVariableDelta,
  source: VariableDelta,
  mode: 'first' | 'last',
): void {
  for (const [id, value] of Object.entries(source)) {
    if (mode === 'first' && id in target) continue;
    target[id] = value;
  }
}

export function applyVariableDelta(
  variables: VariableMap,
  delta: VariableDelta,
): VariableMap {
  const next: Record<VariableId, VariableDefinition> = { ...variables };
  for (const [id, value] of Object.entries(delta)) {
    if (value === null) delete next[id];
    else next[id] = value;
  }
  return next;
}

export function applyVariableWrites(
  variables: VariableMap,
  writes: ReadonlyMap<VariableId, VariableDefinition | null>,
): VariableMap {
  const next: Record<VariableId, VariableDefinition> = { ...variables };
  for (const [id, value] of writes) {
    if (value === null) delete next[id];
    else next[id] = value;
  }
  return next;
}

/** Sparse before/after writes for document-level prototype flows (v55). */
export type FlowDelta = Readonly<Record<string, PrototypeFlow | null>>;

export type MutableFlowDelta = Record<string, PrototypeFlow | null>;

export function mergeFlowsInto(
  target: MutableFlowDelta,
  source: FlowDelta,
  mode: 'first' | 'last',
): void {
  for (const [id, value] of Object.entries(source)) {
    if (mode === 'first' && id in target) continue;
    target[id] = value;
  }
}

export function applyFlowDelta(
  flows: PrototypeFlowMap | undefined,
  delta: FlowDelta,
): PrototypeFlowMap {
  const next: Record<string, PrototypeFlow> = { ...(flows ?? {}) };
  for (const [id, value] of Object.entries(delta)) {
    if (value === null) delete next[id];
    else next[id] = value;
  }
  return next;
}

export function applyFlowWrites(
  flows: PrototypeFlowMap | undefined,
  writes: ReadonlyMap<string, PrototypeFlow | null>,
): PrototypeFlowMap {
  const next: Record<string, PrototypeFlow> = { ...(flows ?? {}) };
  for (const [id, value] of writes) {
    if (value === null) delete next[id];
    else next[id] = value;
  }
  return next;
}
