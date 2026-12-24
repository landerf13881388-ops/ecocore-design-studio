import { beforeEach, describe, expect, it } from 'vitest';
import { applyToPoint, matrixEquals, multiply } from '../math/matrix';
import { createEllipse, createFrame, createImage, createRect,
  createLine, createText } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import { worldMatrix } from '../scene/scene';
import type { NodeMap } from '../scene/scene';
import { createCamera } from '../viewport/camera';
import { buildDrawList } from './drawlist';
import type { DrawCommand } from './drawlist';

const VIEWPORT = { width: 1000, height: 800 };
const KINDS = (commands: DrawCommand[]) => commands.map((c) => c.kind);

let nodes: NodeMap;

beforeEach(() => {
  resetIdCounter(0);
  const root = createRect({ id: 'root', name: 'Root' });
  nodes = { root: { ...root, type: 'group' as const, children: ['frame'] } };
});

describe('buildDrawList', () => {
  it('emits one command per visible leaf', () => {
    const frame = createFrame({ id: 'frame', size: { width: 400, height: 300 } });
    const box = createRect({ id: 'box', position: { x: 10, y: 10 } });
    nodes = {
      root: { ...nodes.root!, children: ['frame'] },
      frame: { ...frame, parent: 'root', children: ['box'] },
      box: { ...box, parent: 'frame' },
    };

    const commands = buildDrawList(nodes, 'root', {
      camera: createCamera(),
      viewport: VIEWPORT,
    });

    expect(KINDS(commands)).toEqual(['rect', 'clip', 'rect', 'unclip']);
    expect(commands[0]?.nodeId).toBe('frame');
    expect(commands[2]?.nodeId).toBe('box');
  });

  it('carries one rounded geometry value into both frame and clip commands', () => {
    const frame = createFrame({
      id: 'frame',
      size: { width: 400, height: 300 },
      cornerRadius: 36,
      clipsContent: true,
    });
    const box = createRect({ id: 'box' });
    nodes = {
      root: { ...nodes.root!, children: ['frame'] },
      frame: { ...frame, parent: 'root', children: ['box'] },
      box: { ...box, parent: 'frame' },
    };
    const commands = buildDrawList(nodes, 'root', {
      camera: createCamera(),
      viewport: VIEWPORT,
    });
    const framePaint = commands.find((command) => command.kind === 'rect' && command.nodeId === 'frame');
    const clip = commands.find((command) => command.kind === 'clip');
    if (framePaint?.kind !== 'rect' || clip?.kind !== 'clip') {
      throw new Error('expected rounded frame paint and clip commands');
    }
    expect(framePaint.corners).toEqual([36, 36, 36, 36]);
    expect(clip.corners).toEqual([36, 36, 36, 36]);
  });

  it('clamps per-corner radii into the box for image commands too', () => {
    const image = createImage({
      id: 'photo',
      src: 'data:image/png;base64,AA==',
      fit: 'contain',
      size: { width: 240, height: 160 },
      cornerRadius: 18,
      cornerRadii: [200, 18, 0, 18],
    });
    nodes = {
      root: { ...nodes.root!, children: ['photo'] },
      photo: { ...image, parent: 'root' },
    };
    const commands = buildDrawList(nodes, 'root', {
      camera: createCamera(),
      viewport: VIEWPORT,
    });
    expect(commands).toHaveLength(1);
    const command = commands[0];
    expect(command?.kind).toBe('image');
    if (command?.kind !== 'image') throw new Error('expected image command');
    expect(command.corners).toEqual([80, 18, 0, 18]);
  });

  it('emits per-corner radii and shrinks overlapping arcs proportionally', () => {
    const box = createRect({
      id: 'mixed',
      size: { width: 100, height: 60 },
      cornerRadius: 10,
      cornerRadii: [50, 20, 0, 10],
    });
    nodes = {
      root: { ...nodes.root!, children: ['mixed'] },
      mixed: { ...box, parent: 'root' },
    };
    const commands = buildDrawList(nodes, 'root', {
      camera: createCamera(),
      viewport: VIEWPORT,
    });
    const paint = commands.find((command) => command.kind === 'rect');
    if (paint?.kind !== 'rect') throw new Error('expected rect command');
    // tl+tr = 70 > width 100? no → only the box clamp applies per corner...
    // tl is clamped to min(w,h)/2 = 30 first, then no edge overflows.
    expect(paint.corners).toEqual([30, 20, 0, 10]);
  });

  it('clamps per-corner radii against the node box', () => {
    const box = createRect({
      id: 'mixed',
      size: { width: 100, height: 40 },
      cornerRadius: 0,
      cornerRadii: [30, 30, 0, 0],
    });
    nodes = {
      root: { ...nodes.root!, children: ['mixed'] },
      mixed: { ...box, parent: 'root' },
    };
    const commands = buildDrawList(nodes, 'root', {
      camera: createCamera(),
      viewport: VIEWPORT,
    });
    const paint = commands.find((command) => command.kind === 'rect');
    if (paint?.kind !== 'rect') throw new Error('expected rect command');
    // Each corner caps at half the smaller side (min(100,40)/2 = 20).
    expect(paint.corners).toEqual([20, 20, 0, 0]);
  });

  it('clamps opposite corners on a short edge to the box half', () => {
    const box = createRect({
      id: 'short',
      size: { width: 100, height: 40 },
      cornerRadius: 0,
      cornerRadii: [30, 0, 0, 30],
    });
    nodes = {
      root: { ...nodes.root!, children: ['short'] },
      short: { ...box, parent: 'root' },
    };
    const commands = buildDrawList(nodes, 'root', {
      camera: createCamera(),
      viewport: VIEWPORT,
    });
    const paint = commands.find((command) => command.kind === 'rect');
    if (paint?.kind !== 'rect') throw new Error('expected rect command');
    // tl+bl = 60 > height 40 → factor 40/60 applied to every corner.
    expect(paint.corners[0]).toBeCloseTo(20);
    expect(paint.corners[3]).toBeCloseTo(20);
  });

  it('never emits geometry for groups', () => {
    const commands = buildDrawList(nodes, 'root', {
      camera: createCamera(),
      viewport: VIEWPORT,
    });
    expect(KINDS(commands)).toEqual([]);
  });

  it('skips hidden nodes and their subtrees', () => {
    const frame = createFrame({ id: 'frame', visible: false });
    const box = createRect({ id: 'box' });
    nodes = {
      root: { ...nodes.root!, children: ['frame'] },
      frame: { ...frame, parent: 'root', children: ['box'] },
      box: { ...box, parent: 'frame' },
    };
    expect(buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT })).toEqual([]);
  });

  it('multiplies opacity down the tree', () => {
    const frame = createFrame({
      id: 'frame',
      size: { width: 100, height: 100 },
      opacity: 0.5,
      clipsContent: false,
    });
    const box = createRect({ id: 'box', opacity: 0.5 });
    nodes = {
      root: { ...nodes.root!, children: ['frame'] },
      frame: { ...frame, parent: 'root', children: ['box'] },
      box: { ...box, parent: 'frame' },
    };
    const commands = buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT });
    const rects = commands.filter((c) => c.kind === 'rect');
    expect(rects[0]?.opacity).toBeCloseTo(0.5, 9);
    expect(rects[1]?.opacity).toBeCloseTo(0.25, 9);
  });

  it('drops fully transparent subtrees', () => {
    const frame = createFrame({ id: 'frame', opacity: 0 });
    const box = createRect({ id: 'box' });
    nodes = {
      root: { ...nodes.root!, children: ['frame'] },
      frame: { ...frame, parent: 'root', children: ['box'] },
      box: { ...box, parent: 'frame' },
    };
    expect(buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT })).toEqual([]);
  });

  it('culls off-screen nodes', () => {
    const near = createRect({ id: 'near', position: { x: 0, y: 0 } });
    const far = createRect({ id: 'far', position: { x: 50_000, y: 50_000 } });
    nodes = {
      root: { ...nodes.root!, children: ['near', 'far'] },
      near: { ...near, parent: 'root' },
      far: { ...far, parent: 'root' },
    };
    const commands = buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT });
    expect(commands.map((c) => c.nodeId)).toEqual(['near']);
  });

  it('keeps everything when culling is disabled', () => {
    const far = createRect({ id: 'far', position: { x: 50_000, y: 50_000 } });
    nodes = { root: { ...nodes.root!, children: ['far'] }, far: { ...far, parent: 'root' } };
    const commands = buildDrawList(nodes, 'root', {
      camera: createCamera(),
      viewport: VIEWPORT,
      cull: false,
    });
    expect(commands.map((c) => c.nodeId)).toEqual(['far']);
  });

  it('prunes the subtree of an off-screen clipping frame', () => {
    const frame = createFrame({
      id: 'frame',
      position: { x: 90_000, y: 90_000 },
      clipsContent: true,
    });
    const box = createRect({ id: 'box' });
    nodes = {
      root: { ...nodes.root!, children: ['frame'] },
      frame: { ...frame, parent: 'root', children: ['box'] },
      box: { ...box, parent: 'frame' },
    };
    expect(buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT })).toEqual([]);
  });

  it('still descends into an off-screen frame that does not clip', () => {
    const frame = createFrame({
      id: 'frame',
      position: { x: 90_000, y: 90_000 },
      size: { width: 100, height: 100 },
      clipsContent: false,
    });
    const box = createRect({ id: 'box', position: { x: -90_010, y: -90_010 } });
    nodes = {
      root: { ...nodes.root!, children: ['frame'] },
      frame: { ...frame, parent: 'root', children: ['box'] },
      box: { ...box, parent: 'frame' },
    };
    const commands = buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT });
    expect(commands.map((c) => c.nodeId)).toEqual(['box']);
  });

  it('emits ellipse and text commands with their payloads', () => {
    const dot = createEllipse({ id: 'dot', fills: [{ type: 'solid', color: '#FF0000', opacity: 1 }] });
    const label = createText({ id: 'label', text: 'Hi', fontSize: 20 });
    nodes = {
      root: { ...nodes.root!, children: ['dot', 'label'] },
      dot: { ...dot, parent: 'root' },
      label: { ...label, parent: 'root' },
    };
    const commands = buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT });

    expect(KINDS(commands)).toEqual(['ellipse', 'text']);
    const ellipse = commands[0];
    expect(ellipse?.kind === 'ellipse' && ellipse.fill?.type === 'solid' && ellipse.fill.color).toBe('#FF0000');
    const text = commands[1];
    expect(text?.kind === 'text' && text.text).toBe('Hi');
    expect(text?.kind === 'text' && text.fontSize).toBe(20);
    expect(text?.kind === 'text' && text.autoSize).toBe('auto-height');
    // Text carries no stroke out of the box; the painter only strokes when
    // one is actually set.
    expect(text?.kind === 'text' && text.stroke).toBeNull();
  });

  it('emits image commands with source, fit and rounded geometry', () => {
    const image = createImage({
      id: 'photo',
      src: 'data:image/png;base64,AA==',
      fit: 'contain',
      size: { width: 240, height: 160 },
      cornerRadius: 18,
    });
    nodes = {
      root: { ...nodes.root!, children: ['photo'] },
      photo: { ...image, parent: 'root' },
    };
    const commands = buildDrawList(nodes, 'root', {
      camera: createCamera(),
      viewport: VIEWPORT,
    });
    expect(commands).toHaveLength(1);
    const command = commands[0];
    expect(command?.kind).toBe('image');
    if (command?.kind !== 'image') throw new Error('expected image command');
    expect(command.src).toBe('data:image/png;base64,AA==');
    expect(command.fit).toBe('contain');
    expect(command.width).toBe(240);
    expect(command.height).toBe(160);
    expect(command.corners).toEqual([18, 18, 18, 18]);
  });

  it('resolves an asset-backed image source without changing its asset identity', () => {
    const image = createImage({
      id: 'asset-photo',
      src: '',
      assetId: 'sha256:asset-photo',
      assetMetadata: {
        mime: 'image/png',
        byteLength: 12,
        width: 2,
        height: 2,
      },
    });
    nodes = {
      root: { ...nodes.root!, children: ['asset-photo'] },
      'asset-photo': { ...image, parent: 'root' },
    };

    const commands = buildDrawList(nodes, 'root', {
      camera: createCamera(),
      viewport: VIEWPORT,
      resolveImageSource: (assetId) => `blob:${assetId}`,
    });
    const command = commands[0];
    expect(command?.kind).toBe('image');
    if (command?.kind !== 'image') throw new Error('expected image command');
    expect(command.src).toBe('blob:sha256:asset-photo');
    expect(command.assetId).toBe('sha256:asset-photo');
  });

  it('falls back to the legacy source when an asset resolver is unavailable', () => {
    const image = createImage({
      id: 'fallback-photo',
      src: 'data:image/png;base64,AA==',
      assetId: 'sha256:missing-photo',
      assetMetadata: {
        mime: 'image/png',
        byteLength: 1,
        width: 1,
        height: 1,
      },
    });
    nodes = {
      root: { ...nodes.root!, children: ['fallback-photo'] },
      'fallback-photo': { ...image, parent: 'root' },
    };
    const commands = buildDrawList(nodes, 'root', {
      camera: createCamera(),
      viewport: VIEWPORT,
      resolveImageSource: () => null,
    });
    const command = commands[0];
    expect(command?.kind).toBe('image');
    if (command?.kind !== 'image') throw new Error('expected image command');
    expect(command.src).toBe('data:image/png;base64,AA==');
  });

  it('carries a text node stroke onto its command', () => {
    const label = {
      ...createText({ id: 'label', text: 'Hi', fontSize: 20 }),
      strokes: [{ color: '#0011FF', width: 4, align: 'center' as const }],
    };
    nodes = {
      root: { ...nodes.root!, children: ['label'] },
      label: { ...label, parent: 'root' },
    };
    const commands = buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT });
    const text = commands.find((command) => command.kind === 'text');
    expect(text?.kind === 'text' && text.stroke).toEqual({
      color: '#0011FF',
      width: 4,
      align: 'center',
    });
  });

  it('emits line commands along the frame centreline', () => {
    const slash = createLine({
      id: 'slash',
      position: { x: 10, y: 10 },
      size: { width: 160, height: 2 },
      rotation: -Math.PI / 6,
    });
    nodes = {
      root: { ...nodes.root!, children: ['slash'] },
      slash: { ...slash, parent: 'root' },
    };
    const commands = buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT });

    expect(KINDS(commands)).toEqual(['line']);
    const line = commands[0];
    // The ink is the thin frame's local horizontal centreline…
    expect(line?.kind === 'line' && line.start).toEqual({ x: 0, y: 1 });
    expect(line?.kind === 'line' && line.end).toEqual({ x: 160, y: 1 });
    expect(line?.kind === 'line' && line.strokeWidth).toBe(2);
    expect(line?.kind === 'line' && line.color).toBe('#1A1A1A');
    // …and the direction rides on the command's matrix: the frame's ends land
    // on the world-space ends of the segment.
    if (line?.kind !== 'line') throw new Error('expected a line command');
    const worldStart = applyToPoint(line.matrix, line.start);
    const worldEnd = applyToPoint(line.matrix, line.end);
    const center = { x: 90, y: 11 };
    expect(worldStart.x).toBeCloseTo(center.x - Math.cos(-Math.PI / 6) * 80, 9);
    expect(worldStart.y).toBeCloseTo(center.y - Math.sin(-Math.PI / 6) * 80, 9);
    expect(worldEnd.x).toBeCloseTo(center.x + Math.cos(-Math.PI / 6) * 80, 9);
    expect(worldEnd.y).toBeCloseTo(center.y + Math.sin(-Math.PI / 6) * 80, 9);
  });

  it('carries the node world matrix onto each command', () => {
    const frame = createFrame({
      id: 'frame',
      position: { x: 100, y: 50 },
      clipsContent: false,
    });
    const box = createRect({ id: 'box', position: { x: 10, y: 20 } });
    nodes = {
      root: { ...nodes.root!, children: ['frame'] },
      frame: { ...frame, parent: 'root', children: ['box'] },
      box: { ...box, parent: 'frame' },
    };
    const commands = buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT });
    const boxCommand = commands.find((c) => c.kind === 'rect' && c.nodeId === 'box');
    expect(boxCommand?.kind === 'rect' && boxCommand.matrix.e).toBe(110);
    expect(boxCommand?.kind === 'rect' && boxCommand.matrix.f).toBe(70);
  });

  it('emits clip-relative matrices under an offset clipping frame', () => {
    const frame = createFrame({
      id: 'frame',
      position: { x: 100, y: 50 },
      size: { width: 400, height: 300 },
      clipsContent: true,
    });
    const box = createRect({ id: 'box', position: { x: 10, y: 20 } });
    nodes = {
      root: { ...nodes.root!, children: ['frame'] },
      frame: { ...frame, parent: 'root', children: ['box'] },
      box: { ...box, parent: 'frame' },
    };
    const commands = buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT });
    expect(KINDS(commands)).toEqual(['rect', 'clip', 'rect', 'unclip']);
    const clip = commands[1];
    const boxCommand = commands[2];
    if (clip?.kind !== 'clip' || boxCommand?.kind !== 'rect') {
      throw new Error('expected a clip command followed by the child rect');
    }
    // The painter executes the child inside the clip transform, so the child
    // matrix must be relative to the clip frame (its local matrix). A world
    // matrix here would apply the frame offset twice and detach the fill from
    // its selection outline as soon as the frame moves off the origin.
    expect(boxCommand.matrix.e).toBe(10);
    expect(boxCommand.matrix.f).toBe(20);
    // Composed with the open clip, it lands exactly on the world matrix the
    // overlay and hit-test use.
    const effective = multiply(boxCommand.matrix, clip.matrix);
    expect(effective.e).toBe(110);
    expect(effective.f).toBe(70);
    expect(matrixEquals(effective, worldMatrix(nodes, 'box'))).toBe(true);
  });

  it('threads relative matrices through nested clipping frames', () => {
    const outer = createFrame({
      id: 'outer',
      position: { x: 100, y: 0 },
      size: { width: 500, height: 400 },
      clipsContent: true,
    });
    const inner = createFrame({
      id: 'inner',
      position: { x: 0, y: 50 },
      size: { width: 300, height: 200 },
      clipsContent: true,
    });
    const box = createRect({ id: 'box', position: { x: 10, y: 20 } });
    nodes = {
      root: { ...nodes.root!, children: ['outer'] },
      outer: { ...outer, parent: 'root', children: ['inner'] },
      inner: { ...inner, parent: 'outer', children: ['box'] },
      box: { ...box, parent: 'inner' },
    };
    const commands = buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT });
    expect(KINDS(commands)).toEqual(['rect', 'clip', 'rect', 'clip', 'rect', 'unclip', 'unclip']);
    const outerClip = commands[1];
    const innerClip = commands[3];
    const boxCommand = commands[4];
    if (outerClip?.kind !== 'clip' || innerClip?.kind !== 'clip' || boxCommand?.kind !== 'rect') {
      throw new Error('expected nested clip commands around the child rect');
    }
    expect([outerClip.matrix.e, outerClip.matrix.f]).toEqual([100, 0]);
    expect([innerClip.matrix.e, innerClip.matrix.f]).toEqual([0, 50]);
    expect([boxCommand.matrix.e, boxCommand.matrix.f]).toEqual([10, 20]);
    const effective = multiply(
      boxCommand.matrix,
      multiply(innerClip.matrix, outerClip.matrix),
    );
    expect(matrixEquals(effective, worldMatrix(nodes, 'box'))).toBe(true);
  });

  it('composes rotated clips back to the exact world matrix', () => {
    const frame = createFrame({
      id: 'frame',
      position: { x: 100, y: 50 },
      rotation: Math.PI / 6,
      size: { width: 400, height: 300 },
      clipsContent: true,
    });
    const box = createRect({ id: 'box', position: { x: 10, y: 20 } });
    nodes = {
      root: { ...nodes.root!, children: ['frame'] },
      frame: { ...frame, parent: 'root', children: ['box'] },
      box: { ...box, parent: 'frame' },
    };
    const commands = buildDrawList(nodes, 'root', { camera: createCamera(), viewport: VIEWPORT });
    const clip = commands.find((c) => c.kind === 'clip');
    const boxCommand = commands.find((c) => c.kind === 'rect' && c.nodeId === 'box');
    if (clip?.kind !== 'clip' || boxCommand?.kind !== 'rect') {
      throw new Error('expected a clip command and the child rect');
    }
    // Child first, then the open clip: multiply() applies its first arg first,
    // and rotation (unlike the translations above) exposes the order.
    const effective = multiply(boxCommand.matrix, clip.matrix);
    expect(matrixEquals(effective, worldMatrix(nodes, 'box'))).toBe(true);
  });

  it('translates commands into screen space through the camera', () => {
    const box = createRect({ id: 'box', position: { x: 100, y: 100 } });
    nodes = { root: { ...nodes.root!, children: ['box'] }, box: { ...box, parent: 'root' } };
    const camera = createCamera({ x: 50, y: 50, zoom: 2 });
    const commands = buildDrawList(nodes, 'root', { camera, viewport: VIEWPORT });
    expect(commands).toHaveLength(1);
    const command = commands[0];
    expect(command?.kind).toBe('rect');
    if (command?.kind !== 'rect') throw new Error('expected a rect command');
    // The draw list stays in world space; the painter applies the camera. A node
    // at (100,100) with a camera at (50,50) zoom 2 lands at screen (100,100).
    const matrix = command.matrix;
    expect((matrix.e - camera.x) * camera.zoom).toBe(100);
    expect((matrix.f - camera.y) * camera.zoom).toBe(100);
  });

  it('skips excluded subtrees but keeps their siblings and clip balance', () => {
    const frame = createFrame({
      id: 'frame',
      size: { width: 400, height: 300 },
      clipsContent: true,
    });
    const kept = createRect({ id: 'kept', position: { x: 10, y: 10 } });
    const hidden = createRect({ id: 'hidden', position: { x: 100, y: 10 } });
    nodes = {
      root: { ...nodes.root!, children: ['frame'] },
      frame: { ...frame, parent: 'root', children: ['kept', 'hidden'] },
      kept: { ...kept, parent: 'frame' },
      hidden: { ...hidden, parent: 'frame' },
    };
    const commands = buildDrawList(nodes, 'root', {
      camera: createCamera(),
      viewport: VIEWPORT,
      exclude: ['hidden'],
    });
    expect(KINDS(commands)).toEqual(['rect', 'clip', 'rect', 'unclip']);
    expect(commands.map((c) => c.nodeId)).toEqual(['frame', 'frame', 'kept', 'frame']);
  });

  it('is a deterministic pure function of its inputs', () => {
    const box = createRect({ id: 'box' });
    nodes = { root: { ...nodes.root!, children: ['box'] }, box: { ...box, parent: 'root' } };
    const options = { camera: createCamera(), viewport: VIEWPORT };
    expect(buildDrawList(nodes, 'root', options)).toEqual(buildDrawList(nodes, 'root', options));
  });
});
