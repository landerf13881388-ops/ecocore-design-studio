/**
 * v50 — Shift+wheel stays a VERTICAL scroll inside panels.
 *
 * Chromium turns shift+wheel into a horizontal scroll by default. Panel bodies
 * (Assets, Layers) never overflow horizontally, so holding Shift while range-
 * selecting tiles and wheel-scrolling to the end of the list did nothing at
 * all — the exact "shift-click item 1, keep shift, scroll, shift-click the
 * last item" flow that selects a range was unreachable past the first screen.
 *
 * This installs a non-passive wheel listener that re-interprets
 * shift+vertical-delta as plain vertical scrolling (the browser's own
 * deltaMode-aware line/page sizing). Ctrl+wheel (browser zoom) and plain
 * wheels are left to the platform.
 */

/** Installs the translator on `element`; returns a disposer. */
export function installShiftWheelVerticalScroll(element: HTMLElement): () => void {
  const onWheel = (event: WheelEvent): void => {
    if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.defaultPrevented) return;
    // Only translate when the gesture is vertical to begin with; a genuinely
    // horizontal shift+wheel (trackpad side-swipe) keeps its meaning.
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    const amount =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? event.deltaY * 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? event.deltaY * element.clientHeight
          : event.deltaY;
    element.scrollTop += amount;
  };
  element.addEventListener('wheel', onWheel, { passive: false });
  return () => {
    element.removeEventListener('wheel', onWheel);
  };
}
