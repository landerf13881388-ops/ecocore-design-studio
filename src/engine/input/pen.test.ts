import { describe, expect, it } from 'vitest';
import {
  addPenDraftPoint,
  canRedoPenDraft,
  canUndoPenDraft,
  redoPenDraft,
  startPenDraft,
  undoPenDraft,
} from './pen';

describe('transient Pen draft history', () => {
  it('undoes and redoes points without mutating the source session', () => {
    const first = startPenDraft('frame', { x: 10, y: 20 });
    const second = addPenDraftPoint(first, { x: 30, y: 40 });
    const third = addPenDraftPoint(second, { x: 50, y: 60 });

    expect(first.points).toEqual([{ x: 10, y: 20 }]);
    expect(third.points).toEqual([
      { x: 10, y: 20 },
      { x: 30, y: 40 },
      { x: 50, y: 60 },
    ]);
    expect(canUndoPenDraft(third)).toBe(true);
    expect(canRedoPenDraft(third)).toBe(false);

    const backOne = undoPenDraft(third);
    expect(backOne.points).toEqual([
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ]);
    expect(canRedoPenDraft(backOne)).toBe(true);
    expect(redoPenDraft(backOne).points).toEqual(third.points);
  });

  it('can undo the first click and clears redo after a new point', () => {
    const first = startPenDraft('frame', { x: 10, y: 20 });
    const empty = undoPenDraft(first);
    expect(empty.points).toEqual([]);
    expect(canUndoPenDraft(empty)).toBe(false);
    expect(canRedoPenDraft(empty)).toBe(true);

    const replacement = addPenDraftPoint(empty, { x: 80, y: 90 });
    expect(replacement.points).toEqual([{ x: 80, y: 90 }]);
    expect(canRedoPenDraft(replacement)).toBe(false);
    expect(replacement.parentId).toBe('frame');
  });
});
