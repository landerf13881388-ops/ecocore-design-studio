import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import type { PathPoint } from '../scene/node';

/**
 * Transient multi-click Pen state. It deliberately lives outside
 * DocumentStore: an unfinished path is a draft, not a document node, but it
 * still needs its own local undo/redo timeline.
 *
 * Wave 1: draft vertices carry optional Bézier handles (`handleIn`/`handleOut`)
 * so click-dragging while placing a point pulls smooth curves live, matching
 * Figma/Illustrator Pen tool ergonomics.
 */
export interface PenDraftSession {
  readonly parentId: NodeId;
  readonly points: readonly PathPoint[];
  /** Snapshots before each point action, oldest first. */
  readonly past: readonly (readonly PathPoint[])[];
  /** Snapshots after the current point action, next state first. */
  readonly future: readonly (readonly PathPoint[])[];
}

function clonePoint(point: PathPoint): PathPoint {
  return {
    x: point.x,
    y: point.y,
    ...(point.handleIn === undefined ? {} : { handleIn: { ...point.handleIn } }),
    ...(point.handleOut === undefined ? {} : { handleOut: { ...point.handleOut } }),
  };
}

/** Starts a draft with the first click as an undoable point action. */
export function startPenDraft(parentId: NodeId, point: PathPoint): PenDraftSession {
  return {
    parentId,
    points: [clonePoint(point)],
    past: [[]],
    future: [],
  };
}

/** Adds one point and invalidates redo, like the document history contract. */
export function addPenDraftPoint(
  session: PenDraftSession,
  point: PathPoint,
): PenDraftSession {
  return {
    ...session,
    points: [...session.points, clonePoint(point)],
    past: [...session.past, session.points],
    future: [],
  };
}

/**
 * Updates the outgoing (and optionally mirrored incoming) Bézier handle on
 * the most recently placed draft vertex during a click-drag gesture.
 * Does not push a new local undo step — the click that placed the vertex
 * already recorded the pre-point snapshot.
 */
export function updatePenDraftLastHandles(
  session: PenDraftSession,
  handleOut: Vec2,
  options: { readonly symmetric?: boolean } = {},
): PenDraftSession {
  const lastIndex = session.points.length - 1;
  const last = session.points[lastIndex];
  if (last === undefined) return session;
  const symmetric = options.symmetric !== false;
  const nextLast: PathPoint = {
    x: last.x,
    y: last.y,
    ...(symmetric
      ? {
          handleIn: {
            x: last.x * 2 - handleOut.x,
            y: last.y * 2 - handleOut.y,
          },
        }
      : last.handleIn === undefined
        ? {}
        : { handleIn: { ...last.handleIn } }),
    handleOut: { x: handleOut.x, y: handleOut.y },
  };
  const nextPoints = session.points.slice();
  nextPoints[lastIndex] = nextLast;
  return {
    ...session,
    points: nextPoints,
  };
}

/**
 * Updates the closing point's handles (vertex 0) when click-dragging on the
 * starting anchor to close a curved loop smoothly.
 */
export function updatePenDraftFirstHandles(
  session: PenDraftSession,
  handleOut: Vec2,
  options: { readonly symmetric?: boolean } = {},
): PenDraftSession {
  const first = session.points[0];
  if (first === undefined) return session;
  const symmetric = options.symmetric !== false;
  const nextFirst: PathPoint = {
    x: first.x,
    y: first.y,
    ...(symmetric
      ? {
          handleIn: {
            x: first.x * 2 - handleOut.x,
            y: first.y * 2 - handleOut.y,
          },
        }
      : first.handleIn === undefined
        ? {}
        : { handleIn: { ...first.handleIn } }),
    handleOut: { x: handleOut.x, y: handleOut.y },
  };
  const nextPoints = session.points.slice();
  nextPoints[0] = nextFirst;
  return {
    ...session,
    points: nextPoints,
  };
}

/** Removes the most recently added point, without touching document history. */
export function undoPenDraft(session: PenDraftSession): PenDraftSession {
  const previous = session.past[session.past.length - 1];
  if (previous === undefined) return session;
  return {
    ...session,
    points: previous,
    past: session.past.slice(0, -1),
    future: [session.points, ...session.future],
  };
}

/** Restores the next point state, without touching document history. */
export function redoPenDraft(session: PenDraftSession): PenDraftSession {
  const next = session.future[0];
  if (next === undefined) return session;
  return {
    ...session,
    points: next,
    past: [...session.past, session.points],
    future: session.future.slice(1),
  };
}

export function canUndoPenDraft(session: PenDraftSession): boolean {
  return session.past.length > 0;
}

export function canRedoPenDraft(session: PenDraftSession): boolean {
  return session.future.length > 0;
}
