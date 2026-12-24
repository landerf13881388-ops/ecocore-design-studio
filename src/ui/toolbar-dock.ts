/**
 * Pure 4-edge docking geometry & localStorage persistence for the floating canvas Toolbar.
 */

export type ToolbarDock = 'top' | 'bottom' | 'left' | 'right';

export const TOOLBAR_DOCK_STORAGE_KEY = 'ecocore.toolbar-dock';

export const DEFAULT_TOOLBAR_DOCK: ToolbarDock = 'top';

export interface DockRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function isValidToolbarDock(value: unknown): value is ToolbarDock {
  return value === 'top' || value === 'bottom' || value === 'left' || value === 'right';
}

export function isVerticalToolbarDock(dock: ToolbarDock): boolean {
  return dock === 'left' || dock === 'right';
}

export function getToolbarOrientationForDock(dock: ToolbarDock): 'horizontal' | 'vertical' {
  return isVerticalToolbarDock(dock) ? 'vertical' : 'horizontal';
}

export function readToolbarDock(
  storage: Pick<Storage, 'getItem'> | null | undefined =
    typeof window !== 'undefined' ? window.localStorage : null,
): ToolbarDock {
  if (!storage) return DEFAULT_TOOLBAR_DOCK;
  try {
    const raw = storage.getItem(TOOLBAR_DOCK_STORAGE_KEY);
    return isValidToolbarDock(raw) ? raw : DEFAULT_TOOLBAR_DOCK;
  } catch {
    return DEFAULT_TOOLBAR_DOCK;
  }
}

export function writeToolbarDock(
  dock: ToolbarDock,
  storage: Pick<Storage, 'setItem'> | null | undefined =
    typeof window !== 'undefined' ? window.localStorage : null,
): void {
  if (!storage) return;
  try {
    storage.setItem(TOOLBAR_DOCK_STORAGE_KEY, dock);
  } catch {
    // Ignore storage quota or restricted-context failures gracefully.
  }
}

/**
 * Resolves which of the 4 stage edges (`top`, `bottom`, `left`, `right`) is
 * nearest to the pointer inside `rect`. Normalizing each axis by its span
 * keeps side docking effortless on wide desktop viewports.
 */
export function resolveNearestToolbarDock(
  pointerX: number,
  pointerY: number,
  rect: DockRect,
): ToolbarDock {
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  const nx = Math.max(0, Math.min(1, (pointerX - rect.left) / w));
  const ny = Math.max(0, Math.min(1, (pointerY - rect.top) / h));

  const distances: readonly { readonly dock: ToolbarDock; readonly score: number }[] = [
    { dock: 'top', score: ny },
    { dock: 'bottom', score: 1 - ny },
    { dock: 'left', score: nx },
    { dock: 'right', score: 1 - nx },
  ];

  let best: ToolbarDock = 'top';
  let bestScore = Infinity;
  for (const candidate of distances) {
    if (candidate.score < bestScore) {
      bestScore = candidate.score;
      best = candidate.dock;
    }
  }
  return best;
}
