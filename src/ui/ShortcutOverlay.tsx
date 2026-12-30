import { useEffect } from 'react';
import { useEditorI18n } from './i18n-editor';
import { useWorkspaceI18n } from './i18n-workspace';

interface ShortcutRow {
  readonly keys: string;
  readonly action: string;
}

interface ShortcutGroup {
  readonly id: 'tools' | 'file' | 'edit' | 'object' | 'view' | 'motion';
  readonly rows: readonly ShortcutRow[];
}

const GROUPS: readonly ShortcutGroup[] = [
  {
    id: 'tools',
    rows: [
      { keys: 'V', action: 'Move / select' },
      { keys: 'H', action: 'Hand (pan)' },
      { keys: 'F', action: 'Frame' },
      { keys: 'R', action: 'Rectangle' },
      { keys: 'O', action: 'Ellipse' },
      { keys: 'L', action: 'Line' },
      { keys: 'P', action: 'Pen' },
      { keys: 'T', action: 'Text' },
    ],
  },
  {
    id: 'file',
    rows: [
      { keys: 'Ctrl+N', action: 'New document' },
      { keys: 'Ctrl+O', action: 'Open' },
      { keys: 'Ctrl+S', action: 'Save' },
      { keys: 'Ctrl+Shift+S', action: 'Save as' },
      { keys: 'Ctrl+E', action: 'Export' },
    ],
  },
  {
    id: 'edit',
    rows: [
      { keys: 'Ctrl+Z', action: 'Undo' },
      { keys: 'Ctrl+Shift+Z / Ctrl+Y', action: 'Redo' },
      { keys: 'Ctrl+C', action: 'Copy' },
      { keys: 'Ctrl+X', action: 'Cut' },
      { keys: 'Ctrl+V', action: 'Paste' },
      { keys: 'Ctrl+D', action: 'Duplicate' },
      { keys: 'Ctrl+A', action: 'Select all' },
      { keys: 'Delete', action: 'Delete selection' },
      { keys: 'Ctrl+,', action: 'Settings' },
      { keys: 'Arrows', action: 'Nudge 1px' },
      { keys: 'Shift+Arrows', action: 'Nudge 10px' },
      { keys: 'Enter', action: 'Enter group · Node edit (shape)' },
      { keys: 'Esc', action: 'Escape / deselect / exit node edit' },
    ],
  },
  {
    id: 'object',
    rows: [
      { keys: 'Shift + Drag', action: 'Resize / scale keeping proportions' },
      { keys: 'Ctrl+G', action: 'Group' },
      { keys: 'Ctrl+Shift+G', action: 'Ungroup' },
      { keys: 'Ctrl+]', action: 'Bring forward' },
      { keys: 'Ctrl+Shift+]', action: 'Bring to front' },
      { keys: 'Ctrl+[', action: 'Send backward' },
      { keys: 'Ctrl+Shift+[', action: 'Send to back' },
      { keys: 'Ctrl+Alt+K', action: 'Create component' },
      { keys: 'Alt+A / H / D', action: 'Align left / centre / right' },
      { keys: 'Alt+W / S / X', action: 'Align top / middle / bottom' },
      { keys: 'Ctrl+Alt+H', action: 'Distribute horizontally' },
      { keys: 'Ctrl+Alt+V', action: 'Distribute vertically' },
    ],
  },
  {
    id: 'view',
    rows: [
      { keys: 'Ctrl+=', action: 'Zoom in' },
      { keys: 'Ctrl+-', action: 'Zoom out' },
      { keys: 'Shift+1', action: 'Zoom to fit' },
      { keys: 'Shift+2', action: 'Zoom to selection' },
      { keys: 'Shift+0', action: 'Zoom to 100%' },
      { keys: 'Space + drag', action: 'Pan canvas' },
      { keys: 'Ctrl+K', action: 'Command palette' },
    ],
  },
  {
    id: 'motion',
    rows: [
      { keys: 'Space', action: 'Play / pause active clip' },
      { keys: 'Home', action: 'Stop and jump playhead to 0ms' },
      { keys: ', / .', action: 'Step playhead ±10ms' },
      { keys: 'Shift+, / .', action: 'Step playhead ±50ms' },
      { keys: 'K', action: 'Key All Transform (X/Y/W/H/Rotate)' },
      { keys: 'Delete', action: 'Delete selected keyframes' },
    ],
  },
];

/**
 * Full keyboard reference, reachable via `?`, the command palette, or the
 * TopBar shortcut button. A modal list — nothing here is editable.
 */
export function ShortcutOverlay({
  open,
  onClose,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const { e, dir } = useEditorI18n();
  const { shortcutLabel } = useWorkspaceI18n();

  const groupTitle = (id: ShortcutGroup['id']): string => {
    switch (id) {
      case 'tools':
        return e.shortcutsGroupTools;
      case 'file':
        return e.shortcutsGroupFile;
      case 'edit':
        return e.shortcutsGroupEdit;
      case 'object':
        return e.shortcutsGroupObject;
      case 'view':
        return e.shortcutsGroupView;
      case 'motion':
        return e.shortcutsGroupMotion;
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="palette-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="shortcuts" dir={dir} role="dialog" aria-modal="true" aria-label={e.shortcutsTitle}>
        <header className="shortcuts-head">
          <span>{e.shortcutsTitle}</span>
          <button
            type="button"
            className="palette-row-close"
            aria-label={e.shortcutsClose}
            title={e.shortcutsClose}
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <div className="shortcuts-body">
          {GROUPS.map((group) => {
            const title = groupTitle(group.id);
            return (
              <section key={group.id} className="shortcuts-group">
                <h3 className="shortcuts-group-title">{title}</h3>
                {group.rows.map((row) => (
                  <div key={`${group.id}-${row.keys}-${row.action}`} className="shortcuts-row">
                    <kbd className="shortcuts-keys" dir="ltr">{row.keys}</kbd>
                    <span className="shortcuts-action">{shortcutLabel(row.action)}</span>
                  </div>
                ))}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
