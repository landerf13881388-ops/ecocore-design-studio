import { parseToolArgumentsJson } from './argSanitizer';
import type {
  EcoBotJsonSchema,
  EcoBotModelHistoryItem,
  EcoBotModelStreamEvent,
  EcoBotModelTurnRequest,
  EcoBotProviderId,
  EcoBotToolCall,
  EcoBotToolDeclaration,
} from './types';

export const DEFAULT_LMSTUDIO_BASE_URL = 'http://localhost:1234/v1';
export const DEFAULT_OLLAMA_BASE_URL = 'http://localhost:11434/v1';

const NON_CHAT_LOCAL_MODEL_PATTERN =
  /(^|[/:_-])(embed|embedding|text-embedding|bge-|e5-|nomic-embed|mxbai-embed|all-minilm|rerank|whisper|tts|kokoro|bark|stable-diffusion|flux|sdxl)([/:_.-]|$)/i;

/** Returns true for loopback hosts running on the user's own machine. */
export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.localhost')
  );
}

/**
 * Resolves and normalizes a local OpenAI-compatible base URL (LM Studio, Ollama,
 * llama.cpp, vLLM, LocalAI, etc.). Automatically appends `/v1` when the user
 * enters a bare host like `http://localhost:1234` or `http://localhost:11434`.
 */
export function resolveLocalBaseUrl(
  provider: EcoBotProviderId,
  customBaseUrl?: string,
): string | null {
  const raw =
    typeof customBaseUrl === 'string' && customBaseUrl.trim().length > 0
      ? customBaseUrl.trim()
      : provider === 'lmstudio'
        ? DEFAULT_LMSTUDIO_BASE_URL
        : provider === 'ollama'
          ? DEFAULT_OLLAMA_BASE_URL
          : '';
  if (raw.length === 0) return null;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (pathname === '' || pathname === '/') {
    pathname = '/v1';
  }
  return `${parsed.origin}${pathname}`;
}

/**
 * Returns true when requests should go directly from the user's browser to their
 * local LLM server (no API key required, works even when the Studio UI is hosted
 * remotely because the browser talks directly to the user's own `localhost`).
 */
export function isDirectLocalProvider(
  provider: EcoBotProviderId,
  customBaseUrl?: string,
): boolean {
  if (provider === 'lmstudio' || provider === 'ollama') return true;
  if (provider === 'custom' && typeof customBaseUrl === 'string' && customBaseUrl.trim().length > 0) {
    try {
      const parsed = new URL(customBaseUrl.trim());
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && isLoopbackHostname(parsed.hostname)) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export function buildLocalConnectionErrorHint(
  provider: EcoBotProviderId,
  baseUrl: string,
  rawError?: string,
): string {
  const detail = rawError ? ` (${rawError.slice(0, 120)})` : '';
  if (provider === 'lmstudio') {
    return `Could not reach LM Studio at ${baseUrl}. Start the Local Server in LM Studio and enable CORS in Developer → Server Settings${detail}.`;
  }
  if (provider === 'ollama') {
    return `Could not reach Ollama at ${baseUrl}. Make sure Ollama is running with CORS enabled (OLLAMA_ORIGINS=*)${detail}.`;
  }
  return `Could not reach local server at ${baseUrl}. Verify the server is running and allows browser CORS requests${detail}.`;
}

function trimSchemaDescription(text: string | undefined, maxLen: number): string | undefined {
  if (typeof text !== 'string') return undefined;
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length === 0) return undefined;
  if (clean.length <= maxLen) return clean;
  const firstSentenceEnd = clean.search(/[.!?]\s/);
  if (firstSentenceEnd > 12 && firstSentenceEnd <= maxLen) {
    return clean.slice(0, firstSentenceEnd + 1);
  }
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function sanitizeOpenAiSchema(
  prop: EcoBotJsonSchema,
  options: { readonly compact?: boolean; readonly depth?: number } = {},
): Record<string, unknown> {
  const compact = options.compact === true;
  const depth = options.depth ?? 0;
  const out: Record<string, unknown> = { type: prop.type || 'string' };
  if (!compact && typeof prop.description === 'string' && prop.description.length > 0) {
    out.description = prop.description;
  }
  if (Array.isArray(prop.enum)) out.enum = prop.enum;
  if (prop.items !== undefined) {
    out.items = sanitizeOpenAiSchema(prop.items, { compact, depth: depth + 1 });
  }
  if (prop.properties !== undefined) {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(prop.properties)) {
      props[k] = sanitizeOpenAiSchema(v, { compact, depth: depth + 1 });
    }
    out.properties = props;
  }
  if (Array.isArray(prop.required) && prop.required.length > 0) {
    out.required = prop.required;
  }
  return out;
}

export function convertToolsToOpenAiSpec(
  tools: readonly EcoBotToolDeclaration[],
  options: { readonly compact?: boolean } = {},
) {
  const compact = options.compact === true;
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: compact
        ? (trimSchemaDescription(tool.description, 72) ?? tool.name)
        : tool.description,
      parameters: sanitizeOpenAiSchema(tool.parameters, { compact, depth: 0 }),
    },
  }));
}

/**
 * Produces a concise system prompt tailored for local LLMs (LM Studio / Ollama / llama.cpp)
 * so prompt prefill stays fast and fits comfortably inside 4K–8K local context windows.
 */
export function buildCompactLocalSystemPrompt(original?: string): string {
  if (typeof original === 'string' && original.trim().length > 0 && original.length <= 1600) {
    return original;
  }
  const buildNow = typeof original === 'string' && original.includes('[EXECUTION_MODE: BUILD_NOW]');
  const clarityLine = buildNow
    ? '[EXECUTION_MODE: BUILD_NOW] Do NOT ask clarifying questions — pick clean defaults and immediately call tools to build.'
    : 'Clarify naturally (max 2 brief questions) ONLY on vague first-turn briefs; immediately build concrete tasks (e.g. calculator, timer, edits).';

  return [
    'You are EcoBot, the AI design & interaction agent inside EcoCore Design Studio (Design, EcoMotion, EcoFlow, Present).',
    'Reply naturally in the user’s language (Persian if Persian, English if English). Keep answers concise with Markdown.',
    clarityLine,
    'Workflow: 1) Call `get_workspace_summary` / `inspect_node_tree` before editing existing layers. 2) Completed edits commit per step; use `undo_last_action` to undo mistakes.',
    'Design: Use Auto Layout (`layoutMode: "vertical"|"horizontal"`), centered text inside buttons/dials, and clear contrast.',
    'EcoFlow (CRITICAL): NEVER leave nodes unwired! Connect triggers to actions with `connect_ecoflow_ports`, tidy with `arrange_ecoflow_graph`, and verify clicks with `simulate_ecoflow_interaction` (`handled: true`). For calculators, use a string variable with `variable` ops (`append`, `evaluate`, `clear`, `backspace`) wired to `set-text`.',
  ].join('\n');
}

/**
 * Converts EcoBot history into strictly string-safe OpenAI Chat Completions messages.
 * Always emits `content: ""` (never `null`) on assistant tool-call messages so strict
 * OpenAI-compatible servers (OpenRouter, DeepSeek, Groq, LM Studio, Ollama, llama.cpp)
 * never reject requests with `messages[N].content must be a string`.
 */
export function convertHistoryToStrictOpenAiMessages(
  history: readonly EcoBotModelHistoryItem[],
  systemInstruction?: string,
  options: { readonly stripImages?: boolean } = {},
): Record<string, unknown>[] {
  const messages: Record<string, unknown>[] = [];
  if (typeof systemInstruction === 'string' && systemInstruction.trim().length > 0) {
    messages.push({ role: 'system', content: systemInstruction });
  }

  const stripImages = options.stripImages === true;

  for (const item of history) {
    if (item.role === 'user') {
      const images = !stripImages && Array.isArray(item.images) ? item.images.slice(0, 4) : [];
      if (images.length === 0) {
        const hadStrippedImages = stripImages && Array.isArray(item.images) && item.images.length > 0;
        const baseText = typeof item.text === 'string' ? item.text : '';
        messages.push({
          role: 'user',
          content: hadStrippedImages
            ? `${baseText}${baseText.length > 0 ? '\n' : ''}[Visual snapshot omitted because this model expects text-only content]`
            : baseText,
        });
      } else {
        const content: Record<string, unknown>[] = [];
        if (item.text.length > 0) {
          content.push({ type: 'text', text: item.text });
        }
        for (const img of images) {
          if (typeof img.base64Data === 'string' && img.base64Data.length > 0) {
            content.push({
              type: 'image_url',
              image_url: { url: `data:${img.mimeType};base64,${img.base64Data}` },
            });
          }
        }
        messages.push({
          role: 'user',
          content: content.length > 0 ? content : item.text,
        });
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

export async function fetchLocalLlmModels(
  provider: EcoBotProviderId,
  customBaseUrl?: string,
  apiKey?: string,
): Promise<{
  readonly ok: boolean;
  readonly models: readonly { readonly id: string; readonly label: string }[];
  readonly error?: string;
}> {
  const baseUrl = resolveLocalBaseUrl(provider, customBaseUrl);
  if (baseUrl === null) {
    return {
      ok: false,
      models: [],
      error: 'Enter a valid local server URL (e.g. http://localhost:1234/v1).',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (apiKey && apiKey.trim().length > 0) {
      headers.Authorization = `Bearer ${apiKey.trim()}`;
    }
    const resp = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) {
      return {
        ok: false,
        models: [],
        error: `Local server returned HTTP ${resp.status} at ${baseUrl}/models.`,
      };
    }
    const payload = (await resp.json()) as { data?: Array<{ id?: string; name?: string }> };
    const seen = new Set<string>();
    const models: { id: string; label: string }[] = [];
    for (const item of payload.data ?? []) {
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      if (id.length === 0 || seen.has(id)) continue;
      if (NON_CHAT_LOCAL_MODEL_PATTERN.test(id)) continue;
      seen.add(id);
      models.push({
        id,
        label: typeof item.name === 'string' && item.name.trim().length > 0 ? item.name.trim() : id,
      });
    }
    return { ok: true, models };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      models: [],
      error: buildLocalConnectionErrorHint(
        provider,
        baseUrl,
        err instanceof Error ? err.message : undefined,
      ),
    };
  }
}

export async function testLocalLlmConnection(
  provider: EcoBotProviderId,
  customBaseUrl: string | undefined,
  model: string,
  apiKey?: string,
): Promise<{ readonly ok: boolean; readonly message: string; readonly firstModel?: string }> {
  const baseUrl = resolveLocalBaseUrl(provider, customBaseUrl);
  if (baseUrl === null) {
    return {
      ok: false,
      message: 'Enter a valid local server URL (e.g. http://localhost:1234/v1).',
    };
  }
  const res = await fetchLocalLlmModels(provider, baseUrl, apiKey);
  if (!res.ok) {
    return { ok: false, message: res.error ?? buildLocalConnectionErrorHint(provider, baseUrl) };
  }
  if (res.models.length === 0) {
    return {
      ok: true,
      message: `Connected to ${baseUrl}, but no chat model is loaded yet. Load a model in ${provider === 'lmstudio' ? 'LM Studio' : 'your local server'}.`,
    };
  }
  const hasMatch = res.models.some((m) => m.id === model);
  const firstModel = res.models[0]!.id;
  return {
    ok: true,
    firstModel,
    message: hasMatch
      ? `Connected to ${baseUrl} · ${model} ready (${res.models.length} local model${res.models.length === 1 ? '' : 's'}).`
      : `Connected to ${baseUrl} (${res.models.length} model${res.models.length === 1 ? '' : 's'} found, e.g. ${firstModel}).`,
  };
}

/**
 * Streams a chat completion directly from the user's browser to a local OpenAI-compatible
 * server (LM Studio, Ollama, llama.cpp, vLLM) without requiring an API key.
 */
export async function* runDirectLocalOpenAiTurn(params: {
  readonly request: EcoBotModelTurnRequest;
  readonly apiKey?: string;
  /** Max wait while local model prefills prompt before the first token arrives (default 5 min). */
  readonly firstTokenTimeoutMs?: number;
  /** Max idle gap between tokens once generation has started (default 90s). */
  readonly streamIdleTimeoutMs: number;
  readonly maxStepDurationMs: number;
  /** Interval for emitting live local prompt-processing elapsed progress (default 3500ms). */
  readonly progressHeartbeatMs?: number;
}): AsyncIterable<EcoBotModelStreamEvent> {
  const {
    request,
    apiKey,
    streamIdleTimeoutMs,
    maxStepDurationMs,
    progressHeartbeatMs = 3_500,
  } = params;
  const firstTokenTimeoutMs = params.firstTokenTimeoutMs ?? Math.max(300_000, streamIdleTimeoutMs);
  if (request.signal.aborted) return;

  const provider = request.provider ?? 'lmstudio';
  const baseUrl = resolveLocalBaseUrl(provider, request.customBaseUrl);
  if (baseUrl === null) {
    yield {
      type: 'error',
      message: 'Invalid local server URL. Example: http://localhost:1234/v1',
      code: 'INVALID_BASE_URL',
    };
    return;
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
    ...(apiKey && apiKey.trim().length > 0 ? { Authorization: `Bearer ${apiKey.trim()}` } : {}),
  };

  // Compact system prompt + concise tool schemas cut local prompt prefill tokens by ~65%
  // while keeping 100% of tool names, parameter types, enums, and required fields intact.
  const openAiTools = convertToolsToOpenAiSpec(request.tools, { compact: true });
  const localSystemPrompt = buildCompactLocalSystemPrompt(request.systemInstruction);

  const openFetch = async (stripImages: boolean, includeTools: boolean) => {
    const fetchController = new AbortController();
    let timedOut = false;
    const onAbort = () => fetchController.abort();
    request.signal.addEventListener('abort', onAbort, { once: true });
    const headerTimer = setTimeout(() => {
      timedOut = true;
      fetchController.abort();
    }, firstTokenTimeoutMs);

    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: request.model,
          stream: true,
          messages: convertHistoryToStrictOpenAiMessages(request.history, localSystemPrompt, {
            stripImages,
          }),
          ...(includeTools && openAiTools.length > 0 ? { tools: openAiTools } : {}),
        }),
        signal: fetchController.signal,
      });
      clearTimeout(headerTimer);
      return { response, fetchController, cleanup: () => request.signal.removeEventListener('abort', onAbort) };
    } catch (err) {
      clearTimeout(headerTimer);
      request.signal.removeEventListener('abort', onAbort);
      if (request.signal.aborted) {
        return { aborted: true as const };
      }
      if (timedOut) {
        throw new Error(
          `Local model at ${baseUrl} took longer than ${Math.round(firstTokenTimeoutMs / 1000)}s to process the prompt. Try a smaller/faster model or increase context length in LM Studio.`,
        );
      }
      throw new Error(
        buildLocalConnectionErrorHint(
          provider,
          baseUrl,
          err instanceof Error ? err.message : undefined,
        ),
      );
    }
  };

  let attempt;
  try {
    attempt = await openFetch(false, true);
    if ('aborted' in attempt) return;
    if (!attempt.response.ok) {
      const errText = await attempt.response.text().catch(() => '');
      attempt.cleanup();
      const lower = errText.toLowerCase();
      // Auto-retry seamlessly if local model rejects array image content or tools
      if (
        (lower.includes('content must be a string') ||
          lower.includes('expected string') ||
          lower.includes('image_url') ||
          lower.includes('vision')) &&
        request.history.some((h) => h.role === 'user' && (h.images?.length ?? 0) > 0)
      ) {
        attempt = await openFetch(true, true);
        if ('aborted' in attempt) return;
      } else if (lower.includes('does not support tools') || lower.includes('tools is not supported')) {
        attempt = await openFetch(true, false);
        if ('aborted' in attempt) return;
      } else {
        yield {
          type: 'error',
          message: errText.trim().slice(0, 260) || `Local server returned HTTP ${attempt.response.status}.`,
          code: String(attempt.response.status),
        };
        return;
      }
    }
  } catch (err) {
    yield {
      type: 'error',
      message: err instanceof Error ? err.message : buildLocalConnectionErrorHint(provider, baseUrl),
      code: 'LOCAL_CONNECTION_ERROR',
    };
    return;
  }

  const { response, fetchController, cleanup } = attempt;
  if (!response.ok || response.body === null) {
    cleanup();
    const errText = await response.text().catch(() => '');
    yield {
      type: 'error',
      message: errText.trim().slice(0, 260) || `Local server returned HTTP ${response.status}.`,
      code: String(response.status),
    };
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';
  let fullText = '';
  let streamFinished = false;
  let abortedEarly = false;
  const turnStartedAt = Date.now();
  let lastMeaningfulAt = turnStartedAt;
  let lastThinkingAt = 0;
  let receivedFirstToken = false;
  let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  const pendingCalls = new Map<number, { id: string; name: string; argsText: string }>();

  let resolveAbort: (() => void) | null = null;
  const abortPromise = new Promise<'aborted'>((resolve) => {
    if (request.signal.aborted) {
      resolve('aborted');
      return;
    }
    resolveAbort = () => resolve('aborted');
  });
  const onStreamAbort = () => {
    abortedEarly = true;
    resolveAbort?.();
    fetchController.abort();
    void reader.cancel().catch(() => {});
  };
  request.signal.addEventListener('abort', onStreamAbort, { once: true });

  // Inform the UI immediately that the local server accepted the request and is processing the prompt.
  yield { type: 'thinking', text: 'Processing prompt locally…' };

  try {
    while (!streamFinished) {
      if (request.signal.aborted || abortedEarly) {
        abortedEarly = true;
        void reader.cancel().catch(() => {});
        return;
      }

      const now = Date.now();
      const activeIdleBudget = receivedFirstToken ? streamIdleTimeoutMs : firstTokenTimeoutMs;
      const remainingIdle = activeIdleBudget - (now - lastMeaningfulAt);
      const remainingTotal = maxStepDurationMs - (now - turnStartedAt);
      const remainingBudget = Math.min(remainingIdle, remainingTotal);
      if (remainingBudget <= 0) {
        abortedEarly = true;
        fetchController.abort();
        void reader.cancel().catch(() => {});
        yield {
          type: 'error',
          message: receivedFirstToken
            ? 'Local model stream stalled mid-response. Click Retry & continue.'
            : `Local model timed out after ${Math.round(activeIdleBudget / 1000)}s while processing the prompt. Try a smaller model or check LM Studio server logs.`,
          code: 'STREAM_TIMEOUT',
        };
        return;
      }

      // Hold a single reader.read() across progress ticks so no reads are ever duplicated or leaked.
      if (pendingRead === null) {
        pendingRead = reader.read();
        void pendingRead.catch(() => {});
      }

      const tickWaitMs = !receivedFirstToken
        ? Math.min(remainingBudget, Math.max(50, progressHeartbeatMs))
        : remainingBudget;
      const isHeartbeatTick = !receivedFirstToken && tickWaitMs < remainingBudget;

      let timer: ReturnType<typeof setTimeout> | null = null;
      const timerPromise = new Promise<'tick' | 'timeout'>((resolve) => {
        timer = setTimeout(() => resolve(isHeartbeatTick ? 'tick' : 'timeout'), tickWaitMs);
      });

      let raced: ReadableStreamReadResult<Uint8Array> | 'aborted' | 'tick' | 'timeout';
      try {
        raced = await Promise.race([pendingRead, abortPromise, timerPromise]);
      } finally {
        if (timer !== null) clearTimeout(timer);
      }

      if (raced === 'aborted' || request.signal.aborted || abortedEarly) {
        abortedEarly = true;
        fetchController.abort();
        void reader.cancel().catch(() => {});
        return;
      }
      if (raced === 'tick') {
        const elapsedSec = Math.max(1, Math.round((Date.now() - turnStartedAt) / 1000));
        yield { type: 'thinking', text: `Processing prompt locally (${elapsedSec}s)…` };
        continue;
      }
      if (raced === 'timeout') {
        abortedEarly = true;
        fetchController.abort();
        void reader.cancel().catch(() => {});
        yield {
          type: 'error',
          message: receivedFirstToken
            ? 'Local model stream stalled mid-response. Click Retry & continue.'
            : `Local model timed out after ${Math.round(activeIdleBudget / 1000)}s while processing the prompt. Try a smaller model or check LM Studio server logs.`,
          code: 'STREAM_TIMEOUT',
        };
        return;
      }

      // pendingRead resolved — clear it so the next loop iteration pulls the next chunk.
      pendingRead = null;
      const { done, value } = raced;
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
          if (dataStr.length > 0) {
            let chunk: {
              error?: { message?: string } | string;
              choices?: Array<{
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
              chunk = JSON.parse(dataStr);
            } catch {
              // Ignore SSE comments
            }
            if (chunk !== null) {
              if (chunk.error !== undefined) {
                const msg =
                  typeof chunk.error === 'string'
                    ? chunk.error
                    : chunk.error?.message ?? 'Local model returned a stream error.';
                yield { type: 'error', message: msg };
                return;
              }
              const delta = chunk.choices?.[0]?.delta;
              if (typeof delta?.content === 'string' && delta.content.length > 0) {
                receivedFirstToken = true;
                lastMeaningfulAt = Date.now();
                fullText += delta.content;
                yield { type: 'text-delta', delta: delta.content };
              }
              const reasoningChunk =
                typeof delta?.reasoning_content === 'string' && delta.reasoning_content.length > 0
                  ? delta.reasoning_content
                  : typeof delta?.reasoning === 'string' && delta.reasoning.length > 0
                    ? delta.reasoning
                    : '';
              if (reasoningChunk.length > 0) {
                receivedFirstToken = true;
                const ts = Date.now();
                lastMeaningfulAt = ts;
                if (ts - lastThinkingAt >= 2_000) {
                  lastThinkingAt = ts;
                  yield { type: 'thinking', text: 'Reasoning…' };
                }
              }
              if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0) {
                receivedFirstToken = true;
                lastMeaningfulAt = Date.now();
                for (const tc of delta.tool_calls) {
                  const idx = typeof tc.index === 'number' ? tc.index : 0;
                  const existing = pendingCalls.get(idx) ?? {
                    id: `local_call_${Date.now()}_${idx}`,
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
        }
        nl = sseBuffer.indexOf('\n');
      }
    }
    if (streamFinished) {
      void reader.cancel().catch(() => {});
    }
  } finally {
    cleanup();
    request.signal.removeEventListener('abort', onStreamAbort);
    if (!abortedEarly) {
      try {
        reader.releaseLock();
      } catch {
        // Ignore
      }
    }
  }

  if (request.signal.aborted || abortedEarly) return;

  const calls: EcoBotToolCall[] = [];
  for (const [, entry] of [...pendingCalls.entries()].sort((a, b) => a[0] - b[0])) {
    if (!entry.name) continue;
    const parsedArgs = parseToolArgumentsJson(entry.argsText);
    calls.push({ id: entry.id, name: entry.name, args: parsedArgs });
  }

  if (calls.length > 0) {
    yield { type: 'tool-calls', calls };
  }
  yield { type: 'done', fullText };
}
