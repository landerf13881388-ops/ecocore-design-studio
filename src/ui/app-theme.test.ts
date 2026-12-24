// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  APP_THEMES,
  DEFAULT_APP_THEME,
  applyAppTheme,
  isAppThemeId,
  loadAppTheme,
  normalizeAppTheme,
  storeAppTheme,
} from './app-theme';

afterEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

describe('app theme registry', () => {
  it('exposes four themes with unique ids, labels and preview palettes', () => {
    const ids = APP_THEMES.map((theme) => theme.id);
    expect(ids).toEqual(['dark-bw', 'dark-neutral', 'dark-soft', 'light']);
    expect(new Set(ids).size).toBe(ids.length);
    for (const theme of APP_THEMES) {
      expect(theme.label.length).toBeGreaterThan(0);
      expect(theme.kindLabel.length).toBeGreaterThan(0);
      expect(theme.preview.bg).toMatch(/^#/);
      expect(theme.preview.text.length).toBeGreaterThan(0);
      expect(theme.preview.text2.length).toBeGreaterThan(0);
      expect(theme.preview.accent).toMatch(/^#/);
    }
  });

  it('marks dark-bw as the default and validates ids', () => {
    expect(DEFAULT_APP_THEME).toBe('dark-bw');
    expect(APP_THEMES.find((theme) => theme.id === 'dark-bw')?.kind).toBe('dark');
    /* v29: the 'dark-bw' id now carries the "EcoCore Dark" violet look. */
    expect(APP_THEMES.find((theme) => theme.id === 'dark-bw')?.label).toBe('EcoCore Dark');
    expect(APP_THEMES.find((theme) => theme.id === 'dark-neutral')?.label).toBe('Black & White');
    expect(isAppThemeId('light')).toBe(true);
    expect(isAppThemeId('sepia')).toBe(false);
    expect(isAppThemeId(undefined)).toBe(false);
  });

  it('normalizes unknown values to the default', () => {
    expect(normalizeAppTheme('light')).toBe('light');
    expect(normalizeAppTheme('sepia')).toBe('dark-bw');
    expect(normalizeAppTheme(null)).toBe('dark-bw');
    expect(normalizeAppTheme('')).toBe('dark-bw');
  });

  it('maps the dropped dark-blue id to the new default (v29 legacy storage)', () => {
    /* The old 'dark-blue' theme was removed; a stale stored id must fall
       back to the default instead of rendering an unstyled chrome. */
    expect(isAppThemeId('dark-blue')).toBe(false);
    expect(normalizeAppTheme('dark-blue')).toBe('dark-bw');
  });

  it('round-trips a stored choice through localStorage', () => {
    storeAppTheme('dark-neutral');
    expect(loadAppTheme()).toBe('dark-neutral');
    storeAppTheme('light');
    expect(loadAppTheme()).toBe('light');
  });

  it('falls back to the default on corrupt storage', () => {
    window.localStorage.setItem('ecocore.app-theme', 'sepia');
    expect(loadAppTheme()).toBe('dark-bw');
  });

  it('applies the theme as a data-theme attribute on <html>', () => {
    applyAppTheme('dark-soft');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark-soft');
    applyAppTheme('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });
});
