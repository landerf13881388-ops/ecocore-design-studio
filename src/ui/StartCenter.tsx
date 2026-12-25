import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { NativeRecentProject } from '../shell/native-project-file';
import { CanvasContextMenu, type ContextMenuEntry } from './ContextMenu';
import { getThumbnail } from './thumbnail-store';
import { useI18n } from './i18n';

/**
 * v37 drag-to-trash: a card picked up with the mouse becomes a ghost that
 * follows the pointer; a trash bin slides up from the bottom edge and the
 * card is recycled when dropped on it. The drag only arms after a real
 * movement (a plain click still opens), and the bin only exists while a
 * drag is live — nothing about normal clicking, right-clicking or renaming
 * changes.
 *
 * v37.1: the ghost is a DETACHED DOM CLONE of the card, mounted in a fixed
 * wrapper at the root of the Start Center. The v37 approach transformed the
 * real card in place, so the grid/list scroll containers (overflow-y: auto)
 * clipped it — it looked like the card slid under an invisible layer as
 * soon as it left its slot. A clone floats above every clipping ancestor,
 * while the resting card stays in place as a dimmed placeholder.
 */
const DRAG_START_THRESHOLD_PX = 6;
/** Extra forgiving drop zone around the bin (it is a small target). */
const TRASH_HIT_PADDING_PX = 16;

/** Resting geometry of the picked-up card, captured at arm time. */
interface GhostOrigin {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Live ghost state: the card follows `dx/dy` from its resting slot. */
interface CardDrag {
  readonly project: NativeRecentProject;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly dx: number;
  readonly dy: number;
  readonly overBin: boolean;
  /** Where the ghost lifts off from (the card's viewport rect at grab). */
  readonly originRect: GhostOrigin;
  /** Detached clone of the card that rides the pointer (never re-rendered). */
  readonly ghost: HTMLElement;
  /** List rows scale a touch less than grid cards, mirroring v37. */
  readonly isRow: boolean;
}

/** A press that may still grow into a drag (before the threshold). */
interface PendingCardDrag {
  readonly project: NativeRecentProject;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  /** The pressed card/row element — the ghost is cloned from it. */
  readonly card: HTMLElement;
}

/** Pure hit test so the forgiving drop zone is unit-testable. */
export function pointerInTrashRect(
  x: number,
  y: number,
  rect: { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number },
  padding: number,
): boolean {
  return (
    x >= rect.left - padding &&
    x <= rect.right + padding &&
    y >= rect.top - padding &&
    y <= rect.bottom + padding
  );
}

export interface StartCenterRecovery {
  readonly displayName: string;
  readonly savedAt: number;
}

export interface StartCenterProps {
  readonly recentProjects: readonly NativeRecentProject[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly recovery: StartCenterRecovery | null;
  readonly recoveryNotice: string | null;
  readonly onRecover: () => void;
  readonly onDiscardRecovery: () => void;
  readonly onNew: () => void;
  readonly onOpen: () => void;
  readonly onOpenRecent: (recordId: string) => Promise<void>;
  readonly onMissingRecent: (project: NativeRecentProject) => void;
  /** Renames the file on disk plus the Recent entry. */
  readonly onRenameRecent: (project: NativeRecentProject, newName: string) => Promise<void>;
  /** Opens a folder picker and moves the project file. */
  readonly onChangeLocation: (project: NativeRecentProject) => Promise<void>;
  /** Recycles the project file and forgets the entry. */
  readonly onDeleteRecent: (project: NativeRecentProject) => Promise<void>;
}

type StartViewMode = 'grid' | 'list';

const VIEW_STORAGE_KEY = 'ecocore.start-view';

function loadViewMode(): StartViewMode {
  try {
    return window.localStorage.getItem(VIEW_STORAGE_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

function storeViewMode(mode: StartViewMode): void {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, mode);
  } catch {
    // Persistence is best-effort; the session keeps the choice anyway.
  }
}

function recentDate(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 'Unknown date';
  try {
    return new Date(timestamp).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return 'Unknown date';
  }
}

function recoveryDate(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 'an unknown time';
  try {
    return new Date(timestamp).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return 'an unknown time';
  }
}

function canCreateObjectUrls(): boolean {
  return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
}

/** Mirrors the Rust-side filename sanitizer: predictable, not clever. */
function sanitizeProjectName(raw: string): string {
  return raw
    .replace(/[/\\:*?"<>|]/g, '-')
    .trim()
    .replace(/[. ]+$/, '')
    .trim();
}

function baseName(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

function menuItemsFor(project: NativeRecentProject): ContextMenuEntry[] {
  const missing = project.state === 'missing';
  return [
    { id: 'open', label: 'Open', disabled: false },
    { id: 'rename', label: 'Rename', disabled: missing },
    { id: 'change-location', label: 'Change Location…', disabled: missing },
    'separator',
    { id: 'delete', label: 'Delete', disabled: false },
  ];
}

function GridViewIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <rect x="1" y="1" width="5" height="5" rx="1.2" fill="currentColor" />
      <rect x="8" y="1" width="5" height="5" rx="1.2" fill="currentColor" />
      <rect x="1" y="8" width="5" height="5" rx="1.2" fill="currentColor" />
      <rect x="8" y="8" width="5" height="5" rx="1.2" fill="currentColor" />
    </svg>
  );
}

function ListViewIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <rect x="1" y="2" width="12" height="2.4" rx="1.2" fill="currentColor" />
      <rect x="1" y="6" width="12" height="2.4" rx="1.2" fill="currentColor" />
      <rect x="1" y="10" width="12" height="2.4" rx="1.2" fill="currentColor" />
    </svg>
  );
}

/** The card's "⋮" affordance — opens the same menu as a right-click. */
function DotsIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <circle cx="7" cy="2.7" r="1.4" fill="currentColor" />
      <circle cx="7" cy="7" r="1.4" fill="currentColor" />
      <circle cx="7" cy="11.3" r="1.4" fill="currentColor" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 22 22" aria-hidden="true">
      <path
        d="M4 6.2h14M8.6 6.2V4.4c0-.8.6-1.4 1.4-1.4h2c.8 0 1.4.6 1.4 1.4v1.8M6.2 6.2l.8 11c.06.9.8 1.6 1.7 1.6h4.6c.9 0 1.64-.7 1.7-1.6l.8-11"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M9.4 9.6v6M12.6 9.6v6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M1.8 4.2c0-.9.7-1.6 1.6-1.6h2.8l1.6 1.7h4.8c.9 0 1.6.7 1.6 1.6v6c0 .9-.7 1.6-1.6 1.6H3.4c-.9 0-1.6-.7-1.6-1.6v-7.7z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ThumbPlaceholder() {
  return (
    <span className="start-thumb-placeholder" aria-hidden="true">
      <svg width="22" height="22" viewBox="0 0 22 22">
        <rect x="2.5" y="3.5" width="17" height="15" rx="2.4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <circle cx="8" cy="9" r="1.8" fill="currentColor" />
        <path d="M4 16.5l4.6-4.4 3.2 3 2.6-2.4 3.6 3.8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

interface ThumbProps {
  readonly recordId: string;
  readonly url: string | undefined;
  readonly className: string;
}

function ProjectThumb({ recordId, url, className }: ThumbProps) {
  if (url === undefined) return <span className={className}><ThumbPlaceholder /></span>;
  return (
    <span className={`${className} has-image`}>
      <img src={url} alt="" loading="lazy" data-record-id={recordId} draggable={false} />
    </span>
  );
}

interface RenameState {
  readonly project: NativeRecentProject;
  readonly draft: string;
}

function RenameInput({ initial, onCommit, onCancel }: {
  readonly initial: string;
  readonly onCommit: (draft: string) => void;
  readonly onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <input
      className="start-rename-input"
      value={draft}
      autoFocus
      spellCheck={false}
      maxLength={160}
      aria-label="Project name"
      data-testid="start-rename-input"
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onCommit(draft);
        else if (event.key === 'Escape') onCancel();
      }}
      onBlur={() => onCommit(draft)}
    />
  );
}

export function StartCenter({
  recentProjects,
  loading,
  error,
  recovery,
  recoveryNotice,
  onRecover,
  onDiscardRecovery,
  onNew,
  onOpen,
  onOpenRecent,
  onMissingRecent,
  onRenameRecent,
  onChangeLocation,
  onDeleteRecent,
}: StartCenterProps) {
  const { t, isRtl, dir } = useI18n();
  const [pendingRecordId, setPendingRecordId] = useState<string | null>(null);
  // Discard is destructive, so it takes two clicks: the confirm state reverts
  // after a moment so a stray second click cannot destroy the snapshot.
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  // Two display modes for the project list: large thumbnail cards (grid) and
  // compact horizontal rows (list). The choice persists across launches.
  const [viewMode, setViewMode] = useState<StartViewMode>(loadViewMode);
  // Object URLs of the captured canvas thumbnails, keyed by record id.
  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});
  // Right-click menu target, anchored at the pointer.
  const [menu, setMenu] = useState<{ x: number; y: number; project: NativeRecentProject } | null>(null);
  // Inline rename session (one card at a time).
  const [renaming, setRenaming] = useState<RenameState | null>(null);
  // Two-step delete confirmation, mirroring the recovery discard pattern.
  const [deleting, setDeleting] = useState<NativeRecentProject | null>(null);
  // Re-entry guard: Enter commits and the unmounting blur must not re-commit.
  const renameCommittedRef = useRef(false);
  // v37 drag-to-trash: the live ghost, plus refs the window listeners read so
  // the effect can subscribe once instead of on every render.
  const [drag, setDrag] = useState<CardDrag | null>(null);
  const dragRef = useRef<CardDrag | null>(null);
  const pendingDragRef = useRef<PendingCardDrag | null>(null);
  const binRef = useRef<HTMLDivElement | null>(null);
  // A card that was actually dragged swallows the synthetic click that always
  // follows pointerup, so releasing it never opens the project by accident.
  const swallowClickRef = useRef(false);
  // v37.1: fixed wrapper the detached card clone is mounted into.
  const ghostHostRef = useRef<HTMLDivElement | null>(null);

  // Mount the ghost clone right after the wrapper commits (useLayoutEffect
  // keeps the clone from flashing one frame late). The parentElement guard
  // makes re-runs on every pointermove idempotent.
  useLayoutEffect(() => {
    const host = ghostHostRef.current;
    const clone = dragRef.current?.ghost ?? null;
    if (host === null || clone === null) return;
    if (clone.parentElement !== host) host.appendChild(clone);
  }, [drag]);

  useEffect(() => {
    if (!confirmingDiscard) return;
    const timer = window.setTimeout(() => setConfirmingDiscard(false), 6000);
    return () => window.clearTimeout(timer);
  }, [confirmingDiscard]);

  // Loads one thumbnail per visible record. Object URLs are revoked on
  // cleanup, and a missing IndexedDB (tests, private mode) degrades to the
  // elegant placeholder without noise.
  useEffect(() => {
    if (!canCreateObjectUrls()) return;
    let cancelled = false;
    const created: string[] = [];
    void (async () => {
      const entries = await Promise.all(
        recentProjects.map(async (project) => {
          const blob = await getThumbnail(project.recordId);
          if (blob === null || blob.size === 0) return null;
          const url = URL.createObjectURL(blob);
          created.push(url);
          return [project.recordId, url] as const;
        }),
      );
      if (cancelled) {
        for (const url of created) URL.revokeObjectURL(url);
        return;
      }
      setThumbUrls(Object.fromEntries(entries.filter((entry) => entry !== null)));
    })();
    return () => {
      cancelled = true;
      for (const url of created) URL.revokeObjectURL(url);
    };
  }, [recentProjects]);

  const switchViewMode = (mode: StartViewMode): void => {
    setViewMode(mode);
    storeViewMode(mode);
  };

  const openRecent = async (project: NativeRecentProject): Promise<void> => {
    if (pendingRecordId !== null) return;
    if (project.state === 'missing') {
      onMissingRecent(project);
      return;
    }
    setPendingRecordId(project.recordId);
    try {
      await onOpenRecent(project.recordId);
    } finally {
      setPendingRecordId(null);
    }
  };

  const changeLocation = async (project: NativeRecentProject): Promise<void> => {
    if (pendingRecordId !== null) return;
    setPendingRecordId(project.recordId);
    try {
      await onChangeLocation(project);
    } finally {
      setPendingRecordId(null);
    }
  };

  const removeRecent = async (project: NativeRecentProject): Promise<void> => {
    if (pendingRecordId !== null) return;
    setPendingRecordId(project.recordId);
    try {
      await onDeleteRecent(project);
    } finally {
      setPendingRecordId(null);
    }
  };

  // v37 drag-to-trash machinery. The window-level listeners live in one
  // mount-once effect and read the fresh callbacks through refs, so the
  // subscription cost is paid once while the behaviour stays live.
  const removeRecentRef = useRef(removeRecent);
  useEffect(() => {
    removeRecentRef.current = removeRecent;
  });

  const setDragState = (next: CardDrag | null): void => {
    dragRef.current = next;
    setDrag(next);
  };

  useEffect(() => {
    const overBin = (x: number, y: number): boolean => {
      const rect = binRef.current?.getBoundingClientRect();
      if (rect === undefined) return false;
      return pointerInTrashRect(x, y, rect, TRASH_HIT_PADDING_PX);
    };
    const onMove = (event: PointerEvent): void => {
      const pending = pendingDragRef.current;
      if (pending !== null) {
        if (event.pointerId !== pending.pointerId) return;
        const dist = Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY);
        if (dist < DRAG_START_THRESHOLD_PX) return;
        // The threshold is crossed: the press graduates into a real drag.
        // v37.1: clone the card NOW (it still sits at its resting slot) and
        // float the clone instead of transforming the original — the scroll
        // containers must never clip the dragged card again.
        pendingDragRef.current = null;
        swallowClickRef.current = true;
        const rect = pending.card.getBoundingClientRect();
        const ghost = pending.card.cloneNode(true) as HTMLElement;
        ghost.removeAttribute('style');
        ghost.classList.remove('is-dragging', 'is-over-bin', 'is-drag-source');
        // The clone is inert decoration: menu dots and confirm chips carry no
        // meaning on a flying ghost, so they are stripped outright.
        ghost
          .querySelectorAll('.start-card-menu, .start-item-confirm')
          .forEach((element) => element.remove());
        setDragState({
          project: pending.project,
          pointerId: pending.pointerId,
          startX: pending.startX,
          startY: pending.startY,
          dx: event.clientX - pending.startX,
          dy: event.clientY - pending.startY,
          overBin: false,
          originRect: {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          },
          ghost,
          isRow: pending.card.classList.contains('start-row'),
        });
        return;
      }
      const current = dragRef.current;
      if (current === null || event.pointerId !== current.pointerId) return;
      setDragState({
        ...current,
        dx: event.clientX - current.startX,
        dy: event.clientY - current.startY,
        overBin: overBin(event.clientX, event.clientY),
      });
    };
    const finish = (event: PointerEvent, dropped: boolean): void => {
      pendingDragRef.current = null;
      const current = dragRef.current;
      if (current === null) return;
      setDragState(null);
      // Dropping into the bin is deliberate (threshold + visible target +
      // highlight), so the file recycles immediately without the confirm
      // dialog the right-click path still shows.
      if (dropped && overBin(event.clientX, event.clientY)) {
        void removeRecentRef.current(current.project);
      }
    };
    const onUp = (event: PointerEvent): void => finish(event, true);
    const onCancel = (event: PointerEvent): void => finish(event, false);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      pendingDragRef.current = null;
      if (dragRef.current !== null) setDragState(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  /** Arms a potential card drag; a bare click never crosses the threshold. */
  const beginCardPress = (event: React.PointerEvent, project: NativeRecentProject): void => {
    if (event.button !== 0 || pendingRecordId !== null) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('.start-card-menu, .start-rename-input, .start-item-confirm') !== null) {
      return;
    }
    if (!(event.currentTarget instanceof HTMLElement)) return;
    swallowClickRef.current = false;
    pendingDragRef.current = {
      project,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      card: event.currentTarget,
    };
  };

  /** The "⋮" button opens the very same menu a right-click would. */
  const openCardMenuFromButton = (event: React.MouseEvent, project: NativeRecentProject): void => {
    event.preventDefault();
    event.stopPropagation();
    if (pendingRecordId !== null) return;
    setDeleting(null);
    setRenaming(null);
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({ x: rect.left, y: rect.bottom + 6, project });
  };

  const beginRename = (project: NativeRecentProject): void => {
    renameCommittedRef.current = false;
    setRenaming({
      project,
      draft: project.displayName || baseName(project.fileName),
    });
  };

  const commitRename = async (draft: string): Promise<void> => {
    if (renaming === null || renameCommittedRef.current) return;
    renameCommittedRef.current = true;
    const { project } = renaming;
    setRenaming(null);
    const next = sanitizeProjectName(draft);
    if (!next || next === project.displayName || next === baseName(project.fileName)) return;
    setPendingRecordId(project.recordId);
    try {
      await onRenameRecent(project, next);
    } finally {
      setPendingRecordId(null);
    }
  };

  const confirmDelete = async (): Promise<void> => {
    if (deleting === null) return;
    const project = deleting;
    setDeleting(null);
    await removeRecent(project);
  };

  const runMenuCommand = (command: string, project: NativeRecentProject): void => {
    switch (command) {
      case 'open':
        void openRecent(project);
        break;
      case 'rename':
        beginRename(project);
        break;
      case 'change-location':
        void changeLocation(project);
        break;
      case 'delete':
        setDeleting(project);
        break;
      default:
        break;
    }
  };

  const openCardContextMenu = (event: React.MouseEvent, project: NativeRecentProject): void => {
    event.preventDefault();
    if (pendingRecordId !== null) return;
    setDeleting(null);
    setRenaming(null);
    setMenu({ x: event.clientX, y: event.clientY, project });
  };

  // v39.1: the New/Open pair has ONE permanent home — the left rail — so the
  // primary actions never move with the shelf state (the v39.1 sketch: the
  // rail is the panel, the buttons live in it). The centered first-run
  // invitation keeps its own large pair under the copy; those carry distinct
  // testids so exactly one instance of each id renders at any time.
  //
  // v39.2: the settled-empty page drops the rail entirely. With the shelf
  // bare, the rail pair and the invitation pair are the same two buttons
  // twice on one screen; the invitation already owns the actions, so the
  // rail (brand included) steps out and the page breathes as a single
  // centered card. Any other state — loading, error, projects, recovery —
  // keeps the rail.
  const renderNew = (testid: string) => (
    <button
      type="button"
      className="start-btn start-btn-primary"
      data-testid={testid}
      onClick={onNew}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <path d="M7 1.8v10.4M1.8 7h10.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
      {t.startCenter.newBtn}
    </button>
  );
  const renderOpen = (testid: string) => (
    <button
      type="button"
      className="start-btn"
      data-testid={testid}
      onClick={onOpen}
    >
      <FolderIcon />
      {t.startCenter.openBtn}
    </button>
  );
  const sideButtons = (
    <>
      {renderNew('start-center-new')}
      {renderOpen('start-center-open')}
    </>
  );

  const confirmOverlay = (project: NativeRecentProject) =>
    deleting?.recordId === project.recordId ? (
      <div className="start-item-confirm" role="alertdialog" aria-label={`Delete ${project.fileName}`}>
        <strong>Delete “{project.displayName || baseName(project.fileName)}”?</strong>
        <small>The project file moves to the Recycle Bin.</small>
        <div className="start-item-confirm-actions">
          <button
            type="button"
            className="start-item-confirm-danger"
            data-testid="start-confirm-delete"
            onClick={() => void confirmDelete()}
          >
            Delete
          </button>
          <button
            type="button"
            className="start-item-confirm-cancel"
            data-testid="start-cancel-delete"
            onClick={() => setDeleting(null)}
          >
            Cancel
          </button>
        </div>
      </div>
    ) : null;

  const hasProjects = recentProjects.length > 0;
  // Settled emptiness: the recents read finished, failed on no entry, and the
  // shelf is bare — the page collapses into the centered invitation and the
  // content head (title + toggle) steps out of the way.
  const settledEmpty = !loading && error === null && !hasProjects;

  return (
    <div
      className={`start-center${drag !== null ? ' is-trash-active' : ''}${isRtl ? ' is-rtl' : ''}`}
      dir={dir}
      data-testid="studio-launcher"
      role="presentation"
    >
      <div className="start-ambient" aria-hidden="true" />

      {/* v39.1: the left rail. Brand + New/Open in one fixed home; its
          hairline right edge pairs with the content head's rule to give the
          page the framed structure the floating top bar never had.
          v39.2: the rail only renders when the shelf has something to frame
          (or is loading/errored) — a settled-empty page hides it so the
          invitation's pair is the only New/Open on screen. */}
      {settledEmpty ? null : (
        <aside className="start-side">
          <div className="start-brand">
            <span className="start-brand-mark" aria-hidden="true" />
            <span className="start-brand-name">EcoCore Design Studio</span>
          </div>
          <div className="start-side-actions">{sideButtons}</div>
        </aside>
      )}

      <div className="start-content">
        {settledEmpty ? null : (
          <header className="start-content-head">
            <div className="start-content-head-inner">
              <div className="start-title-row">
                <h1 className="start-title">{t.startCenter.recentFiles}</h1>
                {hasProjects ? (
                  <span
                    className="start-head-count"
                    aria-label={`${recentProjects.length} projects`}
                  >
                    {recentProjects.length}
                  </span>
                ) : null}
              </div>
              {hasProjects ? (
                <div className="start-view-toggle" role="group" aria-label="Project list view mode">
                  <button
                    type="button"
                    className={`start-view-btn${viewMode === 'grid' ? ' is-active' : ''}`}
                    data-testid="start-view-grid"
                    aria-label={t.startCenter.gridView}
                    aria-pressed={viewMode === 'grid'}
                    onClick={() => switchViewMode('grid')}
                  >
                    <GridViewIcon />
                  </button>
                  <button
                    type="button"
                    className={`start-view-btn${viewMode === 'list' ? ' is-active' : ''}`}
                    data-testid="start-view-list"
                    aria-label={t.startCenter.listView}
                    aria-pressed={viewMode === 'list'}
                    onClick={() => switchViewMode('list')}
                  >
                    <ListViewIcon />
                  </button>
                </div>
              ) : null}
            </div>
          </header>
        )}

        {/* v37.2: a settled empty shelf collapses the page into one centered
            invitation (art, copy, actions); any other state keeps the top-hug
            workspace anchor the v36.8 feedback asked for. */}
        <main
          className={`start-body${
            settledEmpty && recovery === null ? ' is-empty-focus' : ''
          }`}
        >
          <section
            className="start-window"
            data-testid="start-center"
            aria-label="Projects"
            aria-busy={loading || pendingRecordId !== null}
          >

          {recovery !== null ? (
            <section className="start-recovery" aria-labelledby="start-center-recovery-title">
              <h2 id="start-center-recovery-title" className="start-recovery-title">
                {t.startCenter.recoveryTitle}
              </h2>
              {recoveryNotice === null ? null : (
                <p className="start-recovery-notice" role="status">
                  {recoveryNotice}
                </p>
              )}
              <article className={`start-recovery-card${confirmingDiscard ? ' is-confirming' : ''}`}>
                <div className="start-recovery-copy">
                  <strong>{recovery.displayName}</strong>
                  <small>
                    Autosaved {recoveryDate(recovery.savedAt)} — reopen this copy, or discard it.
                  </small>
                </div>
                <div className="start-recovery-actions">
                  <button
                    type="button"
                    className="start-recovery-primary"
                    data-testid="recovery-accept"
                    onClick={onRecover}
                  >
                    {t.startCenter.recoverBtn}
                  </button>
                  <button
                    type="button"
                    className="start-recovery-discard"
                    data-testid="recovery-discard"
                    aria-label={`Discard recovered snapshot ${recovery.displayName}`}
                    onClick={() => {
                      if (!confirmingDiscard) {
                        setConfirmingDiscard(true);
                        return;
                      }
                      setConfirmingDiscard(false);
                      onDiscardRecovery();
                    }}
                  >
                    {confirmingDiscard ? `${t.startCenter.discardBtn}?` : t.startCenter.discardBtn}
                  </button>
                </div>
              </article>
            </section>
          ) : null}

          {loading ? <p className="start-empty">{t.startCenter.loadingRecent}</p> : null}
          {error === null ? null : <p className="start-error" role="alert">{error}</p>}
          {!loading && error === null && !hasProjects ? (
            <div className="start-empty-state">
              <span className="start-empty-art" aria-hidden="true">
                <svg width="46" height="46" viewBox="0 0 46 46">
                  <rect x="4" y="8" width="26" height="30" rx="4" fill="none" stroke="currentColor" strokeWidth="1.6" opacity="0.55" />
                  <rect x="16" y="4" width="26" height="30" rx="4" fill="none" stroke="currentColor" strokeWidth="1.6" />
                  <path d="M22 14v10M17 19h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </span>
              <strong>{t.startCenter.emptyTitle}</strong>
              <p>{t.startCenter.emptySubtitle}</p>
              {/* v39.1: the first-run invitation keeps its own large pair
                  (art → copy → actions); distinct ids from the rail pair. */}
              <div className="start-empty-actions">
                {renderNew('start-empty-new')}
                {renderOpen('start-empty-open')}
              </div>
            </div>
          ) : null}

          {hasProjects && viewMode === 'grid' ? (
            <div className="start-grid">
              {recentProjects.map((project) => {
                const missing = project.state === 'missing';
                const isRenaming = renaming?.project.recordId === project.recordId;
                // v37.1: the dragged card STAYS in its slot as a dimmed
                // placeholder — the floating ghost is the detached clone.
                const isDragSource = drag?.project.recordId === project.recordId;
                return (
                  <article
                    key={project.recordId}
                    className={`start-card${missing ? ' is-missing' : ''}${
                      isDragSource ? ' is-drag-source' : ''
                    }${isRenaming ? ' is-renaming' : ''}`}
                    data-state={project.state}
                    onPointerDown={(event) => beginCardPress(event, project)}
                    onContextMenu={(event) => openCardContextMenu(event, project)}
                  >
                    {isRenaming ? (
                      <div className="start-card-open is-static">
                        <ProjectThumb
                          recordId={project.recordId}
                          url={thumbUrls[project.recordId]}
                          className="start-card-thumb"
                        />
                        <span className="start-card-meta">
                          <RenameInput
                            initial={renaming.draft}
                            onCommit={(draft) => void commitRename(draft)}
                            onCancel={() => setRenaming(null)}
                          />
                          <span className="start-card-file">{project.fileName}</span>
                        </span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="start-card-open"
                        disabled={pendingRecordId !== null}
                        onClick={() => {
                          // A dragged card must not open on release — the
                          // click that follows pointerup is swallowed once.
                          if (swallowClickRef.current) {
                            swallowClickRef.current = false;
                            return;
                          }
                          void openRecent(project);
                        }}
                        aria-label={`${missing ? 'Show missing project' : 'Open'} ${project.fileName}`}
                      >
                        <ProjectThumb
                          recordId={project.recordId}
                          url={thumbUrls[project.recordId]}
                          className="start-card-thumb"
                        />
                        <span className="start-card-meta">
                          <strong>{project.displayName || project.fileName}</strong>
                          <span className="start-card-file">{project.fileName}</span>
                          <small>
                            {missing ? 'File not found — right-click to manage' : `Opened ${recentDate(project.lastOpenedAt)}`}
                          </small>
                        </span>
                      </button>
                    )}
                    {/* v37.2: no ⋯ while the name is being edited — the input
                        owns the card and the button would only overlap it. */}
                    {isRenaming ? null : (
                      <button
                        type="button"
                        className="start-card-menu"
                        data-testid={`start-card-menu-${project.recordId}`}
                        aria-label={`Options for ${project.displayName || project.fileName}`}
                        aria-haspopup="menu"
                        onClick={(event) => openCardMenuFromButton(event, project)}
                        onContextMenu={(event) => openCardMenuFromButton(event, project)}
                      >
                        <DotsIcon />
                      </button>
                    )}
                    {confirmOverlay(project)}
                  </article>
                );
              })}
            </div>
          ) : null}

          {hasProjects && viewMode === 'list' ? (
            <div className="start-list">
              {recentProjects.map((project) => {
                const missing = project.state === 'missing';
                const isRenaming = renaming?.project.recordId === project.recordId;
                const isDragSource = drag?.project.recordId === project.recordId;
                return (
                  <article
                    key={project.recordId}
                    className={`start-row${missing ? ' is-missing' : ''}${
                      isDragSource ? ' is-drag-source' : ''
                    }${isRenaming ? ' is-renaming' : ''}`}
                    data-state={project.state}
                    onPointerDown={(event) => beginCardPress(event, project)}
                    onContextMenu={(event) => openCardContextMenu(event, project)}
                  >
                    {isRenaming ? (
                      <div className="start-row-open is-static">
                        <ProjectThumb
                          recordId={project.recordId}
                          url={thumbUrls[project.recordId]}
                          className="start-row-thumb"
                        />
                        <span className="start-row-copy">
                          <RenameInput
                            initial={renaming.draft}
                            onCommit={(draft) => void commitRename(draft)}
                            onCancel={() => setRenaming(null)}
                          />
                        </span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="start-row-open"
                        disabled={pendingRecordId !== null}
                        onClick={() => {
                          if (swallowClickRef.current) {
                            swallowClickRef.current = false;
                            return;
                          }
                          void openRecent(project);
                        }}
                        aria-label={`${missing ? 'Show missing project' : 'Open'} ${project.fileName}`}
                      >
                        <ProjectThumb
                          recordId={project.recordId}
                          url={thumbUrls[project.recordId]}
                          className="start-row-thumb"
                        />
                        <span className="start-row-copy">
                          <strong>{project.displayName || project.fileName}</strong>
                          <span className="start-row-file">{project.fileName}</span>
                        </span>
                        <small className="start-row-date">
                          {missing ? 'File not found' : `Opened ${recentDate(project.lastOpenedAt)}`}
                        </small>
                      </button>
                    )}
                    {isRenaming ? null : (
                      <button
                        type="button"
                        className="start-card-menu"
                        data-testid={`start-card-menu-${project.recordId}`}
                        aria-label={`Options for ${project.displayName || project.fileName}`}
                        aria-haspopup="menu"
                        onClick={(event) => openCardMenuFromButton(event, project)}
                        onContextMenu={(event) => openCardMenuFromButton(event, project)}
                      >
                        <DotsIcon />
                      </button>
                    )}
                    {confirmOverlay(project)}
                  </article>
                );
              })}
            </div>
          ) : null}
        </section>
        </main>
      </div>

      {/* v37.1: the dragged card's clone. It mounts at the ROOT of the
          Start Center — outside the grid/list scroll containers — so no
          overflow ancestor can clip it (the "hidden layer" bug). The clone
          is appended imperatively; React only owns the empty wrapper. */}
      {drag === null ? null : (
        <div
          ref={ghostHostRef}
          className={`start-ghost${drag.overBin ? ' is-over-bin' : ''}`}
          style={{
            left: drag.originRect.left,
            top: drag.originRect.top,
            width: drag.originRect.width,
            height: drag.originRect.height,
            transform: `translate(${drag.dx}px, ${drag.dy}px) scale(${
              drag.isRow ? 1.02 : 1.04
            }) rotate(${drag.overBin ? -2.5 : 0}deg)`,
          }}
          aria-hidden="true"
        />
      )}

      {/* v37: the trash bin exists only while a card is being dragged — it
          slides up from the bottom edge and highlights when the ghost is
          over its (padded) hit zone. Dropping recycles the file instantly. */}
      {drag === null ? null : (
        <div
          ref={binRef}
          className={`start-trash${drag.overBin ? ' is-target' : ''}`}
          data-testid="start-trash"
          aria-hidden="true"
        >
          <TrashIcon />
          <span>Drop to delete</span>
        </div>
      )}

      {menu === null ? null : (
        <CanvasContextMenu
          position={{ x: menu.x, y: menu.y }}
          items={menuItemsFor(menu.project)}
          onCommand={(command) => runMenuCommand(command, menu.project)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
