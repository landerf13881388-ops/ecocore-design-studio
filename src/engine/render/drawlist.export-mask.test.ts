import { beforeEach, describe, expect, it } from 'vitest';
import { DocumentStore } from '../document/store';
import { groupSelection } from '../document/group';
import { createFrame, createRect } from '../scene/factory';
import { resetIdCounter } from '../scene/ids';
import { createCamera } from '../viewport/camera';
import { buildDrawList } from './drawlist';

/**
 * Regression tests for the export include-mask: a selected CONTAINER (frame,
 * group, artboard) must paint its whole subtree — v36 pruned the container's
 * children, so a selected artboard exported as an empty fill ("the empty
 * canvas"). A selected leaf must still paint WITHOUT its ancestors' own paint
 * ("the layers separate from the canvas").
 */

const camera = createCamera({ x: -50, y: -50, zoom: 1 });
const viewport = { width: 1000, height: 1000 };

let store: DocumentStore;

beforeEach(() => {
  resetIdCounter(0);
  store = new DocumentStore();
});

function seedBoardWithContent(): void {
  store.add(
    createFrame({
      id: 'board',
      name: 'Board',
      isArtboard: true,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
      clipsContent: false,
      children: [],
    }),
    store.rootId,
  );
  store.add(createRect({ id: 'photo', position: { x: 10, y: 10 }, size: { width: 50, height: 50 } }), 'board');
  store.add(createRect({ id: 'label', position: { x: 100, y: 20 }, size: { width: 60, height: 20 } }), 'board');
  store.add(createRect({ id: 'loose', position: { x: 500, y: 0 }, size: { width: 20, height: 20 } }), store.rootId);
}

function paintedIds(options: Parameters<typeof buildDrawList>[2]): Set<string> {
  const commands = buildDrawList(store.nodes, store.rootId, options);
  const ids = new Set<string>();
  for (const command of commands) {
    if (command.kind !== 'unclip') ids.add(command.nodeId);
  }
  return ids;
}

describe('export include-mask', () => {
  beforeEach(seedBoardWithContent);

  it('a selected artboard paints its whole subtree, not just its fill', () => {
    const ids = paintedIds({ camera, viewport, cull: false, includeRoots: ['board'] });
    expect(ids.has('board')).toBe(true);
    expect(ids.has('photo')).toBe(true);
    expect(ids.has('label')).toBe(true);
    // Pasteboard siblings stay out of the artboard's export.
    expect(ids.has('loose')).toBe(false);
  });

  it('a selected leaf paints without the board fill or siblings', () => {
    const ids = paintedIds({ camera, viewport, cull: false, includeRoots: ['photo'] });
    expect(ids.has('photo')).toBe(true);
    expect(ids.has('board')).toBe(false);
    expect(ids.has('label')).toBe(false);
    expect(ids.has('loose')).toBe(false);
  });

  it('multi-selection paints every selected subtree', () => {
    const ids = paintedIds({ camera, viewport, cull: false, includeRoots: ['photo', 'label'] });
    expect(ids.has('photo')).toBe(true);
    expect(ids.has('label')).toBe(true);
    expect(ids.has('board')).toBe(false);
  });

  it('a selected group paints its children (groups draw nothing themselves)', () => {
    store.add(createRect({ id: 'ga', position: { x: 5, y: 5 }, size: { width: 20, height: 20 } }), 'board');
    store.add(createRect({ id: 'gb', position: { x: 40, y: 5 }, size: { width: 20, height: 20 } }), 'board');
    let groupId: string | null = null;
    store.transact('Group for export test', () => {
      groupId = groupSelection(store, ['ga', 'gb']);
    });
    if (groupId === null) throw new Error('group was not created');
    const ids = paintedIds({ camera, viewport, cull: false, includeRoots: [groupId] });
    expect(ids.has('ga')).toBe(true);
    expect(ids.has('gb')).toBe(true);
    expect(ids.has('board')).toBe(false);
  });

  it('without a mask the editor path paints everything as before', () => {
    const ids = paintedIds({ camera, viewport, cull: false });
    expect(ids.has('board')).toBe(true);
    expect(ids.has('photo')).toBe(true);
    expect(ids.has('label')).toBe(true);
    expect(ids.has('loose')).toBe(true);
  });
});
