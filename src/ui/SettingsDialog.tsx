import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from 'react';
import {
  ArrowDownCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { PRODUCT_DISPLAY_NAME } from '../app/product';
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
import {
  resetStudioPreferences,
  useStudioPreferences,
  type AppLanguage,
  type PresentRenderQuality,
  type TimelineTimeUnit,
  type ToastPosition,
  type UiDensity,
} from './studio-preferences';
import { EcoBotSettingsSection } from './EcoBotSettingsSection';
import { InfoIcon, PaletteIcon } from './icons';

export type SettingsSectionId = 'theme' | 'editor' | 'motion' | 'ecobot' | 'shortcuts' | 'about';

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

export function SettingsDialog({ open, initialSection = 'theme', onClose }: SettingsDialogProps) {
  const appVersion = readCurrentAppVersion();
  const updateRepository = readUpdateRepository();
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const [activeTheme, setActiveTheme] = useState<AppThemeId>(() => loadAppTheme());
  const [workspaceBg, setWorkspaceBg] = useState<WorkspaceBackgroundId>(
    () => loadWorkspaceBackground(),
  );
  const [prefs, updatePrefs] = useStudioPreferences();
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
    if (installState.phase === 'downloading' || installState.phase === 'launching') {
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
        item.keys.toLowerCase().includes(q),
    );
  }, [shortcutFilter]);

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

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        className="modal-card settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
      >
        <header className="modal-head">
          <div>
            <h2 id="settings-title">Settings</h2>
            <p>Personalize {PRODUCT_DISPLAY_NAME}. Changes apply instantly.</p>
          </div>
          <button type="button" className="modal-close" aria-label="Close settings" onClick={onClose}>
            ×
          </button>
        </header>

        <div className="settings-shell">
          <nav
            className="settings-nav"
            role="tablist"
            aria-label="Settings sections"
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
                  <span className="settings-nav-label">{entry.label}</span>
                </button>
              ))}
            </div>
            <footer className="settings-nav-foot">
              <span className="settings-nav-brand">{PRODUCT_DISPLAY_NAME}</span>
              <span className="settings-nav-version">Version {appVersion}</span>
            </footer>
          </nav>

          <div className="settings-content" role="tabpanel" data-testid="settings-panel">
            {section === 'theme' ? (
              <>
                <section className="settings-group" aria-labelledby="settings-theme-title">
                  <h3 className="settings-group-title" id="settings-theme-title">
                    Appearance
                  </h3>
                  <p className="settings-group-hint">
                    Colors of the app chrome — panels, menus, dialogs. Your choice survives
                    restarts.
                  </p>
                  <div className="theme-grid" role="radiogroup" aria-label="App theme">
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
                    Canvas
                  </h3>
                  <p className="settings-group-hint">
                    The pasteboard behind your artboards. You can also right-click empty canvas space
                    to switch it.
                  </p>
                  <div className="theme-grid canvas-grid" role="radiogroup" aria-label="Canvas background">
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

                <section className="settings-group" aria-labelledby="settings-interface-title">
                  <h3 className="settings-group-title" id="settings-interface-title">
                    Interface
                  </h3>
                  <div className="settings-control-list">
                    <div className="settings-row">
                      <div className="settings-row-copy">
                        <span className="settings-row-label">Language</span>
                        <span className="settings-row-desc">
                          Choose the language for setup, dialogs, and bilingual controls.
                        </span>
                      </div>
                      <div className="settings-seg" role="radiogroup" aria-label="Language">
                        {(
                          [
                            ['en', 'English'],
                            ['fa', 'فارسی'],
                          ] as readonly [AppLanguage, string][]
                        ).map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            role="radio"
                            aria-checked={prefs.language === value}
                            className={`settings-seg-btn${prefs.language === value ? ' is-active' : ''}`}
                            onClick={() => updatePrefs({ language: value })}
                            data-testid={`settings-lang-${value}`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="settings-row">
                      <div className="settings-row-copy">
                        <span className="settings-row-label">Notification Position</span>
                        <span className="settings-row-desc">
                          Choose where status toasts appear over the workspace.
                        </span>
                      </div>
                      <div className="settings-seg" role="radiogroup" aria-label="Notification position">
                        {(
                          [
                            ['bottom-left', 'Left'],
                            ['bottom-center', 'Center'],
                            ['bottom-right', 'Right'],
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
                        <span className="settings-row-label">Interface Density</span>
                        <span className="settings-row-desc">
                          Tighten inspector controls for smaller laptop displays.
                        </span>
                      </div>
                      <div className="settings-seg" role="radiogroup" aria-label="Interface density">
                        {(
                          [
                            ['default', 'Default'],
                            ['compact', 'Compact'],
                          ] as readonly [UiDensity, string][]
                        ).map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            role="radio"
                            aria-checked={prefs.uiDensity === value}
                            className={`settings-seg-btn${prefs.uiDensity === value ? ' is-active' : ''}`}
                            onClick={() => updatePrefs({ uiDensity: value })}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </section>
              </>
            ) : null}

            {section === 'editor' ? (
              <section className="settings-group" aria-labelledby="settings-editor-title">
                <h3 className="settings-group-title" id="settings-editor-title">
                  Canvas & Editing
                </h3>
                <p className="settings-group-hint">
                  Configure snapping, pixel alignment, and automatic local backups.
                </p>
                <div className="settings-control-list">
                  <div className="settings-row">
                    <div className="settings-row-copy">
                      <span className="settings-row-label">Snap to Pixel Grid</span>
                      <span className="settings-row-desc">
                        Keep layer coordinates and sizes crisp on whole pixels while dragging.
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={prefs.snapToPixel}
                      aria-label="Snap to Pixel Grid"
                      className={`settings-toggle${prefs.snapToPixel ? ' is-on' : ''}`}
                      onClick={() => updatePrefs({ snapToPixel: !prefs.snapToPixel })}
                    >
                      <span className="settings-toggle-knob" />
                    </button>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-copy">
                      <span className="settings-row-label">Smart Alignment Guides</span>
                      <span className="settings-row-desc">
                        Display alignment and spacing measurements when moving objects.
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={prefs.showSmartGuides}
                      aria-label="Smart Alignment Guides"
                      className={`settings-toggle${prefs.showSmartGuides ? ' is-on' : ''}`}
                      onClick={() => updatePrefs({ showSmartGuides: !prefs.showSmartGuides })}
                    >
                      <span className="settings-toggle-knob" />
                    </button>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-copy">
                      <span className="settings-row-label">Nudge & Grid Size</span>
                      <span className="settings-row-desc">
                        Base spacing unit for Shift-nudge and pixel grid snapping.
                      </span>
                    </div>
                    <div className="settings-seg" role="radiogroup" aria-label="Grid size">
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
                      <span className="settings-row-label">Local Auto-Save Recovery</span>
                      <span className="settings-row-desc">
                        Keep an automatic local recovery snapshot as you work.
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={prefs.autoSaveEnabled}
                      aria-label="Local Auto-Save Recovery"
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
                  EcoMotion & Present Playback
                </h3>
                <p className="settings-group-hint">
                  Tune timeline units and Present rendering quality for smooth playback on image-heavy screens.
                </p>
                <div className="settings-control-list">
                  <div className="settings-row">
                    <div className="settings-row-copy">
                      <span className="settings-row-label">Present Render Quality</span>
                      <span className="settings-row-desc">
                        Auto adapts canvas resolution in Fit W mode to eliminate lag on large images.
                      </span>
                    </div>
                    <div className="settings-seg" role="radiogroup" aria-label="Present render quality">
                      {(
                        [
                          ['auto', 'Auto'],
                          ['high', 'High'],
                          ['performance', 'Fast'],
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
                      <span className="settings-row-label">Timeline Frame Rate</span>
                      <span className="settings-row-desc">
                        Default playback and frame-step cadence in EcoMotion.
                      </span>
                    </div>
                    <div className="settings-seg" role="radiogroup" aria-label="Timeline frame rate">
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
                      <span className="settings-row-label">Timeline Time Unit</span>
                      <span className="settings-row-desc">
                        Preferred time readout format for keyframes and durations.
                      </span>
                    </div>
                    <div className="settings-seg" role="radiogroup" aria-label="Timeline time unit">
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
                    Reset preferences to defaults
                  </button>
                </div>
              </section>
            ) : null}

            {section === 'ecobot' ? <EcoBotSettingsSection /> : null}

            {section === 'shortcuts' ? (
              <section className="settings-group" aria-labelledby="settings-shortcuts-title">
                <h3 className="settings-group-title" id="settings-shortcuts-title">
                  Keyboard Shortcuts
                </h3>
                <p className="settings-group-hint">
                  Quick reference across Design, EcoMotion, EcoFlow, and Present.
                </p>
                <input
                  type="text"
                  value={shortcutFilter}
                  onChange={(event) => setShortcutFilter(event.target.value)}
                  placeholder="Filter shortcuts…"
                  aria-label="Filter shortcuts"
                  className="settings-shortcut-search"
                />
                <div className="settings-shortcut-list">
                  {filteredShortcuts.map((entry) => (
                    <div key={`${entry.group}-${entry.action}`} className="settings-shortcut-row">
                      <div>
                        <span className="settings-shortcut-action">{entry.action}</span>
                        <span className="settings-shortcut-cat">{entry.group}</span>
                      </div>
                      <kbd className="settings-shortcut-keys">{entry.keys}</kbd>
                    </div>
                  ))}
                  {filteredShortcuts.length === 0 ? (
                    <div className="settings-row-desc">No shortcuts match “{shortcutFilter}”.</div>
                  ) : null}
                </div>
              </section>
            ) : null}

            {section === 'about' ? (
              <section className="settings-group" aria-labelledby="settings-about-title">
                <h3 className="settings-group-title" id="settings-about-title">
                  About
                </h3>
                <p className="settings-group-hint">
                  A local-first design studio — your documents never leave your machine.
                </p>
                <div className="about-card">
                  <span className="about-mark" aria-hidden="true" />
                  <div className="about-meta">
                    <span className="about-name">{PRODUCT_DISPLAY_NAME}</span>
                    <span className="about-version">Version {appVersion}</span>
                    <span className="about-line">Built with Tauri, React and TypeScript.</span>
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
                    Initial setup
                  </button>
                </div>

                <div className="about-updates-card">
                  <div className="about-updates-head">
                    <div className="about-updates-copy">
                      <span className="about-updates-title">Software Updates</span>
                      <span className="about-updates-source">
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
                        <span>What&apos;s New</span>
                      </button>
                      <button
                        type="button"
                        data-testid="settings-check-updates"
                        disabled={
                          updateState.kind === 'checking' ||
                          updateState.kind === 'downloading' ||
                          updateState.kind === 'launching'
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
                          {updateState.kind === 'checking' ? 'Checking…' : 'Check for updates'}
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
                          <span>You&apos;re up to date (v{appVersion}).</span>
                        </span>
                        {currentRelease !== null ? (
                          <button
                            type="button"
                            onClick={() => void openExternalUpdateUrl(currentRelease.releaseUrl)}
                            className="about-updates-link"
                          >
                            <ExternalLink size={12} aria-hidden="true" />
                            <span>Release notes</span>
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
                      <span>Automatic updates are available in the Windows desktop app.</span>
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
                          <span>Update available</span>
                          <span className="about-updates-ver-pill">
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
                            <span>Download &amp; install</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void openExternalUpdateUrl(updateState.update.releaseUrl)}
                            className="about-updates-link"
                          >
                            <ExternalLink size={13} aria-hidden="true" />
                            <span>Release</span>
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
                          <span>Downloading v{updateState.update.version}…</span>
                        </span>
                        {updateState.progressPct !== null ? (
                          <span className="about-updates-ver-pill">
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
                      <span className="about-updates-inline">
                        <CheckCircle2 size={15} aria-hidden="true" />
                        <span>Installer launched — follow setup to finish updating.</span>
                      </span>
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
                              <span>Retry download</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void openExternalUpdateUrl(failedUpdate.releaseUrl)}
                              className="about-updates-link"
                            >
                              <ExternalLink size={12} aria-hidden="true" />
                              <span>Open release page</span>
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
