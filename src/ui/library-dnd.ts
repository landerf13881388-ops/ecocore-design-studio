/**
 * v47: shared HTML5 dnd vocabulary for Assets-panel ⇄ canvas placements.
 *
 * A standalone module (not part of CanvasStage) so the Assets panel and the
 * stage can share the payload type without importing each other's worlds.
 * Mirrors the layer-reorder convention: internal drags use custom types and
 * never mix with OS 'Files' drags.
 */

/** Custom dataTransfer type carrying a JSON array of asset ids. */
export const LIBRARY_DRAG_TYPE = 'application/x-studio-assets';

/** True when the drag carries asset ids from the Assets panel. */
export function dragCarriesLibraryAssets(event: {
  dataTransfer: { types: readonly string[] } | null;
}): boolean {
  return event.dataTransfer?.types.includes(LIBRARY_DRAG_TYPE) ?? false;
}

/**
 * Parses the asset-id payload of a library drag. An empty array means
 * "no usable payload" — callers treat that as not-a-library-drag.
 */
export function libraryIdsFromDragDrop(dataTransfer: DataTransfer | null): string[] {
  let raw: string | null = null;
  try {
    raw = dataTransfer?.getData(LIBRARY_DRAG_TYPE) ?? null;
  } catch {
    return [];
  }
  if (raw === null || raw.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string => typeof value === 'string');
  } catch {
    return [];
  }
}

/** Builds the payload an Assets-panel tile puts on the dataTransfer. */
export function libraryDragPayload(assetIds: readonly string[]): string {
  return JSON.stringify([...assetIds]);
}
