import { CommandRegistry, type CommandDefinition } from '../engine';

export interface FileCommandContext {
  readonly newDocument: () => void;
  readonly closeProject: () => void;
  readonly open: () => void;
  readonly importImage: () => void;
  readonly export: () => void;
  readonly save: () => void;
  readonly saveAs: () => void;
}

export const FILE_COMMAND_IDS = Object.freeze({
  newDocument: 'file.new',
  closeProject: 'file.closeProject',
  open: 'file.open',
  importImage: 'file.import',
  export: 'file.export',
  save: 'file.save',
  saveAs: 'file.saveAs',
} as const);

export type FileCommandId = (typeof FILE_COMMAND_IDS)[keyof typeof FILE_COMMAND_IDS];

/* v36.5 — the popover renders in document-lifecycle order (the classic
 * Windows/Photoshop grouping, also what Figma's hamburger menu approximates):
 *
 *   1. create/open   — New, Open        (highest frequency, top)
 *   2. persist       — Save, Save As
 *   3. interchange   — Import, Export…  (data in → data out)
 *   4. exit          — Close project    (destructive, isolated at the bottom)
 *
 * The old order interleaved these ("Close project" sat second, Save was
 * buried below Export), which read as arbitrary. Separators make the four
 * groups scannable; the order matches the mental model create → persist →
 * interchange → exit.
 */
export const FILE_MENU_LAYOUT: readonly (FileCommandId | 'sep')[] = Object.freeze([
  FILE_COMMAND_IDS.newDocument,
  FILE_COMMAND_IDS.open,
  'sep',
  FILE_COMMAND_IDS.save,
  FILE_COMMAND_IDS.saveAs,
  'sep',
  FILE_COMMAND_IDS.importImage,
  FILE_COMMAND_IDS.export,
  'sep',
  FILE_COMMAND_IDS.closeProject,
]);

export const FILE_MENU_COMMANDS: readonly CommandDefinition<FileCommandContext>[] = Object.freeze([
  {
    id: FILE_COMMAND_IDS.newDocument,
    label: 'New',
    shortcut: 'Ctrl+N',
    execute: (context) => context.newDocument(),
  },
  {
    id: FILE_COMMAND_IDS.open,
    label: 'Open',
    shortcut: 'Ctrl+O',
    execute: (context) => context.open(),
  },
  {
    id: FILE_COMMAND_IDS.save,
    label: 'Save',
    shortcut: 'Ctrl+S',
    execute: (context) => context.save(),
  },
  {
    id: FILE_COMMAND_IDS.saveAs,
    label: 'Save As',
    shortcut: 'Ctrl+Shift+S',
    execute: (context) => context.saveAs(),
  },
  {
    id: FILE_COMMAND_IDS.importImage,
    label: 'Import',
    execute: (context) => context.importImage(),
  },
  {
    id: FILE_COMMAND_IDS.export,
    label: 'Export…',
    shortcut: 'Ctrl+E',
    execute: (context) => context.export(),
  },
  {
    id: FILE_COMMAND_IDS.closeProject,
    label: 'Close project',
    execute: (context) => context.closeProject(),
  },
]);

export function registerFileCommands(
  registry: CommandRegistry<FileCommandContext>,
): CommandRegistry<FileCommandContext> {
  for (const command of FILE_MENU_COMMANDS) registry.register(command);
  return registry;
}
