import { useEffect, useState } from 'react';

export type PresentRenderQuality = 'auto' | 'high' | 'performance';
export type TimelineTimeUnit = 'ms' | 's' | 'frames';
export type ToastPosition = 'bottom-left' | 'bottom-center' | 'bottom-right';
export type UiDensity = 'default' | 'compact';
export type AppLanguage = 'en' | 'fa' | 'ar' | 'zh' | 'ko' | 'ru';

const VALID_LANGUAGES: readonly AppLanguage[] = ['en', 'fa', 'ar', 'zh', 'ko', 'ru'];

export function isAppLanguage(value: unknown): value is AppLanguage {
  return typeof value === 'string' && (VALID_LANGUAGES as readonly string[]).includes(value);
}

export function isRtlLanguage(language: AppLanguage): boolean {
  return language === 'fa' || language === 'ar';
}

export interface StudioPreferences {
  readonly language: AppLanguage;
  readonly presentRenderQuality: PresentRenderQuality;
  readonly timelineFps: 30 | 60;
  readonly timelineTimeUnit: TimelineTimeUnit;
  readonly autoSaveEnabled: boolean;
  readonly snapToPixel: boolean;
  readonly showSmartGuides: boolean;
  readonly gridSize: 8 | 10 | 16;
  readonly toastPosition: ToastPosition;
  readonly uiDensity: UiDensity;
}

export const DEFAULT_STUDIO_PREFERENCES: StudioPreferences = {
  language: 'en',
  presentRenderQuality: 'auto',
  timelineFps: 60,
  timelineTimeUnit: 'ms',
  autoSaveEnabled: true,
  snapToPixel: true,
  showSmartGuides: true,
  gridSize: 8,
  toastPosition: 'bottom-left',
  uiDensity: 'default',
};

const STORAGE_KEY = 'studio.preferences.v1';

type Listener = (prefs: StudioPreferences) => void;
const listeners = new Set<Listener>();

function sanitizePreferences(raw: unknown): StudioPreferences {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_STUDIO_PREFERENCES;
  const obj = raw as Record<string, unknown>;
  return {
    language: isAppLanguage(obj.language) ? obj.language : DEFAULT_STUDIO_PREFERENCES.language,
    presentRenderQuality:
      obj.presentRenderQuality === 'high' ||
      obj.presentRenderQuality === 'performance' ||
      obj.presentRenderQuality === 'auto'
        ? obj.presentRenderQuality
        : DEFAULT_STUDIO_PREFERENCES.presentRenderQuality,
    timelineFps: obj.timelineFps === 30 ? 30 : 60,
    timelineTimeUnit:
      obj.timelineTimeUnit === 's' || obj.timelineTimeUnit === 'frames'
        ? obj.timelineTimeUnit
        : 'ms',
    autoSaveEnabled:
      typeof obj.autoSaveEnabled === 'boolean'
        ? obj.autoSaveEnabled
        : DEFAULT_STUDIO_PREFERENCES.autoSaveEnabled,
    snapToPixel:
      typeof obj.snapToPixel === 'boolean'
        ? obj.snapToPixel
        : DEFAULT_STUDIO_PREFERENCES.snapToPixel,
    showSmartGuides:
      typeof obj.showSmartGuides === 'boolean'
        ? obj.showSmartGuides
        : DEFAULT_STUDIO_PREFERENCES.showSmartGuides,
    gridSize: obj.gridSize === 10 || obj.gridSize === 16 ? obj.gridSize : 8,
    toastPosition:
      obj.toastPosition === 'bottom-center' || obj.toastPosition === 'bottom-right'
        ? obj.toastPosition
        : 'bottom-left',
    uiDensity: obj.uiDensity === 'compact' ? 'compact' : 'default',
  };
}

let cachedPreferences: StudioPreferences | null = null;

export function clearStudioPreferencesCacheForTests(): void {
  cachedPreferences = null;
}

export function readStudioPreferences(): StudioPreferences {
  if (cachedPreferences !== null) return cachedPreferences;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) {
      cachedPreferences = DEFAULT_STUDIO_PREFERENCES;
      return cachedPreferences;
    }
    cachedPreferences = sanitizePreferences(JSON.parse(raw));
    return cachedPreferences;
  } catch {
    cachedPreferences = DEFAULT_STUDIO_PREFERENCES;
    return cachedPreferences;
  }
}

export function updateStudioPreferences(patch: Partial<StudioPreferences>): StudioPreferences {
  const next = sanitizePreferences({ ...readStudioPreferences(), ...patch });
  cachedPreferences = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / sandbox restrictions.
  }
  applyStudioPreferencesToRoot(next);
  for (const listener of listeners) {
    listener(next);
  }
  return next;
}

export function resetStudioPreferences(): StudioPreferences {
  return updateStudioPreferences(DEFAULT_STUDIO_PREFERENCES);
}

export function applyStudioPreferencesToRoot(prefs: StudioPreferences): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.lang = prefs.language;
  root.dataset.language = prefs.language;
  root.dataset.dir = isRtlLanguage(prefs.language) ? 'rtl' : 'ltr';
  root.dataset.uiDensity = prefs.uiDensity;
  root.dataset.toastPosition = prefs.toastPosition;
}

export function useStudioPreferences(): readonly [
  StudioPreferences,
  (patch: Partial<StudioPreferences>) => void,
] {
  const [prefs, setPrefs] = useState<StudioPreferences>(() => readStudioPreferences());
  useEffect(() => {
    const onChange: Listener = (next) => setPrefs(next);
    listeners.add(onChange);
    applyStudioPreferencesToRoot(readStudioPreferences());
    return () => {
      listeners.delete(onChange);
    };
  }, []);
  return [prefs, updateStudioPreferences] as const;
}

/**
 * Computes an adaptive backing-store DPR for Present playback canvases so
 * `Fit W` and high-resolution image artboards stay smooth without over-rasterizing
 * invisible subpixels when CSS `displayScale < 1`.
 */
export function computeEffectivePresentDpr(
  screenWidth: number,
  screenHeight: number,
  displayScale: number,
  nativeDpr: number,
  quality: PresentRenderQuality = 'auto',
): number {
  const safeNative = Math.max(1, Math.min(2, Number.isFinite(nativeDpr) ? nativeDpr : 1));
  const safeW = Math.max(1, screenWidth);
  const safeH = Math.max(1, screenHeight);
  const safeScale = Math.max(0.1, Number.isFinite(displayScale) ? displayScale : 1);

  if (quality === 'high') {
    return safeNative;
  }

  // Match actual screen physical pixel density when downscaled (never rasterize >1x invisible pixels).
  let targetDpr =
    quality === 'performance'
      ? Math.min(1, safeScale)
      : Math.max(1, Math.min(safeNative, safeNative * Math.min(1, safeScale)));

  // Cap total backing-store pixel area to prevent GPU/CPU fillrate lag on large image-heavy pages (e.g. Fit W).
  const maxPixelBudget = quality === 'performance' ? 1_440_000 : 3_200_000;
  const rawArea = safeW * safeH;
  if (rawArea * targetDpr * targetDpr > maxPixelBudget) {
    const budgetDpr = Math.sqrt(maxPixelBudget / rawArea);
    targetDpr = Math.max(0.75, Math.min(targetDpr, budgetDpr));
  }

  return Math.round(targetDpr * 100) / 100;
}
