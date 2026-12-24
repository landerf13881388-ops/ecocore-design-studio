import { beforeEach, describe, expect, it } from 'vitest';
import { DocumentStore } from '../document/store';
import {
  createEllipse,
  createFrame,
  createGroup,
  createLine,
  createRect,
} from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import { hitTest, hitTestAll } from './hit';

let store: DocumentStore;

beforeEach(() => {
  resetIdCounter(0);
  store = new DocumentStore();
});

const nodes = () => store.nodes;
const root = () => store.rootId;

describe('hitTest', () => {
  it('returns null over empty canvas', () => {
    expect(hitTest(nodes(), root(), { x: 10, y: 10 })).toBeNull();
  });

  it('prefers the topmost of overlapping siblings', () => {
    store.add(createRect({ id: 'bottom', position: { x: 0, y: 0 } }), root());
    store.add(createRect({ id: 'top', position: { x: 50, y: 50 } }), root());
    expect(hitTest(nodes(), root(), { x: 75, y: 75 })).toBe('top');
    expect(hitTest(nodes(), root(), { x: 25, y: 25 })).toBe('bottom');
  });

  it('prefers children over their parents', () => {
    store.add(createFrame({ id: 'f', size: { width: 400, height: 400 } }), root());
    store.add(createRect({ id: 'child', position: { x: 10, y: 10 } }), 'f');
    expect(hitTest(nodes(), root(), { x: 20, y: 20 })).toBe('child');
    expect(hitTest(nodes(), root(), { x: 300, y: 300 })).toBe('f');
  });

  it('lets clicks pass through groups to whatever is below', () => {
    store.add(createRect({ id: 'below', position: { x: 0, y: 0 } }), root());
    const group = createGroup({ id: 'g' });
    store.add(group, root());
    store.add(createRect({ id: 'child', position: { x: 200, y: 200 } }), 'g');
    // Inside the backdrop rect but on no child: the group itself is not hittable.
    expect(hitTest(nodes(), root(), { x: 10, y: 10 })).toBe('below');
    expect(hitTest(nodes(), root(), { x: 210, y: 210 })).toBe('child');
  });

  it('honours rotation instead of testing the axis-aligned box', () => {
    store.add(
      createRect({
        id: 'spun',
        position: { x: 100, y: 100 },
        size: { width: 100, height: 100 },
        rotation: Math.PI / 4,
      }),
      root(),
    );
    // Centre is always inside. (120,120) sits inside the diamond; (105,105) is
    // inside the unrotated square yet outside the diamond; (85,85) is inside
    // the axis-aligned bounds but outside both.
    expect(hitTest(nodes(), root(), { x: 150, y: 150 })).toBe('spun');
    expect(hitTest(nodes(), root(), { x: 120, y: 120 })).toBe('spun');
    expect(hitTest(nodes(), root(), { x: 105, y: 105 })).toBeNull();
    expect(hitTest(nodes(), root(), { x: 85, y: 85 })).toBeNull();
  });

  it('tests rounded rectangle corners against the painted arc', () => {
    store.add(
      createRect({ id: 'rounded', size: { width: 100, height: 100 }, cornerRadius: 30 }),
      root(),
    );
    expect(hitTest(nodes(), root(), { x: 20, y: 20 })).toBe('rounded');
    expect(hitTest(nodes(), root(), { x: 2, y: 2 })).toBeNull();
  });

  it('applies a frame radius to child clipping during hit-test', () => {
    store.add(
      createFrame({
        id: 'clip',
        size: { width: 100, height: 100 },
        cornerRadius: 30,
        clipsContent: true,
      }),
      root(),
    );
    store.add(createRect({ id: 'child', size: { width: 100, height: 100 } }), 'clip');
    expect(hitTest(nodes(), root(), { x: 20, y: 20 })).toBe('child');
    expect(hitTest(nodes(), root(), { x: 2, y: 2 })).toBeNull();
  });

  it('tests ellipses by the ellipse equation, not the bounding box', () => {
    store.add(createEllipse({ id: 'o', position: { x: 0, y: 0 }, size: { width: 100, height: 50 } }), root());
    expect(hitTest(nodes(), root(), { x: 50, y: 25 })).toBe('o');
    expect(hitTest(nodes(), root(), { x: 2, y: 2 })).toBeNull();
  });

  it('skips hidden nodes and locked nodes with their subtrees', () => {
    store.add(createRect({ id: 'back', position: { x: 0, y: 0 } }), root());
    store.add(createRect({ id: 'hidden', position: { x: 0, y: 0 }, visible: false }), root());
    expect(hitTest(nodes(), root(), { x: 10, y: 10 })).toBe('back');

    store.add(createRect({ id: 'locked', position: { x: 0, y: 0 }, locked: true }), root());
    expect(hitTest(nodes(), root(), { x: 10, y: 10 })).toBe('back');
    expect(hitTest(nodes(), root(), { x: 10, y: 10 }, { includeLocked: true })).toBe('locked');
  });

  it('treats children of a locked frame as locked', () => {
    store.add(createFrame({ id: 'f', locked: true, size: { width: 400, height: 400 } }), root());
    store.add(createRect({ id: 'child', position: { x: 10, y: 10 } }), 'f');
    expect(hitTest(nodes(), root(), { x: 20, y: 20 })).toBeNull();
    expect(hitTest(nodes(), root(), { x: 20, y: 20 }, { includeLocked: true })).toBe('child');
  });

  it('rejects children clipped away by their frame', () => {
    store.add(
      createFrame({ id: 'clip', size: { width: 200, height: 200 }, clipsContent: true }),
      root(),
    );
    store.add(createRect({ id: 'inside', position: { x: 10, y: 10 } }), 'clip');
    store.add(createRect({ id: 'outside', position: { x: 250, y: 250 } }), 'clip');
    expect(hitTest(nodes(), root(), { x: 20, y: 20 })).toBe('inside');
    expect(hitTest(nodes(), root(), { x: 260, y: 260 })).toBeNull();

    store.add(
      createFrame({ id: 'noclip', position: { x: 500, y: 0 }, size: { width: 200, height: 200 }, clipsContent: false }),
      root(),
    );
    store.add(createRect({ id: 'escapee', position: { x: 250, y: 250 } }), 'noclip');
    expect(hitTest(nodes(), root(), { x: 760, y: 260 })).toBe('escapee');
  });

  it('lists every node under the point, topmost first', () => {
    store.add(createRect({ id: 'a', position: { x: 0, y: 0 } }), root());
    store.add(createRect({ id: 'b', position: { x: 0, y: 0 } }), root());
    expect(hitTestAll(nodes(), root(), { x: 10, y: 10 })).toEqual(['b', 'a']);
  });
});

describe('line picking', () => {
  // The same diagonal as ever — (100,100) → (260,180), stroke 2 — now written
  // as the thin rotated frame a line actually is: length long, one stroke
  // thick, turned to the segment's angle.
  const diagonal = () => {
    const dx = 160;
    const dy = 80;
    const length = Math.hypot(dx, dy);
    store.add(
      createLine({
        id: 'diag',
        position: { x: 180 - length / 2, y: 140 - 1 },
        size: { width: length, height: 2 },
        rotation: Math.atan2(dy, dx),
      }),
      root(),
    );
  };

  it('hits on the segment', () => {
    diagonal();
    expect(hitTest(nodes(), root(), { x: 180, y: 140 })).toBe('diag');
  });

  it('misses the empty triangle of the box', () => {
    diagonal();
    expect(hitTest(nodes(), root(), { x: 120, y: 170 })).toBeNull();
  });

  it('hits within half the stroke', () => {
    diagonal();
    expect(hitTest(nodes(), root(), { x: 180, y: 141 })).toBe('diag');
    expect(hitTest(nodes(), root(), { x: 180, y: 142 })).toBeNull();
  });

  it('extends the grab with tolerance', () => {
    diagonal();
    expect(hitTest(nodes(), root(), { x: 180, y: 145 }, { tolerance: 6 })).toBe('diag');
    expect(hitTest(nodes(), root(), { x: 180, y: 145 })).toBeNull();
  });
});
