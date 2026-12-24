import { createId, type NodeId } from '../scene/ids';
import type { DropShadowEffect, GradientPaint, SceneNode } from '../scene/node';
import type {
  MotionChannelKeyframe,
  MotionChannelTrack,
  MotionChannelValue,
  MotionPropertyChannel,
} from '../prototype/channelMotion';
import {
  clipHasAnimation,
  getMotionClips,
  normalizeMotionTimeline,
  trimUnusedChannelTracks,
  type MotionClip,
  type MotionPlaybackMode,
  type MotionTimeline,
  type MotionTrigger,
} from '../prototype/motion';
import type { PrototypeEasing } from '../prototype/prototype';
import {
  parseBoxShadowCss,
  parseCssColorToHex,
  parseLinearGradientCss,
} from './syncToDesign';

export interface ExtractedCssMotionStop {
  /** Normalized timeline progress in [0, 1]. */
  readonly progress: number;
  /** Raw CSS property -> value declarations at this stop. */
  readonly decls: Readonly<Record<string, string>>;
}

export interface ExtractedCssMotionSpec {
  readonly idKey: string;
  readonly name: string;
  readonly trigger: MotionTrigger;
  readonly mode: MotionPlaybackMode;
  readonly durationMs: number;
  readonly easing: PrototypeEasing;
  readonly bezier?: readonly [number, number, number, number] | undefined;
  readonly stops: readonly ExtractedCssMotionStop[];
}

export interface CssSelectorRule {
  readonly baseSelector: string;
  readonly decls: Readonly<Record<string, string>>;
}

export interface CssMotionCatalog {
  readonly hoverRules: readonly CssSelectorRule[];
  readonly activeRules: readonly CssSelectorRule[];
  readonly baseRules: readonly CssSelectorRule[];
  readonly keyframes: ReadonlyMap<string, readonly ExtractedCssMotionStop[]>;
}

const TAILWIND_COLORS: Readonly<Record<string, string>> = {
  white: '#FFFFFF',
  black: '#000000',
  'slate-700': '#334155',
  'slate-800': '#1E293B',
  'slate-900': '#0F172A',
  'zinc-700': '#3F3F46',
  'zinc-800': '#27272A',
  'gray-700': '#374151',
  'gray-800': '#1F2937',
  'indigo-500': '#6366F1',
  'indigo-600': '#4F46E5',
  'violet-500': '#8B5CF6',
  'violet-600': '#7C3AED',
  'purple-500': '#A855F7',
  'purple-600': '#9333EA',
  'blue-500': '#3B82F6',
  'blue-600': '#2563EB',
  'emerald-500': '#10B981',
  'emerald-600': '#059669',
  'rose-500': '#F43F5E',
  'rose-600': '#E11D48',
  'amber-500': '#F59E0B',
  'orange-500': '#F97316',
  'orange-600': '#EA580C',
  'cyan-500': '#06B6D4',
  'teal-500': '#14B8A6',
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 1;
  return Math.max(0, Math.min(1, n));
}

function parseDeclarationsBlock(body: string): Record<string, string> {
  const decls: Record<string, string> = {};
  let depth = 0;
  let start = 0;
  const pushPair = (chunk: string) => {
    const idx = chunk.indexOf(':');
    if (idx < 0) return;
    const prop = chunk.slice(0, idx).trim().toLowerCase();
    const val = chunk
      .slice(idx + 1)
      .replace(/!important/gi, '')
      .trim();
    if (prop && val) decls[prop] = val;
  };
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) {
      pushPair(body.slice(start, i));
      start = i + 1;
    }
  }
  if (start < body.length) pushPair(body.slice(start));
  return decls;
}

function parseDurationMs(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const first = raw.split(',')[0]?.trim().toLowerCase() ?? '';
  const msMatch = /^([0-9.]+)ms$/.exec(first);
  if (msMatch) {
    const v = parseFloat(msMatch[1]!);
    return Number.isFinite(v) && v > 0 ? Math.max(40, Math.min(8000, Math.round(v))) : fallback;
  }
  const sMatch = /^([0-9.]+)s$/.exec(first);
  if (sMatch) {
    const v = parseFloat(sMatch[1]!) * 1000;
    return Number.isFinite(v) && v > 0 ? Math.max(40, Math.min(8000, Math.round(v))) : fallback;
  }
  return fallback;
}

function parseTimingCurve(raw: string | undefined): {
  readonly easing: PrototypeEasing;
  readonly bezier?: readonly [number, number, number, number];
} {
  if (!raw) return { easing: 'ease-out' };
  const s = raw.split(',')[0]?.trim().toLowerCase() ?? '';
  if (s === 'linear') return { easing: 'linear' };
  if (s === 'ease-in') return { easing: 'ease-in' };
  if (s === 'ease-in-out' || s === 'ease') return { easing: 'ease-in-out' };
  const bez = /cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/.exec(s);
  if (bez) {
    const pts: readonly [number, number, number, number] = [
      Number(bez[1]),
      Number(bez[2]),
      Number(bez[3]),
      Number(bez[4]),
    ];
    if (pts.every((n) => Number.isFinite(n))) {
      const isSpringy = pts[1] > 1.05 || pts[3] > 1.05 || pts[1] < -0.05 || pts[3] < -0.05;
      return { easing: isSpringy ? 'spring' : 'ease-out', bezier: pts };
    }
  }
  return { easing: 'ease-out' };
}

function parseTransitionShorthand(decls: Readonly<Record<string, string>>): {
  readonly durationMs?: number;
  readonly easing?: PrototypeEasing;
  readonly bezier?: readonly [number, number, number, number];
} {
  const explicitDur = decls['transition-duration'];
  const explicitTiming = decls['transition-timing-function'];
  if (explicitDur || explicitTiming) {
    const curve = explicitTiming ? parseTimingCurve(explicitTiming) : undefined;
    return {
      ...(explicitDur ? { durationMs: parseDurationMs(explicitDur, 180) } : {}),
      ...(curve ? curve : {}),
    };
  }
  const raw = decls.transition;
  if (!raw || raw === 'none') return {};
  const first = raw.split(',')[0]?.trim() ?? '';
  const durToken = /\b([0-9.]+m?s)\b/i.exec(first)?.[1];
  const bezToken = /cubic-bezier\([^)]+\)/i.exec(first)?.[0];
  const kwToken = /\b(linear|ease-in-out|ease-in|ease-out|ease)\b/i.exec(first)?.[1];
  const curve = bezToken || kwToken ? parseTimingCurve(bezToken ?? kwToken) : undefined;
  return {
    ...(durToken ? { durationMs: parseDurationMs(durToken, 180) } : {}),
    ...(curve ? curve : {}),
  };
}

function parseKeyframeStops(body: string): ExtractedCssMotionStop[] {
  const stops: ExtractedCssMotionStop[] = [];
  let i = 0;
  const len = body.length;
  while (i < len) {
    while (i < len && /\s/.test(body[i]!)) i += 1;
    const headerStart = i;
    while (i < len && body[i] !== '{') i += 1;
    if (i >= len) break;
    const header = body.slice(headerStart, i).trim();
    i += 1; // skip '{'
    const blockStart = i;
    let depth = 1;
    while (i < len && depth > 0) {
      if (body[i] === '{') depth += 1;
      else if (body[i] === '}') depth -= 1;
      i += 1;
    }
    const blockBody = body.slice(blockStart, i - 1);
    const decls = parseDeclarationsBlock(blockBody);
    if (Object.keys(decls).length === 0) continue;

    for (const part of header.split(',')) {
      const tok = part.trim().toLowerCase();
      let progress: number | null = null;
      if (tok === 'from') progress = 0;
      else if (tok === 'to') progress = 1;
      else if (tok.endsWith('%')) {
        const pct = parseFloat(tok.slice(0, -1));
        if (Number.isFinite(pct)) progress = clamp01(pct / 100);
      }
      if (progress !== null) {
        stops.push({ progress: round2(progress), decls });
      }
    }
  }
  stops.sort((a, b) => a.progress - b.progress);
  return stops;
}

/**
 * Extracts CSS `:hover`, `:active`, transition/animation rules, and `@keyframes` blocks
 * from full HTML (all `<style>` tags) or raw CSS text.
 */
export function parseCssMotionCatalog(htmlOrCss: string): CssMotionCatalog {
  const cssChunks: string[] = [];
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = styleRe.exec(htmlOrCss)) !== null) {
    cssChunks.push(sm[1]!);
  }
  const combinedCss = (cssChunks.length > 0 ? cssChunks.join('\n') : htmlOrCss).replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

  const hoverRules: CssSelectorRule[] = [];
  const activeRules: CssSelectorRule[] = [];
  const baseRules: CssSelectorRule[] = [];
  const keyframes = new Map<string, ExtractedCssMotionStop[]>();

  let i = 0;
  const len = combinedCss.length;
  while (i < len) {
    while (i < len && /\s/.test(combinedCss[i]!)) i += 1;
    if (i >= len) break;
    const headerStart = i;
    while (i < len && combinedCss[i] !== '{' && combinedCss[i] !== ';') i += 1;
    if (i >= len) break;
    if (combinedCss[i] === ';') {
      i += 1;
      continue;
    }
    const header = combinedCss.slice(headerStart, i).trim();
    i += 1; // skip '{'
    const blockStart = i;
    let depth = 1;
    while (i < len && depth > 0) {
      if (combinedCss[i] === '{') depth += 1;
      else if (combinedCss[i] === '}') depth -= 1;
      i += 1;
    }
    const blockBody = combinedCss.slice(blockStart, i - 1);

    const kfMatch = /^@(?:-[a-z]+-)?keyframes\s+([a-zA-Z0-9_-]+)/i.exec(header);
    if (kfMatch) {
      const kfName = kfMatch[1]!.trim();
      const stops = parseKeyframeStops(blockBody);
      if (stops.length >= 2) {
        keyframes.set(kfName, stops);
      }
      continue;
    }
    if (header.startsWith('@')) {
      continue;
    }

    const decls = parseDeclarationsBlock(blockBody);
    if (Object.keys(decls).length === 0) continue;

    for (const rawSel of header.split(',')) {
      const sel = rawSel.trim();
      if (!sel) continue;
      // Ignore pseudo-elements (`::before`, `::after`)
      if (sel.includes('::')) continue;

      if (/:hover\b/i.test(sel) && !/:active\b/i.test(sel)) {
        const base = sel.replace(/:hover\b/gi, '').trim();
        if (base) hoverRules.push({ baseSelector: base, decls });
      } else if (/:active\b/i.test(sel)) {
        const base = sel.replace(/:active\b/gi, '').replace(/:hover\b/gi, '').trim();
        if (base) activeRules.push({ baseSelector: base, decls });
      } else if (!sel.includes(':')) {
        if (decls.transition || decls['transition-duration'] || decls.animation || decls['animation-name']) {
          baseRules.push({ baseSelector: sel, decls });
        }
      }
    }
  }

  return { hoverRules, activeRules, baseRules, keyframes };
}

function parseTailwindColorToken(token: string): string | null {
  if (token.startsWith('[') && token.endsWith(']')) {
    const inner = token.slice(1, -1);
    const parsed = parseCssColorToHex(inner);
    return parsed?.hex ?? null;
  }
  const [base, opacityPart] = token.split('/');
  const hex = TAILWIND_COLORS[base ?? ''];
  if (!hex) return null;
  if (!opacityPart) return hex;
  const pct = Number(opacityPart);
  if (!Number.isFinite(pct)) return hex;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${clamp01(pct / 100)})`;
}

function parseTailwindUtilityDecl(util: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (util.startsWith('bg-')) {
    const col = parseTailwindColorToken(util.slice(3));
    if (col) out['background-color'] = col;
  } else if (util.startsWith('border-')) {
    const col = parseTailwindColorToken(util.slice(7));
    if (col) out['border-color'] = col;
  } else if (util.startsWith('opacity-')) {
    const num = Number(util.slice(8));
    if (Number.isFinite(num)) out.opacity = String(clamp01(num / 100));
  } else if (/^scale-(\d+)$/.test(util)) {
    const n = Number(util.slice(6));
    if (Number.isFinite(n)) out.transform = `scale(${n / 100})`;
  } else if (/^scale-\[([\d.]+)\]$/.test(util)) {
    const m = /^scale-\[([\d.]+)\]$/.exec(util);
    if (m) out.transform = `scale(${m[1]})`;
  } else if (/^(-?)translate-y-(\d+(?:\.\d+)?)$/.test(util)) {
    const m = /^(-?)translate-y-(\d+(?:\.\d+)?)$/.exec(util)!;
    const sign = m[1] === '-' ? -1 : 1;
    out.transform = `translateY(${sign * Number(m[2]) * 4}px)`;
  } else if (/^(-?)translate-x-(\d+(?:\.\d+)?)$/.test(util)) {
    const m = /^(-?)translate-x-(\d+(?:\.\d+)?)$/.exec(util)!;
    const sign = m[1] === '-' ? -1 : 1;
    out.transform = `translateX(${sign * Number(m[2]) * 4}px)`;
  } else if (/^(-?)rotate-(\d+)$/.test(util)) {
    const m = /^(-?)rotate-(\d+)$/.exec(util)!;
    const sign = m[1] === '-' ? -1 : 1;
    out.transform = `rotate(${sign * Number(m[2])}deg)`;
  } else if (/^brightness-(\d+)$/.test(util)) {
    const n = Number(util.slice(11));
    if (Number.isFinite(n)) out.filter = `brightness(${n / 100})`;
  }
  return out;
}

function mergeTransformDecls(prev: string | undefined, next: string): string {
  if (!prev || prev === 'none') return next;
  return `${prev} ${next}`;
}

function mergeDeclMap(target: Record<string, string>, incoming: Readonly<Record<string, string>>): void {
  for (const [k, v] of Object.entries(incoming)) {
    if (k === 'transform' && target.transform) {
      target.transform = mergeTransformDecls(target.transform, v);
    } else {
      target[k] = v;
    }
  }
}

export interface ElementMotionContext {
  readonly classList: readonly string[];
  readonly computedTransitionDurationMs?: number | undefined;
  readonly computedTransitionTiming?: string | undefined;
  readonly computedAnimationName?: string | undefined;
  readonly computedAnimationDurationMs?: number | undefined;
  readonly computedAnimationIterationCount?: string | undefined;
  readonly computedAnimationDirection?: string | undefined;
}

/**
 * Matches CSS `:hover`, `:active`, `@keyframes`, and Tailwind `hover:*` / `active:*` / `animate-*`
 * utilities against one element and returns clean `ExtractedCssMotionSpec`s.
 */
export function extractMotionSpecsForElement(
  matchesSelector: (selector: string) => boolean,
  ctx: ElementMotionContext,
  catalog: CssMotionCatalog,
): ExtractedCssMotionSpec[] {
  let baseDurationMs: number | undefined = ctx.computedTransitionDurationMs;
  let baseEasing: PrototypeEasing = 'ease-out';
  let baseBezier: readonly [number, number, number, number] | undefined;
  let ruleAnimationRaw: string | undefined;

  if (ctx.computedTransitionTiming) {
    const c = parseTimingCurve(ctx.computedTransitionTiming);
    baseEasing = c.easing;
    baseBezier = c.bezier;
  }

  for (const rule of catalog.baseRules) {
    if (!matchesSelector(rule.baseSelector)) continue;
    const t = parseTransitionShorthand(rule.decls);
    if (t.durationMs !== undefined) baseDurationMs = t.durationMs;
    if (t.easing !== undefined) baseEasing = t.easing;
    if (t.bezier !== undefined) baseBezier = t.bezier;
    if (rule.decls.animation || rule.decls['animation-name']) {
      ruleAnimationRaw = rule.decls.animation ?? rule.decls['animation-name'];
    }
  }

  // Also inspect Tailwind transition duration/ease classes
  const hoverDecls: Record<string, string> = {};
  const activeDecls: Record<string, string> = {};
  let tailwindAnim: string | undefined;

  for (const cls of ctx.classList) {
    if (/^duration-(\d+)$/.test(cls)) {
      const n = Number(cls.slice(9));
      if (Number.isFinite(n) && n > 0) baseDurationMs = Math.max(50, Math.min(4000, n));
    } else if (cls === 'ease-linear') {
      baseEasing = 'linear';
    } else if (cls === 'ease-in') {
      baseEasing = 'ease-in';
    } else if (cls === 'ease-in-out') {
      baseEasing = 'ease-in-out';
    } else if (cls === 'ease-out') {
      baseEasing = 'ease-out';
    } else if (cls.startsWith('hover:')) {
      mergeDeclMap(hoverDecls, parseTailwindUtilityDecl(cls.slice(6)));
    } else if (cls.startsWith('active:')) {
      mergeDeclMap(activeDecls, parseTailwindUtilityDecl(cls.slice(7)));
    } else if (cls === 'animate-pulse' || cls === 'animate-bounce' || cls === 'animate-spin') {
      tailwindAnim = cls;
    }
  }

  for (const rule of catalog.hoverRules) {
    if (matchesSelector(rule.baseSelector)) {
      mergeDeclMap(hoverDecls, rule.decls);
    }
  }
  for (const rule of catalog.activeRules) {
    if (matchesSelector(rule.baseSelector)) {
      mergeDeclMap(activeDecls, rule.decls);
    }
  }

  const specs: ExtractedCssMotionSpec[] = [];

  if (Object.keys(hoverDecls).length > 0) {
    const hoverTiming = parseTransitionShorthand(hoverDecls);
    specs.push({
      idKey: 'hover',
      name: 'Hover',
      trigger: 'hover',
      mode: 'toggle',
      durationMs: hoverTiming.durationMs ?? baseDurationMs ?? 180,
      easing: hoverTiming.easing ?? baseEasing,
      ...(hoverTiming.bezier ?? baseBezier ? { bezier: hoverTiming.bezier ?? baseBezier } : {}),
      stops: [{ progress: 1, decls: hoverDecls }],
    });
  }

  if (Object.keys(activeDecls).length > 0) {
    const activeTiming = parseTransitionShorthand(activeDecls);
    specs.push({
      idKey: 'press',
      name: 'Press',
      trigger: 'press',
      mode: 'toggle',
      durationMs: activeTiming.durationMs ?? Math.min(baseDurationMs ?? 120, 140),
      easing: activeTiming.easing ?? 'ease-out',
      ...(activeTiming.bezier ?? baseBezier ? { bezier: activeTiming.bezier ?? baseBezier } : {}),
      stops: [{ progress: 1, decls: activeDecls }],
    });
  }

  // Keyframe / Tailwind ambient animations
  const rawAnimName =
    ctx.computedAnimationName && ctx.computedAnimationName !== 'none'
      ? ctx.computedAnimationName.split(',')[0]?.trim()
      : ruleAnimationRaw
        ? ruleAnimationRaw.split(/\s+/).find((tok) => catalog.keyframes.has(tok))
        : undefined;

  if (rawAnimName && catalog.keyframes.has(rawAnimName)) {
    const stops = catalog.keyframes.get(rawAnimName)!;
    const isInfinite =
      ctx.computedAnimationIterationCount === 'infinite' ||
      Boolean(ruleAnimationRaw && /\binfinite\b/i.test(ruleAnimationRaw));
    const isAlternate =
      Boolean(ctx.computedAnimationDirection?.includes('alternate')) ||
      Boolean(ruleAnimationRaw && /\balternate\b/i.test(ruleAnimationRaw));
    const mode: MotionPlaybackMode = isInfinite ? (isAlternate ? 'ping-pong' : 'loop') : 'once';
    const durFromRule = ruleAnimationRaw
      ? parseDurationMs(/\b([0-9.]+m?s)\b/i.exec(ruleAnimationRaw)?.[1], 1200)
      : 1200;
    const durationMs =
      ctx.computedAnimationDurationMs && ctx.computedAnimationDurationMs > 0
        ? ctx.computedAnimationDurationMs
        : durFromRule;

    specs.push({
      idKey: `auto-${rawAnimName}`,
      name: rawAnimName,
      trigger: 'auto',
      mode,
      durationMs,
      easing: 'ease-in-out',
      stops,
    });
  } else if (tailwindAnim === 'animate-pulse') {
    specs.push({
      idKey: 'auto-pulse',
      name: 'Pulse',
      trigger: 'auto',
      mode: 'loop',
      durationMs: 2000,
      easing: 'ease-in-out',
      stops: [
        { progress: 0, decls: { opacity: '1' } },
        { progress: 0.5, decls: { opacity: '0.5' } },
        { progress: 1, decls: { opacity: '1' } },
      ],
    });
  } else if (tailwindAnim === 'animate-bounce') {
    specs.push({
      idKey: 'auto-bounce',
      name: 'Bounce',
      trigger: 'auto',
      mode: 'loop',
      durationMs: 1000,
      easing: 'ease-in-out',
      stops: [
        { progress: 0, decls: { transform: 'translateY(0px)' } },
        { progress: 0.5, decls: { transform: 'translateY(-8px)' } },
        { progress: 1, decls: { transform: 'translateY(0px)' } },
      ],
    });
  } else if (tailwindAnim === 'animate-spin') {
    specs.push({
      idKey: 'auto-spin',
      name: 'Spin',
      trigger: 'auto',
      mode: 'loop',
      durationMs: 1000,
      easing: 'linear',
      stops: [
        { progress: 0, decls: { transform: 'rotate(0deg)' } },
        { progress: 1, decls: { transform: 'rotate(360deg)' } },
      ],
    });
  }

  return specs;
}

/** Simple headless selector matcher for unit tests / SSR fallback (supports `#id`, `.class`, `tag`, combinations). */
export function matchSimpleCssSelector(
  selector: string,
  el: {
    readonly tag: string;
    readonly domId?: string | undefined;
    readonly classList?: readonly string[] | undefined;
  },
): boolean {
  // Match only the rightmost simple selector segment for descendant selectors (e.g. `.calc-buttons button` -> `button`)
  const parts = selector.trim().split(/[\s>+~]+/).filter(Boolean);
  const tail = parts[parts.length - 1];
  if (!tail) return false;

  const classSet = new Set(el.classList ?? []);
  const tagMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(tail);
  if (tagMatch && tagMatch[0]!.toLowerCase() !== el.tag.toLowerCase()) {
    return false;
  }
  const idMatches = tail.match(/#[a-zA-Z0-9_-]+/g) ?? [];
  for (const idTok of idMatches) {
    if (el.domId !== idTok.slice(1)) return false;
  }
  const classMatches = tail.match(/\.[a-zA-Z0-9_-]+/g) ?? [];
  for (const clsTok of classMatches) {
    if (!classSet.has(clsTok.slice(1))) return false;
  }
  return Boolean(tagMatch || idMatches.length > 0 || classMatches.length > 0);
}

interface ParsedTransformDelta {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly translateX: number;
  readonly translateY: number;
  readonly rotateRad: number;
  readonly hasScale: boolean;
  readonly hasTranslate: boolean;
  readonly hasRotate: boolean;
}

function parseCssTransform(raw: string | undefined): ParsedTransformDelta {
  let scaleX = 1;
  let scaleY = 1;
  let translateX = 0;
  let translateY = 0;
  let rotateRad = 0;
  let hasScale = false;
  let hasTranslate = false;
  let hasRotate = false;

  if (!raw || raw === 'none') {
    return { scaleX, scaleY, translateX, translateY, rotateRad, hasScale, hasTranslate, hasRotate };
  }

  const fnRe = /([a-zA-Z0-9]+)\(([^)]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(raw)) !== null) {
    const fn = m[1]!.toLowerCase();
    const args = m[2]!.split(',').map((a) => a.trim());
    if (fn === 'scale') {
      const sx = parseFloat(args[0] ?? '1');
      const sy = parseFloat(args[1] ?? args[0] ?? '1');
      if (Number.isFinite(sx) && Number.isFinite(sy)) {
        scaleX *= sx;
        scaleY *= sy;
        hasScale = true;
      }
    } else if (fn === 'scalex') {
      const sx = parseFloat(args[0] ?? '1');
      if (Number.isFinite(sx)) {
        scaleX *= sx;
        hasScale = true;
      }
    } else if (fn === 'scaley') {
      const sy = parseFloat(args[0] ?? '1');
      if (Number.isFinite(sy)) {
        scaleY *= sy;
        hasScale = true;
      }
    } else if (fn === 'translate') {
      const dx = parseFloat(args[0] ?? '0');
      const dy = parseFloat(args[1] ?? '0');
      if (Number.isFinite(dx)) {
        translateX += dx;
        hasTranslate = true;
      }
      if (Number.isFinite(dy)) {
        translateY += dy;
        hasTranslate = true;
      }
    } else if (fn === 'translatex') {
      const dx = parseFloat(args[0] ?? '0');
      if (Number.isFinite(dx)) {
        translateX += dx;
        hasTranslate = true;
      }
    } else if (fn === 'translatey') {
      const dy = parseFloat(args[0] ?? '0');
      if (Number.isFinite(dy)) {
        translateY += dy;
        hasTranslate = true;
      }
    } else if (fn === 'rotate') {
      const rawAngle = args[0] ?? '0';
      const val = parseFloat(rawAngle);
      if (Number.isFinite(val)) {
        if (rawAngle.endsWith('rad')) rotateRad += val;
        else if (rawAngle.endsWith('turn')) rotateRad += val * Math.PI * 2;
        else rotateRad += (val * Math.PI) / 180;
        hasRotate = true;
      }
    }
  }

  return { scaleX, scaleY, translateX, translateY, rotateRad, hasScale, hasTranslate, hasRotate };
}

function adjustHexBrightness(hex: string, factor: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const adj = (ch: number) => {
    // If very dark and brightening, add a small lift so near-black surfaces respond visibly
    const lifted = factor > 1 && ch < 24 ? ch + (factor - 1) * 85 : ch * factor;
    return Math.max(0, Math.min(255, Math.round(lifted)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  };
  return `#${adj(r)}${adj(g)}${adj(b)}`;
}

function getBaseNodeFill(node: SceneNode): string | GradientPaint | null {
  if (node.type === 'text') return node.color.toUpperCase();
  const primary = node.fills[0];
  if (primary?.type === 'solid') return primary.color.toUpperCase();
  if (primary?.type === 'gradient') return primary;
  return null;
}

function getBaseNodeShadow(node: SceneNode): DropShadowEffect {
  if (node.effects?.dropShadow) return { ...node.effects.dropShadow };
  return { color: '#000000', opacity: 0, x: 0, y: 4, blur: 0, visible: false };
}

function resolveStopChannels(
  node: SceneNode,
  decls: Readonly<Record<string, string>>,
): Partial<Record<MotionPropertyChannel, MotionChannelValue>> {
  const out: Partial<Record<MotionPropertyChannel, MotionChannelValue>> = {};

  // Fill color / gradient / brightness shift
  const rawBg = decls['background-color'] ?? decls.background;
  if (rawBg) {
    const grad = rawBg.includes('linear-gradient') ? parseLinearGradientCss(rawBg) : null;
    if (grad) {
      out.fill = grad;
    } else {
      const col = parseCssColorToHex(rawBg);
      if (col) out.fill = col.hex;
    }
  } else if (decls.filter) {
    const brightMatch = /brightness\(\s*([\d.]+)(%?)\s*\)/i.exec(decls.filter);
    if (brightMatch) {
      const rawVal = parseFloat(brightMatch[1]!);
      const factor = brightMatch[2] === '%' ? rawVal / 100 : rawVal;
      const baseFill = getBaseNodeFill(node);
      if (typeof baseFill === 'string' && Number.isFinite(factor) && Math.abs(factor - 1) > 0.01) {
        out.fill = adjustHexBrightness(baseFill, factor);
      }
    }
  }

  // Border / stroke color
  const rawBorder = decls['border-color'] ?? decls.border;
  if (rawBorder) {
    const colorToken = /(rgba?\([^)]+\)|#[0-9a-fA-F]{3,8})/.exec(rawBorder)?.[1] ?? rawBorder;
    const parsedStroke = parseCssColorToHex(colorToken);
    if (parsedStroke && node.type !== 'text' && node.type !== 'group') {
      out.stroke = parsedStroke.hex;
    }
  }

  // Opacity
  if (decls.opacity !== undefined) {
    const op = parseFloat(decls.opacity);
    if (Number.isFinite(op)) out.opacity = round2(clamp01(op));
  }

  // Corner radius
  if (decls['border-radius'] !== undefined) {
    const rad = parseFloat(decls['border-radius']);
    if (Number.isFinite(rad) && rad >= 0) out.cornerRadius = round2(rad);
  }

  // Box shadow
  if (decls['box-shadow'] !== undefined) {
    const shadow = parseBoxShadowCss(decls['box-shadow']);
    if (shadow) out.shadow = shadow;
  }

  // Transform (scale + translate + rotate)
  if (decls.transform !== undefined) {
    const tr = parseCssTransform(decls.transform);
    const baseW = node.size.width;
    const baseH = node.size.height;
    let dx = tr.translateX;
    let dy = tr.translateY;

    if (tr.hasScale) {
      const nextW = Math.max(2, round2(baseW * tr.scaleX));
      const nextH = Math.max(2, round2(baseH * tr.scaleY));
      dx += (baseW - nextW) / 2;
      dy += (baseH - nextH) / 2;
      out.width = nextW;
      out.height = nextH;
    }
    if (tr.hasScale || tr.hasTranslate) {
      if (Math.abs(dx) > 0.05) out.x = round2(node.position.x + dx);
      if (Math.abs(dy) > 0.05) out.y = round2(node.position.y + dy);
    }
    if (tr.hasRotate) {
      out.rotation = round2(node.rotation + tr.rotateRad);
    }
  }

  return out;
}

function readBaseChannelValue(node: SceneNode, channel: MotionPropertyChannel): MotionChannelValue | null {
  switch (channel) {
    case 'x':
      return node.position.x;
    case 'y':
      return node.position.y;
    case 'width':
      return node.size.width;
    case 'height':
      return node.size.height;
    case 'rotation':
      return node.rotation;
    case 'opacity':
      return node.opacity;
    case 'cornerRadius':
      return node.cornerRadius;
    case 'fill':
      return getBaseNodeFill(node);
    case 'stroke':
      if (node.type === 'text' || node.type === 'group') return null;
      return node.strokes[0]?.color.toUpperCase() ?? '#FFFFFF';
    case 'shadow':
      return getBaseNodeShadow(node);
    default:
      return null;
  }
}

/**
 * Converts `ExtractedCssMotionSpec`s for a synced `SceneNode` into a canonical EcoMotion
 * `MotionTimeline` using non-destructive `MotionChannelTrack`s, preserving any manually
 * authored user clips while updating/replacing code-synced clips cleanly.
 */
function buildClipsForNode(
  node: SceneNode,
  specs: readonly ExtractedCssMotionSpec[],
  options?: { readonly scopeIdByNode?: boolean; readonly labelWithNodeName?: boolean },
): MotionClip[] {
  const generatedClips: MotionClip[] = [];

  for (const spec of specs) {
    const channelMap = new Map<MotionPropertyChannel, MotionChannelKeyframe[]>();
    const addKf = (ch: MotionPropertyChannel, timeMs: number, value: MotionChannelValue) => {
      let list = channelMap.get(ch);
      if (!list) {
        list = [];
        channelMap.set(ch, list);
      }
      const existingIdx = list.findIndex((k) => k.timeMs === timeMs);
      const kf: MotionChannelKeyframe = {
        id: createId('mkf'),
        timeMs,
        value,
        easing: spec.easing,
        ...(spec.bezier ? { bezier: spec.bezier } : {}),
      };
      if (existingIdx >= 0) list[existingIdx] = kf;
      else list.push(kf);
    };

    const resolvedStops = spec.stops.map((st) => ({
      timeMs: Math.max(0, Math.round(st.progress * spec.durationMs)),
      channels: resolveStopChannels(node, st.decls),
    }));

    const touchedChannels = new Set<MotionPropertyChannel>();
    for (const st of resolvedStops) {
      for (const ch of Object.keys(st.channels) as MotionPropertyChannel[]) {
        touchedChannels.add(ch);
      }
    }

    for (const ch of touchedChannels) {
      const baseVal = readBaseChannelValue(node, ch);
      if (baseVal === null) continue;
      // Always anchor t=0 from the node's rest state unless a stop explicitly defined t=0
      const hasZeroStop = resolvedStops.some((s) => s.timeMs === 0 && s.channels[ch] !== undefined);
      if (!hasZeroStop) {
        addKf(ch, 0, baseVal);
      }
      for (const st of resolvedStops) {
        const v = st.channels[ch];
        if (v !== undefined) {
          addKf(ch, st.timeMs, v);
        }
      }
    }

    const rawTracks: MotionChannelTrack[] = [];
    for (const [channel, kfs] of channelMap.entries()) {
      const sorted = [...kfs].sort((a, b) => a.timeMs - b.timeMs);
      if (sorted.length >= 2) {
        rawTracks.push({
          id: createId('mch'),
          nodeId: node.id as NodeId,
          channel,
          keyframes: sorted,
        });
      }
    }

    const tracks = trimUnusedChannelTracks(rawTracks);
    if (tracks.length === 0) continue;

    const cleanLayerName = node.name.trim().slice(0, 18);
    const clipName =
      options?.labelWithNodeName && cleanLayerName.length > 0
        ? `${spec.name} · ${cleanLayerName}`
        : spec.name;

    generatedClips.push({
      id: options?.scopeIdByNode ? `clip-code-${node.id}-${spec.idKey}` : `clip-code-${spec.idKey}`,
      name: clipName,
      trigger: spec.trigger,
      mode: spec.mode,
      keyframes: [],
      durationMs: spec.durationMs,
      channelTracks: tracks,
      hitTargetNodeId: node.id,
    });
  }

  return generatedClips;
}

/**
 * Converts `ExtractedCssMotionSpec`s for a single synced `SceneNode` into a canonical EcoMotion
 * `MotionTimeline` using non-destructive `MotionChannelTrack`s, preserving any manually
 * authored user clips while updating/replacing code-synced clips cleanly.
 */
export function buildMotionTimelineFromSpecs(
  node: SceneNode,
  specs: readonly ExtractedCssMotionSpec[],
  existingMotion?: MotionTimeline,
): { readonly timeline: MotionTimeline; readonly addedClips: number } | null {
  const generatedClips = buildClipsForNode(node, specs);
  if (generatedClips.length === 0) return null;

  const manualClips = existingMotion
    ? getMotionClips(existingMotion).filter((c) => !c.id.startsWith('clip-code-') && clipHasAnimation(c))
    : [];
  const mergedClips = [...manualClips, ...generatedClips];

  return {
    timeline: normalizeMotionTimeline(mergedClips),
    addedClips: generatedClips.length,
  };
}

/**
 * Builds an artboard-level EcoMotion composition timeline containing per-layer `Hover`, `Press`,
 * and `@keyframes` (`auto`) clips with exact `hitTargetNodeId` targeting.
 *
 * Storing clips on the artboard composition ensures:
 * 1. Opening the EcoMotion workspace immediately shows all synthesized clips & animated layers.
 * 2. In Present mode, `resolveMotionHitTarget` & `triggerMotionRuntime` hit-test and animate each
 *    layer independently with full concurrent multi-clip layering.
 */
export function buildArtboardMotionTimelineFromEntries(
  entries: readonly { readonly node: SceneNode; readonly specs: readonly ExtractedCssMotionSpec[] }[],
  existingMotion?: MotionTimeline,
): { readonly timeline: MotionTimeline; readonly addedClips: number } | null {
  const generatedClips: MotionClip[] = [];
  for (const entry of entries) {
    const nodeClips = buildClipsForNode(entry.node, entry.specs, {
      scopeIdByNode: true,
      labelWithNodeName: true,
    });
    generatedClips.push(...nodeClips);
  }

  if (generatedClips.length === 0) return null;

  // Present auto (@keyframes) clips first, then hover, then press for clean EcoMotion browsing
  const triggerRank: Record<MotionTrigger, number> = {
    auto: 0,
    click: 1,
    hover: 2,
    press: 3,
  };
  generatedClips.sort((a, b) => triggerRank[a.trigger] - triggerRank[b.trigger]);

  // Keep any manually-authored animated clips on the artboard, dropping empty default placeholders
  const manualClips = existingMotion
    ? getMotionClips(existingMotion).filter((c) => !c.id.startsWith('clip-code-') && clipHasAnimation(c))
    : [];
  const mergedClips = [...manualClips, ...generatedClips];

  return {
    timeline: normalizeMotionTimeline(mergedClips),
    addedClips: generatedClips.length,
  };
}
