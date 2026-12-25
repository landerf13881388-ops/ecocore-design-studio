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
  UPDATE_AVAILABLE_EVENT,
  checkForAppUpdate,
  cleanupStaleUpdateFiles,
  getLastAvailableUpdate,
  getUpdateInstallState,
  openExternalUpdateUrl,
  startSharedUpdateInstall,
  subscribeUpdateInstallState,
  type AvailableAppUpdate,
  type UpdateInstallState,
} from '../shell/app-updater';
import { isTauriRuntime } from '../shell/native-project-file';
import { openWhatsNewDialog } from './WhatsNewDialog';

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

export function UpdateBadge() {
  const [update, setUpdate] = useState<AvailableAppUpdate | null>(() => getLastAvailableUpdate());
  const [installState, setInstallState] = useState<UpdateInstallState>(() =>
    getUpdateInstallState(),
  );
  const [dismissedTag, setDismissedTag] = useState<string | null>(null);

  useEffect(() => subscribeUpdateInstallState(setInstallState), []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;

    const runCheck = async () => {
      try {
        const found = await checkForAppUpdate();
        if (cancelled) return;
        setUpdate(found);
      } catch {
        // Silent: background update checks must never interrupt offline work.
      }
    };

    const onManualUpdate = (event: Event) => {
      const detail = (event as CustomEvent<AvailableAppUpdate | null>).detail;
      if (detail === null || detail === undefined) {
        setUpdate(null);
        return;
      }
      setUpdate(detail);
      setDismissedTag(null);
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

  const activeUpdate = installState.update ?? update;
  const startInstall = useCallback(() => {
    if (activeUpdate === null) return;
    setDismissedTag(null);
    void startSharedUpdateInstall(activeUpdate);
  }, [activeUpdate]);

  if (activeUpdate === null) return null;

  const isSameInstall = installState.update?.tagName === activeUpdate.tagName;
  const phase =
    isSameInstall && installState.phase !== 'idle' ? installState.phase : 'available';

  if (phase === 'available' && dismissedTag === activeUpdate.tagName) return null;
  if (phase !== 'downloading' && dismissedTag === activeUpdate.tagName) return null;

  const progressPct = isSameInstall ? installState.progressPct : null;
  const errorMsg = isSameInstall ? installState.errorMsg : null;

  return (
    <div
      className="update-badge"
      role="status"
      aria-live="polite"
      data-testid="app-update-badge"
    >
      {phase === 'available' && (
        <div className="update-badge-row">
          <button
            type="button"
            onClick={startInstall}
            className="update-badge-trigger"
          >
            <ArrowDownCircle size={15} className="update-badge-icon" aria-hidden="true" />
            <span>Update available</span>
            <span className="update-badge-pill">v{activeUpdate.version}</span>
          </button>
          <div className="update-badge-actions">
            <button
              type="button"
              onClick={() =>
                openWhatsNewDialog({
                  version: activeUpdate.version,
                  releaseNotes: activeUpdate.releaseNotes,
                  publishedAt: activeUpdate.publishedAt,
                  releaseUrl: activeUpdate.releaseUrl,
                  update: activeUpdate,
                })
              }
              aria-label="Open What's New"
              className="update-badge-notes-toggle"
              title="See what's new in this update"
              data-testid="app-update-changes"
            >
              <Sparkles size={11} aria-hidden="true" />
              <span>Changes</span>
            </button>
            <button
              type="button"
              onClick={() => setDismissedTag(activeUpdate.tagName)}
              aria-label="Dismiss update notification"
              className="update-badge-close"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {phase === 'downloading' && (
        <>
          <div className="update-badge-progress-head">
            <span className="about-updates-inline">
              <Loader2 size={13} className="updater-spin update-badge-icon" aria-hidden="true" />
              <span>Downloading v{activeUpdate.version}…</span>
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
            onClick={() => setDismissedTag(activeUpdate.tagName)}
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
              onClick={() => setDismissedTag(activeUpdate.tagName)}
              aria-label="Dismiss update notification"
              className="update-badge-close"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
          <div className="update-badge-actions">
            <button
              type="button"
              onClick={startInstall}
              className="update-badge-action"
            >
              <RefreshCw size={11} aria-hidden="true" />
              <span>Retry</span>
            </button>
            <button
              type="button"
              onClick={() => void openExternalUpdateUrl(activeUpdate.releaseUrl)}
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
