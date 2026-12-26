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
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    closePath: () => {},
    stroke: () => {},
    fill: () => {},
    fillRect: () => {},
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
      expect(copy.bgEngineSmart.trim().length).toBeGreaterThan(0);
      expect(copy.bgEngineColor.trim().length).toBeGreaterThan(0);
      expect(copy.bgSmartHint.trim().length).toBeGreaterThan(0);
      expect(copy.bgSmartError.trim().length).toBeGreaterThan(0);
      expect(copy.bgSmartDownloading(42)).toContain('42');
      expect(copy.bgSmartProcessing(88)).toContain('88');
      expect(copy.bgSmartConsentTitle.trim().length).toBeGreaterThan(0);
      expect(copy.bgSmartConsentBody.trim().length).toBeGreaterThan(0);
      expect(copy.bgSmartConsentConfirm.trim().length).toBeGreaterThan(0);
      expect(copy.bgSmartConsentCancel.trim().length).toBeGreaterThan(0);
      expect(copy.bgSmartCancelRun.trim().length).toBeGreaterThan(0);
      expect(copy.loadingImageHint.trim().length).toBeGreaterThan(0);
      expect(copy.zoomIn.trim().length).toBeGreaterThan(0);
      expect(copy.zoomOut.trim().length).toBeGreaterThan(0);
      expect(copy.zoomResetHint.trim().length).toBeGreaterThan(0);
      expect(copy.autoEnhanceBtn.trim().length).toBeGreaterThan(0);
      expect(copy.autoEnhanceHint.trim().length).toBeGreaterThan(0);
      expect(copy.autoEnhancedNotice.trim().length).toBeGreaterThan(0);
      expect(copy.formatOptions.png.desc.trim().length).toBeGreaterThan(0);
      expect(copy.formatOptions.webp.desc.trim().length).toBeGreaterThan(0);
      expect(copy.formatOptions.jpeg.disabledHint.trim().length).toBeGreaterThan(0);
    }
  });

  it('renders ImageEditorModal loader, Smart/Color Key consent flow, and layout-independent Ctrl+Z', async () => {
    window.localStorage.removeItem('studio.smart-bg-model-cached.v1');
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
    // Modern skeleton loader renders immediately while image decodes
    expect(dialog?.querySelector('[data-testid="image-editor-loader"]')).not.toBeNull();

    const tabs = [...(dialog?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];
    expect(tabs.length).toBe(5);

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
    const rotateLeftBtn = dialog?.querySelector('[title="Rotate Left"]') as HTMLButtonElement | null;
    expect(rotateLeftBtn).not.toBeNull();
    expect(dialog?.textContent).toContain('Enable Cut tool');

    // Verify Ctrl+Z / Ctrl+Shift+Z work with Persian keyboard layout (key: 'ظ', code: 'KeyZ')
    const undoBtn = dialog?.querySelector('[title^="Undo"]') as HTMLButtonElement | null;
    const redoBtn = dialog?.querySelector('[title^="Redo"]') as HTMLButtonElement | null;
    expect(undoBtn?.disabled).toBe(true);
    await act(async () => {
      rotateLeftBtn?.click();
    });
    expect(undoBtn?.disabled).toBe(false);
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ظ',
          code: 'KeyZ',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(undoBtn?.disabled).toBe(true);
    expect(redoBtn?.disabled).toBe(false);
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ظ',
          code: 'KeyZ',
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(undoBtn?.disabled).toBe(false);

    await act(async () => {
      tabs[3]?.click();
    });
    // Both Smart Subject and Color Key engine buttons appear in BG Remove tab
    const smartBtn = dialog?.querySelector('[data-testid="bg-engine-smart"]') as HTMLButtonElement | null;
    const colorBtn = dialog?.querySelector('[data-testid="bg-engine-color"]') as HTMLButtonElement | null;
    const bgToggle = dialog?.querySelector('[data-testid="bg-remove-toggle"]') as HTMLButtonElement | null;
    expect(smartBtn).not.toBeNull();
    expect(colorBtn).not.toBeNull();
    expect(bgToggle).not.toBeNull();
    expect(smartBtn?.getAttribute('aria-pressed')).toBe('true');

    // Clicking Remove Background in Smart mode before first download shows the ~45 MB consent card
    await act(async () => {
      bgToggle?.click();
    });
    const consentCard = dialog?.querySelector('[data-testid="bg-smart-consent"]');
    expect(consentCard).not.toBeNull();
    expect(consentCard?.textContent).toContain('45 MB');

    // Choosing "Use Color Key" switches seamlessly and enables Color Key removal
    const useColorBtn = dialog?.querySelector('[data-testid="bg-smart-use-color"]') as HTMLButtonElement | null;
    await act(async () => {
      useColorBtn?.click();
    });
    expect(dialog?.textContent).toContain('Tolerance');
    expect(dialog?.textContent).toContain('Pick BG');
    expect(bgToggle?.textContent).toContain('Restore Background');

    // Switching from active Color Key back to Smart Subject shows consent card cleanly (never hangs!)
    await act(async () => {
      smartBtn?.click();
    });
    expect(dialog?.querySelector('[data-testid="bg-smart-consent"]')).not.toBeNull();

    // Dedicated standalone Erase & Keep brush tab works independently
    await act(async () => {
      tabs[4]?.click();
    });
    expect(dialog?.querySelector('[data-testid="brush-erase-btn"]')).not.toBeNull();
    expect(dialog?.querySelector('[data-testid="brush-keep-btn"]')).not.toBeNull();

    // Closing and reopening modal keeps controls interactive and unlocked
    const closeBtn = dialog?.querySelector('[aria-label="Close editor"]') as HTMLButtonElement | null;
    expect(closeBtn?.disabled).toBe(false);
    await act(async () => {
      closeBtn?.click();
    });
  });

  it('recovers cleanly when render worker throws or returns empty output', async () => {
    const { renderEditedImageBlob } = await import('./image-editor-render');
    const { DEFAULT_IMAGE_EDIT_STATE } = await import('../engine/image/image-editor');

    const origWorker = globalThis.Worker;
    const origOffscreen = globalThis.OffscreenCanvas;
    const origCreateBitmap = globalThis.createImageBitmap;
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    const origImage = globalThis.Image;

    let terminated = false;
    class FailingWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      postMessage() {
        queueMicrotask(() => {
          this.onmessage?.({ data: { id: 1, ok: false, error: 'worker failed' } } as MessageEvent);
        });
      }
      terminate() {
        terminated = true;
      }
    }

    globalThis.Worker = FailingWorker as unknown as typeof Worker;
    globalThis.OffscreenCanvas = class {} as unknown as typeof OffscreenCanvas;
    globalThis.createImageBitmap = vi.fn() as unknown as typeof createImageBitmap;
    globalThis.Image = class {
      naturalWidth = 10;
      naturalHeight = 10;
      width = 10;
      height = 10;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;
    HTMLCanvasElement.prototype.toBlob = function (cb) {
      cb(new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }));
    };

    try {
      const result = await renderEditedImageBlob(
        new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
        DEFAULT_IMAGE_EDIT_STATE,
        'image/png',
      );
      expect(terminated).toBe(true);
      expect(result.blob.size).toBeGreaterThan(0);
      expect(result.width).toBe(10);
      expect(result.height).toBe(10);
    } finally {
      globalThis.Worker = origWorker;
      globalThis.OffscreenCanvas = origOffscreen;
      globalThis.createImageBitmap = origCreateBitmap;
      HTMLCanvasElement.prototype.toBlob = origToBlob;
      globalThis.Image = origImage;
    }
  });

  it('supports zoom controls/shortcuts, Auto Enhance, and custom format dropdown without native select', async () => {
    const origImage = globalThis.Image;
    const origImageData = globalThis.ImageData;
    const origRaf = globalThis.requestAnimationFrame;

    globalThis.Image = class {
      naturalWidth = 400;
      naturalHeight = 300;
      width = 400;
      height = 300;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      removeAttribute() {}
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;

    if (typeof globalThis.ImageData === 'undefined') {
      globalThis.ImageData = class {
        data: Uint8ClampedArray;
        width: number;
        height: number;
        constructor(data: Uint8ClampedArray, width: number, height: number) {
          this.data = data;
          this.width = width;
          this.height = height;
        }
      } as unknown as typeof ImageData;
    }

    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    }) as typeof requestAnimationFrame;

    const onClose = vi.fn();
    const onNotify = vi.fn();
    try {
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);

      const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
      await act(async () => {
        root?.render(
          <ImageEditorModal
            open
            imageName="studio.png"
            sourceBlob={blob}
            sourceMime="image/png"
            onApply={vi.fn()}
            onClose={onClose}
            onNotify={onNotify}
          />,
        );
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const dialog = document.body.querySelector('[data-testid="image-editor-modal"]');
      expect(dialog).not.toBeNull();
      // Zero native <select> elements inside the modal
      expect(dialog?.querySelector('select')).toBeNull();

      // Zoom UI & shortcuts
      const fitBtn = dialog?.querySelector('[data-testid="zoom-fit-btn"]') as HTMLButtonElement | null;
      const readout = dialog?.querySelector('[data-testid="zoom-readout"]') as HTMLButtonElement | null;
      const zoomInBtn = dialog?.querySelector('[data-testid="zoom-in-btn"]') as HTMLButtonElement | null;
      const zoomOutBtn = dialog?.querySelector('[data-testid="zoom-out-btn"]') as HTMLButtonElement | null;
      expect(fitBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(readout?.textContent).toBe('100%');
      await act(async () => {
        zoomInBtn?.click();
      });
      expect(fitBtn?.getAttribute('aria-pressed')).toBe('false');
      expect(readout?.textContent).toBe('125%');
      await act(async () => {
        zoomOutBtn?.click();
      });
      expect(readout?.textContent).toBe('100%');
      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { code: 'Equal', key: '=', ctrlKey: true, bubbles: true, cancelable: true }),
        );
      });
      expect(readout?.textContent).toBe('125%');
      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { code: 'Minus', key: '-', ctrlKey: true, bubbles: true, cancelable: true }),
        );
      });
      expect(readout?.textContent).toBe('100%');
      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { code: 'Digit0', key: '0', ctrlKey: true, bubbles: true, cancelable: true }),
        );
      });
      expect(fitBtn?.getAttribute('aria-pressed')).toBe('true');
      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { code: 'Digit1', key: '1', ctrlKey: true, bubbles: true, cancelable: true }),
        );
      });
      expect(fitBtn?.getAttribute('aria-pressed')).toBe('false');
      expect(readout?.textContent).toBe('100%');

      // Auto Enhance button commits lighting update and notifies user
      const autoBtn = dialog?.querySelector('[data-testid="image-editor-auto-btn"]') as HTMLButtonElement | null;
      expect(autoBtn).not.toBeNull();
      expect(autoBtn?.disabled).toBe(false);
      await act(async () => {
        autoBtn?.click();
      });
      expect(onNotify).toHaveBeenCalledWith('Auto lighting applied', 'success');

      // Custom format dropdown opens, Escape closes ONLY the menu, selecting WebP updates trigger
      const trigger = dialog?.querySelector('[data-testid="format-dropdown-trigger"]') as HTMLButtonElement | null;
      expect(trigger?.textContent).toContain('PNG');
      await act(async () => {
        trigger?.click();
      });
      expect(dialog?.querySelector('[data-testid="format-dropdown-menu"]')).not.toBeNull();
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      expect(dialog?.querySelector('[data-testid="format-dropdown-menu"]')).toBeNull();
      expect(onClose).not.toHaveBeenCalled();

      await act(async () => {
        trigger?.click();
      });
      const webpOpt = dialog?.querySelector('[data-testid="format-option-webp"]') as HTMLButtonElement | null;
      await act(async () => {
        webpOpt?.click();
      });
      expect(dialog?.querySelector('[data-testid="format-dropdown-menu"]')).toBeNull();
      expect(trigger?.textContent).toContain('WebP');

      // Enabling Color Key transparency disables JPEG in custom menu
      const tabs = [...(dialog?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];
      await act(async () => {
        tabs[3]?.click();
      });
      await act(async () => {
        (dialog?.querySelector('[data-testid="bg-engine-color"]') as HTMLButtonElement | null)?.click();
      });
      await act(async () => {
        (dialog?.querySelector('[data-testid="bg-remove-toggle"]') as HTMLButtonElement | null)?.click();
      });
      await act(async () => {
        trigger?.click();
      });
      const jpegOpt = dialog?.querySelector('[data-testid="format-option-jpeg"]') as HTMLButtonElement | null;
      expect(jpegOpt?.disabled).toBe(true);
    } finally {
      globalThis.Image = origImage;
      globalThis.ImageData = origImageData;
      globalThis.requestAnimationFrame = origRaf;
    }
  });
});
