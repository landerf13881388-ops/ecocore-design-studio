import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DocumentStore, LibraryEntry } from '../engine';
import { useAssetThumbnail } from './asset-thumbnails';
import { CanvasContextMenu } from './ContextMenu';
import type { ContextMenuEntry } from './ContextMenu';
import { libraryDragPayload, LIBRARY_DRAG_TYPE } from './library-dnd';
import { installShiftWheelVerticalScroll } from './shift-wheel';
import { useDocumentForPanel } from './useDocument';

const libraryDragPayloadType = LIBRARY_DRAG_TYPE;

/**
 * v47 — the Assets panel: the document's import warehouse.
 *
 * A bulk import (>12 files) no longer stamps every image onto the canvas;
 * the files land HERE as content-addressed entries backed by the engine's
 * AssetStore. From this panel the user places them deliberately — drag a
 * tile (or a multi-selection) onto the canvas, double-click to place at the
 * viewport centre, or use the Place button. Entries persist inside the
 * .studio document, so a saved project keeps its warehouse.
 *
 * The panel is a plain subscriber of the document snapshot: library writes
 * emit through the store like any other change.
 *
 * v48 — the panel went from "rendered on every EditorShell render" to
 * memoized top to bottom:
 * - The panel itself is `memo(…)`: a camera pan re-renders the shell once
 *   per pointermove, and each of those used to re-run this whole subtree.
 *   Its props (store + a stable onPlace) never change, so memo skips every
 *   shell-driven render; library edits still arrive through the store
 *   subscription.
 * - Each tile is memoized too — a selection change re-renders two tiles,
 *   not the grid. Entry objects are reused by the store on unrelated
 *   writes, so unchanged tiles diff to nothing.
 * - Tiles draw dedicated 128-px thumbnails (see asset-thumbnails.ts) — the
 *   v47 tile fed the browser full-resolution images and a few hundred
 *   entries turned into gigabytes of decoded cache, which is what made the
 *   whole app feel slow after a big import.
 *
 * v50 — the panel acts like a first-class citizen:
 * - Right-click a tile for a panel context menu (Place / Rename / Remove),
 *   with Rename editing the entry's name inline.
 * - Shift+wheel scrolls the list vertically (Chromium's default turns it
 *   into a no-op horizontal scroll), so the shift-click range selection
 *   works across the whole list, not just the visible screen.
 *
 * v50.2 — menu commands moved OUT of the setState updater they used to run
 *   in. main.tsx mounts the app inside <StrictMode>, and React's dev build
 *   double-invokes state updater functions there — so a single "Place 6 on
 *   canvas" placed 12 tiles (every command fired twice). Side effects now
 *   dispatch once, after the menu state is read and cleared.
 */

export interface AssetsPanelProps {
  readonly store: DocumentStore;
  /** Places entries on the canvas (viewport centre when no point given). */
  readonly onPlace: (assetIds: readonly string[]) => void;
}

interface AssetPanelMenu {
  readonly x: number;
  readonly y: number;
  /** Asset ids the menu acts on, in library order. */
  readonly ids: readonly string[];
}

export const AssetsPanel = memo(function AssetsPanel({ store, onPlace }: AssetsPanelProps) {
  const doc = useDocumentForPanel(store);
  const library = doc.library;
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  /** Index of the non-modifier click — the anchor of Shift range selections. */
  const anchorRef = useRef<number | null>(null);
  // A ref mirror of `selected`: the drag-payload callback below stays
  // identity-stable (tiles memoize) while always reading the current set.
  const selectedRef = useRef<ReadonlySet<string>>(selected);
  selectedRef.current = selected;
  // Same trick for the library list itself.
  const libraryRef = useRef<ReadonlyArray<LibraryEntry>>(library);
  libraryRef.current = library;

  const [menu, setMenu] = useState<AssetPanelMenu | null>(null);
  /** Asset id whose tile is showing the inline rename editor. */
  const [renamingId, setRenamingId] = useState<string | null>(null);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  // v50: shift+wheel must keep scrolling VERTICALLY inside this panel (see
  // shift-wheel.ts) or the shift-click range flow dies at the first screen.
  useEffect(() => {
    const element = bodyRef.current;
    if (element === null) return;
    return installShiftWheelVerticalScroll(element);
  }, []);

  // A document swap (open another project) can leave ids that no longer
  // exist; drop them so the action buttons never reference ghosts.
  useEffect(() => {
    setSelected((current) => {
      if (current.size === 0) return current;
      const alive = new Set(library.map((entry) => entry.assetId));
      const kept = [...current].filter((assetId) => alive.has(assetId));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [library]);

  const select = useCallback(
    (entry: LibraryEntry, index: number, event: {
      readonly shiftKey: boolean;
      readonly ctrlKey: boolean;
      readonly metaKey: boolean;
    }): void => {
      const additive = event.ctrlKey || event.metaKey;
      if (event.shiftKey && anchorRef.current !== null) {
        const from = Math.min(anchorRef.current, index);
        const to = Math.max(anchorRef.current, index);
        const range = library.slice(from, to + 1).map((item) => item.assetId);
        setSelected(new Set(range));
        return;
      }
      anchorRef.current = index;
      if (additive) {
        setSelected((current) => {
          const next = new Set(current);
          if (next.has(entry.assetId)) next.delete(entry.assetId);
          else next.add(entry.assetId);
          return next;
        });
        return;
      }
      setSelected(new Set([entry.assetId]));
    },
    [library],
  );

  /**
   * v48: the ids a tile drag carries. Dragging a tile inside the current
   * multi-selection drags the WHOLE selection (Figma behaviour); dragging an
   * unselected tile drags just that tile. Reads refs, so the callback is
   * stable and tiles keep memoizing.
   */
  const dragIdsFor = useCallback((entry: LibraryEntry): readonly string[] => {
    if (selectedRef.current.has(entry.assetId)) {
      const ids = libraryRef.current
        .filter((item) => selectedRef.current.has(item.assetId))
        .map((item) => item.assetId);
      if (ids.length > 0) return ids;
    }
    return [entry.assetId];
  }, []);

  const selectedIds = useMemo(
    () => library.filter((entry) => selected.has(entry.assetId)).map((entry) => entry.assetId),
    [library, selected],
  );

  const placeSelection = useCallback((): void => {
    // No selection (or nothing matching) = place the whole library; the
    // button's label promises exactly that.
    const ids =
      selectedIds.length > 0 ? selectedIds : library.map((entry) => entry.assetId);
    if (ids.length === 0) return;
    onPlace(ids);
  }, [library, onPlace, selectedIds]);

  const removeSelection = useCallback((): void => {
    if (selectedIds.length === 0) return;
    store.removeFromLibrary(selectedIds);
    setSelected(new Set());
    anchorRef.current = null;
    setRenamingId(null);
  }, [selectedIds, store]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>): void => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      if (selectedIds.length === 0) return;
      event.preventDefault();
      removeSelection();
    },
    [removeSelection, selectedIds.length],
  );

  /**
   * v50: right-click opens the tile context menu. A right-click on an
   * unselected tile selects just that tile first (canvas pre-selection
   * semantics); a right-click inside the selection keeps it, so the menu
   * acts on everything selected.
   */
  const openTileMenu = useCallback(
    (entry: LibraryEntry, index: number, event: {
      readonly clientX: number;
      readonly clientY: number;
      readonly shiftKey: boolean;
      readonly ctrlKey: boolean;
      readonly metaKey: boolean;
    }): void => {
      if (!selectedRef.current.has(entry.assetId)) {
        select(entry, index, { shiftKey: false, ctrlKey: false, metaKey: false });
        setMenu({ x: event.clientX, y: event.clientY, ids: [entry.assetId] });
        return;
      }
      const ids = libraryRef.current
        .filter((item) => selectedRef.current.has(item.assetId))
        .map((item) => item.assetId);
      setMenu({ x: event.clientX, y: event.clientY, ids });
    },
    [select],
  );

  const menuEntries = useCallback((ids: readonly string[]): ContextMenuEntry[] => [
    {
      id: 'place',
      label: ids.length > 1 ? `Place ${ids.length} on canvas` : 'Place on canvas',
      disabled: false,
    },
    { id: 'rename', label: 'Rename', disabled: ids.length !== 1 },
    'separator',
    {
      id: 'remove',
      label: ids.length > 1 ? `Remove ${ids.length} from Assets` : 'Remove from Assets',
      disabled: false,
    },
  ], []);

  const onMenuCommand = useCallback(
    (id: string): void => {
      // v50.2: commands must run OUTSIDE the state updater. React's dev
      // build double-invokes setState updater functions under <StrictMode>
      // (main.tsx mounts the app inside it), and the v50 handler fired
      // onPlace / removeFromLibrary from inside the setMenu updater — a
      // single "Place 6 on canvas" placed 12 tiles. Read the open menu,
      // clear it, then dispatch the side effect exactly once.
      const current = menu;
      if (current === null) return;
      setMenu(null);
      const ids = current.ids;
      if (id === 'place') {
        onPlace(ids);
        return;
      }
      if (id === 'rename') {
        const sole = ids[0];
        if (sole !== undefined) setRenamingId(sole);
        return;
      }
      if (id === 'remove') {
        store.removeFromLibrary(ids);
        setSelected(new Set());
        anchorRef.current = null;
        setRenamingId(null);
      }
    },
    [menu, onPlace, store],
  );

  const commitRename = useCallback(
    (assetId: string, name: string): void => {
      setRenamingId(null);
      store.renameLibraryEntry(assetId, name);
    },
    [store],
  );

  const cancelRename = useCallback((): void => {
    setRenamingId(null);
  }, []);

  const hasSelection = selectedIds.length > 0;
  const placeLabel =
    selectedIds.length === 0
      ? library.length === 1
        ? 'Place on canvas'
        : 'Place all on canvas'
      : `Place ${selectedIds.length} on canvas`;

  return (
    <aside className="panel panel-left assets-panel">
      <header className="panel-head">
        <span className="panel-title">Assets</span>
        <span className="panel-count">
          {library.length === 1 ? '1 item' : `${library.length} items`}
        </span>
      </header>
      <div className="assets-actions">
        <button
          type="button"
          className="assets-action"
          onClick={placeSelection}
          disabled={library.length === 0}
          title="Place the selection (or everything) on the canvas"
        >
          {placeLabel}
        </button>
        <button
          type="button"
          className="assets-action assets-action-danger"
          onClick={removeSelection}
          disabled={!hasSelection}
          title="Remove the selected entries from the library"
        >
          Remove
        </button>
      </div>
      <div
        ref={bodyRef}
        className="panel-body assets-body"
        tabIndex={0}
        onKeyDown={onKeyDown}
        aria-label="Asset library"
      >
        {library.length === 0 ? (
          <div className="assets-empty">
            Import more than 12 files at once and they land here instead of
            the canvas. Drag assets onto the canvas, or double-click to place.
          </div>
        ) : (
          <div className="asset-grid" role="listbox" aria-multiselectable="true">
            {library.map((entry, index) => (
              <AssetTile
                key={entry.assetId}
                entry={entry}
                index={index}
                store={store}
                selected={selected.has(entry.assetId)}
                renaming={renamingId === entry.assetId}
                onSelect={select}
                onPlace={onPlace}
                onOpenMenu={openTileMenu}
                onRenameCommit={commitRename}
                onRenameCancel={cancelRename}
                dragIdsFor={dragIdsFor}
              />
            ))}
          </div>
        )}
      </div>
      {menu !== null ? (
        <CanvasContextMenu
          position={{ x: menu.x, y: menu.y }}
          items={menuEntries(menu.ids)}
          onCommand={onMenuCommand}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </aside>
  );
});

interface AssetTileProps {
  readonly entry: LibraryEntry;
  readonly index: number;
  readonly store: DocumentStore;
  readonly selected: boolean;
  /** v50: this tile is showing the inline rename editor. */
  readonly renaming: boolean;
  readonly onSelect: (
    entry: LibraryEntry,
    index: number,
    event: { readonly shiftKey: boolean; readonly ctrlKey: boolean; readonly metaKey: boolean },
  ) => void;
  readonly onPlace: (assetIds: readonly string[]) => void;
  /** v50: right-click on the tile — opens the panel context menu. */
  readonly onOpenMenu: (
    entry: LibraryEntry,
    index: number,
    event: {
      readonly clientX: number;
      readonly clientY: number;
      readonly shiftKey: boolean;
      readonly ctrlKey: boolean;
      readonly metaKey: boolean;
    },
  ) => void;
  readonly onRenameCommit: (assetId: string, name: string) => void;
  readonly onRenameCancel: () => void;
  readonly dragIdsFor: (entry: LibraryEntry) => readonly string[];
}

const AssetTile = memo(function AssetTile({
  entry,
  index,
  store,
  selected,
  renaming,
  onSelect,
  onPlace,
  onOpenMenu,
  onRenameCommit,
  onRenameCancel,
  dragIdsFor,
}: AssetTileProps) {
  // Dedicated 128-px thumbnail (decoded once, cached by asset id). `null`
  // means generation failed — fall back to the source URL; `undefined`
  // means it is still cooking — show the quiet placeholder.
  const thumbnail = useAssetThumbnail(store, entry.assetId);
  const [broken, setBroken] = useState(false);
  const renameRef = useRef<HTMLInputElement | null>(null);

  // The rename editor takes focus with its text selected as soon as it
  // mounts (the menu's Rename command just closed).
  useEffect(() => {
    if (!renaming) return;
    const input = renameRef.current;
    if (input === null) return;
    input.focus();
    input.select();
  }, [renaming]);

  const classes = ['asset-tile'];
  if (selected) classes.push('is-selected');

  const fallbackUrl =
    thumbnail === null ? store.assetStore.getObjectUrl(entry.assetId) : null;
  const src = thumbnail ?? fallbackUrl;
  const generating = thumbnail === undefined && src === null;

  const commitRenameFromInput = (): void => {
    const input = renameRef.current;
    if (input === null) {
      onRenameCancel();
      return;
    }
    const name = input.value.trim();
    if (name.length === 0 || name === entry.name) onRenameCancel();
    else onRenameCommit(entry.assetId, name);
  };

  return (
    <div
      role="option"
      aria-selected={selected}
      className={classes.join(' ')}
      title={`${entry.name} · ${entry.width}×${entry.height}`}
      onClick={(event) => {
        if (renaming && event.target === event.currentTarget) return;
        onSelect(entry, index, event);
      }}
      onDoubleClick={() => onPlace([entry.assetId])}
      onContextMenu={(event) => {
        event.preventDefault();
        onOpenMenu(entry, index, event);
      }}
      draggable
      onDragStart={(event) => {
        // A drag always carries the full current selection when the tile is
        // part of it (multi-select drag), otherwise just this tile.
        event.dataTransfer.setData(
          libraryDragPayloadType,
          libraryDragPayload(dragIdsFor(entry)),
        );
        event.dataTransfer.effectAllowed = 'copy';
      }}
    >
      {src !== null && !broken ? (
        <img
          className="asset-thumb"
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setBroken(true)}
        />
      ) : (
        <div
          className={`asset-thumb ${generating ? 'asset-thumb-pending' : 'asset-thumb-broken'}`}
          aria-hidden="true"
        >
          {generating ? '' : '?'}
        </div>
      )}
      {renaming ? (
        <input
          ref={renameRef}
          className="asset-rename"
          type="text"
          defaultValue={entry.name}
          aria-label={`Rename ${entry.name}`}
          spellCheck={false}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') {
              event.preventDefault();
              commitRenameFromInput();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              onRenameCancel();
            }
          }}
          onBlur={commitRenameFromInput}
        />
      ) : (
        <span className="asset-name">{entry.name}</span>
      )}
    </div>
  );
});
