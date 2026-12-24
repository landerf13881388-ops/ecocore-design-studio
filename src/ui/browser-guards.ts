/**
 * Desktop-shell behaviour guards (v38.3).
 *
 * The Tauri WebView is a browser engine, and two browser behaviours leak
 * through into the app that a desktop design tool must not have:
 *
 *  1. The native right-click menu ("Back / Refresh / Save as / Print /
 *     Inspect…") appears wherever the app does not render its own context
 *     menu — the Start Center background, headers, panel gutters, dialogs.
 *  2. Native text selection: Ctrl/Cmd+A paints every label in the window
 *     blue (the classic browser select-everything), and double-click or drag
 *     selects words in the chrome. The editor shell already swallowed Ctrl+A
 *     over the canvas, but the Start Center and focus edge cases (a menu
 *     dropdown open, focus on the document body) still reached the WebView's
 *     default action.
 *
 * Two guards close both leaks, trigger-agnostic:
 *
 *  - `contextmenu` is preventDefault()-ed document-wide, EXCEPT when the
 *    event target is an editable surface (input / textarea / select /
 *    contenteditable) where the native menu is the only copy/paste
 *    affordance a right-click still offers. The app's own React context
 *    menus are unaffected: they are synthetic handlers that do not depend on
 *    the native default, and preventDefault() never stops their propagation.
 *  - Ctrl/Cmd+A keydown is preventDefault()-ed document-wide in the CAPTURE
 *    phase for non-editable targets, so the WebView's select-everything can
 *    never fire — no matter which surface has focus. preventDefault() only
 *    cancels the default action; the editor shell's own select-all handler
 *    (window bubble phase) still runs afterwards and selects canvas content
 *    exactly as before. Editable targets keep the native
 *    select-all-inside-the-field.
 *
 * The visual half lives in styles.css: `user-select: none` on the app root
 * with editable surfaces opting back in — that is what kills double-click and
 * drag word selection, which no keydown guard can cover.
 */

/** Handle returned by {@link installBrowserGuards}; removes both listeners. */
export interface BrowserGuardsHandle {
  dispose(): void;
}

/**
 * True when the event target is a surface where native browser behaviour is
 * wanted: text fields (input/textarea/select) and anything contenteditable.
 * The inline text editor is a textarea; layer rename and every Inspector
 * field are inputs — all of them keep native selection and the native
 * right-click menu. `instanceof HTMLElement` also filters Document/window
 * targets (right-click on a blank spot targets `body`, never null, but a
 * synthetic event may carry anything).
 */
export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * Install the document-level guards. Idempotent per call site: each call
 * registers one pair of listeners and returns a handle that removes them.
 * `doc` is injectable so tests can install against a fresh document.
 */
export function installBrowserGuards(doc: Document = document): BrowserGuardsHandle {
  const onContextMenu = (event: MouseEvent): void => {
    if (isEditableEventTarget(event.target)) return;
    // No app context menu covers this surface and the target is not a text
    // field: swallow the WebView's Back/Refresh/Print menu entirely.
    event.preventDefault();
  };

  const onSelectAllShortcut = (event: KeyboardEvent): void => {
    // `event.code` is layout-independent, so a Persian keyboard layout hits
    // the same guard as the physical Ctrl+A the shell handler checks.
    if (!(event.ctrlKey || event.metaKey) || event.code !== 'KeyA') return;
    if (isEditableEventTarget(event.target)) return;
    // Capture phase: runs before every surface handler, so even surfaces
    // without their own Ctrl+A wiring (Start Center, open menu dropdowns,
    // focused body) can never trigger the native select-everything.
    event.preventDefault();
  };

  doc.addEventListener('contextmenu', onContextMenu);
  doc.addEventListener('keydown', onSelectAllShortcut, true);

  return {
    dispose(): void {
      doc.removeEventListener('contextmenu', onContextMenu);
      doc.removeEventListener('keydown', onSelectAllShortcut, true);
    },
  };
}
