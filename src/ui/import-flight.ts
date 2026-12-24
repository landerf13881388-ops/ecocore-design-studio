/**
 * v47: a process-wide flag for "a bulk import is decoding right now".
 *
 * The crash-recovery autosave (EditorShell, 30 s cadence) serializes the
 * whole document into a .studio container — for a few hundred imported
 * images that is hundreds of megabytes of CRC + zip assembly on the main
 * thread. When that timer happened to fire WHILE a bulk import was still
 * decoding, the user felt the editor seize for about a second in the middle
 * of the import. The import itself only makes the document dirty at its
 * final transaction, so skipping autosave ticks while the flight is open
 * merely postpones the snapshot to the next cadence — the document state it
 * would have captured does not exist yet.
 *
 * Plain module state (not React state, not store state): it is written on
 * import start/end and read from an interval callback — no render phase
 * ever observes it, and tests can drive it synchronously.
 */

let depth = 0;

/** Marks the start of a bulk import's decode/register phase. */
export function beginImportFlight(): void {
  depth += 1;
}

/** Marks the end of a bulk import's decode/register phase. */
export function endImportFlight(): void {
  depth = Math.max(0, depth - 1);
}

/** True while at least one bulk import is between begin and end. */
export function isImportFlightOpen(): boolean {
  return depth > 0;
}
