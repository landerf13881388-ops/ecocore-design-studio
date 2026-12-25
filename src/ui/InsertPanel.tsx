import { memo } from 'react';
import {
  INSERT_PRESETS,
  INSERT_PRESET_DRAG_TYPE,
  insertPresetDragType,
  type InsertPresetId,
} from './insert-presets';
import { useWorkspaceI18n } from './i18n-workspace';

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
  const { w, dir, isRtl } = useWorkspaceI18n();
  return (
    <aside className={`panel panel-left insert-panel${isRtl ? ' is-rtl' : ''}`} dir={dir}>
      <header className="panel-head">
        <span className="panel-title">{w.insertTitle}</span>
        <span className="badge" dir="ltr">Auto Layout</span>
      </header>
      <div className="panel-body insert-body">
        <section className="insert-intro">
          <span className="insp-label">{w.insertPresetsTitle}</span>
          <span className="muted">{w.insertPresetsDesc}</span>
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
        <span className="muted insert-footnote">{w.insertFootnote}</span>
      </div>
    </aside>
  );
});
