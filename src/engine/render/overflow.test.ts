import { beforeEach, describe, expect, it } from 'vitest';
import { DocumentStore } from '../document/store';
import { applyToPoint, IDENTITY, type Matrix } from '../math/matrix';
import { createFrame, createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import { worldMatrix } from '../scene/scene';
import { createCamera } from '../viewport/camera';
import { buildDrawList, OUTSIDE_ARTBOARD_OPACITY } from './drawlist';
import { paintDrawList } from './painter';
import type { DrawCommand } from './drawlist';

let store: DocumentStore;

beforeEach(() => {
  resetIdCounter(0);
  store = new DocumentStore();
});

function seed(): void {
  const root = store.rootId;
  // Artboards never clip: overflow paints as a dim ghost instead.
  store.add(
    createFrame({
      id: 'board',
      position: { x: 0, y: 0 },
      size: { width: 100, height: 100 },
      clipsContent: false,
      children: [],
    }),
    root,
  );
  store.add(createRect({ id: 'inside', position: { x: 10, y: 10 }, size: { width: 20, height: 20 } }), 'board');
  store.add(createRect({ id: 'straddle', position: { x: 90, y: 90 }, size: { width: 30, height: 30 } }), 'board');
  store.add(createRect({ id: 'outside', position: { x: 500, y: 500 }, size: { width: 20, height: 20 } }), 'board');
}

function dimmedOf(commands: readonly DrawCommand[], id: string): boolean | undefined {
  const command = commands.find((entry) => entry.nodeId === id);
  if (command === undefined) throw new Error(`no command for ${id}`);
  return 'dimmed' in command ? command.dimmed : undefined;
}

function pointInPolygon(point: { x: number; y: number }, polygon: readonly { x: number; y: number }[]): boolean {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const current = polygon[index];
    const before = polygon[previous];
    if (current === undefined || before === undefined) continue;
    const crosses =
      current.y > point.y !== before.y > point.y &&
      point.x < ((before.x - current.x) * (point.y - current.y)) / (before.y - current.y) + current.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

interface PathPaint {
  readonly alpha: number;
  readonly path: readonly { x: number; y: number }[];
}

function createPathRecorder(): {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: PathPaint[];
  readonly clips: readonly (readonly { x: number; y: number }[])[];
} {
  let matrix: Matrix = IDENTITY;
  let path: { x: number; y: number }[] = [];
  const stack: Array<{ matrix: Matrix; alpha: number }> = [];
  const fills: PathPaint[] = [];
  const clips: Array<readonly { x: number; y: number }[]> = [];
  const transformPoint = (x: number, y: number) => applyToPoint(matrix, { x, y });
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: () => stack.push({ matrix, alpha: ctx.globalAlpha }),
    restore: () => {
      const saved = stack.pop();
      if (saved !== undefined) {
        matrix = saved.matrix;
        ctx.globalAlpha = saved.alpha;
      }
    },
    transform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      matrix = { a, b, c, d, e, f };
    },
    beginPath: () => {
      path = [];
    },
    rect: (x: number, y: number, width: number, height: number) => {
      path.push(
        transformPoint(x, y),
        transformPoint(x + width, y),
        transformPoint(x + width, y + height),
        transformPoint(x, y + height),
      );
    },
    moveTo: (x: number, y: number) => path.push(transformPoint(x, y)),
    lineTo: (x: number, y: number) => path.push(transformPoint(x, y)),
    closePath: () => {},
    clip: () => clips.push([...path]),
    fill: () => fills.push({ alpha: ctx.globalAlpha, path: [...path] }),
    stroke: () => {},
    arcTo: () => {},
    arc: () => {},
    ellipse: () => {},
    clearRect: () => {},
    fillRect: () => {},
    drawImage: () => {},
    setTransform: () => {},
    fillText: () => {},
    strokeText: () => {},
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, fills, clips };
}

describe('out-of-artboard dimming', () => {
  it('uses the fixed outside opacity contract', () => {
    expect(OUTSIDE_ARTBOARD_OPACITY).toBe(0.3);
  });

  const camera = createCamera({ x: -600, y: -600, zoom: 1 });
  const viewport = { width: 2000, height: 2000 };

  it('dims fully-outside nodes and leaves the rest alone', () => {
    seed();
    const commands = buildDrawList(store.nodes, store.rootId, {
      camera,
      viewport,
      artboards: ['board'],
    });
    expect(dimmedOf(commands, 'outside')).toBe(true);
    expect(dimmedOf(commands, 'inside')).toBeUndefined();
    expect(dimmedOf(commands, 'straddle')).toBeUndefined();
    const straddle = commands.find((command) => command.nodeId === 'straddle');
    expect(straddle !== undefined && 'overflowArtboards' in straddle ? straddle.overflowArtboards : undefined).toEqual([
      { x: 0, y: 0, width: 100, height: 100 },
    ]);
    expect(dimmedOf(commands, 'board')).toBeUndefined();
  });

  it('dims nothing without artboards', () => {
    seed();
    const commands = buildDrawList(store.nodes, store.rootId, { camera, viewport });
    expect(dimmedOf(commands, 'outside')).toBeUndefined();
  });

  it('exports only artboards and emits a clip around their subtree', () => {
    seed();
    store.add(createRect({ id: 'pasteboard-item', position: { x: 200, y: 500 } }), store.rootId);
    const commands = buildDrawList(store.nodes, store.rootId, {
      camera,
      viewport,
      artboards: ['board'],
      exportArtboards: true,
      cull: false,
    });
    expect(commands.map((command) => command.nodeId)).not.toContain('pasteboard-item');
    expect(commands.map((command) => command.kind)).toContain('clip');
    expect(commands.map((command) => command.kind)).toContain('unclip');
  });

  it('dims the real rotated geometry through a nested clip, not its local AABB', () => {
    const board = store.add(
      createFrame({
        id: 'rotated-board',
        isArtboard: true,
        size: { width: 100, height: 100 },
        clipsContent: false,
      }),
      store.rootId,
    );
    const nested = store.add(
      createFrame({
        id: 'rotated-clip',
        position: { x: 90, y: 30 },
        size: { width: 80, height: 40 },
        rotation: Math.PI / 4,
        clipsContent: true,
      }),
      board.id,
    );
    const box = store.add(
      createRect({ id: 'rotated-box', position: { x: 0, y: 0 }, size: { width: 80, height: 40 } }),
      nested.id,
    );
    const commands = buildDrawList(store.nodes, store.rootId, {
      camera,
      viewport,
      artboards: [board.id],
      cull: false,
    });
    const child = commands.find((command) => command.nodeId === box.id && command.kind === 'rect');
    if (child?.kind !== 'rect') throw new Error('expected the rotated child command');
    expect(child.overflowArtboards).toHaveLength(1);
    expect(child.overflowArtboardPaths).toHaveLength(1);

    const nestedWorld = worldMatrix(store.nodes, nested.id);
    const worldRegion = child.overflowArtboardPaths?.[0]?.map((point) => applyToPoint(nestedWorld, point));
    if (worldRegion === undefined) throw new Error('expected a transformed Artboard polygon');
    const round = (value: number): number => {
      const rounded = Math.round(value * 1e6) / 1e6;
      return Object.is(rounded, -0) ? 0 : rounded;
    };
    expect(worldRegion.map((point) => ({ x: round(point.x), y: round(point.y) }))).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ]);

    const worldBox = worldMatrix(store.nodes, box.id);
    const worldCorners = [
      applyToPoint(worldBox, { x: 0, y: 0 }),
      applyToPoint(worldBox, { x: 80, y: 0 }),
      applyToPoint(worldBox, { x: 80, y: 40 }),
      applyToPoint(worldBox, { x: 0, y: 40 }),
    ];
    expect(worldCorners.some((point) => point.x > 100)).toBe(true);
    expect(worldCorners.some((point) => point.x < 100)).toBe(true);
    // (110,10) is inside the rotated rectangle's AABB but outside its actual
    // polygon. An AABB-based paint pass would incorrectly dim that point.
    expect(pointInPolygon({ x: 110, y: 10 }, worldCorners)).toBe(false);
    expect(pointInPolygon({ x: 150, y: 50 }, worldCorners)).toBe(true);

    const recorder = createPathRecorder();
    paintDrawList(recorder.ctx, [
      {
        ...child,
        matrix: worldBox,
        overflowArtboards: [{ x: 0, y: 0, width: 100, height: 100 }],
        overflowArtboardPaths: [worldRegion],
      },
    ]);
    expect(recorder.fills.map((fill) => fill.alpha)).toEqual([0.3, 1]);
    expect(pointInPolygon({ x: 110, y: 10 }, recorder.fills[0]?.path ?? [])).toBe(false);
    expect(pointInPolygon({ x: 150, y: 50 }, recorder.fills[0]?.path ?? [])).toBe(true);
    expect(recorder.clips[0]?.slice(-4).map((point) => ({ x: round(point.x), y: round(point.y) }))).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ]);
  });
});
