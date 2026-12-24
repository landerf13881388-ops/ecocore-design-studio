import { beforeEach, describe, expect, it } from 'vitest';
import { createCamera } from '../viewport/camera';
import { createFrame, createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import { DocumentStore } from '../document/store';
import {
  collectRotateRoots,
  commonRotateHandlePosition,
  hitCommonRotateHandle,
  ROTATE_SNAP,
  rotationDelta,
} from './rotate';

let store: DocumentStore;

beforeEach(() => {
  resetIdCounter(0);
  store = new DocumentStore();
});

function seed(): void {
  const root = store.rootId;
  store.add(createFrame({ id: 'f', children: [] }), root);
  store.add(createRect({ id: 'a' }), 'f');
  store.add(createRect({ id: 'b' }), 'f');
}

describe('rotationDelta', () => {
  const pivot = { x: 0, y: 0 };
  it('measures the signed sweep from one cursor to another', () => {
    expect(rotationDelta(pivot, { x: 1, y: 0 }, { x: 0, y: 1 }, false)).toBeCloseTo(Math.PI / 2, 9);
    expect(rotationDelta(pivot, { x: 0, y: 1 }, { x: 1, y: 0 }, false)).toBeCloseTo(-Math.PI / 2, 9);
  });

  it('wraps across the branch cut instead of spinning', () => {
    const from = { x: Math.cos(Math.PI - 0.1), y: Math.sin(Math.PI - 0.1) };
    const to = { x: Math.cos(-Math.PI + 0.1), y: Math.sin(-Math.PI + 0.1) };
    expect(rotationDelta(pivot, from, to, false)).toBeCloseTo(0.2, 9);
  });

  it('snaps the sweep to 15 degrees with Shift', () => {
    const delta = rotationDelta(pivot, { x: 1, y: 0 }, { x: Math.cos(0.35), y: Math.sin(0.35) }, true);
    expect(delta / ROTATE_SNAP).toBeCloseTo(1, 9);
    const free = rotationDelta(pivot, { x: 1, y: 0 }, { x: Math.cos(0.35), y: Math.sin(0.35) }, false);
    expect(free).toBeCloseTo(0.35, 9);
  });
});

describe('collectRotateRoots', () => {
  it('keeps selectable roots and lets containers carry their children', () => {
    seed();
    // Rotation is rigid: the frame turns as one, its children ride along.
    expect(collectRotateRoots(store.nodes, ['f', 'a'])).toEqual(['f']);
    expect(collectRotateRoots(store.nodes, ['a', 'b'])).toEqual(['a', 'b']);
  });

  it('drops hidden and locked subtrees', () => {
    seed();
    store.setVisible('a', false);
    store.setLocked('b', true);
    expect(collectRotateRoots(store.nodes, ['a', 'b'])).toEqual([]);
    store.setVisible('a', true);
    expect(collectRotateRoots(store.nodes, ['a', 'b'])).toEqual(['a']);
  });

  it('skips missing ids and the parentless root', () => {
    seed();
    expect(collectRotateRoots(store.nodes, ['missing', store.rootId, 'a'])).toEqual(['a']);
  });
});

describe('common rotate grip', () => {
  const bounds = { x: 0, y: 0, width: 100, height: 50 };
  it('floats above the shared top edge by the screen gap', () => {
    const camera = createCamera({ x: 0, y: 0, zoom: 2 });
    expect(commonRotateHandlePosition(bounds, camera)).toEqual({ x: 50, y: -12 });
  });

  it('grabs within radius and ignores the frame itself', () => {
    const camera = createCamera({ x: 0, y: 0, zoom: 2 });
    expect(hitCommonRotateHandle(bounds, { x: 50, y: -12 }, camera)).toBe(true);
    expect(hitCommonRotateHandle(bounds, { x: 50, y: 25 }, camera)).toBe(false);
  });
});
