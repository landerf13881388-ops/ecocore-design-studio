import { describe, expect, it } from 'vitest';
import { resolveEcoBotVisorPose } from './EcoBotChatPanel';
import type { EcoBotActivityItem } from '../engine/agent/types';

function makeActivity(
  overrides: Partial<EcoBotActivityItem> & Pick<EcoBotActivityItem, 'category'>,
): EcoBotActivityItem {
  return {
    id: overrides.id ?? 'a1',
    turnId: overrides.turnId ?? 't1',
    category: overrides.category,
    label: overrides.label ?? 'Working',
    status: overrides.status ?? 'running',
    startedAt: overrides.startedAt ?? 1,
  };
}

describe('resolveEcoBotVisorPose', () => {
  it('stays in rest pose whenever EcoBot is idle, done, or errored', () => {
    const activity = makeActivity({ category: 'code', status: 'success' });
    expect(
      resolveEcoBotVisorPose({
        state: 'idle',
        activeTurnId: 't1',
        activities: [activity],
        statusText: 'EcoCode ready',
      }),
    ).toBe('rest');
    expect(
      resolveEcoBotVisorPose({
        state: 'done',
        activeTurnId: 't1',
        activities: [activity],
        statusText: 'Done',
      }),
    ).toBe('rest');
    expect(
      resolveEcoBotVisorPose({
        state: 'error',
        activeTurnId: 't1',
        activities: [activity],
        statusText: 'Failed',
      }),
    ).toBe('rest');
  });

  it('maps active tool categories to their exact OLED work poses', () => {
    for (const [category, expected] of [
      ['design', 'design'],
      ['motion', 'ecomotion'],
      ['ecoflow', 'ecoflow'],
      ['code', 'code'],
    ] as const) {
      expect(
        resolveEcoBotVisorPose({
          state: 'working',
          activeTurnId: 't1',
          activities: [makeActivity({ category, status: 'running' })],
          statusText: '',
        }),
      ).toBe(expected);
    }
  });

  it('prefers the currently running domain tool over an earlier finished one', () => {
    expect(
      resolveEcoBotVisorPose({
        state: 'working',
        activeTurnId: 't1',
        activities: [
          makeActivity({ id: 'a1', category: 'design', status: 'success' }),
          makeActivity({ id: 'a2', category: 'code', status: 'running' }),
        ],
        statusText: '',
      }),
    ).toBe('code');
  });

  it('keeps the latest domain pose while running generic inspect/model steps', () => {
    expect(
      resolveEcoBotVisorPose({
        state: 'inspecting',
        activeTurnId: 't1',
        activities: [
          makeActivity({ id: 'a1', category: 'motion', status: 'success' }),
          makeActivity({ id: 'a2', category: 'inspect', status: 'running' }),
        ],
        statusText: 'Inspecting canvas…',
      }),
    ).toBe('ecomotion');
  });

  it('ignores activities from previous turns and falls back to live status text', () => {
    expect(
      resolveEcoBotVisorPose({
        state: 'thinking',
        activeTurnId: 't2',
        activities: [makeActivity({ turnId: 't1', category: 'code', status: 'success' })],
        statusText: 'در حال ساخت انیمیشن...',
      }),
    ).toBe('ecomotion');
  });

  it('returns rest when active but no domain tool or hint is present yet', () => {
    expect(
      resolveEcoBotVisorPose({
        state: 'thinking',
        activeTurnId: 't2',
        activities: [],
        statusText: 'Thinking…',
      }),
    ).toBe('rest');
  });

  it('treats downloading as an active visor mood', () => {
    expect(
      resolveEcoBotVisorPose({
        state: 'downloading',
        activeTurnId: 't3',
        activities: [makeActivity({ turnId: 't3', category: 'design', status: 'running' })],
        statusText: 'Downloading Smart Subject model… 45%',
      }),
    ).toBe('design');
  });
});
