import type { GradientPaint, Paint, Size, SolidPaint } from '../engine';
import { paintCss, paintSwatchCss } from '../engine';
import { NumberField, PaintRow } from './fields';
import { GradientEditor } from './GradientEditor';
import { TrashIcon } from './icons';

export interface FillPaintControlsProps {
  readonly fill: Paint;
  readonly size: Size;
  /** Whether Solid / Gradient switching is available (disabled on text layers). */
  readonly gradientCapable: boolean;
  /** Whether the inline Fill opacity field is shown (disabled on text layers). */
  readonly allowOpacity: boolean;
  readonly onSwitchType: (type: 'solid' | 'gradient') => void;
  readonly onSolidChange: (next: SolidPaint) => void;
  readonly onGradientChange: (next: GradientPaint) => void;
  /** Optional remove handler (shown in Design inspector for non-text shapes). */
  readonly onRemove?: () => void;
}

/**
 * Shared Design-grade Fill editor controls (Solid / Gradient toggle, swatch +
 * custom HSV colour picker + eyedropper + hex + opacity + inline GradientEditor).
 * Reused identically by both the Design Inspector and the EcoMotion Inspector
 * so both workspaces share one consistent UI and zero duplicate fill pickers.
 */
export function FillPaintControls({
  fill,
  size,
  gradientCapable,
  allowOpacity,
  onSwitchType,
  onSolidChange,
  onGradientChange,
  onRemove,
}: FillPaintControlsProps) {
  return (
    <>
      {gradientCapable ? (
        <div className="paint-type-toggle" role="tablist" aria-label="Fill type">
          {(['solid', 'gradient'] as const).map((type) => (
            <button
              key={type}
              type="button"
              role="tab"
              aria-selected={fill.type === type}
              className={fill.type === type ? 'paint-type active' : 'paint-type'}
              onClick={() => onSwitchType(type)}
            >
              {type === 'solid' ? 'Solid' : 'Gradient'}
            </button>
          ))}
        </div>
      ) : null}

      {fill.type === 'gradient' ? (
        <>
          <div className="paint-row">
            <span className="paint-swatch" title="Fill preview">
              <span
                className="paint-swatch-chip"
                style={{ background: paintSwatchCss(fill) }}
              />
            </span>
            {allowOpacity ? (
              <NumberField
                value={Math.round(fill.opacity * 100)}
                label="Fill opacity"
                scrubLabel="Change fill"
                suffix="%"
                min={0}
                max={100}
                onCommit={(percent) =>
                  onGradientChange({ ...fill, opacity: percent / 100 })
                }
              />
            ) : null}
            {onRemove !== undefined ? (
              <button
                type="button"
                className="paint-remove"
                title="Remove fill"
                aria-label="Remove fill"
                onClick={onRemove}
              >
                <TrashIcon size={14} />
              </button>
            ) : null}
          </div>
          <GradientEditor
            paint={fill}
            size={size}
            onChange={onGradientChange}
          />
        </>
      ) : (
        <PaintRow
          hex={fill.color}
          swatch={paintCss(fill)}
          label="Fill"
          onColor={(hex) => onSolidChange({ ...fill, color: hex })}
          {...(onRemove === undefined ? {} : { onRemove })}
        >
          {allowOpacity ? (
            <NumberField
              value={Math.round(fill.opacity * 100)}
              label="Fill opacity"
              scrubLabel="Change fill"
              suffix="%"
              min={0}
              max={100}
              onCommit={(percent) => onSolidChange({ ...fill, opacity: percent / 100 })}
            />
          ) : null}
        </PaintRow>
      )}
    </>
  );
}
