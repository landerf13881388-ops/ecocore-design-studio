import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  Globe,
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

interface OnboardingCopy {
  readonly eyebrow: string;
  readonly title: string;
  readonly subtitle: string;
  readonly stepLabels: readonly [string, string, string];
  readonly langHeading: string;
  readonly langHint: string;
  readonly enSub: string;
  readonly faSub: string;
  readonly langNote: string;
  readonly themeHeading: string;
  readonly themeHint: string;
  readonly densityLabel: string;
  readonly densityDesc: string;
  readonly densityDefault: string;
  readonly densityCompact: string;
  readonly toastLabel: string;
  readonly toastDesc: string;
  readonly toastLeft: string;
  readonly toastCenter: string;
  readonly toastRight: string;
  readonly defaultsHeading: string;
  readonly defaultsHint: string;
  readonly autoSaveLabel: string;
  readonly autoSaveDesc: string;
  readonly ecobotLabel: string;
  readonly ecobotDesc: string;
  readonly ecobotStatusOff: string;
  readonly ecobotStatusOn: string;
  readonly footerNote: string;
  readonly skip: string;
  readonly back: string;
  readonly next: string;
  readonly finish: string;
}

const COPY_EN: OnboardingCopy = {
  eyebrow: 'First-time setup',
  title: `Welcome to ${PRODUCT_DISPLAY_NAME}`,
  subtitle: 'Pick your preferred language, look, and workspace defaults in a few seconds.',
  stepLabels: ['Language', 'Theme & Size', 'Defaults'],
  langHeading: 'Choose your language',
  langHint: 'You can switch between English and Persian anytime in Settings.',
  enSub: 'Left-to-right interface',
  faSub: 'راست‌به‌چپ · Persian',
  langNote: 'Full app translation expands gradually across releases.',
  themeHeading: 'Appearance & interface size',
  themeHint: 'Changes preview live behind this panel and save automatically.',
  densityLabel: 'Interface Density',
  densityDesc: 'Choose comfortable spacing or a compact layout for smaller screens.',
  densityDefault: 'Default',
  densityCompact: 'Compact',
  toastLabel: 'Notification Position',
  toastDesc: 'Where quick status notices appear over the canvas.',
  toastLeft: 'Left',
  toastCenter: 'Center',
  toastRight: 'Right',
  defaultsHeading: 'Workspace defaults',
  defaultsHint: 'Configure local safety recovery and optional assistant features.',
  autoSaveLabel: 'Local Auto-Save Recovery',
  autoSaveDesc: 'Keep automatic local snapshots so you can recover unsaved work after a crash.',
  ecobotLabel: 'EcoBot AI Assistant (Optional)',
  ecobotDesc: 'Off by default. Turn it on only if you want to connect your own AI provider later.',
  ecobotStatusOff: 'Off (Recommended)',
  ecobotStatusOn: 'Enabled',
  footerNote: 'You can re-run this setup anytime from Settings → About.',
  skip: 'Skip for now',
  back: 'Back',
  next: 'Continue',
  finish: 'Start designing',
};

const COPY_FA: OnboardingCopy = {
  eyebrow: 'راه‌اندازی اولیه',
  title: `به ${PRODUCT_DISPLAY_NAME} خوش آمدید`,
  subtitle: 'زبان، تم، اندازه رابط کاربری و تنظیمات اولیه محیط کار را در چند ثانیه انتخاب کنید.',
  stepLabels: ['زبان', 'تم و اندازه', 'پیش‌فرض‌ها'],
  langHeading: 'زبان برنامه را انتخاب کنید',
  langHint: 'هر زمان می‌توانید از بخش تنظیمات بین فارسی و انگلیسی جابه‌جا شوید.',
  enSub: 'چپ‌به‌راست · English',
  faSub: 'چیدمان راست‌به‌چپ',
  langNote: 'ترجمه‌ی کامل تمام منوها و پنل‌ها به‌مرور در نسخه‌های بعدی تکمیل می‌شود.',
  themeHeading: 'ظاهر و اندازه رابط کاربری',
  themeHint: 'تغییرات به‌صورت زنده روی برنامه اعمال و ذخیره می‌شوند.',
  densityLabel: 'فشردگی و اندازه‌ی رابط',
  densityDesc: 'حالت استاندارد برای نمایشگر بزرگ یا فشرده برای صفحه‌های کوچک‌تر.',
  densityDefault: 'استاندارد',
  densityCompact: 'فشرده',
  toastLabel: 'محل نمایش اعلان‌ها',
  toastDesc: 'انتخاب کنید پیام‌های وضعیت در کدام گوشه نمایش داده شوند.',
  toastLeft: 'چپ',
  toastCenter: 'وسط',
  toastRight: 'راست',
  defaultsHeading: 'تنظیمات پیش‌فرض محیط کار',
  defaultsHint: 'بازیابی خودکار محلی و دستیار اختیاری را مدیریت کنید.',
  autoSaveLabel: 'بازیابی خودکار محلی',
  autoSaveDesc: 'ذخیره‌ی نسخه‌ی بازیابی روی سیستم شما تا در صورت بسته‌شدن ناگهانی کاری از دست نرود.',
  ecobotLabel: 'دستیار هوش مصنوعی اکوبات (اختیاری)',
  ecobotDesc: 'به‌صورت پیش‌فرض خاموش است. اگر روشنش کنید، در اجراهای بعدی هم روشن می‌ماند.',
  ecobotStatusOff: 'خاموش (پیش‌فرض)',
  ecobotStatusOn: 'روشن',
  footerNote: 'هر زمان خواستید می‌توانید از Settings → About دوباره این صفحه را باز کنید.',
  skip: 'رد شدن',
  back: 'قبلی',
  next: 'ادامه',
  finish: 'شروع کار',
};

type OnboardingStep = 0 | 1 | 2;

export function OnboardingDialog() {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<OnboardingStep>(0);
  const [prefs, updatePrefs] = useStudioPreferences();
  const [ecoBotConfig, updateEcoBot] = useEcoBotConfig();
  const [activeTheme, setActiveTheme] = useState<AppThemeId>(() => loadAppTheme());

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
    }, 280);
    return () => window.clearTimeout(timer);
  }, []);

  const finish = useCallback(() => {
    markOnboardingCompleted();
    setOpen(false);
  }, []);

  if (!open) return null;

  const isRtl = prefs.language === 'fa';
  const copy = isRtl ? COPY_FA : COPY_EN;

  const selectLanguage = (language: AppLanguage) => {
    updatePrefs({ language });
  };

  const selectTheme = (id: AppThemeId) => {
    setActiveTheme(id);
    applyAppTheme(id);
    storeAppTheme(id);
  };

  const BackIcon = isRtl ? ArrowRight : ArrowLeft;
  const NextIcon = isRtl ? ArrowLeft : ArrowRight;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      data-testid="onboarding-backdrop"
    >
      <section
        className={`modal-card onboarding-dialog${isRtl ? ' is-rtl' : ''}`}
        dir={isRtl ? 'rtl' : 'ltr'}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        data-testid="onboarding-dialog"
      >
        <header className="onboarding-head">
          <div className="onboarding-head-main">
            <span className="onboarding-icon" aria-hidden="true">
              <Sparkles size={20} />
            </span>
            <div className="onboarding-head-copy">
              <span className="onboarding-eyebrow">{copy.eyebrow}</span>
              <h2 className="onboarding-title" id="onboarding-title">
                {copy.title}
              </h2>
              <p className="onboarding-subtitle">{copy.subtitle}</p>
            </div>
          </div>

          <div className="onboarding-steps" role="tablist" aria-label={copy.eyebrow}>
            {([0, 1, 2] as const).map((idx) => {
              const Icon = idx === 0 ? Globe : idx === 1 ? Palette : SlidersHorizontal;
              const isActive = step === idx;
              const isDone = step > idx;
              return (
                <button
                  key={idx}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setStep(idx)}
                  className={`onboarding-step-btn${isActive ? ' is-active' : ''}${isDone ? ' is-done' : ''}`}
                  data-testid={`onboarding-step-${idx}`}
                >
                  <span className="onboarding-step-num" aria-hidden="true">
                    {isDone ? <Check size={12} /> : <Icon size={12} />}
                  </span>
                  <span>{copy.stepLabels[idx]}</span>
                </button>
              );
            })}
          </div>
        </header>

        <div className="onboarding-body">
          {step === 0 ? (
            <div className="onboarding-section">
              <div className="onboarding-section-head">
                <h3 className="onboarding-section-title">{copy.langHeading}</h3>
                <p className="onboarding-section-hint">{copy.langHint}</p>
              </div>
              <div className="onboarding-lang-grid" role="radiogroup" aria-label={copy.langHeading}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={prefs.language === 'en'}
                  onClick={() => selectLanguage('en')}
                  className={`onboarding-lang-card${prefs.language === 'en' ? ' is-active' : ''}`}
                  data-testid="onboarding-lang-en"
                >
                  <div className="onboarding-lang-badge">EN</div>
                  <div className="onboarding-lang-copy">
                    <span className="onboarding-lang-name">English</span>
                    <span className="onboarding-lang-sub">{copy.enSub}</span>
                  </div>
                  {prefs.language === 'en' ? (
                    <span className="onboarding-check" aria-hidden="true">
                      <Check size={13} />
                    </span>
                  ) : null}
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={prefs.language === 'fa'}
                  onClick={() => selectLanguage('fa')}
                  className={`onboarding-lang-card${prefs.language === 'fa' ? ' is-active' : ''}`}
                  data-testid="onboarding-lang-fa"
                >
                  <div className="onboarding-lang-badge">FA</div>
                  <div className="onboarding-lang-copy">
                    <span className="onboarding-lang-name">فارسی</span>
                    <span className="onboarding-lang-sub">{copy.faSub}</span>
                  </div>
                  {prefs.language === 'fa' ? (
                    <span className="onboarding-check" aria-hidden="true">
                      <Check size={13} />
                    </span>
                  ) : null}
                </button>
              </div>
              <p className="onboarding-note">{copy.langNote}</p>
            </div>
          ) : null}

          {step === 1 ? (
            <div className="onboarding-section">
              <div className="onboarding-section-head">
                <h3 className="onboarding-section-title">{copy.themeHeading}</h3>
                <p className="onboarding-section-hint">{copy.themeHint}</p>
              </div>

              <div className="onboarding-theme-grid" role="radiogroup" aria-label={copy.themeHeading}>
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
                        />
                        <span
                          className="theme-preview-panel"
                          style={{ background: theme.preview.panel }}
                        />
                        <span
                          className="theme-preview-bar"
                          style={{ background: theme.preview.text }}
                        />
                        <span
                          className="theme-preview-bar is-sub"
                          style={{ background: theme.preview.text2 }}
                        />
                        <span
                          className="theme-preview-dot"
                          style={{ background: theme.preview.accent }}
                        />
                      </span>
                      <span className="theme-card-foot">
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
                    <span className="settings-row-label">{copy.densityLabel}</span>
                    <span className="settings-row-desc">{copy.densityDesc}</span>
                  </div>
                  <div className="settings-seg" role="radiogroup" aria-label={copy.densityLabel}>
                    {(
                      [
                        ['default', copy.densityDefault],
                        ['compact', copy.densityCompact],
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
                    <span className="settings-row-label">{copy.toastLabel}</span>
                    <span className="settings-row-desc">{copy.toastDesc}</span>
                  </div>
                  <div className="settings-seg" role="radiogroup" aria-label={copy.toastLabel}>
                    {(
                      [
                        ['bottom-left', copy.toastLeft],
                        ['bottom-center', copy.toastCenter],
                        ['bottom-right', copy.toastRight],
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
                <h3 className="onboarding-section-title">{copy.defaultsHeading}</h3>
                <p className="onboarding-section-hint">{copy.defaultsHint}</p>
              </div>

              <div className="settings-control-list onboarding-controls">
                <div className="settings-row">
                  <div className="onboarding-row-lead">
                    <span className="onboarding-row-icon" aria-hidden="true">
                      <Save size={15} />
                    </span>
                    <div className="settings-row-copy">
                      <span className="settings-row-label">{copy.autoSaveLabel}</span>
                      <span className="settings-row-desc">{copy.autoSaveDesc}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.autoSaveEnabled}
                    aria-label={copy.autoSaveLabel}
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
                        <span className="settings-row-label">{copy.ecobotLabel}</span>
                        <span
                          className={`onboarding-status-tag${ecoBotConfig.enabled ? ' is-on' : ''}`}
                        >
                          {ecoBotConfig.enabled ? copy.ecobotStatusOn : copy.ecobotStatusOff}
                        </span>
                      </div>
                      <span className="settings-row-desc">{copy.ecobotDesc}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={ecoBotConfig.enabled}
                    aria-label={copy.ecobotLabel}
                    className={`settings-toggle${ecoBotConfig.enabled ? ' is-on' : ''}`}
                    onClick={() => updateEcoBot({ enabled: !ecoBotConfig.enabled })}
                    data-testid="onboarding-ecobot-toggle"
                  >
                    <span className="settings-toggle-knob" />
                  </button>
                </div>
              </div>
              <p className="onboarding-note">{copy.footerNote}</p>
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
            {copy.skip}
          </button>

          <div className="onboarding-foot-actions">
            {step > 0 ? (
              <button
                type="button"
                className="about-updates-btn"
                onClick={() => setStep((prev) => (prev > 0 ? ((prev - 1) as OnboardingStep) : 0))}
              >
                <BackIcon size={14} aria-hidden="true" />
                <span>{copy.back}</span>
              </button>
            ) : null}

            {step < 2 ? (
              <button
                type="button"
                className="about-updates-btn is-primary"
                onClick={() => setStep((prev) => (prev < 2 ? ((prev + 1) as OnboardingStep) : 2))}
                data-testid="onboarding-next"
              >
                <span>{copy.next}</span>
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
                <span>{copy.finish}</span>
              </button>
            )}
          </div>
        </footer>
      </section>
    </div>
  );
}
