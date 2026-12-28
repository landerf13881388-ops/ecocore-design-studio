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
import {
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
  type UpdateInstallState,
} from '../shell/app-updater';
import { formatInvokeError, isTauriRuntime } from '../shell/native-project-file';
import { ReleaseNotesView } from './ReleaseNotesView';
import { useI18n } from './i18n';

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

export function WhatsNewDialog() {
  const { t, isRtl, dir } = useI18n();
  const [open, setOpen] = useState(false);
  const [payload, setPayload] = useState<WhatsNewPayload | null>(null);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [installState, setInstallState] = useState<UpdateInstallState>(() =>
    getUpdateInstallState(),
  );

  useEffect(() => subscribeUpdateInstallState(setInstallState), []);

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
  }, [payload]);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const custom = event as CustomEvent<WhatsNewPayload | undefined>;
      const next = custom.detail ?? buildCurrentVersionFallback();
      setPayload(next);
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
    try {
      if (window.localStorage.getItem('ecocore.onboarding-completed.v1') !== '1') {
        return;
      }
    } catch {
      return;
    }
    const currentVersion = readCurrentAppVersion();
    const lastSeen = readLastSeenVersion();
    if (lastSeen === currentVersion) return;

    const timer = window.setTimeout(() => {
      const initial = buildCurrentVersionFallback();
      setPayload(initial);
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

  const startInstall = useCallback(() => {
    const update = payload?.update ?? null;
    if (update === null) return;
    if (
      installState.phase === 'launching' &&
      installState.update?.tagName === update.tagName
    ) {
      void relaunchSharedUpdateInstall(update);
      return;
    }
    void startSharedUpdateInstall(update);
  }, [installState.phase, installState.update?.tagName, payload]);

  if (!open || payload === null) return null;

  const isSameInstall =
    payload.update !== null &&
    payload.update !== undefined &&
    installState.update?.tagName === payload.update.tagName;
  const installPhase = isSameInstall ? installState.phase : 'idle';
  const progressPct = isSameInstall ? installState.progressPct : null;
  const installError = isSameInstall ? installState.errorMsg : null;

  const currentVersion = readCurrentAppVersion();
  const isUpdatePreview = payload.update !== null && payload.update !== undefined;
  const releaseDate = formatReleaseDate(payload.publishedAt);
  const hasRealNotes = !isGenericReleaseNotes(payload.releaseNotes);
  const eyebrow = isUpdatePreview
    ? t.whatsNew.updateEyebrow
    : `${t.whatsNew.installedEyebrow} · v${currentVersion}`;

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
        className={`modal-card whats-new-dialog${isRtl ? ' is-rtl' : ''}`}
        dir={dir}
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
                  {t.whatsNew.title}
                </h2>
                <span className="about-updates-ver-pill" dir="ltr">
                  v{payload.version}
                </span>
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
            aria-label={t.common.close}
            data-testid="whats-new-close"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="whats-new-body">
          {loadingNotes ? (
            <div className="whats-new-state">
              <Loader2 size={16} className="updater-spin" aria-hidden="true" />
              <span>
                {t.whatsNew.loadingNotes} v{payload.version}…
              </span>
            </div>
          ) : hasRealNotes && payload.releaseNotes !== null ? (
            <ReleaseNotesView notes={payload.releaseNotes} className="is-dialog" />
          ) : (
            <div className="whats-new-empty">
              <p className="whats-new-empty-title">
                {t.whatsNew.runningTitle} v{payload.version}
              </p>
              <p className="whats-new-empty-copy">
                {fetchError !== null ? `${t.whatsNew.emptyNotes} (${fetchError})` : t.whatsNew.emptyNotes}
              </p>
              {isTauriRuntime() ? (
                <button
                  type="button"
                  className="about-updates-btn is-sm"
                  onClick={() => void loadLiveNotes(payload)}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  <span>{t.whatsNew.refreshNotes}</span>
                </button>
              ) : null}
            </div>
          )}

          {isUpdatePreview && installPhase === 'downloading' ? (
            <div className="about-updates-banner is-available">
              <div className="about-updates-row">
                <span className="about-updates-inline">
                  <Loader2 size={14} className="updater-spin" aria-hidden="true" />
                  <span>
                    {t.updateBadge.downloading} v{payload.version}…
                  </span>
                </span>
                {progressPct !== null ? (
                  <span className="about-updates-ver-pill" dir="ltr">
                    {progressPct}%
                  </span>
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
                <span>{t.settings.installerLaunched}</span>
              </span>
            </div>
          ) : null}

          {isUpdatePreview && installPhase === 'error' ? (
            <div className="about-updates-banner is-error">
              <span className="about-updates-error-text">
                {installError ?? t.updateBadge.updateFailed}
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
            <span>{t.common.openOnGitHub}</span>
          </button>

          <div className="whats-new-foot-actions">
            {isUpdatePreview && payload.update ? (
              <>
                <button type="button" className="about-updates-btn" onClick={dismiss}>
                  {t.common.later}
                </button>
                <button
                  type="button"
                  className="about-updates-btn is-primary"
                  disabled={installPhase === 'downloading'}
                  onClick={startInstall}
                  data-testid="whats-new-install"
                >
                  {installPhase === 'downloading' ? (
                    <Loader2 size={14} className="updater-spin" aria-hidden="true" />
                  ) : (
                    <ArrowDownCircle size={14} aria-hidden="true" />
                  )}
                  <span>
                    {installPhase === 'error'
                      ? `${t.whatsNew.retryBtn} v${payload.version}`
                      : installPhase === 'launching'
                        ? t.settings.installUpdate
                        : `${t.whatsNew.installBtn} v${payload.version}`}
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
                {t.common.gotIt}
              </button>
            )}
          </div>
        </footer>
      </section>
    </div>
  );
}
