import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  UPDATE_AVAILABLE_EVENT,
  checkForAppUpdate,
  cleanupStaleUpdateFiles,
  downloadAndInstallUpdate,
  formatReleaseDate,
  getLastAvailableUpdate,
  openExternalUpdateUrl,
  type AvailableAppUpdate,
} from '../shell/app-updater';
import { formatInvokeError, isTauriRuntime } from '../shell/native-project-file';
import { ReleaseNotesView } from './ReleaseNotesView';

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

type UpdatePhase = 'available' | 'downloading' | 'launching' | 'error';

export function UpdateBadge() {
  const [update, setUpdate] = useState<AvailableAppUpdate | null>(() => getLastAvailableUpdate());
  const [phase, setPhase] = useState<UpdatePhase>('available');
  const [progressPct, setProgressPct] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dismissedTag, setDismissedTag] = useState<string | null>(null);
  const [notesExpanded, setNotesExpanded] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;

    const runCheck = async () => {
      try {
        const found = await checkForAppUpdate();
        if (cancelled) return;
        setUpdate(found);
        if (found !== null) {
          setPhase((prev) => (prev === 'downloading' || prev === 'launching' ? prev : 'available'));
        }
      } catch {
        // Silent: background update checks must never interrupt offline work.
      }
    };

    const onManualUpdate = (event: Event) => {
      const detail = (event as CustomEvent<AvailableAppUpdate | null>).detail;
      if (detail === null || detail === undefined) {
        setUpdate(null);
        setNotesExpanded(false);
        return;
      }
      setUpdate(detail);
      setDismissedTag(null);
      setPhase((prev) => (prev === 'downloading' || prev === 'launching' ? prev : 'available'));
    };

    window.addEventListener(UPDATE_AVAILABLE_EVENT, onManualUpdate);
    const initialTimer = window.setTimeout(() => void runCheck(), 3_500);
    const cleanupTimer = window.setTimeout(() => void cleanupStaleUpdateFiles(), 8_000);
    const interval = window.setInterval(() => void runCheck(), CHECK_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.removeEventListener(UPDATE_AVAILABLE_EVENT, onManualUpdate);
      window.clearTimeout(initialTimer);
      window.clearTimeout(cleanupTimer);
      window.clearInterval(interval);
    };
  }, []);

  const startInstall = useCallback(async () => {
    if (update === null || phase === 'downloading' || phase === 'launching') return;
    setPhase('downloading');
    setProgressPct(0);
    setErrorMsg(null);
    setNotesExpanded(false);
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
          setPhase('launching');
        }
      });
      setPhase('launching');
    } catch (error) {
      setErrorMsg(formatInvokeError(error));
      setPhase('error');
    }
  }, [phase, update]);

  if (update === null || dismissedTag === update.tagName) return null;

  const hasNotes = update.releaseNotes !== null && update.releaseNotes.length > 0;
  const releaseDate = formatReleaseDate(update.publishedAt);

  return (
    <div
      className={`update-badge${notesExpanded && phase === 'available' ? ' is-expanded' : ''}`}
      role="status"
      aria-live="polite"
      data-testid="app-update-badge"
    >
      {phase === 'available' && (
        <>
          <div className="update-badge-row">
            <button
              type="button"
              onClick={() => void startInstall()}
              className="update-badge-trigger"
            >
              <ArrowDownCircle size={15} className="update-badge-icon" aria-hidden="true" />
              <span>Update available</span>
              <span className="update-badge-pill">v{update.version}</span>
            </button>
            <div className="update-badge-actions">
              {hasNotes ? (
                <button
                  type="button"
                  onClick={() => setNotesExpanded((prev) => !prev)}
                  aria-expanded={notesExpanded}
                  aria-label="Toggle release notes"
                  className="update-badge-notes-toggle"
                  title={notesExpanded ? 'Hide release notes' : 'What’s new'}
                >
                  <span>Changes</span>
                  {notesExpanded ? (
                    <ChevronDown size={12} aria-hidden="true" />
                  ) : (
                    <ChevronUp size={12} aria-hidden="true" />
                  )}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setDismissedTag(update.tagName)}
                aria-label="Dismiss update notification"
                className="update-badge-close"
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          </div>

          {notesExpanded && update.releaseNotes !== null ? (
            <div className="update-badge-notes-panel" data-testid="app-update-notes">
              <div className="update-badge-notes-meta">
                <span>What&apos;s new in v{update.version}</span>
                {releaseDate !== null ? (
                  <span className="about-updates-date">{releaseDate}</span>
                ) : null}
              </div>
              <ReleaseNotesView notes={update.releaseNotes} className="is-compact" />
              <div className="update-badge-actions">
                <button
                  type="button"
                  onClick={() => void startInstall()}
                  className="about-updates-btn is-primary is-sm"
                >
                  <ArrowDownCircle size={12} aria-hidden="true" />
                  <span>Install v{update.version}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void openExternalUpdateUrl(update.releaseUrl)}
                  className="update-badge-link"
                >
                  <ExternalLink size={11} aria-hidden="true" />
                  <span>Release page</span>
                </button>
              </div>
            </div>
          ) : null}
        </>
      )}

      {phase === 'downloading' && (
        <>
          <div className="update-badge-progress-head">
            <span className="about-updates-inline">
              <Loader2 size={13} className="updater-spin update-badge-icon" aria-hidden="true" />
              <span>Downloading v{update.version}…</span>
            </span>
            {progressPct !== null && <span className="update-badge-pct">{progressPct}%</span>}
          </div>
          <div className="updater-progress-track">
            <div
              className="updater-progress-fill"
              style={{ width: `${Math.max(4, progressPct ?? 25)}%` }}
            />
          </div>
        </>
      )}

      {phase === 'launching' && (
        <div className="update-badge-row">
          <span className="update-badge-ok">
            <CheckCircle2 size={15} aria-hidden="true" />
            <span>Installer launched — follow setup</span>
          </span>
          <button
            type="button"
            onClick={() => setDismissedTag(update.tagName)}
            aria-label="Dismiss update notification"
            className="update-badge-close"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {phase === 'error' && (
        <>
          <div className="update-badge-row">
            <span className="update-badge-error" title={errorMsg ?? 'Update failed'}>
              {errorMsg ?? 'Update failed'}
            </span>
            <button
              type="button"
              onClick={() => setDismissedTag(update.tagName)}
              aria-label="Dismiss update notification"
              className="update-badge-close"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
          <div className="update-badge-actions">
            <button
              type="button"
              onClick={() => void startInstall()}
              className="update-badge-action"
            >
              <RefreshCw size={11} aria-hidden="true" />
              <span>Retry</span>
            </button>
            <button
              type="button"
              onClick={() => void openExternalUpdateUrl(update.releaseUrl)}
              className="update-badge-link"
            >
              <ExternalLink size={11} aria-hidden="true" />
              <span>Release page</span>
            </button>
          </div>
        </>
      )}
    </div>
  );
}
