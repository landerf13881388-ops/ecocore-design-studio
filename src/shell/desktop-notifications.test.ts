import { describe, expect, it, vi } from 'vitest';
import type { EcoBotMessage, EcoBotStateSnapshot } from '../engine/agent/types';
import { DEFAULT_ECOBOT_CONFIG } from '../engine/agent/types';
import {
  isAppWindowInactive,
  requestDesktopNotificationPermission,
  resolveEcoBotBackgroundNotification,
  sendDesktopNotification,
  truncateNotificationText,
  type EcoBotNotificationCursor,
} from './desktop-notifications';

function makeSnapshot(overrides: Partial<EcoBotStateSnapshot> = {}): EcoBotStateSnapshot {
  return {
    config: DEFAULT_ECOBOT_CONFIG,
    state: 'idle',
    statusText: '',
    activeTurnId: null,
    messages: [],
    activities: [],
    pendingApproval: null,
    lastError: null,
    lastMutatedTurnId: null,
    ...overrides,
  };
}

function makeMsg(overrides: Partial<EcoBotMessage> = {}): EcoBotMessage {
  return {
    id: 'm1',
    turnId: 't1',
    role: 'assistant',
    text: 'Done updating the hero section.',
    createdAt: 1,
    ...overrides,
  };
}

const EMPTY_CURSOR: EcoBotNotificationCursor = {
  busy: false,
  msgCount: 0,
  lastMsgId: null,
  pendingApprovalId: null,
};

describe('desktop-notifications', () => {
  it('detects inactive windows from hidden or lost focus', () => {
    expect(isAppWindowInactive({ hidden: true, hasFocus: () => true })).toBe(true);
    expect(isAppWindowInactive({ hidden: false, hasFocus: () => false })).toBe(true);
    expect(isAppWindowInactive({ hidden: false, hasFocus: () => true })).toBe(false);
  });

  it('truncates and cleans markdown noise in notification body', () => {
    expect(truncateNotificationText('**Done!**\n```ts\nconst x = 1;\n```\n`ok`')).toBe(
      'Done! [code] ok',
    );
    const long = 'a'.repeat(180);
    const trimmed = truncateNotificationText(long, 50);
    expect(trimmed.length).toBeLessThanOrEqual(50);
    expect(trimmed.endsWith('…')).toBe(true);
  });

  it('notifies when an EcoBot turn finishes with an assistant reply', () => {
    const snap = makeSnapshot({
      activeTurnId: null,
      messages: [makeMsg({ id: 'm2', text: 'I finished aligning **all** cards.' })],
    });
    const note = resolveEcoBotBackgroundNotification(
      { busy: true, msgCount: 1, lastMsgId: 'm1', pendingApprovalId: null },
      snap,
      '/app-icon.png',
    );
    expect(note).toEqual({
      title: 'EcoBot',
      body: 'I finished aligning all cards.',
      tag: 'ecobot-msg-m2',
      icon: '/app-icon.png',
    });
  });

  it('notifies on approval request, errors, and idle assistant messages, but skips aborted/streaming/user', () => {
    const approvalSnap = makeSnapshot({
      activeTurnId: 't2',
      pendingApproval: {
        id: 'apr-1',
        turnId: 't2',
        call: { id: 'c1', name: 'delete_nodes', args: {} },
        reason: 'Delete 3 layers?',
      },
    });
    expect(resolveEcoBotBackgroundNotification(EMPTY_CURSOR, approvalSnap, '/icon.png')).toMatchObject({
      title: 'EcoBot — Approval Needed',
      body: 'Delete 3 layers?',
      icon: '/icon.png',
    });

    const errSnap = makeSnapshot({
      messages: [makeMsg({ id: 'm3', failed: true, errorText: 'Network offline' })],
    });
    expect(
      resolveEcoBotBackgroundNotification({ ...EMPTY_CURSOR, busy: true }, errSnap),
    ).toMatchObject({ title: 'EcoBot — Error', body: 'Network offline' });

    const abortedSnap = makeSnapshot({
      messages: [makeMsg({ id: 'm4', aborted: true, text: 'Stopped' })],
    });
    expect(
      resolveEcoBotBackgroundNotification({ ...EMPTY_CURSOR, busy: true }, abortedSnap),
    ).toBeNull();

    const streamingSnap = makeSnapshot({
      activeTurnId: 't3',
      messages: [makeMsg({ id: 'm5', streaming: true, text: 'Working...' })],
    });
    expect(resolveEcoBotBackgroundNotification(EMPTY_CURSOR, streamingSnap)).toBeNull();

    const userSnap = makeSnapshot({
      messages: [makeMsg({ id: 'm6', role: 'user', text: 'Hi EcoBot' })],
    });
    expect(resolveEcoBotBackgroundNotification(EMPTY_CURSOR, userSnap)).toBeNull();
  });

  it('sends Notification only when inactive and permission is granted, and focuses on click', () => {
    let lastTitle = '';
    let lastOpts: NotificationOptions | undefined;
    const closeSpy = vi.fn();
    const focusSpy = vi.fn();
    let instance: { onclick: ((this: unknown, ev: Event) => unknown) | null; close(): void } | null =
      null;

    class MockNotification {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
      onclick: ((this: unknown, ev: Event) => unknown) | null = null;
      close = closeSpy;
      constructor(title: string, options?: NotificationOptions) {
        lastTitle = title;
        lastOpts = options;
        instance = this;
      }
    }

    // Focused window -> suppressed
    expect(
      sendDesktopNotification(
        { title: 'EcoBot', body: 'Done', icon: '/icon.png' },
        { api: MockNotification, inactive: false, onFocus: focusSpy },
      ),
    ).toBe(false);
    expect(lastTitle).toBe('');

    // Inactive window + granted -> emitted with icon
    expect(
      sendDesktopNotification(
        { title: 'EcoBot', body: 'Done', icon: '/icon.png', tag: 't1' },
        { api: MockNotification, inactive: true, onFocus: focusSpy },
      ),
    ).toBe(true);
    expect(lastTitle).toBe('EcoBot');
    expect(lastOpts).toEqual({ body: 'Done', icon: '/icon.png', tag: 't1' });

    instance!.onclick?.call(instance, {} as Event);
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // Permission default -> requestPermission invoked once
    MockNotification.permission = 'default';
    requestDesktopNotificationPermission(MockNotification);
    expect(MockNotification.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('invokes native_notify directly in Tauri runtime without requiring browser permission', () => {
    const invokeSpy = vi.fn(async () => true);
    expect(
      sendDesktopNotification(
        { title: 'EcoBot', body: 'تمام شد', icon: '/icon.png' },
        { isTauri: true, invoker: invokeSpy, inactive: false },
      ),
    ).toBe(false);
    expect(invokeSpy).not.toHaveBeenCalled();

    expect(
      sendDesktopNotification(
        { title: 'EcoBot', body: 'تمام شد', icon: '/icon.png' },
        { isTauri: true, invoker: invokeSpy, inactive: true, api: null },
      ),
    ).toBe(true);
    expect(invokeSpy).toHaveBeenCalledWith('native_notify', {
      title: 'EcoBot',
      body: 'تمام شد',
    });
  });
});
