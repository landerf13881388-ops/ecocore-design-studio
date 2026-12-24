import type { ComponentDelta, FlowDelta, VariableDelta } from '../document/delta';
import type { EcoFlowGraph, MotionAsset } from '../prototype/ecoflow';
import type { PrototypeSettings } from '../prototype/prototype';
import type { HistoryNodeDelta } from './payload';

export interface HistoryEntry {
  /** Human-readable label shown in the UI ("Move", "Create Rectangle", ...). */
  readonly label: string;
  /** State to restore when undoing. */
  readonly before: HistoryNodeDelta;
  /** State to restore when redoing. */
  readonly after: HistoryNodeDelta;
  /** Optional document-level component writes for the same history step. */
  readonly componentsBefore?: ComponentDelta;
  readonly componentsAfter?: ComponentDelta;
  /** Optional document-level variable/token writes for the same history step. */
  readonly variablesBefore?: VariableDelta;
  readonly variablesAfter?: VariableDelta;
  /** Optional document-level prototype flow writes for the same history step. */
  readonly flowsBefore?: FlowDelta;
  readonly flowsAfter?: FlowDelta;
  /** Optional document-level prototype stage settings writes for the same history step. */
  readonly prototypeSettingsBefore?: PrototypeSettings | null;
  readonly prototypeSettingsAfter?: PrototypeSettings | null;
  /** Optional document-level Motion Assets library writes for the same history step. */
  readonly motionAssetsBefore?: readonly MotionAsset[] | null;
  readonly motionAssetsAfter?: readonly MotionAsset[] | null;
  /** Optional document-level EcoFlow graph writes for the same history step. */
  readonly ecoFlowBefore?: EcoFlowGraph | null;
  readonly ecoFlowAfter?: EcoFlowGraph | null;
  /** Cached set of image/history asset IDs referenced by this entry (O(1) incremental pruning). */
  readonly assetIds?: readonly string[];
  /** State revision tokens used to restore dirty state without serializing. */
  readonly revisionBefore?: number;
  readonly revisionAfter?: number;
  /** Optional coalescing key for merging continuous slider/scrub/drag ticks into one undo step. */
  readonly coalesceKey?: string;
  /** Monotonic wall-clock timestamp (ms) when this entry was last updated. */
  readonly timestamp?: number;
}

const DEFAULT_LIMIT = 500;

/**
 * A linear undo/redo stack over node deltas.
 *
 * Entries before `cursor` are applied; entries after it form the redo branch and
 * are discarded as soon as a new entry is pushed, which is the behaviour users
 * expect from a direct-manipulation editor.
 */
export class History {
  private entries: HistoryEntry[] = [];
  /** Index of the most recently applied entry, or -1 when nothing is applied. */
  private cursor = -1;
  private readonly limit: number;
  private readonly onClear: (() => void) | undefined;

  constructor(limit: number = DEFAULT_LIMIT, onClear?: () => void) {
    // A zero or negative limit would silently discard every entry on push, so
    // degenerate values fall back to a usable minimum instead.
    this.limit = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : DEFAULT_LIMIT;
    this.onClear = onClear;
  }

  get canUndo(): boolean {
    return this.cursor >= 0;
  }

  get canRedo(): boolean {
    return this.cursor < this.entries.length - 1;
  }

  get undoLabel(): string | null {
    return this.canUndo ? (this.entries[this.cursor]?.label ?? null) : null;
  }

  get redoLabel(): string | null {
    return this.canRedo ? (this.entries[this.cursor + 1]?.label ?? null) : null;
  }

  get depth(): number {
    return this.entries.length;
  }

  /** Returns the current entry only when cursor sits at the tip (no redo branch). */
  peekTop(): HistoryEntry | null {
    if (this.cursor < 0 || this.cursor !== this.entries.length - 1) return null;
    return this.entries[this.cursor] ?? null;
  }

  /** Replaces the tip entry in place (used for continuous-gesture coalescing). */
  replaceTop(entry: HistoryEntry): HistoryEntry | null {
    if (this.cursor < 0 || this.cursor !== this.entries.length - 1) return null;
    const previous = this.entries[this.cursor] ?? null;
    this.entries[this.cursor] = entry;
    return previous;
  }

  push(entry: HistoryEntry): readonly HistoryEntry[] {
    // Any new action invalidates the redo branch.
    const discarded = this.entries.splice(this.cursor + 1);
    this.entries.push(entry);
    if (this.entries.length > this.limit) {
      const evicted = this.entries.splice(0, this.entries.length - this.limit);
      discarded.push(...evicted);
    }
    this.cursor = this.entries.length - 1;
    return discarded;
  }

  /** Moves the cursor back and returns the entry whose `before` must be applied. */
  undo(): HistoryEntry | null {
    if (!this.canUndo) return null;
    const entry = this.entries[this.cursor] ?? null;
    this.cursor -= 1;
    return entry;
  }

  /** Moves the cursor forward and returns the entry whose `after` must be applied. */
  redo(): HistoryEntry | null {
    if (!this.canRedo) return null;
    this.cursor += 1;
    return this.entries[this.cursor] ?? null;
  }

  clear(): void {
    this.entries = [];
    this.cursor = -1;
    this.onClear?.();
  }

  /** Read-only snapshot, handy for tests and for building a history panel. */
  snapshot(): { entries: readonly HistoryEntry[]; cursor: number } {
    // A copy, not an alias: callers must never be able to mutate the stack.
    return { entries: [...this.entries], cursor: this.cursor };
  }
}
