import { memo } from 'react';
import {
  INSERT_PRESETS,
  INSERT_PRESET_DRAG_TYPE,
  insertPresetDragType,
  type InsertPresetId,
} from './insert-presets';

interface InsertPanelProps {
  readonly onInsert?: (preset: InsertPresetId) => void;
}

/**
 * A small Elementor-like preset shelf. Dragging writes a custom internal DnD
 * type; CanvasStage creates the same ordinary FrameNode the rest of the app
 * already understands. Click is a keyboard/accessibility fallback and lets a
 * future placement command reuse the same surface without inventing a node.
 */
export const InsertPanel = memo(function InsertPanel({ onInsert }: InsertPanelProps) {
  return (
    <aside className="panel panel-left insert-panel">
      <header className="panel-head">
        <span className="panel-title">Insert</span>
        <span className="badge">Auto Layout</span>
      </header>
      <div className="panel-body insert-body">
        <section className="insert-intro">
          <span className="insp-label">Responsive presets</span>
          <span className="muted">
            Drag a preset onto an artboard. Each one is a normal Auto Layout frame, not a new node type.
          </span>
        </section>
        <div className="insert-preset-list" role="list" aria-label="Auto Layout presets">
          {INSERT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="insert-preset"
              draggable
              data-preset={preset.id}
              aria-label={`Insert ${preset.label}`}
              title={preset.description}
              onClick={() => onInsert?.(preset.id)}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'copy';
                // The base payload is read at drop time. The typed variant is
                // visible during Chromium/WebView2's protected drag events,
                // so CanvasStage can accept dragover without getData().
                event.dataTransfer.setData(INSERT_PRESET_DRAG_TYPE, preset.id);
                event.dataTransfer.setData(insertPresetDragType(preset.id), preset.id);
                event.dataTransfer.setData('text/plain', preset.label);
              }}
            >
              <span className={`insert-preset-icon insert-preset-icon-${preset.id}`} aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <span className="insert-preset-copy">
                <strong>{preset.label}</strong>
                <small>{preset.description}</small>
              </span>
            </button>
          ))}
        </div>
        <span className="muted insert-footnote">
          Select an empty container to see its drop target, or drag a preset directly into it.
        </span>
      </div>
    </aside>
  );
});
