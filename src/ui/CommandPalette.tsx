import { useEffect, useMemo, useRef, useState } from 'react';
import { useWorkspaceI18n } from './i18n-workspace';

/**
 * One runnable entry of the command palette. `run` executes immediately;
 * the palette closes itself around the call, so handlers need no cleanup.
 */
export interface PaletteCommand {
  readonly id: string;
  readonly label: string;
  /** Grouping badge, e.g. "File", "Object", "View". */
  readonly group: string;
  /** Display-only shortcut hint, e.g. "Ctrl+D". */
  readonly shortcut?: string | undefined;
  readonly enabled: boolean;
  readonly run: () => void;
}

const MAX_VISIBLE = 30;

/**
 * Figma-style command palette (Ctrl/Cmd+K): type-to-filter across every
 * registered command, arrow keys to move, Enter to run, Escape to dismiss.
 * The component owns only its text/nav state; the command list comes from
 * the shell so entries can consult live selection state.
 */
export function CommandPalette({
  open,
  commands,
  onClose,
}: {
  readonly open: boolean;
  readonly commands: readonly PaletteCommand[];
  readonly onClose: () => void;
}) {
  const { w, dir, isRtl, commandLabel, groupLabel } = useWorkspaceI18n();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // A fresh palette starts empty: the full command list is the first view.
  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const filtered = useMemo<readonly PaletteCommand[]>(() => {
    const needle = query.trim().toLowerCase();
    const eligible = commands.filter((command) => command.enabled);
    if (needle.length === 0) return eligible;
    return eligible.filter(
      (command) =>
        command.label.toLowerCase().includes(needle) ||
        command.group.toLowerCase().includes(needle) ||
        commandLabel(command.id, command.label).toLowerCase().includes(needle) ||
        groupLabel(command.group).toLowerCase().includes(needle),
    );
  }, [commands, query, commandLabel, groupLabel]);

  const visible = useMemo(
    () => filtered.slice(0, MAX_VISIBLE),
    [filtered],
  );

  useEffect(() => {
    setActiveIndex((current) =>
      visible.length === 0 ? 0 : Math.min(current, visible.length - 1),
    );
  }, [visible.length]);

  useEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    const row = list.querySelector<HTMLElement>(`[data-palette-index="${activeIndex}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  if (!open) return null;

  const runCommand = (command: PaletteCommand | undefined): void => {
    if (command === undefined) return;
    onClose();
    command.run();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (visible.length > 0) {
        setActiveIndex((current) => (current + 1) % visible.length);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (visible.length > 0) {
        setActiveIndex(
          (current) => (current - 1 + visible.length) % visible.length,
        );
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      runCommand(visible[activeIndex]);
    }
  };

  return (
    <div
      className="palette-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className={`palette${isRtl ? ' is-rtl' : ''}`}
        dir={dir}
        role="dialog"
        aria-modal="true"
        aria-label={w.paletteAria}
      >
        <input
          ref={inputRef}
          className="palette-input"
          type="text"
          value={query}
          placeholder={w.palettePlaceholder}
          aria-label={w.paletteAria}
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={onKeyDown}
        />
        <div className="palette-list" ref={listRef} role="listbox" aria-label={w.paletteAria}>
          {visible.length === 0 ? (
            <div className="palette-empty muted">{w.paletteEmpty}</div>
          ) : (
            visible.map((command, index) => (
              <button
                key={command.id}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                data-palette-index={index}
                className={`palette-row${index === activeIndex ? ' is-active' : ''}`}
                onMouseMove={() => setActiveIndex(index)}
                // mousedown, not click: keeps the input's focus through the
                // action so a follow-up dialog opens on the same gesture.
                onMouseDown={(event) => {
                  event.preventDefault();
                  runCommand(command);
                }}
              >
                <span className="palette-label">{commandLabel(command.id, command.label)}</span>
                <span className="palette-meta">
                  {command.shortcut === undefined ? null : (
                    <span className="palette-shortcut" dir="ltr">
                      {command.shortcut}
                    </span>
                  )}
                  <span className="palette-group">{groupLabel(command.group)}</span>
                </span>
              </button>
            ))
          )}
        </div>
        <div className="palette-footer muted">
          <span>{w.paletteNav}</span>
          <span>{w.paletteRun}</span>
          <span>{w.paletteClose}</span>
        </div>
      </div>
    </div>
  );
}
