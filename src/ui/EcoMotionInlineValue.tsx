import { useEffect, useRef, useState } from 'react';
import type { MotionChannelValue, MotionPropertyChannel } from '../engine';
import { formatNumericDisplay } from './fields';

export interface EcoMotionInlineValueProps {
  readonly channel: MotionPropertyChannel;
  readonly value: MotionChannelValue | null;
  readonly locked?: boolean;
  readonly testId?: string;
  readonly ariaLabel: string;
  readonly onCommitNumeric: (nextStoredValue: number) => void;
  readonly onScrubStart?: () => void;
  readonly onScrubEnd?: () => void;
}

interface NumericChannelSpec {
  readonly unit: string;
  readonly scale: number; // display = stored * scale (e.g. opacity 0..1 -> 0..100%)
  readonly step: number;
  readonly min?: number;
  readonly max?: number;
}

function getNumericSpec(channel: MotionPropertyChannel): NumericChannelSpec | null {
  switch (channel) {
    case 'x':
    case 'y':
      return { unit: 'px', scale: 1, step: 1 };
    case 'width':
    case 'height':
      return { unit: 'px', scale: 1, step: 1, min: 1 };
    case 'rotation':
      return { unit: '°', scale: 1, step: 1 };
    case 'opacity':
      return { unit: '%', scale: 100, step: 1, min: 0, max: 100 };
    case 'cornerRadius':
      return { unit: 'px', scale: 1, step: 1, min: 0 };
    case 'strokeWidth':
      return { unit: 'px', scale: 1, step: 0.5, min: 0, max: 100 };
    case 'layerBlur':
    case 'backgroundBlur':
      return { unit: 'px', scale: 1, step: 0.5, min: 0, max: 120 };
    case 'textReveal':
      return { unit: '%', scale: 1, step: 1, min: 0, max: 100 };
    case 'letterSpacing':
      return { unit: 'px', scale: 1, step: 0.5, min: -20, max: 80 };
    case 'trimStart':
    case 'trimEnd':
      return { unit: '%', scale: 1, step: 1, min: 0, max: 100 };
    case 'trimOffset':
      return { unit: '°', scale: 1, step: 2 };
    default:
      return null;
  }
}

/**
 * Inline scrubbable value rendered directly inside timeline property rows.
 * Drag up/down to scrub (Shift = 10x, Alt = 0.1x) or click to type an exact value.
 */
export function EcoMotionInlineValue({
  channel,
  value,
  locked = false,
  testId,
  ariaLabel,
  onCommitNumeric,
  onScrubStart,
  onScrubEnd,
}: EcoMotionInlineValueProps) {
  const spec = getNumericSpec(channel);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [scrubbing, setScrubbing] = useState(false);
  const scrubRef = useRef<{
    readonly startY: number;
    readonly startDisplayVal: number;
    moved: boolean;
  } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const onCommitRef = useRef(onCommitNumeric);
  onCommitRef.current = onCommitNumeric;
  const onScrubStartRef = useRef(onScrubStart);
  onScrubStartRef.current = onScrubStart;
  const onScrubEndRef = useRef(onScrubEnd);
  onScrubEndRef.current = onScrubEnd;

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  useEffect(
    () => () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    },
    [],
  );

  if (spec === null || typeof value !== 'number') {
    if ((channel === 'fill' || channel === 'stroke') && typeof value === 'string') {
      return (
        <span className="em-tl-val is-readonly" data-testid={testId} title={value}>
          <span className="em-tl-val-swatch" style={{ backgroundColor: value }} aria-hidden="true" />
          <span>{value.toUpperCase()}</span>
        </span>
      );
    }
    return (
      <span className="em-tl-val is-readonly" data-testid={testId}>
        {channel === 'path' ? 'Path' : channel === 'shadow' ? 'Shadow' : '—'}
      </span>
    );
  }

  const displayVal = value * spec.scale;
  const formatted = formatNumericDisplay(displayVal);

  const clampDisplay = (v: number): number => {
    let out = v;
    if (spec.min !== undefined) out = Math.max(spec.min, out);
    if (spec.max !== undefined) out = Math.min(spec.max, out);
    return out;
  };

  const commitDisplay = (nextDisplay: number) => {
    const clamped = clampDisplay(nextDisplay);
    const stored = clamped / spec.scale;
    onCommitRef.current(Math.round(stored * 10000) / 10000);
  };

  if (editing) {
    return (
      <input
        ref={inputRef}
        type="text"
        inputMode="decimal"
        className="em-tl-val-input"
        data-testid={testId}
        aria-label={ariaLabel}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            const parsed = Number.parseFloat(draft.replace(/[^\d.+-]/g, ''));
            if (Number.isFinite(parsed)) {
              commitDisplay(parsed);
            }
            setEditing(false);
          } else if (e.key === 'Escape') {
            setEditing(false);
          }
        }}
        onBlur={() => {
          const parsed = Number.parseFloat(draft.replace(/[^\d.+-]/g, ''));
          if (Number.isFinite(parsed)) {
            commitDisplay(parsed);
          }
          setEditing(false);
        }}
      />
    );
  }

  return (
    <button
      type="button"
      className={`em-tl-val is-scrubbable${scrubbing ? ' is-scrubbing' : ''}${
        locked ? ' is-locked' : ''
      }`}
      data-testid={testId}
      aria-label={`${ariaLabel}: ${formatted}${spec.unit}`}
      disabled={locked}
      title={
        locked
          ? 'Layer is locked'
          : `Drag up/down to adjust ${ariaLabel} · Shift ×10 · Alt ×0.1 · Click to type`
      }
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        if (locked || e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        cleanupRef.current?.();
        scrubRef.current = {
          startY: e.clientY,
          startDisplayVal: displayVal,
          moved: false,
        };
        const onMove = (ev: PointerEvent) => {
          const st = scrubRef.current;
          if (st === null) return;
          const dy = st.startY - ev.clientY; // up = increase
          if (!st.moved && Math.abs(dy) < 3) return;
          if (!st.moved) {
            st.moved = true;
            setScrubbing(true);
            onScrubStartRef.current?.();
          }
          const mult = ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1;
          const delta = Math.round(dy * 0.5) * spec.step * mult;
          commitDisplay(st.startDisplayVal + delta);
        };
        const finish = (allowEdit: boolean) => {
          const st = scrubRef.current;
          scrubRef.current = null;
          setScrubbing(false);
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          cleanupRef.current = null;
          if (st !== null && st.moved) {
            onScrubEndRef.current?.();
          } else if (allowEdit && st !== null) {
            setDraft(formatted);
            setEditing(true);
          }
        };
        const onUp = () => finish(true);
        const onCancel = () => finish(false);
        cleanupRef.current = () => finish(false);
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
      }}
    >
      <span className="em-tl-val-num">{formatted}</span>
      <span className="em-tl-val-unit">{spec.unit}</span>
    </button>
  );
}
