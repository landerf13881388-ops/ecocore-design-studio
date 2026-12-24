import type { VariableId } from '../scene/ids';
export type { VariableId } from '../scene/ids';

/** The primitive value kinds supported by Studio variables and design tokens. */
export type VariableType = 'color' | 'number' | 'string' | 'boolean';

export type VariablePrimitive = string | number | boolean;

interface VariableBase {
  readonly id: VariableId;
  readonly name: string;
  readonly aliasOf?: VariableId;
  readonly description?: string;
}

/** A persistent, typed design variable. `aliasOf` makes a token alias another token. */
export type VariableDefinition =
  | (VariableBase & { readonly type: 'color'; readonly value: string })
  | (VariableBase & { readonly type: 'number'; readonly value: number })
  | (VariableBase & { readonly type: 'string'; readonly value: string })
  | (VariableBase & { readonly type: 'boolean'; readonly value: boolean });

/** Design tokens use the same persistent representation as variables. */
export type TokenDefinition = VariableDefinition;

export type VariableMap = Readonly<Record<VariableId, VariableDefinition>>;
export type TokenMap = VariableMap;

export interface CreateVariableInput {
  readonly name: string;
  readonly type: VariableType;
  readonly value: VariablePrimitive;
  readonly aliasOf?: VariableId;
  readonly description?: string;
}

export interface VariablePatch {
  readonly name?: string;
  readonly type?: VariableType;
  readonly value?: VariablePrimitive;
  readonly aliasOf?: VariableId;
  readonly description?: string;
}

/** Properties that may be bound to a variable without changing the node shape. */
export type VariableBindingKey =
  | 'fill.color'
  | 'fill.opacity'
  | 'stroke.color'
  | 'stroke.width'
  | 'text.color'
  | 'opacity'
  | 'cornerRadius'
  | 'itemSpacing'
  | 'counterAxisSpacing'
  | 'paddingTop'
  | 'paddingRight'
  | 'paddingBottom'
  | 'paddingLeft';

export const VARIABLE_BINDING_KEYS: readonly VariableBindingKey[] = [
  'fill.color',
  'fill.opacity',
  'stroke.color',
  'stroke.width',
  'text.color',
  'opacity',
  'cornerRadius',
  'itemSpacing',
  'counterAxisSpacing',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
];

const VARIABLE_BINDING_TYPES: Readonly<Record<VariableBindingKey, VariableType>> = {
  'fill.color': 'color',
  'fill.opacity': 'number',
  'stroke.color': 'color',
  'stroke.width': 'number',
  'text.color': 'color',
  opacity: 'number',
  cornerRadius: 'number',
  itemSpacing: 'number',
  counterAxisSpacing: 'number',
  paddingTop: 'number',
  paddingRight: 'number',
  paddingBottom: 'number',
  paddingLeft: 'number',
};

export function isVariableType(value: unknown): value is VariableType {
  return value === 'color' || value === 'number' || value === 'string' || value === 'boolean';
}

export function isVariableBindingKey(value: unknown): value is VariableBindingKey {
  return typeof value === 'string' && VARIABLE_BINDING_KEYS.includes(value as VariableBindingKey);
}

export function variableTypeForBinding(key: VariableBindingKey): VariableType {
  return VARIABLE_BINDING_TYPES[key];
}

export function isVariablePrimitive(value: unknown, type: VariableType): value is VariablePrimitive {
  switch (type) {
    case 'color':
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
  }
}

export function assertVariableValue(
  value: unknown,
  type: VariableType,
  path = 'variable.value',
): asserts value is VariablePrimitive {
  if (!isVariablePrimitive(value, type)) {
    throw new TypeError(`${path} must be a valid ${type} value`);
  }
}

/** Resolves a variable and its aliases without mutating the variable table. */
export function resolveVariable(
  variables: VariableMap,
  id: VariableId,
): VariableDefinition | undefined {
  const seen = new Set<VariableId>();
  let current = variables[id];
  while (current !== undefined && current.aliasOf !== undefined) {
    if (seen.has(current.id)) return undefined;
    seen.add(current.id);
    current = variables[current.aliasOf];
  }
  return current;
}

export function resolveVariableValue(
  variables: VariableMap,
  id: VariableId,
): VariablePrimitive | undefined {
  return resolveVariable(variables, id)?.value;
}

export function resolveBindingValue(
  variables: VariableMap,
  bindings: Readonly<Partial<Record<string, VariableId>>> | undefined,
  key: VariableBindingKey,
): VariablePrimitive | undefined {
  const variableId = bindings?.[key];
  return variableId === undefined ? undefined : resolveVariableValue(variables, variableId);
}

export function resolveColorBinding(
  variables: VariableMap,
  bindings: Readonly<Partial<Record<string, VariableId>>> | undefined,
  key: 'fill.color' | 'stroke.color' | 'text.color',
  fallback: string,
): string {
  const value = resolveBindingValue(variables, bindings, key);
  return typeof value === 'string' ? value : fallback;
}

export function resolveNumberBinding(
  variables: VariableMap,
  bindings: Readonly<Partial<Record<string, VariableId>>> | undefined,
  key: Exclude<VariableBindingKey, 'fill.color' | 'stroke.color' | 'text.color'>,
  fallback: number,
): number {
  const value = resolveBindingValue(variables, bindings, key);
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** True when a variable definition uses another variable as an alias. */
export function variableAliasIds(variable: VariableDefinition): readonly VariableId[] {
  return variable.aliasOf === undefined ? [] : [variable.aliasOf];
}
