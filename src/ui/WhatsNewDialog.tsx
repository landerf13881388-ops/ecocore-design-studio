import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { PRODUCT_DISPLAY_NAME } from '../app/product';
import {
  checkForAppUpdate,
  downloadAndInstallUpdate,
  formatReleaseDate,
  getLastAvailableUpdate,
  getLastReleaseSummary,
  openExternalUpdateUrl,
  readCurrentAppVersion,
  readUpdateRepository,
  type AvailableAppUpdate,
} from '../shell/app-updater';
import { formatInvokeError, isTauriRuntime } from '../shell/native-project-file';
import { ReleaseNotesView } from './ReleaseNotesView';

export const OPEN_WHATS_NEW_EVENT = 'ecocore:open-whats-new';
export const LAST_SEEN_VERSION_KEY = 'ecocore.last-seen-version';

export interface WhatsNewPayload {
  readonly version: string;
  readonly releaseNotes: string | null;
  readonly publishedAt: string | null;
  readonly releaseUrl: string;
  readonly update?: AvailableAppUpdate | null;
}

const GENERIC_PLACEHOLDER_PATTERNS = [
  /^windows installer from the latest successful build\.?$/i,
  /^no release notes provided\.?$/i,
];

export function isGenericReleaseNotes(notes: string | null): boolean {
  if (notes === null) return true;
  const trimmed = notes.trim();
  if (trimmed.length === 0) return true;
  return GENERIC_PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function openWhatsNewDialog(payload?: WhatsNewPayload): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<WhatsNewPayload | undefined>(OPEN_WHATS_NEW_EVENT, { detail: payload }),
  );
}

function readLastSeenVersion(): string | null {
  try {
    return window.localStorage.getItem(LAST_SEEN_VERSION_KEY);
  } catch {
    return null;
  }
}

function writeLastSeenVersion(version: string): void {
  try {
    window.localStorage.setItem(LAST_SEEN_VERSION_KEY, version);
  } catch {
    // Ignore storage quota/privacy failures.
  }
}

function defaultReleasesUrl(): string {
  return `https://github.com/${readUpdateRepository()}/releases`;
}

function buildCurrentVersionFallback(): WhatsNewPayload {
  const currentVersion = readCurrentAppVersion();
  const cachedSummary = getLastReleaseSummary();
  if (cachedSummary !== null) {
    return {
      version: cachedSummary.version,
      releaseNotes: cachedSummary.releaseNotes,
      publishedAt: cachedSummary.publishedAt,
      releaseUrl: cachedSummary.releaseUrl,
      update: null,
    };
  }
  return {
    version: currentVersion,
    releaseNotes: null,
    publishedAt: null,
    releaseUrl: `${defaultReleasesUrl()}/tag/v${currentVersion}`,
    update: null,
  };
}

type InstallPhase = 'idle' | 'downloading' | 'launching' | 'error';

export function WhatsNewDialog() {
  const [open, setOpen] = useState(false);
  const [payload, setPayload] = useState<WhatsNewPayload | null>(null);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [installPhase, setInstallPhase] = useState<InstallPhase>('idle');
  const [progressPct, setProgressPct] = useState<number | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);

  const loadLiveNotes = useCallback(async (currentPayload: WhatsNewPayload) => {
    if (!isTauriRuntime()) return;
    setLoadingNotes(true);
    setFetchError(null);
    try {
      const found = await checkForAppUpdate();
      const summary = getLastReleaseSummary();
      const latestUpdate = found ?? getLastAvailableUpdate();
      if (currentPayload.update && latestUpdate !== null) {
        setPayload({
          version: latestUpdate.version,
          releaseNotes: latestUpdate.releaseNotes,
          publishedAt: latestUpdate.publishedAt,
          releaseUrl: latestUpdate.releaseUrl,
          update: latestUpdate,
        });
      } else if (summary !== null) {
        setPayload({
          version: summary.version,
          releaseNotes: summary.releaseNotes,
          publishedAt: summary.publishedAt,
          releaseUrl: summary.releaseUrl,
          update: null,
        });
      }
    } catch (error) {
      setFetchError(formatInvokeError(error));
    } finally {
      setLoadingNotes(false);
    }
  }, []);

  const dismiss = useCallback(() => {
    const currentVersion = readCurrentAppVersion();
    if (!payload?.update) {
      writeLastSeenVersion(currentVersion);
    }
    setOpen(false);
    setInstallPhase('idle');
    setProgressPct(null);
    setInstallError(null);
  }, [payload]);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const custom = event as CustomEvent<WhatsNewPayload | undefined>;
      const next = custom.detail ?? buildCurrentVersionFallback();
      setPayload(next);
      setInstallPhase('idle');
      setProgressPct(null);
      setInstallError(null);
      setFetchError(null);
      setOpen(true);
      if (isTauriRuntime() && next.releaseNotes === null) {
        void loadLiveNotes(next);
      }
    };

    window.addEventListener(OPEN_WHATS_NEW_EVENT, onOpen);
    return () => {
      window.removeEventListener(OPEN_WHATS_NEW_EVENT, onOpen);
    };
  }, [loadLiveNotes]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const currentVersion = readCurrentAppVersion();
    const lastSeen = readLastSeenVersion();
    if (lastSeen === currentVersion) return;

    const timer = window.setTimeout(() => {
      const initial = buildCurrentVersionFallback();
      setPayload(initial);
      setInstallPhase('idle');
      setProgressPct(null);
      setInstallError(null);
      setFetchError(null);
      setOpen(true);
      if (initial.releaseNotes === null) {
        void loadLiveNotes(initial);
      }
    }, 1_400);

    return () => {
      window.clearTimeout(timer);
    };
  }, [loadLiveNotes]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        dismiss();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [dismiss, open]);

  const startInstall = useCallback(async () => {
    const update = payload?.update ?? null;
    if (update === null || installPhase === 'downloading' || installPhase === 'launching') return;
    setInstallPhase('downloading');
    setProgressPct(0);
    setInstallError(null);
    try {
      await downloadAndInstallUpdate(update, (event) => {
        if (event.kind === 'progress') {
          if (event.total !== null && event.total > 0) {
            setProgressPct(Math.min(100, Math.round((event.downloaded / event.total) * 100)));
          } else {
            setProgressPct(null);
          }
        } else if (event.kind === 'launching') {
          setProgressPct(100);
          setInstallPhase('launching');
        }
      });
      setInstallPhase('launching');
    } catch (error) {
      setInstallError(formatInvokeError(error));
      setInstallPhase('error');
    }
  }, [installPhase, payload]);

  if (!open || payload === null) return null;

  const currentVersion = readCurrentAppVersion();
  const isUpdatePreview = payload.update !== null && payload.update !== undefined;
  const releaseDate = formatReleaseDate(payload.publishedAt);
  const hasRealNotes = !isGenericReleaseNotes(payload.releaseNotes);
  const eyebrow = isUpdatePreview ? 'Update available' : `Installed · v${currentVersion}`;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
      data-testid="whats-new-backdrop"
    >
      <section
        className="modal-card whats-new-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="whats-new-title"
        data-testid="whats-new-dialog"
      >
        <header className="whats-new-head">
          <div className="whats-new-head-main">
            <span className="whats-new-icon" aria-hidden="true">
              <Sparkles size={18} />
            </span>
            <div className="whats-new-head-copy">
              <span className="whats-new-eyebrow">{eyebrow}</span>
              <div className="whats-new-title-row">
                <h2 className="whats-new-title" id="whats-new-title">
                  What&apos;s New
                </h2>
                <span className="about-updates-ver-pill">v{payload.version}</span>
                {releaseDate !== null ? (
                  <span className="about-updates-date">{releaseDate}</span>
                ) : null}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="whats-new-close"
            onClick={dismiss}
            aria-label="Close What's New"
            data-testid="whats-new-close"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="whats-new-body">
          {loadingNotes ? (
            <div className="whats-new-state">
              <Loader2 size={16} className="updater-spin" aria-hidden="true" />
              <span>Loading release notes for v{payload.version}…</span>
            </div>
          ) : hasRealNotes && payload.releaseNotes !== null ? (
            <ReleaseNotesView notes={payload.releaseNotes} className="is-dialog" />
          ) : (
            <div className="whats-new-empty">
              <p className="whats-new-empty-title">
                You&apos;re running {PRODUCT_DISPLAY_NAME} v{payload.version}
              </p>
              <p className="whats-new-empty-copy">
                {fetchError !== null
                  ? `Could not fetch release notes right now (${fetchError}).`
                  : 'Detailed changelog notes were not attached to this GitHub release. Check the release page on GitHub for build details — future releases built with the updated workflow include commit highlights automatically.'}
              </p>
              {isTauriRuntime() ? (
                <button
                  type="button"
                  className="about-updates-btn is-sm"
                  onClick={() => void loadLiveNotes(payload)}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  <span>Refresh notes</span>
                </button>
              ) : null}
            </div>
          )}

          {isUpdatePreview && installPhase === 'downloading' ? (
            <div className="about-updates-banner is-available">
              <div className="about-updates-row">
                <span className="about-updates-inline">
                  <Loader2 size={14} className="updater-spin" aria-hidden="true" />
                  <span>Downloading v{payload.version}…</span>
                </span>
                {progressPct !== null ? (
                  <span className="about-updates-ver-pill">{progressPct}%</span>
                ) : null}
              </div>
              <div className="updater-progress-track">
                <div
                  className="updater-progress-fill"
                  style={{ width: `${Math.max(4, progressPct ?? 25)}%` }}
                />
              </div>
            </div>
          ) : null}

          {isUpdatePreview && installPhase === 'launching' ? (
            <div className="about-updates-banner is-ok">
              <span className="about-updates-inline">
                <CheckCircle2 size={15} aria-hidden="true" />
                <span>Installer launched — follow setup to finish updating.</span>
              </span>
            </div>
          ) : null}

          {isUpdatePreview && installPhase === 'error' ? (
            <div className="about-updates-banner is-error">
              <span className="about-updates-error-text">
                {installError ?? 'Could not download update.'}
              </span>
            </div>
          ) : null}
        </div>

        <footer className="whats-new-foot">
          <button
            type="button"
            className="about-updates-link"
            onClick={() => void openExternalUpdateUrl(payload.releaseUrl)}
          >
            <ExternalLink size={13} aria-hidden="true" />
            <span>Open on GitHub</span>
          </button>

          <div className="whats-new-foot-actions">
            {isUpdatePreview && payload.update ? (
              <>
                <button type="button" className="about-updates-btn" onClick={dismiss}>
                  Later
                </button>
                <button
                  type="button"
                  className="about-updates-btn is-primary"
                  disabled={installPhase === 'downloading' || installPhase === 'launching'}
                  onClick={() => void startInstall()}
                  data-testid="whats-new-install"
                >
                  {installPhase === 'downloading' ? (
                    <Loader2 size={14} className="updater-spin" aria-hidden="true" />
                  ) : (
                    <ArrowDownCircle size={14} aria-hidden="true" />
                  )}
                  <span>
                    {installPhase === 'error'
                      ? `Retry v${payload.version}`
                      : installPhase === 'launching'
                        ? 'Installer launched'
                        : `Download & install v${payload.version}`}
                  </span>
                </button>
              </>
            ) : (
              <button
                type="button"
                className="about-updates-btn is-primary"
                onClick={dismiss}
                data-testid="whats-new-got-it"
              >
                Got it
              </button>
            )}
          </div>
        </footer>
      </section>
    </div>
  );
}
