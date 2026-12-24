import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauriRuntime } from '../shell/native-project-file';

/**
 * The app-close guard: closing the whole window (title-bar X, Alt+F4) must
 * meet the same unsaved-changes dialog as closing a project. Tauri delivers
 * the OS close as a cancellable request; while the document is dirty the
 * guard vetoes it and hands the decision to the app's own dialog.
 *
 * The window surface is injectable so the guard logic is unit-testable
 * without a webview runtime.
 */
export interface AppCloseWindow {
  onCloseRequested(
    handler: (event: { preventDefault(): void }) => void,
  ): Promise<() => void>;
  destroy(): Promise<void>;
}

/** The real window when running inside Tauri, otherwise `null`. */
export function appCloseWindow(): AppCloseWindow | null {
  if (!isTauriRuntime()) return null;
  try {
    return getCurrentWindow();
  } catch {
    // The runtime flag is set but the window metadata is missing — a partial
    // or mocked environment. Treat it as "no window to guard".
    return null;
  }
}

/**
 * Watches the window close request. A clean document lets the OS close
 * proceed untouched; a dirty one is vetoed once and `onConfirmNeeded` fires
 * so the app can raise its unsaved-changes dialog.
 *
 * Returns the disposer; it is safe to call while the subscription promise is
 * still in flight.
 */
export function watchAppClose(
  getWindow: () => AppCloseWindow | null,
  handlers: {
    /** Live dirty read — evaluated at close-request time, not subscribe time. */
    isDirty: () => boolean;
    /** Called after a vetoed close so the app can raise its dialog. */
    onConfirmNeeded: () => void;
  },
): () => void {
  const appWindow = getWindow();
  if (appWindow === null) return () => {};
  let disposed = false;
  let unlisten: (() => void) | null = null;
  appWindow
    .onCloseRequested((event) => {
      if (!handlers.isDirty()) return;
      // Veto the native close first — the dialog decides what happens next.
      event.preventDefault();
      handlers.onConfirmNeeded();
    })
    .then((dispose) => {
      if (disposed) dispose();
      else unlisten = dispose;
    })
    .catch(() => {
      // A runtime without the window API must never break the editor.
    });
  return () => {
    disposed = true;
    if (unlisten !== null) unlisten();
  };
}

/**
 * Finishes a vetoed close: destroys the window, which ends the process.
 * `destroy` (not `close`) is deliberate — `close` would raise another close
 * request and reopen the dialog it is meant to resolve.
 */
export async function destroyAppWindow(
  getWindow: () => AppCloseWindow | null,
): Promise<void> {
  const appWindow = getWindow();
  if (appWindow === null) return;
  try {
    await appWindow.destroy();
  } catch {
    // Already gone, or the runtime refused — nothing left to do.
  }
}
