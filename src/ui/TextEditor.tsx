import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import {
  applyToPoint,
  computeAnchoredTextPosition,
  computeTextEditorTransform,
  layoutText,
  resolveTextDirection,
  worldMatrix,
  type Camera,
  type DocumentStore,
  type NodeId,
  type NodeMap,
  type TextNode,
  type Vec2,
} from '../engine';
import { createTextMeasure, measureTextFontMetrics } from './textMeasure';
import { caretKeepInViewPan, caretLineIndex } from './textCaret';
import { useDocument } from './useDocument';

interface TextEditorProps {
  readonly store: DocumentStore;
  readonly nodeId: NodeId;
  readonly camera: Camera;
  readonly onCommit: () => void;
  readonly onCancel: () => void;
  readonly onUndo: () => boolean;
  readonly onRedo: () => boolean;
  /** Pans the viewport when a long paste pushes the caret out of view. */
  readonly onCameraChange: (camera: Camera) => void;
}

/**
 * Text layers take their name from the first line they hold, Figma-style;
 * empties fall back to the factory name instead of going nameless.
 */
function textNameFor(text: string): string {
  const first = text.split('\n', 1)[0]?.trim() ?? '';
  return first === '' ? 'Text' : first;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Commercial-grade inline text editor (v62.0):
 * - Positioned directly from `worldMatrix` via `computeTextEditorTransform`,
 *   so rotated text (and text inside rotated Groups/Frames) edits smoothly in
 *   its true oriented frame instead of jumping to a flat AABB.
 * - Shares `layoutText` + `computeAnchoredTextPosition` with the painter so
 *   word wrapping (`overflowWrap: break-word`), BiDi/RTL direction, italic,
 *   underline/strikethrough, case transform, vertical align, and centered /
 *   right-aligned anchor preservation all stay 1:1 with canvas ink.
 */
export function TextEditor({
  store,
  nodeId,
  camera,
  onCommit,
  onCancel,
  onUndo,
  onRedo,
  onCameraChange,
}: TextEditorProps) {
  const doc = useDocument(store);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  // Set by onPaste, consumed by the next onChange. A paste moves the caret to
  // the tail of the inserted run — thousands of lines below on a long paste —
  // and the camera must stay where the user is (Figma keeps the viewport
  // anchored on paste). Only caret motion from typing/navigation pans.
  const justPastedRef = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const current = store.getNode(nodeId);
    if (current?.type === 'text') {
      grow(
        el,
        current.autoSize,
        Math.max(20, current.size.width * camera.zoom),
        Math.max(12, current.size.height * camera.zoom),
      );
    }
    el.focus({ preventScroll: true });
    (el.select as (options?: { preventScroll?: boolean }) => void)({ preventScroll: true });
    // Mount-only: positioning stays live through re-renders below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const node = doc.nodes[nodeId];
  if (node === undefined || node.type !== 'text') return null;

  const zoom = camera.zoom;
  const resolvedDirection = resolveTextDirection(node.text, node.textDirection ?? 'auto', 'ltr');

  // Compute exact vertical trim & verticalAlign offsets using shared real font
  // metrics so `<textarea>` aligns 1:1 with Canvas2D in Standard and Cap modes.
  let topTrimLocal = 0;
  let verticalOffsetLocal = 0;
  if (
    node.verticalTrim === 'cap' ||
    (node.autoSize === 'fixed' &&
      node.verticalAlign !== undefined &&
      node.verticalAlign !== 'top')
  ) {
    const measure = createTextMeasure({
      fontFamily: node.fontFamily,
      fontSize: node.fontSize,
      fontWeight: node.fontWeight,
      fontStyle: node.fontStyle,
      letterSpacing: node.letterSpacing,
    });
    const fontMetrics = measureTextFontMetrics({
      fontFamily: node.fontFamily,
      fontSize: node.fontSize,
      fontWeight: node.fontWeight,
      fontStyle: node.fontStyle,
    });
    const laid = layoutText({
      text: node.text,
      fontSize: node.fontSize,
      lineHeight: node.lineHeight,
      autoSize: node.autoSize,
      boxSize: node.size,
      measure,
      fontMetrics,
      letterSpacing: node.letterSpacing,
      paragraphSpacing: node.paragraphSpacing,
      textTransform: node.textTransform,
      verticalAlign: node.verticalAlign,
      verticalTrim: node.verticalTrim,
      textDirection: node.textDirection,
    });
    topTrimLocal = laid.topTrim;
    verticalOffsetLocal = laid.verticalOffset;
  }

  const xform = computeTextEditorTransform(
    doc.nodes,
    nodeId,
    camera,
    topTrimLocal,
    verticalOffsetLocal,
  );
  if (xform === null) return null;

  const boxWidth = node.autoSize === 'auto-width' ? xform.width + 4 : xform.width;
  const boxHeight = xform.height;

  const style: CSSProperties = {
    position: 'absolute',
    left: xform.left,
    top: xform.top,
    width: boxWidth,
    height: boxHeight,
    boxSizing: 'border-box',
    transformOrigin: '0 0',
    transform: xform.cssTransform === 'none' ? undefined : xform.cssTransform,
    fontFamily: node.fontFamily,
    fontSize: node.fontSize * zoom,
    fontWeight: node.fontWeight,
    fontStyle: node.fontStyle === 'italic' ? 'italic' : 'normal',
    fontKerning: 'normal',
    textDecoration:
      node.textDecoration !== undefined && node.textDecoration !== 'none'
        ? node.textDecoration
        : 'none',
    textTransform:
      node.textTransform !== undefined && node.textTransform !== 'none'
        ? node.textTransform
        : 'none',
    color: node.color,
    textAlign: node.textAlign,
    lineHeight: node.lineHeight,
    letterSpacing: node.letterSpacing * zoom,
    padding: 0,
    margin: 0,
    border: 0,
    outline: 'none',
    background: 'transparent',
    resize: 'none',
    overflowX: node.autoSize === 'auto-width' ? 'auto' : 'hidden',
    overflowY: node.autoSize === 'auto-height' ? 'auto' : 'hidden',
    whiteSpace: node.autoSize === 'auto-width' ? 'pre' : 'pre-wrap',
    wordBreak: 'normal',
    overflowWrap: node.autoSize === 'auto-width' ? 'normal' : 'break-word',
    zIndex: 1,
  };

  return (
    <textarea
      ref={ref}
      className="text-editor"
      aria-label={`Edit ${node.name}`}
      dir={resolvedDirection}
      style={style}
      defaultValue={node.text}
      rows={1}
      onChange={(event) => {
        const live = store.getNode(nodeId);
        if (live === undefined || live.type !== 'text') return;
        const text = event.target.value;
        const measure =
          live.autoSize === 'fixed'
            ? null
            : createTextMeasure({
                fontFamily: live.fontFamily,
                fontSize: live.fontSize,
                fontWeight: live.fontWeight,
                fontStyle: live.fontStyle,
                letterSpacing: live.letterSpacing,
              });

        let size: { width: number; height: number } | undefined;
        let position: Vec2 | undefined;
        if (live.autoSize !== 'fixed') {
          const fontMetrics = measureTextFontMetrics({
            fontFamily: live.fontFamily,
            fontSize: live.fontSize,
            fontWeight: live.fontWeight,
            fontStyle: live.fontStyle,
          });
          const laid = layoutText({
            text,
            fontSize: live.fontSize,
            lineHeight: live.lineHeight,
            autoSize: live.autoSize,
            boxSize: live.size,
            measure,
            fontMetrics,
            letterSpacing: live.letterSpacing,
            paragraphSpacing: live.paragraphSpacing,
            textTransform: live.textTransform,
            verticalAlign: live.verticalAlign,
            verticalTrim: live.verticalTrim,
            textDirection: live.textDirection,
          });
          if (
            laid.fittedSize.width !== live.size.width ||
            laid.fittedSize.height !== live.size.height
          ) {
            size = laid.fittedSize;
            const anchored = computeAnchoredTextPosition(live, laid.fittedSize);
            if (
              Math.abs(anchored.x - live.position.x) > 1e-6 ||
              Math.abs(anchored.y - live.position.y) > 1e-6
            ) {
              position = { x: round3(anchored.x), y: round3(anchored.y) };
            }
          }
        }

        store.update(
          nodeId,
          {
            text,
            name: textNameFor(text),
            ...(size === undefined ? {} : { size }),
            ...(position === undefined ? {} : { position }),
          },
          'Edit text',
        );

        if (justPastedRef.current) {
          justPastedRef.current = false;
          pinScrollToHead(event.target);
        } else {
          const updatedNode = store.getNode(nodeId);
          if (updatedNode !== undefined && updatedNode.type === 'text') {
            panCaretIntoView(
              event.target,
              store.nodes,
              updatedNode,
              text,
              camera,
              measure,
              onCameraChange,
            );
          }
        }
      }}
      onPaste={() => {
        justPastedRef.current = true;
      }}
      onInput={(event) =>
        grow(
          event.currentTarget,
          node.autoSize,
          boxWidth,
          boxHeight,
        )
      }
      onKeyDown={(event) => {
        const meta = event.metaKey || event.ctrlKey;
        const key = event.key.toLowerCase();
        if (meta && (key === 'z' || key === 'y')) {
          event.preventDefault();
          event.stopPropagation();
          onCommit();
          if (key === 'y' || event.shiftKey) onRedo();
          else onUndo();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (event.currentTarget.value.trim() === '') {
            onCancel();
          } else {
            onCommit();
          }
        } else if (event.key === 'Enter' && meta) {
          event.preventDefault();
          onCommit();
        }
      }}
      onBlur={() => onCommit()}
    />
  );
}

/**
 * Rotation-aware scroll-to-caret while typing or navigating inside a text box.
 * Maps the caret's local `(x, y)` through the node's full `worldMatrix` so
 * panning stays exact at 0°, arbitrary rotations, and inside nested Groups/Frames.
 */
function panCaretIntoView(
  el: HTMLTextAreaElement,
  nodes: NodeMap,
  node: TextNode,
  text: string,
  camera: Camera,
  measure: ((text: string) => number) | null,
  onCameraChange: (camera: Camera) => void,
): void {
  const parent = el.parentElement;
  if (parent === null) return;
  const viewport = { width: parent.clientWidth, height: parent.clientHeight };
  const caret = el.selectionStart ?? text.length;
  const prefix = text.slice(0, caret);
  const wraps = node.autoSize !== 'auto-width';
  const lineIndex = caretLineIndex(
    prefix,
    wraps,
    node.size.width,
    measure,
    node.letterSpacing,
  );
  const lineH = node.fontSize * node.lineHeight;
  const paragraphBreaks = (prefix.match(/\n/g) ?? []).length;
  const paragraphGap = Math.max(0, node.paragraphSpacing ?? 0) * paragraphBreaks;
  const localY = lineIndex * lineH + paragraphGap;

  const lastBreak = text.lastIndexOf('\n', Math.max(0, caret - 1));
  const nextBreak = text.indexOf('\n', caret);
  const fullLine = text.slice(lastBreak + 1, nextBreak === -1 ? text.length : nextBreak);
  const run = text.slice(lastBreak + 1, caret);
  const lineDir = resolveTextDirection(fullLine || text, node.textDirection ?? 'auto', 'ltr');
  const runWidth = measure === null || run.length === 0 ? 0 : measure(run);
  const fullLineWidth = measure === null || fullLine.length === 0 ? 0 : measure(fullLine);

  let localX = 0;
  if (node.textAlign === 'right') {
    localX =
      lineDir === 'rtl'
        ? node.size.width - runWidth
        : node.size.width - Math.max(0, fullLineWidth - runWidth);
  } else if (node.textAlign === 'center') {
    const lineLeft = (node.size.width - Math.min(node.size.width, fullLineWidth)) / 2;
    localX =
      lineDir === 'rtl'
        ? lineLeft + Math.max(0, fullLineWidth - runWidth)
        : lineLeft + runWidth;
  } else if (lineDir === 'rtl') {
    localX = Math.max(0, Math.min(node.size.width, fullLineWidth) - runWidth);
  } else if (node.autoSize === 'auto-width') {
    localX = runWidth;
  } else {
    localX = Math.min(node.size.width, runWidth);
  }
  localX = Math.max(0, Math.min(node.size.width, localX));

  const mat = worldMatrix(nodes, node.id);
  const caretTop = applyToPoint(mat, { x: localX, y: localY });
  const caretBottom = applyToPoint(mat, { x: localX, y: localY + lineH });
  const panned = caretKeepInViewPan(camera, viewport, caretTop, caretBottom);
  if (panned !== null) onCameraChange(panned);
}

function pinScrollToHead(el: HTMLTextAreaElement): void {
  const pin = (): void => {
    el.scrollTop = 0;
    el.scrollLeft = 0;
  };
  pin();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      pin();
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(pin);
    });
  }
}

function grow(
  el: HTMLTextAreaElement,
  mode: 'auto-width' | 'auto-height' | 'fixed',
  boxWidth: number,
  boxHeight: number,
): void {
  el.style.width = `${boxWidth}px`;
  if (mode === 'fixed' || mode === 'auto-width') {
    el.style.height = `${boxHeight}px`;
    return;
  }
  el.style.height = `${Math.max(boxHeight, el.scrollHeight)}px`;
}
