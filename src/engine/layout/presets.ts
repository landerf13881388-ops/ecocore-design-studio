import type { DocumentStore } from '../document/store';
import type { Vec2 } from '../math/vec2';
import type { NodeId } from '../scene/ids';
import { createFrame } from '../scene/factory';
import { isAutoLayoutFrame, type FrameNode } from '../scene/node';

export type AutoLayoutPresetId =
  | '1-col'
  | '2-col'
  | '3-col'
  | 'sidebar'
  | 'grid-3'
  | 'boxed-section';

export interface AutoLayoutPresetSpec {
  readonly id: AutoLayoutPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  /** Column width ratios for miniature visual thumbnail in the Inspector. */
  readonly previewCols: readonly number[];
  readonly previewRows?: number;
  readonly boxed?: boolean;
}

export const AUTO_LAYOUT_PRESETS: readonly AutoLayoutPresetSpec[] = [
  {
    id: '1-col',
    label: '1-Column Stack',
    shortLabel: '1 Col',
    description: 'Vertical Auto Layout stack with Fill width',
    previewCols: [1],
  },
  {
    id: '2-col',
    label: '2-Col 50 / 50',
    shortLabel: '50 / 50',
    description: 'Two 50% responsive columns side by side',
    previewCols: [1, 1],
  },
  {
    id: '3-col',
    label: '3-Col Equal',
    shortLabel: '3 Col',
    description: 'Three equal Fill columns in a horizontal row',
    previewCols: [1, 1, 1],
  },
  {
    id: 'sidebar',
    label: 'Sidebar 1/3 + 2/3',
    shortLabel: '33 / 67',
    description: '33% sidebar paired with a 67% main content column',
    previewCols: [1, 2],
  },
  {
    id: 'grid-3',
    label: '3-Col Bento Grid',
    shortLabel: 'Grid 3×',
    description: '2D CSS Grid container (3 columns) with Bento span support',
    previewCols: [1, 1, 1],
    previewRows: 2,
  },
  {
    id: 'boxed-section',
    label: 'Boxed Section (1200px)',
    shortLabel: 'Boxed 1200',
    description: 'Full-width section with centered max-width 1200px inner container',
    previewCols: [1],
    boxed: true,
  },
] as const;

export interface InsertAutoLayoutPresetOptions {
  /** Target parent frame or root id. If omitted, inserts into the document root. */
  readonly parentId?: NodeId | null;
  /** Placement position when inserting into a non-Auto-Layout parent. */
  readonly position?: Vec2;
  /** Preferred width when parent is not an Auto Layout container. */
  readonly width?: number;
}

const SURFACE_CONTAINER_FILL = { type: 'solid' as const, color: '#1A1C24', opacity: 1 };
const SURFACE_CARD_FILL = { type: 'solid' as const, color: '#242733', opacity: 1 };
const SURFACE_BORDER = { color: '#34394A', width: 1, align: 'inside' as const };
const SURFACE_SECTION_FILL = { type: 'solid' as const, color: '#14161D', opacity: 1 };

/**
 * Inserts an Elementor-style Auto Layout Structure Preset into `store` in a single
 * undoable transaction and returns the created root container's `NodeId`.
 */
export function insertAutoLayoutPreset(
  store: DocumentStore,
  presetId: AutoLayoutPresetId,
  options: InsertAutoLayoutPresetOptions = {},
): NodeId {
  const parentId = options.parentId ?? store.rootId;
  const parentNode = store.getNode(parentId);
  const inAutoParent = parentNode !== undefined && isAutoLayoutFrame(parentNode);
  const fallbackWidth =
    options.width ??
    (parentNode !== undefined && parentNode.type === 'frame'
      ? Math.max(320, Math.min(1200, parentNode.size.width - 48))
      : presetId === 'boxed-section'
        ? 1440
        : 960);
  const pos: Vec2 = options.position ?? { x: 40, y: 40 };

  const spec = AUTO_LAYOUT_PRESETS.find((p) => p.id === presetId);
  const txLabel = `Add ${spec?.label ?? 'Structure'}`;

  return store.transact(txLabel, () => {
    const makeColumn = (
      name: string,
      overrides: Partial<FrameNode> = {},
    ): FrameNode =>
      createFrame({
        name,
        size: { width: 240, height: 180 },
        fills: [SURFACE_CARD_FILL],
        strokes: [SURFACE_BORDER],
        cornerRadius: 12,
        clipsContent: true,
        layoutMode: 'vertical',
        primaryAxisAlignItems: 'start',
        counterAxisAlignItems: 'start',
        itemSpacing: 12,
        padding: [20, 20, 20, 20],
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'fixed',
        ...overrides,
      });

    if (presetId === '1-col') {
      const container = store.add(
        createFrame({
          name: '1-Col Stack',
          position: pos,
          size: { width: fallbackWidth, height: 220 },
          fills: [SURFACE_CONTAINER_FILL],
          strokes: [SURFACE_BORDER],
          cornerRadius: 14,
          clipsContent: true,
          layoutMode: 'vertical',
          primaryAxisAlignItems: 'start',
          counterAxisAlignItems: 'stretch',
          itemSpacing: 16,
          padding: [24, 24, 24, 24],
          layoutSizingHorizontal: inAutoParent ? 'fill' : 'fixed',
          layoutSizingVertical: 'hug',
        }),
        parentId,
        undefined,
        txLabel,
      );
      store.add(makeColumn('Content Block', { size: { width: 240, height: 140 } }), container.id, undefined, txLabel);
      return container.id;
    }

    if (presetId === '2-col') {
      const container = store.add(
        createFrame({
          name: '2-Col Row (50/50)',
          position: pos,
          size: { width: fallbackWidth, height: 228 },
          fills: [SURFACE_CONTAINER_FILL],
          strokes: [SURFACE_BORDER],
          cornerRadius: 14,
          clipsContent: true,
          layoutMode: 'horizontal',
          primaryAxisAlignItems: 'start',
          counterAxisAlignItems: 'stretch',
          itemSpacing: 20,
          padding: [24, 24, 24, 24],
          layoutSizingHorizontal: inAutoParent ? 'fill' : 'fixed',
          layoutSizingVertical: 'hug',
        }),
        parentId,
        undefined,
        txLabel,
      );
      store.add(
        makeColumn('Column 1 (50%)', {
          layoutSizingHorizontal: 'percent',
          layoutWidthPercent: 50,
        }),
        container.id,
        undefined,
        txLabel,
      );
      store.add(
        makeColumn('Column 2 (50%)', {
          layoutSizingHorizontal: 'percent',
          layoutWidthPercent: 50,
        }),
        container.id,
        undefined,
        txLabel,
      );
      return container.id;
    }

    if (presetId === '3-col') {
      const container = store.add(
        createFrame({
          name: '3-Col Row',
          position: pos,
          size: { width: fallbackWidth, height: 228 },
          fills: [SURFACE_CONTAINER_FILL],
          strokes: [SURFACE_BORDER],
          cornerRadius: 14,
          clipsContent: true,
          layoutMode: 'horizontal',
          primaryAxisAlignItems: 'start',
          counterAxisAlignItems: 'stretch',
          itemSpacing: 20,
          padding: [24, 24, 24, 24],
          layoutSizingHorizontal: inAutoParent ? 'fill' : 'fixed',
          layoutSizingVertical: 'hug',
        }),
        parentId,
        undefined,
        txLabel,
      );
      for (let i = 1; i <= 3; i += 1) {
        store.add(makeColumn(`Column ${i}`), container.id, undefined, txLabel);
      }
      return container.id;
    }

    if (presetId === 'sidebar') {
      const container = store.add(
        createFrame({
          name: 'Sidebar + Main (33/67)',
          position: pos,
          size: { width: fallbackWidth, height: 260 },
          fills: [SURFACE_CONTAINER_FILL],
          strokes: [SURFACE_BORDER],
          cornerRadius: 14,
          clipsContent: true,
          layoutMode: 'horizontal',
          primaryAxisAlignItems: 'start',
          counterAxisAlignItems: 'stretch',
          itemSpacing: 24,
          padding: [24, 24, 24, 24],
          layoutSizingHorizontal: inAutoParent ? 'fill' : 'fixed',
          layoutSizingVertical: 'hug',
        }),
        parentId,
        undefined,
        txLabel,
      );
      store.add(
        makeColumn('Sidebar (33%)', {
          size: { width: 240, height: 220 },
          layoutSizingHorizontal: 'percent',
          layoutWidthPercent: 33,
        }),
        container.id,
        undefined,
        txLabel,
      );
      store.add(
        makeColumn('Main Content (67%)', {
          size: { width: 480, height: 220 },
          layoutSizingHorizontal: 'percent',
          layoutWidthPercent: 67,
        }),
        container.id,
        undefined,
        txLabel,
      );
      return container.id;
    }

    if (presetId === 'grid-3') {
      const container = store.add(
        createFrame({
          name: '3-Col Grid',
          position: pos,
          size: { width: fallbackWidth, height: 420 },
          fills: [SURFACE_CONTAINER_FILL],
          strokes: [SURFACE_BORDER],
          cornerRadius: 14,
          clipsContent: true,
          layoutMode: 'grid',
          gridColumns: 3,
          primaryAxisAlignItems: 'start',
          counterAxisAlignItems: 'stretch',
          itemSpacing: 20,
          counterAxisSpacing: 20,
          padding: [24, 24, 24, 24],
          layoutSizingHorizontal: inAutoParent ? 'fill' : 'fixed',
          layoutSizingVertical: 'hug',
        }),
        parentId,
        undefined,
        txLabel,
      );
      for (let i = 1; i <= 6; i += 1) {
        store.add(
          makeColumn(`Grid Card ${i}`, {
            size: { width: 220, height: 150 },
            gridColumnSpan: 1,
            gridRowSpan: 1,
          }),
          container.id,
          undefined,
          txLabel,
        );
      }
      return container.id;
    }

    // 'boxed-section'
    const section = store.add(
      createFrame({
        name: 'Boxed Section',
        position: pos,
        size: { width: Math.max(fallbackWidth, 1280), height: 340 },
        fills: [SURFACE_SECTION_FILL],
        strokes: [SURFACE_BORDER],
        cornerRadius: 0,
        clipsContent: true,
        layoutMode: 'vertical',
        primaryAxisAlignItems: 'start',
        counterAxisAlignItems: 'center',
        itemSpacing: 24,
        padding: [56, 24, 56, 24],
        layoutSizingHorizontal: inAutoParent ? 'fill' : 'fixed',
        layoutSizingVertical: 'hug',
      }),
      parentId,
      undefined,
      txLabel,
    );
    const boxedInner = store.add(
      createFrame({
        name: 'Boxed Container (1200px)',
        size: { width: 1200, height: 220 },
        fills: [SURFACE_CONTAINER_FILL],
        strokes: [SURFACE_BORDER],
        cornerRadius: 14,
        clipsContent: true,
        layoutMode: 'horizontal',
        primaryAxisAlignItems: 'start',
        counterAxisAlignItems: 'stretch',
        itemSpacing: 24,
        padding: [24, 24, 24, 24],
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'hug',
        maxWidth: 1200,
      }),
      section.id,
      undefined,
      txLabel,
    );
    store.add(
      makeColumn('Left Column (50%)', {
        layoutSizingHorizontal: 'percent',
        layoutWidthPercent: 50,
      }),
      boxedInner.id,
      undefined,
      txLabel,
    );
    store.add(
      makeColumn('Right Column (50%)', {
        layoutSizingHorizontal: 'percent',
        layoutWidthPercent: 50,
      }),
      boxedInner.id,
      undefined,
      txLabel,
    );
    return section.id;
  });
}
