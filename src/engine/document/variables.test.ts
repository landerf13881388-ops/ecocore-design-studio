import { describe, expect, it } from 'vitest';
import { createFrame, createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import { createCamera } from '../viewport/camera';
import { buildDrawList } from '../render/drawlist';
import { resolveVariableValue } from './variables';
import { DocumentStore } from './store';

const VIEWPORT = { width: 800, height: 600 };

beforeEach(() => {
  resetIdCounter(0);
});

describe('design variables and tokens', () => {
  it('resolves a bound fill through the pure draw-list path', () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'card' }), store.rootId);
    const primary = store.createVariable({
      name: 'Brand / Primary',
      type: 'color',
      value: '#FF0000',
    });

    store.bindVariable(rect.id, 'fill.color', primary.id);
    const first = buildDrawList(store.nodes, store.rootId, {
      camera: createCamera(),
      viewport: VIEWPORT,
      cull: false,
      variables: store.variables,
    }).find((command) => command.nodeId === rect.id && command.kind === 'rect');
    expect(first?.kind === 'rect' && first.fill?.type === 'solid' ? first.fill.color : undefined).toBe('#FF0000');

    store.updateVariable(primary.id, { value: '#00FF00' });
    const unbound = store.require(rect.id).fills[0];
    expect(unbound?.type === 'solid' && unbound.color).toBe('#D9D9D9');
    const second = buildDrawList(store.nodes, store.rootId, {
      camera: createCamera(),
      viewport: VIEWPORT,
      cull: false,
      variables: store.variables,
    }).find((command) => command.nodeId === rect.id && command.kind === 'rect');
    expect(second?.kind === 'rect' && second.fill?.type === 'solid' ? second.fill.color : undefined).toBe('#00FF00');

    expect(store.undoLabel).toBe('Update variable');
    expect(store.undo()).toBe(true);
    expect(resolveVariableValue(store.variables, primary.id)).toBe('#FF0000');
    expect(store.redo()).toBe(true);
    expect(resolveVariableValue(store.variables, primary.id)).toBe('#00FF00');
  });

  it('supports typed aliases and rejects alias cycles', () => {
    const store = new DocumentStore();
    const base = store.createVariable({ name: 'Base color', type: 'color', value: '#112233' });
    const alias = store.createVariable({
      name: 'Surface color',
      type: 'color',
      value: '#000000',
      aliasOf: base.id,
    });

    expect(resolveVariableValue(store.variables, alias.id)).toBe('#112233');
    expect(() => store.updateVariable(base.id, { aliasOf: alias.id })).toThrow(/cycle/);
    expect(() =>
      store.createVariable({ name: 'Bad alias', type: 'number', value: 1, aliasOf: base.id }),
    ).toThrow(/incompatible/);
    expect(() => store.updateVariable(base.id, { type: 'number', value: 1 })).toThrow(/aliases reference/);
  });

  it('propagates source bindings to instances until the instance binds locally', () => {
    const store = new DocumentStore();
    const source = store.add(createRect({ id: 'source' }), store.rootId);
    const definition = store.createComponent(source.id);
    store.add(createFrame({ id: 'instance-board', isArtboard: true }), store.rootId);
    const instanceId = store.createInstance(definition.id, 'instance-board');
    const instance = store.require(instanceId);
    const variable = store.createVariable({ name: 'Accent', type: 'color', value: '#AA0000' });

    store.bindVariable(source.id, 'fill.color', variable.id);
    expect(store.require(instanceId).variableBindings?.['fill.color']).toBe(variable.id);

    const local = store.createVariable({ name: 'Local accent', type: 'color', value: '#00AA00' });
    store.bindVariable(instanceId, 'fill.color', local.id);
    store.updateVariable(variable.id, { value: '#0000AA' });

    expect(store.require(source.id).variableBindings?.['fill.color']).toBe(variable.id);
    expect(store.require(instance.id).variableBindings?.['fill.color']).toBe(local.id);
    expect(store.getInstanceOverrideCount(instanceId)).toBe(1);

    store.resetInstanceOverrides(instanceId);
    expect(store.require(instanceId).variableBindings?.['fill.color']).toBe(variable.id);
  });

  it('keeps variable history atomic and does not mutate snapshots', () => {
    const store = new DocumentStore({ freezeSnapshots: true });
    const before = store.document;
    const variable = store.createVariable({ name: 'Spacing', type: 'number', value: 8 });
    const after = store.document;

    expect(before.variables).toEqual({});
    expect(after.variables[variable.id]?.value).toBe(8);
    expect(Object.isFrozen(after)).toBe(true);
    expect(store.getHistory().depth).toBe(1);
    expect(store.undo()).toBe(true);
    expect(store.variables[variable.id]).toBeUndefined();
    expect(store.redo()).toBe(true);
    expect(store.variables[variable.id]?.value).toBe(8);
  });

  it('rejects incompatible bindings and protects referenced variables from deletion', () => {
    const store = new DocumentStore();
    const rect = store.add(createRect({ id: 'card' }), store.rootId);
    const number = store.createVariable({ name: 'Size', type: 'number', value: 12 });

    expect(() => store.bindVariable(rect.id, 'fill.color', number.id)).toThrow(/cannot bind/);
    store.bindVariable(rect.id, 'stroke.width', number.id);
    expect(() => store.removeVariable(number.id)).toThrow(/still referenced/);
    store.unbindVariable(rect.id, 'stroke.width');
    expect(store.removeVariable(number.id)).toBe(true);
  });
});
