import type { EcoBotModelHistoryItem, EcoBotToolCall, EcoBotToolResult } from './types';

export interface SanitizeHistoryOptions {
  /** Maximum number of history entries to retain before trimming on a valid turn boundary. */
  readonly maxItems?: number;
}

function hasToolCalls(item: EcoBotModelHistoryItem): boolean {
  if (item.role !== 'model') return false;
  if (Array.isArray(item.toolCalls) && item.toolCalls.length > 0) return true;
  const raw = item.rawProviderContent as { parts?: readonly { functionCall?: unknown }[] } | undefined;
  if (raw !== undefined && Array.isArray(raw.parts)) {
    return raw.parts.some((p) => p !== null && typeof p === 'object' && p.functionCall !== undefined);
  }
  return false;
}

function stripFunctionCallsFromRaw(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object') return undefined;
  const obj = raw as { role?: string; parts?: readonly Record<string, unknown>[] };
  if (!Array.isArray(obj.parts)) return undefined;
  const kept = obj.parts.filter((p) => p !== null && typeof p === 'object' && p.functionCall === undefined);
  if (kept.length === 0) return undefined;
  return { role: 'model', parts: kept };
}

function isNonEmptyUser(item: Extract<EcoBotModelHistoryItem, { role: 'user' }>): boolean {
  const hasText = typeof item.text === 'string' && item.text.trim().length > 0;
  const hasImages = Array.isArray(item.images) && item.images.length > 0;
  return hasText || hasImages;
}

/**
 * Normalizes and repairs conversation history before sending it to any AI provider
 * (Gemini, OpenAI-compatible, or Anthropic).
 *
 * Guarantees:
 * 1. Never starts with an orphaned `model` or `tool` entry (always starts on a `user` turn).
 * 2. Every `model` turn with `toolCalls` is immediately followed by a matching `tool` turn.
 * 3. Every `tool` turn is immediately preceded by a `model` turn with `toolCalls`.
 * 4. No two consecutive `user` turns or two consecutive `model` turns occur:
 *    - Consecutive plain `user` turns are merged cleanly.
 *    - A `tool` turn followed directly by a `user` turn (e.g. visual snapshot or recovery retry)
 *      receives a brief `model` acknowledgement bridge so strict alternating protocols
 *      (Gemini & Anthropic) never reject the sequence.
 * 5. Long multi-step histories are trimmed cleanly on valid turn boundaries (never slicing
 *    between a `model` tool-call turn and its `tool` response, and always preserving the
 *    initial `user` turn if a single turn exceeds `maxItems`).
 */
export function sanitizeModelHistory(
  rawHistory: readonly EcoBotModelHistoryItem[],
  options: SanitizeHistoryOptions = {},
): EcoBotModelHistoryItem[] {
  const maxItems = Math.max(12, Math.round(options.maxItems ?? 160));

  // Pass 1: Pair model tool calls with their immediate tool responses and drop orphans.
  const paired: EcoBotModelHistoryItem[] = [];
  for (let i = 0; i < rawHistory.length; i += 1) {
    const item = rawHistory[i];
    if (item === undefined) continue;

    if (item.role === 'user') {
      if (!isNonEmptyUser(item)) continue;
      paired.push({
        role: 'user',
        text: item.text ?? '',
        ...(item.images !== undefined && item.images.length > 0 ? { images: item.images } : {}),
      });
      continue;
    }

    if (item.role === 'model') {
      const next = rawHistory[i + 1];
      const itemHasCalls = hasToolCalls(item);

      if (itemHasCalls) {
        if (next !== undefined && next.role === 'tool' && Array.isArray(next.results) && next.results.length > 0) {
          // Valid atomic (model -> tool) pair
          const validCalls: readonly EcoBotToolCall[] | undefined =
            Array.isArray(item.toolCalls) && item.toolCalls.length > 0 ? item.toolCalls : undefined;
          const validResults: readonly EcoBotToolResult[] = next.results;
          paired.push({
            role: 'model',
            ...(typeof item.text === 'string' && item.text.length > 0 ? { text: item.text } : {}),
            ...(validCalls !== undefined ? { toolCalls: validCalls } : {}),
            ...(item.rawProviderContent !== undefined ? { rawProviderContent: item.rawProviderContent } : {}),
          });
          paired.push({
            role: 'tool',
            results: validResults,
          });
          i += 1; // consumed matching tool item
        } else {
          // Dangling tool-call turn without a matching tool response: keep text only if present
          const textOnly = typeof item.text === 'string' && item.text.trim().length > 0 ? item.text : undefined;
          const strippedRaw = stripFunctionCallsFromRaw(item.rawProviderContent);
          if (textOnly !== undefined) {
            paired.push({
              role: 'model',
              text: textOnly,
              ...(strippedRaw !== undefined ? { rawProviderContent: strippedRaw } : {}),
            });
          }
        }
        continue;
      }

      // Text-only model turn
      if (typeof item.text === 'string' && item.text.trim().length > 0) {
        paired.push({
          role: 'model',
          text: item.text,
          ...(item.rawProviderContent !== undefined ? { rawProviderContent: item.rawProviderContent } : {}),
        });
      }
      continue;
    }

    // Standalone `role === 'tool'` without a preceding `model(toolCalls)` is dropped as orphan.
  }

  // Pass 2: Drop any leading non-user items so history always begins on a `user` turn.
  const firstUserIdx = paired.findIndex((item) => item.role === 'user');
  if (firstUserIdx < 0) return [];
  const rooted = paired.slice(firstUserIdx);

  // Pass 3: Enforce strict role alternation (bridge tool -> user, merge user -> user / model -> model).
  const alternated: EcoBotModelHistoryItem[] = [];
  for (const item of rooted) {
    const prev = alternated[alternated.length - 1];

    if (item.role === 'user') {
      if (prev === undefined) {
        alternated.push(item);
      } else if (prev.role === 'user') {
        // Merge consecutive plain user turns cleanly
        const mergedText = [prev.text, item.text].filter((s) => s.trim().length > 0).join('\n\n');
        const mergedImages = [...(prev.images ?? []), ...(item.images ?? [])];
        alternated[alternated.length - 1] = {
          role: 'user',
          text: mergedText,
          ...(mergedImages.length > 0 ? { images: mergedImages } : {}),
        };
      } else if (prev.role === 'tool') {
        // Insert a minimal model bridge so Gemini & Anthropic never see user(tool_result) -> user(text)
        alternated.push({
          role: 'model',
          text: 'Tool results received.',
        });
        alternated.push(item);
      } else {
        alternated.push(item);
      }
      continue;
    }

    if (item.role === 'model') {
      if (prev === undefined) {
        continue; // cannot start with model
      }
      if (prev.role === 'model') {
        // Never emit two consecutive model turns; if the new model turn has toolCalls we must insert
        // a synthetic user bridge, otherwise merge text into the previous text-only model turn.
        if (hasToolCalls(item)) {
          alternated.push({
            role: 'user',
            text: 'Continue.',
          });
          alternated.push(item);
        } else if (!hasToolCalls(prev)) {
          const mergedText = [prev.text ?? '', item.text ?? ''].filter((s) => s.trim().length > 0).join('\n\n');
          alternated[alternated.length - 1] = {
            role: 'model',
            text: mergedText,
          };
        }
        continue;
      }
      // Valid: prev is `user` or `tool`
      alternated.push(item);
      continue;
    }

    if (item.role === 'tool') {
      if (prev !== undefined && prev.role === 'model' && hasToolCalls(prev)) {
        alternated.push(item);
      }
    }
  }

  // Pass 4: Window cleanly without ever breaking a (model -> tool) pair or dropping the root user turn.
  if (alternated.length <= maxItems) {
    return alternated;
  }

  const targetStart = alternated.length - maxItems;
  const maxCutIndex = alternated.length - Math.max(4, Math.floor(maxItems / 2));

  // Prefer cutting at a clean `user` turn boundary that still preserves substantial recent context
  for (let i = targetStart; i <= maxCutIndex; i += 1) {
    if (alternated[i]?.role === 'user') {
      return alternated.slice(i);
    }
  }

  // Long multi-step turn exceeds maxItems: keep the nearest preceding `user` turn for goal context
  // plus the most recent valid tail starting on a `model` turn (`user -> model(fc) -> tool(fr) -> ...`).
  let rootUser: EcoBotModelHistoryItem = alternated[0]!;
  for (let i = targetStart - 1; i >= 0; i -= 1) {
    if (alternated[i]?.role === 'user') {
      rootUser = alternated[i]!;
      break;
    }
  }

  let tailStart = targetStart + 1;
  while (tailStart < alternated.length && alternated[tailStart]?.role !== 'model') {
    tailStart += 1;
  }
  if (tailStart >= alternated.length) {
    return [rootUser];
  }
  return [rootUser, ...alternated.slice(tailStart)];
}
