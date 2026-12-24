import type { ComponentId, NodeId } from '../scene/ids';

export type { ComponentId } from '../scene/ids';

/**
 * The source-side metadata for one component. The source remains an ordinary
 * scene node in `nodes`; this record gives it a stable reusable identity without
 * introducing a renderer-specific node type.
 */
export interface ComponentDefinition {
  readonly id: ComponentId;
  readonly name: string;
  readonly rootId: NodeId;
  /** Monotonic topology revision; property edits do not change it. */
  readonly structureVersion: number;
}

/** Plain serialisable component table stored beside the scene graph. */
export type ComponentMap = Readonly<Record<ComponentId, ComponentDefinition>>;

export function componentForRoot(
  components: ComponentMap,
  rootId: NodeId,
): ComponentDefinition | undefined {
  return Object.values(components).find((component) => component.rootId === rootId);
}

export function componentById(
  components: ComponentMap,
  id: ComponentId,
): ComponentDefinition | undefined {
  return components[id];
}

export function componentList(components: ComponentMap): ComponentDefinition[] {
  return Object.values(components).sort((left, right) =>
    left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
  );
}
