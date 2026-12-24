/** Preset frames exposed by the Insert panel. They are ordinary FrameNodes,
 * not a second scene-node type, so Auto Layout, export, components, undo and
 * persistence all keep one implementation path. */
export type InsertPresetId = 'container' | 'row' | 'stack' | 'grid';

export interface InsertPresetDefinition {
  readonly id: InsertPresetId;
  readonly label: string;
  readonly description: string;
  readonly layoutMode: 'horizontal' | 'vertical' | 'wrap';
}

export const INSERT_PRESETS: readonly InsertPresetDefinition[] = [
  {
    id: 'container',
    label: 'Container',
    description: 'Vertical responsive frame for sections and page blocks.',
    layoutMode: 'vertical',
  },
  {
    id: 'row',
    label: 'Row',
    description: 'Horizontal flow for navigation, buttons, and toolbars.',
    layoutMode: 'horizontal',
  },
  {
    id: 'grid',
    label: 'Grid',
    description: 'Wrap layout for cards, galleries, and imported images.',
    layoutMode: 'wrap',
  },
  {
    id: 'stack',
    label: 'Stack',
    description: 'Vertical stack with predictable content spacing.',
    layoutMode: 'vertical',
  },
];

export const INSERT_PRESET_DRAG_TYPE = 'application/x-studio-insert-preset';
const INSERT_PRESET_DRAG_TYPE_PREFIX = `${INSERT_PRESET_DRAG_TYPE}.`;

export function insertPresetById(id: string): InsertPresetDefinition | null {
  return INSERT_PRESETS.find((preset) => preset.id === id) ?? null;
}

/** A type variant makes the preset id visible during protected drag events. */
export function insertPresetDragType(id: InsertPresetId): string {
  return `${INSERT_PRESET_DRAG_TYPE_PREFIX}${id}`;
}

function dragTypes(dataTransfer: DataTransfer | null | undefined): string[] {
  if (dataTransfer === null || dataTransfer === undefined) return [];
  return Array.from(dataTransfer.types ?? []);
}

/** Uses only `types`; safe during dragenter/dragover/dragleave in Chromium/WebView2. */
export function isInsertPresetDrag(dataTransfer: DataTransfer | null | undefined): boolean {
  return dragTypes(dataTransfer).some(
    (type) => type === INSERT_PRESET_DRAG_TYPE || type.startsWith(INSERT_PRESET_DRAG_TYPE_PREFIX),
  );
}

/** Recovers the id from the type variant without reading protected data. */
export function insertPresetIdFromTypes(
  dataTransfer: DataTransfer | null | undefined,
): InsertPresetId | null {
  for (const type of dragTypes(dataTransfer)) {
    if (!type.startsWith(INSERT_PRESET_DRAG_TYPE_PREFIX)) continue;
    const id = type.slice(INSERT_PRESET_DRAG_TYPE_PREFIX.length);
    if (insertPresetById(id) !== null) return id as InsertPresetId;
  }
  return null;
}

/** Reads the payload only at drop time, when Chromium exposes drag data. */
export function readInsertPreset(dataTransfer: DataTransfer | null | undefined): InsertPresetId | null {
  if (dataTransfer === null || dataTransfer === undefined) return null;
  if (typeof dataTransfer.getData !== 'function') return insertPresetIdFromTypes(dataTransfer);
  try {
    const raw = dataTransfer.getData(INSERT_PRESET_DRAG_TYPE);
    if (insertPresetById(raw) !== null) return raw as InsertPresetId;
    return insertPresetIdFromTypes(dataTransfer);
  } catch {
    // Some embedded webviews briefly reject getData during dragenter. The
    // type variant remains usable as a conservative fallback at drop time.
    return insertPresetIdFromTypes(dataTransfer);
  }
}
