import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  DocumentFormatError,
  UnsupportedDocumentVersionError,
} from '../engine';
import {
  formatInvokeError,
  isTauriRuntime,
  nativeProjectFileBridge,
  type NativeRecentProject,
} from '../shell/native-project-file';
import { autosaveBridge, type AutosaveSnapshot } from '../shell/autosave';
import {
  openProjectFile,
  type ProjectFileHandle,
} from './project-file';
import {
  createNewEditorSession,
  loadEditorSession,
  loadEditorSessionRanged,
  type EditorSession,
  type EditorSessionBinding,
} from './editor-session';
import {
  createRangedReaderPair,
  createRangedNativeInput,
  type RangedNativeInput,
} from '../shell/native-ranged-open';
import { EditorShell } from './EditorShell';
import { NewDocumentDialog } from './NewDocumentDialog';
import { StartCenter } from './StartCenter';
import { BusyOverlay } from './DotMatrixLoader';
import { remainingLoaderDelay } from './busy-gate';
import { createOpenTrace } from './open-trace';
import { setTraceEcho } from '../engine/document/trace-echo';
import { applyAppTheme, loadAppTheme } from './app-theme';
import { applyStudioPreferencesToRoot, readStudioPreferences } from './studio-preferences';
import { deleteThumbnail } from './thumbnail-store';
import { UpdateBadge } from './UpdateBadge';
import { WhatsNewDialog } from './WhatsNewDialog';
import { OnboardingDialog } from './OnboardingDialog';

// v51.5: one terminal echo sink for the whole app, installed at module scope
// (before any trace can finish). In the Tauri runtime every SaveTrace and
// OpenTrace report is ALSO forwarded to the Rust `native_log` command, so
// the launcher terminal shows the same lines as the DevTools console — the
// user watches the terminal, and the Rust-side traces already print there.
// In the browser/tests there is no native runtime and no sink.
if (isTauriRuntime()) {
  setTraceEcho((line) => nativeProjectFileBridge.echoLine(line));
}

type NoticeTone = 'success' | 'error' | 'info' | 'warning';

interface AppNotice {
  readonly message: string;
  readonly tone: NoticeTone;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

/**
 * v36.8: Tauri command failures (`Result<_, String>`) reject with the raw
 * string, not an `Error` — so `error instanceof Error` was false and notices
 * like Delete showed only the generic "Could not delete project" with the
 * actual reason swallowed. This recovers the detail from both shapes.
 */
function describeCommandError(error: unknown): string | null {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string' && error.trim() !== '') return error;
  return null;
}

function NoticeToneIcon({ tone }: { readonly tone: NoticeTone }) {
  if (tone === 'success') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.4" />
        <path d="M5.2 8.2L7.2 10.2L11 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (tone === 'error') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.4" />
        <path d="M5.8 5.8L10.2 10.2M10.2 5.8L5.8 10.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  if (tone === 'warning') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M8 2.2L14 13H2L8 2.2Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        <path d="M8 6.2V9.3M8 11.2V11.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 7.2V11.2M8 5V5.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function LauncherNotice({ notice, onDismiss }: { notice: AppNotice | null; onDismiss: () => void }) {
  if (notice === null) return null;
  return (
    <div
      className={`app-notice app-notice-${notice.tone}`}
      role={notice.tone === 'error' ? 'alert' : 'status'}
      aria-live={notice.tone === 'error' ? 'assertive' : 'polite'}
      data-testid="app-notice"
    >
      <span className="app-notice-icon" aria-hidden="true">
        <NoticeToneIcon tone={notice.tone} />
      </span>
      <span className="app-notice-message">{notice.message}</span>
      <button
        type="button"
        className="app-notice-dismiss"
        aria-label="Dismiss notification"
        title="Dismiss notification"
        onClick={onDismiss}
      >
        ×
      </button>
    </div>
  );
}

export function App() {
  const [editorSession, setEditorSession] = useState<EditorSession | null>(null);
  const view = editorSession === null ? 'launcher' : 'editor';
  const [newDocumentOpen, setNewDocumentOpen] = useState(false);
  const [recentProjects, setRecentProjects] = useState<NativeRecentProject[]>([]);
  const [recentProjectsLoading, setRecentProjectsLoading] = useState(false);
  const [recentProjectsError, setRecentProjectsError] = useState<string | null>(null);
  const [notice, setNotice] = useState<AppNotice | null>(null);
  // Crash-recovery snapshot offered on the Start Center (autosave v19). It is
  // resolved only by Recover or Discard — never silently.
  const [recovery, setRecovery] = useState<AutosaveSnapshot | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(null);
  // Dot-matrix overlay for user-initiated opens (file picker, recents,
  // recovery). Held for a beat so the animation is perceptible.
  const [opening, setOpening] = useState<string | null>(null);
  const openingStartedAtRef = useRef(0);
  const openInputRef = useRef<HTMLInputElement | null>(null);
  const launchProjectCheckedRef = useRef(false);

  const notify = useCallback((message: string, tone: NoticeTone = 'info') => {
    setNotice({ message, tone });
  }, []);

  const refreshRecentProjects = useCallback(async (): Promise<void> => {
    if (!isTauriRuntime()) {
      setRecentProjects([]);
      setRecentProjectsError(null);
      return;
    }
    setRecentProjectsLoading(true);
    setRecentProjectsError(null);
    try {
      setRecentProjects(await nativeProjectFileBridge.listRecentProjects());
    } catch (error) {
      setRecentProjectsError(
        error instanceof Error
          ? `Could not load recent projects: ${error.message}`
          : 'Could not load recent projects',
      );
    } finally {
      setRecentProjectsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (view === 'launcher') void refreshRecentProjects();
  }, [refreshRecentProjects, view]);

  // Re-assert the persisted theme on mount. The inline script in index.html
  // already applied it before first paint (no flash); this covers remounts
  // and environments without that script (tests).
  useEffect(() => {
    applyAppTheme(loadAppTheme());
    applyStudioPreferencesToRoot(readStudioPreferences());
  }, []);

  // Reads the crash-recovery slot every time the Start Center becomes visible.
  // A missing slot clears any stale offer from a previous launcher visit.
  useEffect(() => {
    if (view !== 'launcher') return;
    let cancelled = false;
    void (async () => {
      try {
        const snapshot = await autosaveBridge.read();
        if (!cancelled) setRecovery(snapshot);
      } catch {
        if (!cancelled) setRecovery(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [view]);

  /**
   * v51: the open loader now covers the FILE READ too, not only the parse.
   * The Tauri read ships the whole container through IPC (hundreds of MB for
   * a large asset library) — doing that before the overlay appeared was the
   * "1-2 s dead delay before the loading animation" report.
   */
  const openSessionWithLoader = useCallback(
    async (
      fileName: string,
      binding: EditorSessionBinding,
      // v51.5: the read callback receives the trace id so the native read can
      // print its own disk-side timing line into the same terminal. v51.6: a
      // native open may return a ranged reader instead of bytes — the whole
      // multi-hundred-MB payload then never crosses the WebView IPC bridge.
      read: (traceId: string) => Promise<Blob | Uint8Array | RangedNativeInput>,
    ): Promise<boolean> => {
      setNotice(null);
      setOpening(fileName);
      openingStartedAtRef.current = Date.now();
      // v51.4: the Start Center's opens (Open dialog, Recent list, recovery)
      // now report the same OpenTrace line as the in-editor opens — v51.3 had
      // instrumented only the in-editor path, so a launcher open produced no
      // [Studio][OpenTrace] line at all. read = the loader callback (the
      // native IPC byte read), parse/hydrate are recorded inside
      // loadEditorSession. finish() runs BEFORE the perceptible-beat padding
      // so totalMs measures real work, never the artificial minimum.
      const trace = createOpenTrace();
      try {
        try {
          trace.begin('read');
          let input: Blob | Uint8Array | RangedNativeInput;
          try {
            input = await read(trace.id);
          } finally {
            trace.end('read');
          }
          // v50: Blobs ride the zero-copy container reader all the way through.
          // v51.6: ranged native inputs open through byte windows instead —
          // the measured range-transfer time overrides this umbrella stage.
          const loaded =
            input instanceof Blob || input instanceof Uint8Array
              ? await loadEditorSession(input, fileName, binding, trace)
              : await loadEditorSessionRanged(input.reader, fileName, binding, trace, input.hydrationReader);
          if (loaded.hydrationFailures > 0) {
            notify(
              `Opened ${fileName} with ${loaded.hydrationFailures} image fallback diagnostic(s)`,
              'warning',
            );
          }
          if (binding.mode === 'native') {
            try {
              setRecentProjects(
                await nativeProjectFileBridge.recordRecentProject(binding.file, fileName, 'opened'),
              );
              setRecentProjectsError(null);
            } catch (error) {
              notify(
                `Project opened, but Recent could not be updated: ${formatInvokeError(error)}`,
                'warning',
              );
            }
          }
          if (loaded.session.store.documentStorageKind === 'studio-container') {
            notify(`Opened ${fileName}`, 'success');
          }
          setEditorSession(loaded.session);
          return true;
        } catch (error) {
          if (error instanceof UnsupportedDocumentVersionError) {
            notify('Cannot open this project: it was created by a newer app version.', 'error');
          } else if (error instanceof DocumentFormatError) {
            notify(`Cannot open project: ${error.message}`, 'error');
          } else {
            notify(`Cannot open project: ${formatInvokeError(error)}`, 'error');
          }
          return false;
        }
      } finally {
        // v51.4: report even failed opens — abandoned stages still count, so
        // the line never hides time that was spent.
        trace.finish(fileName);
        const wait = remainingLoaderDelay(openingStartedAtRef.current);
        if (wait > 0) await new Promise((resolve) => window.setTimeout(resolve, wait));
        setOpening(null);
      }
    },
    [notify],
  );

  const openSessionFromBytes = useCallback(
    async (input: Blob | Uint8Array, fileName: string, binding: EditorSessionBinding): Promise<boolean> =>
      openSessionWithLoader(fileName, binding, () => Promise.resolve(input)),
    [openSessionWithLoader],
  );

  const loadProjectBlob = useCallback(
    async (file: Blob, fileName: string, handle: ProjectFileHandle | null): Promise<boolean> => {
      try {
        // v50: no full-file blobToBytes conversion — the container reader is
        // slice-based and only the central directory + JSON entries are read.
        return await openSessionFromBytes(file, fileName, {
          mode: 'browser',
          handle,
        });
      } catch (error) {
        notify(`Cannot open project: ${formatInvokeError(error)}`, 'error');
        return false;
      }
    },
    [notify, openSessionFromBytes],
  );

  const onOpenFileInput = useCallback(
    (event: ChangeEvent<HTMLInputElement>): void => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file !== undefined) void loadProjectBlob(file, file.name, null);
    },
    [loadProjectBlob],
  );

  const openProject = useCallback(async (): Promise<void> => {
    try {
      if (isTauriRuntime()) {
        // v51: dialog first (OS-modal), then the whole-file read UNDER the
        // loader — the pre-loader dead delay is gone. v51.6: the read is now
        // a ranged reader — only the container's directory + JSON entries
        // cross the bridge; image payloads hydrate from byte ranges.
        const picked = await nativeProjectFileBridge.beginOpenProject();
        if (picked === null) return;
        await openSessionWithLoader(
          picked.fileName,
          { mode: 'native', file: picked },
          async (traceId) => {
            // v51.7: the pump binds the pair's silent sibling — no per-asset
            // native-range lines; ONE aggregate hydrate line instead.
            const pair = await createRangedReaderPair(nativeProjectFileBridge, picked, traceId);
            return createRangedNativeInput(pair.open, pair.hydration);
          },
        );
        return;
      }
      const picked = await openProjectFile();
      if (picked === null) {
        openInputRef.current?.click();
        return;
      }
      await loadProjectBlob(picked.file, picked.fileName, picked.handle);
    } catch (error) {
      if (isAbortError(error)) return;
      notify(error instanceof Error ? `Cannot open project: ${error.message}` : 'Cannot open project', 'error');
    }
  }, [loadProjectBlob, notify, openSessionWithLoader]);

  const openRecentProject = useCallback(
    async (recordId: string): Promise<void> => {
      if (!isTauriRuntime()) {
        notify('Recent project reopening is available in the Windows app.', 'warning');
        return;
      }
      try {
        // v51: registration first, then the byte read under the loader.
        // v51.6: that read is the ranged reader, not the whole file.
        const file = await nativeProjectFileBridge.beginOpenRecentProject(recordId);
        await openSessionWithLoader(file.fileName, { mode: 'native', file }, async (traceId) => {
          // v51.7: same pair — open-time reads traced, hydration silent.
          const pair = await createRangedReaderPair(nativeProjectFileBridge, file, traceId);
          return createRangedNativeInput(pair.open, pair.hydration);
        });
      } catch (error) {
        notify(
          error instanceof Error ? `Cannot open recent project: ${error.message}` : 'Cannot open recent project',
          'error',
        );
        await refreshRecentProjects();
      }
    },
    [notify, openSessionWithLoader, refreshRecentProjects],
  );

  // Opens a `.studio` / `.json` file passed through OS launch arguments
  // (e.g. double-clicking a project in Windows Explorer).
  useEffect(() => {
    if (!isTauriRuntime() || launchProjectCheckedRef.current) return;
    launchProjectCheckedRef.current = true;
    void (async () => {
      try {
        const launchFile = await nativeProjectFileBridge.takeLaunchProject();
        if (launchFile === null) return;
        await openSessionWithLoader(
          launchFile.fileName,
          { mode: 'native', file: launchFile },
          async (traceId) => {
            const pair = await createRangedReaderPair(nativeProjectFileBridge, launchFile, traceId);
            return createRangedNativeInput(pair.open, pair.hydration);
          },
        );
      } catch (error) {
        notify(`Cannot open project: ${formatInvokeError(error)}`, 'error');
      }
    })();
  }, [notify, openSessionWithLoader]);

  const handleMissingRecent = useCallback(
    (project: NativeRecentProject): void => {
      notify(
        `Cannot open ${project.fileName}: the file was not found. It may have been moved or deleted.`,
        'error',
      );
    },
    [notify],
  );

  /** Opens the recovered snapshot as an unlinked session: first Save asks Save As. */
  const recoverAutosave = useCallback(async (): Promise<void> => {
    const snapshot = recovery;
    if (snapshot === null) return;
    const opened = await openSessionFromBytes(
      snapshot.bytes,
      snapshot.meta.displayName,
      { mode: 'browser', handle: null },
    );
    if (!opened) return;
    setRecovery(null);
    setRecoveryNotice(null);
    try {
      await autosaveBridge.clear();
    } catch {
      // The session is live; a leftover slot is cleared by the next save.
    }
  }, [openSessionFromBytes, recovery]);

  const discardAutosave = useCallback(async (): Promise<void> => {
    setRecovery(null);
    setRecoveryNotice(null);
    try {
      await autosaveBridge.clear();
    } catch {
      // The offer is already gone; a leftover file is inert without its offer.
    }
  }, []);

  /** New/Open/Recent must not silently overwrite an unresolved recovery. */
  const guardPendingRecovery = useCallback((): boolean => {
    if (recovery === null) return false;
    setRecoveryNotice(
      'Resolve the recovered snapshot first — Recover it or Discard it below.',
    );
    return true;
  }, [recovery]);

  /** Delete = recycle the project file (Windows Recycle Bin) + forget entry. */
  const deleteRecentProject = useCallback(
    async (project: NativeRecentProject): Promise<void> => {
      if (!isTauriRuntime()) return;
      try {
        setRecentProjects(await nativeProjectFileBridge.deleteRecentProject(project.recordId));
        // The card is gone; its Start Center thumbnail must not linger.
        void deleteThumbnail(project.recordId).catch(() => undefined);
        setRecentProjectsError(null);
        notify(`Deleted ${project.fileName} — moved to the Recycle Bin.`, 'success');
      } catch (error) {
        const detail = describeCommandError(error);
        notify(
          detail !== null
            ? `Could not delete project: ${detail}`
            : 'Could not delete project',
          'error',
        );
      }
    },
    [notify],
  );

  const renameRecentProject = useCallback(
    async (project: NativeRecentProject, newName: string): Promise<void> => {
      if (!isTauriRuntime()) return;
      try {
        setRecentProjects(
          await nativeProjectFileBridge.renameRecentProject(project.recordId, newName),
        );
        setRecentProjectsError(null);
        notify(`Renamed to ${newName}.`, 'success');
      } catch (error) {
        const detail = describeCommandError(error);
        notify(
          detail !== null
            ? `Could not rename project: ${detail}`
            : 'Could not rename project',
          'error',
        );
      }
    },
    [notify],
  );

  const moveRecentProject = useCallback(
    async (project: NativeRecentProject): Promise<void> => {
      if (!isTauriRuntime()) return;
      try {
        const updated = await nativeProjectFileBridge.moveRecentProject(project.recordId);
        if (updated === null) return; // folder picker cancelled — nothing changed
        setRecentProjects(updated);
        setRecentProjectsError(null);
        notify(`Moved ${project.fileName} to its new location.`, 'success');
      } catch (error) {
        const detail = describeCommandError(error);
        notify(
          detail !== null
            ? `Could not move project: ${detail}`
            : 'Could not move project',
          'error',
        );
      }
    },
    [notify],
  );

  const createNewDocument = useCallback((spec: Parameters<typeof createNewEditorSession>[0]): void => {
    try {
      const session = createNewEditorSession(spec);
      setNotice(null);
      setEditorSession(session);
      setNewDocumentOpen(false);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not create document', 'error');
    }
  }, [notify]);

  const noSave = useCallback(async (): Promise<boolean> => false, []);
  const returnToLauncher = useCallback((): void => {
    setNotice(null);
    setEditorSession(null);
  }, []);

  if (view === 'editor') {
    if (editorSession === null) return null;
    return (
      <>
        <EditorShell
          session={editorSession}
          initialNotice={notice}
          onCloseProject={returnToLauncher}
        />
        <UpdateBadge />
        <WhatsNewDialog />
        <OnboardingDialog />
      </>
    );
  }

  return (
    <>
      {opening === null ? null : <BusyOverlay label={`Opening ${opening}…`} testId="opening-overlay" />}
      <StartCenter
        recentProjects={recentProjects}
        loading={recentProjectsLoading}
        error={recentProjectsError}
        recovery={recovery === null ? null : { displayName: recovery.meta.displayName, savedAt: recovery.meta.savedAt }}
        recoveryNotice={recoveryNotice}
        onNew={() => {
          if (!guardPendingRecovery()) setNewDocumentOpen(true);
        }}
        onOpen={() => {
          if (!guardPendingRecovery()) void openProject();
        }}
        onOpenRecent={async (recordId) => {
          if (!guardPendingRecovery()) await openRecentProject(recordId);
        }}
        onRecover={() => void recoverAutosave()}
        onDiscardRecovery={() => void discardAutosave()}
        onMissingRecent={handleMissingRecent}
        onRenameRecent={renameRecentProject}
        onChangeLocation={moveRecentProject}
        onDeleteRecent={deleteRecentProject}
      />
      <input
        ref={openInputRef}
        className="project-file-input"
        type="file"
        accept=".studio,.json,application/json,application/zip"
        aria-label="Choose project file"
        onChange={onOpenFileInput}
      />
      <NewDocumentDialog
        open={newDocumentOpen}
        dirty={false}
        onClose={() => setNewDocumentOpen(false)}
        onCreate={createNewDocument}
        onSave={noSave}
      />
      <LauncherNotice notice={notice} onDismiss={() => setNotice(null)} />
      <UpdateBadge />
      <WhatsNewDialog />
      <OnboardingDialog />
    </>
  );
}
