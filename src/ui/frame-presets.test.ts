import { describe, expect, it } from 'vitest';
import { createDocument, createFrame, createRect, DocumentStore } from '../engine';
import {
  ALL_FRAME_PRESETS,
  computeNextArtboardPosition,
  findEnclosedAdoptionCandidates,
  FRAME_PRESET_GROUPS,
} from './frame-presets';

describe('frame-presets pure logic', () => {
  it('ships categorized Desktop, Phone, Tablet, and Social presets including 1920x1080 and 1080x1920', () => {
    expect(FRAME_PRESET_GROUPS.map((g) => g.id)).toEqual(['desktop', 'phone', 'tablet', 'social']);
    expect(ALL_FRAME_PRESETS.some((p) => p.width === 1920 && p.height === 1080 && p.category === 'desktop')).toBe(true);
    expect(ALL_FRAME_PRESETS.some((p) => p.width === 1080 && p.height === 1920 && p.category === 'phone')).toBe(true);
  });

  it('places a new preset artboard 80px to the right of the rightmost existing artboard aligned to its top', () => {
    const store = new DocumentStore({ document: createDocument() });
    const a = store.add(
      createFrame({ name: 'First', position: { x: 0, y: 120 }, size: { width: 1440, height: 900 }, isArtboard: true }),
      store.rootId,
    );
    const b = store.add(
      createFrame({ name: 'Second', position: { x: 1600, y: 40 }, size: { width: 400, height: 800 }, isArtboard: true }),
      store.rootId,
    );
    const next = computeNextArtboardPosition(
      store.nodes,
      [a.id, b.id],
      { width: 1080, height: 1920 },
    );
    expect(next).toEqual({ x: 2080, y: 40 });
  });

  it('centers a new preset artboard around viewportCenter when no artboards exist', () => {
    const store = new DocumentStore({ document: createDocument() });
    const next = computeNextArtboardPosition(
      store.nodes,
      [],
      { width: 1920, height: 1080 },
      { x: 500, y: 300 },
    );
    expect(next).toEqual({ x: -460, y: -240 });
  });

  it('adopts unlocked visible enclosed siblings while skipping locked, outside, oversized, and artboard layers', () => {
    const store = new DocumentStore({ document: createDocument() });
    const board = store.add(
      createFrame({ name: 'Board', position: { x: 0, y: 0 }, size: { width: 1200, height: 800 }, isArtboard: true }),
      store.rootId,
    );
    const insideA = store.add(
      createRect({ name: 'Inside A', position: { x: 120, y: 120 }, size: { width: 60, height: 40 } }),
      board.id,
    );
    const insideLocked = store.add(
      createRect({ name: 'Locked', position: { x: 150, y: 150 }, size: { width: 40, height: 40 }, locked: true }),
      board.id,
    );
    const outside = store.add(
      createRect({ name: 'Outside', position: { x: 600, y: 600 }, size: { width: 60, height: 40 } }),
      board.id,
    );
    const backdrop = store.add(
      createRect({ name: 'Backdrop', position: { x: 0, y: 0 }, size: { width: 1000, height: 700 } }),
      board.id,
    );
    const insideB = store.add(
      createRect({ name: 'Inside B', position: { x: 220, y: 180 }, size: { width: 50, height: 50 } }),
      board.id,
    );
    const drawnFrame = store.add(
      createFrame({ name: 'Frame', position: { x: 100, y: 100 }, size: { width: 240, height: 180 } }),
      board.id,
    );

    const candidates = findEnclosedAdoptionCandidates(
      store.nodes,
      board.id,
      { x: 100, y: 100, width: 240, height: 180 },
      drawnFrame.id,
      [board.id],
    );

    expect(candidates).toEqual([insideA.id, insideB.id]);
    expect(candidates).not.toContain(insideLocked.id);
    expect(candidates).not.toContain(outside.id);
    expect(candidates).not.toContain(backdrop.id);
  });
});
