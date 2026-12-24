import { describe, expect, it } from 'vitest';
import {
  captureProjectThumbnail,
  findRecentRecordId,
} from './project-thumbnail';

describe('findRecentRecordId', () => {
  it('matches the saved file name and prefers the newest record', () => {
    const records = [
      { recordId: 'old', fileName: 'Landing.studio', lastOpenedAt: 100 },
      { recordId: 'other', fileName: 'Deck.studio', lastOpenedAt: 900 },
      { recordId: 'new', fileName: 'Landing.studio', lastOpenedAt: 500 },
    ];
    expect(findRecentRecordId(records, 'Landing.studio')).toBe('new');
    expect(findRecentRecordId(records, 'Deck.studio')).toBe('other');
  });

  it('returns null when the file has no record', () => {
    expect(findRecentRecordId([{ recordId: 'a', fileName: 'A.studio', lastOpenedAt: 1 }], 'B.studio')).toBeNull();
    expect(findRecentRecordId([], 'A.studio')).toBeNull();
  });
});

describe('captureProjectThumbnail', () => {
  it('resolves null for a document without artboards instead of throwing', async () => {
    const blob = await captureProjectThumbnail({
      nodes: {},
      rootId: 'root',
      artboards: [],
    });
    expect(blob).toBeNull();
  });

  it('resolves null when the environment cannot rasterize (no 2D context)', async () => {
    // jsdom has no canvas implementation: renderExportToCanvas returns null,
    // and the capture must degrade silently — never break a Save.
    const blob = await captureProjectThumbnail({
      nodes: {
        board: {
          id: 'board',
          type: 'frame',
          name: 'Board',
          isArtboard: true,
          parent: 'root',
          children: [],
          position: { x: 0, y: 0 },
          size: { width: 800, height: 600 },
          rotation: 0,
        } as never,
      },
      rootId: 'root',
      artboards: ['board'],
    });
    expect(blob).toBeNull();
  });
});
