/** Stable product/file identifiers kept separate from the file-format contract. */
export const PRODUCT_ID = 'studio' as const;
export const PRODUCT_DISPLAY_NAME = 'EcoCore Design Studio' as const;

/** The project extension is a file-format contract, not a live brand alias. */
export const PROJECT_FILE_EXTENSION = 'studio' as const;
export const PROJECT_FILE_SUFFIX = `.${PROJECT_FILE_EXTENSION}` as const;
export const PROJECT_FILE_MIME = 'application/vnd.studio.project+zip' as const;
export const PROJECT_FILE_DESCRIPTION = 'Studio project' as const;
export const DEFAULT_PROJECT_FILE_NAME = `Untitled${PROJECT_FILE_SUFFIX}` as const;

/** Adds a file suffix once while preserving an explicitly supplied suffix. */
export function ensureFileName(value: string, suffix: string, fallbackBase = 'Untitled'): string {
  const trimmed = value.trim();
  const base = trimmed.length === 0 ? fallbackBase : trimmed;
  return base.toLowerCase().endsWith(suffix.toLowerCase()) ? base : `${base}${suffix}`;
}

export function ensureProjectFileName(value: string): string {
  const trimmed = value.trim();
  const withoutLegacySuffix = trimmed.replace(/\.json$/i, '');
  return ensureFileName(withoutLegacySuffix, PROJECT_FILE_SUFFIX);
}
