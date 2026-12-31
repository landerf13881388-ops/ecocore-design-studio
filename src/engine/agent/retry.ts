import type { EcoBotProviderId } from './types';

export interface EcoBotRetryOptions {
  /** Number of automatic retry attempts after the initial failed attempt. */
  readonly maxRetries?: number;
  /** Initial backoff delay in milliseconds before the first retry. */
  readonly baseDelayMs?: number;
  /** Upper bound for exponential backoff delay in milliseconds. */
  readonly maxDelayMs?: number;
}

export const DEFAULT_ECOBOT_RETRY_OPTIONS: Required<EcoBotRetryOptions> = {
  maxRetries: 4,
  baseDelayMs: 2_500,
  maxDelayMs: 20_000,
};

const NON_RETRYABLE_CODES = new Set([
  'MISSING_API_KEY',
  'INVALID_URL',
  'INVALID_BASE_URL',
  '400',
  '401',
  '403',
  '404',
  '405',
  '413',
  '422',
]);

const RETRYABLE_CODES = new Set([
  '408',
  '425',
  '429',
  '500',
  '502',
  '503',
  '504',
  '520',
  '521',
  '522',
  '523',
  '524',
  'NETWORK_ERROR',
  'STREAM_TIMEOUT',
  'TIMEOUT',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EPIPE',
]);

const NON_RETRYABLE_MESSAGE_PATTERN =
  /invalid api key|incorrect api key|unauthorized|forbidden|authentication failed|billing|insufficient[_ ]quota|credit balance|model not found|does not exist|context length exceeded|maximum context length/i;

const TRANSIENT_MESSAGE_PATTERN =
  /failed to fetch|network(?: error| request failed)?|fetch failed|load failed|connection (?:reset|refused|closed|aborted|lost|interrupted|timed out)|stream (?:interrupted|stalled|ended unexpectedly|ended before|closed|aborted)|socket hang up|broken pipe|econnreset|etimedout|enotfound|eai_again|econnrefused|epipe|err_internet_disconnected|err_network|err_connection|dns|timed? ?out|temporarily unavailable|overloaded|bad gateway|gateway timeout|service unavailable|rate limit|too many requests|internal server error|body stream|terminated/i;

export function resolveRetryOptions(overrides?: EcoBotRetryOptions): Required<EcoBotRetryOptions> {
  const maxRetries = Math.max(
    0,
    Math.min(8, Math.floor(overrides?.maxRetries ?? DEFAULT_ECOBOT_RETRY_OPTIONS.maxRetries)),
  );
  const baseDelayMs = Math.max(0, overrides?.baseDelayMs ?? DEFAULT_ECOBOT_RETRY_OPTIONS.baseDelayMs);
  const maxDelayMs = Math.max(
    baseDelayMs,
    overrides?.maxDelayMs ?? DEFAULT_ECOBOT_RETRY_OPTIONS.maxDelayMs,
  );
  return { maxRetries, baseDelayMs, maxDelayMs };
}

export function computeRetryDelayMs(
  retryIndex: number,
  options: Required<EcoBotRetryOptions>,
): number {
  const exp = options.baseDelayMs * Math.pow(2, Math.max(0, retryIndex));
  return Math.min(options.maxDelayMs, Math.round(exp));
}

export function isTransientEcoBotError(message: string, code?: string): boolean {
  const normalizedCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (normalizedCode.length > 0) {
    if (NON_RETRYABLE_CODES.has(normalizedCode)) return false;
    if (RETRYABLE_CODES.has(normalizedCode)) return true;
  }
  const cleanMsg = message.trim();
  if (cleanMsg.length === 0) return false;
  if (NON_RETRYABLE_MESSAGE_PATTERN.test(cleanMsg)) return false;
  return TRANSIENT_MESSAGE_PATTERN.test(cleanMsg);
}

export function isTimeoutEcoBotError(message: string, code?: string): boolean {
  const normalizedCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (normalizedCode === 'STREAM_TIMEOUT' || normalizedCode === 'TIMEOUT' || normalizedCode === 'ETIMEDOUT') {
    return true;
  }
  return /stalled|timed? ?out/i.test(message);
}

export function formatRetryProviderName(provider?: EcoBotProviderId | string): string {
  switch (provider) {
    case 'gemini':
      return 'Gemini';
    case 'openai':
      return 'OpenAI';
    case 'anthropic':
      return 'Anthropic';
    case 'openrouter':
      return 'OpenRouter';
    case 'deepseek':
      return 'DeepSeek';
    case 'groq':
      return 'Groq';
    case 'lmstudio':
      return 'LM Studio';
    case 'ollama':
      return 'Ollama';
    default:
      return 'API';
  }
}

export function formatRetryStatusMessage(
  provider: EcoBotProviderId | string | undefined,
  retryNumber: number,
  maxRetries: number,
  delayMs: number,
): string {
  const label = formatRetryProviderName(provider);
  const seconds = Math.max(1, Math.ceil(delayMs / 1000));
  return delayMs >= 1000
    ? `Reconnecting to ${label} (${retryNumber}/${maxRetries}) in ${seconds}s…`
    : `Reconnecting to ${label} (${retryNumber}/${maxRetries})…`;
}

export function formatExhaustedRetryMessage(params: {
  readonly provider?: EcoBotProviderId | string;
  readonly attempts: number;
  readonly lastError: string;
  readonly timedOut: boolean;
}): string {
  const label = formatRetryProviderName(params.provider);
  const reason = params.timedOut
    ? `Connection to ${label} stalled/timed out`
    : `Lost connection to ${label}`;
  const detail = params.lastError.trim();
  const detailSuffix = detail.length > 0 ? ` (${detail.slice(0, 180)})` : '';
  return `${reason} after ${params.attempts} attempts${detailSuffix}. Check your internet/VPN or try again — all completed edits were saved.`;
}

/**
 * Sleeps for `ms` milliseconds while aborting immediately if `signal` fires.
 * Returns `true` if the full delay elapsed, or `false` if aborted.
 */
export function sleepWithAbort(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);

  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
