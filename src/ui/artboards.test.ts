import { describe, expect, it } from 'vitest';
import type { NodeMap, SceneNode, NodeId } from '../engine';
import { createFrame, createRect } from '../engine';
import { collectArtboardIds } from './artboards';

const ROOT: NodeId = 'root';

function frame(id: NodeId, overrides: Partial<SceneNode> = {}): SceneNode {
  return {
    ...createFrame({ id, name: id }),
    parent: null,
    children: [],
    ...overrides,
  } as SceneNode;
}

function artboard(id: NodeId, overrides: Partial<SceneNode> = {}): SceneNode {
  return frame(id, { isArtboard: true, ...overrides });
}

function withRoot(nodes: NodeMap, children: readonly NodeId[]): NodeMap {
  return {
    ...nodes,
    [ROOT]: frame(ROOT, { children: [...children] }),
  };
}

describe('collectArtboardIds', () => {
  it('lists root-child artboards in child order and skips plain frames and shapes', () => {
    const nodes = withRoot(
      {
        a: artboard('a'),
        b: frame('b'),
        c: createRect({ id: 'c' }) as SceneNode,
        d: artboard('d'),
      },
      ['a', 'b', 'c', 'd'],
    );
    expect(collectArtboardIds(nodes, ROOT)).toEqual(['a', 'd']);
  });

  it('returns an empty list when the document has no artboards', () => {
    const nodes = withRoot({ b: frame('b') }, ['b']);
    expect(collectArtboardIds(nodes, ROOT)).toEqual([]);
  });

  it('picks up a freshly duplicated artboard stored at root without any sync step', () => {
    // Regression: the duplicated copy used to be invisible to the renderer's
    // artboard list because the list was a manual useState snapshot.
    const nodes = withRoot(
      {
        original: artboard('original'),
        copy: artboard('copy'),
      },
      ['original', 'copy'],
    );
    const ids = collectArtboardIds(nodes, ROOT);
    expect(ids).toContain('copy');
    expect(ids).toHaveLength(2);
  });

  it('appends flagged frames found deeper in the graph after the root-ordered pass', () => {
    const nested = artboard('nested', { parent: 'outer' });
    const nodes = withRoot(
      {
        outer: frame('outer', { children: ['nested'] }),
        nested,
        top: artboard('top'),
      },
      ['outer', 'top'],
    );
    expect(collectArtboardIds(nodes, ROOT)).toEqual(['top', 'nested']);
  });

  it('deduplicates and ignores children listed on the root twice', () => {
    const nodes = withRoot({ a: artboard('a') }, ['a', 'a']);
    expect(collectArtboardIds(nodes, ROOT)).toEqual(['a']);
  });

  it('does not treat the root itself as an artboard even if it is a plain frame', () => {
    const nodes: NodeMap = {
      [ROOT]: artboard(ROOT, { children: [] }),
    };
    // The root is not among its own children, so it never enters the list.
    expect(collectArtboardIds(nodes, ROOT)).toEqual([]);
  });
});
