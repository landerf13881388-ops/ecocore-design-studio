import { invoke } from '@tauri-apps/api/core';
import type { EcoBotStateSnapshot } from '../engine/agent/types';
import { isTauriRuntime } from './native-project-file';

export interface DesktopNotificationPayload {
  readonly title: string;
  readonly body: string;
  readonly icon?: string;
  readonly tag?: string;
}

export interface EcoBotNotificationCursor {
  readonly busy: boolean;
  readonly msgCount: number;
  readonly lastMsgId: string | null;
  readonly pendingApprovalId: string | null;
}

/**
 * Returns true when the app window is hidden (minimized, tab switched, etc.)
 * or does not currently have OS keyboard/window focus.
 */
export function isAppWindowInactive(
  doc: Pick<Document, 'hidden' | 'hasFocus'> | undefined = typeof document !== 'undefined'
    ? document
    : undefined,
): boolean {
  if (!doc) return false;
  if (doc.hidden) return true;
  if (typeof doc.hasFocus === 'function' && !doc.hasFocus()) return true;
  return false;
}

/**
 * Collapses markdown syntax and excess whitespace so desktop notification
 * bodies stay short, readable, and single-line friendly.
 */
export function truncateNotificationText(raw: string, maxLength = 140): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

/**
 * Computes whether a transition in EcoBot state should trigger a background
 * desktop notification (without spamming on streaming token chunks or user messages).
 */
export function resolveEcoBotBackgroundNotification(
  prev: EcoBotNotificationCursor,
  next: EcoBotStateSnapshot,
  iconUrl?: string,
): DesktopNotificationPayload | null {
  const icon = iconUrl ? { icon: iconUrl } : {};
  const nextPendingId = next.pendingApproval?.id ?? null;

  if (nextPendingId !== null && nextPendingId !== prev.pendingApprovalId) {
    const reason = next.pendingApproval?.reason?.trim() || 'Approval needed to continue.';
    return {
      title: 'EcoBot — Approval Needed',
      body: truncateNotificationText(reason),
      tag: `ecobot-approval-${nextPendingId}`,
      ...icon,
    };
  }

  const nowBusy = next.activeTurnId !== null;
  const lastMsg = next.messages.length > 0 ? next.messages[next.messages.length - 1]! : null;
  const finishedTurn = prev.busy && !nowBusy;
  const arrivedWhileIdle =
    !nowBusy &&
    lastMsg !== null &&
    lastMsg.role !== 'user' &&
    lastMsg.streaming !== true &&
    (next.messages.length > prev.msgCount || lastMsg.id !== prev.lastMsgId);

  if (!finishedTurn && !arrivedWhileIdle) {
    return null;
  }

  if (lastMsg && lastMsg.role !== 'user') {
    if (lastMsg.aborted) {
      return null;
    }
    if (lastMsg.failed) {
      const errBody =
        lastMsg.errorText?.trim() || next.lastError?.trim() || 'EcoBot encountered an error.';
      return {
        title: 'EcoBot — Error',
        body: truncateNotificationText(errBody),
        tag: `ecobot-msg-${lastMsg.id}`,
        ...icon,
      };
    }
    if (lastMsg.pausedAtStepLimit) {
      const snippet = lastMsg.text?.trim() || 'Paused at step limit. Return to continue.';
      return {
        title: 'EcoBot — Paused',
        body: truncateNotificationText(snippet),
        tag: `ecobot-msg-${lastMsg.id}`,
        ...icon,
      };
    }
    const text = lastMsg.text?.trim();
    return {
      title: 'EcoBot',
      body: text ? truncateNotificationText(text) : 'Task completed.',
      tag: `ecobot-msg-${lastMsg.id}`,
      ...icon,
    };
  }

  if (finishedTurn) {
    if (next.lastError?.trim()) {
      return {
        title: 'EcoBot — Error',
        body: truncateNotificationText(next.lastError),
        tag: `ecobot-error-${Date.now()}`,
        ...icon,
      };
    }
    return {
      title: 'EcoBot',
      body: 'Task completed.',
      tag: 'ecobot-done',
      ...icon,
    };
  }

  return null;
}

interface NotificationCtorLike {
  readonly permission: NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
  new (title: string, options?: NotificationOptions): {
    onclick: ((this: unknown, ev: Event) => unknown) | null;
    close(): void;
  };
}

function getNotificationApi(): NotificationCtorLike | null {
  if (typeof globalThis === 'undefined') return null;
  const ctor = (globalThis as { Notification?: NotificationCtorLike }).Notification;
  return typeof ctor === 'function' ? ctor : null;
}

/**
 * Politely requests desktop notification permission during a user gesture
 * (e.g. when the user sends a prompt to EcoBot).
 */
export function requestDesktopNotificationPermission(
  api: NotificationCtorLike | null = getNotificationApi(),
): void {
  if (!api || api.permission !== 'default') return;
  try {
    void api.requestPermission().catch(() => {});
  } catch {
    // Ignore permission errors in restricted environments.
  }
}

/**
 * Shows a native OS/WebView2 notification with the app icon only when the
 * user is currently away from the app window and permission is granted.
 */
export function sendDesktopNotification(
  payload: DesktopNotificationPayload,
  deps: {
    readonly api?: NotificationCtorLike | null;
    readonly inactive?: boolean;
    readonly isTauri?: boolean;
    readonly invoker?: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
    readonly onFocus?: () => void;
  } = {},
): boolean {
  const inactive = deps.inactive ?? isAppWindowInactive();
  if (!inactive) return false;

  const runningInTauri = deps.isTauri ?? isTauriRuntime();
  if (runningInTauri) {
    try {
      const call = deps.invoker ?? invoke;
      void call('native_notify', {
        title: payload.title,
        body: payload.body,
      }).catch(() => {
        // Ignore native toast dispatch failures.
      });
      return true;
    } catch {
      // Fall through to Web Notification API if available.
    }
  }

  const api = deps.api === undefined ? getNotificationApi() : deps.api;
  if (!api || api.permission !== 'granted') return false;
  try {
    const note = new api(payload.title, {
      body: payload.body,
      ...(payload.icon ? { icon: payload.icon } : {}),
      ...(payload.tag ? { tag: payload.tag } : {}),
    });
    note.onclick = () => {
      try {
        if (deps.onFocus) {
          deps.onFocus();
        } else if (typeof window !== 'undefined' && typeof window.focus === 'function') {
          window.focus();
        }
        note.close();
      } catch {
        // Ignore focus errors.
      }
    };
    return true;
  } catch {
    return false;
  }
}
