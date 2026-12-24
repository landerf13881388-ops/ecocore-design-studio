import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TOOLBAR_DOCK,
  TOOLBAR_DOCK_STORAGE_KEY,
  getToolbarOrientationForDock,
  isVerticalToolbarDock,
  readToolbarDock,
  resolveNearestToolbarDock,
  writeToolbarDock,
} from './toolbar-dock';

describe('toolbar-dock helpers', () => {
  it('validates and persists dock edges safely', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, val: string) => {
        map.set(key, val);
      },
    };

    expect(readToolbarDock(storage)).toBe(DEFAULT_TOOLBAR_DOCK);
    writeToolbarDock('right', storage);
    expect(map.get(TOOLBAR_DOCK_STORAGE_KEY)).toBe('right');
    expect(readToolbarDock(storage)).toBe('right');

    writeToolbarDock('bottom', storage);
    expect(readToolbarDock(storage)).toBe('bottom');

    map.set(TOOLBAR_DOCK_STORAGE_KEY, 'floating-invalid');
    expect(readToolbarDock(storage)).toBe('top');

    // Throwing storage must degrade gracefully.
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(readToolbarDock(broken)).toBe('top');
    expect(() => writeToolbarDock('left', broken)).not.toThrow();
  });

  it('maps left/right to vertical orientation and top/bottom to horizontal', () => {
    expect(isVerticalToolbarDock('top')).toBe(false);
    expect(isVerticalToolbarDock('bottom')).toBe(false);
    expect(isVerticalToolbarDock('left')).toBe(true);
    expect(isVerticalToolbarDock('right')).toBe(true);

    expect(getToolbarOrientationForDock('top')).toBe('horizontal');
    expect(getToolbarOrientationForDock('bottom')).toBe('horizontal');
    expect(getToolbarOrientationForDock('left')).toBe('vertical');
    expect(getToolbarOrientationForDock('right')).toBe('vertical');
  });

  it('snaps pointer coordinates to the nearest of the 4 stage edges', () => {
    const stage = { left: 200, top: 44, width: 1000, height: 800 };

    expect(resolveNearestToolbarDock(700, 70, stage)).toBe('top');
    expect(resolveNearestToolbarDock(700, 820, stage)).toBe('bottom');
    expect(resolveNearestToolbarDock(240, 444, stage)).toBe('left');
    expect(resolveNearestToolbarDock(1160, 444, stage)).toBe('right');

    // Outside stage bounds still clamps cleanly to the closest edge.
    expect(resolveNearestToolbarDock(50, 444, stage)).toBe('left');
    expect(resolveNearestToolbarDock(1500, 444, stage)).toBe('right');
    expect(resolveNearestToolbarDock(700, -100, stage)).toBe('top');
    expect(resolveNearestToolbarDock(700, 1200, stage)).toBe('bottom');
  });
});
