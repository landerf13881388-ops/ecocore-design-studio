import type {
  EcoBotActivityItem,
  EcoBotMessage,
  EcoBotModelHistoryItem,
} from '../engine/agent/types';

export interface EcoBotChatSession {
  readonly id: string;
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly messages: readonly EcoBotMessage[];
  readonly activities: readonly EcoBotActivityItem[];
  readonly modelHistory: readonly EcoBotModelHistoryItem[];
  readonly lastMutatedTurnId: string | null;
}

export interface EcoBotChatSessionSummary {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: number;
  readonly messageCount: number;
}

const SESSIONS_STORAGE_KEY = 'studio.ecobot.sessions.v1';
const MAX_SAVED_SESSIONS = 25;

export function createEcoBotSessionId(): string {
  return `ebchat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function deriveEcoBotSessionTitle(messages: readonly EcoBotMessage[]): string {
  const firstUser = messages.find((m) => m.role === 'user' && m.text.trim().length > 0);
  if (firstUser === undefined) return 'New chat';
  const normalized = firstUser.text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= 44) return normalized;
  return `${normalized.slice(0, 43)}…`;
}

function stripLargeImagesForStorage(
  history: readonly EcoBotModelHistoryItem[],
): EcoBotModelHistoryItem[] {
  return history.map((item) => {
    if (item.role === 'user' && item.images !== undefined) {
      return { role: 'user', text: item.text };
    }
    if (item.role === 'tool') {
      return {
        role: 'tool',
        results: item.results.map(({ image: _img, ...rest }) => rest),
      };
    }
    return item;
  });
}

export function loadEcoBotSessions(): EcoBotChatSession[] {
  try {
    const raw = window.localStorage.getItem(SESSIONS_STORAGE_KEY);
    if (raw === null) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: EcoBotChatSession[] = [];
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue;
      const obj = item as Partial<EcoBotChatSession>;
      if (typeof obj.id !== 'string' || !Array.isArray(obj.messages)) continue;
      valid.push({
        id: obj.id,
        title: typeof obj.title === 'string' && obj.title.length > 0 ? obj.title : 'Chat',
        createdAt: typeof obj.createdAt === 'number' ? obj.createdAt : Date.now(),
        updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : Date.now(),
        messages: obj.messages.map((m) => ({ ...m, streaming: false })),
        activities: Array.isArray(obj.activities) ? obj.activities : [],
        modelHistory: Array.isArray(obj.modelHistory) ? obj.modelHistory : [],
        lastMutatedTurnId:
          typeof obj.lastMutatedTurnId === 'string' ? obj.lastMutatedTurnId : null,
      });
    }
    return valid
      .filter((s) => s.messages.length > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SAVED_SESSIONS);
  } catch {
    return [];
  }
}

export function saveEcoBotSessions(sessions: readonly EcoBotChatSession[]): void {
  try {
    const compact = sessions
      .filter((s) => s.messages.length > 0)
      .slice(0, MAX_SAVED_SESSIONS)
      .map((s) => ({
        ...s,
        messages: s.messages.map((m) => ({ ...m, streaming: false })),
        modelHistory: stripLargeImagesForStorage(s.modelHistory),
      }));
    window.localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

export function upsertEcoBotSession(
  sessions: readonly EcoBotChatSession[],
  nextSession: EcoBotChatSession,
): EcoBotChatSession[] {
  if (nextSession.messages.length === 0) {
    return [...sessions];
  }
  const existing = sessions.find((s) => s.id === nextSession.id);
  const merged: EcoBotChatSession = {
    ...nextSession,
    createdAt: existing?.createdAt ?? nextSession.createdAt,
    title: deriveEcoBotSessionTitle(nextSession.messages),
  };
  const rest = sessions.filter((s) => s.id !== nextSession.id);
  return [merged, ...rest].slice(0, MAX_SAVED_SESSIONS);
}

export function deleteEcoBotSession(
  sessions: readonly EcoBotChatSession[],
  sessionId: string,
): EcoBotChatSession[] {
  return sessions.filter((s) => s.id !== sessionId);
}

export function toEcoBotSessionSummaries(
  sessions: readonly EcoBotChatSession[],
): EcoBotChatSessionSummary[] {
  return sessions.map((s) => ({
    id: s.id,
    title: s.title,
    updatedAt: s.updatedAt,
    messageCount: s.messages.length,
  }));
}
