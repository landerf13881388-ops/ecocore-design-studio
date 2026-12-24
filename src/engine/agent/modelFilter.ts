import type { EcoBotProviderId } from './types';

export const ECOBOT_MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

export interface RawRemoteModelMetadata {
  readonly id: string;
  readonly label?: string;
  readonly supportedGenerationMethods?: readonly string[];
  readonly outputModalities?: readonly string[];
  readonly modality?: string;
  readonly supportedParameters?: readonly string[];
}

export interface FilteredEcoBotModel {
  readonly id: string;
  readonly label: string;
}

export interface EcoBotModelEligibility {
  readonly eligible: boolean;
  readonly reason?: string;
}

const NON_TEXT_OUTPUT_MODALITIES = new Set([
  'image',
  'images',
  'video',
  'audio',
  'speech',
  'music',
  'embeddings',
  'embedding',
  '3d',
]);

/**
 * Gemini-specific exclusion patterns for non-chat, media-only, Interactions-only,
 * or non-tool-calling models returned by `/v1beta/models`.
 */
const GEMINI_EXCLUDED_TOKEN_RE =
  /(^|[-_./:])(image|imagen|nano-banana|tts|transcribe|audio|speech|live|realtime|video|veo|omni|robotics|computer-use|embed|embedding|decision|tuning|bisheng|aqa|music|lyria|genie|vision|learnlm)($|[-_./:])/i;

/**
 * Universal non-LLM / non-chat exclusion patterns across OpenRouter, OpenAI,
 * Groq, DeepSeek, and Custom OpenAI-compatible gateways.
 */
const UNIVERSAL_NON_LLM_ID_RE =
  /(^|[-_./:])(dall-e|gpt-image|chatgpt-image|imagen|nano-banana|flux|sdxl|stable-diffusion|midjourney|recraft|ideogram|seedream|hidream|kolors|kandinsky|playground-v\d*|veo|sora|genie|kling|runway|luma|pika|wan-video|hunyuan-video|tts|whisper|distil-whisper|transcribe|transcription|speech|audio|realtime|lyria|music|playai|orpheus|kokoro|bark|suno|udio|canary|parakeet|embed|embedding|embeddings|rerank|reranker|moderation|omni-moderation|guard|prompt-guard|safeguard|shield|aqa|babbage|davinci|curie|ada|robotics|computer-use|antigravity|deep-research|vl-ocr|ocr|classify|classifier|gemini-omni|image-gen|text-to-image|text-to-video|text-to-speech|speech-to-text|diarize|bodybuilder)($|[-_./:])/i;

const UNIVERSAL_NON_LLM_SUFFIX_RE =
  /(-image|-images|-tts|-audio|-video|-embed|-embedding|-live|-transcribe|-guard|-moderation|-rerank|-realtime|-vision-only)$/i;

const NON_LLM_LABEL_RE =
  /\b(nano\s+banana|imagen|veo|sora|lyria|genie|whisper|transcribe|text[- ]to[- ](image|video|speech|audio)|image\s+gen(eration)?|video\s+gen(eration)?|tts|embedding|rerank|moderation|robotics|computer\s+use)\b/i;

/**
 * Determines whether a remote provider model entry is an interactive text/chat LLM
 * suitable for EcoBot's tool-calling agent loop.
 */
export function isEligibleEcoBotLlmModel(
  provider: EcoBotProviderId,
  raw: RawRemoteModelMetadata,
): EcoBotModelEligibility {
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (id.length === 0 || !ECOBOT_MODEL_ID_PATTERN.test(id)) {
    return { eligible: false, reason: 'Invalid model identifier.' };
  }

  const lowerId = id.toLowerCase();
  const label = typeof raw.label === 'string' ? raw.label.trim() : '';

  // Exclude offline batch endpoints (e.g. OpenRouter `:batch` variants)
  if (lowerId.includes(':batch')) {
    return { eligible: false, reason: 'Offline batch endpoint is not supported for interactive chat.' };
  }

  // Check explicit output modalities when provided (e.g. OpenRouter)
  if (Array.isArray(raw.outputModalities) && raw.outputModalities.length > 0) {
    const normalizedOut = raw.outputModalities.map((m) => String(m).trim().toLowerCase());
    if (!normalizedOut.includes('text')) {
      return { eligible: false, reason: 'Model does not produce text responses.' };
    }
    if (normalizedOut.some((m) => NON_TEXT_OUTPUT_MODALITIES.has(m))) {
      return { eligible: false, reason: 'Media generation model (image/video/audio output) is not a chat LLM.' };
    }
  }

  // Check modality arrow notation (e.g. "text+image->text" vs "text+image->text+image")
  if (typeof raw.modality === 'string' && raw.modality.includes('->')) {
    const outPart = raw.modality.split('->').pop()?.trim().toLowerCase() ?? '';
    if (outPart !== 'text') {
      return { eligible: false, reason: `Non-text output modality (${outPart}) is excluded.` };
    }
  }

  // OpenRouter explicitly declares whether a model supports tool/function calling
  if (
    provider === 'openrouter' &&
    Array.isArray(raw.supportedParameters) &&
    raw.supportedParameters.length > 0 &&
    !raw.supportedParameters.includes('tools')
  ) {
    return {
      eligible: false,
      reason: 'Model does not support tool calling on OpenRouter.',
    };
  }

  if (provider === 'gemini') {
    if (
      Array.isArray(raw.supportedGenerationMethods) &&
      raw.supportedGenerationMethods.length > 0 &&
      !raw.supportedGenerationMethods.includes('generateContent')
    ) {
      return { eligible: false, reason: 'Model does not support generateContent.' };
    }
    if (!lowerId.startsWith('gemini-')) {
      return { eligible: false, reason: 'Only Gemini chat LLMs are supported on Google Gemini.' };
    }
    if (GEMINI_EXCLUDED_TOKEN_RE.test(lowerId) || (label.length > 0 && NON_LLM_LABEL_RE.test(label))) {
      return { eligible: false, reason: 'Specialized media/audio/agent model is not a chat LLM.' };
    }
    return { eligible: true };
  }

  if (provider === 'anthropic') {
    if (!lowerId.startsWith('claude-')) {
      return { eligible: false, reason: 'Only Claude chat models are supported on Anthropic.' };
    }
    return { eligible: true };
  }

  if (provider === 'openai') {
    if (lowerId.startsWith('text-') || lowerId.startsWith('ft:')) {
      return { eligible: false, reason: 'Legacy completion/embedding or fine-tune helper model.' };
    }
  }

  if (
    UNIVERSAL_NON_LLM_ID_RE.test(lowerId) ||
    UNIVERSAL_NON_LLM_SUFFIX_RE.test(lowerId) ||
    (label.length > 0 && NON_LLM_LABEL_RE.test(label))
  ) {
    return { eligible: false, reason: 'Non-chat media/audio/embedding/guard model.' };
  }

  return { eligible: true };
}

function geminiRankScore(id: string): number {
  const lower = id.toLowerCase();
  // Prefer flagship & newest Gemini generations first
  const versionMatch = /^gemini-(\d+(?:\.\d+)?)-/.exec(lower);
  const version = versionMatch !== null ? Number(versionMatch[1]) : 0;
  let tierBoost = 0;
  if (lower.includes('hydrogen')) tierBoost = 40;
  else if (lower.includes('neon')) tierBoost = 38;
  else if (lower.includes('pro')) tierBoost = 32;
  else if (lower.includes('carbon')) tierBoost = 30;
  else if (lower.includes('argon')) tierBoost = 28;
  else if (lower.includes('flash-lite')) tierBoost = 15;
  else if (lower.includes('flash')) tierBoost = 24;

  const previewPenalty = lower.includes('preview') ? -3 : 0;
  const latestBoost = lower.endsWith('-latest') ? 10 : 0;
  return version * 100 + tierBoost + latestBoost + previewPenalty;
}

/**
 * Filters and ranks remote models to keep ONLY chat/tool-capable LLMs.
 */
export function filterEcoBotLlmModels(
  provider: EcoBotProviderId,
  rawList: readonly RawRemoteModelMetadata[],
  limit = 400,
): FilteredEcoBotModel[] {
  const out: FilteredEcoBotModel[] = [];
  const seen = new Set<string>();

  for (const raw of rawList) {
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (id.length === 0 || seen.has(id)) continue;
    const verdict = isEligibleEcoBotLlmModel(provider, raw);
    if (!verdict.eligible) continue;
    seen.add(id);
    const label =
      typeof raw.label === 'string' && raw.label.trim().length > 0
        ? raw.label.trim().slice(0, 80)
        : id;
    out.push({ id, label });
  }

  if (provider === 'gemini') {
    out.sort((a, b) => {
      const scoreDiff = geminiRankScore(b.id) - geminiRankScore(a.id);
      if (scoreDiff !== 0) return scoreDiff;
      return a.id.localeCompare(b.id);
    });
  } else if (provider !== 'openrouter') {
    // OpenRouter already returns newest/flagship models first; keep its curated order.
    out.sort((a, b) => a.id.localeCompare(b.id));
  }

  return out.slice(0, limit);
}
