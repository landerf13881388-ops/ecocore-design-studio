/**
 * v52.20 — real-entry-point Functional QA drivers.
 *
 * This module is deliberately UI-bound and deliberately separate from
 * bench-core. Setup is deterministic, but the behavior under test goes
 * through CanvasStage pointer/wheel listeners and EditorShell history
 * shortcuts. The driver restores the document through the same Ctrl/Cmd+Z
 * path it exercised; it never calls Save/Open and never changes painter code.
 */
import type { MutableRefObject } from 'react';
import type { DocumentStore } from '../../engine/document/store';
import type { NodeId } from '../../engine/scene/ids';
import type { SceneNode } from '../../engine/scene/node';
import {
  ancestorsOf,
  worldBounds,
  type NodeMap,
} from '../../engine/scene/scene';
import { hitTestAll } from '../../engine/input/hit';
import {
  centerOn,
  screenToWorld,
  worldToScreen,
  type Camera,
} from '../../engine/viewport/camera';
import type { Tool } from '../tool';
import {
  createScenarioResult,
  documentFingerprint,
  expectDocumentChanged,
  expectDocumentEqual,
  expectNodePositionChanged,
  expectTopmostSelection,
  type QaActionRecord,
  type QaFinding,
  type QaScenarioResult,
  type QaScalarMap,
  type QaTraceEvent,
} from './qa-core';

const QA_POINTER_ID = 52020;
const QA_POINTER_DELTA = { x: 68, y: 44 };
const QA_WAIT_FRAME_COUNT = 2;
const QA_RECT_SIZE = { width: 160, height: 120 };

type QaScenarioDraft = {
  readonly id: string;
  readonly label: string;
  readonly startedAtIso: string;
  readonly startedAt: number;
  actions: readonly QaActionRecord[];
  events: readonly QaTraceEvent[];
  findings: QaFinding[];
  notes: string[];
  replay: QaScenarioResult['replay'];
};

interface CanvasPoint {
  readonly clientX: number;
  readonly clientY: number;
  readonly localX: number;
  readonly localY: number;
}

interface QaFixture {
  readonly bottomId: NodeId;
  readonly topId: NodeId;
  readonly overlapWorld: { x: number; y: number };
}

export interface FunctionalQaWorkflowDriverOptions {
  readonly store: DocumentStore;
  readonly cameraRef: MutableRefObject<Camera>;
  readonly tool: Tool;
  readonly onToolChange: (tool: Tool) => void;
  readonly onCameraChange: (camera: Camera) => void;
  readonly onSelectionChange: (selection: NodeId[]) => void;
  readonly getSelection: () => readonly NodeId[];
}

function addAction(
  draft: QaScenarioDraft,
  name: string,
  atMs: number,
  input?: QaScalarMap,
): void {
  const action: QaActionRecord = {
    index: draft.actions.length,
    atMs: Math.max(0, atMs),
    name,
    ...(input === undefined ? {} : { input }),
  };
  draft.actions = [...draft.actions, action];
  draft.replay = [
    ...draft.replay,
    {
      index: action.index,
      name,
      ...(input === undefined ? {} : { input }),
    },
  ];
  draft.events = [
    ...draft.events,
    {
      atMs: action.atMs,
      kind: 'action',
      name,
      ...(input === undefined ? {} : { data: input }),
    },
  ];
}

function addObservation(
  draft: QaScenarioDraft,
  name: string,
  startedAt: number,
  data: QaScalarMap,
): void {
  draft.events = [
    ...draft.events,
    {
      atMs: Math.max(0, performance.now() - startedAt),
      kind: 'observation',
      name,
      data,
    },
  ];
}

function addAssertion(
  draft: QaScenarioDraft,
  name: string,
  startedAt: number,
  findings: readonly QaFinding[],
): void {
  draft.events = [
    ...draft.events,
    {
      atMs: Math.max(0, performance.now() - startedAt),
      kind: 'assertion',
      name,
      data: { findings: findings.length },
    },
  ];
}

function addError(draft: QaScenarioDraft, error: unknown, startedAt: number): void {
  const message = error instanceof Error ? error.message : String(error);
  draft.events = [
    ...draft.events,
    {
      atMs: Math.max(0, performance.now() - startedAt),
      kind: 'error',
      name: 'driver-error',
      data: { message },
    },
  ];
  draft.findings.push({
    code: 'driver-error',
    severity: 'blocker',
    message: `Functional QA driver failed: ${message}`,
  });
}

function finishScenario(draft: QaScenarioDraft): QaScenarioResult {
  const result = createScenarioResult({
    id: draft.id,
    label: draft.label,
    startedAtIso: draft.startedAtIso,
    durationMs: Math.max(0, performance.now() - draft.startedAt),
    actions: draft.actions,
    events: draft.events,
    findings: draft.findings,
    notes: draft.notes,
    replay: draft.replay,
  });
  return result;
}

function newDraft(id: string, label: string): QaScenarioDraft {
  return {
    id,
    label,
    startedAtIso: new Date().toISOString(),
    startedAt: performance.now(),
    actions: [],
    events: [],
    findings: [],
    notes: [],
    replay: [],
  };
}

function canvasElement(): HTMLCanvasElement | null {
  return document.querySelector<HTMLCanvasElement>('canvas.stage-canvas');
}

function viewportForCanvas(canvas: HTMLCanvasElement): { width: number; height: number } {
  const rect = canvas.getBoundingClientRect();
  return {
    width: Math.max(1, rect.width || canvas.clientWidth || canvas.width || 1),
    height: Math.max(1, rect.height || canvas.clientHeight || canvas.height || 1),
  };
}

function canvasPoint(
  canvas: HTMLCanvasElement,
  camera: Camera,
  world: { x: number; y: number },
): CanvasPoint {
  const rect = canvas.getBoundingClientRect();
  const local = worldToScreen(camera, world);
  return {
    clientX: rect.left + local.x,
    clientY: rect.top + local.y,
    localX: local.x,
    localY: local.y,
  };
}

function dispatchPointer(
  canvas: HTMLCanvasElement,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  point: CanvasPoint,
  dx = 0,
  dy = 0,
): void {
  const isMove = type === 'pointermove';
  const isUp = type === 'pointerup' || type === 'pointercancel';
  canvas.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: QA_POINTER_ID,
      pointerType: 'mouse',
      isPrimary: true,
      button: isMove ? -1 : 0,
      buttons: isUp ? 0 : 1,
      clientX: point.clientX + dx,
      clientY: point.clientY + dy,
    }),
  );
}

function dispatchClick(canvas: HTMLCanvasElement, point: CanvasPoint): void {
  dispatchPointer(canvas, 'pointerdown', point);
  dispatchPointer(canvas, 'pointerup', point);
}

function dispatchHistoryShortcut(redo: boolean): void {
  window.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'z',
      code: 'KeyZ',
      ctrlKey: true,
      shiftKey: redo,
      bubbles: true,
      cancelable: true,
    }),
  );
}

function dispatchWheel(
  canvas: HTMLCanvasElement,
  deltaX: number,
  deltaY: number,
  ctrlKey: boolean,
  localPoint?: { readonly x: number; readonly y: number },
): void {
  const rect = canvas.getBoundingClientRect();
  const viewport = viewportForCanvas(canvas);
  const point = localPoint ?? { x: viewport.width / 2, y: viewport.height / 2 };
  canvas.dispatchEvent(
    new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + point.x,
      clientY: rect.top + point.y,
      deltaX,
      deltaY,
      ctrlKey,
    }),
  );
}

async function waitFrames(count = QA_WAIT_FRAME_COUNT): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await new Promise<void>((resolve) => {
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => resolve());
      } else {
        window.setTimeout(resolve, 0);
      }
    });
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  }
}

function isLocked(nodes: NodeMap, id: NodeId): boolean {
  const node = nodes[id];
  return node === undefined || node.locked || ancestorsOf(nodes, id).some((ancestor) => nodes[ancestor]?.locked);
}

function isMoveCandidate(nodes: NodeMap, id: NodeId): boolean {
  const node = nodes[id];
  if (node === undefined || id === node.parent || isLocked(nodes, id)) return false;
  if (node.parent === null || node.type === 'group' || (node.type === 'frame' && node.isArtboard)) {
    return false;
  }
  const bounds = worldBounds(nodes, id);
  return bounds !== null && bounds.width > 8 && bounds.height > 8;
}

function chooseArtboard(store: DocumentStore): { id: NodeId; bounds: NonNullable<ReturnType<typeof worldBounds>> } | null {
  const candidates = Object.values(store.nodes)
    .filter((node) => node.type === 'frame' && node.isArtboard && !isLocked(store.nodes, node.id))
    .map((node) => ({ id: node.id, bounds: worldBounds(store.nodes, node.id) }))
    .filter((item): item is { id: NodeId; bounds: NonNullable<ReturnType<typeof worldBounds>> } => item.bounds !== null)
    .sort((left, right) => right.bounds.width * right.bounds.height - left.bounds.width * left.bounds.height);
  return candidates[0] ?? null;
}

function createFixturePoint(
  bounds: NonNullable<ReturnType<typeof worldBounds>>,
): { x: number; y: number } {
  const width = Math.min(QA_RECT_SIZE.width, Math.max(48, bounds.width * 0.34));
  const height = Math.min(QA_RECT_SIZE.height, Math.max(48, bounds.height * 0.34));
  return {
    x: bounds.x + Math.max(24, Math.min(96, (bounds.width - width - 24) * 0.2)),
    y: bounds.y + Math.max(24, Math.min(96, (bounds.height - height - 24) * 0.2)),
  };
}

async function drawRectangle(
  canvas: HTMLCanvasElement,
  camera: Camera,
  startWorld: { x: number; y: number },
  size: { width: number; height: number },
): Promise<void> {
  const start = canvasPoint(canvas, camera, startWorld);
  const end = canvasPoint(canvas, camera, {
    x: startWorld.x + size.width,
    y: startWorld.y + size.height,
  });
  dispatchPointer(canvas, 'pointerdown', start);
  dispatchPointer(canvas, 'pointermove', start, end.localX - start.localX, end.localY - start.localY);
  dispatchPointer(canvas, 'pointerup', end);
  await waitFrames();
}

function freshRectIds(store: DocumentStore, before: ReadonlySet<NodeId>): NodeId[] {
  return Object.values(store.nodes)
    .filter((node) => node.type === 'rect' && !before.has(node.id))
    .map((node) => node.id);
}

async function createFixture(
  options: FunctionalQaWorkflowDriverOptions,
  canvas: HTMLCanvasElement,
  draft: QaScenarioDraft,
): Promise<QaFixture | null> {
  const artboard = chooseArtboard(options.store);
  if (artboard === null) {
    draft.findings.push({
      code: 'fixture-artboard-missing',
      severity: 'blocker',
      message: 'No unlocked artboard is available for the deterministic QA fixture.',
      expected: 'at least one unlocked artboard',
      actual: 'no eligible artboard',
    });
    return null;
  }
  const viewport = viewportForCanvas(canvas);
  const artboardCentre = {
    x: artboard.bounds.x + artboard.bounds.width / 2,
    y: artboard.bounds.y + artboard.bounds.height / 2,
  };
  options.onCameraChange(centerOn(options.cameraRef.current, artboardCentre, viewport));
  await waitFrames();

  const beforeIds = new Set(Object.keys(options.store.nodes) as NodeId[]);
  const start = createFixturePoint(artboard.bounds);
  const size = {
    width: Math.min(QA_RECT_SIZE.width, Math.max(48, artboard.bounds.width * 0.34)),
    height: Math.min(QA_RECT_SIZE.height, Math.max(48, artboard.bounds.height * 0.34)),
  };
  const offset = { x: Math.max(18, Math.min(34, size.width * 0.18)), y: Math.max(18, Math.min(28, size.height * 0.18)) };

  options.onToolChange('rectangle');
  await waitFrames(1);
  addAction(draft, 'tool-select', performance.now() - draft.startedAt, { tool: 'rectangle' });
  await drawRectangle(canvas, options.cameraRef.current, start, size);
  addAction(draft, 'create-rectangle', performance.now() - draft.startedAt, {
    x: start.x,
    y: start.y,
    width: size.width,
    height: size.height,
  });
  await drawRectangle(
    canvas,
    options.cameraRef.current,
    { x: start.x + offset.x, y: start.y + offset.y },
    size,
  );
  addAction(draft, 'create-overlapping-rectangle', performance.now() - draft.startedAt, {
    x: start.x + offset.x,
    y: start.y + offset.y,
    width: size.width,
    height: size.height,
  });
  options.onToolChange('select');
  await waitFrames();

  const created = freshRectIds(options.store, beforeIds);
  const ordered = created
    .map((id) => options.store.nodes[id])
    .filter((node): node is SceneNode => node !== undefined)
    .sort((left, right) => {
      const leftIndex = left.parent === null ? -1 : options.store.nodes[left.parent]?.children.indexOf(left.id) ?? -1;
      const rightIndex = right.parent === null ? -1 : options.store.nodes[right.parent]?.children.indexOf(right.id) ?? -1;
      return leftIndex - rightIndex;
    });
  if (ordered.length < 2) {
    draft.findings.push({
      code: 'fixture-create-failed',
      severity: 'blocker',
      message: 'The real rectangle entry point did not create two QA fixture nodes.',
      expected: 'two new rect nodes',
      actual: `${ordered.length} new rect nodes`,
    });
    return null;
  }
  const bottom = ordered[ordered.length - 2]!;
  const top = ordered[ordered.length - 1]!;
  const overlapWorld = {
    x: start.x + offset.x + size.width / 2 - offset.x / 2,
    y: start.y + offset.y + size.height / 2 - offset.y / 2,
  };
  addObservation(draft, 'fixture-created', draft.startedAt, {
    bottomId: bottom.id,
    topId: top.id,
    nodeCount: Object.keys(options.store.nodes).length,
  });
  return { bottomId: bottom.id, topId: top.id, overlapWorld };
}

function restoreHistoryCursor(
  options: FunctionalQaWorkflowDriverOptions,
  targetCursor: number,
): Promise<void> {
  const restore = async (): Promise<void> => {
    let guard = 0;
    while (options.store.getHistory().snapshot().cursor > targetCursor && guard < 16) {
      dispatchHistoryShortcut(false);
      await waitFrames();
      guard += 1;
    }
  };
  return restore();
}

async function runMutationWorkflow(
  options: FunctionalQaWorkflowDriverOptions,
  canvas: HTMLCanvasElement,
): Promise<{ readonly zOrder: QaScenarioResult; readonly drag: QaScenarioResult }> {
  const zOrder = newDraft('z-order-hit-test', 'Z-order and selection hit-test');
  const drag = newDraft('selection-drag-undo', 'Selection, drag, undo and redo');
  const baselineFingerprint = documentFingerprint(options.store.document);
  const baselineCursor = options.store.getHistory().snapshot().cursor;
  const initialSelection = [...options.getSelection()];
  const initialTool = options.tool;
  const initialCamera = { ...options.cameraRef.current };
  let fixture: QaFixture | null = null;

  try {
    if (options.store.hasOpenTransaction) {
      zOrder.findings.push({
        code: 'open-transaction',
        severity: 'blocker',
        message: 'Workflow QA refused to start while a document transaction is open.',
      });
      drag.findings.push({
        code: 'open-transaction',
        severity: 'blocker',
        message: 'Workflow QA refused to start while a document transaction is open.',
      });
      return { zOrder: finishScenario(zOrder), drag: finishScenario(drag) };
    }
    if (options.store.getHistory().canRedo) {
      const message = 'Workflow QA skipped because running a new action would discard the existing redo branch.';
      zOrder.findings.push({ code: 'redo-branch-present', severity: 'blocker', message });
      drag.findings.push({ code: 'redo-branch-present', severity: 'blocker', message });
      return { zOrder: finishScenario(zOrder), drag: finishScenario(drag) };
    }

    fixture = await createFixture(options, canvas, zOrder);
    if (fixture === null) {
      drag.findings.push(...zOrder.findings);
      return { zOrder: finishScenario(zOrder), drag: finishScenario(drag) };
    }
    const fixtureCursor = options.store.getHistory().snapshot().cursor;

    const selectionPoint = canvasPoint(canvas, options.cameraRef.current, fixture.overlapWorld);
    addAction(zOrder, 'pointerdown-overlap', performance.now() - zOrder.startedAt, {
      x: selectionPoint.localX,
      y: selectionPoint.localY,
    });
    dispatchClick(canvas, selectionPoint);
    await waitFrames();
    addAction(zOrder, 'pointerup-overlap', performance.now() - zOrder.startedAt, {
      x: selectionPoint.localX,
      y: selectionPoint.localY,
    });
    const expectedHits = hitTestAll(options.store.nodes, options.store.rootId, fixture.overlapWorld);
    const expectedTop = expectedHits[0] ?? fixture.topId;
    const selectedAfterHit = [...options.getSelection()];
    addObservation(zOrder, 'selection-after-overlap-hit', zOrder.startedAt, {
      expectedTop,
      selected: selectedAfterHit.join(',') || 'empty',
    });
    const hitFinding = expectTopmostSelection(selectedAfterHit, expectedTop);
    if (hitFinding !== null) zOrder.findings.push(hitFinding);
    addAssertion(zOrder, 'topmost-selection', zOrder.startedAt, hitFinding === null ? [] : [hitFinding]);

    // Drag exactly the node selected by the real hit-test. This avoids making
    // the oracle depend on an implementation-specific group redirection.
    const moveTarget = selectedAfterHit[0] ?? expectedTop;
    const moveNode = options.store.nodes[moveTarget];
    const moveBounds = worldBounds(options.store.nodes, moveTarget);
    if (moveNode === undefined || moveBounds === null) {
      drag.findings.push({
        code: 'drag-target-missing',
        severity: 'blocker',
        message: `The selected topmost node ${moveTarget} disappeared before drag.`,
      });
      return { zOrder: finishScenario(zOrder), drag: finishScenario(drag) };
    }
    const dragPoint = canvasPoint(canvas, options.cameraRef.current, {
      x: moveBounds.x + moveBounds.width / 2,
      y: moveBounds.y + moveBounds.height / 2,
    });
    const beforeDrag = options.store.document;
    addAction(drag, 'pointerdown-drag', performance.now() - drag.startedAt, {
      nodeId: moveTarget,
      x: dragPoint.localX,
      y: dragPoint.localY,
    });
    dispatchPointer(canvas, 'pointerdown', dragPoint);
    dispatchPointer(canvas, 'pointermove', dragPoint, QA_POINTER_DELTA.x, QA_POINTER_DELTA.y);
    addAction(drag, 'pointermove-drag', performance.now() - drag.startedAt, {
      nodeId: moveTarget,
      dx: QA_POINTER_DELTA.x,
      dy: QA_POINTER_DELTA.y,
    });
    dispatchPointer(canvas, 'pointerup', dragPoint, QA_POINTER_DELTA.x, QA_POINTER_DELTA.y);
    await waitFrames();
    const afterDrag = options.store.document;
    addAction(drag, 'pointerup-drag', performance.now() - drag.startedAt, { nodeId: moveTarget });
    const changeFinding = expectDocumentChanged(beforeDrag, afterDrag, 'drag-no-document-change', 'Real pointer drag');
    const positionFinding = expectNodePositionChanged(beforeDrag, afterDrag, moveTarget);
    if (changeFinding !== null) drag.findings.push(changeFinding);
    if (positionFinding !== null) drag.findings.push(positionFinding);
    addObservation(drag, 'document-after-drag', drag.startedAt, {
      nodeId: moveTarget,
      historyCursor: options.store.getHistory().snapshot().cursor,
      undoLabel: options.store.undoLabel ?? 'none',
    });
    addAssertion(
      drag,
      'drag-mutates-position',
      drag.startedAt,
      [changeFinding, positionFinding].filter((item): item is QaFinding => item !== null),
    );

    const dragCursor = options.store.getHistory().snapshot().cursor;
    if (dragCursor > fixtureCursor && options.store.undoLabel === 'Move') {
      addAction(drag, 'keyboard-undo', performance.now() - drag.startedAt, { code: 'Control+Z' });
      dispatchHistoryShortcut(false);
      await waitFrames();
      const afterUndo = options.store.document;
      const undoFinding = expectDocumentEqual(beforeDrag, afterUndo, 'undo-mismatch', 'Undo');
      if (undoFinding !== null) drag.findings.push(undoFinding);
      addAssertion(drag, 'undo-restores-before-drag', drag.startedAt, undoFinding === null ? [] : [undoFinding]);

      addAction(drag, 'keyboard-redo', performance.now() - drag.startedAt, { code: 'Control+Shift+Z' });
      dispatchHistoryShortcut(true);
      await waitFrames();
      const afterRedo = options.store.document;
      const redoFinding = expectDocumentEqual(afterDrag, afterRedo, 'redo-mismatch', 'Redo');
      if (redoFinding !== null) drag.findings.push(redoFinding);
      addAssertion(drag, 'redo-restores-after-drag', drag.startedAt, redoFinding === null ? [] : [redoFinding]);

      // Restore the pre-drag state before removing the temporary fixture.
      addAction(drag, 'keyboard-undo-cleanup', performance.now() - drag.startedAt, { code: 'Control+Z' });
      dispatchHistoryShortcut(false);
      await waitFrames();
    } else {
      drag.findings.push({
        code: 'drag-history-missing',
        severity: 'high',
        message: 'Real pointer drag did not create a Move history entry.',
        expected: 'undoLabel = Move and history cursor advances',
        actual: options.store.undoLabel ?? 'no undo entry',
      });
    }
  } catch (error) {
    addError(zOrder, error, zOrder.startedAt);
    addError(drag, error, drag.startedAt);
    try {
      dispatchPointer(canvas, 'pointercancel', canvasPoint(canvas, options.cameraRef.current, { x: 0, y: 0 }));
    } catch {
      // Cleanup is best-effort; the final fingerprint assertion reports it.
    }
  } finally {
    options.onToolChange(initialTool);
    options.onSelectionChange(initialSelection);
    options.onCameraChange(initialCamera);
    await waitFrames();
    await restoreHistoryCursor(options, baselineCursor);
    const finalFingerprint = documentFingerprint(options.store.document);
    if (finalFingerprint !== baselineFingerprint) {
      const cleanupFinding: QaFinding = {
        code: 'qa-cleanup-mismatch',
        severity: 'blocker',
        message: 'Functional QA did not restore the document after its temporary fixture.',
        expected: 'baseline document fingerprint',
        actual: 'different document fingerprint after cleanup',
      };
      zOrder.findings.push(cleanupFinding);
      drag.findings.push(cleanupFinding);
    } else {
      drag.notes.push('temporary QA fixture was restored through the real history shortcut path');
    }
    addObservation(drag, 'cleanup-complete', drag.startedAt, {
      baselineCursor,
      finalCursor: options.store.getHistory().snapshot().cursor,
      restored: finalFingerprint === baselineFingerprint,
    });
  }

  return { zOrder: finishScenario(zOrder), drag: finishScenario(drag) };
}

async function runCameraWorkflow(
  options: FunctionalQaWorkflowDriverOptions,
  canvas: HTMLCanvasElement,
): Promise<QaScenarioResult> {
  const draft = newDraft('camera-gesture-observation', 'Camera gesture observation');
  const before = { ...options.cameraRef.current };
  try {
    const viewport = viewportForCanvas(canvas);
    const anchor = { x: viewport.width * 0.37, y: viewport.height * 0.42 };
    addAction(draft, 'wheel-pan', performance.now() - draft.startedAt, { deltaX: 72, deltaY: -48 });
    dispatchWheel(canvas, 72, -48, false);
    await waitFrames();
    const afterPan = { ...options.cameraRef.current };
    addObservation(draft, 'camera-after-pan', draft.startedAt, {
      x: afterPan.x,
      y: afterPan.y,
      zoom: afterPan.zoom,
    });
    if (afterPan.x === before.x && afterPan.y === before.y && afterPan.zoom === before.zoom) {
      draft.findings.push({
        code: 'wheel-pan-no-op',
        severity: 'high',
        message: 'Real wheel pan did not change the camera.',
        expected: 'camera translation changes',
        actual: `${afterPan.x},${afterPan.y},${afterPan.zoom}`,
      });
    }

    const zoomDeltaY = options.cameraRef.current.zoom >= 200 ? 42 : -42;
    addAction(draft, 'wheel-zoom', performance.now() - draft.startedAt, {
      deltaY: zoomDeltaY,
      ctrlKey: true,
      anchorX: anchor.x,
      anchorY: anchor.y,
    });
    const zoomBefore = { ...options.cameraRef.current };
    const worldBeforeZoom = screenToWorld(zoomBefore, anchor);
    dispatchWheel(canvas, 0, zoomDeltaY, true, anchor);
    await waitFrames();
    const afterZoom = { ...options.cameraRef.current };
    const worldAfter = screenToWorld(afterZoom, anchor);
    addObservation(draft, 'camera-after-zoom', draft.startedAt, {
      x: afterZoom.x,
      y: afterZoom.y,
      zoom: afterZoom.zoom,
      anchorWorldBeforeX: worldBeforeZoom.x,
      anchorWorldBeforeY: worldBeforeZoom.y,
      anchorWorldAfterX: worldAfter.x,
      anchorWorldAfterY: worldAfter.y,
    });
    if (afterZoom.zoom === zoomBefore.zoom) {
      draft.findings.push({
        code: 'wheel-zoom-no-op',
        severity: 'high',
        message: 'Real ctrl+wheel zoom did not change the camera zoom.',
        expected: 'camera.zoom changes',
        actual: String(afterZoom.zoom),
      });
    }
    const anchorError = Math.hypot(
      worldAfter.x - worldBeforeZoom.x,
      worldAfter.y - worldBeforeZoom.y,
    );
    // At low zoom one CSS pixel represents several world units. Allow one
    // screen pixel of event/layout quantisation, but still fail on meaningful
    // cursor jumps (the previous 110-unit report was dozens of screen pixels).
    const anchorTolerance = 1 / Math.max(afterZoom.zoom, Number.MIN_VALUE);
    if (anchorError > anchorTolerance) {
      draft.findings.push({
        code: 'zoom-anchor-drift',
        severity: 'high',
        message: 'Anchored wheel zoom moved the world point under the cursor.',
        expected: `anchor world point remains stable within ${anchorTolerance.toFixed(4)} world units`,
        actual: `drift ${anchorError.toFixed(4)} world units (${(anchorError * afterZoom.zoom).toFixed(3)} screen px)`,
      });
    }
    addAssertion(draft, 'camera-pan-and-zoom', draft.startedAt, draft.findings);
  } catch (error) {
    addError(draft, error, draft.startedAt);
  } finally {
    options.onCameraChange(before);
    await waitFrames();
    draft.notes.push(`camera restored to ${before.zoom.toFixed(3)}x after workflow`);
  }
  return finishScenario(draft);
}

/** Executes the real pointer/wheel/history QA scenarios and restores state. */
export async function runFunctionalQaWorkflows(
  options: FunctionalQaWorkflowDriverOptions,
): Promise<readonly QaScenarioResult[]> {
  const canvas = canvasElement();
  if (canvas === null) {
    const draft = newDraft('functional-qa-driver', 'Real-entry-point workflow driver');
    draft.findings.push({
      code: 'stage-canvas-missing',
      severity: 'blocker',
      message: 'The real stage canvas was not found; workflow replay cannot start.',
      expected: 'canvas.stage-canvas',
      actual: 'missing',
    });
    return [finishScenario(draft)];
  }
  const mutation = await runMutationWorkflow(options, canvas);
  const camera = await runCameraWorkflow(options, canvas);
  return [mutation.zOrder, mutation.drag, camera];
}
