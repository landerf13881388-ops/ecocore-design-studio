import { describe, expect, it } from 'vitest';
import { fitImportedImageSize, imageDrawPlan } from './image';

describe('image placement and fit geometry', () => {
  it('scales large imports down without upscaling small bitmaps', () => {
    expect(fitImportedImageSize(1600, 800)).toEqual({ width: 640, height: 320 });
    expect(fitImportedImageSize(160, 80)).toEqual({ width: 160, height: 80 });
    expect(fitImportedImageSize(0, 80)).toEqual({ width: 320, height: 200 });
  });

  it('letterboxes contain and crops cover around the box centre', () => {
    expect(imageDrawPlan(1600, 800, 320, 320, 'contain')).toEqual({
      sourceX: 0,
      sourceY: 0,
      sourceWidth: 1600,
      sourceHeight: 800,
      destinationX: 0,
      destinationY: 80,
      destinationWidth: 320,
      destinationHeight: 160,
    });
    expect(imageDrawPlan(1600, 800, 320, 320, 'cover')).toEqual({
      sourceX: 400,
      sourceY: 0,
      sourceWidth: 800,
      sourceHeight: 800,
      destinationX: 0,
      destinationY: 0,
      destinationWidth: 320,
      destinationHeight: 320,
    });
  });
});
