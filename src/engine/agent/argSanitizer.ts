/**
 * Pure argument sanitization, lenient JSON repair, type coercion, and CSS color
 * normalization for EcoBot tool calls.
 *
 * Lightweight & quantized LLMs (such as Gemini Flash-Lite or local GGUF models)
 * occasionally leak adjacent JSON keys into string values (e.g.
 * `name: "Btn7,parentId:node_3"` or `name: "CalculatorArtboard,isStart:true"` or
 * `name: "KeypadGrid,parentId:"`), emit numbers/booleans as strings (`"400"`,
 * `"true"`), or output CSS `rgba(...)` / named colors instead of `#RRGGBB`.
 *
 * Every function here is pure and deterministic so it can run safely on both
 * the server proxy (`server.ts`) and the client orchestrator/tools layer.
 */

export const KNOWN_TOOL_ARG_KEYS: ReadonlySet<string> = new Set([
  // Scene & layout
  'nodeId',
  'parentId',
  'parent',
  'parent_id',
  'newParentId',
  'containerId',
  'frameId',
  'artboardId',
  'targetArtboardId',
  'startArtboardId',
  'targetNodeId',
  'targetId',
  'layerId',
  'sceneNodeId',
  'ownerNodeId',
  'sourceNodeId',
  'name',
  'shape',
  'text',
  'x',
  'y',
  'width',
  'height',
  'opacity',
  'visible',
  'cornerRadius',
  'borderRadius',
  'fillColor',
  'fillOpacity',
  'fill',
  'backgroundColor',
  'strokeColor',
  'strokeWidth',
  'color',
  'textColor',
  'fontSize',
  'fontWeight',
  'textAlign',
  'fontFamily',
  'layoutMode',
  'itemSpacing',
  'counterAxisSpacing',
  'gap',
  'padding',
  'gridColumns',
  'primaryAxisAlignItems',
  'counterAxisAlignItems',
  'layoutWidthSizing',
  'layoutHeightSizing',
  'layoutSizingHorizontal',
  'layoutSizingVertical',
  'layoutWidthPercent',
  'layoutHeightPercent',
  'gridColumnSpan',
  'gridRowSpan',
  'index',
  'maxDepth',
  'maxWidth',
  'steps',
  // Variables & motion
  'variableId',
  'type',
  'value',
  'clipId',
  'assetId',
  'trigger',
  'mode',
  'durationMs',
  'presetId',
  'startMs',
  'endMs',
  'easing',
  'degrees',
  'distance',
  'scale',
  'glowColor',
  // EcoFlow & Present
  'kind',
  'label',
  'config',
  'fromNodeId',
  'fromPort',
  'toNodeId',
  'toPort',
  'autoGroup',
  'nodeIds',
  'title',
  'tab',
  'open',
  'targetNodeIds',
  'inspectNodeIds',
  'isStart',
  'event',
  'key',
  'applyFill',
  'applyStroke',
  'applyOpacity',
  'applyCornerRadius',
  'applyBlur',
  'blurRadius',
  'relative',
  'applyX',
  'applyY',
  'applyScale',
  'applyRotation',
  'rotation',
  'applySize',
  'transitionType',
  'initialState',
  'initial',
  'step',
  'useMin',
  'min',
  'useMax',
  'max',
  'wrap',
  'useTarget',
  'target',
  'intervalMs',
  'autoStart',
  'maxTicks',
  'delayMs',
  'op',
  'compareValue',
  'count',
  'initialIndex',
  'staggerMs',
  'loop',
  'closeOnOutsideClick',
  // New EcoFlow app-engine nodes (text-input, string-ops, http-fetch, json-parse, list-ops) & simulation
  'placeholder',
  'inputType',
  'initialValue',
  'multiline',
  'submitOnEnter',
  'replacement',
  'caseSensitive',
  'minLength',
  'startIndex',
  'endIndex',
  'template',
  'textA',
  'textB',
  'url',
  'method',
  'headersJson',
  'bodyTemplate',
  'timeoutMs',
  'path',
  'fallback',
  'json',
  'listKey',
  'initialItems',
  'item',
  'itemTemplate',
  'separator',
  'allowEmpty',
  'flowNodeId',
  'mockFetchResponses',
]);

const IDENTIFIER_OR_LABEL_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'label',
  'title',
  'parentId',
  'parent',
  'parent_id',
  'newParentId',
  'nodeId',
  'artboardId',
  'targetArtboardId',
  'startArtboardId',
  'targetNodeId',
  'ownerNodeId',
  'sourceNodeId',
  'variableId',
  'clipId',
  'assetId',
  'fromNodeId',
  'toNodeId',
  'fromPort',
  'toPort',
  'kind',
  'shape',
  'presetId',
  'tab',
  'fillColor',
  'strokeColor',
  'color',
  'glowColor',
  'layoutMode',
  'event',
  'op',
  'mode',
  'trigger',
  'easing',
  'textAlign',
]);

const NAMED_CSS_COLORS: Readonly<Record<string, { readonly color: string; readonly alpha?: number }>> = {
  transparent: { color: '#000000', alpha: 0 },
  none: { color: '#000000', alpha: 0 },
  white: { color: '#FFFFFF' },
  black: { color: '#000000' },
  gray: { color: '#64748B' },
  grey: { color: '#64748B' },
  slate: { color: '#475569' },
  zinc: { color: '#52525B' },
  neutral: { color: '#525252' },
  red: { color: '#EF4444' },
  rose: { color: '#F43F5E' },
  pink: { color: '#EC4899' },
  fuchsia: { color: '#D946EF' },
  purple: { color: '#A855F7' },
  violet: { color: '#8B5CF6' },
  indigo: { color: '#6366F1' },
  blue: { color: '#3B82F6' },
  sky: { color: '#0EA5E9' },
  cyan: { color: '#06B6D4' },
  teal: { color: '#14B8A6' },
  emerald: { color: '#10B981' },
  green: { color: '#22C55E' },
  lime: { color: '#84CC16' },
  yellow: { color: '#EAB308' },
  amber: { color: '#F59E0B' },
  orange: { color: '#F97316' },
};

const LEAKED_KEY_BOUNDARY_RE = /[,;]\s*"?([a-zA-Z_][a-zA-Z0-9_]*)"?\s*:/g;

function coerceRecoveredScalar(key: string, rawVal: string): unknown {
  const cleaned = rawVal.trim().replace(/^["']|["']$/g, '').trim();
  if (cleaned.length === 0) return undefined;
  if (cleaned === 'true') return true;
  if (cleaned === 'false') return false;
  if (
    key === 'text' ||
    key === 'name' ||
    key === 'label' ||
    key === 'title' ||
    key === 'value' ||
    key === 'compareValue' ||
    key === 'key' ||
    key.endsWith('Id') ||
    key.endsWith('Color') ||
    key === 'color'
  ) {
    return cleaned;
  }
  if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return cleaned;
}

interface ExtractedLeak {
  readonly cleanHead: string;
  readonly recovered: Readonly<Record<string, unknown>>;
}

function extractLeakedKeyPairs(fieldName: string, raw: string): ExtractedLeak | null {
  if ((!raw.includes(',') && !raw.includes(';')) || !raw.includes(':')) {
    return null;
  }
  const trimmed = raw.trimStart();
  if (
    fieldName === 'json' ||
    fieldName === 'headersJson' ||
    fieldName === 'bodyTemplate' ||
    fieldName === 'url' ||
    fieldName === 'initialItems' ||
    fieldName === 'itemTemplate' ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[') ||
    /^https?:\/\//i.test(trimmed)
  ) {
    return null;
  }

  const isStrictTextField = !IDENTIFIER_OR_LABEL_FIELDS.has(fieldName);

  const matches: { readonly index: number; readonly endIndex: number; readonly key: string }[] = [];
  LEAKED_KEY_BOUNDARY_RE.lastIndex = 0;
  let m: RegExpExecArray | null = LEAKED_KEY_BOUNDARY_RE.exec(raw);
  while (m !== null) {
    const key = m[1]!;
    if (KNOWN_TOOL_ARG_KEYS.has(key)) {
      const hasTechnicalShape = /[A-Z_]/.test(key);
      const isTrailingEmpty = raw.slice(m.index + m[0].length).trim().length === 0;
      if (!isStrictTextField || hasTechnicalShape || isTrailingEmpty) {
        matches.push({
          index: m.index,
          endIndex: m.index + m[0].length,
          key,
        });
      }
    }
    m = LEAKED_KEY_BOUNDARY_RE.exec(raw);
  }

  if (matches.length === 0) return null;

  const first = matches[0]!;
  const cleanHead = raw.slice(0, first.index).trim();
  const recovered: Record<string, unknown> = {};

  for (let i = 0; i < matches.length; i += 1) {
    const cur = matches[i]!;
    const next = matches[i + 1];
    const valueSlice = raw.slice(cur.endIndex, next !== undefined ? next.index : raw.length);
    const coerced = coerceRecoveredScalar(cur.key, valueSlice);
    if (coerced !== undefined) {
      recovered[cur.key] = coerced;
    }
  }

  return { cleanHead, recovered };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function sanitizeToolCallArgs(
  rawArgs: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const recoveredEntries: [string, unknown][] = [];

  for (const [key, value] of Object.entries(rawArgs)) {
    if (typeof value === 'string') {
      const leak = extractLeakedKeyPairs(key, value);
      if (leak !== null) {
        out[key] = leak.cleanHead;
        for (const [rk, rv] of Object.entries(leak.recovered)) {
          recoveredEntries.push([rk, rv]);
        }
      } else {
        out[key] = value;
      }
    } else if (isPlainRecord(value)) {
      out[key] = sanitizeToolCallArgs(value);
    } else if (Array.isArray(value)) {
      out[key] = value.map((item) => {
        if (typeof item === 'string') {
          const leak = extractLeakedKeyPairs(key, item);
          return leak !== null ? leak.cleanHead : item;
        }
        if (isPlainRecord(item)) return sanitizeToolCallArgs(item);
        return item;
      });
    } else {
      out[key] = value;
    }
  }

  for (const [rk, rv] of recoveredEntries) {
    const existing = out[rk];
    const isMissingOrEmpty =
      existing === undefined ||
      existing === null ||
      (typeof existing === 'string' && existing.trim().length === 0);
    if (isMissingOrEmpty) {
      out[rk] = rv;
    }
  }

  return out;
}

export function parseToolArgumentsJson(rawText: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) return {};

  const tryParse = (candidate: string): Record<string, unknown> | null => {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (isPlainRecord(parsed)) {
        return sanitizeToolCallArgs(parsed);
      }
      return null;
    } catch {
      return null;
    }
  };

  const direct = tryParse(trimmed);
  if (direct !== null) return direct;

  let repaired = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .replace(/,\s*([}\]])/g, '$1')
    .trim();

  let openBraces = 0;
  let openBrackets = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < repaired.length; i += 1) {
    const ch = repaired[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') openBraces += 1;
    else if (ch === '}') openBraces = Math.max(0, openBraces - 1);
    else if (ch === '[') openBrackets += 1;
    else if (ch === ']') openBrackets = Math.max(0, openBrackets - 1);
  }
  if (inString) repaired += '"';
  if (openBrackets > 0) repaired += ']'.repeat(openBrackets);
  if (openBraces > 0) repaired += '}'.repeat(openBraces);

  return tryParse(repaired) ?? {};
}

export function parseNumericValue(v: unknown): number | undefined {
  if (typeof v === 'number') {
    return Number.isFinite(v) ? v : undefined;
  }
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (trimmed.length === 0) return undefined;
    const stripped = trimmed.replace(/(?:px|rem|em|pt|%|deg|ms)$/i, '').trim();
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(stripped)) return undefined;
    const n = Number(stripped);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

export function parseBooleanValue(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const lower = v.trim().toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
  }
  return undefined;
}

function byteToHex(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
}

export interface NormalizedColor {
  readonly color: string;
  readonly alpha?: number;
}

export function normalizeColorValue(raw: unknown): NormalizedColor | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;

  const lower = trimmed.toLowerCase();
  const named = NAMED_CSS_COLORS[lower];
  if (named !== undefined) return named;

  const hexCandidate = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (/^[0-9a-fA-F]+$/.test(hexCandidate)) {
    if (hexCandidate.length === 3 || hexCandidate.length === 4) {
      const r = hexCandidate[0]! + hexCandidate[0]!;
      const g = hexCandidate[1]! + hexCandidate[1]!;
      const b = hexCandidate[2]! + hexCandidate[2]!;
      const color = `#${r}${g}${b}`.toUpperCase();
      if (hexCandidate.length === 4) {
        const aHex = hexCandidate[3]! + hexCandidate[3]!;
        const alpha = parseInt(aHex, 16) / 255;
        return { color, alpha };
      }
      return { color };
    }
    if (hexCandidate.length === 6) {
      return { color: `#${hexCandidate.toUpperCase()}` };
    }
    if (hexCandidate.length === 8) {
      const color = `#${hexCandidate.slice(0, 6).toUpperCase()}`;
      const alpha = parseInt(hexCandidate.slice(6, 8), 16) / 255;
      return { color, alpha };
    }
  }

  const rgbMatch = /^rgba?\(\s*([+-]?\d*\.?\d+)\s*[,\s]\s*([+-]?\d*\.?\d+)\s*[,\s]\s*([+-]?\d*\.?\d+)(?:\s*[,/]\s*([+-]?\d*\.?\d+%?))?\s*\)$/i.exec(
    trimmed,
  );
  if (rgbMatch !== null) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      const color = `#${byteToHex(r)}${byteToHex(g)}${byteToHex(b)}`;
      if (rgbMatch[4] !== undefined) {
        const rawAlpha = rgbMatch[4].trim();
        const parsedAlpha = rawAlpha.endsWith('%')
          ? Number(rawAlpha.slice(0, -1)) / 100
          : Number(rawAlpha);
        if (Number.isFinite(parsedAlpha)) {
          return { color, alpha: Math.max(0, Math.min(1, parsedAlpha)) };
        }
      }
      return { color };
    }
  }

  return undefined;
}
