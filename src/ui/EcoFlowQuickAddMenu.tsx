import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useModesI18n } from './i18n-modes';
import type {
  DesignDocument,
  EcoFlowCategory,
  EcoFlowNodeKind,
  EcoFlowPortType,
  MotionAsset,
  NodeId,
} from '../engine';
import {
  areEcoFlowPortTypesCompatible,
  ECOFLOW_NODE_REGISTRY,
  extractNodeAccentColor,
  listAnimatedSceneItems,
  resolveMotionAsset,
} from '../engine';

export interface EcoFlowWireFilter {
  /** Direction of the port the user dragged FROM. We look for opposite-direction compatible ports. */
  readonly fromDirection: 'in' | 'out';
  readonly portType: EcoFlowPortType;
}

export type EcoFlowQuickAddSelection =
  | {
      readonly kind: 'artboard';
      readonly artboardId: NodeId;
      readonly label: string;
    }
  | {
      readonly kind: 'ecomotion-card';
      readonly assetId?: string | undefined;
      readonly sourceNodeId: NodeId;
      readonly clipId: string;
      readonly label: string;
    }
  | {
      readonly kind: Exclude<EcoFlowNodeKind, 'ecomotion-card' | 'artboard'>;
    };

export interface EcoFlowQuickAddMenuProps {
  readonly doc: DesignDocument;
  readonly position: { readonly x: number; readonly y: number };
  readonly wireFilter?: EcoFlowWireFilter | null | undefined;
  readonly onSelect: (selection: EcoFlowQuickAddSelection) => void;
  readonly onClose: () => void;
}

interface MenuEntry {
  readonly id: string;
  readonly groupId: string;
  readonly title: string;
  readonly meta: string;
  readonly accentColor?: string | undefined;
  readonly category: EcoFlowCategory;
  readonly missing?: boolean | undefined;
  readonly selection: EcoFlowQuickAddSelection;
}

const CATEGORY_ORDER: readonly {
  readonly id: EcoFlowCategory;
  readonly label: string;
  readonly kinds: readonly Exclude<EcoFlowNodeKind, 'ecomotion-card' | 'artboard'>[];
}[] = [
  { id: 'events', label: 'Events', kinds: ['layer-event', 'text-input', 'page-load'] },
  {
    id: 'appearance',
    label: 'Transform & Style',
    kinds: ['set-transform', 'set-style', 'set-visibility', 'set-text'],
  },
  {
    id: 'logic',
    label: 'Logic, Math & Time',
    kinds: [
      'string-ops',
      'http-fetch',
      'json-parse',
      'list-ops',
      'counter',
      'math',
      'random',
      'multi-switch',
      'sequence',
      'interval',
      'condition',
      'state-switch',
      'variable',
      'delay',
    ],
  },
  { id: 'navigation', label: 'Navigation', kinds: ['navigate', 'overlay'] },
  { id: 'preview', label: 'Output', kinds: ['live-preview'] },
];

const TRIGGER_LABELS: Record<string, string> = {
  click: 'Click',
  hover: 'Hover',
  press: 'Press',
  auto: 'Auto',
};

const PORT_TYPE_LABEL: Record<EcoFlowPortType, string> = {
  signal: 'Signal',
  boolean: 'Boolean',
  number: 'Number',
  color: 'Color',
  string: 'Text',
};

function kindMatchesWireFilter(
  kind: EcoFlowNodeKind,
  wireFilter: EcoFlowWireFilter | null | undefined,
): boolean {
  if (wireFilter === null || wireFilter === undefined) return true;
  const def = ECOFLOW_NODE_REGISTRY[kind];
  if (wireFilter.fromDirection === 'out') {
    return def.inputs.some((p) => areEcoFlowPortTypesCompatible(wireFilter.portType, p.type));
  }
  return def.outputs.some((p) => areEcoFlowPortTypesCompatible(p.type, wireFilter.portType));
}

/**
 * Floating cursor-anchored categorized Quick-Add menu for EcoFlow.
 * Opened via Right-Click on canvas, Shift+A, + Add button, or Drop-to-Add wire release.
 */
export function EcoFlowQuickAddMenu({
  doc,
  position,
  wireFilter = null,
  onSelect,
  onClose,
}: EcoFlowQuickAddMenuProps) {
  const { m, dir } = useModesI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [clamped, setClamped] = useState(position);
  const [expandedGroups, setExpandedGroups] = useState<Readonly<Record<string, boolean>>>(() => ({
    'scene-artboards': true,
    'ecomotion-assets': true,
    'ecomotion-scene': true,
    events: false,
    appearance: false,
    logic: false,
    navigation: false,
    preview: false,
  }));

  const isForceExpanded = query.trim().length > 0 || wireFilter !== null;
  const toggleGroup = (groupId: string) => {
    setExpandedGroups((prev) => ({ ...prev, [groupId]: !(prev[groupId] === true) }));
  };

  const sceneArtboards = useMemo(() => {
    const root = doc.nodes[doc.rootId];
    if (root === undefined) return [];
    const list: {
      readonly id: NodeId;
      readonly name: string;
      readonly width: number;
      readonly height: number;
      readonly accentColor?: string | undefined;
    }[] = [];
    for (const childId of root.children) {
      const child = doc.nodes[childId];
      if (child !== undefined && child.type === 'frame') {
        list.push({
          id: child.id,
          name: child.name,
          width: Math.round(child.size.width),
          height: Math.round(child.size.height),
          accentColor: extractNodeAccentColor(child),
        });
      }
    }
    return list;
  }, [doc.nodes, doc.rootId]);

  const savedAssets = useMemo(() => {
    const raw: readonly MotionAsset[] = doc.motionAssets ?? [];
    return raw.map((asset) => resolveMotionAsset(doc, asset));
  }, [doc]);

  const unsavedSceneItems = useMemo(() => {
    const savedKeys = new Set(
      (doc.motionAssets ?? []).map((a) => `${a.sourceNodeId}::${a.clipId}`),
    );
    return listAnimatedSceneItems(doc).filter(
      (item) => !savedKeys.has(`${item.sourceNodeId}::${item.clipId}`),
    );
  }, [doc]);

  const { groups, flatEntries } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchesQuery = (text: string): boolean => q.length === 0 || text.toLowerCase().includes(q);

    const resultGroups: {
      readonly id: string;
      readonly label: string;
      readonly emptyHint?: string | undefined;
      readonly entries: readonly MenuEntry[];
    }[] = [];

    // 1. Scene Artboards (direct 1-click Screen cards!)
    if (kindMatchesWireFilter('artboard', wireFilter) && sceneArtboards.length > 0) {
      const abEntries: MenuEntry[] = [];
      for (const ab of sceneArtboards) {
        const meta = `${ab.width}×${ab.height}`;
        if (!matchesQuery(`${ab.name} artboard screen page scene ${meta}`)) continue;
        abEntries.push({
          id: `artboard-${ab.id}`,
          groupId: 'scene-artboards',
          title: ab.name,
          meta,
          accentColor: ab.accentColor,
          category: 'scene',
          selection: {
            kind: 'artboard',
            artboardId: ab.id,
            label: ab.name,
          },
        });
      }
      if (abEntries.length > 0) {
        resultGroups.push({
          id: 'scene-artboards',
          label: 'Scene Artboards',
          entries: abEntries,
        });
      }
    }

    // 2. EcoMotion Assets (saved library)
    if (kindMatchesWireFilter('ecomotion-card', wireFilter)) {
      const assetEntries: MenuEntry[] = [];
      for (const resolved of savedAssets) {
        const a = resolved.asset;
        const meta = resolved.missing
          ? 'Missing'
          : `${TRIGGER_LABELS[a.trigger] ?? a.trigger} · ${a.durationMs}ms`;
        if (!matchesQuery(`${a.name} ${meta} ecomotion asset`)) continue;
        assetEntries.push({
          id: `asset-${a.id}`,
          groupId: 'ecomotion-assets',
          title: a.name,
          meta,
          accentColor: a.accentColor,
          category: 'ecomotion',
          missing: resolved.missing,
          selection: {
            kind: 'ecomotion-card',
            assetId: a.id,
            sourceNodeId: a.sourceNodeId,
            clipId: a.clipId,
            label: a.name,
          },
        });
      }
      if (assetEntries.length > 0 || q.length === 0) {
        resultGroups.push({
          id: 'ecomotion-assets',
          label: 'EcoMotion Assets',
          emptyHint:
            assetEntries.length === 0 && unsavedSceneItems.length === 0
              ? 'Right-click any animation in EcoMotion → Add to Motion Assets'
              : assetEntries.length === 0
                ? 'Save animations in EcoMotion via right-click → Add to Motion Assets'
                : undefined,
          entries: assetEntries,
        });
      }

      const unsavedEntries: MenuEntry[] = [];
      for (const item of unsavedSceneItems) {
        const title =
          item.clipName && item.clipName !== 'Motion 1'
            ? `${item.nodeName} · ${item.clipName}`
            : item.nodeName;
        const meta = `${TRIGGER_LABELS[item.trigger] ?? item.trigger} · ${item.durationMs}ms`;
        if (!matchesQuery(`${title} ${meta} scene animation`)) continue;
        unsavedEntries.push({
          id: `scene-${item.sourceNodeId}-${item.clipId}`,
          groupId: 'ecomotion-scene',
          title,
          meta,
          accentColor: item.accentColor,
          category: 'ecomotion',
          selection: {
            kind: 'ecomotion-card',
            sourceNodeId: item.sourceNodeId,
            clipId: item.clipId,
            label: title,
          },
        });
      }
      if (unsavedEntries.length > 0) {
        resultGroups.push({
          id: 'ecomotion-scene',
          label: 'In Scene (Unsaved)',
          entries: unsavedEntries,
        });
      }
    }

    // 3. Categorized EcoFlow Nodes
    for (const cat of CATEGORY_ORDER) {
      const catEntries: MenuEntry[] = [];
      for (const kind of cat.kinds) {
        if (!kindMatchesWireFilter(kind, wireFilter)) continue;
        const def = ECOFLOW_NODE_REGISTRY[kind];
        if (!matchesQuery(`${def.title} ${def.subtitle} ${cat.label} ${kind}`)) continue;
        catEntries.push({
          id: `kind-${kind}`,
          groupId: cat.id,
          title: def.title,
          meta: def.subtitle,
          category: def.category,
          selection: { kind },
        });
      }
      if (catEntries.length > 0) {
        const localizedLabel =
          cat.id === 'events'
            ? m.efCatEvents
            : cat.id === 'appearance'
              ? m.efCatAppearance
              : cat.id === 'logic'
                ? m.efCatLogic
                : cat.id === 'navigation'
                  ? m.efCatNavigation
                  : cat.id === 'preview'
                    ? m.efCatPreview
                    : cat.label;
        resultGroups.push({
          id: cat.id,
          label: localizedLabel,
          entries: catEntries,
        });
      }
    }

    const flat: MenuEntry[] = [];
    for (const g of resultGroups) {
      const isOpen = isForceExpanded || expandedGroups[g.id] === true;
      if (!isOpen) continue;
      for (const e of g.entries) flat.push(e);
    }
    return { groups: resultGroups, flatEntries: flat };
  }, [
    expandedGroups,
    isForceExpanded,
    m.efCatAppearance,
    m.efCatEvents,
    m.efCatLogic,
    m.efCatNavigation,
    m.efCatPreview,
    query,
    savedAssets,
    sceneArtboards,
    unsavedSceneItems,
    wireFilter,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, wireFilter]);

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (el === null) return;
    const rect = el.getBoundingClientRect();
    const margin = 10;
    const maxX = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxY = Math.max(margin, window.innerHeight - rect.height - margin);
    setClamped({
      x: Math.max(margin, Math.min(position.x, maxX)),
      y: Math.max(margin, Math.min(position.y, maxY)),
    });
  }, [position, groups.length, expandedGroups]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const el = containerRef.current;
      if (el !== null && event.target instanceof Node && el.contains(event.target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (flatEntries.length > 0) {
        setActiveIndex((i) => (i + 1) % flatEntries.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (flatEntries.length > 0) {
        setActiveIndex((i) => (i - 1 + flatEntries.length) % flatEntries.length);
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = flatEntries[activeIndex];
      if (target !== undefined) {
        onSelect(target.selection);
        onClose();
      }
    }
  };

  let runningIdx = 0;

  const menu = (
    <div
      ref={containerRef}
      className="ef-quick-add"
      dir={dir}
      role="menu"
      aria-label={m.efAddNode}
      data-testid="ecoflow-quick-add"
      style={{ left: clamped.x, top: clamped.y }}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="ef-quick-add-head">
        <input
          ref={searchRef}
          type="text"
          className="ef-quick-add-search"
          aria-label={m.efSearchPlaceholder}
          placeholder={
            wireFilter !== null
              ? `${m.efConnectPlaceholder} ${PORT_TYPE_LABEL[wireFilter.portType]}…`
              : m.efSearchPlaceholder
          }
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        {wireFilter !== null ? (
          <div className="ef-quick-add-filter-hint">
            {m.efCompatibleWith} {PORT_TYPE_LABEL[wireFilter.portType]}{' '}
            {wireFilter.fromDirection === 'out' ? m.efOutput : m.efInput}
          </div>
        ) : null}
      </div>

      <div className="ef-quick-add-list">
        {groups.map((group) => {
          const isOpen = isForceExpanded || expandedGroups[group.id] === true;
          return (
            <div key={group.id} className={`ef-quick-add-group${isOpen ? ' is-open' : ''}`}>
              <button
                type="button"
                className="ef-quick-add-group-toggle"
                aria-expanded={isOpen}
                data-testid={`ef-group-${group.id}`}
                onClick={() => toggleGroup(group.id)}
              >
                <span className={`ef-quick-add-chevron${isOpen ? ' is-open' : ''}`} aria-hidden="true">
                  <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
                    <path
                      d="M4.2 2.8L7.8 6L4.2 9.2"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
                <span className="ef-quick-add-group-title">{group.label}</span>
                <span className="ef-quick-add-group-count">{group.entries.length}</span>
              </button>
              {isOpen ? (
                <div className="ef-quick-add-group-body">
                  {group.entries.length === 0 && group.emptyHint !== undefined ? (
                    <div className="ef-quick-add-empty-hint">{group.emptyHint}</div>
                  ) : null}
                  {group.entries.map((entry) => {
                    const idx = runningIdx++;
                    const isActive = idx === activeIndex;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        role="menuitem"
                        className={`ef-quick-add-item${isActive ? ' is-active' : ''}${
                          entry.missing ? ' is-missing' : ''
                        }`}
                        data-testid={`ef-add-${entry.id}`}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => {
                          onSelect(entry.selection);
                          onClose();
                        }}
                      >
                        <span
                          className={`ef-cat-dot is-${entry.category}`}
                          style={
                            entry.accentColor !== undefined
                              ? { background: entry.accentColor }
                              : undefined
                          }
                          aria-hidden="true"
                        />
                        <span className="ef-quick-add-item-title">{entry.title}</span>
                        <span className="ef-quick-add-item-meta">{entry.meta}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        })}
        {groups.length === 0 ? (
          <div className="ef-quick-add-empty-hint">{m.efNoMatchingNodes}</div>
        ) : null}
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body !== null) {
    return createPortal(menu, document.body);
  }
  return menu;
}
