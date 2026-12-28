import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from 'react';
import {
  ArrowDownCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { PRODUCT_DISPLAY_NAME } from '../app/product';
import appIconUrl from './assets/app-icon.png';
import {
  UPDATE_AVAILABLE_EVENT,
  broadcastAvailableUpdate,
  checkForAppUpdate,
  formatReleaseDate,
  getLastAvailableUpdate,
  getLastReleaseSummary,
  getUpdateInstallState,
  openExternalUpdateUrl,
  readCurrentAppVersion,
  readUpdateRepository,
  relaunchSharedUpdateInstall,
  startSharedUpdateInstall,
  subscribeUpdateInstallState,
  type AvailableAppUpdate,
  type ReleaseSummary,
  type UpdateInstallState,
} from '../shell/app-updater';
import { formatInvokeError, isTauriRuntime } from '../shell/native-project-file';
import { ReleaseNotesView } from './ReleaseNotesView';
import { openWhatsNewDialog } from './WhatsNewDialog';
import { openOnboardingDialog } from './OnboardingDialog';
import {
  APP_THEMES,
  applyAppTheme,
  loadAppTheme,
  storeAppTheme,
  type AppThemeId,
} from './app-theme';
import {
  WORKSPACE_BACKGROUNDS,
  WORKSPACE_BACKGROUND_ORDER,
  broadcastWorkspaceBackground,
  loadWorkspaceBackground,
  storeWorkspaceBackground,
  type WorkspaceBackgroundId,
} from './workspace-theme';
import { APP_LANGUAGES, useI18n } from './i18n';
import { useWorkspaceI18n } from './i18n-workspace';
import {
  resetStudioPreferences,
  useStudioPreferences,
  type PresentRenderQuality,
  type TimelineTimeUnit,
  type ToastPosition,
  type UiDensity,
} from './studio-preferences';
import { EcoBotSettingsSection } from './EcoBotSettingsSection';
import { InfoIcon, PaletteIcon } from './icons';

export type SettingsSectionId =
  | 'general'
  | 'theme'
  | 'editor'
  | 'motion'
  | 'ecobot'
  | 'shortcuts'
  | 'about';

interface SettingsDialogProps {
  readonly open: boolean;
  readonly initialSection?: SettingsSectionId;
  readonly onClose: () => void;
}

interface SettingsSectionSpec {
  readonly id: SettingsSectionId;
  readonly label: string;
  readonly icon: ReactElement;
}

function EditorNavIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2.2" y="2.2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="8.8" y="2.2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="2.2" y="8.8" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="8.8" y="8.8" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function MotionNavIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6.6 5.6L10.6 8L6.6 10.4V5.6Z" fill="currentColor" />
    </svg>
  );
}

function EcoBotNavIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.8" y="3.6" width="12.4" height="8.8" rx="3" stroke="currentColor" strokeWidth="1.3" />
      <rect x="4.8" y="6.6" width="2" height="2.8" rx="0.9" fill="currentColor" />
      <rect x="9.2" y="6.6" width="2" height="2.8" rx="0.9" fill="currentColor" />
    </svg>
  );
}

function ShortcutsNavIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.8" y="3.5" width="12.4" height="9" rx="1.8" stroke="currentColor" strokeWidth="1.3" />
      <path d="M4.2 6.5H5.6M7.3 6.5H8.7M10.4 6.5H11.8M5 9.6H11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

const SETTINGS_SECTIONS: readonly SettingsSectionSpec[] = [
  { id: 'general', label: 'General', icon: <SlidersHorizontal size={16} /> },
  { id: 'theme', label: 'Theme', icon: <PaletteIcon size={16} /> },
  { id: 'editor', label: 'Editor', icon: <EditorNavIcon /> },
  { id: 'motion', label: 'Motion', icon: <MotionNavIcon /> },
  { id: 'ecobot', label: 'EcoBot', icon: <EcoBotNavIcon /> },
  { id: 'shortcuts', label: 'Shortcuts', icon: <ShortcutsNavIcon /> },
  { id: 'about', label: 'About', icon: <InfoIcon size={16} /> },
];

type AboutUpdateState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'checking' }
  | { readonly kind: 'up-to-date' }
  | { readonly kind: 'web-only' }
  | { readonly kind: 'available'; readonly update: AvailableAppUpdate }
  | { readonly kind: 'downloading'; readonly update: AvailableAppUpdate; readonly progressPct: number | null }
  | { readonly kind: 'launching'; readonly update: AvailableAppUpdate }
  | { readonly kind: 'error'; readonly message: string; readonly update: AvailableAppUpdate | null };

interface ShortcutEntry {
  readonly group: string;
  readonly action: string;
  readonly keys: string;
}

const SHORTCUT_REFERENCE: readonly ShortcutEntry[] = [
  { group: 'General', action: 'Command Palette', keys: 'Ctrl + K' },
  { group: 'General', action: 'Save project', keys: 'Ctrl + S' },
  { group: 'General', action: 'Save as…', keys: 'Ctrl + Shift + S' },
  { group: 'General', action: 'Open project', keys: 'Ctrl + O' },
  { group: 'General', action: 'Undo / Redo', keys: 'Ctrl + Z / Ctrl + Y' },
  { group: 'Workspace', action: 'Present prototype', keys: 'Ctrl + Alt + Enter' },
  { group: 'Workspace', action: 'Zoom to fit artboards', keys: 'Shift + 1' },
  { group: 'Workspace', action: 'Zoom to selection', keys: 'Shift + 2' },
  { group: 'Workspace', action: 'Zoom to 100%', keys: 'Shift + 0' },
  { group: 'Workspace', action: 'Toggle Smart Guides', keys: 'Ctrl + Shift + ;' },
  { group: 'Design', action: 'Group / Ungroup', keys: 'Ctrl + G / Ctrl + Shift + G' },
  { group: 'Design', action: 'Duplicate selection', keys: 'Ctrl + D' },
  { group: 'EcoMotion', action: 'Play / Pause timeline', keys: 'Space' },
  { group: 'EcoMotion', action: 'Easy Ease selected keys', keys: 'F9' },
  { group: 'EcoFlow', action: 'Quick Add node menu', keys: 'Shift + A' },
  { group: 'EcoFlow', action: 'Delete selected nodes / wires', keys: 'Delete / Backspace' },
];

export function SettingsDialog({ open, initialSection = 'general', onClose }: SettingsDialogProps) {
  const appVersion = readCurrentAppVersion();
  const updateRepository = readUpdateRepository();
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const [activeTheme, setActiveTheme] = useState<AppThemeId>(() => loadAppTheme());
  const [workspaceBg, setWorkspaceBg] = useState<WorkspaceBackgroundId>(
    () => loadWorkspaceBackground(),
  );
  const [prefs, updatePrefs] = useStudioPreferences();
  const { t, isRtl, dir, language } = useI18n();
  const { groupLabel, shortcutLabel } = useWorkspaceI18n();
  const [shortcutFilter, setShortcutFilter] = useState('');
  const [updateState, setUpdateState] = useState<AboutUpdateState>({ kind: 'idle' });
  const [installState, setInstallState] = useState<UpdateInstallState>(() =>
    getUpdateInstallState(),
  );
  const [currentRelease, setCurrentRelease] = useState<ReleaseSummary | null>(() =>
    getLastReleaseSummary(),
  );

  useEffect(() => subscribeUpdateInstallState(setInstallState), []);

  useEffect(() => {
    const onUpdateBroadcast = (event: Event) => {
      const detail = (event as CustomEvent<AvailableAppUpdate | null>).detail;
      if (detail !== null && detail !== undefined) {
        setUpdateState((prev) =>
          prev.kind === 'checking' ? prev : { kind: 'available', update: detail },
        );
      }
    };
    window.addEventListener(UPDATE_AVAILABLE_EVENT, onUpdateBroadcast);
    return () => window.removeEventListener(UPDATE_AVAILABLE_EVENT, onUpdateBroadcast);
  }, []);

  useEffect(() => {
    if (installState.phase === 'downloading' && installState.update !== null) {
      setUpdateState({
        kind: 'downloading',
        update: installState.update,
        progressPct: installState.progressPct,
      });
    } else if (installState.phase === 'launching' && installState.update !== null) {
      setUpdateState({ kind: 'launching', update: installState.update });
    } else if (installState.phase === 'error' && installState.update !== null) {
      setUpdateState({
        kind: 'error',
        message: installState.errorMsg ?? 'Update download failed.',
        update: installState.update,
      });
    }
  }, [installState]);

  const wasOpenRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const handleCheckForUpdates = useCallback(async () => {
    if (installState.phase === 'downloading') {
      return;
    }
    if (!isTauriRuntime()) {
      setUpdateState({ kind: 'web-only' });
      return;
    }
    setUpdateState({ kind: 'checking' });
    try {
      const found = await checkForAppUpdate({
        repository: updateRepository,
        currentVersion: appVersion,
      });
      setCurrentRelease(getLastReleaseSummary());
      if (found === null) {
        broadcastAvailableUpdate(null);
        setUpdateState({ kind: 'up-to-date' });
      } else {
        broadcastAvailableUpdate(found);
        setUpdateState({ kind: 'available', update: found });
      }
    } catch (error) {
      setUpdateState({ kind: 'error', message: formatInvokeError(error), update: null });
    }
  }, [appVersion, installState.phase, updateRepository]);

  const handleInstallUpdate = useCallback((update: AvailableAppUpdate) => {
    void startSharedUpdateInstall(update);
  }, []);

  const handleRelaunchUpdate = useCallback((update: AvailableAppUpdate) => {
    void relaunchSharedUpdateInstall(update);
  }, []);

  // Only initialize section & local snapshots when transitioning from closed -> open.
  // Keeping `onClose` out of deps prevents re-renders from snapping back to Theme.
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setSection(initialSection);
      setActiveTheme(loadAppTheme());
      setWorkspaceBg(loadWorkspaceBackground());
      setShortcutFilter('');
      const cached = getLastAvailableUpdate();
      const liveInstall = getUpdateInstallState();
      setCurrentRelease(getLastReleaseSummary());
      setInstallState(liveInstall);
      if (liveInstall.phase === 'downloading' && liveInstall.update !== null) {
        setUpdateState({
          kind: 'downloading',
          update: liveInstall.update,
          progressPct: liveInstall.progressPct,
        });
      } else if (liveInstall.phase === 'launching' && liveInstall.update !== null) {
        setUpdateState({ kind: 'launching', update: liveInstall.update });
      } else if (liveInstall.phase === 'error' && liveInstall.update !== null) {
        setUpdateState({
          kind: 'error',
          message: liveInstall.errorMsg ?? 'Update download failed.',
          update: liveInstall.update,
        });
      } else {
        setUpdateState(cached !== null ? { kind: 'available', update: cached } : { kind: 'idle' });
      }
    }
    wasOpenRef.current = open;
  }, [open, initialSection]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const filteredShortcuts = useMemo(() => {
    const q = shortcutFilter.trim().toLowerCase();
    if (!q) return SHORTCUT_REFERENCE;
    return SHORTCUT_REFERENCE.filter(
      (item) =>
        item.action.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        shortcutLabel(item.action).toLowerCase().includes(q) ||
        groupLabel(item.group).toLowerCase().includes(q) ||
        item.keys.toLowerCase().includes(q),
    );
  }, [shortcutFilter, shortcutLabel, groupLabel]);

  if (!open) return null;

  const selectTheme = (id: AppThemeId) => {
    setActiveTheme(id);
    applyAppTheme(id);
    storeAppTheme(id);
  };

  const selectWorkspaceBackground = (id: WorkspaceBackgroundId) => {
    setWorkspaceBg(id);
    storeWorkspaceBackground(id);
    broadcastWorkspaceBackground(id);
  };

  const onNavKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const index = SETTINGS_SECTIONS.findIndex((entry) => entry.id === section);
    if (index < 0) return;
    const last = SETTINGS_SECTIONS.length - 1;
    let next: number | null = null;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = index === last ? 0 : index + 1;
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = index === 0 ? last : index - 1;
    if (next === null) return;
    event.preventDefault();
    const target = SETTINGS_SECTIONS[next];
    if (target === undefined) return;
    setSection(target.id);
    document.querySelector<HTMLButtonElement>(`[data-testid="settings-tab-${target.id}"]`)?.focus();
  };

  const sectionLabelFor = (id: SettingsSectionId): string => {
    switch (id) {
      case 'general':
        return t.settings.navGeneral;
      case 'theme':
        return t.settings.navTheme;
      case 'editor':
        return t.settings.navEditor;
      case 'motion':
        return t.settings.navMotion;
      case 'ecobot':
        return t.settings.navEcoBot;
      case 'shortcuts':
        return t.settings.navShortcuts;
      case 'about':
        return t.settings.navAbout;
    }
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        className={`modal-card settings-dialog${isRtl ? ' is-rtl' : ''}`}
        dir={dir}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
      >
        <header className="modal-head">
          <div>
            <h2 id="settings-title">{t.settings.title}</h2>
            <p>{t.settings.subtitle}</p>
          </div>
          <button
            type="button"
            className="modal-close"
            aria-label={t.common.close}
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="settings-shell">
          <nav
            className="settings-nav"
            role="tablist"
            aria-label={t.settings.title}
            aria-orientation="vertical"
            onKeyDown={onNavKeyDown}
          >
            <div className="settings-nav-list">
              {SETTINGS_SECTIONS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  aria-selected={section === entry.id}
                  data-testid={`settings-tab-${entry.id}`}
                  className="settings-nav-item"
                  onClick={() => setSection(entry.id)}
                >
                  <span className="settings-nav-icon">{entry.icon}</span>
                  <span className="settings-nav-label">{sectionLabelFor(entry.id)}</span>
                </button>
              ))}
            </div>
            <footer className="settings-nav-foot">
              <span className="settings-nav-brand">{PRODUCT_DISPLAY_NAME}</span>
              <span className="settings-nav-version">
                {t.common.version} {appVersion}
              </span>
            </footer>
          </nav>

          <div className="settings-content" role="tabpanel" data-testid="settings-panel">
            {section === 'general' ? (
              <>
                <section className="settings-group" aria-labelledby="settings-general-title">
                  <h3 className="settings-group-title" id="settings-general-title">
                    {t.settings.generalTitle}
                  </h3>
                  <p className="settings-group-hint">{t.settings.generalHint}</p>

                  <div className="settings-subhead">
                    <span className="settings-row-label">{t.settings.languageTitle}</span>
                    <span className="settings-row-desc">{t.settings.languageDesc}</span>
                  </div>
                  <div
                    className="settings-lang-grid"
                    role="radiogroup"
                    aria-label={t.settings.languageTitle}
                  >
                    {APP_LANGUAGES.map((lang) => {
                      const isActive = language === lang.id;
                      return (
                        <button
                          key={lang.id}
                          type="button"
                          role="radio"
                          aria-checked={isActive}
                          className={`settings-lang-card${isActive ? ' is-active' : ''}`}
                          onClick={() => updatePrefs({ language: lang.id })}
                          data-testid={`settings-lang-${lang.id}`}
                          dir={lang.dir}
                        >
                          <span className="settings-lang-badge">{lang.code}</span>
                          <span className="settings-lang-copy">
                            <span className="settings-lang-name">{lang.nativeName}</span>
                            <span className="settings-lang-sub">
                              {lang.englishName} · {lang.dirLabel}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="settings-group" aria-labelledby="settings-general-ui-title">
                  <h3 className="settings-group-title" id="settings-general-ui-title">
                    {t.settings.interfaceTitle}
                  </h3>
                  <div className="settings-control-list">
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
                            data-testid={`settings-density-${value}`}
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

                    <div className="settings-row">
                      <div className="settings-row-copy">
                        <span className="settings-row-label">{t.settings.autoSaveLabel}</span>
                        <span className="settings-row-desc">{t.settings.autoSaveDesc}</span>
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
                      <div className="settings-row-copy">
                        <span className="settings-row-label">{t.settings.quickSetupLabel}</span>
                        <span className="settings-row-desc">{t.settings.quickSetupDesc}</span>
                      </div>
                      <button
                        type="button"
                        className="about-updates-btn is-sm"
                        onClick={() => {
                          onCloseRef.current();
                          openOnboardingDialog();
                        }}
                        data-testid="settings-general-open-onboarding"
                      >
                        {t.settings.quickSetupBtn}
                      </button>
                    </div>
                  </div>
                  <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => resetStudioPreferences()}
                    >
                      {t.settings.resetDefaults}
                    </button>
                  </div>
                </section>
              </>
            ) : null}

            {section === 'theme' ? (
              <>
                <section className="settings-group" aria-labelledby="settings-theme-title">
                  <h3 className="settings-group-title" id="settings-theme-title">
                    {t.settings.appearanceTitle}
                  </h3>
                  <p className="settings-group-hint">{t.settings.appearanceHint}</p>
                  <div className="theme-grid" role="radiogroup" aria-label={t.settings.appearanceTitle}>
                    {APP_THEMES.map((theme) => (
                      <button
                        key={theme.id}
                        type="button"
                        className="theme-card"
                        role="radio"
                        aria-checked={activeTheme === theme.id}
                        data-testid={`theme-${theme.id}`}
                        onClick={() => selectTheme(theme.id)}
                      >
                        <span
                          className="theme-preview"
                          style={{ background: theme.preview.bg }}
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
                          <span className="theme-preview-dot" style={{ background: theme.preview.accent }} />
                        </span>
                        <span className="theme-card-label">
                          <span className="theme-card-name">{theme.label}</span>
                          <span className="theme-card-kind">{theme.kindLabel}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </section>

                <section className="settings-group" aria-labelledby="settings-canvas-title">
                  <h3 className="settings-group-title" id="settings-canvas-title">
                    {t.settings.canvasTitle}
                  </h3>
                  <p className="settings-group-hint">{t.settings.canvasHint}</p>
                  <div className="theme-grid canvas-grid" role="radiogroup" aria-label={t.settings.canvasTitle}>
                    {WORKSPACE_BACKGROUND_ORDER.map((id) => {
                      const spec = WORKSPACE_BACKGROUNDS[id];
                      return (
                        <button
                          key={id}
                          type="button"
                          className="theme-card canvas-card"
                          role="radio"
                          aria-checked={workspaceBg === id}
                          data-testid={`canvas-${id}`}
                          onClick={() => selectWorkspaceBackground(id)}
                        >
                          <span className="canvas-preview" style={{ background: spec.color }}>
                            <span
                              className="canvas-preview-artboard"
                              style={{ borderColor: spec.artboardOutline }}
                            />
                          </span>
                          <span className="theme-card-label">
                            <span className="theme-card-name">{spec.label}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>

              </>
            ) : null}

            {section === 'editor' ? (
              <section className="settings-group" aria-labelledby="settings-editor-title">
                <h3 className="settings-group-title" id="settings-editor-title">
                  {t.settings.editorTitle}
                </h3>
                <p className="settings-group-hint">{t.settings.editorHint}</p>
                <div className="settings-control-list">
                  <div className="settings-row">
                    <div className="settings-row-copy">
                      <span className="settings-row-label">{t.settings.snapLabel}</span>
                      <span className="settings-row-desc">{t.settings.snapDesc}</span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={prefs.snapToPixel}
                      aria-label={t.settings.snapLabel}
                      className={`settings-toggle${prefs.snapToPixel ? ' is-on' : ''}`}
                      onClick={() => updatePrefs({ snapToPixel: !prefs.snapToPixel })}
                    >
                      <span className="settings-toggle-knob" />
                    </button>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-copy">
                      <span className="settings-row-label">{t.settings.guidesLabel}</span>
                      <span className="settings-row-desc">{t.settings.guidesDesc}</span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={prefs.showSmartGuides}
                      aria-label={t.settings.guidesLabel}
                      className={`settings-toggle${prefs.showSmartGuides ? ' is-on' : ''}`}
                      onClick={() => updatePrefs({ showSmartGuides: !prefs.showSmartGuides })}
                    >
                      <span className="settings-toggle-knob" />
                    </button>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-copy">
                      <span className="settings-row-label">{t.settings.gridLabel}</span>
                      <span className="settings-row-desc">{t.settings.gridDesc}</span>
                    </div>
                    <div className="settings-seg" role="radiogroup" aria-label={t.settings.gridLabel}>
                      {([8, 10, 16] as const).map((size) => (
                        <button
                          key={size}
                          type="button"
                          role="radio"
                          aria-checked={prefs.gridSize === size}
                          className={`settings-seg-btn${prefs.gridSize === size ? ' is-active' : ''}`}
                          onClick={() => updatePrefs({ gridSize: size })}
                        >
                          {size}px
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-copy">
                      <span className="settings-row-label">{t.settings.autoSaveLabel}</span>
                      <span className="settings-row-desc">{t.settings.autoSaveDesc}</span>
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
                </div>
              </section>
            ) : null}

            {section === 'motion' ? (
              <section className="settings-group" aria-labelledby="settings-motion-title">
                <h3 className="settings-group-title" id="settings-motion-title">
                  {t.settings.motionTitle}
                </h3>
                <p className="settings-group-hint">{t.settings.motionHint}</p>
                <div className="settings-control-list">
                  <div className="settings-row">
                    <div className="settings-row-copy">
                      <span className="settings-row-label">{t.settings.presentQualityLabel}</span>
                      <span className="settings-row-desc">{t.settings.presentQualityDesc}</span>
                    </div>
                    <div
                      className="settings-seg"
                      role="radiogroup"
                      aria-label={t.settings.presentQualityLabel}
                    >
                      {(
                        [
                          ['auto', t.settings.qualityAuto],
                          ['high', t.settings.qualityHigh],
                          ['performance', t.settings.qualityFast],
                        ] as readonly [PresentRenderQuality, string][]
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          role="radio"
                          aria-checked={prefs.presentRenderQuality === value}
                          data-testid={`present-quality-${value}`}
                          className={`settings-seg-btn${prefs.presentRenderQuality === value ? ' is-active' : ''}`}
                          onClick={() => updatePrefs({ presentRenderQuality: value })}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-copy">
                      <span className="settings-row-label">{t.settings.fpsLabel}</span>
                      <span className="settings-row-desc">{t.settings.fpsDesc}</span>
                    </div>
                    <div
                      className="settings-seg"
                      role="radiogroup"
                      aria-label={t.settings.fpsLabel}
                    >
                      {([30, 60] as const).map((fps) => (
                        <button
                          key={fps}
                          type="button"
                          role="radio"
                          aria-checked={prefs.timelineFps === fps}
                          className={`settings-seg-btn${prefs.timelineFps === fps ? ' is-active' : ''}`}
                          onClick={() => updatePrefs({ timelineFps: fps })}
                        >
                          {fps} fps
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-copy">
                      <span className="settings-row-label">{t.settings.timeUnitLabel}</span>
                      <span className="settings-row-desc">{t.settings.timeUnitDesc}</span>
                    </div>
                    <div
                      className="settings-seg"
                      role="radiogroup"
                      aria-label={t.settings.timeUnitLabel}
                    >
                      {(
                        [
                          ['ms', 'ms'],
                          ['s', 'sec'],
                          ['frames', 'frames'],
                        ] as readonly [TimelineTimeUnit, string][]
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          role="radio"
                          aria-checked={prefs.timelineTimeUnit === value}
                          className={`settings-seg-btn${prefs.timelineTimeUnit === value ? ' is-active' : ''}`}
                          onClick={() => updatePrefs({ timelineTimeUnit: value })}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => resetStudioPreferences()}
                  >
                    {t.settings.resetDefaults}
                  </button>
                </div>
              </section>
            ) : null}

            {section === 'ecobot' ? <EcoBotSettingsSection /> : null}

            {section === 'shortcuts' ? (
              <section className="settings-group" aria-labelledby="settings-shortcuts-title">
                <h3 className="settings-group-title" id="settings-shortcuts-title">
                  {t.settings.shortcutsTitle}
                </h3>
                <p className="settings-group-hint">{t.settings.shortcutsHint}</p>
                <input
                  type="text"
                  value={shortcutFilter}
                  onChange={(event) => setShortcutFilter(event.target.value)}
                  placeholder={t.settings.shortcutsFilter}
                  aria-label={t.settings.shortcutsFilter}
                  className="settings-shortcut-search"
                />
                <div className="settings-shortcut-list">
                  {filteredShortcuts.map((entry) => (
                    <div key={`${entry.group}-${entry.action}`} className="settings-shortcut-row">
                      <div>
                        <span className="settings-shortcut-action">{shortcutLabel(entry.action)}</span>
                        <span className="settings-shortcut-cat">{groupLabel(entry.group)}</span>
                      </div>
                      <kbd className="settings-shortcut-keys" dir="ltr">
                        {entry.keys}
                      </kbd>
                    </div>
                  ))}
                  {filteredShortcuts.length === 0 ? (
                    <div className="settings-row-desc">
                      {t.settings.shortcutsEmpty}: “{shortcutFilter}”
                    </div>
                  ) : null}
                </div>
              </section>
            ) : null}

            {section === 'about' ? (
              <section className="settings-group" aria-labelledby="settings-about-title">
                <h3 className="settings-group-title" id="settings-about-title">
                  {t.settings.aboutTitle}
                </h3>
                <p className="settings-group-hint">{t.settings.aboutHint}</p>
                <div className="about-card">
                  <span className="about-mark has-icon" aria-hidden="true">
                    <img className="about-mark-img" src={appIconUrl} alt="" decoding="async" />
                  </span>
                  <div className="about-meta">
                    <span className="about-name">{PRODUCT_DISPLAY_NAME}</span>
                    <span className="about-version">
                      {t.common.version} {appVersion}
                    </span>
                    <span className="about-line">{t.settings.aboutLine}</span>
                  </div>
                  <button
                    type="button"
                    className="about-updates-btn is-sm"
                    style={{ marginInlineStart: 'auto' }}
                    onClick={() => {
                      onCloseRef.current();
                      openOnboardingDialog();
                    }}
                    data-testid="settings-open-onboarding"
                  >
                    {t.settings.initialSetupBtn}
                  </button>
                </div>

                <div className="about-updates-card">
                  <div className="about-updates-head">
                    <div className="about-updates-copy">
                      <span className="about-updates-title">{t.settings.updatesTitle}</span>
                      <span className="about-updates-source" dir="ltr">
                        github.com/{updateRepository}
                      </span>
                    </div>
                    <div className="about-updates-head-actions">
                      <button
                        type="button"
                        data-testid="settings-whats-new"
                        onClick={() => openWhatsNewDialog()}
                        className="about-updates-btn"
                      >
                        <Sparkles size={14} aria-hidden="true" />
                        <span>{t.settings.whatsNewBtn}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="settings-check-updates"
                        disabled={
                          updateState.kind === 'checking' ||
                          updateState.kind === 'downloading'
                        }
                        onClick={() => void handleCheckForUpdates()}
                        className="about-updates-btn"
                      >
                        {updateState.kind === 'checking' ? (
                          <Loader2 size={14} className="updater-spin" aria-hidden="true" />
                        ) : (
                          <RefreshCw size={14} aria-hidden="true" />
                        )}
                        <span>
                          {updateState.kind === 'checking'
                            ? t.settings.checkingBtn
                            : t.settings.checkUpdatesBtn}
                        </span>
                      </button>
                    </div>
                  </div>

                  {updateState.kind === 'up-to-date' ? (
                    <div
                      className="about-updates-banner is-ok"
                      data-testid="settings-update-status"
                    >
                      <div className="about-updates-row">
                        <span className="about-updates-inline">
                          <CheckCircle2 size={15} aria-hidden="true" />
                          <span>
                            {t.settings.upToDate} (v{appVersion}).
                          </span>
                        </span>
                        {currentRelease !== null ? (
                          <button
                            type="button"
                            onClick={() => void openExternalUpdateUrl(currentRelease.releaseUrl)}
                            className="about-updates-link"
                          >
                            <ExternalLink size={12} aria-hidden="true" />
                            <span>{t.settings.releaseNotesBtn}</span>
                          </button>
                        ) : null}
                      </div>
                      {currentRelease?.releaseNotes ? (
                        <ReleaseNotesView notes={currentRelease.releaseNotes} />
                      ) : null}
                    </div>
                  ) : null}

                  {updateState.kind === 'web-only' ? (
                    <div
                      className="about-updates-banner"
                      data-testid="settings-update-status"
                    >
                      <span>{t.settings.webOnlyUpdates}</span>
                    </div>
                  ) : null}

                  {updateState.kind === 'available' ? (
                    <div
                      className="about-updates-banner is-available"
                      data-testid="settings-update-status"
                    >
                      <div className="about-updates-row">
                        <span className="about-updates-inline">
                          <ArrowDownCircle size={16} aria-hidden="true" />
                          <span>{t.settings.updateAvailable}</span>
                          <span className="about-updates-ver-pill" dir="ltr">
                            v{updateState.update.version}
                          </span>
                          {(() => {
                            const date = formatReleaseDate(updateState.update.publishedAt);
                            return date !== null ? (
                              <span className="about-updates-date">{date}</span>
                            ) : null;
                          })()}
                        </span>
                        <div className="about-updates-actions">
                          <button
                            type="button"
                            data-testid="settings-install-update"
                            onClick={() => void handleInstallUpdate(updateState.update)}
                            className="about-updates-btn is-primary is-sm"
                          >
                            <ArrowDownCircle size={13} aria-hidden="true" />
                            <span>{t.settings.downloadInstall}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void openExternalUpdateUrl(updateState.update.releaseUrl)}
                            className="about-updates-link"
                          >
                            <ExternalLink size={13} aria-hidden="true" />
                            <span>{t.settings.releaseNotesBtn}</span>
                          </button>
                        </div>
                      </div>
                      {updateState.update.releaseNotes !== null ? (
                        <ReleaseNotesView notes={updateState.update.releaseNotes} />
                      ) : null}
                    </div>
                  ) : null}

                  {updateState.kind === 'downloading' ? (
                    <div
                      className="about-updates-banner is-available"
                      data-testid="settings-update-status"
                    >
                      <div className="about-updates-row">
                        <span className="about-updates-inline">
                          <Loader2 size={14} className="updater-spin" aria-hidden="true" />
                          <span>
                            {t.settings.downloading} v{updateState.update.version}…
                          </span>
                        </span>
                        {updateState.progressPct !== null ? (
                          <span className="about-updates-ver-pill" dir="ltr">
                            {updateState.progressPct}%
                          </span>
                        ) : null}
                      </div>
                      <div className="updater-progress-track">
                        <div
                          className="updater-progress-fill"
                          style={{ width: `${Math.max(4, updateState.progressPct ?? 25)}%` }}
                        />
                      </div>
                    </div>
                  ) : null}

                  {updateState.kind === 'launching' ? (
                    <div
                      className="about-updates-banner is-ok"
                      data-testid="settings-update-status"
                    >
                      <div className="about-updates-row">
                        <span className="about-updates-inline">
                          <CheckCircle2 size={15} aria-hidden="true" />
                          <span>{t.settings.installerLaunched}</span>
                        </span>
                        <div className="about-updates-actions">
                          <button
                            type="button"
                            data-testid="settings-relaunch-update"
                            onClick={() => void handleRelaunchUpdate(updateState.update)}
                            className="about-updates-btn is-primary is-sm"
                          >
                            <ArrowDownCircle size={13} aria-hidden="true" />
                            <span>{t.settings.installUpdate}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {updateState.kind === 'error' ? (
                    <div
                      className="about-updates-banner is-error"
                      data-testid="settings-update-status"
                    >
                      <span className="about-updates-error-text">{updateState.message}</span>
                      {(() => {
                        const failedUpdate = updateState.update;
                        if (failedUpdate === null) return null;
                        return (
                          <div className="about-updates-actions">
                            <button
                              type="button"
                              onClick={() => void handleInstallUpdate(failedUpdate)}
                              className="about-updates-btn is-sm"
                            >
                              <RefreshCw size={12} aria-hidden="true" />
                              <span>{t.settings.retryDownload}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void openExternalUpdateUrl(failedUpdate.releaseUrl)}
                              className="about-updates-link"
                            >
                              <ExternalLink size={12} aria-hidden="true" />
                              <span>{t.settings.openReleasePage}</span>
                            </button>
                          </div>
                        );
                      })()}
                    </div>
                  ) : null}
                </div>
              </section>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}
