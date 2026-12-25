import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { CommandRegistry, PresentStartSource } from '../engine';
import { ChevronDownIcon, PlayIcon, RedoIcon, UndoIcon } from './icons';
import { MenuBar } from './MenuBar';
import type { MenuSectionDefinition } from './MenuBar';
import type { PaletteCommand } from './CommandPalette';
import type { FileCommandContext } from './file-commands';
import { useModesI18n } from './i18n-modes';

interface TopBarProps {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly fileCommands: CommandRegistry<FileCommandContext>;
  readonly fileContext: FileCommandContext;
  readonly isDirty: boolean;
  /** v38: Edit/View/Object sections rendered by the MenuBar. */
  readonly menuSections: readonly MenuSectionDefinition[];
  /** v38: live commands powering those sections (the palette's entries). */
  readonly menuCommands: readonly PaletteCommand[];
  /** v55: launches the interactive Prototype Present Player (authoritative Project Output). */
  readonly onPresent?: () => void;
  /** v69.4: optional secondary action to preview the currently selected artboard directly. */
  readonly onPresentSelected?: () => void;
  readonly presentTargetName?: string | null;
  readonly presentTargetSource?: PresentStartSource;
  readonly selectedArtboardName?: string | null;
  readonly presentDisabled?: boolean;
  /** v64: centered document title shown cleanly between MenuBar and actions. */
  readonly documentName?: string;
  /** v66.0-P3 / v69.0 / v67.0: top-level workspace mode switcher (Design | EcoMotion | EcoFlow | Code). */
  readonly workspaceMode?: 'design' | 'ecomotion' | 'ecoflow' | 'code';
  readonly onWorkspaceModeChange?: (mode: 'design' | 'ecomotion' | 'ecoflow' | 'code') => void;
}

function presentSourceBadge(source: PresentStartSource | undefined): string | null {
  switch (source) {
    case 'ecoflow':
      return 'EcoFlow';
    case 'flow':
      return 'Flow';
    default:
      return null;
  }
}

type WorkspaceMode = 'design' | 'ecomotion' | 'ecoflow' | 'code';

interface WorkspaceTabMeta {
  readonly id: WorkspaceMode;
  readonly label: string;
  readonly title: string;
}

const WORKSPACE_TABS: readonly WorkspaceTabMeta[] = [
  { id: 'design', label: 'Design', title: 'Design canvas & layout' },
  { id: 'ecomotion', label: 'EcoMotion', title: 'Keyframes & motion studio' },
  { id: 'ecoflow', label: 'EcoFlow', title: 'Interactive logic & flows' },
  { id: 'code', label: 'EcoCode', title: 'Generated code & live preview' },
];

function WorkspaceDesignIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.25 11.75C3.25 7.2 6.8 3.65 11.35 3.65"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path
        d="M3.25 3.65h5.2"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        opacity="0.45"
      />
      <circle cx="3.25" cy="3.65" r="1.35" fill="currentColor" opacity="0.85" />
      <rect
        x="1.9"
        y="10.4"
        width="2.7"
        height="2.7"
        rx="0.8"
        fill="currentColor"
        fillOpacity="0.18"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <rect
        x="10.8"
        y="2.3"
        width="2.7"
        height="2.7"
        rx="0.8"
        fill="currentColor"
        fillOpacity="0.18"
        stroke="currentColor"
        strokeWidth="1.35"
      />
    </svg>
  );
}

function WorkspaceMotionIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8.55 2.55 13.45 7.45a.78.78 0 0 1 0 1.1l-4.9 4.9a.78.78 0 0 1-1.1 0l-4.9-4.9a.78.78 0 0 1 0-1.1l4.9-4.9a.78.78 0 0 1 1.1 0Z"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
      <path
        d="M8.5 5.45 10.55 7.5a.7.7 0 0 1 0 1L8.5 10.55a.7.7 0 0 1-1 0L5.45 8.5a.7.7 0 0 1 0-1L7.5 5.45a.7.7 0 0 1 1 0Z"
        fill="currentColor"
        opacity="0.9"
      />
    </svg>
  );
}

function WorkspaceFlowIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="1.6"
        y="2.3"
        width="4.4"
        height="4.4"
        rx="1.25"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      <rect
        x="10"
        y="9.3"
        width="4.4"
        height="4.4"
        rx="1.25"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      <path
        d="M6 4.5C8.5 4.5 7.5 11.5 10 11.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        opacity="0.9"
      />
      <circle cx="12.2" cy="11.5" r="0.9" fill="currentColor" />
    </svg>
  );
}

function WorkspaceCodeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M5.4 4.45 2.05 8l3.35 3.55M10.6 4.45 13.95 8l-3.35 3.55"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M9.15 3.15 6.85 12.85"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        opacity="0.65"
      />
    </svg>
  );
}

function WorkspaceTabIcon({ mode }: { readonly mode: WorkspaceMode }) {
  switch (mode) {
    case 'design':
      return <WorkspaceDesignIcon />;
    case 'ecomotion':
      return <WorkspaceMotionIcon />;
    case 'ecoflow':
      return <WorkspaceFlowIcon />;
    case 'code':
      return <WorkspaceCodeIcon />;
  }
}

/**
 * v66.0-P3: 3-zone balanced studio header — MenuBar on the left, smooth
 * sliding [ Design | EcoMotion | EcoFlow | EcoCode ] workspace switcher in the
 * center, and Undo/Redo + Present CTA on the right.
 */
export function TopBar({
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  onUndo,
  onRedo,
  fileCommands,
  fileContext,
  isDirty,
  menuSections,
  menuCommands,
  onPresent,
  onPresentSelected,
  presentTargetName = null,
  presentTargetSource,
  selectedArtboardName = null,
  presentDisabled = false,
  workspaceMode = 'design',
  onWorkspaceModeChange,
}: TopBarProps) {
  const { m } = useModesI18n();
  const [presentMenuOpen, setPresentMenuOpen] = useState(false);
  const presentSplitRef = useRef<HTMLDivElement | null>(null);
  const tabsTrackRef = useRef<HTMLDivElement | null>(null);
  const tabButtonRefs = useRef<Partial<Record<WorkspaceMode, HTMLButtonElement | null>>>({});
  const [thumbState, setThumbState] = useState<{
    readonly x: number;
    readonly width: number;
    readonly ready: boolean;
    readonly animated: boolean;
  }>({ x: 3, width: 0, ready: false, animated: false });

  const measureActiveThumb = useCallback(
    (animate: boolean) => {
      const activeBtn = tabButtonRefs.current[workspaceMode];
      if (activeBtn === null || activeBtn === undefined) return;
      const x = activeBtn.offsetLeft;
      const width = activeBtn.offsetWidth;
      if (width <= 0) return;
      setThumbState((prev) => {
        if (prev.ready && prev.x === x && prev.width === width) return prev;
        return {
          x,
          width,
          ready: true,
          animated: prev.ready && animate,
        };
      });
    },
    [workspaceMode],
  );

  useLayoutEffect(() => {
    if (onWorkspaceModeChange === undefined) return;
    measureActiveThumb(true);
  }, [measureActiveThumb, onWorkspaceModeChange]);

  useEffect(() => {
    if (onWorkspaceModeChange === undefined) return;
    const track = tabsTrackRef.current;
    if (track === null) return;
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      measureActiveThumb(false);
    });
    observer.observe(track);
    return () => observer.disconnect();
  }, [measureActiveThumb, onWorkspaceModeChange]);

  const handleTabsKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (onWorkspaceModeChange === undefined) return;
    const idx = WORKSPACE_TABS.findIndex((tab) => tab.id === workspaceMode);
    if (idx === -1) return;
    let nextIdx = -1;
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % WORKSPACE_TABS.length;
    else if (event.key === 'ArrowLeft')
      nextIdx = (idx - 1 + WORKSPACE_TABS.length) % WORKSPACE_TABS.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = WORKSPACE_TABS.length - 1;
    if (nextIdx === -1) return;
    event.preventDefault();
    const nextTab = WORKSPACE_TABS[nextIdx];
    if (nextTab === undefined) return;
    onWorkspaceModeChange(nextTab.id);
    tabButtonRefs.current[nextTab.id]?.focus();
  };

  useEffect(() => {
    if (!presentMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        presentSplitRef.current !== null &&
        !presentSplitRef.current.contains(event.target as Node)
      ) {
        setPresentMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPresentMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [presentMenuOpen]);

  const sourceBadge = presentSourceBadge(presentTargetSource);
  const presentTooltip =
    presentTargetName !== null
      ? `Present Project · ${presentTargetName}${sourceBadge !== null ? ` (${sourceBadge})` : ''} (Ctrl+Alt+Enter)`
      : 'Present prototype (Ctrl+Alt+Enter)';

  const thumbStyle = {
    '--ws-thumb-x': `${thumbState.x}px`,
    '--ws-thumb-w': `${thumbState.width}px`,
  } as CSSProperties;

  return (
    <header className="topbar">
      <div className="topbar-left">
        <MenuBar
          fileCommands={fileCommands}
          fileContext={fileContext}
          isDirty={isDirty}
          commands={menuCommands}
          sections={menuSections}
        />
      </div>

      <div className="topbar-center">
        {onWorkspaceModeChange !== undefined ? (
          <div
            ref={tabsTrackRef}
            className="topbar-workspace-tabs"
            role="group"
            aria-label="Workspace mode"
            data-testid="workspace-mode-tabs"
            data-active-mode={workspaceMode}
            data-thumb-ready={thumbState.ready ? 'true' : 'false'}
            onKeyDown={handleTabsKeyDown}
          >
            <span
              aria-hidden="true"
              className={`topbar-workspace-thumb${thumbState.ready ? ' is-visible' : ''}${thumbState.animated ? ' is-animated' : ''}`}
              style={thumbStyle}
            />
            {WORKSPACE_TABS.map((tab) => {
              const isActive = workspaceMode === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabButtonRefs.current[tab.id] = el;
                  }}
                  type="button"
                  aria-pressed={isActive}
                  title={
                    tab.id === 'design'
                      ? m.modeDesignTitle
                      : tab.id === 'ecomotion'
                        ? m.modeEcoMotionTitle
                        : tab.id === 'ecoflow'
                          ? m.modeEcoFlowTitle
                          : m.modeEcoCodeTitle
                  }
                  className={`topbar-workspace-tab${isActive ? ' is-active' : ''}`}
                  data-testid={`workspace-tab-${tab.id}`}
                  onClick={() => onWorkspaceModeChange(tab.id)}
                >
                  <span className="topbar-workspace-tab-icon">
                    <WorkspaceTabIcon mode={tab.id} />
                  </span>
                  <span className="topbar-workspace-tab-label">{tab.label}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className="toolbar">
        <div className="topbar-history" role="group" aria-label="History">
          <button
            type="button"
            className="tool"
            onClick={onUndo}
            disabled={!canUndo}
            aria-label={undoLabel === null ? 'Undo' : `Undo ${undoLabel}`}
            title={undoLabel === null ? 'Nothing to undo' : `Undo ${undoLabel}`}
          >
            <UndoIcon size={15} />
          </button>
          <button
            type="button"
            className="tool"
            onClick={onRedo}
            disabled={!canRedo}
            aria-label={redoLabel === null ? 'Redo' : `Redo ${redoLabel}`}
            title={redoLabel === null ? 'Nothing to redo' : `Redo ${redoLabel}`}
          >
            <RedoIcon size={15} />
          </button>
        </div>
        {onPresent !== undefined ? (
          <>
            <span className="topbar-divider" aria-hidden="true" />
            <div className="topbar-present-split" ref={presentSplitRef}>
              <button
                type="button"
                className={`topbar-present-btn${onPresentSelected !== undefined ? ' has-caret' : ''}`}
                data-testid="topbar-present-btn"
                onClick={() => {
                  setPresentMenuOpen(false);
                  onPresent();
                }}
                disabled={presentDisabled}
                aria-label="Present prototype"
                title={presentTooltip}
              >
                <PlayIcon size={11} />
                <span>Present</span>
              </button>
              {onPresentSelected !== undefined ? (
                <button
                  type="button"
                  className={`topbar-present-caret${presentMenuOpen ? ' is-open' : ''}`}
                  data-testid="topbar-present-menu-btn"
                  disabled={presentDisabled}
                  aria-label="Present options"
                  aria-haspopup="menu"
                  aria-expanded={presentMenuOpen}
                  title="Choose Present start screen"
                  onClick={() => setPresentMenuOpen((prev) => !prev)}
                >
                  <ChevronDownIcon size={9} />
                </button>
              ) : null}
              {presentMenuOpen && onPresentSelected !== undefined ? (
                <div
                  className="topbar-present-menu"
                  role="menu"
                  aria-label="Present options"
                  data-testid="topbar-present-menu"
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="topbar-present-menu-item"
                    data-testid="present-menu-project"
                    onClick={() => {
                      setPresentMenuOpen(false);
                      onPresent();
                    }}
                  >
                    <span className="topbar-present-menu-main">
                      <span className="topbar-present-menu-label">Present Project</span>
                      {presentTargetName !== null ? (
                        <span className="topbar-present-menu-sub">{presentTargetName}</span>
                      ) : null}
                    </span>
                    {sourceBadge !== null ? (
                      <span className="topbar-present-menu-badge">{sourceBadge}</span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="topbar-present-menu-item"
                    data-testid="present-menu-selected"
                    disabled={selectedArtboardName === null}
                    onClick={() => {
                      setPresentMenuOpen(false);
                      onPresentSelected();
                    }}
                  >
                    <span className="topbar-present-menu-main">
                      <span className="topbar-present-menu-label">Preview Selected Artboard</span>
                      <span className="topbar-present-menu-sub">
                        {selectedArtboardName ?? 'Select an artboard first'}
                      </span>
                    </span>
                  </button>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </div>
    </header>
  );
}

