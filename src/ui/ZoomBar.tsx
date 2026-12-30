import type { PointerEventHandler } from 'react';
import { FitIcon, MinusIcon, PlusIcon } from './icons';
import { useEditorI18n } from './i18n-editor';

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
  fitTitle,
  onPointerDown,
}: ZoomBarProps) {
  const { e } = useEditorI18n();
  const resolvedFitTitle = fitTitle ?? e.fitToScreen;
  return (
    <div
      className="zoom-bar"
      role="group"
      aria-label={e.zoomControls}
      onPointerDown={onPointerDown}
    >
      <button
        type="button"
        className="zoom-step-btn"
        title={e.zoomOut}
        aria-label={e.zoomOut}
        onClick={onZoomOut}
      >
        <MinusIcon size={13} />
      </button>
      <button
        type="button"
        className="zoom-value"
        title={e.zoomResetTitle}
        aria-label={e.zoomReset}
        onClick={onZoomReset}
      >
        {`${Math.round(zoom * 100)}%`}
      </button>
      <button
        type="button"
        className="zoom-step-btn"
        title={e.zoomIn}
        aria-label={e.zoomIn}
        onClick={onZoomIn}
      >
        <PlusIcon size={13} />
      </button>
      <span className="zoom-divider" aria-hidden="true" />
      <button
        type="button"
        className="zoom-fit-btn"
        title={resolvedFitTitle}
        aria-label={e.fitToScreen}
        onClick={onZoomFit}
      >
        <FitIcon size={13} />
      </button>
    </div>
  );
}
