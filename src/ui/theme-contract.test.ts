import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_THEMES, DEFAULT_APP_THEME } from './app-theme';
import { WORKSPACE_BACKGROUNDS } from './workspace-theme';

/**
 * Theme + stacking contract guards.
 *
 * The stacking rule below comes from a real user report on v20:
 *
 * 1. "Menu clipped when opened" — the File dropdown (.menu-popover) is an
 *    absolutely positioned child of .topbar, so it can only paint at the
 *    topbar's own stacking level. When the topbar itself has no explicit
 *    z-index (or gets one implicitly from backdrop-filter) the isolated
 *    stage paints over the dropdown the moment it hangs below the header.
 *    The contract: .topbar keeps an explicit positive z-index BELOW the
 *    dialog layer (50) so the menu floats above the workspace but dialogs
 *    still cover it, and the topbar carries no backdrop-filter.
 *
 * 2. "White mixed into black, old software" — any non-neutral surface
 *    (R != B) or translucent fill picks up a milky cast on real monitor
 *    profiles. The contract: every neutral token is exactly R=G=B and
 *    every surface is SOLID (v28 removed the last translucent fills).
 */
const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
/** The stylesheet with /*…*&#47; comments stripped — guards below must hold
 * for SHIPPED code, not for historical notes in comments. */
const cssCode = css.replace(/\/\*[\s\S]*?\*\//g, '');

function ruleBlock(selector: string): string {
  /* Anchored at line start (^m): a bare unanchored match would also hit
     compound rules instead of the standalone rule these contracts are
     about. */
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const start = css.match(new RegExp(`^${escaped}\\s*\\{`, 'm'));
  if (!start || start.index === undefined) throw new Error(`CSS rule not found: ${selector}`);
  const block = css.slice(start.index);
  const end = block.indexOf('\n}');
  if (end === -1) throw new Error(`CSS rule not terminated: ${selector}`);
  return block.slice(0, end);
}

function tokenValue(name: string): string {
  const match = css.match(new RegExp(`--${name}:\\s*([^;]+);`));
  if (!match || match[1] === undefined) throw new Error(`CSS token not found: --${name}`);
  return match[1].trim();
}

describe('topbar stacking contract (v21 menu fix)', () => {
  it('keeps an explicit z-index on .topbar', () => {
    const z = ruleBlock('.topbar').match(/z-index:\s*(\d+)/);
    expect(z).not.toBeNull();
    expect(Number(z?.[1])).toBeGreaterThan(0);
  });

  it('keeps the topbar below the dialog layer (50) so dialogs cover an open menu', () => {
    const z = Number(ruleBlock('.topbar').match(/z-index:\s*(\d+)/)?.[1]);
    expect(z).toBeLessThan(50);
  });

  it('does not put backdrop-filter on .topbar (it would trap the dropdown invisibly)', () => {
    expect(ruleBlock('.topbar')).not.toMatch(/backdrop-filter/);
  });

  it('keeps the File dropdown positioned above the workspace', () => {
    const z = Number(ruleBlock('.menu-popover').match(/z-index:\s*(\d+)/)?.[1]);
    expect(z).toBeGreaterThanOrEqual(50);
  });
});

describe('surface color contract (v28 solid-only, v29 per-theme families)', () => {
  /** Extract a theme's override block (or :root for the default). Anchored
      at a rule START so a comment merely MENTIONING the selector (the :root
      header note does) can never satisfy the lookup. */
  function themeBlock(id: string): string {
    if (id === DEFAULT_APP_THEME) return css.slice(0, css.indexOf('}', css.indexOf(':root')));
    const start = css.search(new RegExp(`^\\[data-theme='${id}'\\]\\s*\\{`, 'm'));
    expect(start, id).toBeGreaterThan(-1);
    return css.slice(start, css.indexOf('}', start));
  }

  function hexOf(block: string, token: string): [number, number, number] {
    const hex = block.match(new RegExp(`--${token}:\\s*#([0-9a-fA-F]{6})`))?.[1];
    expect(hex, `--${token} must be a 6-digit hex color`).toBeDefined();
    return [
      parseInt(hex!.slice(0, 2), 16),
      parseInt(hex!.slice(2, 4), 16),
      parseInt(hex!.slice(4, 6), 16),
    ];
  }

  it('keeps the default EcoCore Dark surfaces in the violet family (cool cast, B > R)', () => {
    /* The v29 mockup look is DELIBERATELY violet-tinted — the blue channel
       sits slightly above red. The danger this guard prevents is a REGRESSION
       to a WARM cast (R > B), which is what read as "brown/old software" on
       the user's monitor in v20/v27. */
    for (const token of ['surface', 'surface-2', 'surface-3', 'line', 'line-soft', 'line-strong']) {
      const [r, g, b] = hexOf(themeBlock(DEFAULT_APP_THEME), token);
      expect(b, `--${token} blue over red (cool, not warm)`).toBeGreaterThan(r);
    }
  });

  it('keeps the default brand violet (R > G), not the old blue (G > R)', () => {
    const [r, g, b] = hexOf(themeBlock(DEFAULT_APP_THEME), 'brand');
    expect(r, 'brand red over green (violet family)').toBeGreaterThan(g);
    expect(b, 'brand blue dominant').toBeGreaterThan(g);
  });

  it('keeps Black & White + Soft Gray surfaces exactly R=G=B (the v27 neutral contract)', () => {
    /* v27 user demand: "باید مشکی مطلق باشه 000000" — any flat gray above 0
       reads warm on a hot monitor profile. Those two themes stay exactly
       neutral; EcoCore Dark is exempt (its violet cast is the design). */
    for (const id of ['dark-neutral', 'dark-soft']) {
      for (const token of ['surface', 'surface-2', 'surface-3', 'line', 'line-soft', 'line-strong']) {
        const [r, g, b] = hexOf(themeBlock(id), token);
        expect(r, `${id} --${token} red`).toBe(g);
        expect(g, `${id} --${token} green`).toBe(b);
      }
    }
    const neutral = themeBlock('dark-neutral');
    expect(neutral).toMatch(/--bg:\s*#000000/);
    expect(neutral).toMatch(/--surface:\s*#000000/);
    expect(neutral).toMatch(/--topbar-bg:\s*#000000/);
  });

  it('keeps workspace backgrounds in their intended families', () => {
    for (const spec of Object.values(WORKSPACE_BACKGROUNDS)) {
      const hex = spec.color.replace('#', '');
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (spec.id === 'white') expect(spec.color).toBe('#ffffff');
      else if (spec.id === 'violet-night') {
        /* The mockup canvas: cool violet cast, same family as EcoCore Dark. */
        expect(b, `${spec.id} blue over red`).toBeGreaterThan(r);
      } else {
        expect(r, `${spec.id} red`).toBe(g);
        expect(g, `${spec.id} green`).toBe(b);
      }
    }
  });
});

describe('Panel layout contract (v30 — docked, rounded, identical in EVERY theme)', () => {
  /* v30 user feedback on the v29 floating cards: "کرو بودن گوشه ها خوبه اما
     نباید از محل اصلی فاصله بگیرن / باید توی همه ی تم ها کرو باشه / پشت
     پنل ها ی بک گراند هست، اون نباشه". So: flush edge-to-edge, rounded
     canvas-facing corners only, no margins, no per-theme divergence. */

  it('keeps the side panels docked edge-to-edge (no floating margins)', () => {
    /* Comments stripped first — the guard reads SHIPPED declarations, and
       the explanatory comment inside .panel-left mentions the word. */
    const strip = (block: string): string => block.replace(/\/\*[\s\S]*?\*\//g, '');
    const left = strip(ruleBlock('.panel-left'));
    const right = strip(ruleBlock('.panel-right'));
    expect(left, '.panel-left must not carry margins').not.toMatch(/margin/);
    expect(right, '.panel-right must not carry margins').not.toMatch(/margin/);
  });

  it('rounds only the canvas-facing corners of each panel', () => {
    /* Rounding the window-side corners would punch backdrop-colored gaps
       into the true screen edge; the docked sides stay square. */
    const strip = (block: string): string => block.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(strip(ruleBlock('.panel-left'))).toMatch(
      /border-radius:\s*0\s+var\(--panel-radius\)\s+var\(--panel-radius\)\s+0/,
    );
    expect(strip(ruleBlock('.panel-right'))).toMatch(
      /border-radius:\s*var\(--panel-radius\)\s+0\s+0\s+var\(--panel-radius\)/,
    );
  });

  it('scopes no panel shape rules to a single theme (the rounded look is global)', () => {
    expect(cssCode).not.toMatch(/\[data-theme=[^\]]*\]\s*\.panel-left/);
    expect(cssCode).not.toMatch(/\[data-theme=[^\]]*\]\s*\.panel-right/);
  });

  it('tokenizes the brand gradient (no hardcoded blue in the brand marks)', () => {
    // v36.5: the topbar .brand-mark is gone (the File menu owns that slot);
    // the Start Center mark and the About mark remain the brand surfaces.
    expect(ruleBlock('.start-brand-mark')).toMatch(/var\(--brand-grad\)/);
    expect(ruleBlock('.about-mark')).toMatch(/var\(--brand-grad\)/);
    expect(ruleBlock('.tool-indicator')).toMatch(/var\(--brand-glow\)/);
  });
});

describe('token integrity contract (v31 — overlays must follow the active theme)', () => {
  /* v31 user report: the Keyboard Shortcuts overlay ignored the Daylight
     theme and stayed dark-navy. Root cause: `background: var(--panel,
     #111624)` — the --panel token was NEVER DEFINED anywhere, so the
     hardcoded fallback painted in EVERY theme. Two more of the same family:
     .layer-name-input referenced the nonexistent --surface-1 (transparent
     field). Guard: every var() reference must resolve to a token this
     stylesheet actually defines. JS-injected tokens are explicitly
     allowlisted. */

  /** Tokens set from TSX inline styles (not definable in CSS) — each must
      still carry a CSS fallback so a bare run never breaks. */
  const JS_INJECTED_TOKENS = new Set(['--dot-cycle']);

  it('defines every custom property the stylesheet references', () => {
    const defined = new Set(
      [...cssCode.matchAll(/(--[a-zA-Z][a-zA-Z0-9-]*)\s*:/g)]
        .map((m) => m[1])
        .filter((name): name is string => name !== undefined),
    );
    const referenced = new Set(
      [...cssCode.matchAll(/var\((--[a-zA-Z][a-zA-Z0-9-]*)/g)]
        .map((m) => m[1])
        .filter((name): name is string => name !== undefined),
    );
    const missing = [...referenced].filter(
      (name) => !defined.has(name) && !JS_INJECTED_TOKENS.has(name),
    );
    expect(missing, 'undefined CSS custom properties referenced via var()').toEqual([]);
  });

  it('paints the palette + shortcuts overlays with the themed surface', () => {
    const strip = (block: string): string => block.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(strip(ruleBlock('.palette'))).toMatch(/background:\s*var\(--surface\)/);
    expect(strip(ruleBlock('.shortcuts'))).toMatch(/background:\s*var\(--surface\)/);
  });

  it('paints the layer rename input with a real control token', () => {
    const strip = (block: string): string => block.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(strip(ruleBlock('.layer-name-input'))).toMatch(/background:\s*var\(--control-bg\)/);
  });
});

describe('tauri window config contract', () => {
  it('uses PascalCase theme ("Dark"/"Light") — the CLI schema rejects lowercase', () => {
    /* The @tauri-apps/cli JSON schema only accepts the enum variants
       "Light"/"Dark", while the Rust runtime lowercases whatever it gets.
       A lowercase "dark" passes cargo check but bricks `tauri dev` with
       'is not valid under any of the schemas listed in the anyOf keyword'
       — the v21→v22 hotfix. This guard keeps both sides happy. */
    const conf = JSON.parse(
      readFileSync(new URL('../../src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
    ) as { app: { windows: { theme?: string }[] } };
    const theme = conf.app.windows[0]?.theme;
    expect(theme === 'Dark' || theme === 'Light' || theme === undefined).toBe(true);
  });
});

describe('no-glass lightweight contract (v28 — Liquid Glass fully removed)', () => {
  /**
   * v28 user decision: "کلا لیکویید رو حذف کن، بنظرم خراب کرد" + "کار با
   * برنامه اصلا حس سبکی رو نمیده". The Liquid Glass material (backdrop-filter
   * everywhere) was the single heaviest GPU cost in the app — it re-samples
   * its backdrop on every canvas repaint (zoom, pan, node drag) and every
   * scroll frame — and its translucent fills mixed a milky cast into the
   * dark surfaces ("old software" look). These guards keep the removal
   * permanent: zero filters, zero translucent chrome, zero glass tokens.
   */

  it('contains NO backdrop-filter anywhere in the stylesheet', () => {
    expect(cssCode).not.toMatch(/backdrop-filter/);
  });

  it('contains no [data-glass] hooks, glass tokens or ambient scene remnants', () => {
    expect(cssCode).not.toMatch(/data-glass/);
    expect(cssCode).not.toMatch(/--glass-[a-z]/);
    expect(cssCode).not.toMatch(/--ambient-/);
    expect(cssCode).not.toContain('.app-ambient');
    expect(cssCode).not.toContain('.glass-demo');
  });

  it('renders every floating chrome surface as a SOLID fill (no rgba backgrounds)', () => {
    /* The menus, chips and overlays that once were translucent now sit on
       opaque surface tokens — depth comes from hairlines and shadows
       (shadows may legitimately use rgba black). */
    for (const selector of ['.menu-popover', '.zoom-bar', '.stage-hint', '.canvas-tools', '.context-menu']) {
      const block = ruleBlock(selector);
      const background = block.match(/background:\s*([^;]+);/)?.[1] ?? '';
      expect(background, `${selector} background`).toMatch(/var\(--surface/);
      expect(background, `${selector} must not use a translucent fill`).not.toMatch(
        /rgba\([\d.]+,\s*[\d.]+,\s*[\d.]+,\s*0?\.\d+\)/,
      );
    }
  });

  it('keeps dialogs single-scrimmed (no filter on the backdrop layer)', () => {
    expect(ruleBlock('.modal-backdrop')).not.toMatch(/backdrop-filter/);
    expect(ruleBlock('.start-center-backdrop')).not.toMatch(/backdrop-filter/);
    expect(ruleBlock('.busy-overlay')).not.toMatch(/backdrop-filter/);
  });

  it('keeps the app free of continuous/repaint-heavy animation (transform/opacity only)', () => {
    /* No `transition: all`, no transition on filter/box-shadow across the
       chrome — hover feedback repaints a small element at most. */
    expect(cssCode).not.toMatch(/transition:[^;]*\ball\b/);
    expect(cssCode).not.toMatch(/transition:[^;]*(filter|backdrop)/);
  });

  it('applies only the theme before first paint (index.html has no glass branch)', () => {
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    expect(html).toContain('ecocore.app-theme');
    expect(html).not.toContain('liquid-glass');
    expect(html).not.toContain('data-glass');
  });
});

describe('app theme registry ↔ styles.css sync', () => {
  const REQUIRED_OVERRIDE_TOKENS = [
    'bg',
    'surface',
    'surface-2',
    'surface-3',
    'line',
    'line-soft',
    'line-strong',
    'text',
    'topbar-bg',
    'scrim',
    'accent-text',
    'tint-weak',
    'tint-soft',
    'brand',
    'brand-grad',
    'control-bg',
    'control-line',
    'alpha-grid',
  ] as const;

  it('has a [data-theme] override block for every non-default theme', () => {
    for (const theme of APP_THEMES) {
      if (theme.id === DEFAULT_APP_THEME) continue;
      expect(css, `missing [data-theme='${theme.id}'] block`).toContain(`[data-theme='${theme.id}']`);
    }
  });

  it('defines the full token set inside every override block', () => {
    for (const theme of APP_THEMES) {
      if (theme.id === DEFAULT_APP_THEME) continue;
      const start = css.indexOf(`[data-theme='${theme.id}']`);
      expect(start, theme.id).toBeGreaterThan(-1);
      const block = css.slice(start, css.indexOf('}', start));
      for (const token of REQUIRED_OVERRIDE_TOKENS) {
        expect(block, `${theme.id} → --${token}`).toContain(`--${token}:`);
      }
    }
  });

  it('keeps the no-FOUC inline script in index.html in sync with the registry', () => {
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    expect(html).toContain('ecocore.app-theme');
    for (const theme of APP_THEMES) {
      expect(html, `index.html must know theme id ${theme.id}`).toContain(theme.id);
    }
  });
});
