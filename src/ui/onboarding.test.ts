// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_STUDIO_PREFERENCES,
  clearStudioPreferencesCacheForTests,
  readStudioPreferences,
  updateStudioPreferences,
} from './studio-preferences';
import {
  ONBOARDING_COMPLETED_KEY,
  hasCompletedOnboarding,
  markOnboardingCompleted,
} from './OnboardingDialog';
import {
  clearEcoBotConfigCacheForTests,
  readEcoBotConfig,
  updateEcoBotConfig,
} from './ecobot-settings';
import { LAST_SEEN_VERSION_KEY } from './WhatsNewDialog';
import { readCurrentAppVersion } from '../shell/app-updater';

describe('onboarding & defaults', () => {
  beforeEach(() => {
    window.localStorage.clear();
    clearStudioPreferencesCacheForTests();
    clearEcoBotConfigCacheForTests();
  });

  it('defaults language to en and persists fa selection across cache reloads', () => {
    expect(DEFAULT_STUDIO_PREFERENCES.language).toBe('en');
    expect(readStudioPreferences().language).toBe('en');

    updateStudioPreferences({ language: 'fa', uiDensity: 'compact' });
    clearStudioPreferencesCacheForTests();

    const reloaded = readStudioPreferences();
    expect(reloaded.language).toBe('fa');
    expect(reloaded.uiDensity).toBe('compact');
  });

  it('marks onboarding completed and suppresses immediate What\'s New popup on first launch', () => {
    expect(hasCompletedOnboarding()).toBe(false);
    markOnboardingCompleted();
    expect(window.localStorage.getItem(ONBOARDING_COMPLETED_KEY)).toBe('1');
    expect(hasCompletedOnboarding()).toBe(true);
    expect(window.localStorage.getItem(LAST_SEEN_VERSION_KEY)).toBe(readCurrentAppVersion());
  });

  it('keeps EcoBot OFF by default and persists user ON/OFF choices across reloads', () => {
    expect(readEcoBotConfig().enabled).toBe(false);

    updateEcoBotConfig({ enabled: true });
    clearEcoBotConfigCacheForTests();
    expect(readEcoBotConfig().enabled).toBe(true);

    updateEcoBotConfig({ enabled: false });
    clearEcoBotConfigCacheForTests();
    expect(readEcoBotConfig().enabled).toBe(false);
  });
});
