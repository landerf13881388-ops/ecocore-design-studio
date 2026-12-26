import { useEffect, useState } from 'react';
import {
  DEFAULT_ECOBOT_CONFIG,
  type EcoBotAutonomyMode,
  type EcoBotConfig,
  type EcoBotProviderId,
} from '../engine/agent/types';

import {
  DEFAULT_LMSTUDIO_BASE_URL,
  DEFAULT_OLLAMA_BASE_URL,
  fetchLocalLlmModels,
  isDirectLocalProvider,
  testLocalLlmConnection,
} from '../engine/agent/localLlm';
import { resolveEcoBotApiUrl } from '../engine/agent/apiBase';
import {
  fetchDirectCloudModels,
  testDirectCloudConnection,
} from '../engine/agent/directCloud';
import { shouldUseDirectDesktopEcoBot } from '../engine/agent/nativeHttp';
import '../shell/native-http';

const STORAGE_KEY = 'studio.ecobot.config.v1';
const CONNECTIONS_STORAGE_KEY = 'studio.ecobot.connections.v1';
const API_KEYS_STORAGE_KEY = 'studio.ecobot.api-keys.v1';
const LEGACY_SESSION_KEYS_STORAGE_KEY = 'studio.ecobot.session-keys.v1';
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

export interface EcoBotModelOption {
  readonly id: string;
  readonly label: string;
}

export interface EcoBotProviderPreset {
  readonly id: EcoBotProviderId;
  readonly label: string;
  readonly shortLabel: string;
  readonly envVar: string;
  readonly keyPlaceholder: string;
  readonly defaultModel: string;
  readonly defaultBaseUrl?: string;
  readonly isLocal?: boolean;
  readonly suggestedModels: readonly EcoBotModelOption[];
  readonly hint: string;
}

export interface EcoBotProviderConnection {
  readonly id: string;
  readonly provider: EcoBotProviderId;
  readonly label: string;
  readonly model: string;
  readonly customBaseUrl?: string;
  readonly isBuiltInDefault?: boolean;
}

export const BUILTIN_GEMINI_CONNECTION_ID = 'conn-gemini-default';

export const ECOBOT_PROVIDERS: readonly EcoBotProviderPreset[] = [
  {
    id: 'gemini',
    label: 'Google Gemini',
    shortLabel: 'Gemini',
    envVar: 'GEMINI_API_KEY',
    keyPlaceholder: 'AIza… (optional if server default is active)',
    defaultModel: 'gemini-4-hydrogen',
    suggestedModels: [
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite' },
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
    ],
    hint: 'Use any Gemini model with your own key or the server default.',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    shortLabel: 'OpenRouter',
    envVar: 'OPENROUTER_API_KEY',
    keyPlaceholder: 'sk-or-v1-…',
    defaultModel: 'openai/gpt-4.1',
    suggestedModels: [
      { id: 'openai/gpt-4.1', label: 'GPT-4.1' },
      { id: 'openai/gpt-4.1-mini', label: 'GPT-4.1 Mini' },
      { id: 'anthropic/claude-sonnet-4.5', label: 'Claude Sonnet 4.5' },
      { id: 'anthropic/claude-3.7-sonnet', label: 'Claude 3.7 Sonnet' },
      { id: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
      { id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
      { id: 'deepseek/deepseek-chat-v3-0324', label: 'DeepSeek V3' },
      { id: 'deepseek/deepseek-r1', label: 'DeepSeek R1' },
      { id: 'qwen/qwen3-235b-a22b', label: 'Qwen 3 235B' },
      { id: 'qwen/qwen3-32b', label: 'Qwen 3 32B' },
      { id: 'meta-llama/llama-4-maverick', label: 'Llama 4 Maverick' },
      { id: 'mistralai/mistral-large-2411', label: 'Mistral Large' },
    ],
    hint: 'Route to hundreds of verified tool-capable LLMs through one OpenRouter API key.',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    shortLabel: 'OpenAI',
    envVar: 'OPENAI_API_KEY',
    keyPlaceholder: 'sk-…',
    defaultModel: 'gpt-4.1',
    suggestedModels: [
      { id: 'gpt-4.1', label: 'GPT-4.1' },
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini' },
      { id: 'gpt-4o', label: 'GPT-4o' },
      { id: 'o4-mini', label: 'o4-mini' },
    ],
    hint: 'Connect GPT or o-series models with your OpenAI API key.',
  },
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    shortLabel: 'Claude',
    envVar: 'ANTHROPIC_API_KEY',
    keyPlaceholder: 'sk-ant-…',
    defaultModel: 'claude-sonnet-4-5',
    suggestedModels: [
      { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
      { id: 'claude-3-7-sonnet-latest', label: 'Claude 3.7 Sonnet' },
      { id: 'claude-3-5-haiku-latest', label: 'Claude 3.5 Haiku' },
    ],
    hint: 'Connect Claude models with your Anthropic API key.',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    shortLabel: 'DeepSeek',
    envVar: 'DEEPSEEK_API_KEY',
    keyPlaceholder: 'sk-…',
    defaultModel: 'deepseek-chat',
    suggestedModels: [
      { id: 'deepseek-chat', label: 'DeepSeek Chat' },
      { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner' },
    ],
    hint: 'Connect DeepSeek Chat or Reasoner with your API key.',
  },
  {
    id: 'groq',
    label: 'Groq',
    shortLabel: 'Groq',
    envVar: 'GROQ_API_KEY',
    keyPlaceholder: 'gsk_…',
    defaultModel: 'llama-3.3-70b-versatile',
    suggestedModels: [
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B Versatile' },
      { id: 'meta-llama/llama-4-maverick-17b-128e-instruct', label: 'Llama 4 Maverick 17B' },
      { id: 'meta-llama/llama-4-scout-17b-16e-instruct', label: 'Llama 4 Scout 17B' },
      { id: 'qwen/qwen3-32b', label: 'Qwen 3 32B' },
      { id: 'moonshotai/kimi-k2-instruct', label: 'Kimi K2 Instruct' },
      { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B' },
      { id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B' },
      { id: 'llama-3.1-8b-instant', label: 'Llama 3.1 8B Instant' },
      { id: 'deepseek-r1-distill-llama-70b', label: 'DeepSeek R1 Distill 70B' },
      { id: 'groq/compound', label: 'Groq Compound' },
    ],
    hint: 'Fast inference via your Groq API key. Add your key to load all live Groq models.',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (Local)',
    shortLabel: 'LM Studio',
    envVar: '',
    keyPlaceholder: 'Optional (not required for LM Studio)',
    defaultModel: 'local-model',
    defaultBaseUrl: DEFAULT_LMSTUDIO_BASE_URL,
    isLocal: true,
    suggestedModels: [],
    hint: 'Connect directly to LM Studio on your machine (http://localhost:1234/v1). No API key needed — enable CORS in LM Studio Server Settings.',
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    shortLabel: 'Ollama',
    envVar: '',
    keyPlaceholder: 'Optional (not required for Ollama)',
    defaultModel: 'qwen2.5-coder:7b',
    defaultBaseUrl: DEFAULT_OLLAMA_BASE_URL,
    isLocal: true,
    suggestedModels: [
      { id: 'qwen2.5-coder:7b', label: 'Qwen 2.5 Coder 7B' },
      { id: 'llama3.1:8b', label: 'Llama 3.1 8B' },
      { id: 'qwen3:8b', label: 'Qwen 3 8B' },
      { id: 'mistral-nemo', label: 'Mistral Nemo' },
    ],
    hint: 'Connect directly to Ollama on your machine (http://localhost:11434/v1). No API key needed — set OLLAMA_ORIGINS=* to allow browser access.',
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-Compatible',
    shortLabel: 'Custom',
    envVar: 'ECOBOT_CUSTOM_API_KEY',
    keyPlaceholder: 'API key (optional for localhost servers)',
    defaultModel: 'gpt-4o-mini',
    suggestedModels: [],
    hint: 'Connect any OpenAI-compatible gateway (Together, Mistral, xAI) or local server (http://localhost:8080/v1 for llama.cpp / vLLM).',
  },
];

const VALID_PROVIDER_IDS = new Set<EcoBotProviderId>(ECOBOT_PROVIDERS.map((p) => p.id));

export function getEcoBotProviderPreset(id: EcoBotProviderId): EcoBotProviderPreset {
  return ECOBOT_PROVIDERS.find((p) => p.id === id) ?? ECOBOT_PROVIDERS[0]!;
}

// ---------------------------------------------------------------------------
// Persisted BYOK API key store (localStorage across reloads, with legacy session fallback)
// Stores keys by connectionId (and falls back to providerId for compatibility)
// ---------------------------------------------------------------------------

const memoryApiKeys = new Map<string, string>();
let storedKeysLoaded = false;
const keyListeners = new Set<() => void>();

function notifyKeyListeners(): void {
  for (const fn of keyListeners) fn();
}

function hydrateKeysFromRawJson(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed !== 'object' || parsed === null) return false;
    let found = false;
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.trim().length > 0 && k.trim().length > 0) {
        memoryApiKeys.set(k.trim(), v.trim());
        found = true;
      }
    }
    return found;
  } catch {
    return false;
  }
}

function ensureStoredKeysLoaded(): void {
  if (storedKeysLoaded) return;
  storedKeysLoaded = true;
  let loadedFromLocal = false;
  try {
    loadedFromLocal = hydrateKeysFromRawJson(window.localStorage.getItem(API_KEYS_STORAGE_KEY));
  } catch {
    // Ignore localStorage restrictions.
  }
  try {
    const legacyRaw = window.sessionStorage.getItem(LEGACY_SESSION_KEYS_STORAGE_KEY);
    const loadedFromLegacy = hydrateKeysFromRawJson(legacyRaw);
    if (loadedFromLegacy && !loadedFromLocal) {
      persistStoredKeys();
    }
  } catch {
    // Ignore sessionStorage restrictions.
  }
}

function persistStoredKeys(): void {
  const obj: Record<string, string> = {};
  for (const [k, v] of memoryApiKeys.entries()) {
    obj[k] = v;
  }
  const serialized = memoryApiKeys.size === 0 ? null : JSON.stringify(obj);
  try {
    if (serialized === null) {
      window.localStorage.removeItem(API_KEYS_STORAGE_KEY);
    } else {
      window.localStorage.setItem(API_KEYS_STORAGE_KEY, serialized);
    }
  } catch {
    // Ignore localStorage restrictions.
  }
  try {
    if (serialized === null) {
      window.sessionStorage.removeItem(LEGACY_SESSION_KEYS_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(LEGACY_SESSION_KEYS_STORAGE_KEY, serialized);
    }
  } catch {
    // Ignore sessionStorage restrictions.
  }
}

export function readEcoBotConnectionApiKey(
  connectionId?: string,
  fallbackProvider?: EcoBotProviderId,
): string {
  ensureStoredKeysLoaded();
  if (connectionId && memoryApiKeys.has(connectionId)) {
    return memoryApiKeys.get(connectionId) ?? '';
  }
  if (fallbackProvider && memoryApiKeys.has(fallbackProvider)) {
    if (!connectionId) {
      return memoryApiKeys.get(fallbackProvider) ?? '';
    }
    // Only fall back to provider-level key when there is at most one connection for that provider
    const sameProviderCount = readEcoBotConnections().filter(
      (c) => c.provider === fallbackProvider,
    ).length;
    if (sameProviderCount <= 1) {
      return memoryApiKeys.get(fallbackProvider) ?? '';
    }
  }
  return '';
}

export function writeEcoBotConnectionApiKey(
  connectionId: string,
  rawKey: string,
  syncProvider?: EcoBotProviderId,
): void {
  ensureStoredKeysLoaded();
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) {
    memoryApiKeys.delete(connectionId);
    if (syncProvider !== undefined) memoryApiKeys.delete(syncProvider);
  } else {
    memoryApiKeys.set(connectionId, trimmed);
    if (syncProvider !== undefined) memoryApiKeys.set(syncProvider, trimmed);
  }
  clearCachedModelsForConnection(connectionId);
  persistStoredKeys();
  notifyKeyListeners();
}

export function clearEcoBotConnectionApiKey(
  connectionId: string,
  syncProvider?: EcoBotProviderId,
): void {
  writeEcoBotConnectionApiKey(connectionId, '', syncProvider);
}

export function readEcoBotApiKey(provider: EcoBotProviderId, connectionId?: string): string {
  return readEcoBotConnectionApiKey(connectionId, provider);
}

export function writeEcoBotApiKey(provider: EcoBotProviderId, rawKey: string): void {
  ensureStoredKeysLoaded();
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) {
    memoryApiKeys.delete(provider);
  } else {
    memoryApiKeys.set(provider, trimmed);
  }
  // Also sync with matching active connection if present
  const connections = readEcoBotConnections();
  const match = connections.find((c) => c.provider === provider);
  if (match !== undefined) {
    if (trimmed.length === 0) memoryApiKeys.delete(match.id);
    else memoryApiKeys.set(match.id, trimmed);
    clearCachedModelsForConnection(match.id);
  }
  persistStoredKeys();
  notifyKeyListeners();
}

export function clearEcoBotApiKey(provider: EcoBotProviderId): void {
  writeEcoBotApiKey(provider, '');
}

export function clearAllEcoBotApiKeys(): void {
  memoryApiKeys.clear();
  storedKeysLoaded = true;
  modelCache.clear();
  persistStoredKeys();
  notifyKeyListeners();
}

export function subscribeEcoBotKeys(listener: () => void): () => void {
  keyListeners.add(listener);
  return () => {
    keyListeners.delete(listener);
  };
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === API_KEYS_STORAGE_KEY) {
      memoryApiKeys.clear();
      storedKeysLoaded = false;
      modelCache.clear();
      notifyKeyListeners();
    }
    if (event.key === null || event.key === CONNECTIONS_STORAGE_KEY) {
      cachedConnections = null;
      const nextConns = readEcoBotConnections();
      for (const listener of connectionListeners) listener(nextConns);
    }
    if (event.key === null || event.key === STORAGE_KEY) {
      cachedConfig = null;
      const nextCfg = readEcoBotConfig();
      for (const listener of listeners) listener(nextCfg);
    }
  });
}

// ---------------------------------------------------------------------------
// Multi-Provider Connections Store (non-secret metadata in localStorage)
// ---------------------------------------------------------------------------

type ConnectionsListener = (list: readonly EcoBotProviderConnection[]) => void;
const connectionListeners = new Set<ConnectionsListener>();
let cachedConnections: EcoBotProviderConnection[] | null = null;

function sanitizeProvider(raw: unknown): EcoBotProviderId {
  if (typeof raw === 'string' && VALID_PROVIDER_IDS.has(raw as EcoBotProviderId)) {
    return raw as EcoBotProviderId;
  }
  return DEFAULT_ECOBOT_CONFIG.provider;
}

function sanitizeModel(raw: unknown, provider: EcoBotProviderId): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length > 0 && MODEL_ID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return getEcoBotProviderPreset(provider).defaultModel;
}

function sanitizeCustomBaseUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.slice(0, 512);
}

function defaultConnections(): EcoBotProviderConnection[] {
  return [
    {
      id: BUILTIN_GEMINI_CONNECTION_ID,
      provider: 'gemini',
      label: 'Google Gemini',
      model: DEFAULT_ECOBOT_CONFIG.model,
      isBuiltInDefault: true,
    },
  ];
}

function sanitizeConnection(raw: unknown): EcoBotProviderConnection | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id.trim().length > 0 ? obj.id.trim() : null;
  if (id === null) return null;
  const provider = sanitizeProvider(obj.provider);
  const preset = getEcoBotProviderPreset(provider);
  const label =
    typeof obj.label === 'string' && obj.label.trim().length > 0
      ? obj.label.trim().slice(0, 48)
      : preset.label;
  const model = sanitizeModel(obj.model, provider);
  const customBaseUrl = sanitizeCustomBaseUrl(obj.customBaseUrl);
  return {
    id,
    provider,
    label,
    model,
    ...(customBaseUrl !== undefined ? { customBaseUrl } : {}),
    ...(obj.isBuiltInDefault === true ? { isBuiltInDefault: true } : {}),
  };
}

function saveConnections(next: EcoBotProviderConnection[]): EcoBotProviderConnection[] {
  cachedConnections = next;
  try {
    window.localStorage.setItem(CONNECTIONS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  for (const listener of connectionListeners) {
    listener(next);
  }
  return next;
}

export function readEcoBotConnections(): readonly EcoBotProviderConnection[] {
  if (cachedConnections !== null) return cachedConnections;
  try {
    const raw = window.localStorage.getItem(CONNECTIONS_STORAGE_KEY);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const clean = parsed
          .map((item) => sanitizeConnection(item))
          .filter((item): item is EcoBotProviderConnection => item !== null);
        if (clean.length > 0) {
          cachedConnections = clean;
          return cachedConnections;
        }
      }
    }
  } catch {
    // Fall through to default seeding
  }

  // Seed default Gemini connection, plus migrate any existing custom provider config
  const seeded = defaultConnections();
  try {
    const rawCfg = window.localStorage.getItem(STORAGE_KEY);
    if (rawCfg !== null) {
      const cfg = JSON.parse(rawCfg) as Record<string, unknown>;
      const provider = sanitizeProvider(cfg.provider);
      if (provider !== 'gemini') {
        const preset = getEcoBotProviderPreset(provider);
        const customBaseUrl = sanitizeCustomBaseUrl(cfg.customBaseUrl);
        seeded.push({
          id: `conn-${provider}-1`,
          provider,
          label: preset.label,
          model: sanitizeModel(cfg.model, provider),
          ...(customBaseUrl !== undefined ? { customBaseUrl } : {}),
        });
      } else if (typeof cfg.model === 'string' && cfg.model.trim().length > 0) {
        seeded[0] = {
          ...seeded[0]!,
          model: sanitizeModel(cfg.model, 'gemini'),
        };
      }
    }
  } catch {
    // Ignore
  }
  cachedConnections = seeded;
  return cachedConnections;
}

export function createEcoBotConnectionId(provider: EcoBotProviderId): string {
  return `conn-${provider}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function addEcoBotConnection(input: {
  readonly provider: EcoBotProviderId;
  readonly label?: string;
  readonly model?: string;
  readonly customBaseUrl?: string;
  readonly apiKey?: string;
  readonly activate?: boolean;
}): EcoBotProviderConnection {
  const existing = [...readEcoBotConnections()];
  const preset = getEcoBotProviderPreset(input.provider);
  const sameCount = existing.filter((c) => c.provider === input.provider).length;
  const label =
    input.label !== undefined && input.label.trim().length > 0
      ? input.label.trim().slice(0, 48)
      : sameCount === 0
        ? preset.label
        : `${preset.label} #${sameCount + 1}`;
  const customBaseUrl = sanitizeCustomBaseUrl(input.customBaseUrl);
  const conn: EcoBotProviderConnection = {
    id: createEcoBotConnectionId(input.provider),
    provider: input.provider,
    label,
    model: sanitizeModel(input.model, input.provider),
    ...(customBaseUrl !== undefined ? { customBaseUrl } : {}),
  };
  saveConnections([...existing, conn]);
  if (input.apiKey !== undefined && input.apiKey.trim().length > 0) {
    writeEcoBotConnectionApiKey(conn.id, input.apiKey, conn.provider);
  }
  if (input.activate === true) {
    setActiveEcoBotConnection(conn.id);
  }
  return conn;
}

export function updateEcoBotConnection(
  connectionId: string,
  patch: {
    readonly provider?: EcoBotProviderId;
    readonly label?: string;
    readonly model?: string;
    readonly customBaseUrl?: string;
  },
): EcoBotProviderConnection | null {
  const list = [...readEcoBotConnections()];
  const idx = list.findIndex((c) => c.id === connectionId);
  if (idx < 0) return null;
  const prev = list[idx]!;
  const nextProvider = patch.provider !== undefined ? sanitizeProvider(patch.provider) : prev.provider;
  const providerChanged = nextProvider !== prev.provider;
  const nextPreset = getEcoBotProviderPreset(nextProvider);
  const nextModel =
    patch.model !== undefined
      ? sanitizeModel(patch.model, nextProvider)
      : providerChanged
        ? nextPreset.defaultModel
        : prev.model;
  const supportsBaseUrl =
    nextProvider === 'custom' || nextProvider === 'lmstudio' || nextProvider === 'ollama';
  const nextCustomBaseUrl =
    patch.customBaseUrl !== undefined
      ? sanitizeCustomBaseUrl(patch.customBaseUrl)
      : supportsBaseUrl
        ? providerChanged
          ? nextPreset.defaultBaseUrl
          : prev.customBaseUrl ?? nextPreset.defaultBaseUrl
        : undefined;
  const nextLabel =
    patch.label !== undefined && patch.label.trim().length > 0
      ? patch.label.trim().slice(0, 48)
      : providerChanged
        ? nextPreset.label
        : prev.label;

  const updated: EcoBotProviderConnection = {
    id: prev.id,
    provider: nextProvider,
    label: nextLabel,
    model: nextModel,
    ...(nextCustomBaseUrl !== undefined ? { customBaseUrl: nextCustomBaseUrl } : {}),
    ...(prev.isBuiltInDefault === true && !providerChanged ? { isBuiltInDefault: true } : {}),
  };
  list[idx] = updated;
  if (providerChanged) {
    // Never leak a previous provider's API key or cached model catalog across platforms
    memoryApiKeys.delete(updated.id);
    persistStoredKeys();
    notifyKeyListeners();
  }
  if (providerChanged || patch.customBaseUrl !== undefined) {
    clearCachedModelsForConnection(updated.id);
  }
  saveConnections(list);

  // Sync active config if this is the active connection
  const activeCfg = readEcoBotConfig();
  if (
    activeCfg.activeConnectionId === updated.id ||
    (activeCfg.activeConnectionId === undefined && activeCfg.provider === updated.provider)
  ) {
    updateEcoBotConfig({
      activeConnectionId: updated.id,
      provider: updated.provider,
      model: updated.model,
      ...(updated.customBaseUrl !== undefined
        ? { customBaseUrl: updated.customBaseUrl }
        : { customBaseUrl: '' }),
    });
  }
  return updated;
}

export function removeEcoBotConnection(connectionId: string): void {
  const list = [...readEcoBotConnections()];
  if (list.length <= 1) return;
  const target = list.find((c) => c.id === connectionId);
  const next = list.filter((c) => c.id !== connectionId);
  if (next.length === 0) return;
  clearEcoBotConnectionApiKey(connectionId);
  clearCachedModelsForConnection(connectionId);
  saveConnections(next);

  const activeCfg = readEcoBotConfig();
  if (activeCfg.activeConnectionId === connectionId || target?.provider === activeCfg.provider) {
    const fallback = next[0]!;
    setActiveEcoBotConnection(fallback.id);
  }
}

export function setActiveEcoBotConnection(
  connectionId: string,
  overrideModel?: string,
): EcoBotConfig {
  const list = [...readEcoBotConnections()];
  const idx = list.findIndex((c) => c.id === connectionId);
  const conn = idx >= 0 ? list[idx]! : list[0]!;
  let model = conn.model;
  if (overrideModel !== undefined && MODEL_ID_PATTERN.test(overrideModel.trim())) {
    model = overrideModel.trim();
    if (idx >= 0 && model !== conn.model) {
      list[idx] = { ...conn, model };
      saveConnections(list);
    }
  }
  return updateEcoBotConfig({
    activeConnectionId: conn.id,
    provider: conn.provider,
    model,
    customBaseUrl: conn.customBaseUrl ?? '',
  });
}

export function useEcoBotConnections(): readonly EcoBotProviderConnection[] {
  const [connections, setConnections] = useState<readonly EcoBotProviderConnection[]>(() =>
    readEcoBotConnections(),
  );
  useEffect(() => {
    const listener: ConnectionsListener = (next) => setConnections(next);
    connectionListeners.add(listener);
    setConnections(readEcoBotConnections());
    return () => {
      connectionListeners.delete(listener);
    };
  }, []);
  return connections;
}

// ---------------------------------------------------------------------------
// Persisted EcoBot non-secret preferences (localStorage)
// ---------------------------------------------------------------------------

type Listener = (config: EcoBotConfig) => void;
const listeners = new Set<Listener>();
let cachedConfig: EcoBotConfig | null = null;

function sanitizeAutonomy(raw: unknown): EcoBotAutonomyMode {
  if (raw === 'read-only' || raw === 'confirm-destructive' || raw === 'full') {
    return raw;
  }
  return DEFAULT_ECOBOT_CONFIG.autonomy;
}

function sanitizeEcoBotConfig(raw: unknown): EcoBotConfig {
  if (typeof raw !== 'object' || raw === null) {
    return {
      ...DEFAULT_ECOBOT_CONFIG,
      activeConnectionId: BUILTIN_GEMINI_CONNECTION_ID,
    };
  }
  const obj = raw as Record<string, unknown>;
  const provider = sanitizeProvider(obj.provider);
  const model = sanitizeModel(obj.model, provider);
  const customBaseUrl = sanitizeCustomBaseUrl(obj.customBaseUrl);
  const activeConnectionId =
    typeof obj.activeConnectionId === 'string' && obj.activeConnectionId.trim().length > 0
      ? obj.activeConnectionId.trim()
      : undefined;
  const maxStepsRaw =
    typeof obj.maxSteps === 'number' && Number.isFinite(obj.maxSteps)
      ? Math.round(obj.maxSteps)
      : DEFAULT_ECOBOT_CONFIG.maxSteps;
  const maxSteps =
    maxStepsRaw === 16
      ? DEFAULT_ECOBOT_CONFIG.maxSteps
      : Math.max(8, Math.min(120, maxStepsRaw));

  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_ECOBOT_CONFIG.enabled,
    provider,
    model,
    endpoint: DEFAULT_ECOBOT_CONFIG.endpoint,
    ...(activeConnectionId !== undefined ? { activeConnectionId } : {}),
    ...(customBaseUrl !== undefined ? { customBaseUrl } : {}),
    autonomy: sanitizeAutonomy(obj.autonomy),
    language: 'auto',
    maxSteps,
    autoVisualReview:
      typeof obj.autoVisualReview === 'boolean'
        ? obj.autoVisualReview
        : (DEFAULT_ECOBOT_CONFIG.autoVisualReview ?? true),
  };
}

export function readEcoBotConfig(): EcoBotConfig {
  if (cachedConfig !== null) return cachedConfig;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) {
      cachedConfig = sanitizeEcoBotConfig(null);
      return cachedConfig;
    }
    cachedConfig = sanitizeEcoBotConfig(JSON.parse(raw));
    return cachedConfig;
  } catch {
    cachedConfig = sanitizeEcoBotConfig(null);
    return cachedConfig;
  }
}

export function updateEcoBotConfig(patch: Partial<EcoBotConfig>): EcoBotConfig {
  const prev = readEcoBotConfig();
  const next = sanitizeEcoBotConfig({ ...prev, ...patch });
  cachedConfig = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
  for (const listener of listeners) {
    listener(next);
  }
  return next;
}

export function resetEcoBotConfig(): EcoBotConfig {
  cachedConfig = null;
  cachedConnections = null;
  modelCache.clear();
  clearAllEcoBotApiKeys();
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(CONNECTIONS_STORAGE_KEY);
  } catch {
    // Ignore storage restrictions.
  }
  saveConnections(defaultConnections());
  return updateEcoBotConfig({
    ...DEFAULT_ECOBOT_CONFIG,
    activeConnectionId: BUILTIN_GEMINI_CONNECTION_ID,
  });
}

/** Resets module cache between jsdom tests. */
export function clearEcoBotConfigCacheForTests(): void {
  cachedConfig = null;
  cachedConnections = null;
  modelCache.clear();
  memoryApiKeys.clear();
  storedKeysLoaded = false;
}

export function useEcoBotConfig(): readonly [
  EcoBotConfig,
  (patch: Partial<EcoBotConfig>) => EcoBotConfig,
] {
  const [config, setConfig] = useState<EcoBotConfig>(() => readEcoBotConfig());
  useEffect(() => {
    const onChange: Listener = (next) => setConfig(next);
    listeners.add(onChange);
    setConfig(readEcoBotConfig());
    return () => {
      listeners.delete(onChange);
    };
  }, []);
  return [config, updateEcoBotConfig] as const;
}

// ---------------------------------------------------------------------------
// Server health, connection testing, & live remote model discovery
// ---------------------------------------------------------------------------

export interface EcoBotProviderHealthEntry {
  readonly label: string;
  readonly configured: boolean;
  readonly envVar: string;
  readonly defaultModel: string;
}

export interface EcoBotServerHealth {
  readonly ok: boolean;
  readonly configured: boolean;
  readonly defaultProvider?: EcoBotProviderId;
  readonly defaultModel?: string;
  readonly providers?: Readonly<Partial<Record<EcoBotProviderId, EcoBotProviderHealthEntry>>>;
  readonly error?: string;
}

export interface EcoBotConnectionTestResult {
  readonly ok: boolean;
  readonly message: string;
}

export interface EcoBotFetchedModelsResult {
  readonly ok: boolean;
  readonly models: readonly EcoBotModelOption[];
  readonly fetchedAt: number;
  readonly error?: string;
}

const modelCache = new Map<string, EcoBotFetchedModelsResult>();

function computeKeyFingerprint(key: string): string {
  if (key.length === 0) return 'none';
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${key.length}:${(hash >>> 0).toString(36)}`;
}

export function getEcoBotConnectionCacheKey(connection: EcoBotProviderConnection): string {
  const apiKey = readEcoBotConnectionApiKey(connection.id, connection.provider);
  return `${connection.id}::${connection.provider}::${connection.customBaseUrl ?? ''}::${computeKeyFingerprint(apiKey)}`;
}

function clearCachedModelsForConnection(connectionId: string): void {
  const prefix = `${connectionId}::`;
  for (const key of modelCache.keys()) {
    if (key === connectionId || key.startsWith(prefix)) {
      modelCache.delete(key);
    }
  }
}

export function getCachedEcoBotModels(
  connection: EcoBotProviderConnection,
): EcoBotFetchedModelsResult | null {
  return modelCache.get(getEcoBotConnectionCacheKey(connection)) ?? null;
}

function createLinkedAbortSignal(
  outerSignal: AbortSignal | undefined,
  timeoutMs: number,
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  if (outerSignal !== undefined) {
    if (outerSignal.aborted) {
      controller.abort();
    } else {
      outerSignal.addEventListener('abort', onOuterAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (outerSignal !== undefined) {
        outerSignal.removeEventListener('abort', onOuterAbort);
      }
    },
  };
}

export async function fetchEcoBotProviderModelsDirect(params: {
  readonly provider: EcoBotProviderId;
  readonly apiKey?: string;
  readonly customBaseUrl?: string;
  readonly forceRefresh?: boolean;
  readonly signal?: AbortSignal;
}): Promise<EcoBotFetchedModelsResult> {
  const trimmedKey = (params.apiKey ?? '').trim();
  const baseUrl = (params.customBaseUrl ?? '').trim();
  const directCacheKey = `direct::${params.provider}::${baseUrl}::${computeKeyFingerprint(trimmedKey)}`;
  if (!params.forceRefresh) {
    const cached = modelCache.get(directCacheKey);
    if (cached !== undefined && Date.now() - cached.fetchedAt < 10 * 60 * 1000) {
      return cached;
    }
  }
  try {
    if (isDirectLocalProvider(params.provider, baseUrl || undefined)) {
      const localRes = await fetchLocalLlmModels(params.provider, baseUrl || undefined, trimmedKey);
      const result: EcoBotFetchedModelsResult = {
        ok: localRes.ok,
        models: localRes.models,
        fetchedAt: Date.now(),
        ...(localRes.error !== undefined ? { error: localRes.error } : {}),
      };
      if (result.ok) modelCache.set(directCacheKey, result);
      return result;
    }

    if (shouldUseDirectDesktopEcoBot()) {
      const directRes = await fetchDirectCloudModels({
        provider: params.provider,
        apiKey: trimmedKey,
        ...(baseUrl.length > 0 ? { customBaseUrl: baseUrl } : {}),
      });
      const result: EcoBotFetchedModelsResult = {
        ok: directRes.ok,
        models: directRes.models,
        fetchedAt: Date.now(),
        ...(directRes.error !== undefined ? { error: directRes.error } : {}),
      };
      if (result.ok) modelCache.set(directCacheKey, result);
      return result;
    }

    const linked = createLinkedAbortSignal(params.signal, 10_000);
    try {
      const response = await fetch(resolveEcoBotApiUrl('/api/ecobot/models'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(trimmedKey.length > 0 ? { 'X-EcoBot-Api-Key': trimmedKey } : {}),
        },
        body: JSON.stringify({
          provider: params.provider,
          ...(baseUrl.length > 0 ? { customBaseUrl: baseUrl } : {}),
          ...(params.forceRefresh === true ? { forceRefresh: true } : {}),
        }),
        signal: linked.signal,
      });
      if (!response.ok) {
        return {
          ok: false,
          models: [],
          fetchedAt: Date.now(),
          error: `Server responded with status ${response.status}`,
        };
      }
      const payload = (await response.json()) as {
        ok?: boolean;
        models?: EcoBotModelOption[];
        error?: string;
      };
      const result: EcoBotFetchedModelsResult = {
        ok: payload.ok === true,
        models: Array.isArray(payload.models) ? payload.models : [],
        fetchedAt: Date.now(),
        ...(typeof payload.error === 'string' ? { error: payload.error } : {}),
      };
      if (result.ok) {
        modelCache.set(directCacheKey, result);
      }
      return result;
    } finally {
      linked.cleanup();
    }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      models: [],
      fetchedAt: Date.now(),
      error: isAbort
        ? 'Model lookup timed out.'
        : err instanceof Error
          ? err.message
          : 'Unable to fetch models.',
    };
  }
}

export async function fetchEcoBotConnectionModels(
  connection: EcoBotProviderConnection,
  forceRefresh = false,
  signal?: AbortSignal,
): Promise<EcoBotFetchedModelsResult> {
  const cacheKey = getEcoBotConnectionCacheKey(connection);
  if (!forceRefresh) {
    const cached = modelCache.get(cacheKey);
    if (cached !== undefined && Date.now() - cached.fetchedAt < 10 * 60 * 1000) {
      return cached;
    }
  }
  const apiKey = readEcoBotConnectionApiKey(connection.id, connection.provider);
  const result = await fetchEcoBotProviderModelsDirect({
    provider: connection.provider,
    apiKey,
    ...(connection.customBaseUrl ? { customBaseUrl: connection.customBaseUrl } : {}),
    forceRefresh,
    ...(signal !== undefined ? { signal } : {}),
  });
  if (result.ok) {
    modelCache.set(cacheKey, result);
  }
  return result;
}

export async function checkEcoBotServerHealth(
  signal?: AbortSignal,
): Promise<EcoBotServerHealth> {
  if (shouldUseDirectDesktopEcoBot()) {
    return {
      ok: true,
      configured: true,
    };
  }
  const linked = createLinkedAbortSignal(signal, 5_000);
  try {
    const response = await fetch(resolveEcoBotApiUrl('/api/ecobot/health'), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: linked.signal,
    });
    if (!response.ok) {
      return {
        ok: false,
        configured: false,
        error: `Server responded with status ${response.status}`,
      };
    }
    const payload = (await response.json()) as {
      ok?: boolean;
      configured?: boolean;
      defaultProvider?: EcoBotProviderId;
      defaultModel?: string;
      providers?: Readonly<Partial<Record<EcoBotProviderId, EcoBotProviderHealthEntry>>>;
    };
    return {
      ok: payload.ok === true,
      configured: payload.configured === true,
      ...(payload.defaultProvider !== undefined
        ? { defaultProvider: payload.defaultProvider }
        : {}),
      ...(typeof payload.defaultModel === 'string'
        ? { defaultModel: payload.defaultModel }
        : {}),
      ...(payload.providers !== undefined ? { providers: payload.providers } : {}),
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      configured: false,
      error: isAbort
        ? 'EcoBot server health check timed out.'
        : err instanceof Error
          ? err.message
          : 'Unable to reach EcoBot server proxy.',
    };
  } finally {
    linked.cleanup();
  }
}

export async function testEcoBotConnection(
  config: Pick<EcoBotConfig, 'provider' | 'model' | 'customBaseUrl' | 'activeConnectionId'>,
): Promise<EcoBotConnectionTestResult> {
  try {
    const apiKey = readEcoBotConnectionApiKey(config.activeConnectionId, config.provider);
    if (isDirectLocalProvider(config.provider, config.customBaseUrl)) {
      const localTest = await testLocalLlmConnection(
        config.provider,
        config.customBaseUrl,
        config.model,
        apiKey,
      );
      return { ok: localTest.ok, message: localTest.message };
    }

    if (shouldUseDirectDesktopEcoBot()) {
      return await testDirectCloudConnection({
        provider: config.provider,
        model: config.model,
        apiKey,
        ...(config.customBaseUrl ? { customBaseUrl: config.customBaseUrl } : {}),
      });
    }

    const response = await fetch(resolveEcoBotApiUrl('/api/ecobot/test'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(apiKey.length > 0 ? { 'X-EcoBot-Api-Key': apiKey } : {}),
      },
      body: JSON.stringify({
        provider: config.provider,
        model: config.model,
        ...(config.customBaseUrl ? { customBaseUrl: config.customBaseUrl } : {}),
      }),
    });
    if (!response.ok) {
      return {
        ok: false,
        message: `Server responded with status ${response.status}`,
      };
    }
    const payload = (await response.json()) as { ok?: boolean; message?: string };
    return {
      ok: payload.ok === true,
      message: payload.message ?? (payload.ok ? 'Connected' : 'Not configured'),
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Unable to reach EcoBot server proxy.',
    };
  }
}
