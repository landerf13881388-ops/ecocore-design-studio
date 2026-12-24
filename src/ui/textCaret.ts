import { panByWorld, worldToScreen, type Camera } from '../engine';
import type { Vec2 } from '../engine';
import { wrapLines } from '../engine/text/wrap';

/**
 * Keeps the live caret inside the viewport while a text edit streams in.
 *
 * Pasting a long paragraph grows an auto-height box far past the stage bottom
 * and leaves the caret (the paste tail) somewhere the user cannot see. Figma
 * pans the canvas so the caret stays visible; this pure helper computes that
 * minimal pan. Returns `null` when the caret is already inside the keep-out
 * margin or the viewport is not measurable yet (jsdom, hidden stage).
 */
export function caretKeepInViewPan(
  camera: Camera,
  viewport: { readonly width: number; readonly height: number },
  caretTop: Vec2,
  caretBottom: Vec2,
  margin = 96,
): Camera | null {
  if (!(viewport.width > 0) || !(viewport.height > 0)) return null;
  if (!(camera.zoom > 0) || !Number.isFinite(camera.zoom)) return null;
  const top = worldToScreen(camera, caretTop);
  const bottom = worldToScreen(camera, caretBottom);
  let dx = 0;
  let dy = 0;
  if (bottom.y > viewport.height - margin) {
    dy = bottom.y - (viewport.height - margin);
  } else if (top.y < margin) {
    dy = top.y - margin;
  }
  if (bottom.x > viewport.width - margin) {
    dx = bottom.x - (viewport.width - margin);
  } else if (top.x < margin) {
    dx = top.x - margin;
  }
  if (dx === 0 && dy === 0) return null;
  // panByWorld shifts content on screen by `+delta × zoom`, so the caret at
  // screen `bottom` lands exactly on the viewport edge minus the margin.
  return panByWorld(camera, { x: -dx / camera.zoom, y: -dy / camera.zoom });
}

/**
 * The visual line a caret offset lands on. Wrapped modes lay the prefix out
 * with the shared wrap engine, so the estimate matches the canvas; unwrapped
 * (auto-width) text just counts explicit breaks.
 */
export function caretLineIndex(
  prefix: string,
  wraps: boolean,
  maxWidth: number,
  measure: ((text: string) => number) | null,
  letterSpacing = 0,
): number {
  if (!wraps || maxWidth <= 0 || measure === null) {
    let index = 0;
    for (const char of prefix) if (char === '\n') index += 1;
    return index;
  }
  return Math.max(0, wrapLines(prefix, maxWidth, measure, letterSpacing).length - 1);
}
