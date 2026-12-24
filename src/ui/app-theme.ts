/**
 * App chrome themes (Settings → Theme).
 *
 * The default "EcoCore Dark" (id 'dark-bw') carries the :root token values
 * in styles.css; the other three are `[data-theme='<id>']` override blocks in
 * the same file. The ids here and the block selectors there must stay in
 * sync — theme-contract.test.ts guards the pairing.
 *
 * v29 history note: the id 'dark-bw' used to mean "Black & White". The user
 * then picked the AI-mockup look as the default dark theme, so the id was
 * REUSED for "EcoCore Dark" (violet) — everyone who had the old default
 * stored now boots into the new look with zero migration. The exact-neutral
 * #000000 look they demanded in v27 remains selectable as 'dark-neutral'.
 * The old 'dark-blue' theme was dropped (EcoCore Dark supersedes it);
 * normalizeAppTheme() maps the stale stored id to the new default.
 *
 * `preview` is the mini palette the Settings cards render. It is intentionally
 * independent of the ACTIVE theme: the Light card must look light even while
 * the app is running dark.
 *
 * Persistence follows the workspace-background pattern: best-effort
 * localStorage, session falls back to the default when storage is unavailable
 * (tests, privacy mode).
 */

export type AppThemeId = 'dark-bw' | 'dark-neutral' | 'dark-soft' | 'light';

export interface AppThemePreview {
  /** Preview surface background. */
  readonly bg: string;
  /** Mini window mock: top chrome strip. */
  readonly chrome: string;
  /** Mini window mock: left rail (a side panel). */
  readonly panel: string;
  /** Primary text bar. */
  readonly text: string;
  /** Secondary text bar. */
  readonly text2: string;
  /** Accent dot (the brand accent of that theme). */
  readonly accent: string;
}

export interface AppThemeSpec {
  readonly id: AppThemeId;
  /** Menu label; the app UI language is English for now. */
  readonly label: string;
  readonly kind: 'dark' | 'light';
  readonly kindLabel: string;
  readonly preview: AppThemePreview;
}

export const APP_THEMES: readonly AppThemeSpec[] = [
  {
    id: 'dark-bw',
    label: 'EcoCore Dark',
    kind: 'dark',
    kindLabel: 'Dark',
    preview: {
      /* v29: mirrors the AI-mockup look — violet-tinted darks, violet brand. */
      bg: '#14151f',
      chrome: '#0e0e15',
      panel: '#121218',
      text: 'rgba(244, 243, 250, 0.95)',
      text2: 'rgba(231, 228, 244, 0.5)',
      accent: '#7c3aed',
    },
  },
  {
    id: 'dark-neutral',
    label: 'Black & White',
    kind: 'dark',
    kindLabel: 'Dark',
    preview: {
      /* v29: the v27 absolute-black contract as a selectable theme. */
      bg: '#000000',
      chrome: '#0a0a0a',
      panel: '#000000',
      text: 'rgba(255, 255, 255, 0.95)',
      text2: 'rgba(255, 255, 255, 0.45)',
      accent: '#4c8dff',
    },
  },
  {
    id: 'dark-soft',
    label: 'Soft Gray',
    kind: 'dark',
    kindLabel: 'Dark',
    preview: {
      // v27: the theme was rebalanced to deeper steps (the old #1b1b1b-#272727
      // band read as "white mixed with black"); the preview follows the CSS.
      bg: '#101010',
      chrome: '#1c1c1c',
      panel: '#161616',
      text: 'rgba(236, 236, 236, 0.95)',
      text2: 'rgba(236, 236, 236, 0.45)',
      accent: '#4c8dff',
    },
  },
  {
    id: 'light',
    label: 'Daylight',
    kind: 'light',
    kindLabel: 'Light',
    preview: {
      bg: '#ffffff',
      chrome: '#e8eaef',
      panel: '#f2f3f7',
      text: 'rgba(23, 24, 28, 0.92)',
      text2: 'rgba(23, 24, 28, 0.42)',
      accent: '#3b6ef5',
    },
  },
];

export const DEFAULT_APP_THEME: AppThemeId = 'dark-bw';

const STORAGE_KEY = 'ecocore.app-theme';

export function isAppThemeId(value: unknown): value is AppThemeId {
  return APP_THEMES.some((theme) => theme.id === value);
}

export function normalizeAppTheme(value: unknown): AppThemeId {
  return isAppThemeId(value) ? value : DEFAULT_APP_THEME;
}

/** Applies the theme by attribute; styles.css does the rest. */
export function applyAppTheme(id: AppThemeId): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-theme', id);
}

export function loadAppTheme(): AppThemeId {
  try {
    return normalizeAppTheme(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_APP_THEME;
  }
}

export function storeAppTheme(id: AppThemeId): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Persistence is best-effort; the session keeps the chosen value anyway.
  }
}
