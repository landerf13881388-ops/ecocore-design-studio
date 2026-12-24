import { describe, expect, it } from 'vitest';
import { rect } from '../math/rect';
import { createFrame, createGroup, createRect } from '../scene/factory';
import type { NodeMap } from '../scene/scene';
import { marqueeSelect } from './marquee';

/**
 * art (0,0 400x400, clips)
 * ├─ a      (10,10 50x50)
 * ├─ b      (100,100 50x50)
 * ├─ g      group at (200,200)
 * │  └─ c   (10,10 40x40) → world (210,210 40x40)
 * ├─ hidden (300,10 50x50, invisible)
 * └─ locked (300,100 50x50, locked)
 */
function scene(): NodeMap {
  const root = createRect({ id: 'root', name: 'Root' });
  const art = createFrame({
    id: 'art',
    position: { x: 0, y: 0 },
    size: { width: 400, height: 400 },
    clipsContent: true,
  });
  const a = createRect({ id: 'a', position: { x: 10, y: 10 }, size: { width: 50, height: 50 } });
  const b = createRect({
    id: 'b',
    position: { x: 100, y: 100 },
    size: { width: 50, height: 50 },
  });
  const g = createGroup({ id: 'g', position: { x: 200, y: 200 } });
  const c = createRect({ id: 'c', position: { x: 10, y: 10 }, size: { width: 40, height: 40 } });
  const hidden = createRect({
    id: 'hidden',
    position: { x: 300, y: 10 },
    size: { width: 50, height: 50 },
    visible: false,
  });
  const locked = createRect({
    id: 'locked',
    position: { x: 300, y: 100 },
    size: { width: 50, height: 50 },
    locked: true,
  });
  return {
    root: { ...root, type: 'group' as const, parent: null, children: ['art'] },
    art: { ...art, parent: 'root', children: ['a', 'b', 'g', 'hidden', 'locked'] },
    a: { ...a, parent: 'art', children: [] },
    b: { ...b, parent: 'art', children: [] },
    g: { ...g, parent: 'art', children: ['c'] },
    c: { ...c, parent: 'g', children: [] },
    hidden: { ...hidden, parent: 'art', children: [] },
    locked: { ...locked, parent: 'art', children: [] },
  };
}

describe('marqueeSelect', () => {
  it('selects touched leaves but not their unenclosed artboard', () => {
    expect(marqueeSelect(scene(), 'root', rect(0, 0, 70, 70))).toEqual(['a']);
  });

  it('selects several leaves in paint order', () => {
    expect(marqueeSelect(scene(), 'root', rect(0, 0, 160, 160))).toEqual(['a', 'b']);
  });

  it('selects a fully enclosed container instead of its children', () => {
    expect(marqueeSelect(scene(), 'root', rect(-10, -10, 500, 500))).toEqual(['art']);
  });

  it('selects an enclosed group as a unit', () => {
    expect(marqueeSelect(scene(), 'root', rect(205, 205, 60, 60))).toEqual(['g']);
  });

  it('selects the touched child when the group is not enclosed', () => {
    expect(marqueeSelect(scene(), 'root', rect(205, 205, 20, 20))).toEqual(['c']);
  });

  it('counts edge touches as hits', () => {
    // a spans x 10..60; the marquee starts exactly at its right edge.
    expect(marqueeSelect(scene(), 'root', rect(60, 10, 10, 50))).toEqual(['a']);
  });

  it('skips hidden and locked subtrees like canvas clicks do', () => {
    expect(marqueeSelect(scene(), 'root', rect(290, 0, 70, 70))).toEqual([]);
    expect(marqueeSelect(scene(), 'root', rect(290, 90, 70, 70))).toEqual([]);
  });

  it('opts into locked and hidden nodes when asked', () => {
    const nodes = scene();
    expect(marqueeSelect(nodes, 'root', rect(290, 90, 70, 70), { includeLocked: true })).toEqual([
      'locked',
    ]);
    expect(marqueeSelect(nodes, 'root', rect(290, 0, 70, 70), { includeHidden: true })).toEqual([
      'hidden',
    ]);
  });

  it('selects nothing for an empty marquee over empty space', () => {
    expect(marqueeSelect(scene(), 'root', rect(70, 70, 0, 0))).toEqual([]);
    expect(marqueeSelect(scene(), 'root', rect(10, 10, -5, 10))).toEqual([]);
  });
});
