import type { PointerEventHandler } from 'react';
import { FitIcon, MinusIcon, PlusIcon } from './icons';

export interface ZoomBarProps {
  readonly zoom: number;
  readonly onZoomOut: () => void;
  readonly onZoomIn: () => void;
  readonly onZoomReset: () => void;
  readonly onZoomFit: () => void;
  readonly fitTitle?: string;
  readonly onPointerDown?: PointerEventHandler<HTMLDivElement>;
}

export function ZoomBar({
  zoom,
  onZoomOut,
  onZoomIn,
  onZoomReset,
  onZoomFit,
  fitTitle = 'Fit to screen',
  onPointerDown,
}: ZoomBarProps) {
  return (
    <div
      className="zoom-bar"
      role="group"
      aria-label="Canvas zoom controls"
      onPointerDown={onPointerDown}
    >
      <button
        type="button"
        className="zoom-step-btn"
        title="Zoom out"
        aria-label="Zoom out"
        onClick={onZoomOut}
      >
        <MinusIcon size={13} />
      </button>
      <button
        type="button"
        className="zoom-value"
        title="Reset zoom to 100% (Shift+0)"
        aria-label="Reset zoom to 100%"
        onClick={onZoomReset}
      >
        {`${Math.round(zoom * 100)}%`}
      </button>
      <button
        type="button"
        className="zoom-step-btn"
        title="Zoom in"
        aria-label="Zoom in"
        onClick={onZoomIn}
      >
        <PlusIcon size={13} />
      </button>
      <span className="zoom-divider" aria-hidden="true" />
      <button
        type="button"
        className="zoom-fit-btn"
        title={fitTitle}
        aria-label="Fit to screen"
        onClick={onZoomFit}
      >
        <FitIcon size={13} />
      </button>
    </div>
  );
}
