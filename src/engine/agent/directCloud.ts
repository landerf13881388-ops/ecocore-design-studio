import { parseToolArgumentsJson } from './argSanitizer';
import {
  convertHistoryToStrictOpenAiMessages,
  convertToolsToOpenAiSpec,
} from './localLlm';
import {
  filterEcoBotLlmModels,
  isEligibleEcoBotLlmModel,
  type FilteredEcoBotModel,
  type RawRemoteModelMetadata,
} from './modelFilter';
import {
  getRegisteredDirectHttpTransport,
  type DirectHttpTransport,
  type NativeHttpRequestPayload,
} from './nativeHttp';
import {
  computeRetryDelayMs,
  formatExhaustedRetryMessage,
  formatRetryProviderName,
  formatRetryStatusMessage,
  isTimeoutEcoBotError,
  isTransientEcoBotError,
  resolveRetryOptions,
  sleepWithAbort,
  type EcoBotRetryOptions,
} from './retry';
import type {
  EcoBotJsonSchema,
  EcoBotModelHistoryItem,
  EcoBotModelStreamEvent,
  EcoBotModelTurnRequest,
  EcoBotProviderId,
  EcoBotToolCall,
  EcoBotToolDeclaration,
} from './types';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const ANTHROPIC_API_BASE = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2023-06-01';

const DEFAULT_CLOUD_FIRST_TOKEN_TIMEOUT_MS = 150_000;
const DEFAULT_CLOUD_STREAM_IDLE_TIMEOUT_MS = 60_000;
const DEFAULT_CLOUD_MAX_STEP_DURATION_MS = 480_000;
const DEFAULT_CLOUD_HEARTBEAT_MS = 5_000;

interface ResolvedCloudWatchdogOptions {
  readonly firstTokenTimeoutMs: number;
  readonly streamIdleTimeoutMs: number;
  readonly maxStepDurationMs: number;
  readonly progressHeartbeatMs: number;
}

class DirectCloudStreamTimeoutError extends Error {
  readonly code = 'STREAM_TIMEOUT';
  readonly midStream: boolean;

  constructor(message: string, midStream: boolean) {
    super(message);
    this.name = 'DirectCloudStreamTimeoutError';
    this.midStream = midStream;
  }
}

const OPENAI_PROVIDER_BASE_URLS: Readonly<Partial<Record<EcoBotProviderId, string>>> = {
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  deepseek: 'https://api.deepseek.com/v1',
  groq: 'https://api.groq.com/openai/v1',
};

function resolveCloudBaseUrl(
  provider: EcoBotProviderId,
  customBaseUrl?: string,
): string | null {
  const custom = (customBaseUrl ?? '').trim().replace(/\/+$/, '');
  if (provider === 'custom') {
    if (custom.length === 0) return null;
    try {
      const parsed = new URL(custom);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
      let pathname = parsed.pathname.replace(/\/+$/, '');
      if (pathname === '' || pathname === '/') pathname = '/v1';
      return `${parsed.origin}${pathname}`;
    } catch {
      return null;
    }
  }
  if (provider === 'anthropic') return ANTHROPIC_API_BASE;
  if (provider === 'gemini') return GEMINI_API_BASE;
  return OPENAI_PROVIDER_BASE_URLS[provider] ?? null;
}

function extractApiErrorMessage(rawBody: string, fallback: string): string {
  const trimmed = rawBody.trim();
  if (trimmed.length === 0) return fallback;
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof parsed.error === 'string' && parsed.error.trim().length > 0) {
      return parsed.error.trim();
    }
    if (
      typeof parsed.error === 'object' &&
      parsed.error !== null &&
      typeof parsed.error.message === 'string' &&
      parsed.error.message.trim().length > 0
    ) {
      return parsed.error.message.trim();
    }
    if (typeof parsed.message === 'string' && parsed.message.trim().length > 0) {
      return parsed.message.trim();
    }
  } catch {
    // Plain text error body.
  }
  return trimmed.slice(0, 240);
}

async function readStreamText(body: ReadableStream<Uint8Array>): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  return text;
}

function sanitizeJsonSchemaForGemini(schema: EcoBotJsonSchema): Record<string, unknown> {
  const rawType = (schema.type || 'string').toUpperCase();
  const out: Record<string, unknown> = {
    type:
      rawType === 'OBJECT' ||
      rawType === 'ARRAY' ||
      rawType === 'STRING' ||
      rawType === 'NUMBER' ||
      rawType === 'INTEGER' ||
      rawType === 'BOOLEAN'
        ? rawType
        : 'STRING',
  };
  if (typeof schema.description === 'string' && schema.description.length > 0) {
    out.description = schema.description;
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0 && out.type === 'STRING') {
    out.enum = schema.enum.map((v) => String(v));
  }
  if (schema.items !== undefined && out.type === 'ARRAY') {
    out.items = sanitizeJsonSchemaForGemini(schema.items);
  }
  if (schema.properties !== undefined && out.type === 'OBJECT') {
    const props: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema.properties)) {
      props[key] = sanitizeJsonSchemaForGemini(value);
    }
    out.properties = props;
  }
  if (Array.isArray(schema.required) && schema.required.length > 0 && out.type === 'OBJECT') {
    out.required = schema.required;
  }
  return out;
}

function sanitizeJsonSchemaForAnthropic(schema: EcoBotJsonSchema): Record<string, unknown> {
  const out: Record<string, unknown> = { type: schema.type || 'string' };
  if (typeof schema.description === 'string' && schema.description.length > 0) {
    out.description = schema.description;
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    out.enum = schema.enum;
  }
  if (schema.items !== undefined) {
    out.items = sanitizeJsonSchemaForAnthropic(schema.items);
  }
  if (schema.properties !== undefined) {
    const props: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema.properties)) {
      props[key] = sanitizeJsonSchemaForAnthropic(value);
    }
    out.properties = props;
  }
  if (Array.isArray(schema.required) && schema.required.length > 0) {
    out.required = schema.required;
  }
  return out;
}

function convertToolsToGemini(tools: readonly EcoBotToolDeclaration[]): Record<string, unknown>[] {
  return tools.map((tool) => {
    const propEntries = Object.entries(tool.parameters?.properties ?? {});
    if (propEntries.length === 0) {
      return { name: tool.name, description: tool.description };
    }
    const properties: Record<string, unknown> = {};
    for (const [key, val] of propEntries) {
      properties[key] = sanitizeJsonSchemaForGemini(val);
    }
    return {
      name: tool.name,
      description: tool.description,
      parameters: {
        type: 'OBJECT',
        properties,
        ...(Array.isArray(tool.parameters?.required) && tool.parameters.required.length > 0
          ? { required: tool.parameters.required }
          : {}),
      },
    };
  });
}

function convertHistoryToGeminiContents(
  history: readonly EcoBotModelHistoryItem[],
): Record<string, unknown>[] {
  const contents: Record<string, unknown>[] = [];
  for (const item of history) {
    if (item.role === 'user') {
      const parts: Record<string, unknown>[] = [];
      if (item.text.length > 0) parts.push({ text: item.text });
      for (const img of (item.images ?? []).slice(0, 4)) {
        if (img.base64Data.length > 0) {
          parts.push({ inlineData: { mimeType: img.mimeType, data: img.base64Data } });
        }
      }
      if (parts.length > 0) contents.push({ role: 'user', parts });
      continue;
    }

    if (item.role === 'model') {
      const expectedCalls = item.toolCalls ?? [];
      const raw = item.rawProviderContent as
        | { role?: string; parts?: Record<string, unknown>[] }
        | undefined;
      if (
        raw !== undefined &&
        Array.isArray(raw.parts) &&
        raw.parts.length > 0 &&
        (expectedCalls.length === 0 ||
          raw.parts.filter((p) => p?.functionCall !== undefined).length === expectedCalls.length)
      ) {
        contents.push({ role: 'model', parts: raw.parts });
        continue;
      }
      const parts: Record<string, unknown>[] = [];
      if (typeof item.text === 'string' && item.text.length > 0) {
        parts.push({ text: item.text });
      }
      for (const call of expectedCalls) {
        parts.push({
          functionCall: {
            name: call.name,
            args: call.args ?? {},
          },
        });
      }
      if (parts.length > 0) contents.push({ role: 'model', parts });
      continue;
    }

    if (item.role === 'tool') {
      const parts: Record<string, unknown>[] = [];
      for (const res of item.results) {
        parts.push({
          functionResponse: {
            name: res.name,
            response: res.ok
              ? {
                  ok: true,
                  summary: res.summary,
                  ...(res.data !== undefined ? { data: res.data } : {}),
                }
              : {
                  ok: false,
                  error: res.error ?? res.summary,
                },
          },
        });
        if (res.image && res.image.base64Data.length > 0) {
          parts.push({
            inlineData: {
              mimeType: res.image.mimeType,
              data: res.image.base64Data,
            },
          });
        }
      }
      if (parts.length > 0) contents.push({ role: 'user', parts });
    }
  }
  return contents;
}

function convertToolsToAnthropic(tools: readonly EcoBotToolDeclaration[]): Record<string, unknown>[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: sanitizeJsonSchemaForAnthropic(tool.parameters),
  }));
}

function convertHistoryToAnthropicMessages(
  history: readonly EcoBotModelHistoryItem[],
): Record<string, unknown>[] {
  const messages: Record<string, unknown>[] = [];
  for (const item of history) {
    if (item.role === 'user') {
      const blocks: Record<string, unknown>[] = [];
      for (const img of (item.images ?? []).slice(0, 4)) {
        if (img.base64Data.length > 0) {
          blocks.push({
            type: 'image',
            source: { type: 'base64', media_type: img.mimeType, data: img.base64Data },
          });
        }
      }
      if (item.text.length > 0) {
        blocks.push({ type: 'text', text: item.text });
      }
      if (blocks.length > 0) messages.push({ role: 'user', content: blocks });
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
      if (blocks.length > 0) messages.push({ role: 'assistant', content: blocks });
      continue;
    }

    if (item.role === 'tool') {
      const blocks = item.results.map((res) => ({
        type: 'tool_result',
        tool_use_id: res.callId,
        is_error: !res.ok,
        content: JSON.stringify(
          res.ok
            ? {
                ok: true,
                summary: res.summary,
                ...(res.data !== undefined ? { data: res.data } : {}),
              }
            : { ok: false, error: res.error ?? res.summary },
        ),
      }));
      if (blocks.length > 0) messages.push({ role: 'user', content: blocks });
    }
  }
  return messages;
}

async function openStreamWithTimeout(
  transport: DirectHttpTransport,
  payload: NativeHttpRequestPayload,
  signal: AbortSignal,
  timeoutMs: number,
  providerLabel: string,
): Promise<Awaited<ReturnType<DirectHttpTransport['stream']>>> {
  if (signal.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
  const attemptController = new AbortController();
  let timedOut = false;
  let resolveAbort: (() => void) | null = null;
  const onParentAbort = () => {
    attemptController.abort();
    resolveAbort?.();
  };
  signal.addEventListener('abort', onParentAbort, { once: true });

  const abortPromise = new Promise<never>((_, reject) => {
    resolveAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
  });
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      attemptController.abort();
      reject(
        new DirectCloudStreamTimeoutError(
          `${providerLabel} took too long to respond (timed out after ${Math.max(1, Math.round(timeoutMs / 1000))}s).`,
          false,
        ),
      );
    }, timeoutMs);
  });

  const streamPromise = transport.stream(payload, attemptController.signal);
  void streamPromise.catch(() => {});

  try {
    return await Promise.race([streamPromise, abortPromise, timeoutPromise]);
  } catch (err) {
    if (timedOut) {
      throw new DirectCloudStreamTimeoutError(
        `${providerLabel} took too long to respond (timed out after ${Math.max(1, Math.round(timeoutMs / 1000))}s).`,
        false,
      );
    }
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
    signal.removeEventListener('abort', onParentAbort);
  }
}

type SseWatchdogItem =
  | { readonly kind: 'event'; readonly event?: string; readonly data: string }
  | { readonly kind: 'heartbeat'; readonly elapsedSec: number };

async function* iterateSseJsonEvents(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  watchdog: ResolvedCloudWatchdogOptions,
  turnStartedAt: number,
  providerLabel: string,
): AsyncIterable<SseWatchdogItem> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent: string | undefined;
  let dataLines: string[] = [];
  let abortedEarly = false;
  let receivedFirstEvent = false;
  let lastMeaningfulEventAt = turnStartedAt;
  let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;

  let resolveAbort: (() => void) | null = null;
  const abortPromise = new Promise<'aborted'>((resolve) => {
    if (signal.aborted) {
      resolve('aborted');
      return;
    }
    resolveAbort = () => resolve('aborted');
  });
  const onAbort = () => {
    abortedEarly = true;
    resolveAbort?.();
    // Never await reader.cancel() — in WebView2/Chromium an active read can block cancel() forever.
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', onAbort, { once: true });

  const flushBlock = (): SseWatchdogItem | null => {
    if (dataLines.length === 0) {
      currentEvent = undefined;
      return null;
    }
    const item: SseWatchdogItem = {
      kind: 'event',
      ...(currentEvent !== undefined ? { event: currentEvent } : {}),
      data: dataLines.join('\n'),
    };
    currentEvent = undefined;
    dataLines = [];
    return item;
  };

  try {
    while (true) {
      if (signal.aborted || abortedEarly) {
        abortedEarly = true;
        void reader.cancel().catch(() => {});
        return;
      }

      const now = Date.now();
      const activeIdleBudget = receivedFirstEvent
        ? watchdog.streamIdleTimeoutMs
        : watchdog.firstTokenTimeoutMs;
      const remainingIdle = receivedFirstEvent
        ? activeIdleBudget - (now - lastMeaningfulEventAt)
        : activeIdleBudget - (now - turnStartedAt);
      const remainingTotal = watchdog.maxStepDurationMs - (now - turnStartedAt);
      const remainingBudget = Math.min(remainingIdle, remainingTotal);

      if (remainingBudget <= 0) {
        abortedEarly = true;
        void reader.cancel().catch(() => {});
        throw new DirectCloudStreamTimeoutError(
          receivedFirstEvent
            ? `${providerLabel} stream stalled mid-response (no data for ${Math.max(1, Math.round(watchdog.streamIdleTimeoutMs / 1000))}s).`
            : `${providerLabel} timed out before sending a response (${Math.max(1, Math.round(activeIdleBudget / 1000))}s).`,
          receivedFirstEvent,
        );
      }

      if (pendingRead === null) {
        pendingRead = reader.read();
        void pendingRead.catch(() => {});
      }

      const waitMs = !receivedFirstEvent && watchdog.progressHeartbeatMs > 0
        ? Math.min(remainingBudget, watchdog.progressHeartbeatMs)
        : remainingBudget;
      const isHeartbeatTick =
        !receivedFirstEvent &&
        watchdog.progressHeartbeatMs > 0 &&
        waitMs < remainingBudget;

      let timer: ReturnType<typeof setTimeout> | null = null;
      const timerPromise = new Promise<'tick' | 'timeout'>((resolve) => {
        timer = setTimeout(() => resolve(isHeartbeatTick ? 'tick' : 'timeout'), waitMs);
      });

      let raced: ReadableStreamReadResult<Uint8Array> | 'aborted' | 'tick' | 'timeout';
      try {
        raced = await Promise.race([pendingRead, abortPromise, timerPromise]);
      } finally {
        if (timer !== null) clearTimeout(timer);
      }

      if (raced === 'aborted' || signal.aborted || abortedEarly) {
        abortedEarly = true;
        void reader.cancel().catch(() => {});
        return;
      }
      if (raced === 'tick') {
        const elapsedSec = Math.max(1, Math.round((Date.now() - turnStartedAt) / 1000));
        yield { kind: 'heartbeat', elapsedSec };
        continue;
      }
      if (raced === 'timeout') {
        abortedEarly = true;
        void reader.cancel().catch(() => {});
        throw new DirectCloudStreamTimeoutError(
          receivedFirstEvent
            ? `${providerLabel} stream stalled mid-response (no data for ${Math.max(1, Math.round(watchdog.streamIdleTimeoutMs / 1000))}s).`
            : `${providerLabel} timed out before sending a response (${Math.max(1, Math.round(activeIdleBudget / 1000))}s).`,
          receivedFirstEvent,
        );
      }

      pendingRead = null;
      const { value, done } = raced;
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line === '') {
          const item = flushBlock();
          if (item !== null) {
            // Only real SSE data blocks (never `: keepalive` comments) reset the idle watchdog.
            receivedFirstEvent = true;
            lastMeaningfulEventAt = Date.now();
            yield item;
          }
          continue;
        }
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
          continue;
        }
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
    }
    if (buffer.startsWith('data:')) {
      dataLines.push(buffer.slice(5).trimStart());
    }
    const last = flushBlock();
    if (last !== null) {
      receivedFirstEvent = true;
      lastMeaningfulEventAt = Date.now();
      yield last;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    void reader.cancel().catch(() => {});
    if (!abortedEarly) {
      try {
        reader.releaseLock();
      } catch {
        // Ignore if stream already locked/cancelled during teardown
      }
    }
  }
}

async function* runGeminiDirectTurn(
  request: EcoBotModelTurnRequest,
  apiKey: string,
  transport: DirectHttpTransport,
  watchdog: ResolvedCloudWatchdogOptions,
): AsyncIterable<EcoBotModelStreamEvent> {
  const providerLabel = formatRetryProviderName('gemini');
  const turnStartedAt = Date.now();
  const model = request.model.trim();
  const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  const declarations = convertToolsToGemini(request.tools);
  const body = JSON.stringify({
    ...(request.systemInstruction && request.systemInstruction.trim().length > 0
      ? { systemInstruction: { parts: [{ text: request.systemInstruction }] } }
      : {}),
    contents: convertHistoryToGeminiContents(request.history),
    ...(declarations.length > 0 ? { tools: [{ functionDeclarations: declarations }] } : {}),
  });

  const resp = await openStreamWithTimeout(
    transport,
    {
      url,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'x-goog-api-key': apiKey,
      },
      body,
    },
    request.signal,
    watchdog.firstTokenTimeoutMs,
    providerLabel,
  );

  if (!resp.ok) {
    const errBody = await readStreamText(resp.body);
    yield {
      type: 'error',
      message: extractApiErrorMessage(errBody, `Gemini API error (${resp.status})`),
      code: String(resp.status),
    };
    return;
  }

  let callCounter = 0;
  let fullText = '';
  const rawParts: Record<string, unknown>[] = [];
  const calls: EcoBotToolCall[] = [];

  for await (const sse of iterateSseJsonEvents(
    resp.body,
    request.signal,
    watchdog,
    turnStartedAt,
    providerLabel,
  )) {
    if (request.signal.aborted) return;
    if (sse.kind === 'heartbeat') {
      yield { type: 'thinking', text: `Waiting for ${providerLabel}… (${sse.elapsedSec}s)` };
      continue;
    }
    if (sse.data === '[DONE]') break;
    let parsed: {
      error?: { message?: string; code?: number };
      candidates?: Array<{
        finishReason?: string;
        content?: { parts?: Record<string, unknown>[] };
      }>;
    };
    try {
      parsed = JSON.parse(sse.data);
    } catch {
      continue;
    }
    if (parsed.error?.message) {
      yield {
        type: 'error',
        message: parsed.error.message,
        ...(parsed.error.code !== undefined ? { code: String(parsed.error.code) } : {}),
      };
      return;
    }
    const candidate = parsed.candidates?.[0];
    if (!candidate) continue;
    const parts = candidate.content?.parts ?? [];
    for (const part of parts) {
      rawParts.push(part);
      if (part.thought === true && typeof part.text === 'string' && part.text.length > 0) {
        yield { type: 'thinking', text: part.text };
        continue;
      }
      if (typeof part.text === 'string' && part.text.length > 0) {
        fullText += part.text;
        yield { type: 'text-delta', delta: part.text };
      }
      const fc = part.functionCall as
        | { id?: string; name?: string; args?: Record<string, unknown> }
        | undefined;
      if (fc && typeof fc.name === 'string' && fc.name.length > 0) {
        callCounter += 1;
        calls.push({
          id: typeof fc.id === 'string' && fc.id.length > 0 ? fc.id : `gemini-call-${callCounter}`,
          name: fc.name,
          args: fc.args && typeof fc.args === 'object' ? fc.args : {},
        });
      }
    }
  }

  const rawProviderContent = rawParts.length > 0 ? { role: 'model', parts: rawParts } : undefined;
  if (calls.length > 0) {
    yield {
      type: 'tool-calls',
      calls,
      ...(rawProviderContent !== undefined ? { rawProviderContent } : {}),
    };
  }
  yield {
    type: 'done',
    fullText,
    ...(rawProviderContent !== undefined ? { rawProviderContent } : {}),
  };
}

async function* runAnthropicDirectTurn(
  request: EcoBotModelTurnRequest,
  apiKey: string,
  transport: DirectHttpTransport,
  watchdog: ResolvedCloudWatchdogOptions,
): AsyncIterable<EcoBotModelStreamEvent> {
  const providerLabel = formatRetryProviderName('anthropic');
  const turnStartedAt = Date.now();
  const url = `${ANTHROPIC_API_BASE}/messages`;
  const tools = convertToolsToAnthropic(request.tools);
  const body = JSON.stringify({
    model: request.model.trim(),
    max_tokens: 8192,
    stream: true,
    ...(request.systemInstruction && request.systemInstruction.trim().length > 0
      ? { system: request.systemInstruction }
      : {}),
    messages: convertHistoryToAnthropicMessages(request.history),
    ...(tools.length > 0 ? { tools } : {}),
  });

  const resp = await openStreamWithTimeout(
    transport,
    {
      url,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body,
    },
    request.signal,
    watchdog.firstTokenTimeoutMs,
    providerLabel,
  );

  if (!resp.ok) {
    const errBody = await readStreamText(resp.body);
    yield {
      type: 'error',
      message: extractApiErrorMessage(errBody, `Anthropic API error (${resp.status})`),
      code: String(resp.status),
    };
    return;
  }

  const activeToolCalls = new Map<
    number,
    { id: string; name: string; jsonBuf: string }
  >();
  const completedCalls: EcoBotToolCall[] = [];
  let fullText = '';

  for await (const sse of iterateSseJsonEvents(
    resp.body,
    request.signal,
    watchdog,
    turnStartedAt,
    providerLabel,
  )) {
    if (request.signal.aborted) return;
    if (sse.kind === 'heartbeat') {
      yield { type: 'thinking', text: `Waiting for ${providerLabel}… (${sse.elapsedSec}s)` };
      continue;
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(sse.data) as Record<string, unknown>;
    } catch {
      continue;
    }

    const type = typeof parsed.type === 'string' ? parsed.type : sse.event;
    if (type === 'error') {
      const errObj = parsed.error as { message?: string; type?: string } | undefined;
      yield {
        type: 'error',
        message: errObj?.message ?? 'Anthropic streaming error.',
        ...(errObj?.type ? { code: errObj.type } : {}),
      };
      return;
    }
    if (type === 'content_block_start') {
      const index = typeof parsed.index === 'number' ? parsed.index : -1;
      const block = parsed.content_block as
        | { type?: string; id?: string; name?: string; text?: string }
        | undefined;
      if (block?.type === 'tool_use' && index >= 0 && block.name) {
        activeToolCalls.set(index, {
          id: block.id ?? `anthropic-call-${index + 1}`,
          name: block.name,
          jsonBuf: '',
        });
      }
      continue;
    }
    if (type === 'content_block_delta') {
      const index = typeof parsed.index === 'number' ? parsed.index : -1;
      const delta = parsed.delta as
        | { type?: string; text?: string; thinking?: string; partial_json?: string }
        | undefined;
      if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
        fullText += delta.text;
        yield { type: 'text-delta', delta: delta.text };
      } else if (
        delta?.type === 'thinking_delta' &&
        typeof delta.thinking === 'string' &&
        delta.thinking.length > 0
      ) {
        yield { type: 'thinking', text: delta.thinking };
      } else if (
        delta?.type === 'input_json_delta' &&
        typeof delta.partial_json === 'string'
      ) {
        const current = activeToolCalls.get(index);
        if (current) current.jsonBuf += delta.partial_json;
      }
      continue;
    }
    if (type === 'content_block_stop') {
      const index = typeof parsed.index === 'number' ? parsed.index : -1;
      const completed = activeToolCalls.get(index);
      if (completed) {
        activeToolCalls.delete(index);
        completedCalls.push({
          id: completed.id,
          name: completed.name,
          args: parseToolArgumentsJson(completed.jsonBuf),
        });
      }
    }
  }

  for (const leftover of activeToolCalls.values()) {
    completedCalls.push({
      id: leftover.id,
      name: leftover.name,
      args: parseToolArgumentsJson(leftover.jsonBuf),
    });
  }
  if (completedCalls.length > 0) {
    yield { type: 'tool-calls', calls: completedCalls };
  }
  yield { type: 'done', fullText };
}

async function* runOpenAiDirectTurn(
  request: EcoBotModelTurnRequest,
  baseUrl: string,
  apiKey: string,
  transport: DirectHttpTransport,
  watchdog: ResolvedCloudWatchdogOptions,
): AsyncIterable<EcoBotModelStreamEvent> {
  const providerLabel = formatRetryProviderName(request.provider);
  const turnStartedAt = Date.now();
  const url = `${baseUrl}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    ...(apiKey.length > 0 ? { Authorization: `Bearer ${apiKey}` } : {}),
    ...(request.provider === 'openrouter'
      ? { 'X-Title': 'EcoCore Design Studio' }
      : {}),
  };
  const body = JSON.stringify({
    model: request.model.trim(),
    stream: true,
    messages: convertHistoryToStrictOpenAiMessages(request.history, request.systemInstruction),
    ...(request.tools.length > 0
      ? { tools: convertToolsToOpenAiSpec(request.tools) }
      : {}),
  });

  const resp = await openStreamWithTimeout(
    transport,
    { url, method: 'POST', headers, body },
    request.signal,
    watchdog.firstTokenTimeoutMs,
    providerLabel,
  );

  if (!resp.ok) {
    const errBody = await readStreamText(resp.body);
    yield {
      type: 'error',
      message: extractApiErrorMessage(errBody, `API error (${resp.status})`),
      code: String(resp.status),
    };
    return;
  }

  const toolAccum = new Map<number, { id: string; name: string; argsBuf: string }>();
  let fullText = '';

  for await (const sse of iterateSseJsonEvents(
    resp.body,
    request.signal,
    watchdog,
    turnStartedAt,
    providerLabel,
  )) {
    if (request.signal.aborted) return;
    if (sse.kind === 'heartbeat') {
      yield { type: 'thinking', text: `Waiting for ${providerLabel}… (${sse.elapsedSec}s)` };
      continue;
    }
    if (sse.data === '[DONE]') break;
    let parsed: {
      error?: { message?: string; code?: string | number };
      choices?: Array<{
        finish_reason?: string | null;
        delta?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };
    try {
      parsed = JSON.parse(sse.data);
    } catch {
      continue;
    }
    if (parsed.error?.message) {
      yield {
        type: 'error',
        message: parsed.error.message,
        ...(parsed.error.code !== undefined ? { code: String(parsed.error.code) } : {}),
      };
      return;
    }
    const choice = parsed.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta;
    if (!delta) continue;

    const reasoning = delta.reasoning_content ?? delta.reasoning;
    if (typeof reasoning === 'string' && reasoning.length > 0) {
      yield { type: 'thinking', text: reasoning };
    }
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      fullText += delta.content;
      yield { type: 'text-delta', delta: delta.content };
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const index = typeof tc.index === 'number' ? tc.index : toolAccum.size;
        const entry = toolAccum.get(index) ?? {
          id: tc.id ?? `call-${index + 1}`,
          name: '',
          argsBuf: '',
        };
        if (typeof tc.id === 'string' && tc.id.length > 0) entry.id = tc.id;
        if (typeof tc.function?.name === 'string' && tc.function.name.length > 0) {
          entry.name += tc.function.name;
        }
        if (typeof tc.function?.arguments === 'string' && tc.function.arguments.length > 0) {
          entry.argsBuf += tc.function.arguments;
        }
        toolAccum.set(index, entry);
      }
    }
  }

  const calls: EcoBotToolCall[] = [];
  for (const [, entry] of [...toolAccum.entries()].sort((a, b) => a[0] - b[0])) {
    if (!entry.name) continue;
    calls.push({
      id: entry.id,
      name: entry.name,
      args: parseToolArgumentsJson(entry.argsBuf),
    });
  }
  if (calls.length > 0) {
    yield { type: 'tool-calls', calls };
  }
  yield { type: 'done', fullText };
}

export async function* runDirectCloudEcoBotTurn(params: {
  readonly request: EcoBotModelTurnRequest;
  readonly apiKey?: string;
  readonly transport?: DirectHttpTransport;
  readonly firstTokenTimeoutMs?: number;
  readonly streamIdleTimeoutMs?: number;
  readonly maxStepDurationMs?: number;
  readonly progressHeartbeatMs?: number;
  readonly retry?: EcoBotRetryOptions;
}): AsyncIterable<EcoBotModelStreamEvent> {
  const { request } = params;
  const provider = request.provider ?? 'gemini';
  const apiKey = (params.apiKey ?? '').trim();

  if (request.signal.aborted) return;

  if (provider !== 'custom' && apiKey.length === 0) {
    yield {
      type: 'error',
      message: `API key is required for ${provider} in desktop mode. Add your key in EcoBot Settings.`,
      code: 'MISSING_API_KEY',
    };
    return;
  }

  const watchdog: ResolvedCloudWatchdogOptions = {
    firstTokenTimeoutMs: params.firstTokenTimeoutMs ?? DEFAULT_CLOUD_FIRST_TOKEN_TIMEOUT_MS,
    streamIdleTimeoutMs: params.streamIdleTimeoutMs ?? DEFAULT_CLOUD_STREAM_IDLE_TIMEOUT_MS,
    maxStepDurationMs: params.maxStepDurationMs ?? DEFAULT_CLOUD_MAX_STEP_DURATION_MS,
    progressHeartbeatMs: params.progressHeartbeatMs ?? DEFAULT_CLOUD_HEARTBEAT_MS,
  };
  const retryOptions = resolveRetryOptions(params.retry);

  let transport: DirectHttpTransport;
  try {
    transport = params.transport ?? getRegisteredDirectHttpTransport();
  } catch (err) {
    if (request.signal.aborted) return;
    yield {
      type: 'error',
      message: err instanceof Error ? err.message : 'Direct cloud transport is unavailable.',
      code: 'NETWORK_ERROR',
    };
    return;
  }

  let baseUrl: string | null = null;
  if (provider !== 'gemini' && provider !== 'anthropic') {
    baseUrl = resolveCloudBaseUrl(provider, request.customBaseUrl);
    if (baseUrl === null) {
      yield {
        type: 'error',
        message: 'A valid HTTPS endpoint URL is required for Custom OpenAI-Compatible.',
        code: 'INVALID_URL',
      };
      return;
    }
  }

  for (let attempt = 0; attempt <= retryOptions.maxRetries; attempt += 1) {
    if (request.signal.aborted) return;

    let emittedVisibleOutput = false;
    let emittedFinalStep = false;
    let attemptError: { message: string; code?: string } | null = null;

    try {
      const inner =
        provider === 'gemini'
          ? runGeminiDirectTurn(request, apiKey, transport, watchdog)
          : provider === 'anthropic'
            ? runAnthropicDirectTurn(request, apiKey, transport, watchdog)
            : runOpenAiDirectTurn(request, baseUrl!, apiKey, transport, watchdog);

      for await (const ev of inner) {
        if (request.signal.aborted) return;
        if (ev.type === 'error') {
          attemptError = {
            message: ev.message,
            ...(ev.code !== undefined ? { code: ev.code } : {}),
          };
          break;
        }
        if (ev.type === 'tool-calls' || ev.type === 'done') {
          emittedFinalStep = true;
        } else if (ev.type === 'thinking' || ev.type === 'text-delta') {
          emittedVisibleOutput = true;
        }
        yield ev;
      }
    } catch (err) {
      if (request.signal.aborted) return;
      attemptError = {
        message: err instanceof Error ? err.message : 'Direct cloud request failed.',
        code:
          err instanceof DirectCloudStreamTimeoutError ? err.code : 'NETWORK_ERROR',
      };
    }

    if (request.signal.aborted) return;
    if (attemptError === null) return;

    const canRetry =
      !emittedFinalStep &&
      attempt < retryOptions.maxRetries &&
      isTransientEcoBotError(attemptError.message, attemptError.code);

    if (!canRetry) {
      const exhausted =
        attempt > 0 && isTransientEcoBotError(attemptError.message, attemptError.code);
      yield {
        type: 'error',
        message: exhausted
          ? formatExhaustedRetryMessage({
              provider,
              attempts: attempt + 1,
              lastError: attemptError.message,
              timedOut: isTimeoutEcoBotError(attemptError.message, attemptError.code),
            })
          : attemptError.message,
        ...(attemptError.code !== undefined ? { code: attemptError.code } : {}),
      };
      return;
    }

    if (emittedVisibleOutput) {
      yield { type: 'retry-reset' };
    }
    const delayMs = computeRetryDelayMs(attempt, retryOptions);
    yield {
      type: 'thinking',
      text: formatRetryStatusMessage(provider, attempt + 1, retryOptions.maxRetries, delayMs),
    };
    const waited = await sleepWithAbort(delayMs, request.signal);
    if (!waited || request.signal.aborted) return;
  }
}

export async function fetchDirectCloudModels(params: {
  readonly provider: EcoBotProviderId;
  readonly apiKey?: string;
  readonly customBaseUrl?: string;
  readonly transport?: DirectHttpTransport;
}): Promise<{
  readonly ok: boolean;
  readonly models: readonly FilteredEcoBotModel[];
  readonly error?: string;
}> {
  const apiKey = (params.apiKey ?? '').trim();

  if (params.provider !== 'custom' && apiKey.length === 0) {
    return {
      ok: false,
      models: [],
      error: 'Enter an API key first to load models directly from the provider.',
    };
  }

  try {
    const transport = params.transport ?? getRegisteredDirectHttpTransport();
    if (params.provider === 'gemini') {
      const resp = await transport.request({
        url: `${GEMINI_API_BASE}/models?pageSize=200`,
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-goog-api-key': apiKey,
        },
        timeoutMs: 10_000,
      });
      if (!resp.ok) {
        return {
          ok: false,
          models: [],
          error: extractApiErrorMessage(resp.body, `Gemini returned status ${resp.status}`),
        };
      }
      const parsed = JSON.parse(resp.body) as {
        models?: Array<{
          name?: string;
          displayName?: string;
          supportedGenerationMethods?: string[];
        }>;
      };
      const raw: RawRemoteModelMetadata[] = (parsed.models ?? [])
        .filter((m) => typeof m.name === 'string')
        .map((m) => ({
          id: m.name!.replace(/^models\//, ''),
          ...(typeof m.displayName === 'string' ? { label: m.displayName } : {}),
          ...(Array.isArray(m.supportedGenerationMethods)
            ? { supportedGenerationMethods: m.supportedGenerationMethods }
            : {}),
        }));
      return { ok: true, models: filterEcoBotLlmModels('gemini', raw) };
    }

    if (params.provider === 'anthropic') {
      const resp = await transport.request({
        url: `${ANTHROPIC_API_BASE}/models?limit=100`,
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
        },
        timeoutMs: 10_000,
      });
      if (!resp.ok) {
        return {
          ok: false,
          models: [],
          error: extractApiErrorMessage(resp.body, `Anthropic returned status ${resp.status}`),
        };
      }
      const parsed = JSON.parse(resp.body) as {
        data?: Array<{ id?: string; display_name?: string }>;
      };
      const raw: RawRemoteModelMetadata[] = (parsed.data ?? [])
        .filter((m) => typeof m.id === 'string')
        .map((m) => ({
          id: m.id!,
          ...(typeof m.display_name === 'string' ? { label: m.display_name } : {}),
        }));
      return { ok: true, models: filterEcoBotLlmModels('anthropic', raw) };
    }

    const baseUrl = resolveCloudBaseUrl(params.provider, params.customBaseUrl);
    if (baseUrl === null) {
      return {
        ok: false,
        models: [],
        error: 'Enter a valid HTTPS Base URL for the custom provider.',
      };
    }
    const resp = await transport.request({
      url: `${baseUrl}/models`,
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...(apiKey.length > 0 ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
        timeoutMs: 10_000,
    });
    if (!resp.ok) {
      return {
        ok: false,
        models: [],
        error: extractApiErrorMessage(resp.body, `Provider returned status ${resp.status}`),
      };
    }
    const parsed = JSON.parse(resp.body) as {
      data?: Array<{
        id?: string;
        name?: string;
        architecture?: { output_modalities?: string[]; modality?: string };
        supported_parameters?: string[];
      }>;
    };
    const raw: RawRemoteModelMetadata[] = (parsed.data ?? [])
      .filter((m) => typeof m.id === 'string')
      .map((m) => ({
        id: m.id!,
        ...(typeof m.name === 'string' ? { label: m.name } : {}),
        ...(Array.isArray(m.architecture?.output_modalities)
          ? { outputModalities: m.architecture.output_modalities }
          : {}),
        ...(typeof m.architecture?.modality === 'string'
          ? { modality: m.architecture.modality }
          : {}),
        ...(Array.isArray(m.supported_parameters)
          ? { supportedParameters: m.supported_parameters }
          : {}),
      }));
    return { ok: true, models: filterEcoBotLlmModels(params.provider, raw) };
  } catch (err) {
    return {
      ok: false,
      models: [],
      error: err instanceof Error ? err.message : 'Unable to fetch models.',
    };
  }
}

export async function testDirectCloudConnection(params: {
  readonly provider: EcoBotProviderId;
  readonly model: string;
  readonly apiKey?: string;
  readonly customBaseUrl?: string;
  readonly transport?: DirectHttpTransport;
}): Promise<{ readonly ok: boolean; readonly message: string }> {
  const model = params.model.trim();
  const eligibility = isEligibleEcoBotLlmModel(params.provider, { id: model });
  if (!eligibility.eligible) {
    return {
      ok: false,
      message: eligibility.reason ?? `Model "${model}" is not supported for interactive EcoBot chat.`,
    };
  }

  const catalog = await fetchDirectCloudModels({
    provider: params.provider,
    ...(params.apiKey !== undefined ? { apiKey: params.apiKey } : {}),
    ...(params.customBaseUrl !== undefined ? { customBaseUrl: params.customBaseUrl } : {}),
    ...(params.transport !== undefined ? { transport: params.transport } : {}),
  });
  if (!catalog.ok) {
    return { ok: false, message: catalog.error ?? 'Connection check failed.' };
  }
  const hasModel =
    catalog.models.length === 0 || catalog.models.some((item) => item.id === model);
  return {
    ok: true,
    message: hasModel
      ? `Connected directly to ${params.provider} (${model}).`
      : `API key verified directly with ${params.provider} (${catalog.models.length} models loaded).`,
  };
}
