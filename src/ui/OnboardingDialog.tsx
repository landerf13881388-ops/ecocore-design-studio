import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  Globe,
  LayoutGrid,
  Palette,
  Save,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { PRODUCT_DISPLAY_NAME } from '../app/product';
import { readCurrentAppVersion } from '../shell/app-updater';
import { isTauriRuntime } from '../shell/native-project-file';
import {
  APP_THEMES,
  applyAppTheme,
  loadAppTheme,
  storeAppTheme,
  type AppThemeId,
} from './app-theme';
import { useEcoBotConfig } from './ecobot-settings';
import { APP_LANGUAGES, getLanguageSpec, useI18n } from './i18n';
import {
  useStudioPreferences,
  type AppLanguage,
  type ToastPosition,
  type UiDensity,
} from './studio-preferences';
import { LAST_SEEN_VERSION_KEY } from './WhatsNewDialog';

export const ONBOARDING_COMPLETED_KEY = 'ecocore.onboarding-completed.v1';
export const OPEN_ONBOARDING_EVENT = 'ecocore:open-onboarding';

export function hasCompletedOnboarding(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_COMPLETED_KEY) === '1';
  } catch {
    return false;
  }
}

export function markOnboardingCompleted(): void {
  try {
    window.localStorage.setItem(ONBOARDING_COMPLETED_KEY, '1');
    // Prevent What's New from immediately popping up after first-run setup finishes.
    window.localStorage.setItem(LAST_SEEN_VERSION_KEY, readCurrentAppVersion());
  } catch {
    // Ignore storage quota / privacy failures.
  }
}

export function openOnboardingDialog(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OPEN_ONBOARDING_EVENT));
}

type OnboardingStep = 0 | 1 | 2;

export function OnboardingDialog() {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<OnboardingStep>(0);
  const [prefs, updatePrefs] = useStudioPreferences();
  const [ecoBotConfig, updateEcoBot] = useEcoBotConfig();
  const [activeTheme, setActiveTheme] = useState<AppThemeId>(() => loadAppTheme());
  const { t, isRtl, dir, language } = useI18n();

  useEffect(() => {
    const onOpen = () => {
      setActiveTheme(loadAppTheme());
      setStep(0);
      setOpen(true);
    };
    window.addEventListener(OPEN_ONBOARDING_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_ONBOARDING_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (hasCompletedOnboarding()) return;
    const timer = window.setTimeout(() => {
      setActiveTheme(loadAppTheme());
      setStep(0);
      setOpen(true);
    }, 260);
    return () => window.clearTimeout(timer);
  }, []);

  const finish = useCallback(() => {
    markOnboardingCompleted();
    setOpen(false);
  }, []);

  if (!open) return null;

  const currentLangSpec = getLanguageSpec(language);
  const currentThemeSpec = APP_THEMES.find((item) => item.id === activeTheme) ?? APP_THEMES[0]!;
  const BackIcon = isRtl ? ArrowRight : ArrowLeft;
  const NextIcon = isRtl ? ArrowLeft : ArrowRight;

  const selectLanguage = (nextLang: AppLanguage) => {
    updatePrefs({ language: nextLang });
  };

  const selectTheme = (id: AppThemeId) => {
    setActiveTheme(id);
    applyAppTheme(id);
    storeAppTheme(id);
  };

  const stepItems = [
    { idx: 0 as const, label: t.onboarding.stepLanguage, Icon: Globe },
    { idx: 1 as const, label: t.onboarding.stepAppearance, Icon: Palette },
    { idx: 2 as const, label: t.onboarding.stepDefaults, Icon: SlidersHorizontal },
  ];

  return (
    <div
      className="modal-backdrop onboarding-backdrop"
      role="presentation"
      data-testid="onboarding-backdrop"
    >
      <section
        className={`modal-card onboarding-dialog${isRtl ? ' is-rtl' : ''}`}
        dir={dir}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        data-testid="onboarding-dialog"
      >
        <aside className="onboarding-rail">
          <div className="onboarding-brand">
            <span className="onboarding-icon" aria-hidden="true">
              <Sparkles size={20} />
            </span>
            <div className="onboarding-brand-copy">
              <span className="onboarding-eyebrow">{t.onboarding.eyebrow}</span>
              <span className="onboarding-brand-name">{PRODUCT_DISPLAY_NAME}</span>
            </div>
          </div>

          <nav className="onboarding-rail-steps" role="tablist" aria-label={t.onboarding.eyebrow}>
            {stepItems.map(({ idx, label, Icon }) => {
              const isActive = step === idx;
              const isDone = step > idx;
              return (
                <button
                  key={idx}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setStep(idx)}
                  className={`onboarding-rail-btn${isActive ? ' is-active' : ''}${isDone ? ' is-done' : ''}`}
                  data-testid={`onboarding-step-${idx}`}
                >
                  <span className="onboarding-step-num" aria-hidden="true">
                    {isDone ? <Check size={12} /> : <Icon size={13} />}
                  </span>
                  <span className="onboarding-rail-label">{label}</span>
                </button>
              );
            })}
          </nav>

          <div
            className={`onboarding-live-preview${prefs.uiDensity === 'compact' ? ' is-compact' : ''}`}
            aria-label={t.onboarding.previewTitle}
          >
            <span className="onboarding-preview-caption">{t.onboarding.previewTitle}</span>
            <div
              className="onboarding-mini-window"
              style={{ background: currentThemeSpec.preview.bg }}
            >
              <div
                className="onboarding-mini-top"
                style={{ background: currentThemeSpec.preview.chrome }}
              >
                <span
                  className="onboarding-mini-dot"
                  style={{ background: currentThemeSpec.preview.accent }}
                />
                <span className="onboarding-mini-title" style={{ color: currentThemeSpec.preview.text }}>
                  {t.onboarding.previewSample}
                </span>
              </div>
              <div className="onboarding-mini-body">
                <div
                  className="onboarding-mini-panel"
                  style={{ background: currentThemeSpec.preview.panel }}
                >
                  <span style={{ background: currentThemeSpec.preview.text }} />
                  <span style={{ background: currentThemeSpec.preview.text2 }} />
                  <span style={{ background: currentThemeSpec.preview.text2 }} />
                </div>
                <div className="onboarding-mini-canvas">
                  <div
                    className="onboarding-mini-artboard"
                    style={{
                      background: currentThemeSpec.preview.chrome,
                      borderColor: currentThemeSpec.preview.accent,
                    }}
                  >
                    <LayoutGrid size={12} style={{ color: currentThemeSpec.preview.accent }} />
                    <span style={{ color: currentThemeSpec.preview.text }}>
                      {t.onboarding.previewLayer}
                    </span>
                  </div>
                </div>
              </div>
            </div>
            <div className="onboarding-preview-meta">
              <span>{currentLangSpec.nativeName}</span>
              <span>·</span>
              <span>{currentThemeSpec.label}</span>
              <span>·</span>
              <span>
                {prefs.uiDensity === 'compact'
                  ? t.settings.densityCompact
                  : t.settings.densityDefault}
              </span>
            </div>
          </div>
        </aside>

        <div className="onboarding-main">
          <header className="onboarding-main-head">
            <h2 className="onboarding-title" id="onboarding-title">
              {t.onboarding.welcome}
            </h2>
            <p className="onboarding-subtitle">{t.onboarding.subtitle}</p>
          </header>

          <div className="onboarding-body">
            {step === 0 ? (
              <div className="onboarding-section">
                <div className="onboarding-section-head">
                  <h3 className="onboarding-section-title">{t.onboarding.langHeading}</h3>
                  <p className="onboarding-section-hint">{t.onboarding.langHint}</p>
                </div>

                <div
                  className="onboarding-lang-grid"
                  role="radiogroup"
                  aria-label={t.onboarding.langHeading}
                >
                  {APP_LANGUAGES.map((lang) => {
                    const isActive = language === lang.id;
                    return (
                      <button
                        key={lang.id}
                        type="button"
                        role="radio"
                        aria-checked={isActive}
                        onClick={() => selectLanguage(lang.id)}
                        className={`onboarding-lang-card${isActive ? ' is-active' : ''}`}
                        data-testid={`onboarding-lang-${lang.id}`}
                        dir={lang.dir}
                      >
                        <div className="onboarding-lang-badge">{lang.code}</div>
                        <div className="onboarding-lang-copy">
                          <span className="onboarding-lang-name">{lang.nativeName}</span>
                          <span className="onboarding-lang-sub">
                            {lang.englishName} · {lang.dirLabel}
                          </span>
                        </div>
                        {isActive ? (
                          <span className="onboarding-check" aria-hidden="true">
                            <Check size={12} />
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {step === 1 ? (
              <div className="onboarding-section">
                <div className="onboarding-section-head">
                  <h3 className="onboarding-section-title">{t.onboarding.themeHeading}</h3>
                  <p className="onboarding-section-hint">{t.onboarding.themeHint}</p>
                </div>

                <div
                  className="onboarding-theme-grid"
                  role="radiogroup"
                  aria-label={t.onboarding.themeHeading}
                >
                  {APP_THEMES.map((theme) => {
                    const isActive = activeTheme === theme.id;
                    return (
                      <button
                        key={theme.id}
                        type="button"
                        role="radio"
                        aria-checked={isActive}
                        onClick={() => selectTheme(theme.id)}
                        className={`theme-card onboarding-theme-card${isActive ? ' is-active' : ''}`}
                        data-testid={`onboarding-theme-${theme.id}`}
                      >
                        <span
                          className="theme-preview"
                          style={{ background: theme.preview.bg }}
                          aria-hidden="true"
                        >
                          <span
                            className="theme-preview-chrome"
                            style={{ background: theme.preview.chrome }}
                          >
                            <i style={{ background: theme.preview.accent }} />
                            <i style={{ background: theme.preview.text, opacity: 0.28 }} />
                            <i style={{ background: theme.preview.text, opacity: 0.28 }} />
                          </span>
                          <span className="theme-preview-body">
                            <span
                              className="theme-preview-rail"
                              style={{ background: theme.preview.panel }}
                            />
                            <span className="theme-preview-content">
                              <span
                                className="theme-preview-bar text-primary"
                                style={{ background: theme.preview.text }}
                              />
                              <span
                                className="theme-preview-bar text-secondary"
                                style={{ background: theme.preview.text2 }}
                              />
                            </span>
                          </span>
                          <span
                            className="theme-preview-dot"
                            style={{ background: theme.preview.accent }}
                          />
                        </span>
                        <span className="theme-card-label">
                          <span className="theme-card-name">{theme.label}</span>
                          <span className="theme-card-kind">{theme.kindLabel}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="settings-control-list onboarding-controls">
                  <div className="settings-row">
                    <div className="settings-row-copy">
                      <span className="settings-row-label">{t.settings.densityLabel}</span>
                      <span className="settings-row-desc">{t.settings.densityDesc}</span>
                    </div>
                    <div
                      className="settings-seg"
                      role="radiogroup"
                      aria-label={t.settings.densityLabel}
                    >
                      {(
                        [
                          ['default', t.settings.densityDefault],
                          ['compact', t.settings.densityCompact],
                        ] as readonly [UiDensity, string][]
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          role="radio"
                          aria-checked={prefs.uiDensity === value}
                          className={`settings-seg-btn${prefs.uiDensity === value ? ' is-active' : ''}`}
                          onClick={() => updatePrefs({ uiDensity: value })}
                          data-testid={`onboarding-density-${value}`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-copy">
                      <span className="settings-row-label">{t.settings.toastLabel}</span>
                      <span className="settings-row-desc">{t.settings.toastDesc}</span>
                    </div>
                    <div
                      className="settings-seg"
                      role="radiogroup"
                      aria-label={t.settings.toastLabel}
                    >
                      {(
                        [
                          ['bottom-left', t.settings.toastLeft],
                          ['bottom-center', t.settings.toastCenter],
                          ['bottom-right', t.settings.toastRight],
                        ] as readonly [ToastPosition, string][]
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          role="radio"
                          aria-checked={prefs.toastPosition === value}
                          className={`settings-seg-btn${prefs.toastPosition === value ? ' is-active' : ''}`}
                          onClick={() => updatePrefs({ toastPosition: value })}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {step === 2 ? (
              <div className="onboarding-section">
                <div className="onboarding-section-head">
                  <h3 className="onboarding-section-title">{t.onboarding.defaultsHeading}</h3>
                  <p className="onboarding-section-hint">{t.onboarding.defaultsHint}</p>
                </div>

                <div className="settings-control-list onboarding-controls">
                  <div className="settings-row">
                    <div className="onboarding-row-lead">
                      <span className="onboarding-row-icon" aria-hidden="true">
                        <Save size={15} />
                      </span>
                      <div className="settings-row-copy">
                        <span className="settings-row-label">{t.settings.autoSaveLabel}</span>
                        <span className="settings-row-desc">{t.settings.autoSaveDesc}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={prefs.autoSaveEnabled}
                      aria-label={t.settings.autoSaveLabel}
                      className={`settings-toggle${prefs.autoSaveEnabled ? ' is-on' : ''}`}
                      onClick={() => updatePrefs({ autoSaveEnabled: !prefs.autoSaveEnabled })}
                    >
                      <span className="settings-toggle-knob" />
                    </button>
                  </div>

                  <div className="settings-row">
                    <div className="onboarding-row-lead">
                      <span className="onboarding-row-icon" aria-hidden="true">
                        <Bot size={15} />
                      </span>
                      <div className="settings-row-copy">
                        <div className="onboarding-label-row">
                          <span className="settings-row-label">{t.onboarding.ecobotLabel}</span>
                          <span
                            className={`onboarding-status-tag${ecoBotConfig.enabled ? ' is-on' : ''}`}
                          >
                            {ecoBotConfig.enabled
                              ? t.onboarding.ecobotOnBadge
                              : t.onboarding.ecobotOffBadge}
                          </span>
                        </div>
                        <span className="settings-row-desc">{t.onboarding.ecobotDesc}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={ecoBotConfig.enabled}
                      aria-label={t.onboarding.ecobotLabel}
                      className={`settings-toggle${ecoBotConfig.enabled ? ' is-on' : ''}`}
                      onClick={() => updateEcoBot({ enabled: !ecoBotConfig.enabled })}
                      data-testid="onboarding-ecobot-toggle"
                    >
                      <span className="settings-toggle-knob" />
                    </button>
                  </div>
                </div>

                <div className="onboarding-summary-card">
                  <span className="onboarding-summary-title">{t.onboarding.summaryTitle}</span>
                  <div className="onboarding-summary-grid">
                    <div>
                      <span className="onboarding-summary-key">{t.onboarding.summaryLang}</span>
                      <span className="onboarding-summary-val">{currentLangSpec.nativeName}</span>
                    </div>
                    <div>
                      <span className="onboarding-summary-key">{t.onboarding.summaryTheme}</span>
                      <span className="onboarding-summary-val">{currentThemeSpec.label}</span>
                    </div>
                    <div>
                      <span className="onboarding-summary-key">{t.onboarding.summarySize}</span>
                      <span className="onboarding-summary-val">
                        {prefs.uiDensity === 'compact'
                          ? t.settings.densityCompact
                          : t.settings.densityDefault}
                      </span>
                    </div>
                    <div>
                      <span className="onboarding-summary-key">{t.onboarding.summaryEcoBot}</span>
                      <span className="onboarding-summary-val">
                        {ecoBotConfig.enabled ? t.common.on : t.common.off}
                      </span>
                    </div>
                  </div>
                </div>

                <p className="onboarding-note">{t.onboarding.footerNote}</p>
              </div>
            ) : null}
          </div>

          <footer className="onboarding-foot">
            <button
              type="button"
              className="about-updates-link"
              onClick={finish}
              data-testid="onboarding-skip"
            >
              {t.common.skip}
            </button>

            <div className="onboarding-foot-actions">
              {step > 0 ? (
                <button
                  type="button"
                  className="about-updates-btn"
                  onClick={() => setStep((prev) => (prev > 0 ? ((prev - 1) as OnboardingStep) : 0))}
                >
                  <BackIcon size={14} aria-hidden="true" />
                  <span>{t.common.back}</span>
                </button>
              ) : null}

              {step < 2 ? (
                <button
                  type="button"
                  className="about-updates-btn is-primary"
                  onClick={() => setStep((prev) => (prev < 2 ? ((prev + 1) as OnboardingStep) : 2))}
                  data-testid="onboarding-next"
                >
                  <span>{t.common.next}</span>
                  <NextIcon size={14} aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  className="about-updates-btn is-primary"
                  onClick={finish}
                  data-testid="onboarding-finish"
                >
                  <Check size={14} aria-hidden="true" />
                  <span>{t.onboarding.finish}</span>
                </button>
              )}
            </div>
          </footer>
        </div>
      </section>
    </div>
  );
}
