import { describe, expect, it } from 'vitest';
import {
  DEFAULT_UPDATE_REPOSITORY,
  compareVersions,
  createUpdateInstallCoordinator,
  normalizeReleaseNotes,
  parseReleaseNotesBlocks,
  readCurrentAppVersion,
  readUpdateRepository,
  selectAvailableUpdate,
  selectCurrentReleaseSummary,
  type AvailableAppUpdate,
  type UpdateDownloadEvent,
  type UpdateInstallState,
} from './app-updater';

describe('app-updater', () => {
  it('compares stable and prerelease semver tags accurately', () => {
    expect(compareVersions('v0.2.0', '0.1.0')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0', 'v0.1.0')).toBe(0);
    expect(compareVersions('0.1.0', '0.1.0-beta.2')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0-beta.10', '0.1.0-beta.2')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0-beta.1', '0.1.0-beta.1')).toBe(0);
    expect(compareVersions('0.1.0-alpha.1', '0.2.0')).toBeLessThan(0);
  });

  it('picks the highest newer non-draft release with a Windows installer exe', () => {
    const releases = [
      {
        tag_name: 'v0.3.0',
        draft: true,
        prerelease: false,
        html_url: 'https://github.com/acme/studio/releases/tag/v0.3.0',
        assets: [
          {
            name: 'EcoCore-Setup.exe',
            browser_download_url: 'https://github.com/acme/studio/releases/download/v0.3.0/EcoCore-Setup.exe',
          },
        ],
      },
      {
        tag_name: 'v0.2.0-beta.2',
        draft: false,
        prerelease: true,
        html_url: 'https://github.com/acme/studio/releases/tag/v0.2.0-beta.2',
        published_at: '2026-12-24T12:00:00Z',
        assets: [
          {
            name: 'app-portable.zip',
            browser_download_url: 'https://github.com/acme/studio/releases/download/v0.2.0-beta.2/app-portable.zip',
          },
          {
            name: 'EcoCore Design Studio_0.2.0-beta.2_x64-setup.exe',
            browser_download_url:
              'https://github.com/acme/studio/releases/download/v0.2.0-beta.2/EcoCore_0.2.0-beta.2_x64-setup.exe',
          },
        ],
      },
      {
        tag_name: 'v0.1.0',
        draft: false,
        prerelease: false,
        html_url: 'https://github.com/acme/studio/releases/tag/v0.1.0',
        assets: [
          {
            name: 'EcoCore_0.1.0_x64-setup.exe',
            browser_download_url: 'https://github.com/acme/studio/releases/download/v0.1.0/EcoCore_0.1.0_x64-setup.exe',
          },
        ],
      },
    ];

    const found = selectAvailableUpdate(releases, '0.1.0');
    expect(found).not.toBeNull();
    expect(found?.tagName).toBe('v0.2.0-beta.2');
    expect(found?.version).toBe('0.2.0-beta.2');
    expect(found?.installerFileName).toBe('EcoCore Design Studio_0.2.0-beta.2_x64-setup.exe');
    expect(selectAvailableUpdate(releases, '0.2.0-beta.2')).toBeNull();
    expect(selectAvailableUpdate(releases, '0.2.0')).toBeNull();
  });

  it('ignores releases without a valid https exe installer', () => {
    const releases = [
      {
        tag_name: 'v0.5.0',
        draft: false,
        assets: [
          {
            name: 'source.zip',
            browser_download_url: 'https://github.com/acme/studio/releases/download/v0.5.0/source.zip',
          },
          {
            name: 'insecure.exe',
            browser_download_url: 'http://github.com/acme/studio/releases/download/v0.5.0/insecure.exe',
          },
        ],
      },
    ];
    expect(selectAvailableUpdate(releases, '0.1.0')).toBeNull();
  });

  it('falls back to the real public GitHub repo and strips leading v from version', () => {
    expect(readUpdateRepository()).toBe(DEFAULT_UPDATE_REPOSITORY);
    expect(readCurrentAppVersion().startsWith('v')).toBe(false);
    expect(readCurrentAppVersion().length).toBeGreaterThan(0);
  });

  it('extracts and parses GitHub release notes safely into blocks', () => {
    const releases = [
      {
        tag_name: 'v0.2.0',
        draft: false,
        html_url: 'https://github.com/acme/studio/releases/tag/v0.2.0',
        body: '## Highlights\r\n\r\n- Faster image rendering\r\n- Fixed Present close dialog\r\n\r\nInstall to upgrade.',
        assets: [
          {
            name: 'EcoCore_0.2.0_x64-setup.exe',
            browser_download_url: 'https://github.com/acme/studio/releases/download/v0.2.0/EcoCore_0.2.0_x64-setup.exe',
          },
        ],
      },
    ];
    const found = selectAvailableUpdate(releases, '0.1.0');
    expect(found?.releaseNotes).toContain('## Highlights');
    expect(normalizeReleaseNotes('   \r\n  ')).toBeNull();

    const blocks = parseReleaseNotesBlocks(found?.releaseNotes ?? '');
    expect(blocks).toEqual([
      { kind: 'heading', text: 'Highlights' },
      { kind: 'list', items: ['Faster image rendering', 'Fixed Present close dialog'] },
      { kind: 'paragraph', text: 'Install to upgrade.' },
    ]);

    const currentSummary = selectCurrentReleaseSummary(releases, '0.2.0');
    expect(currentSummary?.tagName).toBe('v0.2.0');
    expect(currentSummary?.releaseNotes).toContain('Faster image rendering');
  });

  it('deduplicates concurrent installs across surfaces and blocks double launches', async () => {
    const sampleUpdate: AvailableAppUpdate = {
      version: '0.2.0',
      tagName: 'v0.2.0',
      releaseUrl: 'https://github.com/acme/studio/releases/tag/v0.2.0',
      installerUrl: 'https://github.com/acme/studio/releases/download/v0.2.0/EcoCore_0.2.0_x64-setup.exe',
      installerFileName: 'EcoCore_0.2.0_x64-setup.exe',
      publishedAt: '2026-12-25T08:00:00Z',
      releaseNotes: '- Fixed duplicate downloads',
    };

    let invokeCount = 0;
    const controls: {
      emitEvent: ((event: UpdateDownloadEvent) => void) | null;
      finishDownload: (() => void) | null;
      failDownload: ((error: Error) => void) | null;
    } = {
      emitEvent: null,
      finishDownload: null,
      failDownload: null,
    };

    const coordinator = createUpdateInstallCoordinator((_update, onEvent) => {
      invokeCount += 1;
      controls.emitEvent = onEvent;
      return new Promise<void>((resolve, reject) => {
        controls.finishDownload = resolve;
        controls.failDownload = reject;
      });
    });

    const settingsEvents: UpdateInstallState[] = [];
    const badgeEvents: UpdateInstallState[] = [];
    const unsubSettings = coordinator.subscribe((s) => settingsEvents.push(s));
    const unsubBadge = coordinator.subscribe((s) => badgeEvents.push(s));

    // Clicking Settings AND UpdateBadge at the same time runs only ONE download.
    const first = coordinator.startInstall(sampleUpdate);
    const second = coordinator.startInstall(sampleUpdate);
    expect(invokeCount).toBe(1);
    expect(first).toBe(second);

    controls.emitEvent?.({ kind: 'progress', downloaded: 50, total: 100 });
    expect(settingsEvents[settingsEvents.length - 1]?.progressPct).toBe(50);
    expect(badgeEvents[badgeEvents.length - 1]?.progressPct).toBe(50);

    // Simulated failure allows a clean retry.
    controls.failDownload?.(new Error('Network interrupted'));
    await first;
    expect(coordinator.getState().phase).toBe('error');
    expect(coordinator.getState().errorMsg).toContain('Network interrupted');

    const retry = coordinator.startInstall(sampleUpdate);
    expect(invokeCount).toBe(2);
    controls.emitEvent?.({ kind: 'launching' });
    controls.finishDownload?.();
    await retry;
    expect(coordinator.getState().phase).toBe('launching');

    // Once launched, clicking again must NOT download or launch a second installer.
    await coordinator.startInstall(sampleUpdate);
    expect(invokeCount).toBe(2);

    unsubSettings();
    unsubBadge();
  });

  it('relaunches a cached installer without re-downloading and falls back cleanly if missing', async () => {
    const sampleUpdate: AvailableAppUpdate = {
      version: '0.2.12',
      tagName: 'v0.2.12',
      releaseUrl: 'https://github.com/acme/studio/releases/tag/v0.2.12',
      installerUrl: 'https://github.com/acme/studio/releases/download/v0.2.12/EcoCore_0.2.12_x64-setup.exe',
      installerFileName: 'EcoCore_0.2.12_x64-setup.exe',
      publishedAt: '2026-12-28T10:00:00Z',
      releaseNotes: '- Added Install Update button',
    };

    let downloadCount = 0;
    let relaunchCount = 0;
    let relaunchResult: boolean | Error = true;

    const coordinator = createUpdateInstallCoordinator(
      async (_update, onEvent) => {
        downloadCount += 1;
        onEvent({ kind: 'progress', downloaded: 100, total: 100 });
        onEvent({ kind: 'launching' });
      },
      async () => {
        relaunchCount += 1;
        if (relaunchResult instanceof Error) throw relaunchResult;
        return relaunchResult;
      },
    );

    await coordinator.startInstall(sampleUpdate);
    expect(downloadCount).toBe(1);
    expect(relaunchCount).toBe(0);
    expect(coordinator.getState().phase).toBe('launching');

    // Cached installer still exists -> relaunches without re-downloading.
    await coordinator.relaunchInstall(sampleUpdate);
    expect(relaunchCount).toBe(1);
    expect(downloadCount).toBe(1);
    expect(coordinator.getState().phase).toBe('launching');

    // Cached installer missing -> falls back to fresh download.
    relaunchResult = false;
    await coordinator.relaunchInstall(sampleUpdate);
    expect(relaunchCount).toBe(2);
    expect(downloadCount).toBe(2);
    expect(coordinator.getState().phase).toBe('launching');

    // Relaunch error -> surfaces error state so user can retry.
    relaunchResult = new Error('Installer blocked by policy');
    await coordinator.relaunchInstall(sampleUpdate);
    expect(coordinator.getState().phase).toBe('error');
    expect(coordinator.getState().errorMsg).toContain('Installer blocked by policy');
  });
});
