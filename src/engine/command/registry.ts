import type { NodeId } from '../scene/ids';
import type { PathNode, SceneNode } from '../scene/node';
import type { DocumentStore, StoreBooleanOptions } from '../document/store';
import type { BooleanOperation } from '../boolean/adapter';

export type CommandId = string;

export interface CommandDefinition<TContext extends object = object, TResult = unknown> {
  readonly id: CommandId;
  readonly label: string;
  readonly shortcut?: string;
  readonly isEnabled?: (context: TContext) => boolean;
  readonly execute: (context: TContext) => TResult;
}

/**
 * Small dependency-free command registry. UI surfaces query this registry and
 * invoke ids; they do not own Boolean semantics or mutate the Store directly.
 */
export class CommandRegistry<TContext extends object = object> {
  private readonly definitions = new Map<CommandId, CommandDefinition<TContext>>();

  register<TResult>(definition: CommandDefinition<TContext, TResult>): this {
    if (definition.id.trim().length === 0) throw new Error('Command id must not be empty');
    if (definition.label.trim().length === 0) throw new Error(`Command ${definition.id} needs a label`);
    if (this.definitions.has(definition.id)) {
      throw new Error(`Command already registered: ${definition.id}`);
    }
    this.definitions.set(definition.id, definition as CommandDefinition<TContext>);
    return this;
  }

  unregister(id: CommandId): boolean {
    return this.definitions.delete(id);
  }

  get(id: CommandId): CommandDefinition<TContext> | undefined {
    return this.definitions.get(id);
  }

  list(): readonly CommandDefinition<TContext>[] {
    return Object.freeze([...this.definitions.values()]);
  }

  canExecute(id: CommandId, context: TContext): boolean {
    const definition = this.definitions.get(id);
    return definition !== undefined && (definition.isEnabled?.(context) ?? true);
  }

  execute<TResult = unknown>(id: CommandId, context: TContext): TResult {
    const definition = this.definitions.get(id);
    if (definition === undefined) throw new Error(`Unknown command: ${id}`);
    if (definition.isEnabled !== undefined && !definition.isEnabled(context)) {
      throw new Error(`Command is disabled: ${id}`);
    }
    return definition.execute(context) as TResult;
  }
}

export interface BooleanCommandContext {
  readonly store: DocumentStore;
  readonly selection: readonly NodeId[];
  readonly boolean?: StoreBooleanOptions;
}

export const BOOLEAN_COMMAND_IDS = Object.freeze({
  union: 'boolean.union',
  subtract: 'boolean.subtract',
  intersect: 'boolean.intersect',
  exclude: 'boolean.exclude',
} as const);

export type BooleanCommandId = (typeof BOOLEAN_COMMAND_IDS)[keyof typeof BOOLEAN_COMMAND_IDS];

function booleanNode(node: SceneNode | undefined): node is Extract<SceneNode, { type: 'rect' | 'ellipse' | 'path' }> {
  return node?.type === 'rect' || node?.type === 'ellipse' || node?.type === 'path';
}

/** Cheap, side-effect-free enablement check used for toolbar/menu state. */
export function canExecuteBoolean(context: BooleanCommandContext): boolean {
  if (context.selection.length < 2 || new Set(context.selection).size !== context.selection.length) return false;
  for (const id of context.selection) {
    const node = context.store.getNode(id);
    if (!booleanNode(node) || node.parent === null || node.locked) return false;
    if (node.instanceId !== undefined || node.instanceOf !== undefined || node.instanceSourceId !== undefined) {
      return false;
    }
    if (context.store.getComponentForRoot(id) !== undefined) return false;
  }
  return true;
}

function booleanCommand(
  id: BooleanCommandId,
  label: string,
  operation: BooleanOperation,
): CommandDefinition<BooleanCommandContext, PathNode | null> {
  return {
    id,
    label,
    isEnabled: canExecuteBoolean,
    execute: (context) =>
      context.store.applyBoolean(context.selection, operation, context.boolean ?? {}),
  };
}

/** Registers the stable Boolean commands consumed by the later UI slice. */
export function registerBooleanCommands(
  registry: CommandRegistry<BooleanCommandContext>,
): CommandRegistry<BooleanCommandContext> {
  return registry
    .register(booleanCommand(BOOLEAN_COMMAND_IDS.union, 'Union selection', 'union'))
    .register(booleanCommand(BOOLEAN_COMMAND_IDS.subtract, 'Subtract selection', 'subtract'))
    .register(booleanCommand(BOOLEAN_COMMAND_IDS.intersect, 'Intersect selection', 'intersect'))
    .register(booleanCommand(BOOLEAN_COMMAND_IDS.exclude, 'Exclude selection', 'exclude'));
}
