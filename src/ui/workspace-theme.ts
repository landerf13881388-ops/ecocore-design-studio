/**
 * Workspace (pasteboard) background themes.
 *
 * The editor chrome stays dark in every variant; only the canvas the artboards
 * sit on switches. The choice is persisted in localStorage and applied as the
 * painter's fill color, so switching is one right-click away and survives a
 * restart. The full light mode (light chrome) arrives with the settings menu;
 * `white` here is the light *canvas*, not a light app theme.
 */

export type WorkspaceBackgroundId = 'violet-night' | 'modern-black' | 'absolute-black' | 'white';

export interface WorkspaceBackgroundSpec {
  readonly id: WorkspaceBackgroundId;
  /** Menu label; the app UI language is English for now. */
  readonly label: string;
  /** Painter fill color for the pasteboard. */
  readonly color: string;
  /**
   * Hairline painted around every artboard. A white artboard on the white
   * workspace would otherwise be invisible; the hairline keeps the boundary
   * readable on all three backgrounds.
   */
  readonly artboardOutline: string;
}

export const WORKSPACE_BACKGROUNDS: Readonly<
  Record<WorkspaceBackgroundId, WorkspaceBackgroundSpec>
> = {
  'violet-night': {
    id: 'violet-night',
    label: 'Violet Night',
    /* v29: matches the AI-mockup canvas — a deep violet-tinted dark (blue
       channel over red, a COOL cast; intentionally not neutral, the same
       family as the EcoCore Dark chrome). */
    color: '#15161f',
    artboardOutline: 'rgba(255, 255, 255, 0.14)',
  },
  'modern-black': {
    id: 'modern-black',
    label: 'Modern Black',
    /* Pure neutral gray (R=G=B). The old #17181c had a blue-violet sliver
       (B > R) that read warm-brown on some monitor profiles — the v20
       "dark transparent brown" report. Neutrals stay exactly neutral. */
    color: '#171717',
    artboardOutline: 'rgba(255, 255, 255, 0.14)',
  },
  'absolute-black': {
    id: 'absolute-black',
    label: 'Absolute Black',
    color: '#000000',
    artboardOutline: 'rgba(255, 255, 255, 0.16)',
  },
  white: {
    id: 'white',
    label: 'White',
    color: '#ffffff',
    artboardOutline: 'rgba(0, 0, 0, 0.18)',
  },
};

/** Menu order: the brand canvas first, then the neutrals, then white. */
export const WORKSPACE_BACKGROUND_ORDER: readonly WorkspaceBackgroundId[] = [
  'violet-night',
  'modern-black',
  'absolute-black',
  'white',
];

/** The default is the mockup canvas; the neutrals stay one right-click away. */
export const DEFAULT_WORKSPACE_BACKGROUND: WorkspaceBackgroundId = 'violet-night';

const STORAGE_KEY = 'ecocore.workspace-background';

export function isWorkspaceBackgroundId(value: unknown): value is WorkspaceBackgroundId {
  return (
    value === 'violet-night' ||
    value === 'modern-black' ||
    value === 'absolute-black' ||
    value === 'white'
  );
}

export function loadWorkspaceBackground(): WorkspaceBackgroundId {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return isWorkspaceBackgroundId(raw) ? raw : DEFAULT_WORKSPACE_BACKGROUND;
  } catch {
    return DEFAULT_WORKSPACE_BACKGROUND;
  }
}

export function storeWorkspaceBackground(id: WorkspaceBackgroundId): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Persistence is best-effort; the session keeps the chosen value anyway.
  }
}

/**
 * Cross-component switch channel. The pasteboard color lives in CanvasStage
 * state (the painter needs it), but Settings → Canvas must also switch it
 * live. Both the right-click menu and Settings store + broadcast; CanvasStage
 * listens and updates its state.
 */
export const WORKSPACE_BACKGROUND_EVENT = 'ecocore:workspace-background';

export function broadcastWorkspaceBackground(id: WorkspaceBackgroundId): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<WorkspaceBackgroundId>(WORKSPACE_BACKGROUND_EVENT, { detail: id }));
}
