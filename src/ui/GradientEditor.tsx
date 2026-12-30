import { useContext, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { GradientPaint, GradientStop, Size } from '../engine';
import {
  DEFAULT_LINEAR_GRADIENT,
  DEFAULT_RADIAL_GRADIENT,
  gradientPreviewCss,
  linearAngleDeg,
  linearEndpointsFromAngleDeg,
  sampleGradientColor,
  sortedGradientStops,
  stopCss,
} from '../engine';
import { NumberField, PaintRow, ScrubBatchContext } from './fields';
import { TrashIcon } from './icons';
import { usePanelsI18n } from './i18n-panels';

/**
 * The gradient fill editor: type (linear/radial), the linear angle or radial
 * radius, and the stop strip — click the strip to add a stop at that spot,
 * click a handle to select it, drag a handle to move it, then edit its
 * colour, position and alpha.
 *
 * Every change is one `onChange` with a fresh paint; the owner decides how it
 * reaches the store (the inspector batches it into the fill transaction).
 * A handle drag folds into one undo entry via the panel's scrub contract
 * (`ScrubBatchContext`): the transaction opens on the first moved pixel and
 * closes on release, so the whole gesture is a single Ctrl+Z.
 */

const MAX_STOPS = 16;
/** Radial radius bounds, percent of the box diagonal. */
const MIN_RADIUS_PERCENT = 1;
const MAX_RADIUS_PERCENT = 400;

export function GradientEditor({
  paint,
  size,
  onChange,
}: {
  readonly paint: GradientPaint;
  /** The node's box; the fraction space the gradient geometry lives in. */
  readonly size: Size;
  readonly onChange: (next: GradientPaint) => void;
}) {
  const { p } = usePanelsI18n();
  const sorted = sortedGradientStops(paint.stops);
  // Track selection by index in `sorted` rather than object identity (`===`).
  // Parents that clone stops (e.g. JSON clone, EcoMotion channel evaluation,
  // undo/redo) replace every stop object on every tick; index-based selection
  // stays locked on the active stop and updates its index whenever a position
  // edit crosses another stop.
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const safeSelectedIndex =
    sorted.length === 0 ? -1 : Math.max(0, Math.min(selectedIndex, sorted.length - 1));
  const selectedStop = safeSelectedIndex >= 0 ? (sorted[safeSelectedIndex] ?? null) : null;

  // v42 — drag a stop handle along the strip. Pointer-move commits live, and
  // burst moves between renders chain through `stopsRef`, so nothing is lost
  // when two ticks land inside one frame.
  const batch = useContext(ScrubBatchContext);
  const paintRef = useRef(paint);
  paintRef.current = paint;
  const stopsRef = useRef<readonly GradientStop[]>(paint.stops);
  stopsRef.current = paint.stops;
  const selectedIndexRef = useRef<number>(safeSelectedIndex);
  selectedIndexRef.current = safeSelectedIndex;
  /** The strip wrap is the coordinate space the handles are positioned in. */
  const stripRef = useRef<HTMLDivElement | null>(null);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const dragRef = useRef<{
    sortedIndex: number;
    pointerId: number;
    moved: boolean;
  } | null>(null);

  const selectIndex = (index: number): void => {
    selectedIndexRef.current = index;
    setSelectedIndex(index);
  };

  const commitStops = (stops: readonly GradientStop[], nextSelectedIndex: number): void => {
    stopsRef.current = stops;
    selectIndex(nextSelectedIndex);
    onChange({ ...paintRef.current, stops });
  };

  const patchStopAt = (targetSortedIndex: number, patch: Partial<GradientStop>): number => {
    const currentSorted = sortedGradientStops(stopsRef.current);
    const target = currentSorted[targetSortedIndex];
    if (target === undefined) return -1;
    const next: GradientStop = { ...target, ...patch };
    let replaced = false;
    const nextStops = stopsRef.current.map((candidate) => {
      if (!replaced && candidate === target) {
        replaced = true;
        return next;
      }
      return candidate;
    });
    const nextSorted = sortedGradientStops(nextStops);
    const nextIdx = nextSorted.indexOf(next);
    const resolvedIdx = nextIdx >= 0 ? nextIdx : Math.max(0, Math.min(targetSortedIndex, nextSorted.length - 1));
    commitStops(nextStops, resolvedIdx);
    return resolvedIdx;
  };

  const removeStopAt = (targetSortedIndex: number): void => {
    const currentSorted = sortedGradientStops(stopsRef.current);
    if (currentSorted.length <= 2) return;
    const target = currentSorted[targetSortedIndex];
    if (target === undefined) return;
    let removed = false;
    const remaining = stopsRef.current.filter((candidate) => {
      if (!removed && candidate === target) {
        removed = true;
        return false;
      }
      return true;
    });
    if (remaining.length === 0) return;
    commitStops(remaining, Math.max(0, Math.min(targetSortedIndex, remaining.length - 1)));
  };

  const addStopAt = (fraction: number): void => {
    if (stopsRef.current.length >= MAX_STOPS) return;
    const position = Math.round(Math.max(0, Math.min(1, fraction)) * 1000) / 1000;
    const sample = sampleGradientColor(stopsRef.current, position);
    const stop: GradientStop = { position, color: sample.color, alpha: sample.alpha };
    const nextStops = [...stopsRef.current, stop];
    const nextSorted = sortedGradientStops(nextStops);
    const nextIdx = nextSorted.indexOf(stop);
    commitStops(nextStops, nextIdx >= 0 ? nextIdx : 0);
  };

  const switchType = (type: 'linear' | 'radial'): void => {
    if (paint.gradient.type === type) return;
    onChange({
      ...paint,
      gradient: type === 'linear' ? { ...DEFAULT_LINEAR_GRADIENT } : { ...DEFAULT_RADIAL_GRADIENT },
    });
  };

  const onHandlePointerDown =
    (index: number) =>
    (event: ReactPointerEvent<HTMLButtonElement>): void => {
      if (event.button !== 0) return;
      event.preventDefault();
      selectIndex(index);
      dragRef.current = { sortedIndex: index, pointerId: event.pointerId, moved: false };
      // Capture keeps the gesture alive when the cursor outruns the handle;
      // jsdom (tests) has no capture — the listeners there still work.
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* no pointer capture available */
      }
    };

  const onHandlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    const wrap = stripRef.current;
    if (wrap === null) return;
    const rect = wrap.getBoundingClientRect();
    if (rect.width <= 0) return;
    const position =
      Math.round(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * 1000) /
      1000;
    const currentSorted = sortedGradientStops(stopsRef.current);
    const current = currentSorted[drag.sortedIndex];
    if (current === undefined || current.position === position) return;
    if (!drag.moved) {
      drag.moved = true;
      setDraggingIndex(drag.sortedIndex);
      // One transaction for the whole gesture: every live commit folds in.
      batch?.begin('Change fill');
    }
    const nextIdx = patchStopAt(drag.sortedIndex, { position });
    if (nextIdx >= 0) {
      drag.sortedIndex = nextIdx;
      setDraggingIndex(nextIdx);
    }
  };

  const endHandleDrag = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDraggingIndex(null);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* nothing captured */
    }
    if (drag.moved) batch?.end();
  };

  const gradient = paint.gradient;
  const isLinear = gradient.type === 'linear';
  const angle = isLinear ? Math.round(linearAngleDeg(gradient, size)) : 0;
  const radiusPercent = isLinear ? 0 : Math.round(gradient.radius * 100);

  return (
    <div className="gradient-editor" data-testid="gradient-editor">
      <div className="gradient-editor-row">
        <select
          className="insp-select gradient-type"
          aria-label={p.pcGradientType}
          value={gradient.type}
          onChange={(event) => switchType(event.target.value as 'linear' | 'radial')}
        >
          <option value="linear">{p.pcLinear}</option>
          <option value="radial">{p.pcRadial}</option>
        </select>
        {isLinear ? (
          <NumberField
            value={angle}
            label="Gradient angle"
            scrubLabel="Change fill"
            suffix="°"
            min={0}
            max={360}
            onCommit={(degrees) =>
              onChange({
                ...paint,
                gradient: {
                  type: 'linear',
                  ...linearEndpointsFromAngleDeg(degrees, size),
                },
              })
            }
          />
        ) : (
          <NumberField
            value={radiusPercent}
            label="Gradient radius"
            scrubLabel="Change fill"
            suffix="%"
            min={MIN_RADIUS_PERCENT}
            max={MAX_RADIUS_PERCENT}
            onCommit={(percent) =>
              onChange({
                ...paint,
                gradient: {
                  type: 'radial',
                  center: { ...gradient.center },
                  radius: Math.max(MIN_RADIUS_PERCENT, Math.min(MAX_RADIUS_PERCENT, percent)) / 100,
                },
              })
            }
          />
        )}
      </div>

      <div className="gradient-strip-wrap" ref={stripRef}>
        <div
          className="gradient-strip"
          data-testid="gradient-strip"
          style={{ background: gradientPreviewCss(paint.stops) }}
          title={p.pcAddStop}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            if (rect.width <= 0) return;
            addStopAt((event.clientX - rect.left) / rect.width);
          }}
        />
        {sorted.map((stop, index) => {
          const isSelected = index === safeSelectedIndex;
          const dragging = draggingIndex === index;
          const classes = [
            'gradient-stop',
            isSelected ? 'selected' : '',
            dragging ? 'dragging' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <button
              key={index}
              type="button"
              className={classes}
              style={{ left: `${stop.position * 100}%` }}
              aria-label={`Colour stop at ${Math.round(stop.position * 100)}%`}
              aria-pressed={isSelected}
              onPointerDown={onHandlePointerDown(index)}
              onPointerMove={onHandlePointerMove}
              onPointerUp={endHandleDrag}
              onPointerCancel={endHandleDrag}
              onClick={() => selectIndex(index)}
            />
          );
        })}
      </div>

      {selectedStop === null ? null : (
        <div className="gradient-stop-editor">
          <PaintRow
            hex={selectedStop.color}
            swatch={stopCss(selectedStop)}
            label="Stop colour"
            onColor={(hex) => {
              patchStopAt(selectedIndexRef.current, { color: hex });
            }}
          />
          <div className="gradient-editor-row">
            <NumberField
              value={Math.round(selectedStop.position * 100)}
              label="Stop position"
              scrubLabel="Change fill"
              suffix="%"
              min={0}
              max={100}
              onCommit={(percent) => {
                patchStopAt(selectedIndexRef.current, { position: Math.round(percent) / 100 });
              }}
            />
            <NumberField
              value={Math.round(selectedStop.alpha * 100)}
              label="Stop alpha"
              scrubLabel="Change fill"
              suffix="%"
              min={0}
              max={100}
              onCommit={(percent) => {
                patchStopAt(selectedIndexRef.current, { alpha: Math.round(percent) / 100 });
              }}
            />
            {sorted.length > 2 ? (
              <button
                type="button"
                className="paint-remove"
                title={p.pcRemoveStop}
                aria-label={p.pcRemoveStop}
                onClick={() => removeStopAt(selectedIndexRef.current)}
              >
                <TrashIcon size={15} />
              </button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
