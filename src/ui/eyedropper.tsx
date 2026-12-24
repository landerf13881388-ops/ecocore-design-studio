import { useEffect, useRef, useState } from 'react';
import { EyedropperIcon } from './icons';

/**
 * Pick Colour From Screen — the eyedropper.
 *
 * The WebView2 colour-input popup's own "pick from screen" button is dead in
 * the desktop shell (the popup renders, the button swallows the click and
 * nothing happens — the v51.8 report). So the affordance lives in the app:
 * a small pipette button next to every colour swatch opens a full-window
 * crosshair overlay that samples the pixel under the cursor live and commits
 * the colour on click. Escape or a right-click cancels.
 *
 * Sampling is deliberately self-contained instead of deferring to the
 * platform `EyeDropper` API: the API is unavailable in WebView2, and where it
 * does exist its permission prompt and whole-OS reach behave differently per
 * runtime. Reading our own stage canvas plus the DOM's computed colours keeps
 * the feature deterministic everywhere the app runs.
 */

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

/** `rgb(r, g, b)` / `rgba(r, g, b, a)` / `transparent`, as computed styles emit. */
export function parseCssColor(value: string): Rgb | null {
  const trimmed = value.trim().toLowerCase();
  if (trimmed === '' || trimmed === 'none' || trimmed === 'transparent') return null;
  const match = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(
    trimmed,
  );
  if (match === null) return null;
  return {
    r: Math.round(Number.parseFloat(match[1] ?? '0')),
    g: Math.round(Number.parseFloat(match[2] ?? '0')),
    b: Math.round(Number.parseFloat(match[3] ?? '0')),
    a: match[4] === undefined ? 1 : Number.parseFloat(match[4]),
  };
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const byte = (channel: number): string => Math.max(0, Math.min(255, channel)).toString(16).padStart(2, '0');
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

/**
 * One device pixel of the stage canvas under the cursor, via a 1×1 draw.
 * Returns `null` when the point is transparent (letting the caller fall
 * through to the DOM) or when the read fails (a tainted canvas in a test
 * sandbox, say).
 */
export function sampleCanvasPixel(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): string | null {
  const rect = canvas.getBoundingClientRect();
  if (
    rect.width <= 0 ||
    rect.height <= 0 ||
    clientX < rect.left ||
    clientX > rect.right ||
    clientY < rect.top ||
    clientY > rect.bottom
  ) {
    return null;
  }
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const off = document.createElement('canvas');
  off.width = 1;
  off.height = 1;
  const ctx = off.getContext('2d');
  if (ctx === null) return null;
  try {
    ctx.drawImage(
      canvas,
      (clientX - rect.left) * scaleX,
      (clientY - rect.top) * scaleY,
      Math.max(1, scaleX),
      Math.max(1, scaleY),
      0,
      0,
      1,
      1,
    );
    const { data } = ctx.getImageData(0, 0, 1, 1);
    const pixel: Rgb = { r: data[0] ?? 0, g: data[1] ?? 0, b: data[2] ?? 0, a: data[3] ?? 0 };
    return pixel.a === 0 ? null : rgbToHex(pixel);
  } catch {
    return null;
  }
}

/**
 * The nearest opaque CSS colour walking up from the element under the point.
 * The overlay suspends its own pointer events for the probe so
 * `elementFromPoint` sees the real content underneath.
 */
export function sampleDomColor(
  clientX: number,
  clientY: number,
  suspend: readonly HTMLElement[] = [],
): string | null {
  const suspended: readonly { element: HTMLElement; previous: string }[] = suspend.map(
    (element) => {
      const previous = element.style.pointerEvents;
      element.style.pointerEvents = 'none';
      return { element, previous };
    },
  );
  let node: Element | null;
  try {
    node = document.elementFromPoint(clientX, clientY);
  } finally {
    for (const entry of suspended) entry.element.style.pointerEvents = entry.previous;
  }
  while (node !== null) {
    let color: Rgb | null = null;
    try {
      color = parseCssColor(window.getComputedStyle(node).backgroundColor);
    } catch {
      color = null;
    }
    if (color !== null && color.a !== 0) return rgbToHex(color);
    node = node.parentElement;
  }
  return null;
}

/**
 * Colour at a screen point: the stage canvas pixel when the point is over
 * the canvas (the dominant case — the artwork itself), otherwise the DOM
 * colour behind the cursor (panels, chrome).
 */
export function sampleColorAtPoint(
  clientX: number,
  clientY: number,
  suspend: readonly HTMLElement[] = [],
): string | null {
  const canvas = document.querySelector('canvas.stage-canvas');
  if (canvas instanceof HTMLCanvasElement) {
    const pixel = sampleCanvasPixel(canvas, clientX, clientY);
    if (pixel !== null) return pixel;
  }
  return sampleDomColor(clientX, clientY, suspend);
}

export interface EyedropperOverlayProps {
  /** Commits the picked hex; a cancelled probe closes without calling. */
  readonly onPick: (hex: string) => void;
  readonly onCancel: () => void;
}

/**
 * The full-window crosshair layer. Lives at the document root of whatever
 * component opened it; pointer events never reach the app below while it is
 * up. The probe samples on move (rAF-coalesced) for the live chip and again
 * on the commit click.
 */
export function EyedropperOverlay({ onPick, onCancel }: EyedropperOverlayProps) {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<number | null>(null);
  const pendingRef = useRef<{ x: number; y: number } | null>(null);
  const [preview, setPreview] = useState<{ x: number; y: number; hex: string | null } | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onCancel]);

  useEffect(
    () => () => {
      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
    },
    [],
  );

  const sample = (x: number, y: number): void => {
    const overlay = overlayRef.current;
    const hex = sampleColorAtPoint(x, y, overlay === null ? [] : [overlay]);
    setPreview({ x, y, hex });
  };

  const scheduleSample = (x: number, y: number): void => {
    pendingRef.current = { x, y };
    if (frameRef.current !== null) return;
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null;
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending !== null) sample(pending.x, pending.y);
    });
  };

  return (
    <div
      ref={overlayRef}
      className="eyedropper-overlay"
      role="presentation"
      onPointerMove={(event) => scheduleSample(event.clientX, event.clientY)}
      onPointerDown={(event) => {
        if (event.button !== 0) {
          onCancel();
          return;
        }
        const hex = sampleColorAtPoint(
          event.clientX,
          event.clientY,
          overlayRef.current === null ? [] : [overlayRef.current],
        );
        if (hex !== null) onPick(hex);
        else onCancel();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      {preview === null ? null : (
        <div
          className="eyedropper-chip"
          style={{
            left: preview.x + 14 > window.innerWidth - 96 ? preview.x - 92 : preview.x + 14,
            top: preview.y + 14 > window.innerHeight - 40 ? preview.y - 46 : preview.y + 14,
          }}
        >
          <span
            className="eyedropper-chip-swatch"
            style={{ background: preview.hex ?? 'transparent' }}
          />
          <span className="eyedropper-chip-hex">{preview.hex ?? '—'}</span>
        </div>
      )}
    </div>
  );
}

export interface EyedropperButtonProps {
  /** The committed colour, as `#rrggbb`. */
  readonly onPick: (hex: string) => void;
  /** Tooltip / aria label; defaults to the English feature name. */
  readonly label?: string;
}

/**
 * The pipette button that opens the overlay. Self-contained: the open state
 * and the overlay mount live here, so a paint row only passes its commit
 * callback.
 */
export function EyedropperButton({ onPick, label = 'Pick Color From Screen' }: EyedropperButtonProps) {
  const [active, setActive] = useState(false);
  return (
    <>
      <button
        type="button"
        className={`eyedropper-btn${active ? ' is-active' : ''}`}
        title={label}
        aria-label={label}
        aria-pressed={active}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          setActive(true);
        }}
      >
        <EyedropperIcon size={13} />
      </button>
      {active ? (
        <EyedropperOverlay
          onPick={(hex) => {
            setActive(false);
            onPick(hex);
          }}
          onCancel={() => setActive(false)}
        />
      ) : null}
    </>
  );
}
