import { useCallback, useEffect, useState } from 'react';
import { ArrowDownCircle, ExternalLink, Loader2, RefreshCw, X } from 'lucide-react';
import {
  UPDATE_AVAILABLE_EVENT,
  checkForAppUpdate,
  downloadAndInstallUpdate,
  type AvailableAppUpdate,
} from '../shell/app-updater';
import { formatInvokeError, isTauriRuntime } from '../shell/native-project-file';

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

type UpdatePhase = 'available' | 'downloading' | 'launching' | 'error';

export function UpdateBadge() {
  const [update, setUpdate] = useState<AvailableAppUpdate | null>(null);
  const [phase, setPhase] = useState<UpdatePhase>('available');
  const [progressPct, setProgressPct] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dismissedTag, setDismissedTag] = useState<string | null>(null);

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
        // Silent: update checks must never interrupt offline work.
      }
    };

    const onManualUpdate = (event: Event) => {
      const detail = (event as CustomEvent<AvailableAppUpdate | null>).detail;
      if (detail !== null && detail !== undefined) {
        setUpdate(detail);
        setDismissedTag(null);
        setPhase((prev) => (prev === 'downloading' || prev === 'launching' ? prev : 'available'));
      }
    };

    window.addEventListener(UPDATE_AVAILABLE_EVENT, onManualUpdate);
    const initialTimer = window.setTimeout(() => void runCheck(), 4_000);
    const interval = window.setInterval(() => void runCheck(), CHECK_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.removeEventListener(UPDATE_AVAILABLE_EVENT, onManualUpdate);
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, []);

  const startInstall = useCallback(async () => {
    if (update === null || phase === 'downloading' || phase === 'launching') return;
    setPhase('downloading');
    setProgressPct(0);
    setErrorMsg(null);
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

  return (
    <div
      className="fixed bottom-3.5 left-3.5 z-50 flex flex-col gap-1.5 rounded-xl border border-violet-500/40 bg-[#101118]/95 px-3 py-2 text-xs text-zinc-100 shadow-[0_8px_28px_rgba(0,0,0,0.55),0_0_0_1px_rgba(139,92,246,0.18)]"
      role="status"
      aria-live="polite"
      data-testid="app-update-badge"
    >
      <div className="flex items-center gap-2">
        {phase === 'available' && (
          <>
            <button
              type="button"
              onClick={() => void startInstall()}
              className="flex cursor-pointer items-center gap-1.5 font-medium text-zinc-100 transition-colors hover:text-violet-300"
            >
              <ArrowDownCircle className="h-3.5 w-3.5 text-violet-400" aria-hidden="true" />
              <span>Update available</span>
              <span className="rounded-md bg-violet-500/20 px-1.5 py-0.5 font-mono text-[10px] text-violet-200">
                v{update.version}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setDismissedTag(update.tagName)}
              aria-label="Dismiss update notification"
              className="ml-0.5 cursor-pointer rounded p-0.5 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </>
        )}

        {phase === 'downloading' && (
          <div className="flex min-w-[168px] flex-col gap-1">
            <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-200">
              <span className="flex items-center gap-1.5">
                <Loader2 className="h-3 w-3 animate-spin text-violet-400" aria-hidden="true" />
                Downloading v{update.version}…
              </span>
              {progressPct !== null && <span className="font-mono text-violet-300">{progressPct}%</span>}
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-800">
              <div
                className="h-full rounded-full bg-violet-500 transition-[width] duration-150"
                style={{ width: `${progressPct ?? 35}%` }}
              />
            </div>
          </div>
        )}

        {phase === 'launching' && (
          <div className="flex items-center gap-2 text-[11px] text-emerald-300">
            <ArrowDownCircle className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Installer launched — follow setup to finish</span>
          </div>
        )}

        {phase === 'error' && (
          <div className="flex max-w-[240px] flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px] text-rose-300">
              <span className="truncate" title={errorMsg ?? 'Update failed'}>
                {errorMsg ?? 'Update failed'}
              </span>
              <button
                type="button"
                onClick={() => setDismissedTag(update.tagName)}
                aria-label="Dismiss update notification"
                className="cursor-pointer rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void startInstall()}
                className="flex cursor-pointer items-center gap-1 rounded-md bg-violet-500/20 px-2 py-0.5 text-[10px] font-medium text-violet-200 hover:bg-violet-500/30"
              >
                <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
                Retry
              </button>
              <a
                href={update.releaseUrl}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1 text-[10px] text-zinc-400 hover:text-zinc-200"
              >
                <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                Release page
              </a>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
