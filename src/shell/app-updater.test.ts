import { describe, expect, it } from 'vitest';
import {
  DEFAULT_UPDATE_REPOSITORY,
  compareVersions,
  normalizeReleaseNotes,
  parseReleaseNotesBlocks,
  readCurrentAppVersion,
  readUpdateRepository,
  selectAvailableUpdate,
  selectCurrentReleaseSummary,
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
});
