import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { DocumentStore } from '../engine';
import { hexForPicker, normalizeHex } from '../engine';
import { TrashIcon } from './icons';
import { EyedropperButton } from './eyedropper';
import { ColorPickerPopover } from './ColorPicker';

/**
 * Shared paint/number field primitives, extracted from the Inspector so the
 * gradient editor composes the exact same controls — one look, one behaviour,
 * one place that fixes them.
 */

/**
 * Keys that must never reach the browser's own text undo: inside a paint
 * field, `Ctrl+Z` belongs to the document. The handler only stops the default
 * (native text undo) — the event still bubbles to the app's history shortcut.
 */
export function blockNativeTextUndo(event: React.KeyboardEvent<HTMLInputElement>): void {
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && (key === 'z' || key === 'y')) {
    event.preventDefault();
  }
}

/** --------------------------------------------------------------------------
 * v40 — scrub drag for numeric fields
 *
 * Every number field in the Inspector can be dragged vertically to change its
 * value (mouse up = increase, mouse down = decrease), the way Figma and
 * Chrome DevTools do it: no clicking, no keyboard. A plain click (≤3px of
 * travel) still focuses the field for typing; a drag takes over and commits
 * live. Shift = ×10 coarse, Alt = ×0.1 fine.
 */

/** Pointer travel before a press turns into a scrub instead of a click. */
const SCRUB_THRESHOLD_PX = 3;

/** The undo-spanning contract a scrubbing field asks its host panel for. */
export interface ScrubBatch {
  /** Opens one store transaction that every scrub tick folds into. */
  readonly begin: (label: string) => void;
  /** Closes it — the whole gesture becomes a single Ctrl+Z. */
  readonly end: () => void;
}

/** Provided once per panel; fields scrub without it (no batching) when absent. */
export const ScrubBatchContext = createContext<ScrubBatch | null>(null);

/**
 * The host side of the scrub contract: opens one store transaction when a
 * drag starts and commits it when the drag ends. The store's transactions are
 * depth-counted, so a scrub that interleaves with a `usePaintEdits` burst (or
 * any other open transaction) still folds into exactly one history entry —
 * whoever closes the outermost level flushes it.
 */
export function useScrubTransactions(store: DocumentStore): ScrubBatch {
  const openRef = useRef(false);
  const begin = useCallback(
    (label: string) => {
      if (openRef.current) return;
      openRef.current = true;
      store.beginTransaction(label);
    },
    [store],
  );
  const end = useCallback(() => {
    if (!openRef.current) return;
    openRef.current = false;
    store.commitTransaction();
  }, [store]);
  // A panel unmount mid-scrub must never leave a transaction dangling.
  useEffect(
    () => () => {
      if (openRef.current) {
        openRef.current = false;
        store.commitTransaction();
      }
    },
    [store],
  );
  return useMemo(() => ({ begin, end }), [begin, end]);
}

interface ScrubController {
  /** Attach to the field wrapper's `onPointerDown` (covers input + suffix). */
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
}

interface ScrubFieldOptions {
  /** Live document value; `null` for Mixed fields (scrubs from 0). */
  readonly value: number | null;
  /** The draft text the field is showing (used as the drag's base value). */
  readonly draft: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  /** aria label — also the undo label when no `scrubLabel` is given. */
  readonly label: string;
  /** Undo-friendly label for the gesture ("Move", "Change fill", …). */
  readonly scrubLabel?: string | undefined;
  readonly onCommit: (value: number) => void;
  /** Stops the field's prop-sync from fighting the scrub display. */
  readonly onScrubStart: () => void;
  /** Shows the live value in the input while dragging. */
  readonly onScrubDisplay: (text: string) => void;
  /** Focus state of the underlying input, so scrub can take it over. */
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
}

/**
 * One scrub gesture per field. The pointerdown handler is attached to the
 * field's wrapper span, so the whole pill (input + suffix) drags. Native
 * focusing is suppressed with `preventDefault()`; a click that never crosses
 * the threshold re-creates it manually (`focus()` + `select()`), so typing
 * works exactly as before.
 *
 * The value math is ABSOLUTE from the gesture's start value, and the commit
 * closures frozen at pointerdown keep that same reference frame — the same
 * snapshot discipline the canvas drags use — so stale-render closures stay
 * correct tick after tick.
 */
function useNumberScrub(options: ScrubFieldOptions): ScrubController {
  const batch = useContext(ScrubBatchContext);
  const { inputRef } = options;
  // Everything the window listeners need, refreshed every render, so the
  // gesture always commits through the closure it started with.
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const batchRef = useRef<ScrubBatch | null>(batch);
  batchRef.current = batch;

  return useMemo(() => {
    const onPointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
      if (event.button !== 0) return;
      const input = inputRef.current;
      const opts = optionsRef.current;
      if (input === null || input === undefined) return;
      // No native focus and no text selection: a click (no travel) gets them
      // back manually on release, a drag owns the gesture instead.
      event.preventDefault();
      const parsedBase = Number.parseFloat(opts.draft);
      const base = Number.isFinite(parsedBase)
        ? parsedBase
        : opts.value === null
          ? 0
          : opts.value;
      const state = {
        startY: event.clientY,
        base,
        scrubbing: false,
        lastSent: base,
      };
      const wrapper = input.closest<HTMLElement>('.paint-num') ?? input;

      const finish = (commitFocus: boolean): void => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        wrapper.classList.remove('scrubbing');
        if (state.scrubbing) {
          batchRef.current?.end();
        } else if (commitFocus) {
          // Plain click: reproduce the focus+select the preventDefault ate.
          input.focus();
          input.select();
        }
      };
      const onUp = (): void => finish(true);
      const onCancel = (): void => finish(false);
      const onMove = (move: PointerEvent): void => {
        const current = optionsRef.current;
        const dy = state.startY - move.clientY; // up = increase
        if (!state.scrubbing) {
          if (Math.abs(dy) < SCRUB_THRESHOLD_PX) return;
          state.scrubbing = true;
          batchRef.current?.begin(current.scrubLabel ?? current.label);
          wrapper.classList.add('scrubbing');
          current.onScrubStart();
          input.blur();
        }
        const multiplier = move.altKey ? 0.1 : move.shiftKey ? 10 : 1;
        // Fine drags quantise to a tenth of the step; normal and coarse keep
        // the step's own granularity (integers for px fields).
        const granularity = current.step * (move.altKey ? 0.1 : 1);
        const raw = state.base + dy * current.step * multiplier;
        const quantized = granularity > 0 ? Math.round(raw / granularity) * granularity : raw;
        const next = Math.min(current.max, Math.max(current.min, Number(quantized.toFixed(4))));
        if (next === state.lastSent) return;
        state.lastSent = next;
        current.onScrubDisplay(String(next));
        try {
          current.onCommit(next);
        } catch (error) {
          // A rejected value must not leave the scrub transaction dangling.
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          wrapper.classList.remove('scrubbing');
          batchRef.current?.end();
          throw error;
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    };
    return { onPointerDown };
    // The handlers read live values through optionsRef/batchRef/inputRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputRef]);
}

/** Shared hint shown on every scrub field. */
const SCRUB_HINT = 'Drag up/down to adjust · Shift ×10 · Alt ×0.1';

/**
 * A hex field that commits only complete colours, so a half-typed `#3b6`
 * stays in the input instead of flickering the document. The field follows
 * the node when the value changes from elsewhere (undo, another selection)
 * while keeping whatever the user is still typing.
 */
export function HexField({
  value,
  label,
  onCommit,
}: {
  readonly value: string;
  readonly label: string;
  readonly onCommit: (hex: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const focusedRef = useRef(false);
  /** The last text we sent to the store, to tell our own commits from undo. */
  const sentRef = useRef(value);
  useEffect(() => {
    if (!focusedRef.current || value !== sentRef.current) {
      setDraft(value);
      sentRef.current = value;
    }
  }, [value]);
  return (
    <input
      className="paint-hex"
      aria-label={label}
      value={draft}
      spellCheck={false}
      autoComplete="off"
      onFocus={() => {
        focusedRef.current = true;
      }}
      onKeyDown={blockNativeTextUndo}
      onChange={(event) => {
        setDraft(event.target.value);
        const hex = normalizeHex(event.target.value);
        if (hex !== null) {
          sentRef.current = hex;
          onCommit(hex);
        }
      }}
      onBlur={() => {
        focusedRef.current = false;
        setDraft(normalizeHex(draft) ?? value);
      }}
    />
  );
}

/**
 * Formats numeric values cleanly for Inspector inputs (max 2 decimal places,
 * no `-0`, no IEEE float noise like `1072.800048828125`).
 */
export function formatNumericDisplay(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 100) / 100;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** A compact numeric field that commits as you type, with the unit inline. */
export function NumberField({
  value,
  label,
  prefix,
  suffix,
  min,
  max,
  step = 1,
  scrubLabel,
  onCommit,
  disabled = false,
  title,
  onEditStart,
  onEditEnd,
  onEditCancel,
}: {
  readonly value: number;
  readonly label: string;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  /** Undo label for a drag gesture ("Move", "Change fill", …). */
  readonly scrubLabel?: string | undefined;
  readonly onCommit: (value: number) => void;
  /** v53.1: read-only display for values the layout engine owns (in-flow X/Y). */
  readonly disabled?: boolean;
  /** Optional tooltip override (defaults to the scrub hint). */
  readonly title?: string | undefined;
  /** Optional outer-transaction lifecycle for typed edits. */
  readonly onEditStart?: (() => void) | undefined;
  readonly onEditEnd?: (() => void) | undefined;
  readonly onEditCancel?: (() => void) | undefined;
}) {
  const formattedValue = formatNumericDisplay(value);
  const [draft, setDraft] = useState(formattedValue);
  const focusedRef = useRef(false);
  const editingRef = useRef(false);
  const cancelPendingRef = useRef(false);
  const initialDraftRef = useRef(formattedValue);
  const inputRef = useRef<HTMLInputElement | null>(null);
  /** The last text we sent to the store, to tell our own commits from undo. */
  const sentRef = useRef(formattedValue);
  useEffect(() => {
    const next = formatNumericDisplay(value);
    if (!focusedRef.current || next !== sentRef.current) {
      setDraft(next);
      sentRef.current = next;
    }
  }, [value]);
  const scrub = useNumberScrub({
    value,
    draft,
    min,
    max,
    step,
    label,
    scrubLabel,
    onCommit,
    inputRef,
    onScrubStart: () => {
      focusedRef.current = false;
    },
    onScrubDisplay: (text) => setDraft(text),
  });
  return (
    <span
      className={`paint-num${disabled ? ' is-disabled' : ''}`}
      onPointerDown={disabled ? undefined : scrub.onPointerDown}
      title={disabled ? title : SCRUB_HINT}
    >
      {prefix !== undefined ? (
        <span className="paint-num-prefix" aria-hidden="true">
          {prefix}
        </span>
      ) : null}
      <input
        ref={inputRef}
        className="paint-num-input"
        aria-label={label}
        aria-readonly={disabled}
        type="number"
        inputMode="decimal"
        value={draft}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onFocus={() => {
          focusedRef.current = true;
          if (!editingRef.current) {
            editingRef.current = true;
            cancelPendingRef.current = false;
            initialDraftRef.current = formatNumericDisplay(value);
            onEditStart?.();
          }
        }}
        onKeyDown={(event) => {
          blockNativeTextUndo(event);
          if (event.key === 'Escape' && editingRef.current) {
            event.preventDefault();
            event.stopPropagation();
            editingRef.current = false;
            cancelPendingRef.current = true;
            onEditCancel?.();
            setDraft(initialDraftRef.current);
            sentRef.current = initialDraftRef.current;
            event.currentTarget.blur();
            return;
          }
          if (event.key === 'Enter' && editingRef.current) {
            event.preventDefault();
            editingRef.current = false;
            onEditEnd?.();
            event.currentTarget.blur();
          }
        }}
        onChange={(event) => {
          if (disabled) return;
          setDraft(event.target.value);
          const parsed = Number.parseFloat(event.target.value);
          if (Number.isFinite(parsed)) {
            const clamped = Math.min(max, Math.max(min, parsed));
            sentRef.current = formatNumericDisplay(clamped);
            onCommit(clamped);
          }
        }}
        onBlur={() => {
          focusedRef.current = false;
          if (cancelPendingRef.current) {
            cancelPendingRef.current = false;
            setDraft(initialDraftRef.current);
            sentRef.current = initialDraftRef.current;
            return;
          }
          if (editingRef.current) {
            editingRef.current = false;
            onEditEnd?.();
          }
          setDraft(formatNumericDisplay(value));
        }}
      />
      {suffix === undefined ? null : <span className="paint-num-suffix">{suffix}</span>}
    </span>
  );
}

/**
 * A spacing field for smart distribute: shows the common gap between the
 * selected layers, or an empty "Mixed" placeholder when the gaps differ.
 * It commits on Enter or blur — one transaction per edit, not per keystroke
 * — and accepts negative gaps (overlapping layers), like Figma.
 */
export function SpacingField({
  label,
  value,
  scrubLabel,
  onCommit,
}: {
  readonly label: string;
  /** The current common gap in px; null when the selection's gaps differ. */
  readonly value: number | null;
  /** Undo label for a drag gesture. */
  readonly scrubLabel?: string | undefined;
  readonly onCommit: (gap: number) => void;
}) {
  const [draft, setDraft] = useState(value === null ? '' : formatNumericDisplay(value));
  const focusedRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const sentRef = useRef(value);
  useEffect(() => {
    if (!focusedRef.current || value !== sentRef.current) {
      setDraft(value === null ? '' : formatNumericDisplay(value));
      sentRef.current = value;
    }
  }, [value]);
  const commit = (): void => {
    const parsed = Number.parseFloat(draft);
    if (Number.isFinite(parsed) && parsed !== value) onCommit(parsed);
  };
  const scrub = useNumberScrub({
    value,
    draft,
    min: -1000000,
    max: 1000000,
    step: 1,
    label,
    scrubLabel,
    onCommit,
    inputRef,
    onScrubStart: () => {
      focusedRef.current = false;
    },
    onScrubDisplay: (text) => setDraft(text),
  });
  return (
    <span className="paint-num spacing-num" onPointerDown={scrub.onPointerDown} title={SCRUB_HINT}>
      <input
        ref={inputRef}
        className="paint-num-input"
        aria-label={label}
        type="number"
        inputMode="decimal"
        step={1}
        placeholder={value === null ? 'Mixed' : undefined}
        value={draft}
        onFocus={() => {
          focusedRef.current = true;
        }}
        onKeyDown={(event) => {
          blockNativeTextUndo(event);
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
            event.currentTarget.blur();
          }
        }}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          focusedRef.current = false;
          commit();
          setDraft(value === null ? '' : formatNumericDisplay(value));
          sentRef.current = value;
        }}
      />
      <span className="paint-num-suffix">px</span>
    </span>
  );
}

/**
 * A numeric field for a property shared by several selected layers: shows the
 * common value, or an empty "Mixed" placeholder when the selection's values
 * differ. Commits on Enter or blur — one transaction per edit — and clamps
 * into range, exactly like `SpacingField` but for any property (fill
 * opacity, stroke width, corner radius, …).
 */
export function MixedNumberField({
  value,
  label,
  suffix,
  min,
  max,
  step = 1,
  scrubLabel,
  onCommit,
}: {
  /** The selection's common value, or `null` when the values differ. */
  readonly value: number | null;
  readonly label: string;
  readonly suffix?: string;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  /** Undo label for a drag gesture ("Change corner radius", …). */
  readonly scrubLabel?: string | undefined;
  readonly onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(value === null ? '' : formatNumericDisplay(value));
  const focusedRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!focusedRef.current) {
      setDraft(value === null ? '' : formatNumericDisplay(value));
    }
  }, [value]);
  const commit = (): void => {
    const parsed = Number.parseFloat(draft);
    if (Number.isFinite(parsed)) {
      onCommit(Math.min(max, Math.max(min, parsed)));
    }
  };
  const scrub = useNumberScrub({
    value,
    draft,
    min,
    max,
    step,
    label,
    scrubLabel,
    onCommit,
    inputRef,
    onScrubStart: () => {
      focusedRef.current = false;
    },
    onScrubDisplay: (text) => setDraft(text),
  });
  return (
    <span className="paint-num spacing-num" onPointerDown={scrub.onPointerDown} title={SCRUB_HINT}>
      <input
        ref={inputRef}
        className="paint-num-input"
        aria-label={label}
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        placeholder={value === null ? 'Mixed' : undefined}
        value={draft}
        onFocus={() => {
          focusedRef.current = true;
        }}
        onKeyDown={(event) => {
          blockNativeTextUndo(event);
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
            event.currentTarget.blur();
          }
        }}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          focusedRef.current = false;
          commit();
          setDraft(value === null ? '' : formatNumericDisplay(value));
        }}
      />
      {suffix === undefined ? null : <span className="paint-num-suffix">{suffix}</span>}
    </span>
  );
}

/**
 * Reusable custom colour swatch + popover trigger. Replaces all native
 * `<input type="color">` pickers so single-selection paints, multi-selection
 * swatches, and bound colour variables share one consistent HSV picker.
 */
export function ColorSwatchPicker({
  hex,
  swatch,
  label,
  isMixed = false,
  className,
  testId,
  onColor,
}: {
  readonly hex: string;
  readonly swatch?: string | undefined;
  readonly label: string;
  readonly isMixed?: boolean | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
  readonly onColor: (hex: string) => void;
}) {
  const onColorRef = useRef(onColor);
  onColorRef.current = onColor;
  const pendingColorRef = useRef<string | null>(null);
  const rafRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    },
    [],
  );
  const handlePickerInput = (next: string): void => {
    pendingColorRef.current = next;
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      const pending = pendingColorRef.current;
      pendingColorRef.current = null;
      if (pending !== null) onColorRef.current(pending);
    });
  };
  const commitColor = (next: string): void => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    pendingColorRef.current = null;
    onColorRef.current(next);
  };
  const [pickerOpen, setPickerOpen] = useState(false);
  const swatchRef = useRef<HTMLDivElement | null>(null);
  return (
    <>
      <div
        className={className === undefined ? 'paint-swatch' : `paint-swatch ${className}`}
        ref={swatchRef}
        title={label}
      >
        <span
          className={`paint-swatch-chip${isMixed ? ' is-mixed' : ''}`}
          style={isMixed ? undefined : { background: swatch ?? hexForPicker(hex) }}
        />
        <button
          type="button"
          className="paint-swatch-hit"
          data-testid={testId}
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={pickerOpen}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            setPickerOpen((open) => !open);
          }}
        />
      </div>
      {pickerOpen ? (
        <ColorPickerPopover
          hex={hexForPicker(hex)}
          anchor={swatchRef.current}
          onLive={handlePickerInput}
          onCommit={commitColor}
          onClose={() => setPickerOpen(false)}
        />
      ) : null}
    </>
  );
}

/**
 * One paint line: swatch + custom colour picker + eyedropper + hex + optional
 * extra controls (opacity / stroke width) + optional remove button.
 */
export function PaintRow({
  hex,
  swatch,
  label,
  testId,
  onColor,
  onRemove,
  children,
}: {
  /** The document's colour value, as typed into the hex field. */
  readonly hex: string;
  /** CSS for the swatch: the same colour with its opacity folded in. */
  readonly swatch: string;
  readonly label: string;
  readonly testId?: string | undefined;
  readonly onColor: (hex: string) => void;
  /** Omitted for paints that can't be absent (a text node always has ink). */
  readonly onRemove?: () => void;
  readonly children?: React.ReactNode;
}) {
  return (
    <div className="paint-row">
      <ColorSwatchPicker
        hex={hex}
        swatch={swatch}
        label={`${label} colour`}
        testId={testId}
        onColor={onColor}
      />
      <EyedropperButton onPick={onColor} />
      <HexField value={hexForPicker(hex)} label={`${label} hex`} onCommit={onColor} />
      {children}
      {onRemove === undefined ? null : (
        <button
          type="button"
          className="paint-remove"
          title={`Remove ${label.toLowerCase()}`}
          aria-label={`Remove ${label.toLowerCase()}`}
          onClick={onRemove}
        >
          <TrashIcon size={15} />
        </button>
      )}
    </div>
  );
}
