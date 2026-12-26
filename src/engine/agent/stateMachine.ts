import {
  DEFAULT_ECOBOT_CONFIG,
  type EcoBotActivityItem,
  type EcoBotConfig,
  type EcoBotLanguage,
  type EcoBotMessage,
  type EcoBotPendingApproval,
  type EcoBotState,
  type EcoBotStateSnapshot,
  type EcoBotToolDeclaration,
} from './types';

export type EcoBotStateListener = (snapshot: EcoBotStateSnapshot) => void;

export function resolveEffectiveLanguage(
  _configured: EcoBotLanguage,
  _sampleText?: string,
): 'fa' | 'en' {
  // Studio UI chrome stays consistently in English until app-wide i18n is added;
  // the AI model itself still replies naturally in whatever language the user writes.
  return 'en';
}

export function getDefaultStatusText(state: EcoBotState, _lang: 'fa' | 'en' = 'en'): string {
  switch (state) {
    case 'off':
      return 'Off';
    case 'idle':
      return 'Ready';
    case 'listening':
      return 'Listening...';
    case 'thinking':
      return 'Thinking...';
    case 'downloading':
      return 'Downloading...';
    case 'working':
      return 'Working...';
    case 'inspecting':
      return 'Inspecting...';
    case 'done':
      return 'Done';
    case 'error':
      return 'Error';
  }
}

export function stateForTool(tool: EcoBotToolDeclaration): EcoBotState {
  if (tool.category === 'inspect' || tool.category === 'present') {
    return 'inspecting';
  }
  return 'working';
}

export function labelForTool(tool: EcoBotToolDeclaration, _lang: 'fa' | 'en' = 'en'): string {
  return tool.runningLabelEn;
}

function dedupeById<T extends { readonly id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    let candidate = item.id;
    if (seen.has(candidate)) {
      let suffix = 2;
      while (seen.has(`${item.id}_${suffix}`)) {
        suffix += 1;
      }
      candidate = `${item.id}_${suffix}`;
      seen.add(candidate);
      out.push({ ...item, id: candidate });
    } else {
      seen.add(candidate);
      out.push(item);
    }
  }
  return out;
}

function ensureUniqueItem<T extends { readonly id: string }>(
  existing: readonly T[],
  incoming: T,
): T {
  const used = new Set(existing.map((entry) => entry.id));
  if (!used.has(incoming.id)) return incoming;
  let suffix = 2;
  while (used.has(`${incoming.id}_${suffix}`)) {
    suffix += 1;
  }
  return { ...incoming, id: `${incoming.id}_${suffix}` };
}

/**
 * Reactive Single-Source-of-Truth state store for EcoBot.
 * Drives both the live Chat Drawer and the bottom Digital-Eye Companion UI.
 */
export class EcoBotStateStore {
  private snapshot: EcoBotStateSnapshot;
  private readonly listeners = new Set<EcoBotStateListener>();

  constructor(initialConfig: Partial<EcoBotConfig> = {}) {
    const config: EcoBotConfig = {
      ...DEFAULT_ECOBOT_CONFIG,
      ...initialConfig,
    };
    const initialState: EcoBotState = config.enabled ? 'idle' : 'off';
    const lang = resolveEffectiveLanguage(config.language);
    this.snapshot = {
      config,
      state: initialState,
      statusText: getDefaultStatusText(initialState, lang),
      activeTurnId: null,
      messages: [],
      activities: [],
      pendingApproval: null,
      lastError: null,
      lastMutatedTurnId: null,
    };
  }

  getSnapshot(): EcoBotStateSnapshot {
    return this.snapshot;
  }

  subscribe(listener: EcoBotStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(next: EcoBotStateSnapshot): void {
    this.snapshot = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }

  updateConfig(patch: Partial<EcoBotConfig>): EcoBotConfig {
    const nextConfig: EcoBotConfig = {
      ...this.snapshot.config,
      ...patch,
      maxSteps:
        patch.maxSteps !== undefined
          ? Math.max(1, Math.min(120, Math.round(patch.maxSteps)))
          : this.snapshot.config.maxSteps,
    };
    const lang = resolveEffectiveLanguage(nextConfig.language);
    let nextState = this.snapshot.state;
    let nextStatus = this.snapshot.statusText;
    if (!nextConfig.enabled) {
      nextState = 'off';
      nextStatus = getDefaultStatusText('off', lang);
    } else if (this.snapshot.state === 'off') {
      nextState = 'idle';
      nextStatus = getDefaultStatusText('idle', lang);
    }
    this.emit({
      ...this.snapshot,
      config: nextConfig,
      state: nextState,
      statusText: nextStatus,
      pendingApproval: nextConfig.enabled ? this.snapshot.pendingApproval : null,
    });
    return nextConfig;
  }

  setEnabled(enabled: boolean): void {
    this.updateConfig({ enabled });
  }

  setMood(state: EcoBotState, customStatusText?: string, sampleText?: string): void {
    if (!this.snapshot.config.enabled && state !== 'off') return;
    const lang = resolveEffectiveLanguage(this.snapshot.config.language, sampleText);
    this.emit({
      ...this.snapshot,
      state,
      statusText: customStatusText ?? getDefaultStatusText(state, lang),
      ...(state !== 'error' ? { lastError: null } : {}),
    });
  }

  setError(message: string): void {
    this.emit({
      ...this.snapshot,
      state: this.snapshot.config.enabled ? 'error' : 'off',
      statusText: message,
      lastError: message,
      activeTurnId: null,
      pendingApproval: null,
    });
  }

  setActiveTurn(turnId: string | null): void {
    this.emit({
      ...this.snapshot,
      activeTurnId: turnId,
    });
  }

  addMessage(message: EcoBotMessage): void {
    const safeMsg = ensureUniqueItem(this.snapshot.messages, message);
    this.emit({
      ...this.snapshot,
      messages: [...this.snapshot.messages, safeMsg],
    });
  }

  updateMessage(
    messageId: string,
    updater: (prev: EcoBotMessage) => EcoBotMessage,
  ): void {
    let changed = false;
    const nextMessages = this.snapshot.messages.map((msg) => {
      if (msg.id !== messageId) return msg;
      changed = true;
      return updater(msg);
    });
    if (!changed) return;
    this.emit({
      ...this.snapshot,
      messages: nextMessages,
    });
  }

  addActivity(activity: EcoBotActivityItem): void {
    const safeAct = ensureUniqueItem(this.snapshot.activities, activity);
    this.emit({
      ...this.snapshot,
      activities: [...this.snapshot.activities, safeAct],
    });
  }

  updateActivity(
    activityId: string,
    updater: (prev: EcoBotActivityItem) => EcoBotActivityItem,
  ): void {
    let changed = false;
    const nextActivities = this.snapshot.activities.map((act) => {
      if (act.id !== activityId) return act;
      changed = true;
      return updater(act);
    });
    if (!changed) return;
    this.emit({
      ...this.snapshot,
      activities: nextActivities,
    });
  }

  setPendingApproval(pending: EcoBotPendingApproval | null): void {
    this.emit({
      ...this.snapshot,
      pendingApproval: pending,
    });
  }

  setLastMutatedTurnId(turnId: string | null): void {
    this.emit({
      ...this.snapshot,
      lastMutatedTurnId: turnId,
    });
  }

  clearConversation(): void {
    const lang = resolveEffectiveLanguage(this.snapshot.config.language);
    const nextState: EcoBotState = this.snapshot.config.enabled ? 'idle' : 'off';
    this.emit({
      ...this.snapshot,
      state: nextState,
      statusText: getDefaultStatusText(nextState, lang),
      activeTurnId: null,
      messages: [],
      activities: [],
      pendingApproval: null,
      lastError: null,
      lastMutatedTurnId: null,
    });
  }

  restoreConversation(payload: {
    readonly messages: readonly EcoBotMessage[];
    readonly activities: readonly EcoBotActivityItem[];
    readonly lastMutatedTurnId?: string | null;
  }): void {
    const lang = resolveEffectiveLanguage(this.snapshot.config.language);
    const nextState: EcoBotState = this.snapshot.config.enabled ? 'idle' : 'off';
    this.emit({
      ...this.snapshot,
      state: nextState,
      statusText: getDefaultStatusText(nextState, lang),
      activeTurnId: null,
      messages: dedupeById(payload.messages),
      activities: dedupeById(payload.activities),
      pendingApproval: null,
      lastError: null,
      lastMutatedTurnId: payload.lastMutatedTurnId ?? null,
    });
  }

  /** Removes a turn and all subsequent messages/activities (used by Edit & Retry). */
  truncateFromTurn(turnId: string): boolean {
    const firstMsgIdx = this.snapshot.messages.findIndex((m) => m.turnId === turnId);
    if (firstMsgIdx < 0) return false;
    const keptMessages = this.snapshot.messages.slice(0, firstMsgIdx);
    const keptTurnIds = new Set(keptMessages.map((m) => m.turnId));
    const keptActivities = this.snapshot.activities.filter((a) => keptTurnIds.has(a.turnId));
    const lang = resolveEffectiveLanguage(this.snapshot.config.language);
    const nextState: EcoBotState = this.snapshot.config.enabled ? 'idle' : 'off';
    const nextLastMutated =
      this.snapshot.lastMutatedTurnId !== null && keptTurnIds.has(this.snapshot.lastMutatedTurnId)
        ? this.snapshot.lastMutatedTurnId
        : null;
    this.emit({
      ...this.snapshot,
      state: nextState,
      statusText: getDefaultStatusText(nextState, lang),
      activeTurnId: null,
      messages: keptMessages,
      activities: keptActivities,
      pendingApproval: null,
      lastError: null,
      lastMutatedTurnId: nextLastMutated,
    });
    return true;
  }
}
