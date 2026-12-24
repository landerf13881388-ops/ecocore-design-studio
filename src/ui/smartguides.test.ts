import { describe, expect, it } from 'vitest';
import { createDemoStore } from '../app/demo';
import { createEllipse, createFrame, createRect, snapMove } from '../engine';
import type { NodeMap } from '../engine';
import { smartGuideCandidateIds } from './CanvasStage';

function scene(): NodeMap {
  const root = createFrame({
    id: 'root',
    size: { width: 3000, height: 1200 },
    clipsContent: false,
    children: ['artboard-a', 'artboard-b'],
  });
  const artboardA = createFrame({
    id: 'artboard-a',
    parent: 'root',
    size: { width: 1000, height: 700 },
    clipsContent: false,
    children: ['moving-a', 'peer-a'],
  });
  const artboardB = createFrame({
    id: 'artboard-b',
    parent: 'root',
    position: { x: 1400, y: 0 },
    size: { width: 1000, height: 700 },
    clipsContent: false,
    children: ['moving-b', 'peer-b'],
  });
  const movingA = createRect({ id: 'moving-a', parent: 'artboard-a' });
  const peerA = createRect({ id: 'peer-a', parent: 'artboard-a', position: { x: 300, y: 200 } });
  const movingB = createRect({ id: 'moving-b', parent: 'artboard-b' });
  const peerB = createRect({ id: 'peer-b', parent: 'artboard-b', position: { x: 300, y: 200 } });
  return { root, 'artboard-a': artboardA, 'artboard-b': artboardB, 'moving-a': movingA, 'peer-a': peerA, 'moving-b': movingB, 'peer-b': peerB } as NodeMap;
}

describe('Smart Guide candidate policy', () => {
  it('returns no candidates when the selection spans several artboards', () => {
    const nodes = scene();
    expect(
      smartGuideCandidateIds(nodes, ['moving-a', 'moving-b'], ['artboard-a', 'artboard-b']),
    ).toEqual([]);
  });

  it('keeps the active Artboard and local siblings for a single-Artboard move', () => {
    const nodes = scene();
    const candidates = smartGuideCandidateIds(nodes, ['moving-a'], ['artboard-a', 'artboard-b']);
    expect(candidates).toContain('artboard-a');
    expect(candidates).toContain('peer-a');
    expect(candidates).not.toContain('peer-b');
    expect(candidates).not.toContain('artboard-b');
  });

  it('keeps tiny ellipse anchors and nested Artboard layers eligible', () => {
    const base = scene();
    const dot = createEllipse({
      id: 'status-dot',
      parent: 'artboard-a',
      position: { x: 180, y: 160 },
      size: { width: 12, height: 12 },
    });
    const nested = createFrame({
      id: 'nested-card',
      parent: 'artboard-a',
      position: { x: 520, y: 280 },
      size: { width: 220, height: 160 },
      clipsContent: false,
      children: ['nested-child'],
    });
    const nestedChild = createRect({
      id: 'nested-child',
      parent: 'nested-card',
      position: { x: 20, y: 20 },
      size: { width: 80, height: 40 },
    });
    const artboard = base['artboard-a'];
    if (artboard === undefined) throw new Error('artboard missing');
    const nodes = {
      ...base,
      'artboard-a': { ...artboard, children: [...artboard.children, dot.id, nested.id] },
      [dot.id]: dot,
      [nested.id]: nested,
      [nestedChild.id]: nestedChild,
    } as NodeMap;

    const candidates = smartGuideCandidateIds(nodes, ['moving-a'], ['artboard-a', 'artboard-b']);
    expect(candidates).toContain('status-dot');
    expect(candidates).toContain('nested-child');
  });

  it('snaps the demo Glow centre to the Artboard centre independently on both axes', () => {
    for (const zoom of [0.59, 1, 1.81]) {
      const demo = createDemoStore();
      const candidateIds = smartGuideCandidateIds(demo.store.nodes, ['glow'], demo.artboards);
      const result = snapMove(
        demo.store.nodes,
        ['glow'],
        { x: -120, y: -174 },
        {
          zoom,
          candidateIds,
          artboardIds: ['artboard-desktop'],
          lockedAxis: null,
        },
      );

      expect(result.delta.x).toBeCloseTo(-120, 6);
      expect(result.delta.y).toBeCloseTo(-174, 6);
      expect(result.guides).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ axis: 'x', sourceId: 'artboard-desktop', preview: false }),
          expect.objectContaining({ axis: 'y', sourceId: 'artboard-desktop', preview: false }),
        ]),
      );
    }
  });

  it('keeps demo browser-chrome dots valid for Artboard and dot-to-dot alignment', () => {
    for (const zoom of [0.59, 1, 1.81]) {
      const demo = createDemoStore();
      const candidateIds = smartGuideCandidateIds(
        demo.store.nodes,
        ['card-dot-1'],
        demo.artboards,
      );
      const toArtboardCentre = snapMove(
        demo.store.nodes,
        ['card-dot-1'],
        { x: 0, y: 198 },
        {
          zoom,
          candidateIds,
          artboardIds: ['artboard-desktop'],
          lockedAxis: 'y',
        },
      );
      expect(toArtboardCentre.snappedY).toBe(true);
      expect(toArtboardCentre.guides).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ axis: 'y', sourceId: 'artboard-desktop' }),
        ]),
      );

      const betweenDots = snapMove(
        demo.store.nodes,
        ['card-dot-1'],
        { x: 20, y: 0 },
        {
          zoom,
          candidateIds,
          artboardIds: ['artboard-desktop'],
          lockedAxis: 'x',
        },
      );
      expect(betweenDots.snappedX).toBe(true);
      expect(betweenDots.guides).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ axis: 'x', sourceId: 'card-dot-2' }),
        ]),
      );
    }
  });

  it('scopes pasteboard moves to root layers and artboards instead of dying', () => {
    const base = scene();
    const pasteA = createRect({
      id: 'paste-a',
      parent: 'root',
      position: { x: 100, y: 900 },
      size: { width: 160, height: 24 },
    });
    const pasteB = createRect({
      id: 'paste-b',
      parent: 'root',
      position: { x: 400, y: 903 },
      size: { width: 160, height: 24 },
    });
    const rootNode = base['root'];
    if (rootNode === undefined) throw new Error('root missing');
    const nodes = {
      ...base,
      root: { ...rootNode, children: [...rootNode.children, 'paste-a', 'paste-b'] },
      'paste-a': pasteA,
      'paste-b': pasteB,
    } as NodeMap;

    const candidates = smartGuideCandidateIds(nodes, ['paste-a'], ['artboard-a', 'artboard-b']);
    // The pasteboard used to return [] — smart guides were dead for every
    // layer outside an Artboard, so two plain texts could never align.
    expect(candidates).toContain('paste-b');
    expect(candidates).toContain('artboard-a');
    expect(candidates).not.toContain('peer-a');
    expect(candidates).not.toContain('paste-a');
  });

  it('v53.3: the direct parent container becomes a frame-like guide candidate and snaps centres', () => {
    const base = scene();
    const nested = createFrame({
      id: 'nested-card',
      parent: 'artboard-a',
      position: { x: 520, y: 280 },
      size: { width: 220, height: 160 },
      clipsContent: false,
      children: ['nested-child'],
    });
    const nestedChild = createRect({
      id: 'nested-child',
      parent: 'nested-card',
      position: { x: 20, y: 20 },
      size: { width: 80, height: 40 },
    });
    const artboard = base['artboard-a'];
    if (artboard === undefined) throw new Error('artboard missing');
    const nodes = {
      ...base,
      'artboard-a': { ...artboard, children: [...artboard.children, nested.id] },
      [nested.id]: nested,
      [nestedChild.id]: nestedChild,
    } as NodeMap;

    const candidates = smartGuideCandidateIds(nodes, ['nested-child'], ['artboard-a', 'artboard-b']);
    // The direct parent guides; the moving child itself never does.
    expect(candidates).toContain('nested-card');
    expect(candidates).toContain('artboard-a');
    expect(candidates).not.toContain('nested-child');

    // nested-card world centre (630,360); nested-child world centre (580,320).
    // Propose (48,38): centre lands (628,358) — inside the 6px field.
    const result = snapMove(nodes, ['nested-child'], { x: 48, y: 38 }, {
      zoom: 1,
      candidateIds: candidates,
      artboardIds: ['artboard-a'],
      lockedAxis: null,
    });
    expect(result.snappedX).toBe(true);
    expect(result.snappedY).toBe(true);
    expect(result.delta).toEqual({ x: 50, y: 40 });
    expect(result.guides).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ axis: 'x', sourceId: 'nested-card' }),
        expect.objectContaining({ axis: 'y', sourceId: 'nested-card' }),
      ]),
    );
  });
});
