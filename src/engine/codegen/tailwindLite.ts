/**
 * Zero-script, XSS-safe Tailwind CSS utility compiler for EcoCode Live Preview
 * and Code -> Design DOM extraction (`domExtract.ts`).
 *
 * Allows standalone HTML using `<script src="https://cdn.tailwindcss.com">` or
 * React + Tailwind files to render full utility styles (grids, flex, glassmorphism,
 * gradients, shadows, borders, typography, colors with /opacity) even inside a
 * script-disabled `sandbox="allow-same-origin"` extraction iframe.
 */

export function escapeCssSelectorClass(cls: string): string {
  return cls.replace(/([^a-zA-Z0-9_-])/g, '\\$1');
}

const TW_SPACING_SCALE: Readonly<Record<string, string>> = {
  '0': '0px',
  px: '1px',
  '0.5': '2px',
  '1': '4px',
  '1.5': '6px',
  '2': '8px',
  '2.5': '10px',
  '3': '12px',
  '3.5': '14px',
  '4': '16px',
  '5': '20px',
  '6': '24px',
  '7': '28px',
  '8': '32px',
  '9': '36px',
  '10': '40px',
  '11': '44px',
  '12': '48px',
  '14': '56px',
  '16': '64px',
  '18': '72px',
  '20': '80px',
  '24': '96px',
  '28': '112px',
  '32': '128px',
  '36': '144px',
  '40': '160px',
  '44': '176px',
  '48': '192px',
  '52': '208px',
  '56': '224px',
  '60': '240px',
  '64': '256px',
  '72': '288px',
  '80': '320px',
  '96': '384px',
};

const TW_MAX_WIDTH_SCALE: Readonly<Record<string, string>> = {
  none: 'none',
  xs: '320px',
  sm: '384px',
  md: '448px',
  lg: '512px',
  xl: '576px',
  '2xl': '672px',
  '3xl': '768px',
  '4xl': '896px',
  '5xl': '1024px',
  '6xl': '1152px',
  '7xl': '1280px',
  full: '100%',
  min: 'min-content',
  max: 'max-content',
  fit: 'fit-content',
};

const TW_FRACTIONS: Readonly<Record<string, string>> = {
  '1/2': '50%',
  '1/3': '33.333333%',
  '2/3': '66.666667%',
  '1/4': '25%',
  '2/4': '50%',
  '3/4': '75%',
  '1/5': '20%',
  '2/5': '40%',
  '3/5': '60%',
  '4/5': '80%',
  '1/6': '16.666667%',
  '5/6': '83.333333%',
  '1/12': '8.333333%',
  '2/12': '16.666667%',
  '3/12': '25%',
  '4/12': '33.333333%',
  '6/12': '50%',
  '8/12': '66.666667%',
  '9/12': '75%',
  '10/12': '83.333333%',
  '12/12': '100%',
};

/** Full Tailwind v3 standard color palette (all 22 families × 11 shades + white/black). */
const TW_PALETTE: Readonly<Record<string, readonly string[]>> = {
  slate: ['#f8fafc', '#f1f5f9', '#e2e8f0', '#cbd5e1', '#94a3b8', '#64748b', '#475569', '#334155', '#1e293b', '#0f172a', '#020617'],
  gray: ['#f9fafb', '#f3f4f6', '#e5e7eb', '#d1d5db', '#9ca3af', '#6b7280', '#4b5563', '#374151', '#1f2937', '#111827', '#030712'],
  zinc: ['#fafafa', '#f4f4f5', '#e4e4e7', '#d4d4d8', '#a1a1aa', '#71717a', '#52525b', '#3f3f46', '#27272a', '#18181b', '#09090b'],
  neutral: ['#fafafa', '#f5f5f5', '#e5e5e5', '#d4d4d4', '#a3a3a3', '#737373', '#525252', '#404040', '#262626', '#171717', '#0a0a0a'],
  stone: ['#fafaf9', '#f5f5f4', '#e7e5e4', '#d6d3d1', '#a8a29e', '#78716c', '#57534e', '#44403c', '#292524', '#1c1917', '#0c0a09'],
  red: ['#fef2f2', '#fee2e2', '#fecaca', '#fca5a5', '#f87171', '#ef4444', '#dc2626', '#b91c1c', '#991b1b', '#7f1d1d', '#450a0a'],
  orange: ['#fff7ed', '#ffedd5', '#fed7aa', '#fdba74', '#fb923c', '#f97316', '#ea580c', '#c2410c', '#9a3412', '#7c2d12', '#431407'],
  amber: ['#fffbeb', '#fef3c7', '#fde68a', '#fcd34d', '#fbbf24', '#f59e0b', '#d97706', '#b45309', '#92400e', '#78350f', '#451a03'],
  yellow: ['#fefce8', '#fef9c3', '#fef08a', '#fde047', '#facc15', '#eab308', '#ca8a04', '#a16207', '#854d0e', '#713f12', '#422006'],
  lime: ['#f7fee7', '#ecfccb', '#d9f99d', '#bef264', '#a3e635', '#84cc16', '#65a30d', '#4d7c0f', '#3f6212', '#365314', '#1a2e05'],
  green: ['#f0fdf4', '#dcfce7', '#bbf7d0', '#86efac', '#4ade80', '#22c55e', '#16a34a', '#15803d', '#166534', '#14532d', '#052e16'],
  emerald: ['#ecfdf5', '#d1fae5', '#a7f3d0', '#6ee7b7', '#34d399', '#10b981', '#059669', '#047857', '#065f46', '#064e3b', '#022c22'],
  teal: ['#f0fdfa', '#ccfbf1', '#99f6e4', '#5eead4', '#2dd4bf', '#14b8a6', '#0d9488', '#0f766e', '#115e59', '#134e4a', '#042f2e'],
  cyan: ['#ecfeff', '#cffafe', '#a5f3fc', '#67e8f9', '#22d3ee', '#06b6d4', '#0891b2', '#0e7490', '#155e75', '#164e63', '#083344'],
  sky: ['#f0f9ff', '#e0f2fe', '#bae6fd', '#7dd3fc', '#38bdf8', '#0ea5e9', '#0284c7', '#0369a1', '#075985', '#0c4a6e', '#082f49'],
  blue: ['#eff6ff', '#dbeafe', '#bfdbfe', '#93c5fd', '#60a5fa', '#3b82f6', '#2563eb', '#1d4ed8', '#1e40af', '#1e3a8a', '#172554'],
  indigo: ['#eef2ff', '#e0e7ff', '#c7d2fe', '#a5b4fc', '#818cf8', '#6366f1', '#4f46e5', '#4338ca', '#3730a3', '#312e81', '#1e1b4b'],
  violet: ['#f5f3ff', '#ede9fe', '#ddd6fe', '#c4b5fd', '#a78bfa', '#8b5cf6', '#7c3aed', '#6d28d9', '#5b21b6', '#4c1d95', '#2e1065'],
  purple: ['#faf5ff', '#f3e8ff', '#e9d5ff', '#d8b4fe', '#c084fc', '#a855f7', '#9333ea', '#7e22ce', '#6b21a8', '#581c87', '#3b0764'],
  fuchsia: ['#fdf4ff', '#fae8ff', '#f5d0fe', '#f0abfc', '#e879f9', '#d946ef', '#c026d3', '#a21caf', '#86198f', '#701a75', '#4a044e'],
  pink: ['#fdf2f8', '#fce7f3', '#fbcfe8', '#f9a8d4', '#f472b6', '#ec4899', '#db2777', '#be185d', '#9d174d', '#831843', '#500724'],
  rose: ['#fff1f2', '#ffe4e6', '#fecdd3', '#fda4af', '#fb7185', '#f43f5e', '#e11d48', '#be123c', '#9f1239', '#881337', '#4c0519'],
};

const SHADE_INDEX: Readonly<Record<string, number>> = {
  '50': 0,
  '100': 1,
  '200': 2,
  '300': 3,
  '400': 4,
  '500': 5,
  '600': 6,
  '700': 7,
  '800': 8,
  '900': 9,
  '950': 10,
};

function lookupBaseColor(token: string): string | null {
  if (token === 'white') return '#ffffff';
  if (token === 'black') return '#000000';
  if (token === 'transparent') return 'transparent';
  const dash = token.lastIndexOf('-');
  if (dash <= 0) return null;
  const family = token.slice(0, dash);
  const shade = token.slice(dash + 1);
  const idx = SHADE_INDEX[shade];
  if (idx === undefined) return null;
  return TW_PALETTE[family]?.[idx] ?? null;
}

export function resolveTailwindColor(raw: string): string | null {
  if (raw.startsWith('[') && raw.endsWith(']')) {
    return raw.slice(1, -1).replace(/_/g, ' ');
  }
  const slashIdx = raw.indexOf('/');
  if (slashIdx > 0) {
    const basePart = raw.slice(0, slashIdx);
    const alphaPart = raw.slice(slashIdx + 1);
    const base = lookupBaseColor(basePart);
    const alphaNum = alphaPart.startsWith('[') && alphaPart.endsWith(']')
      ? parseFloat(alphaPart.slice(1, -1))
      : Number(alphaPart) / 100;
    if (base && base.startsWith('#') && base.length === 7 && Number.isFinite(alphaNum)) {
      const r = parseInt(base.slice(1, 3), 16);
      const g = parseInt(base.slice(3, 5), 16);
      const b = parseInt(base.slice(5, 7), 16);
      const a = Math.max(0, Math.min(1, alphaNum));
      return `rgba(${r}, ${g}, ${b}, ${a})`;
    }
  }
  return lookupBaseColor(raw);
}

function resolveTailwindSize(raw: string, isMaxWidth = false): string | null {
  if (raw.startsWith('[') && raw.endsWith(']')) {
    return raw.slice(1, -1).replace(/_/g, ' ');
  }
  if (isMaxWidth && TW_MAX_WIDTH_SCALE[raw]) return TW_MAX_WIDTH_SCALE[raw]!;
  if (raw === 'full') return '100%';
  if (raw === 'screen') return '100vh';
  if (raw === 'auto') return 'auto';
  if (raw === 'fit') return 'fit-content';
  if (raw === 'min') return 'min-content';
  if (raw === 'max') return 'max-content';
  if (TW_FRACTIONS[raw]) return TW_FRACTIONS[raw]!;
  if (TW_SPACING_SCALE[raw]) return TW_SPACING_SCALE[raw]!;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    return `${parseFloat(raw) * 4}px`;
  }
  return null;
}

const TW_FONT_SIZE: Readonly<Record<string, { size: string; lh: string }>> = {
  xs: { size: '12px', lh: '1.35' },
  sm: { size: '14px', lh: '1.4' },
  base: { size: '16px', lh: '1.5' },
  lg: { size: '18px', lh: '1.45' },
  xl: { size: '20px', lh: '1.4' },
  '2xl': { size: '24px', lh: '1.3' },
  '3xl': { size: '30px', lh: '1.2' },
  '4xl': { size: '36px', lh: '1.15' },
  '5xl': { size: '48px', lh: '1.1' },
  '6xl': { size: '60px', lh: '1.05' },
  '7xl': { size: '72px', lh: '1' },
};

const TW_SHADOWS: Readonly<Record<string, string>> = {
  'shadow-sm': '0 1px 2px rgba(0, 0, 0, 0.25)',
  shadow: '0 2px 6px rgba(0, 0, 0, 0.3)',
  'shadow-md': '0 4px 10px rgba(0, 0, 0, 0.35)',
  'shadow-lg': '0 10px 20px rgba(0, 0, 0, 0.4)',
  'shadow-xl': '0 16px 32px rgba(0, 0, 0, 0.45)',
  'shadow-2xl': '0 24px 48px rgba(0, 0, 0, 0.55)',
  'shadow-none': 'none',
};

const TW_BLURS: Readonly<Record<string, string>> = {
  'backdrop-blur-none': 'none',
  'backdrop-blur-sm': 'blur(4px)',
  'backdrop-blur': 'blur(8px)',
  'backdrop-blur-md': 'blur(12px)',
  'backdrop-blur-lg': 'blur(16px)',
  'backdrop-blur-xl': 'blur(24px)',
  'backdrop-blur-2xl': 'blur(40px)',
  'backdrop-blur-3xl': 'blur(64px)',
};

const TW_LAYER_BLURS: Readonly<Record<string, string>> = {
  'blur-none': 'none',
  'blur-sm': 'blur(4px)',
  blur: 'blur(8px)',
  'blur-md': 'blur(12px)',
  'blur-lg': 'blur(16px)',
  'blur-xl': 'blur(24px)',
  'blur-2xl': 'blur(40px)',
  'blur-3xl': 'blur(64px)',
};

const TW_GRADIENT_DIRS: Readonly<Record<string, string>> = {
  'bg-gradient-to-t': 'to top',
  'bg-gradient-to-tr': 'to top right',
  'bg-gradient-to-r': 'to right',
  'bg-gradient-to-br': 'to bottom right',
  'bg-gradient-to-b': 'to bottom',
  'bg-gradient-to-bl': 'to bottom left',
  'bg-gradient-to-l': 'to left',
  'bg-gradient-to-tl': 'to top left',
};

/**
 * Converts a single resting Tailwind utility class into CSS declarations.
 * Skips interactive/pseudo state prefixes (`hover:`, `active:`, `focus:`, etc.)
 * so resting element appearance is captured accurately.
 */
export function tailwindClassToDecl(rawCls: string): string | null {
  if (!rawCls) return null;
  // Skip interactive/state variants; optionally allow desktop breakpoint prefixes
  if (rawCls.includes(':')) {
    return null;
  }

  const cls = rawCls;
  if (cls === 'flex') return 'display: flex;';
  if (cls === 'inline-flex') return 'display: inline-flex;';
  if (cls === 'grid') return 'display: grid;';
  if (cls === 'inline-grid') return 'display: inline-grid;';
  if (cls === 'block') return 'display: block;';
  if (cls === 'inline-block') return 'display: inline-block;';
  if (cls === 'hidden') return 'display: none;';
  if (cls === 'flex-col') return 'flex-direction: column;';
  if (cls === 'flex-row') return 'flex-direction: row;';
  if (cls === 'flex-row-reverse') return 'flex-direction: row-reverse;';
  if (cls === 'flex-col-reverse') return 'flex-direction: column-reverse;';
  if (cls === 'flex-wrap') return 'flex-wrap: wrap;';
  if (cls === 'flex-1') return 'flex: 1 1 0%;';
  if (cls === 'flex-auto') return 'flex: 1 1 auto;';
  if (cls === 'flex-none') return 'flex: none;';
  if (cls === 'shrink-0') return 'flex-shrink: 0;';
  if (cls === 'grow') return 'flex-grow: 1;';
  if (cls === 'min-w-0') return 'min-width: 0px;';
  if (cls === 'min-h-0') return 'min-height: 0px;';
  if (cls === 'relative') return 'position: relative;';
  if (cls === 'absolute') return 'position: absolute;';
  if (cls === 'fixed') return 'position: fixed;';
  if (cls === 'sticky') return 'position: sticky;';
  if (cls === 'inset-0') return 'inset: 0;';
  if (cls === 'mx-auto') return 'margin-left: auto; margin-right: auto;';
  if (cls === 'my-auto') return 'margin-top: auto; margin-bottom: auto;';
  if (cls === 'm-auto') return 'margin: auto;';
  if (cls === 'items-center') return 'align-items: center;';
  if (cls === 'items-start') return 'align-items: flex-start;';
  if (cls === 'items-end') return 'align-items: flex-end;';
  if (cls === 'items-stretch') return 'align-items: stretch;';
  if (cls === 'self-start') return 'align-self: flex-start;';
  if (cls === 'self-center') return 'align-self: center;';
  if (cls === 'self-end') return 'align-self: flex-end;';
  if (cls === 'self-stretch') return 'align-self: stretch;';
  if (cls === 'justify-center') return 'justify-content: center;';
  if (cls === 'justify-between') return 'justify-content: space-between;';
  if (cls === 'justify-around') return 'justify-content: space-around;';
  if (cls === 'justify-evenly') return 'justify-content: space-evenly;';
  if (cls === 'justify-start') return 'justify-content: flex-start;';
  if (cls === 'justify-end') return 'justify-content: flex-end;';
  if (cls === 'justify-items-start') return 'justify-items: start;';
  if (cls === 'justify-items-center') return 'justify-items: center;';
  if (cls === 'justify-items-end') return 'justify-items: end;';
  if (cls === 'justify-items-stretch') return 'justify-items: stretch;';
  if (cls === 'content-start') return 'align-content: flex-start;';
  if (cls === 'content-center') return 'align-content: center;';
  if (cls === 'content-end') return 'align-content: flex-end;';
  if (cls === 'content-between') return 'align-content: space-between;';
  if (cls === 'content-around') return 'align-content: space-around;';
  if (cls === 'content-evenly') return 'align-content: space-evenly;';
  if (cls === 'place-items-center') return 'place-items: center;';
  if (cls === 'place-content-center') return 'place-content: center;';
  if (cls === 'overflow-hidden') return 'overflow: hidden;';
  if (cls === 'overflow-clip') return 'overflow: clip;';
  if (cls === 'overflow-auto') return 'overflow: auto;';
  if (cls === 'overflow-y-auto') return 'overflow-y: auto;';
  if (cls === 'overflow-x-auto') return 'overflow-x: auto;';
  if (cls === 'overflow-x-hidden') return 'overflow-x: hidden;';
  if (cls === 'overflow-y-hidden') return 'overflow-y: hidden;';
  if (cls === 'cursor-pointer') return 'cursor: pointer;';
  if (cls === 'select-none') return 'user-select: none;';
  if (cls === 'no-underline') return 'text-decoration: none;';
  if (cls === 'underline') return 'text-decoration: underline;';
  if (cls === 'line-through') return 'text-decoration: line-through;';
  if (cls === 'italic') return 'font-style: italic;';
  if (cls === 'not-italic') return 'font-style: normal;';
  if (cls === 'uppercase') return 'text-transform: uppercase;';
  if (cls === 'lowercase') return 'text-transform: lowercase;';
  if (cls === 'capitalize') return 'text-transform: capitalize;';
  if (cls === 'truncate') return 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';
  if (cls === 'whitespace-nowrap') return 'white-space: nowrap;';
  if (cls === 'whitespace-pre') return 'white-space: pre;';
  if (cls === 'whitespace-pre-wrap') return 'white-space: pre-wrap;';
  if (cls === 'text-center') return 'text-align: center;';
  if (cls === 'text-right') return 'text-align: right;';
  if (cls === 'text-left') return 'text-align: left;';
  if (cls === 'font-thin') return 'font-weight: 100;';
  if (cls === 'font-extralight') return 'font-weight: 200;';
  if (cls === 'font-light') return 'font-weight: 300;';
  if (cls === 'font-normal') return 'font-weight: 400;';
  if (cls === 'font-medium') return 'font-weight: 500;';
  if (cls === 'font-semibold') return 'font-weight: 600;';
  if (cls === 'font-bold') return 'font-weight: 700;';
  if (cls === 'font-extrabold') return 'font-weight: 800;';
  if (cls === 'font-black') return 'font-weight: 900;';
  if (cls === 'font-mono') return 'font-family: ui-monospace, SFMono-Regular, Menlo, monospace;';
  if (cls === 'rounded-none') return 'border-radius: 0px;';
  if (cls === 'rounded-sm') return 'border-radius: 2px;';
  if (cls === 'rounded') return 'border-radius: 4px;';
  if (cls === 'rounded-md') return 'border-radius: 6px;';
  if (cls === 'rounded-lg') return 'border-radius: 8px;';
  if (cls === 'rounded-xl') return 'border-radius: 12px;';
  if (cls === 'rounded-2xl') return 'border-radius: 16px;';
  if (cls === 'rounded-3xl') return 'border-radius: 24px;';
  if (cls === 'rounded-full') return 'border-radius: 9999px;';
  if (cls === 'border-solid') return 'border-style: solid;';
  if (cls === 'border') return 'border-width: 1px; border-style: solid;';
  if (cls === 'border-0') return 'border-width: 0px;';
  if (cls === 'border-2') return 'border-width: 2px; border-style: solid;';
  if (cls === 'border-4') return 'border-width: 4px; border-style: solid;';
  if (cls === 'border-t') return 'border-top-width: 1px; border-top-style: solid;';
  if (cls === 'border-b') return 'border-bottom-width: 1px; border-bottom-style: solid;';
  if (cls === 'min-h-screen') return 'min-height: 100vh;';
  if (cls === 'h-screen') return 'height: 100vh;';
  if (cls === 'w-screen') return 'width: 100vw;';
  if (cls === 'w-full') return 'width: 100%;';
  if (cls === 'h-full') return 'height: 100%;';
  if (cls === 'aspect-square') return 'aspect-ratio: 1 / 1;';
  if (cls === 'aspect-video') return 'aspect-ratio: 16 / 9;';
  if (cls === 'object-cover') return 'object-fit: cover;';
  if (cls === 'object-contain') return 'object-fit: contain;';

  if (TW_SHADOWS[cls]) return `box-shadow: ${TW_SHADOWS[cls]};`;
  if (TW_LAYER_BLURS[cls]) return `filter: ${TW_LAYER_BLURS[cls]};`;
  if (TW_BLURS[cls]) return `backdrop-filter: ${TW_BLURS[cls]}; -webkit-backdrop-filter: ${TW_BLURS[cls]};`;
  if (TW_GRADIENT_DIRS[cls]) {
    return `background-image: linear-gradient(${TW_GRADIENT_DIRS[cls]}, var(--tw-gradient-stops, var(--tw-gradient-from, #1e1b4b), var(--tw-gradient-to, #0f172a)));`;
  }
  if (cls.startsWith('from-')) {
    const c = resolveTailwindColor(cls.slice(5));
    if (c) return `--tw-gradient-from: ${c}; --tw-gradient-stops: var(--tw-gradient-from), var(--tw-gradient-to, transparent);`;
  }
  if (cls.startsWith('via-')) {
    const c = resolveTailwindColor(cls.slice(4));
    if (c) return `--tw-gradient-stops: var(--tw-gradient-from, #1e1b4b), ${c}, var(--tw-gradient-to, #0f172a);`;
  }
  if (cls.startsWith('to-')) {
    const c = resolveTailwindColor(cls.slice(3));
    if (c) return `--tw-gradient-to: ${c};`;
  }

  const mGridCols = /^grid-cols-(\d+)$/.exec(cls);
  if (mGridCols) return `grid-template-columns: repeat(${mGridCols[1]}, minmax(0, 1fr));`;
  const mGridRows = /^grid-rows-(\d+)$/.exec(cls);
  if (mGridRows) return `grid-template-rows: repeat(${mGridRows[1]}, minmax(0, 1fr));`;
  if (cls === 'col-span-full') return 'grid-column: 1 / -1;';
  const mColSpan = /^col-span-(\d+)$/.exec(cls);
  if (mColSpan) return `grid-column: span ${mColSpan[1]} / span ${mColSpan[1]};`;
  const mRowSpan = /^row-span-(\d+)$/.exec(cls);
  if (mRowSpan) return `grid-row: span ${mRowSpan[1]} / span ${mRowSpan[1]};`;

  const mSize = /^size-(.+)$/.exec(cls);
  if (mSize) {
    const v = resolveTailwindSize(mSize[1]!);
    if (v) return `width: ${v}; height: ${v};`;
  }

  const mSimple = /^(w|h|min-w|max-w|min-h|max-h|p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml|gap|gap-x|gap-y|left|top|right|bottom|z)-(.+)$/.exec(cls);
  if (mSimple) {
    const [, prefix, rest] = mSimple;
    const val = resolveTailwindSize(rest!, prefix === 'max-w');
    if (val) {
      switch (prefix) {
        case 'w': return `width: ${val};`;
        case 'h': return `height: ${val};`;
        case 'min-w': return `min-width: ${val};`;
        case 'max-w': return `max-width: ${val};`;
        case 'min-h': return `min-height: ${val};`;
        case 'max-h': return `max-height: ${val};`;
        case 'p': return `padding: ${val};`;
        case 'px': return `padding-left: ${val}; padding-right: ${val};`;
        case 'py': return `padding-top: ${val}; padding-bottom: ${val};`;
        case 'pt': return `padding-top: ${val};`;
        case 'pr': return `padding-right: ${val};`;
        case 'pb': return `padding-bottom: ${val};`;
        case 'pl': return `padding-left: ${val};`;
        case 'm': return `margin: ${val};`;
        case 'mx': return `margin-left: ${val}; margin-right: ${val};`;
        case 'my': return `margin-top: ${val}; margin-bottom: ${val};`;
        case 'mt': return `margin-top: ${val};`;
        case 'mr': return `margin-right: ${val};`;
        case 'mb': return `margin-bottom: ${val};`;
        case 'ml': return `margin-left: ${val};`;
        case 'gap': return `gap: ${val};`;
        case 'gap-x': return `column-gap: ${val};`;
        case 'gap-y': return `row-gap: ${val};`;
        case 'left': return `left: ${val};`;
        case 'top': return `top: ${val};`;
        case 'right': return `right: ${val};`;
        case 'bottom': return `bottom: ${val};`;
        case 'z': return `z-index: ${val};`;
      }
    }
  }

  if (cls.startsWith('bg-')) {
    const c = resolveTailwindColor(cls.slice(3));
    if (c) return `background-color: ${c};`;
  }
  if (cls.startsWith('text-')) {
    const rest = cls.slice(5);
    if (rest.startsWith('[') && rest.endsWith(']')) {
      const inner = rest.slice(1, -1);
      if (/^\d/.test(inner)) return `font-size: ${inner};`;
      return `color: ${inner};`;
    }
    const c = resolveTailwindColor(rest);
    if (c) return `color: ${c};`;
    const fs = TW_FONT_SIZE[rest];
    if (fs) return `font-size: ${fs.size}; line-height: ${fs.lh};`;
  }
  if (cls.startsWith('rounded-')) {
    const val = resolveTailwindSize(cls.slice(8));
    if (val) return `border-radius: ${val};`;
  }
  if (cls.startsWith('border-')) {
    const rest = cls.slice(7);
    if (rest.startsWith('[') && rest.endsWith(']')) {
      const inner = rest.slice(1, -1).trim();
      if (/^(\d+(\.\d+)?(px|rem|em)|0)$/.test(inner)) {
        return `border-width: ${inner}; border-style: solid;`;
      }
    }
    const c = resolveTailwindColor(rest);
    if (c) return `border-color: ${c}; border-style: solid;`;
    const val = resolveTailwindSize(rest);
    if (val) return `border-width: ${val}; border-style: solid;`;
  }
  const mRotate = /^(-?)rotate-\[([^\]]+)\]$/.exec(cls);
  if (mRotate) {
    return `transform: rotate(${mRotate[1] === '-' ? '-' : ''}${mRotate[2]});`;
  }
  if (cls.startsWith('opacity-')) {
    const raw = cls.slice(8);
    if (raw.startsWith('[') && raw.endsWith(']')) {
      return `opacity: ${raw.slice(1, -1)};`;
    }
    const n = Number(raw);
    if (Number.isFinite(n)) return `opacity: ${n / 100};`;
  }
  if (cls.startsWith('font-[') && cls.endsWith(']')) {
    const inner = cls.slice(6, -1);
    if (/^\d+$/.test(inner)) return `font-weight: ${inner};`;
    return `font-family: ${inner.replace(/_/g, ' ')};`;
  }
  if (cls.startsWith('leading-')) {
    const rest = cls.slice(8);
    if (rest.startsWith('[') && rest.endsWith(']')) return `line-height: ${rest.slice(1, -1)};`;
    const map: Record<string, string> = { none: '1', tight: '1.25', snug: '1.375', normal: '1.5', relaxed: '1.625', loose: '2' };
    if (map[rest]) return `line-height: ${map[rest]};`;
  }
  if (cls.startsWith('tracking-')) {
    const rest = cls.slice(9);
    if (rest.startsWith('[') && rest.endsWith(']')) return `letter-spacing: ${rest.slice(1, -1)};`;
    const map: Record<string, string> = { tighter: '-0.05em', tight: '-0.025em', normal: '0em', wide: '0.025em', wider: '0.05em', widest: '0.1em' };
    if (map[rest]) return `letter-spacing: ${map[rest]};`;
  }
  if (cls.startsWith('shadow-[') && cls.endsWith(']')) {
    return `box-shadow: ${cls.slice(8, -1).replace(/_/g, ' ')};`;
  }
  if (cls.startsWith('drop-shadow-[') && cls.endsWith(']')) {
    return `filter: drop-shadow(${cls.slice(13, -1).replace(/_/g, ' ')});`;
  }
  if (cls.startsWith('blur-[') && cls.endsWith(']')) {
    return `filter: blur(${cls.slice(6, -1)});`;
  }
  if (cls.startsWith('backdrop-blur-[') && cls.endsWith(']')) {
    const inner = cls.slice(15, -1);
    return `backdrop-filter: blur(${inner}); -webkit-backdrop-filter: blur(${inner});`;
  }
  return null;
}

/**
 * Scans an HTML string for `class="..."` tokens and emits a self-contained CSS
 * stylesheet (including Tailwind preflight reset + `space-y-*`/`space-x-*` rules)
 * whenever Tailwind utility classes or a Tailwind CDN script tag are present.
 */
export function compileTailwindCssForHtml(html: string): string {
  const hasCdnHint = /tailwindcss/i.test(html);
  const classTokens = new Set<string>();
  const classRe = /\bclass=["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = classRe.exec(html)) !== null) {
    for (const tok of m[1]!.split(/\s+/)) {
      if (tok) classTokens.add(tok);
    }
  }

  const rules: string[] = [];
  for (const cls of classTokens) {
    const mSpaceY = /^(-?)space-y-(.+)$/.exec(cls);
    if (mSpaceY) {
      if (mSpaceY[2] === 'reverse') {
        rules.push(`.${escapeCssSelectorClass(cls)} { --tw-space-y-reverse: 1; }`);
        continue;
      }
      const val = resolveTailwindSize(mSpaceY[2]!);
      if (val) {
        const signed = mSpaceY[1] === '-' ? `-${val}` : val;
        const prop = classTokens.has('space-y-reverse') ? 'margin-bottom' : 'margin-top';
        rules.push(`.${escapeCssSelectorClass(cls)} > :not([hidden]) ~ :not([hidden]) { ${prop}: ${signed}; }`);
        continue;
      }
    }
    const mSpaceX = /^(-?)space-x-(.+)$/.exec(cls);
    if (mSpaceX) {
      if (mSpaceX[2] === 'reverse') {
        rules.push(`.${escapeCssSelectorClass(cls)} { --tw-space-x-reverse: 1; }`);
        continue;
      }
      const val = resolveTailwindSize(mSpaceX[2]!);
      if (val) {
        const signed = mSpaceX[1] === '-' ? `-${val}` : val;
        const prop = classTokens.has('space-x-reverse') ? 'margin-right' : 'margin-left';
        rules.push(`.${escapeCssSelectorClass(cls)} > :not([hidden]) ~ :not([hidden]) { ${prop}: ${signed}; }`);
        continue;
      }
    }
    const decl = tailwindClassToDecl(cls);
    if (decl) {
      rules.push(`.${escapeCssSelectorClass(cls)} { ${decl} }`);
    }
  }

  // Only inject Tailwind preflight + compiled utilities if Tailwind is actually used
  if (!hasCdnHint && rules.length < 3) {
    return '';
  }

  const preflight = [
    '*, *::before, *::after { box-sizing: border-box; border-width: 0; border-style: solid; border-color: transparent; }',
    'html, body { margin: 0; padding: 0; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; line-height: 1.5; }',
    'button, input, select, textarea { font-family: inherit; font-size: 100%; line-height: inherit; color: inherit; margin: 0; padding: 0; background-color: transparent; background-image: none; }',
    'h1, h2, h3, h4, h5, h6, p { margin: 0; font-size: inherit; font-weight: inherit; }',
  ].join('\n');

  return `${preflight}\n${rules.join('\n')}`;
}
