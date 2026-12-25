import { Fragment, useEffect, useRef, useState } from 'react';
import type { CommandRegistry } from '../engine';
import type { PaletteCommand } from './CommandPalette';
import { FILE_MENU_LAYOUT } from './file-commands';
import type { FileCommandContext } from './file-commands';
import { useWorkspaceI18n } from './i18n-workspace';

/**
 * One menu-bar section beyond File: a static display order ('layout') over
 * the shell's live command list (the palette's entries, by id). Enablement
 * lives only in the command list, so the menus and the palette can never
 * drift apart. Unregistered ids are skipped defensively, exactly like the
 * File menu skips ids missing from its registry.
 */
export interface MenuSectionDefinition {
  readonly id: string;
  readonly label: string;
  readonly layout: readonly (string | 'sep')[];
}

interface MenuBarProps {
  readonly fileCommands: CommandRegistry<FileCommandContext>;
  readonly fileContext: FileCommandContext;
  readonly isDirty: boolean;
  /** Live commands (the palette's entries) powering the section popovers. */
  readonly commands: readonly PaletteCommand[];
  readonly sections: readonly MenuSectionDefinition[];
}

/**
 * A layout resolved against the live command list. Edge/duplicate separators
 * are collapsed so a defensively-skipped id can never strand a doubled line.
 */
function resolveSection(
  section: MenuSectionDefinition,
  commands: readonly PaletteCommand[],
): (PaletteCommand | 'sep')[] {
  const byId = new Map(commands.map((command) => [command.id, command]));
  const resolved: (PaletteCommand | 'sep')[] = [];
  for (const entry of section.layout) {
    if (entry === 'sep') {
      if (resolved.length > 0 && resolved[resolved.length - 1] !== 'sep') resolved.push('sep');
      continue;
    }
    const command = byId.get(entry);
    if (command !== undefined) resolved.push(command);
  }
  while (resolved.length > 0 && resolved[resolved.length - 1] === 'sep') resolved.pop();
  return resolved;
}

/**
 * v38 — the menu bar grew from File-only to the native four: File, Edit,
 * View, Object (Figma's bar order). One popover is open at a time; moving
 * the pointer across the bar while one is open switches sections, like
 * every native menu bar. Edit/View/Object items render disabled (greyed)
 * from the live `enabled` flag instead of hiding — a native-app expectation.
 */
export function MenuBar({ fileCommands, fileContext, isDirty, commands, sections }: MenuBarProps) {
  const { w, commandLabel, menuLabel } = useWorkspaceI18n();
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (openMenu === null) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || !menuRef.current?.contains(target)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  /** Opens `id` when another popover is already open (menu-bar sweep). */
  const hoverSwitch = (id: string) => {
    setOpenMenu((current) => (current === null || current === id ? current : id));
  };

  const executeFile = (id: string) => {
    setOpenMenu(null);
    void fileCommands.execute(id, fileContext);
  };

  const runCommand = (command: PaletteCommand) => {
    setOpenMenu(null);
    command.run();
  };

  return (
    <nav className="menu-bar" dir="ltr" aria-label={w.menuAria}>
      <div className="menu" ref={menuRef}>
        <button
          type="button"
          className="menu-trigger"
          aria-haspopup="menu"
          aria-label={isDirty ? `${w.menuFile}, ${w.unsavedChanges}` : w.menuFile}
          aria-expanded={openMenu === 'file'}
          data-testid="menu-trigger-file"
          onMouseEnter={() => hoverSwitch('file')}
          onClick={() => setOpenMenu((current) => (current === 'file' ? null : 'file'))}
        >
          <span>{w.menuFile}</span>
          {isDirty ? (
            <span
              className="menu-dirty-dot"
              title={w.unsavedChanges}
              aria-label={w.unsavedChanges}
            />
          ) : null}
        </button>
        {openMenu === 'file' ? (
          <div className="menu-popover" dir="ltr" role="menu" aria-label={w.menuFile}>
            {/* v36.5: the popover follows FILE_MENU_LAYOUT — grouped in
                document-lifecycle order with separators, instead of the raw
                registration order. Unregistered ids are skipped defensively. */}
            {FILE_MENU_LAYOUT.map((entry, index) => {
              if (entry === 'sep') {
                return <div key={`sep-${index}`} className="menu-separator" role="separator" />;
              }
              const command = fileCommands.get(entry);
              if (command === undefined) return null;
              return (
                <button
                  key={command.id}
                  type="button"
                  className="menu-item"
                  role="menuitem"
                  onClick={() => executeFile(command.id)}
                >
                  <span className="menu-item-label">{commandLabel(command.id, command.label)}</span>
                  {command.shortcut === undefined ? null : (
                    <span className="menu-shortcut" dir="ltr">
                      {command.shortcut}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ) : null}

        {sections.map((section) => {
          const sectionTitle = menuLabel(section.id, section.label);
          return (
            <Fragment key={section.id}>
              <button
                type="button"
                className="menu-trigger"
                aria-haspopup="menu"
                aria-label={sectionTitle}
                aria-expanded={openMenu === section.id}
                data-testid={`menu-trigger-${section.id}`}
                onMouseEnter={() => hoverSwitch(section.id)}
                onClick={() =>
                  setOpenMenu((current) => (current === section.id ? null : section.id))
                }
              >
                <span>{sectionTitle}</span>
              </button>
              {openMenu === section.id ? (
                <div className="menu-popover" dir="ltr" role="menu" aria-label={sectionTitle}>
                  {resolveSection(section, commands).map((entry, index) =>
                    entry === 'sep' ? (
                      <div key={`sep-${index}`} className="menu-separator" role="separator" />
                    ) : (
                      <button
                        key={entry.id}
                        type="button"
                        className="menu-item"
                        role="menuitem"
                        data-testid={`menu-item-${entry.id}`}
                        disabled={entry.enabled === false}
                        onClick={() => runCommand(entry)}
                      >
                        <span className="menu-item-label">{commandLabel(entry.id, entry.label)}</span>
                        {entry.shortcut === undefined ? null : (
                          <span className="menu-shortcut" dir="ltr">
                            {entry.shortcut}
                          </span>
                        )}
                      </button>
                    ),
                  )}
                </div>
              ) : null}
            </Fragment>
          );
        })}
      </div>
    </nav>
  );
}
