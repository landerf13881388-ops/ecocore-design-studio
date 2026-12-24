import { describe, expect, it } from 'vitest';
import { createFrame, createRect } from '../scene/factory';
import { DocumentStore } from '../document/store';
import type { PathNode } from '../scene/node';
import {
  BOOLEAN_COMMAND_IDS,
  canExecuteBoolean,
  CommandRegistry,
  registerBooleanCommands,
  type BooleanCommandContext,
} from './registry';

describe('CommandRegistry', () => {
  it('registers in order, rejects duplicate ids and gates disabled commands', () => {
    const registry = new CommandRegistry<{ value: number }>();
    registry.register({
      id: 'test.increment',
      label: 'Increment',
      isEnabled: ({ value }) => value > 0,
      execute: ({ value }) => value + 1,
    });
    registry.register({ id: 'test.read', label: 'Read', execute: ({ value }) => value });

    expect(registry.list().map((command) => command.id)).toEqual(['test.increment', 'test.read']);
    expect(registry.canExecute('test.increment', { value: 1 })).toBe(true);
    expect(registry.canExecute('test.increment', { value: 0 })).toBe(false);
    expect(registry.execute<number>('test.increment', { value: 1 })).toBe(2);
    expect(() => registry.execute('test.increment', { value: 0 })).toThrow(/disabled/);
    expect(() =>
      registry.register({ id: 'test.read', label: 'Duplicate', execute: () => null }),
    ).toThrow(/already registered/);
    expect(registry.unregister('test.read')).toBe(true);
    expect(registry.get('test.read')).toBeUndefined();
  });
});

describe('Boolean command definitions', () => {
  function context(): BooleanCommandContext {
    const store = new DocumentStore();
    store.add(createRect({ id: 'a', size: { width: 100, height: 100 } }), store.rootId);
    store.add(createRect({ id: 'b', position: { x: 50, y: 0 } }), store.rootId);
    return { store, selection: ['a', 'b'] };
  }

  it('registers stable Union/Subtract/Intersect/Exclude ids and executes through the Store', () => {
    const registry = registerBooleanCommands(new CommandRegistry<BooleanCommandContext>());
    const ctx = context();

    expect(registry.list().map((command) => command.id)).toEqual([
      BOOLEAN_COMMAND_IDS.union,
      BOOLEAN_COMMAND_IDS.subtract,
      BOOLEAN_COMMAND_IDS.intersect,
      BOOLEAN_COMMAND_IDS.exclude,
    ]);
    expect(canExecuteBoolean(ctx)).toBe(true);
    expect(registry.canExecute(BOOLEAN_COMMAND_IDS.union, ctx)).toBe(true);
    expect(registry.canExecute(BOOLEAN_COMMAND_IDS.exclude, ctx)).toBe(true);
    const output = registry.execute<PathNode | null>(BOOLEAN_COMMAND_IDS.union, ctx);
    expect(output?.type).toBe('path');
    expect(ctx.store.getNode('a')).toBeUndefined();
    expect(ctx.store.getNode('b')).toBeUndefined();
  });

  it('enables cross-parent Booleans while disabling unsupported or protected nodes', () => {
    const mixed = context();
    mixed.store.add(createFrame({ id: 'frame' }), mixed.store.rootId);
    mixed.store.add(createRect({ id: 'nested' }), 'frame');
    expect(canExecuteBoolean({ ...mixed, selection: ['a', 'nested'] })).toBe(true);
    expect(canExecuteBoolean({ ...mixed, selection: ['a', 'missing'] })).toBe(false);
    expect(canExecuteBoolean({ ...mixed, selection: ['a'] })).toBe(false);

    mixed.store.setLocked('b', true);
    expect(canExecuteBoolean({ ...mixed, selection: ['a', 'b'] })).toBe(false);
  });
});
