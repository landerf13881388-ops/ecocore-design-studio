export type NodeId = string;
/** Stable id shared by a component definition and its instances. */
export type ComponentId = string;
/** Stable id for a persistent Design Token / Variable. */
export type VariableId = string;

let counter = 0;

/**
 * Deterministic, human-readable identifiers (`rect1`, `frame2`, ...).
 *
 * Determinism keeps unit tests and snapshot diffs readable. When documents are
 * loaded from disk we advance the counter past the highest seen id via
 * `reserveIdCounter` so freshly created nodes can never collide with stored ones.
 */
export function createId(prefix = 'node'): NodeId {
  counter += 1;
  return `${prefix}${counter}`;
}

/** Advances the counter so future ids are strictly greater than `seed`. */
export function reserveIdCounter(seed: number): void {
  if (Number.isFinite(seed) && seed > counter) counter = seed;
}

/** Test-only hook: restores the counter to a known state. */
export function resetIdCounter(value = 0): void {
  counter = value;
}

/** Extracts the numeric suffix of an id produced by `createId`. */
export function idOrdinal(id: NodeId): number {
  const match = /(\d+)$/.exec(id);
  return match ? Number(match[1]) : 0;
}
