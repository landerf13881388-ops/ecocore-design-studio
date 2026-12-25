import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * Commands the context menus can dispatch. `lock`/`unlock` and `hide`/`show`
 * are decided by the menu itself (it knows the selection's current state), so
 * the shell only ever applies one concrete action. The canvas menu and the
 * layers-panel menu share the vocabulary; `rename` is only offered by the
 * layers panel, which owns the inline rename editor.
 */
export type CanvasContextCommand =
  | 'node-edit'
  | 'edit-image'
  | 'export'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'duplicate'
  | 'delete'
  | 'lock'
  | 'unlock'
  | 'hide'
  | 'show'
  | 'rename'
  | 'group'
  | 'ungroup'
  | 'flip-horizontal'
  | 'flip-vertical'
  | 'component'
  | 'add-to-assets'
  | 'em-key-transform'
  | 'em-key-opacity'
  | 'em-key-fill'
  | 'em-clear-animation'
  | 'em-add-to-motion-assets'
  | 'em-remove-motion-asset'
  | 'em-open-ecoflow'
  | 'em-edit-in-design';

export interface ContextMenuItem {
  /**
   * Command id. Canvas/layer menus use `CanvasContextCommand` ids; the
   * workspace background menu reuses this shape with its own ids, so the
   * type stays a plain string and callers narrow it at their boundary.
   */
  readonly id: string;
  readonly label: string;
  readonly disabled: boolean;
  /** Radio-style check for option menus (workspace background). */
  readonly checked?: boolean;
  /** v52.1: right-aligned shortcut hint (e.g. Enter for Node Edit). */
  readonly hint?: string;
}

/** One rendered entry: a command item or a visual separator. */
export type ContextMenuEntry = ContextMenuItem | 'separator';

/**
 * Selection-derived flags driving the shared menu entries. Both the canvas
 * and the layers panel compute these from the live selection so the two
 * menus can never drift apart.
 */
export interface ContextMenuFlags {
  readonly hasSelection: boolean;
  readonly canPaste: boolean;
  readonly allUnlocked: boolean;
  readonly allVisible: boolean;
  readonly groupable: boolean;
  readonly ungroupable: boolean;
  readonly componentable: boolean;
  /** The layers panel adds Rename; the canvas menu does not. */
  readonly allowRename?: boolean;
  /**
   * v52.1: the canvas menu always shows the Node Edit entry (disabled unless
   * a sole editable shape is selected). The layers panel leaves it unset and
   * the entry is hidden there entirely.
   */
  readonly nodeEditAvailable?: boolean;
  /**
   * v50: the selection contains image nodes backed by AssetStore bytes, so an
   * "Add to Assets" entry makes sense. Both the canvas and layers menus can
   * set it; the entry is hidden entirely when it is not set.
   */
  readonly allowAddToAssets?: boolean;
  /** Shows the standalone "Edit Image…" entry when a sole unlocked image is selected. */
  readonly editImageAvailable?: boolean;
  /** Optional localized label for the Edit Image entry. */
  readonly editImageLabel?: string;
}

/**
 * The one menu definition: artboard/canvas menu items plus Duplicate (and
 * Rename for the layers panel), in a fixed order both surfaces share.
 */
export function buildContextMenuEntries(flags: ContextMenuFlags): ContextMenuEntry[] {
  const has = flags.hasSelection;
  const entries: ContextMenuEntry[] = [];
  if (flags.nodeEditAvailable !== undefined) {
    entries.push(
      { id: 'node-edit', label: 'Node Edit', hint: 'Enter', disabled: !flags.nodeEditAvailable },
      'separator',
    );
  }
  if (flags.editImageAvailable === true) {
    entries.push(
      { id: 'edit-image', label: flags.editImageLabel ?? 'Edit Image…', disabled: !has },
      'separator',
    );
  }
  entries.push(
    { id: 'export', label: 'Export selection…', disabled: !has },
    'separator',
    { id: 'cut', label: 'Cut', disabled: !has },
    { id: 'copy', label: 'Copy', disabled: !has },
    { id: 'paste', label: 'Paste', disabled: !flags.canPaste },
    { id: 'duplicate', label: 'Duplicate', disabled: !has },
    { id: 'delete', label: 'Delete', disabled: !has },
    'separator',
    {
      id: flags.allUnlocked ? 'lock' : 'unlock',
      label: flags.allUnlocked ? 'Lock' : 'Unlock',
      disabled: !has,
    },
    {
      id: flags.allVisible ? 'hide' : 'show',
      label: flags.allVisible ? 'Hide' : 'Show',
      disabled: !has,
    },
  );
  if (flags.allowRename === true) {
    entries.push({ id: 'rename', label: 'Rename', disabled: !has });
  }
  if (flags.allowAddToAssets === true) {
    entries.push('separator', {
      id: 'add-to-assets',
      label: 'Add to Assets',
      disabled: !has,
    });
  }
  entries.push(
    'separator',
    { id: 'flip-horizontal', label: 'Flip horizontal', hint: 'Shift+H', disabled: !has },
    { id: 'flip-vertical', label: 'Flip vertical', hint: 'Shift+V', disabled: !has },
    'separator',
    { id: 'group', label: 'Group', disabled: !flags.groupable },
    { id: 'ungroup', label: 'Ungroup', disabled: !flags.ungroupable },
    { id: 'component', label: 'Create Component', disabled: !flags.componentable },
  );
  return entries;
}

export interface EcoMotionContextMenuFlags {
  readonly hasSelection: boolean;
  readonly hasActiveClip: boolean;
  readonly hasLayerAnimation: boolean;
  readonly allUnlocked: boolean;
  readonly allVisible: boolean;
  readonly canSaveMotionAsset?: boolean | undefined;
  readonly isSavedMotionAsset?: boolean | undefined;
}

/**
 * Dedicated right-click context menu for the EcoMotion workspace:
 * focused strictly on keyframing, animation clearing, saving Motion Assets
 * for EcoFlow, basic layer actions, and jumping back to Design.
 */
export function buildEcoMotionContextMenuEntries(
  flags: EcoMotionContextMenuFlags,
): ContextMenuEntry[] {
  const canKey = flags.hasSelection && flags.hasActiveClip;
  const canSaveAsset = flags.hasActiveClip && flags.canSaveMotionAsset !== false;
  const entries: ContextMenuEntry[] = [
    { id: 'em-key-transform', label: 'Key All Transform', hint: 'K', disabled: !canKey },
    { id: 'em-key-opacity', label: 'Key Opacity', disabled: !canKey },
    { id: 'em-key-fill', label: 'Key Fill', disabled: !canKey },
    {
      id: 'em-clear-animation',
      label: 'Clear Layer Animation',
      disabled: !flags.hasSelection || !flags.hasLayerAnimation,
    },
    'separator',
    {
      id: 'em-add-to-motion-assets',
      label: flags.isSavedMotionAsset ? 'Update Motion Asset' : 'Add to Motion Assets',
      disabled: !canSaveAsset,
    },
  ];
  if (flags.isSavedMotionAsset === true) {
    entries.push({
      id: 'em-remove-motion-asset',
      label: 'Remove from Motion Assets',
      disabled: false,
    });
  }
  entries.push(
    { id: 'em-open-ecoflow', label: 'Open in EcoFlow', disabled: false },
    'separator',
    { id: 'duplicate', label: 'Duplicate', hint: 'Ctrl+D', disabled: !flags.hasSelection },
    { id: 'delete', label: 'Delete', hint: 'Del', disabled: !flags.hasSelection },
    {
      id: flags.allUnlocked ? 'lock' : 'unlock',
      label: flags.allUnlocked ? 'Lock' : 'Unlock',
      disabled: !flags.hasSelection,
    },
    {
      id: flags.allVisible ? 'hide' : 'show',
      label: flags.allVisible ? 'Hide' : 'Show',
      disabled: !flags.hasSelection,
    },
    'separator',
    { id: 'em-edit-in-design', label: 'Edit in Design', disabled: false },
  );
  return entries;
}

interface CanvasContextMenuProps {
  /** Viewport-space anchor (the right-click point). */
  readonly position: { readonly x: number; readonly y: number };
  readonly items: readonly ContextMenuEntry[];
  /** Receives the raw item id; callers narrow it to their command type. */
  readonly onCommand: (command: string) => void;
  readonly onClose: () => void;
}

const VIEWPORT_MARGIN_PX = 8;

/**
 * The canvas right-click menu. Renders in the viewport's fixed layer at the
 * pointer, flipped away from the window edges, and closes on any outside
 * pointer press, Escape (captured before the shell's own Escape walk), or
 * item activation.
 */
export function CanvasContextMenu({
  position,
  items,
  onCommand,
  onClose,
}: CanvasContextMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [clamped, setClamped] = useState(position);

  // Keep the menu on-screen: measure after mount and shift away from the
  // right/bottom window edges when the pointer opened it near them.
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const rect = element.getBoundingClientRect();
    const maxX = window.innerWidth - rect.width - VIEWPORT_MARGIN_PX;
    const maxY = window.innerHeight - rect.height - VIEWPORT_MARGIN_PX;
    setClamped({
      x: Math.max(VIEWPORT_MARGIN_PX, Math.min(position.x, maxX)),
      y: Math.max(VIEWPORT_MARGIN_PX, Math.min(position.y, maxY)),
    });
  }, [position]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const element = ref.current;
      if (element !== null && event.target instanceof Node && element.contains(event.target)) {
        return;
      }
      onClose();
    };
    // Capture phase + stopPropagation: the shell's Escape (hierarchy walk /
    // deselect) must not fire for the Escape that dismisses the menu.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose]);

  const menu = (
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      style={{
        left: clamped.x,
        top: clamped.y,
        maxHeight: 'calc(100vh - 16px)',
        overflowY: 'auto',
      }}
    >
      {items.map((item, index) =>
        item === 'separator' ? (
          <div
            key={`separator-${index}`}
            className="context-menu-separator"
            role="separator"
          />
        ) : (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            className="context-menu-item"
            disabled={item.disabled}
            aria-checked={item.checked === true ? 'true' : undefined}
            onClick={() => {
              onCommand(item.id);
              onClose();
            }}
          >
            <span className="context-menu-check" aria-hidden="true">
              {item.checked === true ? '✓' : ''}
            </span>
            <span className="context-menu-label">{item.label}</span>
            {item.hint !== undefined && (
              <span className="context-menu-hint" aria-hidden="true">
                {item.hint}
              </span>
            )}
          </button>
        ),
      )}
    </div>
  );

  if (typeof document !== 'undefined' && document.body !== null) {
    return createPortal(menu, document.body);
  }
  return menu;
}
