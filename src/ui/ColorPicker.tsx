import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { hexToRgb } from '../engine';
import { HexField, NumberField } from './fields';
import { usePanelsI18n } from './i18n-panels';

/**
 * v52 — the app's own colour picker.
 *
 * The swatch used to open the WebView2 colour-input popup: a foreign dialog
 * whose look cannot match the app, whose extra features (system palettes,
 * "bind variables") mean nothing here, and whose own "pick from screen"
 * button is dead in the desktop shell — the report called for exactly one
 * working picker, built for this program. This popover replaces the native
 * popup outright: a saturation/value field, a hue slider, hex + RGB fields
 * sharing the Inspector's own primitives, the document's recent colours, and
 * live commits that ride the same rAF-coalesced path the native input used.
 */

export interface Hsv {
  /** Hue in degrees, 0..360. */
  readonly h: number;
  /** Saturation 0..1. */
  readonly s: number;
  /** Value (brightness) 0..1. */
  readonly v: number;
}

export function hsvToHex({ h, s, v }: Hsv): string {
  const c = v * s;
  const hp = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = v - c;
  const byte = (channel: number): string =>
    Math.round(Math.max(0, Math.min(1, channel + m)) * 255)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

export function hexToHsv(hex: string): Hsv {
  const rgb = hexToRgb(hex);
  if (rgb === null) return { h: 0, s: 0, v: 0 };
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

/* ------------------------------------------------------------ recents */

const RECENTS_KEY = 'studio.colorRecents.v1';
const RECENTS_LIMIT = 14;

/** The document's recently committed colours, newest first (best effort). */
export function readRecentColors(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENTS_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string').slice(0, RECENTS_LIMIT);
  } catch {
    return [];
  }
}

export function pushRecentColor(rawHex: string): void {
  const hex = rawHex.toUpperCase();
  const next = [hex, ...readRecentColors().filter((item) => item !== hex)].slice(0, RECENTS_LIMIT);
  try {
    window.localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    // Storage may be unavailable (privacy mode, sandboxed tests) — recents
    // are a convenience, never a requirement.
  }
}

/* ------------------------------------------------------------ popover */

export interface ColorPickerPopoverProps {
  /** The live colour, as `#rrggbb`. */
  readonly hex: string;
  /** Fires per drag frame — the host coalesces through rAF. */
  readonly onLive: (hex: string) => void;
  /** Fires for discrete commits (typed hex, RGB field, recent swatch). */
  readonly onCommit: (hex: string) => void;
  /** Closes the popover; the host unmounts it. */
  readonly onClose: () => void;
  /** The swatch element to anchor to. */
  readonly anchor: HTMLElement | null;
  /** Optional header slot rendered above the SV field (e.g. Solid / Gradient tabs). */
  readonly header?: React.ReactNode;
}

const POPOVER_WIDTH = 236;
const POPOVER_HEIGHT_ESTIMATE = 344;
const EDGE_GAP = 8;

/** A square in HSV space, saturation across, brightness down. */
export function ColorPickerPopover({
  hex,
  onLive,
  onCommit,
  onClose,
  anchor,
  header,
}: ColorPickerPopoverProps) {
  const { p } = usePanelsI18n();
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(hex));
  const derivedRef = useRef<string>(hsvToHex(hsv));
  const rootRef = useRef<HTMLDivElement | null>(null);
  const svRef = useRef<HTMLDivElement | null>(null);
  const hueRef = useRef<HTMLDivElement | null>(null);
  /** Canonical uppercase form of the live colour, for display and fields. */
  const hexUpper = hex.toUpperCase();

  // External changes (undo, eyedropper, another field) win over the local
  // HSV — unless the change IS our own live commit, which round-trips equal.
  useEffect(() => {
    if (hex.toUpperCase() !== derivedRef.current.toUpperCase()) {
      const next = hexToHsv(hex);
      derivedRef.current = hsvToHex(next);
      setHsv(next);
    }
  }, [hex]);

  const applyHsv = (next: Hsv): void => {
    setHsv(next);
    const hexNext = hsvToHex(next);
    derivedRef.current = hexNext;
    onLive(hexNext);
  };

  const commitHex = (next: string): void => {
    derivedRef.current = next.toUpperCase();
    setHsv(hexToHsv(next));
    onCommit(next);
  };

  // Escape closes; an outside pointerdown closes too — clicks on the popover
  // itself and on the anchoring swatch (its toggle) pass through.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    const onOutside = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (rootRef.current?.contains(target) === true) return;
      if (anchor?.contains(target) === true) return;
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onOutside, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onOutside, true);
    };
  }, [onClose, anchor]);

  // Recents read once per mount — the popover is short-lived, so a snapshot
  // is honest and keeps the grid from reshuffling under the cursor.
  const recents = useMemo(() => readRecentColors(), []);
  useEffect(
    () => () => {
      // Closing (committing) files the final colour into the recents strip.
      pushRecentColor(derivedRef.current);
    },
    [],
  );

  const dragFrom = (
    ref: React.RefObject<HTMLDivElement | null>,
    onPoint: (clientX: number, clientY: number) => void,
  ) => ({
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>): void => {
      const element = ref.current;
      if (element === null) return;
      event.preventDefault();
      // Pointer capture keeps the drag alive outside the pad; runtimes
      // without it (jsdom, odd WebViews) still drag while the cursor stays
      // inside, which the tests exercise.
      try {
        element.setPointerCapture(event.pointerId);
      } catch {
        // No capture support — ignore.
      }
      onPoint(event.clientX, event.clientY);
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>): void => {
      const element = ref.current;
      if (element === null) return;
      let captured = false;
      try {
        captured = element.hasPointerCapture(event.pointerId);
      } catch {
        captured = false;
      }
      if (!captured) return;
      onPoint(event.clientX, event.clientY);
    },
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>): void => {
      try {
        ref.current?.releasePointerCapture(event.pointerId);
      } catch {
        // Nothing captured — nothing to release.
      }
    },
  });

  const svPoint = (clientX: number, clientY: number): void => {
    const rect = svRef.current?.getBoundingClientRect();
    if (rect === undefined || rect.width === 0 || rect.height === 0) return;
    const s = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const v = 1 - Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    applyHsv({ ...hsv, s, v });
  };

  const huePoint = (clientX: number, _clientY: number): void => {
    const rect = hueRef.current?.getBoundingClientRect();
    if (rect === undefined || rect.width === 0) return;
    const t = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    applyHsv({ ...hsv, h: t * 360 });
  };

  const svDrag = dragFrom(svRef, svPoint);
  const hueDrag = dragFrom(hueRef, huePoint);

  const rgb = hexToRgb(hex) ?? { r: 0, g: 0, b: 0, a: 1 };
  const setRgbChannel = (channel: 'r' | 'g' | 'b', value: number): void => {
    const next = {
      r: Math.round(Math.max(0, Math.min(255, channel === 'r' ? value : rgb.r))),
      g: Math.round(Math.max(0, Math.min(255, channel === 'g' ? value : rgb.g))),
      b: Math.round(Math.max(0, Math.min(255, channel === 'b' ? value : rgb.b))),
    };
    commitHex(`#${toByte(next.r)}${toByte(next.g)}${toByte(next.b)}`);
  };

  // Anchor below the swatch, aligned to its right edge (the Inspector hugs
  // the window's right side); flip above and clamp inside the viewport.
  let left = EDGE_GAP;
  let top = EDGE_GAP;
  if (anchor !== null) {
    const rect = anchor.getBoundingClientRect();
    left = rect.right - POPOVER_WIDTH;
    top = rect.bottom + 6;
    if (top + POPOVER_HEIGHT_ESTIMATE > window.innerHeight - EDGE_GAP) {
      top = rect.top - POPOVER_HEIGHT_ESTIMATE - 6;
    }
    left = Math.min(Math.max(EDGE_GAP, left), window.innerWidth - POPOVER_WIDTH - EDGE_GAP);
    top = Math.max(EDGE_GAP, top);
  }

  return createPortal(
    <div
      ref={rootRef}
      className="color-picker"
      role="dialog"
      aria-label={p.pcColorPicker}
      style={{ left, top, width: POPOVER_WIDTH }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {header ?? null}
      <div
        ref={svRef}
        className="color-picker-sv"
        style={{ background: `hsl(${hsv.h} 100% 50%)` }}
        {...svDrag}
        data-testid="color-picker-sv"
      >
        <div className="color-picker-sv-white" />
        <div className="color-picker-sv-black" />
        <div
          className="color-picker-sv-thumb"
          style={{
            left: `${hsv.s * 100}%`,
            top: `${(1 - hsv.v) * 100}%`,
            background: hsvToHex(hsv),
          }}
        />
      </div>
      <div ref={hueRef} className="color-picker-hue" {...hueDrag} data-testid="color-picker-hue">
        <div
          className="color-picker-hue-thumb"
          style={{ left: `${(((hsv.h % 360) + 360) % 360) / 360 * 100}%` }}
        />
      </div>
      <div className="color-picker-preview">
        <span className="color-picker-preview-chip" style={{ background: hexUpper }} />
        <HexField value={hexUpper} label="Color hex" onCommit={commitHex} />
      </div>
      <div className="color-picker-rgb">
        <NumberField value={rgb.r} label="Red" min={0} max={255} onCommit={(r) => setRgbChannel('r', r)} />
        <NumberField value={rgb.g} label="Green" min={0} max={255} onCommit={(g) => setRgbChannel('g', g)} />
        <NumberField value={rgb.b} label="Blue" min={0} max={255} onCommit={(b) => setRgbChannel('b', b)} />
      </div>
      {recents.length === 0 ? null : (
        <div className="color-picker-recents" data-testid="color-picker-recents">
          {recents.map((recent) => (
            <button
              key={recent}
              type="button"
              className="color-picker-recent"
              style={{ background: recent }}
              title={recent}
              aria-label={`Recent colour ${recent}`}
              onClick={() => commitHex(recent)}
            />
          ))}
        </div>
      )}
    </div>,
    document.body,
  );
}

const toByte = (value: number): string =>
  Math.round(Math.max(0, Math.min(255, value)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
