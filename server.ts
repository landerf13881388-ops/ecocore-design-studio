import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Type } from '@google/genai';
import type { Content, FunctionDeclaration, Part, Schema } from '@google/genai';
import { parseToolArgumentsJson, sanitizeToolCallArgs } from './src/engine/agent/argSanitizer';
import { sanitizeModelHistory } from './src/engine/agent/historySanitizer';
import {
  filterEcoBotLlmModels,
  isEligibleEcoBotLlmModel,
  type RawRemoteModelMetadata,
} from './src/engine/agent/modelFilter';
import type { EcoBotModelHistoryItem } from './src/engine/agent/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type EcoBotServerProviderId =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'openrouter'
  | 'deepseek'
  | 'groq'
  | 'custom';

export const DEFAULT_ECOBOT_PROVIDER: EcoBotServerProviderId = 'gemini';
export const DEFAULT_ECOBOT_MODEL = 'gemini-4-hydrogen';

interface ProviderSpec {
  readonly id: EcoBotServerProviderId;
  readonly label: string;
  readonly protocol: 'gemini' | 'openai-compatible' | 'anthropic';
  readonly envVar: string;
  readonly baseUrl?: string;
  readonly defaultModel: string;
}

const PROVIDER_SPECS: Readonly<Record<EcoBotServerProviderId, ProviderSpec>> = {
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    protocol: 'gemini',
    envVar: 'GEMINI_API_KEY',
    defaultModel: 'gemini-4-hydrogen',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    protocol: 'openai-compatible',
    envVar: 'OPENAI_API_KEY',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    protocol: 'anthropic',
    envVar: 'ANTHROPIC_API_KEY',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-5',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    protocol: 'openai-compatible',
    envVar: 'OPENROUTER_API_KEY',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4.1',
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    protocol: 'openai-compatible',
    envVar: 'DEEPSEEK_API_KEY',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
  },
  groq: {
    id: 'groq',
    label: 'Groq',
    protocol: 'openai-compatible',
    envVar: 'GROQ_API_KEY',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
  },
  custom: {
    id: 'custom',
    label: 'Custom Endpoint',
    protocol: 'openai-compatible',
    envVar: 'ECOBOT_CUSTOM_API_KEY',
    defaultModel: 'gpt-4o-mini',
  },
};

const VALID_PROVIDER_IDS = new Set<string>(Object.keys(PROVIDER_SPECS));

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

interface IncomingSchemaProperty {
  readonly type: string;
  readonly description?: string;
  readonly enum?: readonly (string | number)[];
  readonly items?: IncomingSchemaProperty;
  readonly properties?: Readonly<Record<string, IncomingSchemaProperty>>;
  readonly required?: readonly string[];
}

interface IncomingToolDeclaration {
  readonly name: string;
  readonly description: string;
  readonly parameters?: {
    readonly type: string;
    readonly properties?: Readonly<Record<string, IncomingSchemaProperty>>;
    readonly required?: readonly string[];
  };
}

interface IncomingImageAttachment {
  readonly mimeType: string;
  readonly base64Data?: string;
  readonly dataBase64?: string;
}

interface IncomingToolCall {
  readonly id: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
}

interface IncomingToolResult {
  readonly callId: string;
  readonly name: string;
  readonly ok: boolean;
  readonly summary: string;
  readonly data?: unknown;
  readonly error?: string;
  readonly image?: IncomingImageAttachment;
}

type IncomingHistoryItem =
  | {
      readonly role: 'user';
      readonly text: string;
      readonly images?: readonly IncomingImageAttachment[];
    }
  | {
      readonly role: 'model';
      readonly text?: string;
      readonly toolCalls?: readonly IncomingToolCall[];
      readonly rawProviderContent?: unknown;
    }
  | {
      readonly role: 'tool';
      readonly results: readonly IncomingToolResult[];
    };

function resolveProviderId(raw: unknown): EcoBotServerProviderId {
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if (VALID_PROVIDER_IDS.has(trimmed)) {
      return trimmed as EcoBotServerProviderId;
    }
  }
  return DEFAULT_ECOBOT_PROVIDER;
}

function sanitizeModelId(raw: unknown, fallback: string): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length > 0 && MODEL_ID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return fallback;
}

function readServerSecret(envVar: string): string | null {
  const value = process.env[envVar]?.trim() ?? '';
  if (value.length === 0 || value.startsWith('MY_')) {
    return null;
  }
  return value;
}

function isBlockedPrivateHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.+$/, '').replace(/^\[|\]$/g, '');
  if (host.length === 0) return true;
  if (
    host === 'localhost' ||
    host === 'localhost.localdomain' ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }
  if (host.includes(':')) {
    if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return true;
    const mapped = /^::ffff:(.+)$/.exec(host);
    if (mapped !== null) {
      const tail = mapped[1]!;
      if (tail.includes('.')) return isBlockedPrivateHost(tail);
      const hexParts = tail.split(':');
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0] || '0', 16);
        const lo = Number.parseInt(hexParts[1] || '0', 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          return isBlockedPrivateHost(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
        }
      }
    }
    return false;
  }
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  const parts = host.split('.');
  if (parts.every((p) => /^(?:0x[0-9a-f]+|\d+)$/i.test(p))) {
    if (parts.length !== 4) return true;
    if (parts.some((p) => /^0x/i.test(p) || (p.length > 1 && p.startsWith('0')))) return true;
    const nums = parts.map((p) => Number(p));
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = nums as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function validateHttpsBaseUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username !== '' || parsed.password !== '') return null;
    if (isBlockedPrivateHost(parsed.hostname)) return null;
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function resolveCustomBaseUrl(requested?: unknown): string | null {
  const fromRequest = validateHttpsBaseUrl(requested);
  if (fromRequest !== null) return fromRequest;
  return validateHttpsBaseUrl(process.env.ECOBOT_CUSTOM_BASE_URL);
}

function readHeaderApiKey(req: Request): string | null {
  const raw = req.header('x-ecobot-api-key');
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512) return null;
  return trimmed;
}

function resolveEffectiveApiKey(req: Request, spec: ProviderSpec): string | null {
  return readHeaderApiKey(req) ?? readServerSecret(spec.envVar);
}

function isProviderConfigured(provider: EcoBotServerProviderId): boolean {
  const spec = PROVIDER_SPECS[provider];
  if (provider === 'custom') {
    return resolveCustomBaseUrl() !== null && readServerSecret(spec.envVar) !== null;
  }
  return readServerSecret(spec.envVar) !== null;
}

function extractImageBase64(img: IncomingImageAttachment): string | null {
  if (!ALLOWED_IMAGE_MIME_TYPES.has(img.mimeType)) return null;
  const data = typeof img.base64Data === 'string' ? img.base64Data : img.dataBase64;
  if (typeof data !== 'string' || data.length === 0 || data.length > 8_000_000) {
    return null;
  }
  return data;
}

function sanitizeJsonSchema(prop: IncomingSchemaProperty): Record<string, unknown> {
  const out: Record<string, unknown> = {
    type: prop.type || 'string',
  };
  if (typeof prop.description === 'string' && prop.description.length > 0) {
    out.description = prop.description;
  }
  if (Array.isArray(prop.enum) && prop.enum.length > 0) {
    out.enum = prop.enum;
  }
  if (prop.type === 'array' && prop.items !== undefined) {
    out.items = sanitizeJsonSchema(prop.items);
  }
  if (prop.type === 'object') {
    const properties: Record<string, unknown> = {};
    if (prop.properties !== undefined) {
      for (const [k, v] of Object.entries(prop.properties)) {
        properties[k] = sanitizeJsonSchema(v);
      }
    }
    out.properties = properties;
    if (Array.isArray(prop.required) && prop.required.length > 0) {
      out.required = prop.required;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Gemini Adapter (@google/genai)
// ---------------------------------------------------------------------------

function mapJsonType(rawType: string): Type {
  switch (rawType.toLowerCase()) {
    case 'string':
      return Type.STRING;
    case 'number':
      return Type.NUMBER;
    case 'integer':
      return Type.INTEGER;
    case 'boolean':
      return Type.BOOLEAN;
    case 'array':
      return Type.ARRAY;
    case 'object':
      return Type.OBJECT;
    default:
      return Type.STRING;
  }
}

function convertSchemaProperty(prop: IncomingSchemaProperty): Schema {
  const mappedType = mapJsonType(prop.type);
  const schema: Schema = {
    type: mappedType,
    ...(typeof prop.description === 'string' && prop.description.length > 0
      ? { description: prop.description }
      : {}),
  };

  if (Array.isArray(prop.enum) && prop.enum.length > 0) {
    schema.enum = prop.enum.map((v) => String(v));
  }

  if (mappedType === Type.ARRAY && prop.items !== undefined) {
    schema.items = convertSchemaProperty(prop.items);
  }

  if (mappedType === Type.OBJECT && prop.properties !== undefined) {
    const entries = Object.entries(prop.properties);
    if (entries.length > 0) {
      const converted: Record<string, Schema> = {};
      for (const [key, child] of entries) {
        converted[key] = convertSchemaProperty(child);
      }
      schema.properties = converted;
      if (Array.isArray(prop.required) && prop.required.length > 0) {
        schema.required = prop.required.filter((r): r is string => typeof r === 'string');
      }
    }
  }

  return schema;
}

function convertToolsToGeminiDeclarations(rawTools: readonly IncomingToolDeclaration[]): FunctionDeclaration[] {
  const declarations: FunctionDeclaration[] = [];
  for (const tool of rawTools) {
    const rawProps = tool.parameters?.properties;
    const propEntries =
      rawProps !== undefined && typeof rawProps === 'object' && rawProps !== null
        ? Object.entries(rawProps)
        : [];

    if (propEntries.length === 0) {
      declarations.push({ name: tool.name, description: tool.description });
      continue;
    }

    const properties: Record<string, Schema> = {};
    for (const [key, value] of propEntries) {
      properties[key] = convertSchemaProperty(value);
    }
    const required = Array.isArray(tool.parameters?.required)
      ? tool.parameters.required.filter((r): r is string => typeof r === 'string')
      : undefined;

    declarations.push({
      name: tool.name,
      description: tool.description,
      parameters: {
        type: Type.OBJECT,
        properties,
        ...(required !== undefined && required.length > 0 ? { required } : {}),
      },
    });
  }
  return declarations;
}

function convertHistoryToGeminiContents(history: readonly IncomingHistoryItem[]): Content[] {
  const contents: Content[] = [];
  let prevModelCallIds = new Set<string>();

  for (const item of history) {
    if (item.role === 'user') {
      prevModelCallIds = new Set<string>();
      const parts: Part[] = [];
      if (typeof item.text === 'string' && item.text.length > 0) {
        parts.push({ text: item.text });
      }
      if (Array.isArray(item.images)) {
        for (const img of item.images.slice(0, 4)) {
          const data = extractImageBase64(img);
          if (data !== null) {
            parts.push({ inlineData: { mimeType: img.mimeType, data } });
          }
        }
      }
      if (parts.length > 0) {
        contents.push({ role: 'user', parts });
      }
      continue;
    }

    if (item.role === 'model') {
      prevModelCallIds = new Set<string>();
      const expectedCalls = Array.isArray(item.toolCalls) ? item.toolCalls : [];
      const raw = item.rawProviderContent as { role?: string; parts?: Part[] } | undefined;
      const rawHasUsableParts =
        raw !== undefined &&
        Array.isArray(raw.parts) &&
        raw.parts.length > 0 &&
        (expectedCalls.length === 0 ||
          raw.parts.filter((p) => p?.functionCall !== undefined).length === expectedCalls.length);

      if (rawHasUsableParts) {
        const usableParts = raw.parts!;
        for (const p of usableParts) {
          if (typeof p?.functionCall?.id === 'string' && p.functionCall.id.length > 0) {
            prevModelCallIds.add(p.functionCall.id);
          }
        }
        contents.push({ role: 'model', parts: usableParts });
        continue;
      }

      const parts: Part[] = [];
      if (typeof item.text === 'string' && item.text.length > 0) {
        parts.push({ text: item.text });
      }
      for (const call of expectedCalls) {
        if (call.id.length > 0) {
          prevModelCallIds.add(call.id);
        }
        parts.push({
          functionCall: {
            ...(call.id.length > 0 ? { id: call.id } : {}),
            name: call.name,
            args: call.args,
          },
        });
      }
      if (parts.length > 0) {
        contents.push({ role: 'model', parts });
      }
      continue;
    }

    if (item.role === 'tool') {
      const parts: Part[] = [];
      for (const result of item.results) {
        const includeId = result.callId.length > 0 && prevModelCallIds.has(result.callId);
        parts.push({
          functionResponse: {
            ...(includeId ? { id: result.callId } : {}),
            name: result.name,
            response: result.ok
              ? {
                  ok: true,
                  summary: result.summary,
                  ...(result.data !== undefined ? { data: result.data } : {}),
                }
              : {
                  ok: false,
                  error: result.error ?? result.summary,
                },
          },
        });
      }
      prevModelCallIds = new Set<string>();
      if (parts.length > 0) {
        contents.push({ role: 'user', parts });
      }
    }
  }
  return contents;
}

let cachedGeminiClient: GoogleGenAI | null = null;
let cachedGeminiKey = '';

function getGeminiClient(overrideKey?: string | null): GoogleGenAI | null {
  const serverKey = readServerSecret('GEMINI_API_KEY');
  const effectiveKey =
    typeof overrideKey === 'string' && overrideKey.trim().length > 0
      ? overrideKey.trim()
      : serverKey;
  if (effectiveKey === null) return null;
  if (effectiveKey === serverKey && cachedGeminiClient !== null && cachedGeminiKey === serverKey) {
    return cachedGeminiClient;
  }
  const client = new GoogleGenAI({
    apiKey: effectiveKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  if (effectiveKey === serverKey) {
    cachedGeminiKey = serverKey;
    cachedGeminiClient = client;
  }
  return client;
}

// ---------------------------------------------------------------------------
// OpenAI-Compatible Adapter (OpenAI, OpenRouter, DeepSeek, Groq, Custom)
// ---------------------------------------------------------------------------

function convertToolsToOpenAi(rawTools: readonly IncomingToolDeclaration[]) {
  return rawTools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters:
        tool.parameters !== undefined
          ? sanitizeJsonSchema(tool.parameters as IncomingSchemaProperty)
          : { type: 'object', properties: {} },
    },
  }));
}

function convertHistoryToOpenAiMessages(
  history: readonly IncomingHistoryItem[],
  systemInstruction?: string,
  options?: { readonly stripImages?: boolean },
) {
  const stripImages = options?.stripImages === true;
  const messages: Record<string, unknown>[] = [];
  if (systemInstruction !== undefined && systemInstruction.length > 0) {
    messages.push({ role: 'system', content: systemInstruction });
  }

  for (const item of history) {
    if (item.role === 'user') {
      const validImages = stripImages
        ? []
        : (item.images ?? [])
            .slice(0, 4)
            .map((img) => {
              const data = extractImageBase64(img);
              return data !== null ? { mimeType: img.mimeType, data } : null;
            })
            .filter((x): x is { mimeType: string; data: string } => x !== null);

      const safeText = typeof item.text === 'string' ? item.text : '';
      if (validImages.length === 0) {
        messages.push({
          role: 'user',
          content:
            safeText.length > 0
              ? safeText
              : stripImages && Array.isArray(item.images) && item.images.length > 0
                ? '[Visual snapshot omitted — text-only model]'
                : '',
        });
      } else {
        const content: Record<string, unknown>[] = [];
        if (safeText.length > 0) {
          content.push({ type: 'text', text: safeText });
        }
        for (const img of validImages) {
          content.push({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.data}` },
          });
        }
        messages.push({ role: 'user', content });
      }
      continue;
    }

    if (item.role === 'model') {
      const toolCalls =
        Array.isArray(item.toolCalls) && item.toolCalls.length > 0
          ? item.toolCalls.map((call) => ({
              id: call.id,
              type: 'function',
              function: {
                name: call.name,
                arguments: JSON.stringify(call.args ?? {}),
              },
            }))
          : undefined;
      messages.push({
        role: 'assistant',
        // Always send a string (never null) — many OpenAI-compatible gateways/models
        // reject assistant tool-call turns with `messages[N].content must be a string`.
        content: typeof item.text === 'string' ? item.text : '',
        ...(toolCalls !== undefined ? { tool_calls: toolCalls } : {}),
      });
      continue;
    }

    if (item.role === 'tool') {
      for (const result of item.results) {
        messages.push({
          role: 'tool',
          tool_call_id: result.callId,
          content: JSON.stringify(
            result.ok
              ? {
                  ok: true,
                  summary: result.summary,
                  ...(result.data !== undefined ? { data: result.data } : {}),
                }
              : {
                  ok: false,
                  error: result.error ?? result.summary,
                },
          ),
        });
      }
    }
  }

  return messages;
}

const UPSTREAM_HEADER_TIMEOUT_MS = 180_000;
const UPSTREAM_IDLE_TIMEOUT_MS = 120_000;
const UPSTREAM_MAX_STEP_MS = 600_000;
const THINKING_EMIT_INTERVAL_MS = 2_500;
const WAITING_HEARTBEAT_INTERVAL_MS = 6_000;

function startWaitingProgressHeartbeat(
  res: Response,
  isDisconnected: () => boolean,
  label: string,
): () => void {
  const startedAt = Date.now();
  const timer = setInterval(() => {
    if (isDisconnected() || res.writableEnded) {
      clearInterval(timer);
      return;
    }
    const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    writeNdjson(res, { type: 'thinking', text: `${label} (${elapsedSec}s)` });
  }, WAITING_HEARTBEAT_INTERVAL_MS);
  return () => clearInterval(timer);
}

async function fetchWithHeaderTimeout(
  url: string,
  init: Omit<RequestInit, 'signal'>,
  outerSignal: AbortSignal,
  timeoutMessage: string,
): Promise<{ response: globalThis.Response; cleanup: () => void }> {
  const reqController = new AbortController();
  let timedOut = false;
  const onOuterAbort = () => reqController.abort();
  if (outerSignal.aborted) {
    reqController.abort();
  } else {
    outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }

  const headerTimer = setTimeout(() => {
    timedOut = true;
    reqController.abort();
  }, UPSTREAM_HEADER_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      ...init,
      signal: reqController.signal,
    });
    clearTimeout(headerTimer);
    return {
      response,
      cleanup: () => {
        outerSignal.removeEventListener('abort', onOuterAbort);
      },
    };
  } catch (err) {
    clearTimeout(headerTimer);
    outerSignal.removeEventListener('abort', onOuterAbort);
    if (timedOut && !outerSignal.aborted) {
      throw new Error(timeoutMessage);
    }
    throw err;
  }
}

async function runOpenAiCompatibleTurn(params: {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly provider: EcoBotServerProviderId;
  readonly model: string;
  readonly systemInstruction?: string;
  readonly history: readonly IncomingHistoryItem[];
  readonly tools: readonly IncomingToolDeclaration[];
  readonly res: Response;
  readonly isDisconnected: () => boolean;
  readonly signal: AbortSignal;
}) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${params.apiKey}`,
  };
  if (params.provider === 'openrouter') {
    headers['X-Title'] = 'EcoCore Design Studio';
  }

  const openAiTools = convertToolsToOpenAi(params.tools);
  const historyHasImages = params.history.some(
    (item) => item.role === 'user' && Array.isArray(item.images) && item.images.length > 0,
  );
  const buildBody = (stripImages: boolean) => ({
    model: params.model,
    stream: true,
    messages: convertHistoryToOpenAiMessages(params.history, params.systemInstruction, {
      stripImages,
    }),
    ...(openAiTools.length > 0 ? { tools: openAiTools } : {}),
  });

  const stopOpenAiWaitHeartbeat = startWaitingProgressHeartbeat(
    params.res,
    params.isDisconnected,
    `Reasoning with ${params.provider === 'openrouter' ? 'OpenRouter' : params.provider}`,
  );
  let upstream: globalThis.Response;
  let cleanupFetch: () => void;
  try {
    const fetched = await fetchWithHeaderTimeout(
      `${params.baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(buildBody(false)),
      },
      params.signal,
      'Provider timed out before starting a response. Click Retry & continue or try another model.',
    );
    upstream = fetched.response;
    cleanupFetch = fetched.cleanup;
  } finally {
    stopOpenAiWaitHeartbeat();
  }

  if (!upstream.ok || upstream.body === null) {
    cleanupFetch();
    const errText = await upstream.text().catch(() => '');
    const lowerErr = errText.toLowerCase();
    const looksLikeTextOnlyContentError =
      historyHasImages &&
      (upstream.status === 400 || upstream.status === 422) &&
      (lowerErr.includes('content must be a string') ||
        lowerErr.includes('expected string') ||
        lowerErr.includes('image_url') ||
        lowerErr.includes('vision') ||
        lowerErr.includes('multimodal') ||
        lowerErr.includes('does not support image'));
    if (looksLikeTextOnlyContentError) {
      const retry = await fetchWithHeaderTimeout(
        `${params.baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(buildBody(true)),
        },
        params.signal,
        'Provider timed out before starting a response. Click Retry & continue or try another model.',
      );
      upstream = retry.response;
      cleanupFetch = retry.cleanup;
      if (!upstream.ok || upstream.body === null) {
        cleanupFetch();
        const retryErrText = await upstream.text().catch(() => '');
        throw new Error(retryErrText || `Provider returned HTTP ${upstream.status}`);
      }
    } else {
      throw new Error(errText || `Provider returned HTTP ${upstream.status}`);
    }
  }

  const stepStartedAt = Date.now();
  let lastMeaningfulAt = stepStartedAt;
  let lastThinkingEmittedAt = 0;
  let readerAbandoned = false;
  const readChunkWithBudget = async (
    streamReader: ReadableStreamDefaultReader<Uint8Array>,
    budgetMs: number,
  ): Promise<ReadableStreamReadResult<Uint8Array>> => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const pendingRead = streamReader.read();
    void pendingRead.catch(() => {});
    try {
      return await Promise.race([
        pendingRead,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            readerAbandoned = true;
            void streamReader.cancel().catch(() => {});
            reject(new Error('Model stream timed out without response. Please retry or switch models.'));
          }, budgetMs);
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';
  let fullText = '';
  let streamFinished = false;
  const pendingCalls = new Map<number, { id: string; name: string; argsText: string }>();

  const onAbort = () => {
    readerAbandoned = true;
    void reader.cancel().catch(() => {});
  };
  params.signal.addEventListener('abort', onAbort, { once: true });

  try {
    while (!streamFinished) {
      if (params.isDisconnected() || params.signal.aborted) {
        readerAbandoned = true;
        void reader.cancel().catch(() => {});
        return;
      }
      const now = Date.now();
      const remainingIdle = UPSTREAM_IDLE_TIMEOUT_MS - (now - lastMeaningfulAt);
      const remainingTotal = UPSTREAM_MAX_STEP_MS - (now - stepStartedAt);
      const budgetMs = Math.min(remainingIdle, remainingTotal);
      if (budgetMs <= 0) {
        readerAbandoned = true;
        void reader.cancel().catch(() => {});
        throw new Error('Model stream timed out without response. Please retry or switch models.');
      }

      const { done, value } = await readChunkWithBudget(reader, budgetMs);
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });

      let nl = sseBuffer.indexOf('\n');
      while (nl >= 0) {
        const line = sseBuffer.slice(0, nl).trim();
        sseBuffer = sseBuffer.slice(nl + 1);
        if (line.startsWith('data:')) {
          const dataStr = line.slice(5).trim();
          if (dataStr === '[DONE]') {
            streamFinished = true;
            break;
          }
          if (dataStr.length === 0) {
            nl = sseBuffer.indexOf('\n');
            continue;
          }
          let parsedChunk: {
            error?: { message?: string } | string;
            choices?: Array<{
              finish_reason?: string | null;
              delta?: {
                content?: string | null;
                reasoning?: string | null;
                reasoning_content?: string | null;
                tool_calls?: Array<{
                  index?: number;
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
          } | null = null;
          try {
            parsedChunk = JSON.parse(dataStr);
          } catch {
            // Ignore non-JSON SSE keepalive comments/frames (do NOT reset lastMeaningfulAt!)
          }
          if (parsedChunk !== null) {
            if (parsedChunk.error !== undefined) {
              const errMsg =
                typeof parsedChunk.error === 'string'
                  ? parsedChunk.error
                  : typeof parsedChunk.error?.message === 'string'
                    ? parsedChunk.error.message
                    : 'Provider returned a stream error.';
              throw new Error(errMsg);
            }
            const delta = parsedChunk.choices?.[0]?.delta;
            if (typeof delta?.content === 'string' && delta.content.length > 0) {
              lastMeaningfulAt = Date.now();
              fullText += delta.content;
              writeNdjson(params.res, { type: 'text-delta', delta: delta.content });
            }
            const reasoningChunk =
              typeof delta?.reasoning_content === 'string' && delta.reasoning_content.length > 0
                ? delta.reasoning_content
                : typeof delta?.reasoning === 'string' && delta.reasoning.length > 0
                  ? delta.reasoning
                  : '';
            if (reasoningChunk.length > 0) {
              const ts = Date.now();
              lastMeaningfulAt = ts;
              if (ts - lastThinkingEmittedAt >= THINKING_EMIT_INTERVAL_MS) {
                lastThinkingEmittedAt = ts;
                writeNdjson(params.res, { type: 'thinking', text: 'Reasoning…' });
              }
            }
            if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0) {
              lastMeaningfulAt = Date.now();
              for (const tc of delta.tool_calls) {
                const idx = typeof tc.index === 'number' ? tc.index : 0;
                const existing = pendingCalls.get(idx) ?? {
                  id: `call_${Date.now()}_${idx}`,
                  name: '',
                  argsText: '',
                };
                if (typeof tc.id === 'string' && tc.id.length > 0) existing.id = tc.id;
                if (typeof tc.function?.name === 'string') existing.name += tc.function.name;
                if (typeof tc.function?.arguments === 'string') {
                  existing.argsText += tc.function.arguments;
                }
                pendingCalls.set(idx, existing);
              }
            }
          }
        }
        nl = sseBuffer.indexOf('\n');
      }
    }
    if (streamFinished) {
      void reader.cancel().catch(() => {});
    }
  } finally {
    cleanupFetch();
    params.signal.removeEventListener('abort', onAbort);
    if (!readerAbandoned) {
      try {
        reader.releaseLock();
      } catch {
        // Ignore if reader already cancelled/locked
      }
    }
  }

  if (params.isDisconnected() || params.signal.aborted) return;

  const calls: IncomingToolCall[] = [];
  for (const [, entry] of [...pendingCalls.entries()].sort((a, b) => a[0] - b[0])) {
    if (!entry.name) continue;
    const parsedArgs = parseToolArgumentsJson(entry.argsText);
    calls.push({ id: entry.id, name: entry.name, args: parsedArgs });
  }

  if (calls.length > 0) {
    writeNdjson(params.res, { type: 'tool-calls', calls });
  }
  writeNdjson(params.res, { type: 'done', fullText });
}

// ---------------------------------------------------------------------------
// Anthropic Messages API Adapter (Claude)
// ---------------------------------------------------------------------------

function convertToolsToAnthropic(rawTools: readonly IncomingToolDeclaration[]) {
  return rawTools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema:
      tool.parameters !== undefined
        ? sanitizeJsonSchema(tool.parameters as IncomingSchemaProperty)
        : { type: 'object', properties: {} },
  }));
}

function convertHistoryToAnthropicMessages(history: readonly IncomingHistoryItem[]) {
  const messages: Record<string, unknown>[] = [];
  for (const item of history) {
    if (item.role === 'user') {
      const blocks: Record<string, unknown>[] = [];
      for (const img of (item.images ?? []).slice(0, 4)) {
        const data = extractImageBase64(img);
        if (data !== null) {
          blocks.push({
            type: 'image',
            source: { type: 'base64', media_type: img.mimeType, data },
          });
        }
      }
      if (item.text.length > 0) {
        blocks.push({ type: 'text', text: item.text });
      }
      if (blocks.length > 0) {
        messages.push({ role: 'user', content: blocks });
      }
      continue;
    }

    if (item.role === 'model') {
      const blocks: Record<string, unknown>[] = [];
      if (typeof item.text === 'string' && item.text.length > 0) {
        blocks.push({ type: 'text', text: item.text });
      }
      for (const call of item.toolCalls ?? []) {
        blocks.push({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: call.args ?? {},
        });
      }
      if (blocks.length > 0) {
        messages.push({ role: 'assistant', content: blocks });
      }
      continue;
    }

    if (item.role === 'tool') {
      const blocks = item.results.map((result) => ({
        type: 'tool_result',
        tool_use_id: result.callId,
        is_error: !result.ok,
        content: JSON.stringify(
          result.ok
            ? {
                ok: true,
                summary: result.summary,
                ...(result.data !== undefined ? { data: result.data } : {}),
              }
            : { ok: false, error: result.error ?? result.summary },
        ),
      }));
      if (blocks.length > 0) {
        messages.push({ role: 'user', content: blocks });
      }
    }
  }
  return messages;
}

async function runAnthropicTurn(params: {
  readonly apiKey: string;
  readonly model: string;
  readonly systemInstruction?: string;
  readonly history: readonly IncomingHistoryItem[];
  readonly tools: readonly IncomingToolDeclaration[];
  readonly res: Response;
  readonly isDisconnected: () => boolean;
  readonly signal: AbortSignal;
}) {
  const anthropicTools = convertToolsToAnthropic(params.tools);
  const stopAnthropicWaitHeartbeat = startWaitingProgressHeartbeat(
    params.res,
    params.isDisconnected,
    'Reasoning with Claude',
  );
  let upstream: globalThis.Response;
  let cleanupFetch: () => void;
  try {
    const fetched = await fetchWithHeaderTimeout(
      'https://api.anthropic.com/v1/messages',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': params.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: params.model,
          max_tokens: 4096,
          stream: true,
          ...(params.systemInstruction ? { system: params.systemInstruction } : {}),
          messages: convertHistoryToAnthropicMessages(params.history),
          ...(anthropicTools.length > 0 ? { tools: anthropicTools } : {}),
        }),
      },
      params.signal,
      'Anthropic timed out before starting a response. Click Retry & continue or try another model.',
    );
    upstream = fetched.response;
    cleanupFetch = fetched.cleanup;
  } finally {
    stopAnthropicWaitHeartbeat();
  }

  if (!upstream.ok || upstream.body === null) {
    cleanupFetch();
    const errText = await upstream.text().catch(() => '');
    throw new Error(errText || `Anthropic returned HTTP ${upstream.status}`);
  }

  const stepStartedAt = Date.now();
  let lastMeaningfulAt = stepStartedAt;
  let lastThinkingEmittedAt = 0;
  let readerAbandoned = false;
  const readChunkWithBudget = async (
    streamReader: ReadableStreamDefaultReader<Uint8Array>,
    budgetMs: number,
  ): Promise<ReadableStreamReadResult<Uint8Array>> => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const pendingRead = streamReader.read();
    void pendingRead.catch(() => {});
    try {
      return await Promise.race([
        pendingRead,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            readerAbandoned = true;
            void streamReader.cancel().catch(() => {});
            reject(new Error('Anthropic stream timed out without response. Please retry.'));
          }, budgetMs);
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';
  let fullText = '';
  let streamFinished = false;
  const pendingCalls = new Map<number, { id: string; name: string; argsText: string }>();

  const onAbort = () => {
    readerAbandoned = true;
    void reader.cancel().catch(() => {});
  };
  params.signal.addEventListener('abort', onAbort, { once: true });

  try {
    while (!streamFinished) {
      if (params.isDisconnected() || params.signal.aborted) {
        readerAbandoned = true;
        void reader.cancel().catch(() => {});
        return;
      }
      const now = Date.now();
      const remainingIdle = UPSTREAM_IDLE_TIMEOUT_MS - (now - lastMeaningfulAt);
      const remainingTotal = UPSTREAM_MAX_STEP_MS - (now - stepStartedAt);
      const budgetMs = Math.min(remainingIdle, remainingTotal);
      if (budgetMs <= 0) {
        readerAbandoned = true;
        void reader.cancel().catch(() => {});
        throw new Error('Anthropic stream timed out without response. Please retry.');
      }

      const { done, value } = await readChunkWithBudget(reader, budgetMs);
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });

      let nl = sseBuffer.indexOf('\n');
      while (nl >= 0) {
        const line = sseBuffer.slice(0, nl).trim();
        sseBuffer = sseBuffer.slice(nl + 1);
        if (line.startsWith('data:')) {
          const dataStr = line.slice(5).trim();
          let ev: {
            type?: string;
            index?: number;
            error?: { message?: string };
            content_block?: { type?: string; id?: string; name?: string };
            delta?: { type?: string; text?: string; partial_json?: string; thinking?: string };
          } | null = null;
          try {
            ev = JSON.parse(dataStr);
          } catch {
            // Ignore malformed SSE lines
          }
          if (ev !== null) {
            if (ev.type === 'error') {
              throw new Error(ev.error?.message ?? 'Anthropic returned a stream error.');
            } else if (ev.type === 'message_stop') {
              streamFinished = true;
              break;
            } else if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
              lastMeaningfulAt = Date.now();
              const idx = typeof ev.index === 'number' ? ev.index : pendingCalls.size;
              pendingCalls.set(idx, {
                id: ev.content_block.id ?? `tool_${Date.now()}_${idx}`,
                name: ev.content_block.name ?? '',
                argsText: '',
              });
            } else if (ev.type === 'content_block_delta') {
              if (ev.delta?.type === 'text_delta' && typeof ev.delta.text === 'string') {
                lastMeaningfulAt = Date.now();
                fullText += ev.delta.text;
                writeNdjson(params.res, { type: 'text-delta', delta: ev.delta.text });
              } else if (
                ev.delta?.type === 'input_json_delta' &&
                typeof ev.delta.partial_json === 'string'
              ) {
                lastMeaningfulAt = Date.now();
                const idx = typeof ev.index === 'number' ? ev.index : 0;
                const entry = pendingCalls.get(idx);
                if (entry !== undefined) {
                  entry.argsText += ev.delta.partial_json;
                }
              } else if (ev.delta?.type === 'thinking_delta') {
                const ts = Date.now();
                lastMeaningfulAt = ts;
                if (ts - lastThinkingEmittedAt >= THINKING_EMIT_INTERVAL_MS) {
                  lastThinkingEmittedAt = ts;
                  writeNdjson(params.res, { type: 'thinking', text: 'Reasoning…' });
                }
              }
            }
          }
        }
        nl = sseBuffer.indexOf('\n');
      }
    }
    if (streamFinished) {
      void reader.cancel().catch(() => {});
    }
  } finally {
    cleanupFetch();
    params.signal.removeEventListener('abort', onAbort);
    if (!readerAbandoned) {
      try {
        reader.releaseLock();
      } catch {
        // Ignore if reader already cancelled/locked
      }
    }
  }

  if (params.isDisconnected() || params.signal.aborted) return;

  const calls: IncomingToolCall[] = [];
  for (const [, entry] of [...pendingCalls.entries()].sort((a, b) => a[0] - b[0])) {
    if (!entry.name) continue;
    const parsedArgs = parseToolArgumentsJson(entry.argsText);
    calls.push({ id: entry.id, name: entry.name, args: parsedArgs });
  }

  if (calls.length > 0) {
    writeNdjson(params.res, { type: 'tool-calls', calls });
  }
  writeNdjson(params.res, { type: 'done', fullText });
}

// ---------------------------------------------------------------------------
// Validation & Error Formatting
// ---------------------------------------------------------------------------

function normalizeIncomingTools(rawTools: unknown): IncomingToolDeclaration[] {
  if (!Array.isArray(rawTools)) return [];
  const out: IncomingToolDeclaration[] = [];
  for (const item of rawTools.slice(0, 64)) {
    if (typeof item !== 'object' || item === null) continue;
    const t = item as Partial<IncomingToolDeclaration>;
    if (typeof t.name !== 'string' || t.name.trim().length === 0) continue;
    if (typeof t.description !== 'string') continue;
    out.push({
      name: t.name.trim(),
      description: t.description,
      ...(t.parameters !== undefined ? { parameters: t.parameters } : {}),
    });
  }
  return out;
}

function normalizeIncomingHistory(rawHistory: unknown): IncomingHistoryItem[] {
  if (!Array.isArray(rawHistory)) return [];
  const parsed: IncomingHistoryItem[] = [];
  for (const raw of rawHistory) {
    if (typeof raw !== 'object' || raw === null) continue;
    const item = raw as Partial<IncomingHistoryItem>;
    if (item.role === 'user') {
      parsed.push({
        role: 'user',
        text: typeof item.text === 'string' ? item.text : '',
        ...(Array.isArray(item.images) ? { images: item.images } : {}),
      });
    } else if (item.role === 'model') {
      parsed.push({
        role: 'model',
        ...(typeof item.text === 'string' ? { text: item.text } : {}),
        ...(Array.isArray(item.toolCalls) ? { toolCalls: item.toolCalls } : {}),
        ...(item.rawProviderContent !== undefined
          ? { rawProviderContent: item.rawProviderContent }
          : {}),
      });
    } else if (item.role === 'tool' && Array.isArray(item.results)) {
      parsed.push({
        role: 'tool',
        results: item.results,
      });
    }
  }
  return sanitizeModelHistory(parsed as unknown as readonly EcoBotModelHistoryItem[], {
    maxItems: 160,
  }) as unknown as IncomingHistoryItem[];
}

function extractCleanErrorMessage(raw: string): string {
  let current = raw.trim();
  for (let depth = 0; depth < 3; depth += 1) {
    if (!current.startsWith('{')) break;
    try {
      const parsed = JSON.parse(current) as {
        error?: { message?: unknown };
        message?: unknown;
      };
      const next =
        typeof parsed?.error?.message === 'string'
          ? parsed.error.message
          : typeof parsed?.message === 'string'
            ? parsed.message
            : null;
      if (next === null || next.trim().length === 0) break;
      current = next.trim();
    } catch {
      break;
    }
  }
  return current.replace(/\s+/g, ' ').slice(0, 240);
}

function formatProviderError(
  error: unknown,
  provider: EcoBotServerProviderId,
  model?: string,
): { message: string; code: string } {
  const spec = PROVIDER_SPECS[provider];
  const rawMessage = error instanceof Error ? error.message : String(error);
  const cleanMessage = extractCleanErrorMessage(rawMessage);
  const lower = `${rawMessage} ${cleanMessage}`.toLowerCase();
  const modelLabel = model ? `"${model}"` : 'Selected model';

  if (
    lower.includes('api_key_invalid') ||
    lower.includes('invalid_api_key') ||
    lower.includes('authentication_error') ||
    lower.includes('permission_denied') ||
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('api key not valid') ||
    lower.includes('user not found')
  ) {
    return {
      code: 'API_KEY_INVALID',
      message: `${spec.label} API key was rejected. Check your key in Settings → EcoBot.`,
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota') || lower.includes('rate limit')) {
    return {
      code: 'RESOURCE_EXHAUSTED',
      message: `${spec.label} rate or quota limit reached. Please retry in a moment or check your billing quota.`,
    };
  }
  if (
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded')
  ) {
    return {
      code: 'SERVICE_UNAVAILABLE',
      message: `${spec.label} model is temporarily busy. Try again in a moment or pick another model.`,
    };
  }
  if (
    lower.includes('support tool') ||
    lower.includes('tool use') ||
    lower.includes('function calling is not') ||
    lower.includes('tools is not supported') ||
    lower.includes('does not support tools')
  ) {
    return {
      code: 'TOOLS_NOT_SUPPORTED',
      message: `${modelLabel} does not support tool calling on ${spec.label}. Pick a tool-capable LLM from the model list.`,
    };
  }
  if (lower.includes('not_found') || lower.includes('404') || lower.includes('model_not_found')) {
    return {
      code: 'MODEL_NOT_FOUND',
      message: `Model ${modelLabel} was not found on ${spec.label}. Pick an available LLM from the model selector.`,
    };
  }
  return {
    code: 'UPSTREAM_ERROR',
    message: cleanMessage || `Unexpected error communicating with ${spec.label}.`,
  };
}

function writeNdjson(res: Response, event: Record<string, unknown>): void {
  if (!res.writableEnded) {
    res.write(`${JSON.stringify(event)}\n`);
  }
}

export function createEcoBotServerApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '12mb' }));

  app.get('/api/ecobot/health', (_req: Request, res: Response) => {
    const providers = Object.fromEntries(
      (Object.keys(PROVIDER_SPECS) as EcoBotServerProviderId[]).map((id) => {
        const spec = PROVIDER_SPECS[id];
        return [
          id,
          {
            label: spec.label,
            configured: isProviderConfigured(id),
            envVar: spec.envVar,
            defaultModel: spec.defaultModel,
          },
        ];
      }),
    );
    const anyConfigured = (Object.keys(PROVIDER_SPECS) as EcoBotServerProviderId[]).some((id) =>
      isProviderConfigured(id),
    );
    res.json({
      ok: true,
      configured: anyConfigured,
      defaultProvider: DEFAULT_ECOBOT_PROVIDER,
      defaultModel: DEFAULT_ECOBOT_MODEL,
      providers,
    });
  });

  app.post('/api/ecobot/test', async (req: Request, res: Response) => {
    const body = req.body as {
      provider?: unknown;
      model?: unknown;
      customBaseUrl?: unknown;
    } | null;
    const provider = resolveProviderId(body?.provider);
    const spec = PROVIDER_SPECS[provider];
    const model = sanitizeModelId(body?.model, spec.defaultModel);
    const apiKey = resolveEffectiveApiKey(req, spec);
    const keySource = readHeaderApiKey(req) !== null ? 'custom' : 'server';

    if (apiKey === null) {
      res.status(200).json({
        ok: false,
        provider,
        model,
        message: `No API key set for ${spec.label}. Enter your API key above to connect.`,
      });
      return;
    }

    const customBaseUrl = provider === 'custom' ? resolveCustomBaseUrl(body?.customBaseUrl) : null;
    if (provider === 'custom' && customBaseUrl === null) {
      res.status(200).json({
        ok: false,
        provider,
        model,
        message: 'Enter a valid public HTTPS Base URL (e.g. https://api.together.xyz/v1).',
      });
      return;
    }

    const timeoutSignal = AbortSignal.timeout(10_000);
    const sourceSuffix = keySource === 'custom' ? 'using your API key' : 'using server default';

    try {
      if (spec.protocol === 'gemini') {
        const lookupUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`;
        const resp = await fetch(lookupUrl, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'x-goog-api-key': apiKey,
          },
          signal: timeoutSignal,
        });
        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          throw new Error(errText || `Gemini returned HTTP ${resp.status}`);
        }
        const info = (await resp.json()) as {
          name?: string;
          displayName?: string;
          supportedGenerationMethods?: string[];
        };
        const eligibility = isEligibleEcoBotLlmModel('gemini', {
          id: model,
          ...(typeof info.displayName === 'string' ? { label: info.displayName } : {}),
          ...(Array.isArray(info.supportedGenerationMethods)
            ? { supportedGenerationMethods: info.supportedGenerationMethods }
            : {}),
        });
        if (!eligibility.eligible) {
          res.status(200).json({
            ok: false,
            provider,
            model,
            message: `Model "${model}" cannot be used for EcoBot chat: ${eligibility.reason ?? 'Not a chat LLM.'}`,
          });
          return;
        }
      } else if (spec.protocol === 'anthropic') {
        const resp = await fetch(
          `https://api.anthropic.com/v1/models/${encodeURIComponent(model)}`,
          {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              'x-api-key': apiKey,
              'anthropic-version': '2023-06-01',
            },
            signal: timeoutSignal,
          },
        );
        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          throw new Error(errText || `Anthropic returned HTTP ${resp.status}`);
        }
        const eligibility = isEligibleEcoBotLlmModel('anthropic', { id: model });
        if (!eligibility.eligible) {
          res.status(200).json({
            ok: false,
            provider,
            model,
            message: `Model "${model}" is not a supported Claude chat model.`,
          });
          return;
        }
      } else if (provider === 'openrouter') {
        // Verify BOTH the API key (via /auth/key) AND that the selected model exists & supports tools.
        const [keyResp, modelsResp] = await Promise.all([
          fetch('https://openrouter.ai/api/v1/auth/key', {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              Authorization: `Bearer ${apiKey}`,
              'X-Title': 'EcoCore Design Studio',
            },
            signal: timeoutSignal,
          }),
          fetch('https://openrouter.ai/api/v1/models', {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              Authorization: `Bearer ${apiKey}`,
              'X-Title': 'EcoCore Design Studio',
            },
            signal: timeoutSignal,
          }),
        ]);

        if (!keyResp.ok) {
          const errText = await keyResp.text().catch(() => '');
          throw new Error(errText || `OpenRouter returned HTTP ${keyResp.status}`);
        }
        if (modelsResp.ok) {
          const json = (await modelsResp.json()) as {
            data?: Array<{
              id?: string;
              name?: string;
              architecture?: { modality?: string; output_modalities?: string[] };
              supported_parameters?: string[];
            }>;
          };
          const catalog = json.data ?? [];
          if (catalog.length > 0) {
            const found = catalog.find((item) => item.id === model);
            if (found === undefined) {
              res.status(200).json({
                ok: false,
                provider,
                model,
                message: `API key is valid, but model "${model}" was not found on OpenRouter. Pick an available LLM from the model selector.`,
              });
              return;
            }
            const eligibility = isEligibleEcoBotLlmModel('openrouter', {
              id: model,
              ...(typeof found.name === 'string' ? { label: found.name } : {}),
              ...(typeof found.architecture?.modality === 'string'
                ? { modality: found.architecture.modality }
                : {}),
              ...(Array.isArray(found.architecture?.output_modalities)
                ? { outputModalities: found.architecture.output_modalities }
                : {}),
              ...(Array.isArray(found.supported_parameters)
                ? { supportedParameters: found.supported_parameters }
                : {}),
            });
            if (!eligibility.eligible) {
              res.status(200).json({
                ok: false,
                provider,
                model,
                message: `API key is valid, but model "${model}" cannot be used with EcoBot: ${eligibility.reason ?? 'Not a tool-capable LLM.'}`,
              });
              return;
            }
          }
        }
      } else {
        const baseUrl = provider === 'custom' ? customBaseUrl! : spec.baseUrl!;
        const resp = await fetch(`${baseUrl}/models`, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          signal: timeoutSignal,
        });
        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          throw new Error(errText || `${spec.label} returned HTTP ${resp.status}`);
        }
        const json = (await resp.json().catch(() => ({}))) as {
          data?: Array<{ id?: string; name?: string }>;
        };
        const catalog = Array.isArray(json.data) ? json.data : [];
        if (catalog.length > 0) {
          const found = catalog.find((item) => item.id === model);
          if (found === undefined) {
            res.status(200).json({
              ok: false,
              provider,
              model,
              message: `API key is valid, but model "${model}" was not found on ${spec.label}. Pick an available LLM from the model selector.`,
            });
            return;
          }
          const eligibility = isEligibleEcoBotLlmModel(provider, {
            id: model,
            ...(typeof found.name === 'string' ? { label: found.name } : {}),
          });
          if (!eligibility.eligible) {
            res.status(200).json({
              ok: false,
              provider,
              model,
              message: `Model "${model}" is not a chat LLM: ${eligibility.reason ?? 'Unsupported model type.'}`,
            });
            return;
          }
        }
      }

      res.status(200).json({
        ok: true,
        provider,
        model,
        keySource,
        message: `Verified · ${spec.label} (${model}) ${sourceSuffix}`,
      });
    } catch (err) {
      const formatted = formatProviderError(err, provider, model);
      res.status(200).json({
        ok: false,
        provider,
        model,
        message: formatted.message,
      });
    }
  });

  let openRouterCatalogCache:
    | { readonly models: readonly { readonly id: string; readonly label: string }[]; readonly fetchedAt: number }
    | null = null;

  app.post('/api/ecobot/models', async (req: Request, res: Response) => {
    const body = req.body as {
      provider?: unknown;
      customBaseUrl?: unknown;
      forceRefresh?: unknown;
    } | null;
    const provider = resolveProviderId(body?.provider);
    const spec = PROVIDER_SPECS[provider];
    const apiKey = resolveEffectiveApiKey(req, spec);
    const forceRefresh = body?.forceRefresh === true;

    // OpenRouter's /api/v1/models endpoint is public and lists all available LLMs even without a key.
    const requiresApiKeyForCatalog = provider !== 'openrouter';
    if (apiKey === null && requiresApiKeyForCatalog) {
      res.status(200).json({
        ok: false,
        provider,
        models: [],
        error: `No API key set for ${spec.label}.`,
      });
      return;
    }

    if (
      provider === 'openrouter' &&
      !forceRefresh &&
      openRouterCatalogCache !== null &&
      Date.now() - openRouterCatalogCache.fetchedAt < 5 * 60 * 1000
    ) {
      res.status(200).json({
        ok: true,
        provider,
        models: openRouterCatalogCache.models,
      });
      return;
    }

    const customBaseUrl = provider === 'custom' ? resolveCustomBaseUrl(body?.customBaseUrl) : null;
    if (provider === 'custom' && customBaseUrl === null) {
      res.status(200).json({
        ok: false,
        provider,
        models: [],
        error: 'Custom endpoint requires a valid public HTTPS Base URL.',
      });
      return;
    }

    const timeoutSignal = AbortSignal.timeout(20_000);
    const rawEntries: RawRemoteModelMetadata[] = [];

    try {
      if (spec.protocol === 'gemini') {
        const resp = await fetch(
          'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200',
          {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              'x-goog-api-key': apiKey!,
            },
            signal: timeoutSignal,
          },
        );
        if (!resp.ok) {
          throw new Error(`Gemini returned HTTP ${resp.status}`);
        }
        const json = (await resp.json()) as {
          models?: Array<{
            name?: string;
            displayName?: string;
            supportedGenerationMethods?: string[];
          }>;
        };
        for (const item of json.models ?? []) {
          const cleanId = typeof item.name === 'string' ? item.name.replace(/^models\//, '') : '';
          if (cleanId.length === 0) continue;
          rawEntries.push({
            id: cleanId,
            label: item.displayName || cleanId,
            ...(Array.isArray(item.supportedGenerationMethods)
              ? { supportedGenerationMethods: item.supportedGenerationMethods }
              : {}),
          });
        }
      } else if (spec.protocol === 'anthropic') {
        const resp = await fetch('https://api.anthropic.com/v1/models?limit=100', {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'x-api-key': apiKey!,
            'anthropic-version': '2023-06-01',
          },
          signal: timeoutSignal,
        });
        if (!resp.ok) {
          throw new Error(`Anthropic returned HTTP ${resp.status}`);
        }
        const json = (await resp.json()) as {
          data?: Array<{ id?: string; display_name?: string }>;
        };
        for (const item of json.data ?? []) {
          if (typeof item.id !== 'string' || item.id.trim().length === 0) continue;
          rawEntries.push({
            id: item.id,
            label: item.display_name || item.id,
          });
        }
      } else {
        const baseUrl = provider === 'custom' ? customBaseUrl! : spec.baseUrl!;
        const headers: Record<string, string> = {
          Accept: 'application/json',
          ...(apiKey !== null ? { Authorization: `Bearer ${apiKey}` } : {}),
        };
        if (provider === 'openrouter') {
          headers['X-Title'] = 'EcoCore Design Studio';
        }
        const resp = await fetch(`${baseUrl}/models`, {
          method: 'GET',
          headers,
          signal: timeoutSignal,
        });
        if (!resp.ok) {
          throw new Error(`${spec.label} returned HTTP ${resp.status}`);
        }
        const json = (await resp.json()) as {
          data?: Array<{
            id?: string;
            name?: string;
            architecture?: {
              modality?: string;
              output_modalities?: string[];
            };
            supported_parameters?: string[];
          }>;
        };
        for (const item of json.data ?? []) {
          if (typeof item.id !== 'string' || item.id.trim().length === 0) continue;
          rawEntries.push({
            id: item.id,
            label: item.name || item.id,
            ...(typeof item.architecture?.modality === 'string'
              ? { modality: item.architecture.modality }
              : {}),
            ...(Array.isArray(item.architecture?.output_modalities)
              ? { outputModalities: item.architecture.output_modalities }
              : {}),
            ...(Array.isArray(item.supported_parameters)
              ? { supportedParameters: item.supported_parameters }
              : {}),
          });
        }
      }

      const filteredModels = filterEcoBotLlmModels(provider, rawEntries, 600);
      if (provider === 'openrouter' && filteredModels.length > 0) {
        openRouterCatalogCache = {
          models: filteredModels,
          fetchedAt: Date.now(),
        };
      }
      res.status(200).json({
        ok: true,
        provider,
        models: filteredModels,
      });
    } catch (err) {
      const formatted = formatProviderError(err, provider);
      res.status(200).json({
        ok: false,
        provider,
        models: [],
        error: formatted.message,
      });
    }
  });

  app.post('/api/ecobot/turn', async (req: Request, res: Response) => {
    const body = req.body as {
      provider?: unknown;
      model?: unknown;
      customBaseUrl?: unknown;
      systemInstruction?: unknown;
      history?: unknown;
      tools?: unknown;
    } | null;

    if (typeof body !== 'object' || body === null) {
      res.status(400).json({ error: 'Invalid request body.' });
      return;
    }

    const provider = resolveProviderId(body.provider);
    const spec = PROVIDER_SPECS[provider];
    const model = sanitizeModelId(body.model, spec.defaultModel);
    const systemInstruction =
      typeof body.systemInstruction === 'string' && body.systemInstruction.trim().length > 0
        ? body.systemInstruction.slice(0, 16_000)
        : undefined;
    const history = normalizeIncomingHistory(body.history);
    if (history.length === 0) {
      res.status(400).json({ error: 'Conversation history must contain at least one message.' });
      return;
    }
    const tools = normalizeIncomingTools(body.tools);
    const effectiveApiKey = resolveEffectiveApiKey(req, spec);
    const effectiveCustomBaseUrl =
      provider === 'custom' ? resolveCustomBaseUrl(body.customBaseUrl) : null;

    if (effectiveApiKey === null) {
      res.status(503).json({
        error: `No API key configured for ${spec.label}. Open Settings → EcoBot and enter your API key.`,
        code: 'MISSING_API_KEY',
      });
      return;
    }

    if (provider === 'custom' && effectiveCustomBaseUrl === null) {
      res.status(400).json({
        error:
          'Custom endpoint requires a valid public HTTPS Base URL in Settings → EcoBot (e.g. https://api.together.xyz/v1).',
        code: 'INVALID_BASE_URL',
      });
      return;
    }

    req.setTimeout(0);
    res.setTimeout(0);
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const abortController = new AbortController();
    let clientDisconnected = false;
    const handleClientDisconnect = () => {
      if (!res.writableEnded && !clientDisconnected) {
        clientDisconnected = true;
        abortController.abort();
      }
    };
    res.on('close', handleClientDisconnect);
    req.on('aborted', handleClientDisconnect);

    // Periodic NDJSON keepalive ping so proxies never silently drop long reasoning turns
    const keepaliveTimer = setInterval(() => {
      if (!clientDisconnected && !res.writableEnded) {
        writeNdjson(res, { type: 'ping' });
      }
    }, 12_000);

    try {
      if (spec.protocol === 'gemini') {
        const client = getGeminiClient(effectiveApiKey)!;
        const contents = convertHistoryToGeminiContents(history);
        const functionDeclarations = convertToolsToGeminiDeclarations(tools);

        const isTransientUnavailable = (err: unknown): boolean => {
          const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
          return (
            msg.includes('503') ||
            msg.includes('unavailable') ||
            msg.includes('high demand') ||
            msg.includes('overloaded')
          );
        };

        const raceWithTimeoutAndAbort = async <T,>(
          promise: Promise<T>,
          timeoutMs: number,
          timeoutMessage: string,
        ): Promise<T | 'aborted'> => {
          void promise.catch(() => {});
          let timer: ReturnType<typeof setTimeout> | null = null;
          let resolveAbort: (() => void) | null = null;
          const abortPromise = new Promise<'aborted'>((resolve) => {
            if (clientDisconnected || abortController.signal.aborted) {
              resolve('aborted');
              return;
            }
            resolveAbort = () => resolve('aborted');
          });
          const onAbort = () => resolveAbort?.();
          abortController.signal.addEventListener('abort', onAbort, { once: true });
          try {
            return await Promise.race([
              promise,
              abortPromise,
              new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
              }),
            ]);
          } finally {
            if (timer !== null) clearTimeout(timer);
            abortController.signal.removeEventListener('abort', onAbort);
          }
        };

        const openModelStream = async (targetModel: string) => {
          const stopWaitHeartbeat = startWaitingProgressHeartbeat(
            res,
            () => clientDisconnected,
            'Reasoning with Gemini…',
          );
          try {
            return await raceWithTimeoutAndAbort(
              client.models.generateContentStream({
                model: targetModel,
                contents,
                config: {
                  abortSignal: abortController.signal,
                  ...(systemInstruction !== undefined ? { systemInstruction } : {}),
                  ...(functionDeclarations.length > 0
                    ? { tools: [{ functionDeclarations }] }
                    : {}),
                },
              }),
              UPSTREAM_HEADER_TIMEOUT_MS,
              'Gemini timed out before starting a response. Click Retry & continue or try another model.',
            );
          } finally {
            stopWaitHeartbeat();
          }
        };

        const waitAbortable = (ms: number) =>
          new Promise<void>((resolve) => {
            if (clientDisconnected || abortController.signal.aborted) {
              resolve();
              return;
            }
            const t = setTimeout(() => {
              abortController.signal.removeEventListener('abort', onAbortWait);
              resolve();
            }, ms);
            const onAbortWait = () => {
              clearTimeout(t);
              resolve();
            };
            abortController.signal.addEventListener('abort', onAbortWait, { once: true });
          });

        let activeModel = model;
        let stream;
        try {
          stream = await openModelStream(activeModel);
        } catch (initialError) {
          if (!clientDisconnected && !abortController.signal.aborted && isTransientUnavailable(initialError)) {
            if (activeModel === 'gemini-4-hydrogen') {
              activeModel = 'gemini-3.5-flash-lite';
              stream = await openModelStream(activeModel);
            } else {
              writeNdjson(res, { type: 'thinking', text: 'Gemini is busy — retrying automatically…' });
              await waitAbortable(1_800);
              if (clientDisconnected || abortController.signal.aborted) {
                return;
              }
              stream = await openModelStream(activeModel);
            }
          } else {
            throw initialError;
          }
        }

        if (stream === 'aborted' || clientDisconnected) {
          return;
        }

        let fullText = '';
        const collectedParts: Part[] = [];
        const collectedToolCalls: IncomingToolCall[] = [];
        let callSequence = 0;

        const consumeStream = async (
          activeStream: Exclude<Awaited<ReturnType<typeof openModelStream>>, 'aborted'>,
        ) => {
          const iterator = activeStream[Symbol.asyncIterator]();
          const stepStartedAt = Date.now();
          let lastMeaningfulAt = stepStartedAt;
          let lastThinkingEmittedAt = 0;

          while (true) {
            if (clientDisconnected || abortController.signal.aborted) {
              void iterator.return?.(undefined).catch(() => {});
              break;
            }
            const now = Date.now();
            const remainingIdle = UPSTREAM_IDLE_TIMEOUT_MS - (now - lastMeaningfulAt);
            const remainingTotal = UPSTREAM_MAX_STEP_MS - (now - stepStartedAt);
            const budgetMs = Math.min(remainingIdle, remainingTotal);
            if (budgetMs <= 0) {
              void iterator.return?.(undefined).catch(() => {});
              throw new Error(
                'Gemini stream timed out without response. Click Retry & continue or try another model.',
              );
            }

            const nextStep = await raceWithTimeoutAndAbort(
              iterator.next(),
              budgetMs,
              'Gemini stream timed out without response. Click Retry & continue or try another model.',
            );
            if (nextStep === 'aborted' || clientDisconnected || abortController.signal.aborted) {
              void iterator.return?.(undefined).catch(() => {});
              break;
            }
            if (nextStep.done) break;
            const chunk = nextStep.value;

            const candidateParts = chunk.candidates?.[0]?.content?.parts;
            let chunkDelta = '';
            let sawThought = false;
            let sawToolCall = false;
            if (Array.isArray(candidateParts) && candidateParts.length > 0) {
              for (const part of candidateParts) {
                collectedParts.push(part);
                if (part.functionCall !== undefined && typeof part.functionCall.name === 'string') {
                  sawToolCall = true;
                  callSequence += 1;
                  const callId =
                    typeof part.functionCall.id === 'string' && part.functionCall.id.length > 0
                      ? part.functionCall.id
                      : `fc_${Date.now()}_${callSequence}`;
                  collectedToolCalls.push({
                    id: callId,
                    name: part.functionCall.name,
                    args:
                      typeof part.functionCall.args === 'object' && part.functionCall.args !== null
                        ? sanitizeToolCallArgs(part.functionCall.args as Record<string, unknown>)
                        : {},
                  });
                }
                const partWithThought = part as Part & { thought?: boolean };
                if (partWithThought.thought === true) {
                  sawThought = true;
                } else if (typeof part.text === 'string' && part.text.length > 0) {
                  chunkDelta += part.text;
                }
              }
            } else if (typeof chunk.text === 'string' && chunk.text.length > 0) {
              chunkDelta = chunk.text;
            }

            if (chunkDelta.length > 0) {
              lastMeaningfulAt = Date.now();
              fullText += chunkDelta;
              writeNdjson(res, { type: 'text-delta', delta: chunkDelta });
            } else if (sawToolCall) {
              lastMeaningfulAt = Date.now();
            } else if (sawThought) {
              const ts = Date.now();
              lastMeaningfulAt = ts;
              if (ts - lastThinkingEmittedAt >= THINKING_EMIT_INTERVAL_MS) {
                lastThinkingEmittedAt = ts;
                writeNdjson(res, { type: 'thinking', text: 'Reasoning…' });
              }
            }
          }
        };

        try {
          await consumeStream(stream);
        } catch (streamError) {
          if (
            !clientDisconnected &&
            activeModel === 'gemini-4-hydrogen' &&
            fullText.length === 0 &&
            collectedToolCalls.length === 0 &&
            isTransientUnavailable(streamError)
          ) {
            collectedParts.length = 0;
            activeModel = 'gemini-3.5-flash-lite';
            const fallbackStream = await openModelStream(activeModel);
            if (fallbackStream !== 'aborted' && !clientDisconnected) {
              await consumeStream(fallbackStream);
            }
          } else {
            throw streamError;
          }
        }

        if (!clientDisconnected) {
          const rawProviderContent =
            collectedParts.length > 0 ? { role: 'model', parts: collectedParts } : undefined;

          if (collectedToolCalls.length > 0) {
            writeNdjson(res, {
              type: 'tool-calls',
              calls: collectedToolCalls,
              ...(rawProviderContent !== undefined ? { rawProviderContent } : {}),
            });
          }

          writeNdjson(res, {
            type: 'done',
            fullText,
            ...(rawProviderContent !== undefined ? { rawProviderContent } : {}),
          });
        }
      } else if (spec.protocol === 'anthropic') {
        await runAnthropicTurn({
          apiKey: effectiveApiKey,
          model,
          ...(systemInstruction !== undefined ? { systemInstruction } : {}),
          history,
          tools,
          res,
          isDisconnected: () => clientDisconnected,
          signal: abortController.signal,
        });
      } else {
        const baseUrl = provider === 'custom' ? effectiveCustomBaseUrl! : spec.baseUrl!;
        await runOpenAiCompatibleTurn({
          baseUrl,
          apiKey: effectiveApiKey,
          provider,
          model,
          ...(systemInstruction !== undefined ? { systemInstruction } : {}),
          history,
          tools,
          res,
          isDisconnected: () => clientDisconnected,
          signal: abortController.signal,
        });
      }
    } catch (error) {
      if (!clientDisconnected) {
        const formatted = formatProviderError(error, provider, model);
        writeNdjson(res, {
          type: 'error',
          message: formatted.message,
          code: formatted.code,
        });
      }
    } finally {
      clearInterval(keepaliveTimer);
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  return app;
}

async function startServer() {
  const app = createEcoBotServerApp();
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        watch: null,
      },
      appType: 'spa',
    });
    // HMR is intentionally disabled in this hosted dev environment; Vite's built-in
    // /@vite/client still tries to open a WebSocket and logs unhandled rejections.
    // Serve a clean zero-WebSocket shim preserving Vite 8's exact client exports.
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function injectQuery(url) {
  return url;
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT ?? 3000);
  const httpServer = app.listen(port, '0.0.0.0', () => {
    console.log(`[EcoCore Studio] Server listening on http://localhost:${port}`);
  });
  // Allow long-running streaming agent turns; per-step timeouts & AbortSignal govern cancellation cleanly.
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 65_000;
  httpServer.keepAliveTimeout = 65_000;
}

const isMainEntry =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainEntry) {
  startServer().catch((err) => {
    console.error('[EcoCore Studio] Failed to start server:', err);
    process.exit(1);
  });
}
