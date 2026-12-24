const API_BASE_STORAGE_KEY = 'ecobot.apiBaseUrl.v1';

/**
 * Validates and normalizes an optional EcoBot proxy API base URL.
 * Allows empty string (same-origin web app), `https://...`, or loopback `http://localhost` / `http://127.0.0.1`.
 */
export function normalizeEcoBotApiBase(raw: string | undefined | null): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (trimmed.length === 0) return '';
  try {
    const parsed = new URL(trimmed);
    const isHttps = parsed.protocol === 'https:';
    const isLoopbackHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (!isHttps && !isLoopbackHttp) return '';
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/**
 * Reads the configured EcoBot API proxy base URL:
 * 1) Explicit runtime override stored in `localStorage` (`ecobot.apiBaseUrl.v1`)
 * 2) Build-time `VITE_ECOBOT_API_BASE` env var (used for packaged Tauri desktop builds)
 * 3) Empty string (`''`) for same-origin web dev/hosted deployments
 */
export function readEcoBotApiBase(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage !== undefined) {
      const stored = window.localStorage.getItem(API_BASE_STORAGE_KEY);
      const normalized = normalizeEcoBotApiBase(stored);
      if (normalized.length > 0) return normalized;
    }
  } catch {
    // Ignore storage access errors in restricted contexts.
  }

  try {
    const envBase = (import.meta as { readonly env?: Readonly<Record<string, unknown>> }).env?.VITE_ECOBOT_API_BASE;
    if (typeof envBase === 'string') {
      return normalizeEcoBotApiBase(envBase);
    }
  } catch {
    // Ignore missing import.meta.env outside Vite.
  }

  return '';
}

/**
 * Resolves an EcoBot API route (e.g. `/api/ecobot/turn`) against the active base URL.
 * Absolute URLs (`https://...` / `http://...`) are returned unchanged.
 */
export function resolveEcoBotApiUrl(path: string, baseOverride?: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base =
    baseOverride !== undefined
      ? normalizeEcoBotApiBase(baseOverride)
      : readEcoBotApiBase();
  return `${base}${normalizedPath}`;
}
