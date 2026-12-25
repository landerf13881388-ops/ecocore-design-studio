// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildContextMenuEntries } from './ContextMenu';
import { IMAGE_EDITOR_COPY, getImageEditorCopy } from './i18n-image-editor';
import { ImageEditorModal } from './ImageEditorModal';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => ({
    clearRect: () => {},
    drawImage: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    setTransform: () => {},
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
      width: w,
      height: h,
    }),
    putImageData: () => {},
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  URL.createObjectURL = vi.fn(() => 'blob:mock-image');
  URL.revokeObjectURL = vi.fn();
});

afterEach(async () => {
  if (root !== null) {
    await act(async () => root?.unmount());
  }
  container?.remove();
  root = null;
  container = null;
  vi.restoreAllMocks();
});

describe('Image Editor integration', () => {
  it('includes Edit Image in context menu only when editImageAvailable is true', () => {
    const withoutImg = buildContextMenuEntries({
      hasSelection: true,
      canPaste: false,
      allUnlocked: true,
      allVisible: true,
      groupable: false,
      ungroupable: false,
      componentable: true,
    });
    expect(withoutImg.some((e) => e !== 'separator' && e.id === 'edit-image')).toBe(false);

    const withImg = buildContextMenuEntries({
      hasSelection: true,
      canPaste: false,
      allUnlocked: true,
      allVisible: true,
      groupable: false,
      ungroupable: false,
      componentable: true,
      editImageAvailable: true,
      editImageLabel: 'ویرایش تصویر…',
    });
    const entry = withImg.find((e) => e !== 'separator' && e.id === 'edit-image');
    expect(entry).toEqual({ id: 'edit-image', label: 'ویرایش تصویر…', disabled: false });
  });

  it('has complete localized Image Editor strings for all 6 supported languages', () => {
    const langs = ['en', 'fa', 'ar', 'zh', 'ko', 'ru'] as const;
    for (const lang of langs) {
      const copy = getImageEditorCopy(lang);
      expect(IMAGE_EDITOR_COPY[lang]).toBeDefined();
      expect(copy.menuEditImage.trim().length).toBeGreaterThan(0);
      expect(copy.title.trim().length).toBeGreaterThan(0);
      expect(copy.tabAdjust.trim().length).toBeGreaterThan(0);
      expect(copy.tabFilters.trim().length).toBeGreaterThan(0);
      expect(copy.tabCrop.trim().length).toBeGreaterThan(0);
      expect(copy.applyBtn.trim().length).toBeGreaterThan(0);
      expect(copy.labels.exposure.trim().length).toBeGreaterThan(0);
      expect(copy.filters.cinematic.trim().length).toBeGreaterThan(0);
      expect(copy.cutoutsCount(3).length).toBeGreaterThan(0);
    }
  });

  it('renders ImageEditorModal tabs and switches between Adjust, Filters, and Crop & Cut', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    await act(async () => {
      root?.render(
        <ImageEditorModal
          open
          imageName="hero-photo.png"
          sourceBlob={blob}
          sourceMime="image/png"
          onApply={vi.fn()}
          onClose={vi.fn()}
        />,
      );
    });

    const dialog = document.body.querySelector('[data-testid="image-editor-modal"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('hero-photo.png');

    const tabs = [...(dialog?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];
    expect(tabs.length).toBe(3);

    await act(async () => {
      tabs[1]?.click();
    });
    expect(dialog?.textContent).toContain('Cinematic');
    expect(dialog?.textContent).toContain('Noir');

    await act(async () => {
      tabs[2]?.click();
    });
    expect(dialog?.textContent).toContain('-90°');
    expect(dialog?.textContent).toContain('+90°');
    expect(dialog?.querySelector('[title="Rotate Left"]')).not.toBeNull();
    expect(dialog?.textContent).toContain('Enable Cut tool');
  });
});
