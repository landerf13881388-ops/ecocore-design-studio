import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AlignmentOperation,
  AutoLayoutPresetId,
  BackgroundBlurEffect,
  BooleanCommandId,
  ConstraintHorizontal,
  ConstraintVertical,
  DocumentStore,
  DropShadowEffect,
  FlipAxis,
  LayoutAlignContent,
  LayoutAlignSelf,
  LayoutCounterAlign,
  LayoutMode,
  LayoutPositioning,
  LayoutPrimaryAlign,
  LayoutSizing,
  LayerBlurEffect,
  NodeEffects,
  NodeId,
  NodePatch,
  SpacingAxis,
  Stroke,
  StructuralConflictPolicy,
  TextAutoSize,
  TextDecoration,
  TextDirection,
  TextFontStyle,
  TextNode,
  TextTransform,
  TextVerticalAlign,
  TextVerticalTrim,
  VariableBindingKey,
  VariableMap,
  VariablePrimitive,
  VariableType,
} from '../engine';
import {
  AUTO_LAYOUT_PRESETS,
  authoredCornerRadii,
  autoLayoutOverflowInfo,
  canPlanAlignment,
  createFrame,
  createRect,
  effectiveAlignContent,
  effectiveConstraints,
  effectiveCounterAlign,
  effectiveCounterSpacing,
  effectiveGridColumnSpan,
  effectiveGridColumns,
  effectiveGridRowSpan,
  effectiveHeightPercent,
  effectiveHorizontalSizing,
  effectiveItemSpacing,
  effectiveLayoutGrow,
  effectiveLayoutPositioning,
  effectivePadding,
  effectivePrimaryAlign,
  effectiveVerticalSizing,
  effectiveWidthPercent,
  insertAutoLayoutPreset,
  isAutoLayoutFrame,
  canPlanAlignmentSpacing,
  clampCornerRadius,
  clampStrokeWidth,
  collectRotateRoots,
  collectScaleLeaves,
  componentForRoot,
  currentAlignmentSpacing,
  DEFAULT_FILL,
  DEFAULT_STROKE,
  gradientFromSolid,
  hexForPicker,
  leavesBounds,
  lineBoxForStroke,
  LINE_CAPS,
  lineCapLabel,
  maxCornerRadius,
  MIN_RESIZE_SIZE,
  nodeFill,
  nodeFillPatch,
  normalizeHex,
  paintCss,
  paintSwatchCss,
  parentWorldMatrix,
  primaryStroke,
  projectedWorldMatrix,
  resolveColorBinding,
  resolveNumberBinding,
  shapeDef,
  solidFromPaint,
  sortedGradientStops,
  STROKE_ALIGNS,
  strokeAlignLabel,
  strokeCss,
  toInversePoint,
  computeAnchoredTextPosition,
  layoutText,
  withPrimaryStroke,
  worldCenter,
} from '../engine';
import type { FreshBox } from '../engine';
import type { GradientPaint, GradientStop, SolidPaint } from '../engine';
import { FillPaintControls } from './FillPaintControls';
import { GradientEditor } from './GradientEditor';
import {
  ColorSwatchPicker,
  HexField,
  MixedNumberField,
  NumberField,
  PaintRow,
  ScrubBatchContext,
  SpacingField,
  useScrubTransactions,
} from './fields';
import {
  AlignIcon,
  CornerRadiusIcon,
  EyeIcon,
  EyeOffIcon,
  LockIcon,
  OpacityIcon,
  PlusIcon,
  RotationIcon,
  StrokeAlignIcon,
  TextAlignIcon,
  TrashIcon,
  UnlockIcon,
  VerticalAlignIcon,
} from './icons';
import { EyedropperButton } from './eyedropper';
import { createTextMeasure, measureTextFontMetrics } from './textMeasure';
import { useDocumentForPanel } from './useDocument';
import { PanelCollapseIcon } from './EcoMotionIcons';
import { PrototypePanel } from './PrototypePanel';
import { FRAME_PRESET_GROUPS, type FramePreset } from './frame-presets';
import { useEditorI18n, type EditorCopy } from './i18n-editor';
import type { Tool } from './tool';

export type InspectorTab = 'design' | 'layout' | 'prototype';

interface InspectorProps {
  readonly store: DocumentStore;
  readonly selection: readonly NodeId[];
  readonly onSelect?: (ids: readonly NodeId[]) => void;
  readonly onDelete: (ids: readonly NodeId[]) => void;
  readonly onAlign: (operation: AlignmentOperation) => void;
  readonly onSetSpacing?: (axis: SpacingAxis, gap: number) => void;
  readonly onFlip?: (axis: FlipAxis) => void;
  readonly booleanEnabled?: boolean;
  readonly onBoolean?: (commandId: BooleanCommandId) => void;
  readonly onCreateInstance: (id: NodeId) => void;
  readonly onResetInstanceOverrides: (id: NodeId) => void;
  readonly onSyncInstanceStructure: (id: NodeId, policy: StructuralConflictPolicy) => void;
  /** v55: optional controlled tab state so CanvasStage can enable Prototype overlays. */
  readonly activeTab?: InspectorTab;
  readonly onActiveTabChange?: (tab: InspectorTab) => void;
  readonly selectedInteractionId?: string | null;
  readonly onSelectInteraction?: (id: string | null) => void;
  readonly onPlayFlow?: (flowId?: string) => void;
  readonly activeMotionNodeId?: NodeId | null;
  readonly activeMotionClipId?: string | null;
  readonly onEditMotion?: (nodeId: NodeId | null, clipId?: string) => void;
  readonly onSelectMotionClip?: (clipId: string) => void;
  /** v65.0: active canvas tool so Frame tool exposes Figma-style Frame presets. */
  readonly activeTool?: Tool;
  readonly onInsertFramePreset?: (preset: FramePreset) => void;
  /** EcoMotion Style tab mode: hides Prototype tab bar & Auto Layout sections. */
  readonly ecoMotionStyleMode?: boolean;
  /** v69.0: opens the EcoFlow node workspace from PrototypePanel. */
  readonly onOpenEcoFlow?: (() => void) | undefined;
  /** Optional collapse action rendered in the header tab strip (matches EcoMotion). */
  readonly onCollapse?: (() => void) | undefined;
}

const DEG = 180 / Math.PI;
/** Cap for the per-layer sugar list in the multi-selection panel (v45 perf). */
const MULTI_LIST_MAX_ROWS = 50;

/** Interactive Figma-style Constraints pin diagram (single & multi-selection). */
function ConstraintsPinBox({
  horizontal,
  vertical,
  onHorizontalChange,
  onVerticalChange,
}: {
  readonly horizontal: ConstraintHorizontal | null;
  readonly vertical: ConstraintVertical | null;
  readonly onHorizontalChange: (next: ConstraintHorizontal) => void;
  readonly onVerticalChange: (next: ConstraintVertical) => void;
}) {
  const pinLeft = horizontal === 'left' || horizontal === 'left-right';
  const pinRight = horizontal === 'right' || horizontal === 'left-right';
  const pinTop = vertical === 'top' || vertical === 'top-bottom';
  const pinBottom = vertical === 'bottom' || vertical === 'top-bottom';
  const isCenterH = horizontal === 'center';
  const isCenterV = vertical === 'center';
  const isScaleH = horizontal === 'scale';
  const isScaleV = vertical === 'scale';

  const toggleLeft = (): void => {
    if (horizontal === 'left-right') onHorizontalChange('right');
    else if (horizontal === 'right') onHorizontalChange('left-right');
    else if (horizontal === 'left') onHorizontalChange('center');
    else onHorizontalChange('left');
  };
  const toggleRight = (): void => {
    if (horizontal === 'left-right') onHorizontalChange('left');
    else if (horizontal === 'left') onHorizontalChange('left-right');
    else if (horizontal === 'right') onHorizontalChange('center');
    else onHorizontalChange('right');
  };
  const toggleTop = (): void => {
    if (vertical === 'top-bottom') onVerticalChange('bottom');
    else if (vertical === 'bottom') onVerticalChange('top-bottom');
    else if (vertical === 'top') onVerticalChange('center');
    else onVerticalChange('top');
  };
  const toggleBottom = (): void => {
    if (vertical === 'top-bottom') onVerticalChange('top');
    else if (vertical === 'top') onVerticalChange('top-bottom');
    else if (vertical === 'bottom') onVerticalChange('center');
    else onVerticalChange('bottom');
  };

  return (
    <div className="constraints-box" role="group" aria-label="Visual constraints diagram">
      <button
        type="button"
        className={`constraints-pin is-top${pinTop ? ' is-active' : ''}`}
        aria-label="Pin top"
        aria-pressed={pinTop}
        title="Pin top"
        onClick={toggleTop}
      />
      <button
        type="button"
        className={`constraints-pin is-bottom${pinBottom ? ' is-active' : ''}`}
        aria-label="Pin bottom"
        aria-pressed={pinBottom}
        title="Pin bottom"
        onClick={toggleBottom}
      />
      <button
        type="button"
        className={`constraints-pin is-left${pinLeft ? ' is-active' : ''}`}
        aria-label="Pin left"
        aria-pressed={pinLeft}
        title="Pin left"
        onClick={toggleLeft}
      />
      <button
        type="button"
        className={`constraints-pin is-right${pinRight ? ' is-active' : ''}`}
        aria-label="Pin right"
        aria-pressed={pinRight}
        title="Pin right"
        onClick={toggleRight}
      />
      <div
        className={`constraints-inner${isScaleH || isScaleV ? ' is-scale' : ''}`}
        aria-hidden="true"
      >
        <span className={`constraints-cross is-h${isCenterH ? ' is-active' : ''}`} />
        <span className={`constraints-cross is-v${isCenterV ? ' is-active' : ''}`} />
      </div>
    </div>
  );
}
const TEXT_FONT_FAMILIES = [
  { value: 'Inter, system-ui, sans-serif', label: 'Inter' },
  { value: 'system-ui, sans-serif', label: 'System UI' },
  { value: 'Arial, sans-serif', label: 'Arial' },
  { value: 'Georgia, serif', label: 'Georgia' },
  { value: 'Courier New, monospace', label: 'Courier New' },
] as const;
const TEXT_FONT_WEIGHTS = [
  { value: 300, label: 'Light' },
  { value: 400, label: 'Regular' },
  { value: 500, label: 'Medium' },
  { value: 600, label: 'Semibold' },
  { value: 700, label: 'Bold' },
  { value: 800, label: 'Extra bold' },
] as const;

type TextStylePatch = Partial<
  Pick<
    TextNode,
    | 'autoSize'
    | 'fontFamily'
    | 'fontSize'
    | 'fontWeight'
    | 'fontStyle'
    | 'lineHeight'
    | 'letterSpacing'
    | 'paragraphSpacing'
    | 'textAlign'
    | 'verticalAlign'
    | 'verticalTrim'
    | 'textDecoration'
    | 'textTransform'
    | 'textDirection'
  >
>;

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Unified text layout fit shared with the canvas single/multi resize so typed
 * widths and typography updates reflow identically to handle drags and painting.
 */
function fittedTextBox(
  node: TextNode,
  width: number,
  fontSize: number,
  letterSpacing: number,
  paragraphSpacing?: number,
): { readonly width: number; readonly height: number } {
  const measure = createTextMeasure({
    fontFamily: node.fontFamily,
    fontSize,
    fontWeight: node.fontWeight,
    fontStyle: node.fontStyle,
    letterSpacing,
  });
  const fontMetrics = measureTextFontMetrics({
    fontFamily: node.fontFamily,
    fontSize,
    fontWeight: node.fontWeight,
    fontStyle: node.fontStyle,
  });
  const laid = layoutText({
    text: node.text,
    fontSize,
    lineHeight: node.lineHeight,
    autoSize: node.autoSize,
    boxSize: { width, height: node.size.height },
    measure,
    fontMetrics,
    letterSpacing,
    paragraphSpacing: paragraphSpacing ?? node.paragraphSpacing,
    textTransform: node.textTransform,
    verticalAlign: node.verticalAlign,
    verticalTrim: node.verticalTrim,
    textDirection: node.textDirection,
  });
  return laid.fittedSize;
}

/** The common member of a list, or `null` when the members differ. */
function commonNumber(values: readonly (number | undefined)[]): number | null {
  let common: number | null = null;
  for (const value of values) {
    if (value === undefined) return null;
    if (common === null) common = value;
    else if (Math.abs(common - value) > 1e-9) return null;
  }
  return values.length === 0 ? null : common;
}

/**
 * Gradient equality at panel precision: same geometry (epsilon) and the same
 * sorted stop list. The overall paint opacity is compared separately —
 * layers may share one gradient while keeping their own fill opacities.
 */
function sameGradientPaint(a: GradientPaint, b: GradientPaint): boolean {
  if (a.gradient.type !== b.gradient.type) return false;
  if (a.gradient.type === 'linear' && b.gradient.type === 'linear') {
    if (Math.abs(a.gradient.start.x - b.gradient.start.x) > 1e-6) return false;
    if (Math.abs(a.gradient.start.y - b.gradient.start.y) > 1e-6) return false;
    if (Math.abs(a.gradient.end.x - b.gradient.end.x) > 1e-6) return false;
    if (Math.abs(a.gradient.end.y - b.gradient.end.y) > 1e-6) return false;
  } else if (a.gradient.type === 'radial' && b.gradient.type === 'radial') {
    if (Math.abs(a.gradient.center.x - b.gradient.center.x) > 1e-6) return false;
    if (Math.abs(a.gradient.center.y - b.gradient.center.y) > 1e-6) return false;
    if (Math.abs(a.gradient.radius - b.gradient.radius) > 1e-6) return false;
  }
  return sameGradientStops(a.stops, b.stops);
}

/** Sorted stop lists compare equal at panel precision. */
function sameGradientStops(
  a: readonly GradientStop[],
  b: readonly GradientStop[],
): boolean {
  const left = sortedGradientStops(a);
  const right = sortedGradientStops(b);
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const first = left[index];
    const second = right[index];
    if (first === undefined || second === undefined) return false;
    if (Math.abs(first.position - second.position) > 1e-6) return false;
    if (first.color !== second.color) return false;
    if (Math.abs(first.alpha - second.alpha) > 1e-6) return false;
  }
  return true;
}

const STRUCTURE_REASON_LABELS: Readonly<Record<string, string>> = {
  'source-changed': 'Main component changed',
  'missing-clone': 'A layer is missing',
  'orphan-clone': 'A local layer is no longer in Main',
  'duplicate-source-mapping': 'Duplicate source mapping',
  'parent-mismatch': 'Parent structure changed',
  'order-mismatch': 'Layer order changed',
  'missing-source': 'Main source is missing',
  'missing-component': 'Component definition is missing',
  'local-structural-override': 'Local structure changed',
};

const ALIGN_ACTIONS: readonly {
  readonly operation: AlignmentOperation;
  readonly label: string;
  readonly kind: Parameters<typeof AlignIcon>[0]['kind'];
}[] = [
  { operation: 'align-left', label: 'Align left', kind: 'left' },
  { operation: 'align-horizontal-center', label: 'Align horizontal center', kind: 'h-center' },
  { operation: 'align-right', label: 'Align right', kind: 'right' },
  { operation: 'align-top', label: 'Align top', kind: 'top' },
  { operation: 'align-vertical-center', label: 'Align vertical center', kind: 'v-center' },
  { operation: 'align-bottom', label: 'Align bottom', kind: 'bottom' },
  { operation: 'distribute-horizontal', label: 'Distribute horizontal spacing', kind: 'h-distribute' },
  { operation: 'distribute-vertical', label: 'Distribute vertical spacing', kind: 'v-distribute' },
];

/** The six align actions a lone layer can use against its parent. */
const ALIGN_ONLY_ACTIONS = ALIGN_ACTIONS.filter((action) =>
  action.operation.startsWith('align-'),
);

const BOOLEAN_ACTIONS: readonly {
  readonly id: BooleanCommandId;
  readonly label: string;
}[] = [
  { id: 'boolean.union', label: 'Union' },
  { id: 'boolean.subtract', label: 'Subtract' },
  { id: 'boolean.intersect', label: 'Intersect' },
  { id: 'boolean.exclude', label: 'Exclude' },
];

function localizedAlignLabel(ed: EditorCopy, op: AlignmentOperation, fallback: string): string {
  switch (op) {
    case 'align-left': return ed.inspAlignLeft;
    case 'align-horizontal-center': return ed.inspAlignHCenter;
    case 'align-right': return ed.inspAlignRight;
    case 'align-top': return ed.inspAlignTop;
    case 'align-vertical-center': return ed.inspAlignVCenter;
    case 'align-bottom': return ed.inspAlignBottom;
    case 'distribute-horizontal': return ed.inspDistH;
    case 'distribute-vertical': return ed.inspDistV;
    default: return fallback;
  }
}

function localizedBooleanLabel(ed: EditorCopy, id: BooleanCommandId, fallback: string): string {
  switch (id) {
    case 'boolean.union': return ed.inspBoolUnion;
    case 'boolean.subtract': return ed.inspBoolSubtract;
    case 'boolean.intersect': return ed.inspBoolIntersect;
    case 'boolean.exclude': return ed.inspBoolExclude;
    default: return fallback;
  }
}

/**
 * Batches a burst of paint edits into one undo entry. Native colour pickers
 * and typed numbers fire a stream of changes; opening the transaction on the
 * first edit and committing once the stream goes quiet makes one drag of the
 * picker — or one typed value — a single Ctrl+Z.
 */
function usePaintEdits(store: DocumentStore) {
  const openRef = useRef(false);
  const timerRef = useRef<number | undefined>(undefined);

  const flush = useCallback(() => {
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
    if (openRef.current) {
      openRef.current = false;
      store.commitTransaction();
    }
  }, [store]);

  const apply = useCallback(
    (
      id: NodeId,
      patch: NodePatch,
      label: string,
      unbindKeys: readonly VariableBindingKey[] = [],
    ) => {
      if (!openRef.current) {
        store.beginTransaction(label);
        openRef.current = true;
      }
      try {
        for (const key of unbindKeys) {
          if (store.getNode(id)?.variableBindings?.[key] !== undefined) {
            // Direct editing is explicit fallback editing: detach the token in
            // the same outer transaction so the value shown in the Inspector
            // and the value used by layout remain one coherent user action.
            store.unbindVariable(id, key, label);
          }
        }
        store.update(id, patch, label);
      } catch (error) {
        // A rejected patch (invalid value from a field) must not leave the
        // batching transaction dangling — an orphaned transaction silently
        // disables undo/redo until the panel happens to unmount.
        flush();
        throw error;
      }
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(flush, 400);
    },
    [flush, store],
  );

  // A panel unmount (selection change, mode switch) must never leave a
  // transaction dangling: commit what the user already sees.
  useEffect(() => flush, [flush]);

  return apply;
}

/**
 * Layout number fields keep their transaction open for the whole typed edit:
 * focus begins it, each input updates the same pending delta, and blur/Enter
 * commits it. Scrub drags still use the shared 400ms burst fallback because
 * their own pointer transaction closes at pointer-up. Escape cancels the
 * pending field transaction and restores the pre-focus value.
 */
function useLayoutEdits(store: DocumentStore) {
  const openRef = useRef(false);
  const explicitRef = useRef(false);
  const timerRef = useRef<number | undefined>(undefined);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  }, []);

  const commit = useCallback(() => {
    clearTimer();
    explicitRef.current = false;
    if (openRef.current) {
      openRef.current = false;
      store.commitTransaction();
    }
  }, [clearTimer, store]);

  const cancel = useCallback(() => {
    clearTimer();
    explicitRef.current = false;
    if (openRef.current) {
      openRef.current = false;
      store.cancelTransaction();
    }
  }, [clearTimer, store]);

  const begin = useCallback(
    (label: string) => {
      clearTimer();
      explicitRef.current = true;
      if (openRef.current) return;
      openRef.current = true;
      store.beginTransaction(label);
    },
    [clearTimer, store],
  );

  const apply = useCallback(
    (
      id: NodeId,
      patch: NodePatch,
      label: string,
      unbindKeys: readonly VariableBindingKey[] = [],
    ) => {
      if (!openRef.current) {
        openRef.current = true;
        store.beginTransaction(label);
      }
      try {
        for (const key of unbindKeys) {
          if (store.getNode(id)?.variableBindings?.[key] !== undefined) {
            // Direct editing is explicit fallback editing: detach the token in
            // the same outer transaction as the numeric value.
            store.unbindVariable(id, key, label);
          }
        }
        store.update(id, patch, label);
      } catch (error) {
        cancel();
        throw error;
      }
      if (!explicitRef.current) {
        clearTimer();
        timerRef.current = window.setTimeout(commit, 400);
      }
    },
    [cancel, clearTimer, commit, store],
  );

  // A panel unmount (selection change, mode switch) must never leave a
  // layout transaction dangling: commit what the user already sees.
  useEffect(() => commit, [commit]);

  return useMemo(() => ({ apply, begin, commit, cancel }), [apply, begin, commit, cancel]);
}

/** A typed binding picker for one visual property. */
function VariableBindingField({
  label,
  type,
  value,
  variables,
  suggestedName,
  onChange,
  onCreate,
  onValueChange,
}: {
  readonly label: string;
  readonly type: VariableType;
  readonly value?: string | undefined;
  readonly variables: VariableMap;
  readonly suggestedName?: string | undefined;
  readonly onChange: (id: string | null) => void;
  /** Returns `null` on success or a human-readable error message on failure. */
  readonly onCreate?: (name: string) => string | null;
  readonly onValueChange?: (id: string, value: VariablePrimitive) => void;
}) {
  const { e: ed } = useEditorI18n();
  const [creating, setCreating] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const createInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!creating) return;
    const input = createInputRef.current;
    if (input === null) return;
    input.focus();
    input.select();
  }, [creating]);

  const options = Object.values(variables)
    .filter((variable) => variable.type === type)
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  const selected = value === undefined ? undefined : variables[value];
  const updateValue = (next: VariablePrimitive): void => {
    if (selected !== undefined && selected.aliasOf === undefined) {
      onValueChange?.(selected.id, next);
    }
  };
  const submitCreate = (): void => {
    if (onCreate === undefined) return;
    const trimmed = draftName.trim();
    if (trimmed.length === 0) {
      setCreateError('Variable name cannot be empty');
      return;
    }
    const err = onCreate(trimmed);
    if (err !== null) {
      setCreateError(err);
      return;
    }
    setCreateError(null);
    setCreating(false);
  };
  return (
    <div className="variable-binding">
      <label className="variable-binding-label" htmlFor={`variable-${label}`}>
        {label}
      </label>
      <select
        id={`variable-${label}`}
        className="insp-select variable-binding-select"
        aria-label={label}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value === '' ? null : event.target.value)}
      >
        <option value="">{ed.inspNone}</option>
        {options.map((variable) => (
          <option key={variable.id} value={variable.id}>
            {variable.name}
          </option>
        ))}
      </select>
      {onCreate === undefined ? null : (
        <button
          type="button"
          className="variable-create"
          aria-label={`Create ${label}`}
          aria-expanded={creating}
          title={`Create ${label}`}
          onClick={() => {
            if (creating) {
              setCreating(false);
              setCreateError(null);
              return;
            }
            setDraftName(suggestedName ?? label);
            setCreateError(null);
            setCreating(true);
          }}
        >
          <PlusIcon size={13} />
        </button>
      )}
      {creating ? (
        <div className="variable-create-form">
          <input
            ref={createInputRef}
            className="variable-create-input"
            type="text"
            aria-label="Variable name"
            placeholder="Variable name"
            value={draftName}
            onChange={(event) => {
              setDraftName(event.target.value);
              if (createError !== null) setCreateError(null);
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Enter') {
                event.preventDefault();
                submitCreate();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                setCreating(false);
                setCreateError(null);
              }
            }}
          />
          <div className="variable-create-actions">
            <button
              type="button"
              className="variable-create-btn is-primary"
              onClick={submitCreate}
            >
              Create
            </button>
            <button
              type="button"
              className="variable-create-btn"
              onClick={() => {
                setCreating(false);
                setCreateError(null);
              }}
            >
              Cancel
            </button>
          </div>
          {createError === null ? null : (
            <span className="variable-create-error" role="alert">
              {createError}
            </span>
          )}
        </div>
      ) : null}
      {selected?.aliasOf !== undefined ? (
        <span className="variable-alias" title={selected.aliasOf}>
          Alias: {variables[selected.aliasOf]?.name ?? selected.aliasOf}
        </span>
      ) : selected === undefined || onValueChange === undefined ? null : selected.type === 'color' ? (
        <ColorSwatchPicker
          className="variable-value-color"
          hex={hexForPicker(selected.value)}
          label={`${label} value`}
          onColor={(hex) => updateValue(hex)}
        />
      ) : selected.type === 'number' ? (
        <input
          className="variable-value-input"
          type="number"
          aria-label={`${label} value`}
          value={selected.value}
          onChange={(event) => {
            const next = Number.parseFloat(event.target.value);
            if (Number.isFinite(next)) updateValue(next);
          }}
        />
      ) : selected.type === 'boolean' ? (
        <input
          className="variable-value-check"
          type="checkbox"
          aria-label={`${label} value`}
          checked={selected.value}
          onChange={(event) => updateValue(event.target.checked)}
        />
      ) : (
        <input
          className="variable-value-input"
          type="text"
          aria-label={`${label} value`}
          value={selected.value}
          onChange={(event) => updateValue(event.target.value)}
        />
      )}
    </div>
  );
}

/** The ghost button that adds a paint back once the list is empty. */
function AddPaintButton({
  label,
  onClick,
}: {
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <button type="button" className="paint-add" onClick={onClick}>
      <PlusIcon size={14} />
      {label}
    </button>
  );
}

/** A configured-but-off shadow seeds a sensible Figma-like default. */
const DEFAULT_DROP_SHADOW: DropShadowEffect = {
  color: '#000000',
  opacity: 0.25,
  x: 0,
  y: 4,
  blur: 8,
  visible: true,
};

const DEFAULT_LAYER_BLUR: LayerBlurEffect = {
  radius: 4,
  visible: true,
};

/**
 * Frosted glass seeds visible: a gentle blur plus the see-through fill the
 * effect only makes sense with (seeded automatically on opaque fills).
 */
const DEFAULT_BACKGROUND_BLUR: BackgroundBlurEffect = {
  radius: 12,
  brightness: 100,
  opacity: 100,
  visible: true,
};

/**
 * The fill opacity a shape is seeded with when it gains background blur.
 * Frosted glass reads THROUGH the fill, so a 100% fill would hide the blur
 * completely — the #1 reason the effect can feel like it "does nothing".
 */
const GLASS_SEED_FILL_OPACITY = 0.3;

/** Node types whose glass the painter actually renders (rect/ellipse/path/image commands). */
const GLASS_NODE_TYPES: ReadonlySet<string> = new Set(['rect', 'ellipse', 'path', 'image', 'frame']);

/** One configured effect: its own block with fields, visibility and remove. */
function EffectVisibilityToggle({
  visible,
  label,
  onToggle,
}: {
  readonly visible: boolean;
  readonly label: string;
  readonly onToggle: () => void;
}) {
  return (
    <div className="effect-visibility">
      <span className="muted">{visible ? 'Visible' : 'Hidden'}</span>
      <button
        type="button"
        className="toggle"
        aria-pressed={visible}
        aria-label={`Toggle ${label.toLowerCase()}`}
        title={`Toggle ${label.toLowerCase()}`}
        onClick={onToggle}
      >
        <span className="toggle-knob" />
      </button>
    </div>
  );
}

const NODE_TYPE_LABELS: Readonly<Record<string, string>> = {
  frame: 'Frame',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  text: 'Text',
  line: 'Line',
  path: 'Vector',
  image: 'Image',
  group: 'Group',
};

function formatNodeType(type: string): string {
  return NODE_TYPE_LABELS[type] ?? type.charAt(0).toUpperCase() + type.slice(1);
}

function InspectorTabs({
  active,
  hasPrototypeSignal,
  meta,
  onChange,
  onCollapse,
}: {
  readonly active: 'design' | 'prototype';
  readonly hasPrototypeSignal: boolean;
  readonly meta?: string;
  readonly onChange: (next: InspectorTab) => void;
  readonly onCollapse?: (() => void) | undefined;
}) {
  const { e: ed } = useEditorI18n();
  return (
    <header className="inspector-top">
      <h2 className="sr-only">{ed.inspTitle}</h2>
      <nav className="inspector-tabs" role="tablist" aria-label={ed.inspSections}>
        <button
          type="button"
          role="tab"
          aria-selected={active === 'design'}
          className={`inspector-tab${active === 'design' ? ' is-active' : ''}`}
          onClick={() => onChange('design')}
        >
          {ed.inspTabDesign}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={active === 'prototype'}
          className={`inspector-tab${active === 'prototype' ? ' is-active' : ''}`}
          onClick={() => onChange('prototype')}
        >
          {ed.inspTabPrototype}
          {hasPrototypeSignal ? <span className="inspector-tab-signal" aria-label={ed.inspProtoActive} /> : null}
        </button>
      </nav>
      <div className="inspector-top-end">
        {meta !== undefined ? <span className="inspector-type-meta">{meta}</span> : null}
        {onCollapse !== undefined ? (
          <button
            type="button"
            className="em-panel-collapse-btn"
            aria-label={ed.inspCollapse}
            title={ed.inspCollapse}
            data-testid="design-right-collapse-btn"
            onClick={onCollapse}
          >
            <PanelCollapseIcon size={13} side="right" />
          </button>
        ) : null}
      </div>
    </header>
  );
}

function InspectorBase({
  store,
  selection,
  onSelect,
  onDelete,
  onAlign,
  onSetSpacing,
  onFlip,
  booleanEnabled = false,
  onBoolean,
  onCreateInstance,
  onResetInstanceOverrides,
  onSyncInstanceStructure,
  activeTab: controlledTab,
  onActiveTabChange,
  selectedInteractionId = null,
  onSelectInteraction,
  onPlayFlow,
  activeMotionNodeId = null,
  activeMotionClipId = null,
  onEditMotion,
  onSelectMotionClip,
  activeTool,
  onInsertFramePreset,
  ecoMotionStyleMode = false,
  onOpenEcoFlow,
  onCollapse,
}: InspectorProps) {
  const { e: ed, dir: edDir } = useEditorI18n();
  const doc = useDocumentForPanel(store);
  // v64: unified Design | Prototype tab model (Figma architecture). Any legacy
  // 'layout' tab value normalizes cleanly to 'design' so Layout, Sizing, Auto
  // Layout and Constraints live side-by-side with Fill/Stroke/Typography.
  const [internalTab, setInternalTab] = useState<InspectorTab>('design');
  const rawTab = controlledTab ?? internalTab;
  const activeTab: 'design' | 'prototype' = rawTab === 'prototype' ? 'prototype' : 'design';
  const setActiveTab = useCallback(
    (next: InspectorTab) => {
      const normalized: InspectorTab = next === 'prototype' ? 'prototype' : 'design';
      if (controlledTab === undefined) setInternalTab(normalized);
      onActiveTabChange?.(normalized);
    },
    [controlledTab, onActiveTabChange],
  );
  const [internalInteractionId, setInternalInteractionId] = useState<string | null>(null);
  const resolvedInteractionId = onSelectInteraction === undefined ? internalInteractionId : selectedInteractionId;
  const handleSelectInteraction = useCallback(
    (id: string | null) => {
      if (onSelectInteraction === undefined) setInternalInteractionId(id);
      else onSelectInteraction(id);
    },
    [onSelectInteraction],
  );
  const hasPrototypeSignal = selection.some((id) => {
    const selected = doc.nodes[id];
    if (selected === undefined) return false;
    if ((selected.interactions?.length ?? 0) > 0) return true;
    return Object.values(doc.flows ?? {}).some((flow) => flow.startFrameId === id);
  });
  const applyPaint = usePaintEdits(store);
  // Layout fields keep typed edits open from focus through blur/Enter and
  // additionally detach a bound layout token when the user edits the raw value
  // directly. Scrubs retain the shared burst fallback.
  const layoutEdits = useLayoutEdits(store);
  const applyLayout = layoutEdits.apply;
  // Radius scrubbing owns a separate burst/transaction from fill and stroke
  // edits, so Ctrl+Z can reverse the corner geometry independently.
  const applyCornerRadius = usePaintEdits(store);
  // v40: one undo entry per number-field drag gesture, for every field.
  const scrubBatch = useScrubTransactions(store);
  // v42 — Solid↔Gradient round-trips remember the gradient each layer had
  // when it was last converted to Solid, so switching back restores the
  // user's angle/stops instead of seeding a fresh two-stop gradient.
  // Bounded to 128 entries (LRU) so long editing sessions never leak memory.
  const lastGradientRef = useRef<Map<string, GradientPaint>>(new Map());
  /** Inline confirmation for destructive instance sync (replaces window.confirm). */
  const [pendingSyncNodeId, setPendingSyncNodeId] = useState<NodeId | null>(null);
  const rememberLastGradient = useCallback((id: string, paint: GradientPaint) => {
    const map = lastGradientRef.current;
    map.delete(id);
    if (map.size >= 128) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(id, paint);
  }, []);
  const [pairedPadding, setPairedPadding] = useState(false);
  const selectedId = selection.length === 1 ? selection[0] ?? null : null;
  const node = selectedId === null ? undefined : doc.nodes[selectedId];

  if (selection.length > 1) {
    // ------------------------------------------------ multi-selection state
    // Everything below reads the live document: a panel control applies to
    // every selected layer that supports the property, and shows the common
    // value only when all of them agree (otherwise the field reads "Mixed").
    const defined = selection.filter((id) => doc.nodes[id] !== undefined);
    const layoutKinds = defined.map((id) => {
      const selected = doc.nodes[id]!;
      if (isAutoLayoutFrame(selected)) return 'container';
      const parent = selected.parent === null ? undefined : doc.nodes[selected.parent];
      if (!isAutoLayoutFrame(parent)) return 'ordinary';
      return effectiveLayoutPositioning(selected) === 'absolute' ? 'absolute' : 'in-flow';
    });
    const layoutKindCounts = {
      containers: layoutKinds.filter((kind) => kind === 'container').length,
      inFlow: layoutKinds.filter((kind) => kind === 'in-flow').length,
      absolute: layoutKinds.filter((kind) => kind === 'absolute').length,
      ordinary: layoutKinds.filter((kind) => kind === 'ordinary').length,
    };
    const hasMixedLayoutKinds = new Set(layoutKinds).size > 1;
    const fillIds = defined.filter((id) => {
      const selected = doc.nodes[id];
      // Groups paint nothing, a line's ink is its stroke, images keep pixels.
      return (
        selected?.type !== 'group' &&
        selected?.type !== 'line' &&
        selected?.type !== 'image'
      );
    });
    const strokeIds = defined.filter((id) => doc.nodes[id]?.type !== 'group');
    const cornerIds = defined.filter((id) => {
      const selected = doc.nodes[id];
      return selected?.type === 'rect' || selected?.type === 'frame' || selected?.type === 'image';
    });

    // ---- shared fill: one solid colour only when every fill agrees
    const fillEntries = fillIds.map((id) => {
      const selected = doc.nodes[id];
      return selected === undefined ? null : { id, node: selected, paint: nodeFill(selected) };
    }).filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    let commonFillColor: string | null = null;
    let fillUniform = fillEntries.length > 0;
    for (const entry of fillEntries) {
      if (entry.paint === null || entry.paint.type !== 'solid') {
        fillUniform = false;
        break;
      }
      if (commonFillColor === null) commonFillColor = entry.paint.color;
      else if (commonFillColor !== entry.paint.color) {
        fillUniform = false;
        break;
      }
    }
    const commonFillOpacity = fillUniform
      ? commonNumber(fillEntries.map((entry) => entry.paint?.opacity))
      : null;

    const applyMultiFill = (color: string): void => {
      store.transact('Change fill', () => {
        for (const entry of fillEntries) {
          const bindingKey: VariableBindingKey =
            entry.node.type === 'text' ? 'text.color' : 'fill.color';
          if (entry.node.variableBindings?.[bindingKey] !== undefined) {
            store.unbindVariable(entry.node.id, bindingKey);
          }
          const existing = nodeFill(entry.node);
          const opacity = existing === null ? 1 : existing.opacity;
          store.update(
            entry.id,
            nodeFillPatch(entry.node, { type: 'solid', color, opacity }),
            'Change fill',
          );
        }
      });
    };
    /** Fill opacity for every layer that owns a shape fill (text keeps ink). */
    const applyMultiFillOpacity = (percent: number): void => {
      store.transact('Change fill', () => {
        for (const entry of fillEntries) {
          if (entry.node.type === 'text') continue;
          if (entry.node.variableBindings?.['fill.opacity'] !== undefined) {
            store.unbindVariable(entry.node.id, 'fill.opacity');
          }
          const existing = nodeFill(entry.node);
          const base: SolidPaint =
            existing !== null && existing.type === 'solid'
              ? existing
              : { type: 'solid', color: commonFillColor ?? DEFAULT_FILL.color, opacity: 1 };
          store.update(
            entry.id,
            nodeFillPatch(entry.node, { ...base, opacity: percent / 100 }),
            'Change fill',
          );
        }
      });
    };

    // ---- shared gradient: the whole selection paints with one gradient
    // Text ink never carries a gradient from the UI (the single-selection
    // rule), so the Solid/Gradient toggle only appears when every fillable
    // layer is a gradient-capable shape.
    const multiGradientCapable =
      fillEntries.length > 0 &&
      fillEntries.every(
        (entry) =>
          entry.node.type === 'rect' ||
          entry.node.type === 'frame' ||
          entry.node.type === 'ellipse' ||
          entry.node.type === 'path',
      );
    const gradientPaints = fillEntries.map((entry) =>
      entry.paint !== null && entry.paint.type === 'gradient' ? entry.paint : null,
    );
    // Gradient mode: every selected fill *is* a gradient, so the shared
    // editor below edits them together (a solid/mixed selection keeps the
    // solid row until "Gradient" converts each fill from its own colour).
    const multiGradientMode = fillEntries.length > 0 && gradientPaints.every((paint) => paint !== null);
    const commonGradientOpacity = multiGradientMode
      ? commonNumber(gradientPaints.map((paint) => paint?.opacity))
      : null;
    const firstGradient = gradientPaints[0] ?? null;
    const gradientUniform =
      multiGradientMode &&
      firstGradient !== null &&
      gradientPaints
        .slice(1)
        .every((paint) => paint !== null && sameGradientPaint(firstGradient, paint));
    /** The gradient the shared editor shows: the first layer's, or a fresh one. */
    const seedGradient: GradientPaint =
      (gradientPaints.find((paint) => paint !== null) as GradientPaint | undefined) ??
      gradientFromSolid({ ...DEFAULT_FILL, opacity: 1 });

    /** Solid ↔ gradient conversion across the selection, layer by layer. */
    const applyMultiFillType = (type: 'solid' | 'gradient'): void => {
      store.transact('Change fill', () => {
        for (const entry of fillEntries) {
          if (entry.node.type === 'text') continue;
          const existing = nodeFill(entry.node);
          if (type === 'gradient') {
            if (existing === null) {
              // Bring back the gradient this layer had before its last Solid
              // switch / fill removal — only seed fresh when nothing is kept.
              const remembered = lastGradientRef.current.get(entry.id);
              store.update(
                entry.id,
                nodeFillPatch(
                  entry.node,
                  remembered
                    ? { ...remembered, opacity: 1 }
                    : gradientFromSolid({ ...DEFAULT_FILL, opacity: 1 }),
                ),
                'Change fill',
              );
            } else if (existing.type === 'solid') {
              // Each solid becomes a gradient of its own colour: the
              // conversion is pixel-safe, then the user edits from there.
              // A remembered gradient wins — the round-trip must not lose it.
              const remembered = lastGradientRef.current.get(entry.id);
              store.update(
                entry.id,
                nodeFillPatch(
                  entry.node,
                  remembered
                    ? { ...remembered, opacity: existing.opacity }
                    : gradientFromSolid(existing),
                ),
                'Change fill',
              );
            }
          } else if (existing !== null && existing.type === 'gradient') {
            // Keep the gradient for the switch back to Gradient mode.
            rememberLastGradient(entry.id, existing);
            store.update(
              entry.id,
              nodeFillPatch(entry.node, solidFromPaint(existing)),
              'Change fill',
            );
          }
        }
      });
    };

    /**
     * One gradient edit for the whole selection. A geometry edit (angle,
     * type, radius — the stops still equal the seed's) rotates every layer's
     * own colours together; a stop edit normalizes the whole selection to the
     * edited stops, the way Figma resolves mixed fills. Every layer keeps its
     * own overall opacity unless the edit carries an explicit one.
     */
    const applyMultiGradient = (next: GradientPaint, opacity?: number): void => {
      const stopsChanged = !sameGradientStops(next.stops, seedGradient.stops);
      store.transact('Change fill', () => {
        for (const entry of fillEntries) {
          if (entry.node.type === 'text') continue;
          const existing = nodeFill(entry.node);
          const layerOpacity = opacity ?? (existing === null ? next.opacity : existing.opacity);
          const layerStops =
            !stopsChanged && existing !== null && existing.type === 'gradient'
              ? existing.stops
              : next.stops;
          store.update(
            entry.id,
            nodeFillPatch(entry.node, {
              type: 'gradient',
              opacity: layerOpacity,
              gradient: next.gradient,
              stops: layerStops,
            }),
            'Change fill',
          );
        }
      });
    };

    /** Clears the fill of every selected shape (text ink is never cleared). */
    const removeMultiFill = (): void => {
      store.transact('Remove fill', () => {
        for (const entry of fillEntries) {
          if (entry.node.type === 'text') continue;
          if (entry.node.variableBindings?.['fill.opacity'] !== undefined) {
            store.unbindVariable(entry.node.id, 'fill.opacity');
          }
          const existing = nodeFill(entry.node);
          if (existing !== null && existing.type === 'gradient') {
            // Remembered for the next Gradient switch (v42).
            rememberLastGradient(entry.id, existing);
          }
          store.update(entry.id, nodeFillPatch(entry.node, null), 'Remove fill');
        }
      });
    };

    // ---- shared stroke: colour and width across every strokable layer
    const strokeEntries = strokeIds.map((id) => {
      const selected = doc.nodes[id];
      return selected === undefined
        ? null
        : { id, node: selected, stroke: primaryStroke(selected.strokes) };
    }).filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    const strokedEntries = strokeEntries.filter(
      (entry): entry is typeof entry & { readonly stroke: Stroke } => entry.stroke !== null,
    );
    const commonStrokeColor = (() => {
      let color: string | null = null;
      for (const entry of strokedEntries) {
        const stroke = entry.stroke;
        if (stroke === undefined) return null;
        if (color === null) color = stroke.color;
        else if (color !== stroke.color) return null;
      }
      return strokedEntries.length === 0 ? null : color;
    })();
    const commonStrokeWidth = commonNumber(
      strokedEntries.map((entry) => entry.stroke?.width),
    );

    const applyMultiStroke = (
      patch: { readonly color?: string; readonly width?: number },
    ): void => {
      store.transact('Change stroke', () => {
        for (const entry of strokeEntries) {
          if (entry.node.variableBindings?.['stroke.color'] !== undefined) {
            store.unbindVariable(entry.node.id, 'stroke.color');
          }
          if (entry.node.variableBindings?.['stroke.width'] !== undefined) {
            store.unbindVariable(entry.node.id, 'stroke.width');
          }
          const existing = primaryStroke(entry.node.strokes);
          const next = {
            color: patch.color ?? existing?.color ?? DEFAULT_STROKE.color,
            width: patch.width ?? existing?.width ?? DEFAULT_STROKE.width,
            align: existing?.align ?? DEFAULT_STROKE.align,
          };
          store.update(
            entry.id,
            { strokes: withPrimaryStroke(entry.node.strokes, next) },
            'Change stroke',
          );
        }
      });
    };

    // ---- shared corner radius: one uniform value for every cornered layer
    const cornerRadiusMax = cornerIds.reduce(
      (largest, id) => Math.max(largest, maxCornerRadius(doc.nodes, id)),
      0,
    );
    const commonCornerRadius = (() => {
      let common: number | null = null;
      for (const id of cornerIds) {
        const radii = authoredCornerRadii(doc.nodes, id);
        if (radii === null) return null;
        const [tl, tr, br, bl] = radii;
        if (tl !== tr || tr !== br || br !== bl) return null; // independent corners
        if (common === null) common = tl;
        else if (Math.abs(common - tl) > 1e-9) return null;
      }
      return cornerIds.length === 0 ? null : common;
    })();

    const applyMultiCornerRadius = (value: number): void => {
      store.transact('Change corner radius', () => {
        for (const id of cornerIds) {
          // Collapsing to uniform: the typed value wins over independent
          // corners, mirroring what "one radius for all" means.
          store.update(
            id,
            {
              cornerRadius: clampCornerRadius(doc.nodes, id, value),
              cornerRadii: undefined,
            },
            'Change corner radius',
          );
        }
      });
    };

    // ---- shared opacity and the common bounding box
    const commonOpacity = commonNumber(
      defined.map((id) => doc.nodes[id]?.opacity),
    );
    const applyMultiOpacity = (value: number): void => {
      store.transact('Set opacity', () => {
        for (const id of defined) {
          if (doc.nodes[id]?.variableBindings?.opacity !== undefined) {
            store.unbindVariable(id, 'opacity');
          }
          store.setOpacity(id, value);
        }
      });
    };

    const multiLeaves = collectScaleLeaves(doc.nodes, defined);
    const multiBounds = multiLeaves.length === 0 ? null : leavesBounds(doc.nodes, multiLeaves);
    const multiRotateRoots = collectRotateRoots(doc.nodes, defined).filter((id) => {
      const n = doc.nodes[id];
      return n !== undefined && !(n.type === 'frame' && n.isArtboard);
    });
    const commonRotationDeg = commonNumber(
      multiRotateRoots.map((id) => {
        const n = doc.nodes[id];
        return n === undefined ? undefined : round(n.rotation * DEG);
      }),
    );

    const rotateSelectionTo = (targetDegrees: number): void => {
      if (multiRotateRoots.length === 0 || multiBounds === null) return;
      const targetRad = targetDegrees / DEG;
      const pivot = {
        x: multiBounds.x + multiBounds.width / 2,
        y: multiBounds.y + multiBounds.height / 2,
      };
      const baseRad = commonRotationDeg !== null ? commonRotationDeg / DEG : 0;
      const delta = targetRad - baseRad;
      const cos = Math.cos(delta);
      const sin = Math.sin(delta);
      const updates: Array<{ id: NodeId; patch: NodePatch }> = [];
      for (const id of multiRotateRoots) {
        const n = doc.nodes[id];
        if (n === undefined) continue;
        const center = worldCenter(doc.nodes, id);
        if (center === null) continue;
        const rx = center.x - pivot.x;
        const ry = center.y - pivot.y;
        const nextWorldCenter = {
          x: pivot.x + rx * cos - ry * sin,
          y: pivot.y + rx * sin + ry * cos,
        };
        const localCenter = toInversePoint(parentWorldMatrix(doc.nodes, id), nextWorldCenter);
        if (localCenter === null) continue;
        const nextAngle = commonRotationDeg !== null ? n.rotation + delta : targetRad;
        const normalized = Math.atan2(Math.sin(nextAngle), Math.cos(nextAngle));
        updates.push({
          id,
          patch: {
            position: {
              x: round3(localCenter.x - n.size.width / 2),
              y: round3(localCenter.y - n.size.height / 2),
            },
            rotation: round3(normalized),
          },
        });
      }
      if (updates.length > 0) {
        store.updateMany(updates, 'Rotate');
      }
    };

    /** Typed X/Y: translate every selected layer by the bbox delta. */
    const translateSelection = (axis: 'x' | 'y', value: number): void => {
      if (multiBounds === null) return;
      const delta = value - (axis === 'x' ? multiBounds.x : multiBounds.y);
      if (Math.abs(delta) < 1e-9) return;
      store.transact('Move', () => {
        for (const id of defined) {
          const selected = doc.nodes[id];
          if (selected === undefined) continue;
          store.setPosition(
            id,
            axis === 'x'
              ? { x: selected.position.x + delta, y: selected.position.y }
              : { x: selected.position.x, y: selected.position.y + delta },
            'Move',
          );
        }
      });
    };

    /**
     * Typed W/H: scale the whole selection so the shared bounds box adopts
     * the exact new size, anchored at its top-left corner. Uses the same
     * leaf/centre math as the canvas multi-resize, so frames carry their
     * children and text scales its font — identical to a handle drag.
     */
    const scaleSelection = (axis: 'w' | 'h', value: number): void => {
      if (multiBounds === null || multiLeaves.length === 0) return;
      const newWidth = axis === 'w' ? Math.max(MIN_RESIZE_SIZE, value) : multiBounds.width;
      const newHeight = axis === 'h' ? Math.max(MIN_RESIZE_SIZE, value) : multiBounds.height;
      const scaleX = multiBounds.width <= 1e-9 ? 1 : newWidth / multiBounds.width;
      const scaleY = multiBounds.height <= 1e-9 ? 1 : newHeight / multiBounds.height;
      if (Math.abs(scaleX - 1) < 1e-9 && Math.abs(scaleY - 1) < 1e-9) return;
      const anchor = { x: multiBounds.x, y: multiBounds.y };
      const snapshots = new Map<
        NodeId,
        {
          readonly center: { readonly x: number; readonly y: number };
          readonly size: { readonly width: number; readonly height: number };
        }
      >();
      for (const leaf of multiLeaves) {
        const selected = doc.nodes[leaf];
        const center = worldCenter(doc.nodes, leaf);
        if (selected !== undefined && center !== null) {
          snapshots.set(leaf, { center, size: { ...selected.size } });
        }
      }
      const fresh = new Map<NodeId, FreshBox>();
      for (const leaf of multiLeaves) {
        const snapshot = snapshots.get(leaf);
        const selected = doc.nodes[leaf];
        const parent = selected?.parent;
        if (snapshot === undefined || selected === undefined || parent === null || parent === undefined) {
          continue;
        }
        const size = {
          width: snapshot.size.width * scaleX,
          height: snapshot.size.height * scaleY,
        };
        const center = {
          x: anchor.x + (snapshot.center.x - anchor.x) * scaleX,
          y: anchor.y + (snapshot.center.y - anchor.y) * scaleY,
        };
        const mapped = toInversePoint(projectedWorldMatrix(doc.nodes, fresh, parent), center);
        if (mapped === null) continue;
        fresh.set(leaf, {
          position: { x: mapped.x - size.width / 2, y: mapped.y - size.height / 2 },
          size,
        });
      }
      const textScale = scaleX === 1 ? scaleY : scaleX;
      store.transact('Resize', () => {
        for (const [leaf, box] of fresh) {
          store.setPosition(
            leaf,
            { x: round3(box.position.x), y: round3(box.position.y) },
            'Resize',
          );
          let height = box.size.height;
          const leafNode = store.getNode(leaf);
          if (leafNode?.type === 'text' && leafNode.autoSize !== 'fixed') {
            const scaledPara =
              leafNode.paragraphSpacing === undefined
                ? undefined
                : Math.max(0, leafNode.paragraphSpacing * textScale);
            height = Math.max(
              height,
              fittedTextBox(
                leafNode,
                box.size.width,
                leafNode.fontSize * textScale,
                leafNode.letterSpacing * textScale,
                scaledPara,
              ).height,
            );
          }
          store.setSize(
            leaf,
            { width: round3(box.size.width), height: round3(height) },
            'Resize',
          );
          if (leafNode?.type === 'text') {
            store.update(
              leaf,
              {
                fontSize: round3(Math.max(1, leafNode.fontSize * textScale)),
                letterSpacing: round3(leafNode.letterSpacing * textScale),
                ...(leafNode.paragraphSpacing === undefined
                  ? {}
                  : { paragraphSpacing: round3(Math.max(0, leafNode.paragraphSpacing * textScale)) }),
              },
              'Resize',
            );
          }
        }
      });
    };

    return (
      <ScrubBatchContext.Provider value={scrubBatch}>
        <aside
          className="panel panel-right inspector-panel"
          data-inspector-tab={ecoMotionStyleMode ? 'design' : activeTab}
          data-ecomotion-style={ecoMotionStyleMode ? 'true' : undefined}
        >
          <InspectorTabs
            active={activeTab}
            hasPrototypeSignal={hasPrototypeSignal}
            meta={`${selection.length} selected`}
            onChange={setActiveTab}
            onCollapse={ecoMotionStyleMode ? undefined : onCollapse}
          />
        <div className="panel-body">
          {activeTab === 'prototype' ? (
            <PrototypePanel
              store={store}
              selection={selection}
              selectedInteractionId={resolvedInteractionId}
              onSelectInteraction={handleSelectInteraction}
              onSelectNodes={onSelect}
              onPlayFlow={onPlayFlow}
              activeMotionNodeId={activeMotionNodeId}
              activeMotionClipId={activeMotionClipId}
              onEditMotion={onEditMotion}
              onSelectMotionClip={onSelectMotionClip}
              onOpenEcoFlow={onOpenEcoFlow}
            />
          ) : null}
          <section className="insp-section insp-identity-section inspector-design-only">
            <div className="insp-identity-bar">
              <span className="insp-multi-summary" title={selection.slice(0, MULTI_LIST_MAX_ROWS).map((id) => doc.nodes[id]?.name ?? id).join(', ')}>
                {selection.length} layers selected
              </span>
              <div className="insp-identity-actions">
                <button
                  type="button"
                  className="insp-icon-btn is-danger-hover"
                  aria-label={`Delete ${selection.length} layers`}
                  title={`Delete ${selection.length} layers`}
                  onClick={() => onDelete(selection)}
                >
                  <TrashIcon size={14} />
                </button>
              </div>
            </div>
            <div className="insp-multi-pills">
              {selection.slice(0, 4).map((id) => (
                <span key={id} className="insp-multi-chip" title={doc.nodes[id]?.name ?? id}>
                  {doc.nodes[id]?.name ?? id}
                </span>
              ))}
              {selection.length > 4 ? (
                <span className="insp-multi-chip is-more">+{selection.length - 4}</span>
              ) : null}
            </div>
          </section>
          {/* v53.1 (review P0-3): when every selected root is an in-flow
              Auto Layout child, alignment/distribution is owned by the
              containers and the buttons would be silent no-ops — hide the
              section instead of showing dead controls. */}
          {(() => {
            const allInFlow = selection.every((id) => {
              const n = doc.nodes[id];
              if (n === undefined) return false;
              const p = n.parent === null ? undefined : doc.nodes[n.parent];
              return isAutoLayoutFrame(p) && effectiveLayoutPositioning(n) === 'auto';
            });
            return !(selection.length > 0 && allInFlow);
          })() ? (
          <section className="insp-section insp-align-section inspector-design-only">
            <div className="align-strip align-strip-multi" role="group" aria-label="Align and distribute">
              {ALIGN_ACTIONS.map(({ operation, label, kind }) => {
                const locLabel = localizedAlignLabel(ed, operation, label);
                return (
                <button
                  key={operation}
                  type="button"
                  className="align-icon-btn"
                  aria-label={locLabel}
                  title={locLabel}
                  disabled={!canPlanAlignment(doc.nodes, selection, operation)}
                  onClick={() => onAlign(operation)}
                >
                  <AlignIcon kind={kind} size={15} />
                </button>
                );
              })}
            </div>
            {onSetSpacing === undefined || !canPlanAlignmentSpacing(doc.nodes, selection) ? null : (
              <div className="align-spacing">
                {(
                  [
                    ['horizontal', 'Horizontal spacing'],
                    ['vertical', 'Vertical spacing'],
                  ] as const
                ).map(([axis, label]) => {
                  const reading = currentAlignmentSpacing(doc.nodes, selection, axis);
                  const value =
                    reading !== null && reading.uniform
                      ? Math.round(reading.value * 100) / 100
                      : null;
                  return (
                    <SpacingField
                      key={axis}
                      label={label}
                      value={value}
                      scrubLabel={`Set ${label}`}
                      onCommit={(gap) => onSetSpacing(axis, gap)}
                    />
                  );
                })}
              </div>
            )}
          </section>
          ) : null}
          {multiBounds === null ? null : (
            <section className="insp-section inspector-design-only">
              <span className="insp-label">{ed.inspLayout}</span>
              {/* v53.2 (review B6): mirror the single-selection "lying field"
                  fix — when every selected root is an in-flow Auto Layout
                  child, typed X/Y values are re-flowed away instantly, so the
                  fields must be read-only with a hint instead of silently
                  reverting what the user typed. */}
              {(() => {
                const allInFlow = selection.every((id) => {
                  const n = doc.nodes[id];
                  if (n === undefined) return false;
                  const p = n.parent === null ? undefined : doc.nodes[n.parent];
                  return isAutoLayoutFrame(p) && effectiveLayoutPositioning(n) === 'auto';
                });
                const positionHint =
                  'Position is controlled by the parent Auto Layout container';
                return (
                  <div className="insp-grid">
                    <div className="insp-cell">
                      <span className="insp-axis">X</span>
                      <NumberField
                        value={round(multiBounds.x)}
                        label="Selection position X"
                        scrubLabel="Move"
                        min={-1000000}
                        max={1000000}
                        step={1}
                        disabled={selection.length > 0 && allInFlow}
                        {...(selection.length > 0 && allInFlow ? { title: positionHint } : {})}
                        onCommit={(value) => translateSelection('x', value)}
                      />
                    </div>
                    <div className="insp-cell">
                      <span className="insp-axis">Y</span>
                      <NumberField
                        value={round(multiBounds.y)}
                        label="Selection position Y"
                        scrubLabel="Move"
                        min={-1000000}
                        max={1000000}
                        step={1}
                        disabled={selection.length > 0 && allInFlow}
                        {...(selection.length > 0 && allInFlow ? { title: positionHint } : {})}
                        onCommit={(value) => translateSelection('y', value)}
                      />
                    </div>
                    <div className="insp-cell">
                      <span className="insp-axis">W</span>
                      <NumberField
                        value={round(multiBounds.width)}
                        label="Selection width"
                        scrubLabel="Resize"
                        min={MIN_RESIZE_SIZE}
                        max={1000000}
                        step={1}
                        onCommit={(value) => scaleSelection('w', value)}
                      />
                    </div>
                    <div className="insp-cell">
                      <span className="insp-axis">H</span>
                      <NumberField
                        value={round(multiBounds.height)}
                        label="Selection height"
                        scrubLabel="Resize"
                        min={MIN_RESIZE_SIZE}
                        max={1000000}
                        step={1}
                        onCommit={(value) => scaleSelection('h', value)}
                      />
                    </div>
                    {multiRotateRoots.length > 0 ? (
                      <div className="insp-cell" title="Selection rotation">
                        <span className="insp-axis-icon"><RotationIcon size={13} /></span>
                        <MixedNumberField
                          value={commonRotationDeg}
                          label="Selection rotation"
                          scrubLabel="Rotate"
                          suffix="°"
                          min={-180}
                          max={180}
                          step={1}
                          onCommit={(value) => rotateSelectionTo(value)}
                        />
                      </div>
                    ) : null}
                    {onFlip !== undefined ? (
                      <div className="insp-flip-group" role="group" aria-label="Flip selection">
                        <button
                          type="button"
                          className="insp-flip-btn"
                          aria-label={ed.inspFlipH}
                          title={`${ed.inspFlipH} (Shift+H)`}
                          onClick={() => onFlip('horizontal')}
                        >
                          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                            <path d="M8 2.5v11" stroke="currentColor" strokeWidth="1.25" strokeDasharray="1.6 1.6" />
                            <path d="M6 4.5 2.5 8 6 11.5V4.5Z" fill="currentColor" />
                            <path d="M10 4.5 13.5 8 10 11.5V4.5Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className="insp-flip-btn"
                          aria-label={ed.inspFlipV}
                          title={`${ed.inspFlipV} (Shift+V)`}
                          onClick={() => onFlip('vertical')}
                        >
                          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                            <path d="M2.5 8h11" stroke="currentColor" strokeWidth="1.25" strokeDasharray="1.6 1.6" />
                            <path d="M4.5 6 8 2.5 11.5 6H4.5Z" fill="currentColor" />
                            <path d="M4.5 10 8 13.5 11.5 10H4.5Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
                          </svg>
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              })()}
            </section>
          )}
          <section className="insp-section autolayout-multi-section inspector-design-only">
            <div className="insp-row">
              <span className="insp-label">{ed.inspAutoLayout}</span>
              <span className="insp-meta-kbd">Shift+A</span>
            </div>
            <div className="seg" role="group" aria-label="Wrap selection in Auto Layout">
              {(['horizontal', 'vertical', 'wrap'] as const).map((dir) => (
                <button
                  key={dir}
                  type="button"
                  className="seg-btn"
                  aria-label={`Wrap in ${dir} Auto Layout`}
                  onClick={() => {
                    const wrappedId = store.enableAutoLayout(selection, { layoutMode: dir });
                    if (wrappedId !== null) onSelect?.([wrappedId]);
                  }}
                >
                  {dir === 'horizontal' ? '→ Row' : dir === 'vertical' ? '↓ Column' : '↵ Wrap'}
                </button>
              ))}
            </div>
          </section>
          <section
            className="insp-section autolayout-mixed-status inspector-design-only"
            aria-label="Mixed Auto Layout selection"
          >
            <div className="insp-row">
              <span className="insp-label">Layout status</span>
              <span className="insp-num">{selection.length}</span>
            </div>
            <div className="muted" role="status">
              {layoutKindCounts.containers > 0 ? `${layoutKindCounts.containers} container${layoutKindCounts.containers === 1 ? '' : 's'}` : null}
              {layoutKindCounts.inFlow > 0 ? `${layoutKindCounts.containers > 0 ? ' · ' : ''}${layoutKindCounts.inFlow} in flow` : null}
              {layoutKindCounts.absolute > 0 ? `${layoutKindCounts.containers > 0 || layoutKindCounts.inFlow > 0 ? ' · ' : ''}${layoutKindCounts.absolute} absolute` : null}
              {layoutKindCounts.ordinary > 0 ? `${layoutKindCounts.containers > 0 || layoutKindCounts.inFlow > 0 || layoutKindCounts.absolute > 0 ? ' · ' : ''}${layoutKindCounts.ordinary} ordinary` : null}
            </div>
            <span className="muted">
              {hasMixedLayoutKinds
                ? 'Mixed layout states. Select one layer to edit its Auto Layout settings.'
                : 'Layout controls apply to the selected layers when supported.'}
            </span>
          </section>
          {(() => {
            const multiNodes = selection
              .map((id) => doc.nodes[id])
              .filter((n): n is NonNullable<typeof n> => n !== undefined);
            const constrainedNodes = multiNodes.filter((n) => {
              const parent = n.parent === null ? undefined : doc.nodes[n.parent];
              if (parent === undefined || parent.type !== 'frame') return false;
              return !isAutoLayoutFrame(parent) || effectiveLayoutPositioning(n) === 'absolute';
            });
            if (constrainedNodes.length === 0 || constrainedNodes.length !== multiNodes.length) {
              return null;
            }
            const firstC = effectiveConstraints(constrainedNodes[0]!);
            const commonH: ConstraintHorizontal | null = constrainedNodes.every(
              (n) => effectiveConstraints(n).horizontal === firstC.horizontal,
            )
              ? firstC.horizontal
              : null;
            const commonV: ConstraintVertical | null = constrainedNodes.every(
              (n) => effectiveConstraints(n).vertical === firstC.vertical,
            )
              ? firstC.vertical
              : null;
            const applyMultiH = (nextH: ConstraintHorizontal): void => {
              store.updateMany(
                constrainedNodes.map((n) => ({
                  id: n.id,
                  patch: {
                    constraints: {
                      horizontal: nextH,
                      vertical: effectiveConstraints(n).vertical,
                    },
                  },
                })),
                'Change horizontal constraint',
              );
            };
            const applyMultiV = (nextV: ConstraintVertical): void => {
              store.updateMany(
                constrainedNodes.map((n) => ({
                  id: n.id,
                  patch: {
                    constraints: {
                      horizontal: effectiveConstraints(n).horizontal,
                      vertical: nextV,
                    },
                  },
                })),
                'Change vertical constraint',
              );
            };
            return (
              <section className="insp-section constraints-section inspector-design-only">
                <span className="insp-label">{ed.inspConstraints}</span>
                <div className="constraints-layout">
                  <ConstraintsPinBox
                    horizontal={commonH}
                    vertical={commonV}
                    onHorizontalChange={applyMultiH}
                    onVerticalChange={applyMultiV}
                  />
                  <div className="constraints-selects">
                    <label className="text-control-label" htmlFor="insp-multi-constraint-h">
                      Horizontal
                      <select
                        id="insp-multi-constraint-h"
                        className="insp-select"
                        aria-label="Horizontal constraint"
                        value={commonH ?? '__mixed__'}
                        onChange={(e) => {
                          if (e.target.value !== '__mixed__') {
                            applyMultiH(e.target.value as ConstraintHorizontal);
                          }
                        }}
                      >
                        {commonH === null ? <option value="__mixed__">{ed.inspMixed}</option> : null}
                        <option value="left">{ed.inspLeft}</option>
                        <option value="right">{ed.inspRight}</option>
                        <option value="left-right">{ed.inspLeftRight}</option>
                        <option value="center">{ed.inspCenter}</option>
                        <option value="scale">{ed.inspScale}</option>
                      </select>
                    </label>
                    <label className="text-control-label" htmlFor="insp-multi-constraint-v">
                      Vertical
                      <select
                        id="insp-multi-constraint-v"
                        className="insp-select"
                        aria-label="Vertical constraint"
                        value={commonV ?? '__mixed__'}
                        onChange={(e) => {
                          if (e.target.value !== '__mixed__') {
                            applyMultiV(e.target.value as ConstraintVertical);
                          }
                        }}
                      >
                        {commonV === null ? <option value="__mixed__">{ed.inspMixed}</option> : null}
                        <option value="top">{ed.inspTop}</option>
                        <option value="bottom">{ed.inspBottom}</option>
                        <option value="top-bottom">{ed.inspTopBottom}</option>
                        <option value="center">{ed.inspCenter}</option>
                        <option value="scale">{ed.inspScale}</option>
                      </select>
                    </label>
                  </div>
                </div>
              </section>
            );
          })()}
          {onBoolean === undefined ? null : (
            <section className="insp-section insp-boolean-section inspector-design-only">
              <div className="insp-row">
                <span className="insp-label">{ed.inspBoolean}</span>
              </div>
              <div className="boolean-grid" role="group" aria-label={ed.inspBooleanOps}>
                {BOOLEAN_ACTIONS.map(({ id, label }) => {
                  const locLabel = localizedBooleanLabel(ed, id, label);
                  return (
                    <button
                      key={id}
                      type="button"
                      className="boolean-btn"
                      aria-label={`${locLabel} selection`}
                      title={`${locLabel} selection`}
                      disabled={!booleanEnabled}
                      onClick={() => onBoolean(id)}
                    >
                      {locLabel}
                    </button>
                  );
                })}
              </div>
              {!booleanEnabled ? (
                <span className="muted boolean-hint">Choose 2 or more Rect, Ellipse or Path layers.</span>
              ) : null}
            </section>
          )}
          <section className="insp-section inspector-design-only">
            <span className="insp-label">{ed.inspAppearance}</span>
            <div className="insp-grid">
              <div className="insp-cell" title={ed.inspOpacity}>
                <span className="insp-axis-icon"><OpacityIcon size={13} /></span>
                <MixedNumberField
                  value={commonOpacity === null ? null : Math.round(commonOpacity * 100)}
                  label={ed.inspOpacity}
                  scrubLabel="Set opacity"
                  suffix="%"
                  min={0}
                  max={100}
                  step={1}
                  onCommit={(percent) => applyMultiOpacity(percent / 100)}
                />
              </div>
              {cornerIds.length === 0 ? null : (
                <div className="insp-cell" title={ed.inspCornerRadius}>
                  <span className="insp-axis-icon"><CornerRadiusIcon size={13} /></span>
                  <MixedNumberField
                    value={commonCornerRadius === null ? null : round(commonCornerRadius)}
                    label={ed.inspCornerRadius}
                    scrubLabel="Change corner radius"
                    suffix="px"
                    min={0}
                    max={Math.max(cornerRadiusMax, MIN_RESIZE_SIZE)}
                    step={1}
                    onCommit={applyMultiCornerRadius}
                  />
                </div>
              )}
            </div>
            {cornerIds.length > 0 && commonCornerRadius !== null ? (
              <input
                className="insp-range insp-range-slim"
                type="range"
                aria-label="Corner radius slider"
                min={0}
                max={Math.max(cornerRadiusMax, 1)}
                step={1}
                value={Math.min(cornerRadiusMax, commonCornerRadius)}
                onChange={(event) => applyMultiCornerRadius(Number(event.target.value))}
              />
            ) : null}
          </section>
          {fillEntries.length === 0 ? null : (
            <section className="insp-section inspector-design-only">
              <div className="insp-row">
                <span className="insp-label">{ed.inspFill}</span>
                <span className="insp-num">
                  {multiGradientMode
                    ? commonGradientOpacity === null
                      ? ed.inspMixed
                      : `${Math.round(commonGradientOpacity * 100)}%`
                    : commonFillOpacity === null
                      ? ed.inspMixed
                      : `${Math.round(commonFillOpacity * 100)}%`}
                </span>
              </div>
              {multiGradientCapable ? (
                <div className="paint-type-toggle" role="tablist" aria-label="Fill type">
                  {(['solid', 'gradient'] as const).map((type) => (
                    <button
                      key={type}
                      type="button"
                      role="tab"
                      aria-selected={type === 'gradient' ? multiGradientMode : !multiGradientMode}
                      className={
                        (type === 'gradient' ? multiGradientMode : !multiGradientMode)
                          ? 'paint-type active'
                          : 'paint-type'
                      }
                      onClick={() => applyMultiFillType(type)}
                    >
                      {type === 'solid' ? 'Solid' : 'Gradient'}
                    </button>
                  ))}
                </div>
              ) : null}
              {multiGradientMode ? (
                <>
                  <div className="paint-row">
                    <span className="paint-swatch" title="Fill preview">
                      <span
                        className="paint-swatch-chip"
                        style={{ background: paintSwatchCss(seedGradient) }}
                      />
                    </span>
                    <MixedNumberField
                      value={
                        commonGradientOpacity === null
                          ? null
                          : Math.round(commonGradientOpacity * 100)
                      }
                      label="Fill opacity"
                      scrubLabel="Change fill"
                      suffix="%"
                      min={0}
                      max={100}
                      step={1}
                      onCommit={(percent) =>
                        applyMultiGradient({ ...seedGradient, opacity: percent / 100 }, percent / 100)
                      }
                    />
                    <button
                      type="button"
                      className="paint-remove"
                      title="Remove fill"
                      aria-label="Remove fill"
                      onClick={removeMultiFill}
                    >
                      <TrashIcon size={15} />
                    </button>
                  </div>
                  <GradientEditor
                    paint={seedGradient}
                    size={multiBounds ?? { width: 100, height: 100 }}
                    onChange={(next) => applyMultiGradient(next)}
                  />
                  {gradientUniform ? null : (
                    <span className="muted">
                      Mixed gradients — every edit applies to all selected layers.
                    </span>
                  )}
                </>
              ) : (
                <>
                  <div className="paint-row">
                    <ColorSwatchPicker
                      hex={hexForPicker(commonFillColor ?? '#000000')}
                      swatch={
                        commonFillColor === null
                          ? undefined
                          : paintCss({ color: commonFillColor, opacity: commonFillOpacity ?? 1 })
                      }
                      isMixed={commonFillColor === null}
                      label="Fill colour"
                      onColor={applyMultiFill}
                    />
                    <EyedropperButton onPick={applyMultiFill} />
                    <HexField
                      value={commonFillColor === null ? '' : hexForPicker(commonFillColor)}
                      label="Fill hex"
                      onCommit={applyMultiFill}
                    />
                    {fillEntries.every((entry) => entry.node.type === 'text') ? null : (
                      <MixedNumberField
                        value={commonFillOpacity === null ? null : Math.round(commonFillOpacity * 100)}
                        label="Fill opacity"
                        scrubLabel="Change fill"
                        suffix="%"
                        min={0}
                        max={100}
                        step={1}
                        onCommit={applyMultiFillOpacity}
                      />
                    )}
                  </div>
                  {commonFillColor === null ? (
                    <span className="muted">Mixed fills — pick a colour to apply it to all.</span>
                  ) : null}
                </>
              )}
            </section>
          )}
          {strokeEntries.length === 0 ? null : (
            <section className="insp-section inspector-design-only">
              <div className={`insp-row${strokedEntries.length === 0 ? ' is-empty-head' : ''}`}>
                <span className="insp-label">{ed.inspStroke}</span>
                {strokedEntries.length === 0 ? (
                  <button
                    type="button"
                    className="insp-inline-add"
                    onClick={() => applyMultiStroke({})}
                  >
                    <PlusIcon size={12} />
                    <span>{ed.inspAddStroke}</span>
                  </button>
                ) : (
                  <span className="insp-num">
                    {commonStrokeWidth === null ? ed.inspMixed : `${round(commonStrokeWidth)} px`}
                  </span>
                )}
              </div>
              {strokedEntries.length === 0 ? null : (
                <div className="paint-row">
                  <ColorSwatchPicker
                    hex={hexForPicker(commonStrokeColor ?? '#000000')}
                    swatch={
                      commonStrokeColor === null
                        ? undefined
                        : strokeCss({ ...DEFAULT_STROKE, color: commonStrokeColor })
                    }
                    isMixed={commonStrokeColor === null}
                    label="Stroke colour"
                    onColor={(hex) => applyMultiStroke({ color: hex })}
                  />
                  <EyedropperButton onPick={(hex) => applyMultiStroke({ color: hex })} />
                  <HexField
                    value={commonStrokeColor === null ? '' : hexForPicker(commonStrokeColor)}
                    label="Stroke hex"
                    onCommit={(hex) => applyMultiStroke({ color: hex })}
                  />
                  <MixedNumberField
                    value={commonStrokeWidth === null ? null : round(commonStrokeWidth)}
                    label="Stroke width"
                    scrubLabel="Change stroke"
                    suffix="px"
                    min={0.1}
                    max={200}
                    step={0.5}
                    onCommit={(width) => applyMultiStroke({ width })}
                  />
                </div>
              )}
            </section>
          )}
        </div>
      </aside>
      </ScrubBatchContext.Provider>
    );
  }

  if (node === undefined) {
    return (
      <ScrubBatchContext.Provider value={scrubBatch}>
        <aside
          className="panel panel-right inspector-panel"
          data-inspector-tab={ecoMotionStyleMode ? 'design' : activeTab}
          data-ecomotion-style={ecoMotionStyleMode ? 'true' : undefined}
        >
          <InspectorTabs
            active={activeTab}
            hasPrototypeSignal={hasPrototypeSignal}
            onChange={setActiveTab}
            onCollapse={ecoMotionStyleMode ? undefined : onCollapse}
          />
          {activeTab === 'prototype' ? (
            <div className="panel-body">
              <PrototypePanel
                store={store}
                selection={selection}
                selectedInteractionId={resolvedInteractionId}
                onSelectInteraction={handleSelectInteraction}
                onSelectNodes={onSelect}
                onPlayFlow={onPlayFlow}
                activeMotionNodeId={activeMotionNodeId}
                activeMotionClipId={activeMotionClipId}
                onEditMotion={onEditMotion}
                onSelectMotionClip={onSelectMotionClip}
                onOpenEcoFlow={onOpenEcoFlow}
              />
            </div>
          ) : activeTool === 'frame' && onInsertFramePreset !== undefined ? (
            <div
              className="panel-body insp-frame-presets"
              data-testid="inspector-frame-presets"
              onWheel={(e) => e.stopPropagation()}
            >
              <div className="insp-frame-presets-head">
                <p className="insp-frame-presets-title">Frame</p>
                <p className="muted">Pick a device size to add beside the canvas, or drag directly on canvas to wrap layers.</p>
              </div>
              {FRAME_PRESET_GROUPS.map((group) => (
                <section key={group.id} className="insp-section insp-frame-group">
                  <div className="insp-row">
                    <span className="insp-label">{group.label}</span>
                  </div>
                  <div className="insp-frame-list">
                    {group.presets.map((preset) => {
                      const ratio = preset.width / Math.max(1, preset.height);
                      const tw = ratio >= 1 ? 14 : Math.max(6, Math.round(14 * ratio));
                      const th = ratio >= 1 ? Math.max(6, Math.round(14 / ratio)) : 14;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className="frame-preset-row insp-frame-preset-row"
                          data-testid={`inspector-frame-preset-${preset.id}`}
                          aria-label={`Add ${preset.name} frame ${preset.width} by ${preset.height}`}
                          onClick={() => onInsertFramePreset(preset)}
                        >
                          <span className="frame-preset-thumb-box" aria-hidden="true">
                            <span className="frame-preset-thumb" style={{ width: tw, height: th }} />
                          </span>
                          <span className="frame-preset-name">{preset.name}</span>
                          <span className="frame-preset-dims">{`${preset.width} × ${preset.height}`}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="panel-empty" dir={edDir}>
              <p className="panel-empty-title">{ed.inspNoLayer}</p>
              <p className="muted">{ed.inspNoLayerHint}</p>
              <div className="panel-empty-keys" aria-hidden="true">
                <span><kbd>V</kbd> {ed.inspKeySelect}</span>
                <span><kbd>K</kbd> {ed.inspKeyScale}</span>
                <span><kbd>F</kbd> {ed.inspKeyFrame}</span>
                <span><kbd>T</kbd> {ed.inspKeyText}</span>
              </div>
            </div>
          )}
        </aside>
      </ScrubBatchContext.Provider>
    );
  }

  const component = componentForRoot(doc.components, node.id);
  const instanceRootId = store.getInstanceRootId(node.id);
  const instanceRoot = instanceRootId === undefined ? undefined : doc.nodes[instanceRootId];
  const instanceComponent =
    instanceRoot?.instanceOf === undefined ? undefined : doc.components[instanceRoot.instanceOf];
  const instanceOverrideCount =
    instanceRootId === undefined ? 0 : store.getInstanceOverrideCount(instanceRootId);
  const instanceStructureStatus =
    instanceRootId === undefined ? undefined : store.getInstanceStructureStatus(instanceRootId);
  const variables = doc.variables;
  const rawFill = nodeFill(node);
  const fillBindingKey: 'fill.color' | 'text.color' = node.type === 'text' ? 'text.color' : 'fill.color';
  const fill =
    rawFill === null
      ? null
      : rawFill.type === 'gradient'
        ? // A gradient has no single colour token to resolve — its overall
          // opacity still honours the fill.opacity binding, exactly like a
          // solid's does.
          {
            ...rawFill,
            opacity:
              node.type === 'text'
                ? rawFill.opacity
                : Math.max(
                    0,
                    Math.min(
                      1,
                      resolveNumberBinding(
                        variables,
                        node.variableBindings,
                        'fill.opacity',
                        rawFill.opacity,
                      ),
                    ),
                  ),
          }
        : {
            ...rawFill,
            color: resolveColorBinding(variables, node.variableBindings, fillBindingKey, rawFill.color),
            opacity:
              node.type === 'text'
                ? rawFill.opacity
                : Math.max(
                    0,
                    Math.min(
                      1,
                      resolveNumberBinding(
                        variables,
                        node.variableBindings,
                        'fill.opacity',
                        rawFill.opacity,
                      ),
                    ),
                  ),
          };
  const rawStroke = primaryStroke(node.strokes);
  const stroke =
    rawStroke === null
      ? null
      : {
          ...rawStroke,
          color: resolveColorBinding(variables, node.variableBindings, 'stroke.color', rawStroke.color),
          width: Math.max(
            0,
            resolveNumberBinding(variables, node.variableBindings, 'stroke.width', rawStroke.width),
          ),
        };
  const effectiveOpacity = Math.max(
    0,
    Math.min(1, resolveNumberBinding(variables, node.variableBindings, 'opacity', node.opacity)),
  );
  const needsDestructiveSyncConfirm =
    instanceStructureStatus?.reasons.some(
      (reason) => reason === 'local-structural-override' || reason === 'orphan-clone',
    ) === true;
  const syncInstance = (policy: StructuralConflictPolicy, confirmed = false): void => {
    if (policy === 'remove-source-match' && needsDestructiveSyncConfirm && !confirmed) {
      setPendingSyncNodeId(node.id);
      return;
    }
    setPendingSyncNodeId(null);
    onSyncInstanceStructure(node.id, policy);
  };
  const degrees = round(node.rotation * DEG);
  // Groups paint nothing, and a line's ink *is* its stroke: neither offers a
  // Fill section that could not change a single pixel. Every other type does —
  // for text that section *is* its colour, the way Figma presents it.
  const showFill = node.type !== 'group' && node.type !== 'line' && node.type !== 'image';
  // Shapes with a real fill area can carry a gradient; text ink, a line's
  // stroke and image pixels stay solid until the paint stack lands.
  const gradientCapable =
    node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse' || node.type === 'path';
  const showStroke = node.type !== 'group';
  // Glyphs have no two sides to pick, and a line is the segment itself.
  const showStrokeAlign = showStroke && node.type !== 'line' && node.type !== 'text';
  const showCornerRadius = node.type === 'rect' || node.type === 'frame' || node.type === 'image';
  const cornerRadiusMax = showCornerRadius ? maxCornerRadius(doc.nodes, node.id) : 0;
  const cornerRadiusValue = Math.max(
    0,
    Math.min(
      cornerRadiusMax,
      node.cornerRadius,
    ),
  );
  const independentCorners = showCornerRadius && node.cornerRadii !== undefined;
  const perCorner: readonly [number, number, number, number] | null =
    independentCorners && node.cornerRadii !== undefined
      ? [
          Math.min(cornerRadiusMax, Math.max(0, node.cornerRadii[0] ?? 0)),
          Math.min(cornerRadiusMax, Math.max(0, node.cornerRadii[1] ?? 0)),
          Math.min(cornerRadiusMax, Math.max(0, node.cornerRadii[2] ?? 0)),
          Math.min(cornerRadiusMax, Math.max(0, node.cornerRadii[3] ?? 0)),
        ]
      : null;
  const setPerCorner = (index: 0 | 1 | 2 | 3, value: number): void => {
    const base = perCorner ?? [0, 0, 0, 0];
    const next: [number, number, number, number] = [base[0] ?? 0, base[1] ?? 0, base[2] ?? 0, base[3] ?? 0];
    next[index] = clampCornerRadius(doc.nodes, node.id, value);
    applyCornerRadius(node.id, { cornerRadii: next }, 'Change corner radius');
  };
  const toggleIndependentCorners = (): void => {
    if (independentCorners) {
      // Collapsing back to one value: the four corners average into it.
      const radii = perCorner ?? [0, 0, 0, 0];
      const average = Math.round(
        ((radii[0] ?? 0) + (radii[1] ?? 0) + (radii[2] ?? 0) + (radii[3] ?? 0)) / 4,
      );
      applyCornerRadius(
        node.id,
        { cornerRadius: average, cornerRadii: undefined },
        'Uniform corner radius',
      );
      return;
    }
    const seeded: [number, number, number, number] = [
      cornerRadiusValue,
      cornerRadiusValue,
      cornerRadiusValue,
      cornerRadiusValue,
    ];
    applyCornerRadius(node.id, { cornerRadii: seeded }, 'Independent corners');
  };
  const strokeLabel = node.type === 'line' ? 'Line' : 'Stroke';

  const unbind = (key: VariableBindingKey): void => {
    if (node.variableBindings?.[key] !== undefined) store.unbindVariable(node.id, key);
  };
  const createAndBind = (
    key: VariableBindingKey,
    type: VariableType,
    value: string | number,
    rawName: string,
  ): string | null => {
    const name = rawName.trim();
    if (name.length === 0) return 'Variable name cannot be empty';
    try {
      store.transact('Create and bind variable', () => {
        const variable = store.createVariable({ name, type, value });
        store.bindVariable(node.id, key, variable.id);
      });
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : 'Could not create variable';
    }
  };

  const applyLayoutField = (
    patch: NodePatch,
    label: string,
    unbindKeys: readonly VariableBindingKey[] = [],
  ): void => {
    applyLayout(node.id, patch, label, unbindKeys);
  };
  const setLayoutBinding = (key: VariableBindingKey, variableId: string | null): void => {
    if (variableId === null) store.unbindVariable(node.id, key, `Unbind ${key}`);
    else store.bindVariable(node.id, key, variableId, `Bind ${key}`);
  };
  const updateLayoutVariable = (id: string, value: VariablePrimitive): void => {
    store.updateVariable(id, { value }, 'Change layout variable');
  };

  const setSolidFill = (next: SolidPaint | null): void => {
    unbind(fillBindingKey);
    if (node.type !== 'text') unbind('fill.opacity');
    applyPaint(node.id, nodeFillPatch(node, next), 'Change fill');
  };
  const setGradientFill = (next: GradientPaint | null): void => {
    // Gradient edits deliberately keep variable bindings: `fill.opacity`
    // still drives the gradient's overall opacity, and unbinding on every
    // stop drag would silently destroy the token link.
    if (next === null && fill !== null && fill.type === 'gradient') {
      // Removing a gradient keeps it for the next Gradient switch (v42).
      rememberLastGradient(node.id, fill);
    }
    applyPaint(node.id, nodeFillPatch(node, next), 'Change fill');
  };
  /** Solid ↔ gradient conversion, pixel-safe both directions. */
  const convertFill = (type: 'solid' | 'gradient'): void => {
    if (fill === null || fill.type === type) return;
    if (type === 'gradient' && fill.type === 'solid') {
      // v42 — a Solid→Gradient switch restores the gradient this layer had
      // before its last Solid switch; a fresh seed only when nothing is kept.
      const remembered = lastGradientRef.current.get(node.id);
      setGradientFill(
        remembered ? { ...remembered, opacity: fill.opacity } : gradientFromSolid(fill),
      );
    } else if (type === 'solid' && fill.type === 'gradient') {
      rememberLastGradient(node.id, fill);
      setSolidFill(solidFromPaint(fill));
    }
  };
  const setStroke = (next: Stroke | null): void => {
    unbind('stroke.color');
    unbind('stroke.width');
    // A line's box tracks its ink: re-thickening the stroke re-thickens the
    // frame too, pinned on the segment's centreline, so handles and the
    // selection outline stay on the band instead of sinking into it.
    if (node.type === 'line' && next !== null && stroke !== null) {
      const box = lineBoxForStroke(node.size, stroke.width, next.width);
      applyPaint(
        node.id,
        {
          strokes: withPrimaryStroke(node.strokes, next),
          size: { width: node.size.width, height: box.height },
          position: { x: node.position.x, y: node.position.y + box.dy },
        },
        'Change line',
      );
      return;
    }
    applyPaint(
      node.id,
      { strokes: withPrimaryStroke(node.strokes, next) },
      node.type === 'line' ? 'Change line' : 'Change stroke',
    );
  };

  const nodeEffects = node.effects;
  const shadowEffect = nodeEffects?.dropShadow;
  const blurEffect = nodeEffects?.layerBlur;
  const setNodeEffects = (next: NodeEffects | undefined, label: string): void => {
    store.setEffects(node.id, next, label);
  };
  const updateShadowEffect = (patch: Partial<DropShadowEffect>, label: string): void => {
    const base = shadowEffect ?? DEFAULT_DROP_SHADOW;
    setNodeEffects(
      { ...nodeEffects, dropShadow: { ...base, ...patch } },
      label,
    );
  };
  const removeShadowEffect = (): void => {
    const rest: NodeEffects = { ...nodeEffects, dropShadow: undefined };
    const empty =
      rest.dropShadow === undefined && rest.layerBlur === undefined && rest.backgroundBlur === undefined;
    setNodeEffects(empty ? undefined : rest, 'Remove drop shadow');
  };
  const updateBlurEffect = (patch: Partial<LayerBlurEffect>, label: string): void => {
    const base = blurEffect ?? DEFAULT_LAYER_BLUR;
    setNodeEffects(
      { ...nodeEffects, layerBlur: { ...base, ...patch } },
      label,
    );
  };
  const removeBlurEffect = (): void => {
    const rest: NodeEffects = { ...nodeEffects, layerBlur: undefined };
    const empty =
      rest.dropShadow === undefined && rest.layerBlur === undefined && rest.backgroundBlur === undefined;
    setNodeEffects(empty ? undefined : rest, 'Remove layer blur');
  };
  const backgroundBlurEffect = nodeEffects?.backgroundBlur;
  const updateBackgroundBlurEffect = (patch: Partial<BackgroundBlurEffect>, label: string): void => {
    const base = backgroundBlurEffect ?? DEFAULT_BACKGROUND_BLUR;
    setNodeEffects(
      { ...nodeEffects, backgroundBlur: { ...base, ...patch } },
      label,
    );
  };
  const removeBackgroundBlurEffect = (): void => {
    const rest: NodeEffects = { ...nodeEffects, backgroundBlur: undefined };
    const empty =
      rest.dropShadow === undefined && rest.layerBlur === undefined && rest.backgroundBlur === undefined;
    setNodeEffects(empty ? undefined : rest, 'Remove background blur');
  };
  /** True when the shape can host a glass pass and owns a shape fill. */
  const glassCapable = GLASS_NODE_TYPES.has(node.type) && node.type !== 'image';
  /**
   * Lowers an opaque fill to the seed opacity so the glass reads through.
   * Raw store calls (no batching hook) so callers keep one undo step.
   */
  const applyGlassSeedFill = (label: string): void => {
    if (fill === null) return;
    if (node.variableBindings?.['fill.opacity'] !== undefined) {
      store.unbindVariable(node.id, 'fill.opacity');
    }
    store.update(node.id, nodeFillPatch(node, { ...fill, opacity: GLASS_SEED_FILL_OPACITY }), label);
  };
  const fillHidesGlass = fill !== null && fill.opacity >= 0.999;
  /**
   * True when the fill still carries EXACTLY the translucency the glass seed
   * planted (and no binding took it over since): hiding the effect may then
   * put the fill back to opaque. A fill the user set to 30% by hand is
   * indistinguishable from a fresh seed — accepted, undoable, and rare.
   */
  const fillCarriesGlassSeed =
    fill !== null &&
    Math.abs(fill.opacity - GLASS_SEED_FILL_OPACITY) < 1e-6 &&
    node.variableBindings?.['fill.opacity'] === undefined;
  /** Restores an untouched seed fill to fully opaque — the plain, pre-glass look. */
  const restoreGlassSeedFill = (label: string): void => {
    if (fill === null) return;
    store.update(node.id, nodeFillPatch(node, { ...fill, opacity: 1 }), label);
  };
  /**
   * v40: the Hidden/Visible toggle now switches the WHOLE glass look, not just
   * the blur pass. Hiding returns the shape to its normal state — the seeded
   * translucent fill goes back to opaque in the same undo step — because with
   * a smooth backdrop and a small radius the blur itself is nearly invisible,
   * and the tint alone read as "the effect is still on". Showing re-seeds an
   * opaque fill (mirroring the add flow) so the glass is actually visible.
   * Fills the user changed in between, on either side, are left untouched.
   */
  const toggleBackgroundBlurVisibility = (): void => {
    if (backgroundBlurEffect === undefined) return;
    const nextVisible = !backgroundBlurEffect.visible;
    const label = 'Toggle background blur';
    if (!nextVisible && glassCapable && fillCarriesGlassSeed) {
      store.transact(label, () => {
        store.setEffects(node.id, {
          ...nodeEffects,
          backgroundBlur: { ...backgroundBlurEffect, visible: false },
        });
        restoreGlassSeedFill(label);
      });
      return;
    }
    if (nextVisible && glassCapable && fillHidesGlass) {
      store.transact(label, () => {
        store.setEffects(node.id, {
          ...nodeEffects,
          backgroundBlur: { ...backgroundBlurEffect, visible: true },
        });
        applyGlassSeedFill(label);
      });
      return;
    }
    updateBackgroundBlurEffect({ visible: nextVisible }, label);
  };
  /**
   * v39.3: adding background blur on an opaque fill seeds the fill
   * translucent in the SAME undo step — the glass is visible immediately,
   * instead of looking like the effect did nothing.
   */
  const addBackgroundBlur = (): void => {
    const nextEffects: NodeEffects = {
      ...nodeEffects,
      backgroundBlur: { ...DEFAULT_BACKGROUND_BLUR },
    };
    if (!glassCapable || !fillHidesGlass) {
      setNodeEffects(nextEffects, 'Add background blur');
      return;
    }
    store.transact('Add background blur', () => {
      store.setEffects(node.id, nextEffects);
      applyGlassSeedFill('Add background blur');
    });
  };

  /** Apply a typography patch and re-fit auto-sized text while preserving its alignment anchor. */
  const setTextStyle = (patch: TextStylePatch, label = 'Change text style'): void => {
    if (node.type !== 'text') return;
    const fontFamily = patch.fontFamily ?? node.fontFamily;
    const fontSize = patch.fontSize ?? node.fontSize;
    const fontWeight = patch.fontWeight ?? node.fontWeight;
    const fontStyle = patch.fontStyle ?? node.fontStyle;
    const letterSpacing = patch.letterSpacing ?? node.letterSpacing;
    const lineHeight = patch.lineHeight ?? node.lineHeight;
    const paragraphSpacing = patch.paragraphSpacing ?? node.paragraphSpacing;
    const textTransform = patch.textTransform ?? node.textTransform;
    const verticalAlign = patch.verticalAlign ?? node.verticalAlign;
    const verticalTrim = patch.verticalTrim ?? node.verticalTrim;
    const textDirection = patch.textDirection ?? node.textDirection;
    const textAlign = patch.textAlign ?? node.textAlign;
    const autoSize = patch.autoSize ?? node.autoSize;
    const measure = createTextMeasure({
      fontFamily,
      fontSize,
      fontWeight,
      fontStyle,
      letterSpacing,
    });
    const fontMetrics = measureTextFontMetrics({
      fontFamily,
      fontSize,
      fontWeight,
      fontStyle,
    });
    const laid = layoutText({
      text: node.text,
      fontSize,
      lineHeight,
      autoSize,
      boxSize: node.size,
      measure,
      fontMetrics,
      letterSpacing,
      paragraphSpacing,
      textTransform,
      verticalAlign,
      verticalTrim,
      textDirection,
    });
    const fitted = laid.fittedSize;
    const sizeChanged =
      autoSize !== 'fixed' &&
      (Math.abs(fitted.width - node.size.width) > 1e-6 ||
        Math.abs(fitted.height - node.size.height) > 1e-6);
    let positionPatch: { position?: { x: number; y: number } } = {};
    if (sizeChanged) {
      const anchored = computeAnchoredTextPosition(
        {
          position: node.position,
          size: node.size,
          rotation: node.rotation,
          textAlign,
          verticalAlign,
          autoSize,
        },
        fitted,
      );
      if (
        Math.abs(anchored.x - node.position.x) > 1e-6 ||
        Math.abs(anchored.y - node.position.y) > 1e-6
      ) {
        positionPatch = { position: { x: round3(anchored.x), y: round3(anchored.y) } };
      }
    }
    const resized = sizeChanged ? { size: fitted, ...positionPatch } : {};
    applyPaint(node.id, { ...patch, ...resized }, label);
  };

  return (
    <ScrubBatchContext.Provider value={scrubBatch}>
      <aside
        className="panel panel-right inspector-panel"
        data-inspector-tab={ecoMotionStyleMode ? 'design' : activeTab}
        data-ecomotion-style={ecoMotionStyleMode ? 'true' : undefined}
      >
        <InspectorTabs
          active={activeTab}
          hasPrototypeSignal={hasPrototypeSignal}
          meta={formatNodeType(node.type)}
          onChange={setActiveTab}
          onCollapse={ecoMotionStyleMode ? undefined : onCollapse}
        />

      <div className="panel-body">
        {activeTab === 'prototype' ? (
          <PrototypePanel
            store={store}
            selection={selection}
            selectedInteractionId={resolvedInteractionId}
            onSelectInteraction={handleSelectInteraction}
            onSelectNodes={onSelect}
            onPlayFlow={onPlayFlow}
            activeMotionNodeId={activeMotionNodeId}
            activeMotionClipId={activeMotionClipId}
            onEditMotion={onEditMotion}
            onSelectMotionClip={onSelectMotionClip}
            onOpenEcoFlow={onOpenEcoFlow}
          />
        ) : null}

        <section className="insp-section insp-identity-section inspector-design-only">
          <div className="insp-identity-bar">
            <input
              id="insp-name"
              className="insp-name-inline"
              aria-label={ed.inspLayerName}
              value={node.name}
              onChange={(event) => store.setName(node.id, event.target.value)}
            />
            <div className="insp-identity-actions">
              <button
                type="button"
                className={`insp-icon-btn${!node.visible ? ' is-toggled' : ''}`}
                aria-pressed={node.visible}
                aria-label={ed.inspToggleVis}
                title={ed.inspToggleVis}
                onClick={() => store.setVisible(node.id, !node.visible)}
              >
                {node.visible ? <EyeIcon size={14} /> : <EyeOffIcon size={14} />}
              </button>
              <button
                type="button"
                className={`insp-icon-btn${node.locked ? ' is-toggled' : ''}`}
                aria-pressed={node.locked}
                aria-label={ed.inspToggleLock}
                title={ed.inspToggleLock}
                onClick={() => store.setLocked(node.id, !node.locked)}
              >
                {node.locked ? <LockIcon size={14} /> : <UnlockIcon size={14} />}
              </button>
              <button
                type="button"
                className="insp-icon-btn is-danger-hover"
                aria-label={ed.inspDeleteLayer}
                title={`${ed.inspDeleteLayer} (Del)`}
                onClick={() => onDelete([node.id])}
              >
                <TrashIcon size={14} />
              </button>
            </div>
          </div>
        </section>

        {/* v53.1 (review P0-3): alignment of an in-flow Auto Layout child is
            owned by its container — the buttons would look alive but write
            nothing, so the section hides entirely instead of lying. */}
        {(() => {
          const alignParent = node.parent === null ? undefined : doc.nodes[node.parent];
          const inFlowChild =
            isAutoLayoutFrame(alignParent) && effectiveLayoutPositioning(node) === 'auto';
          return !inFlowChild && canPlanAlignment(doc.nodes, [node.id], 'align-left');
        })() ? (
          <section className="insp-section insp-align-section inspector-design-only">
            <div className="align-strip align-strip-single" role="group" aria-label="Align in parent">
              {ALIGN_ONLY_ACTIONS.map(({ operation, label, kind }) => {
                const locLabel = localizedAlignLabel(ed, operation, label);
                return (
                <button
                  key={operation}
                  type="button"
                  className="align-icon-btn"
                  aria-label={`${locLabel} in parent`}
                  title={`${locLabel} in parent`}
                  onClick={() => onAlign(operation)}
                >
                  <AlignIcon kind={kind} size={15} />
                </button>
                );
              })}
            </div>
          </section>
        ) : null}

        {instanceComponent !== undefined || component !== undefined ? (
          <section className="insp-section component-section inspector-design-only">
            <div className="insp-row">
              <span className="insp-label">{ed.inspComponent}</span>
              {instanceComponent === undefined && component === undefined ? null : (
                <span className="badge">{instanceComponent === undefined ? 'Main' : 'Instance'}</span>
              )}
            </div>
          {instanceComponent !== undefined ? (
            <>
              <div className="component-name" title={instanceComponent.id}>
                {instanceComponent.name}
              </div>
              {instanceStructureStatus === undefined ? null : (
                <div
                  className={`instance-structure-status ${
                    instanceStructureStatus.status === 'in-sync' ? 'is-in-sync' : 'is-out-of-sync'
                  }`}
                  role="status"
                >
                  <span>
                    Structure: {instanceStructureStatus.status === 'in-sync' ? 'In sync' : 'Out of sync'}
                  </span>
                  {instanceStructureStatus.status === 'out-of-sync' ? (
                    <span className="muted">
                      {STRUCTURE_REASON_LABELS[instanceStructureStatus.reasons[0] ?? ''] ?? 'Needs review'}
                    </span>
                  ) : null}
                </div>
              )}
              {instanceStructureStatus?.status === 'out-of-sync' ? (
                <div className="instance-structure-actions">
                  {pendingSyncNodeId === node.id ? (
                    <div className="instance-sync-confirm" role="alert">
                      <span className="instance-sync-confirm-text">
                        Syncing removes local structural changes or orphan layers. Continue?
                      </span>
                      <div className="instance-sync-confirm-actions">
                        <button
                          type="button"
                          className="component-create"
                          aria-label="Confirm sync to main component"
                          onClick={() => syncInstance('remove-source-match', true)}
                        >
                          Confirm sync
                        </button>
                        <button
                          type="button"
                          className="component-create component-keep-local"
                          aria-label="Cancel sync"
                          onClick={() => setPendingSyncNodeId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="component-create"
                      aria-label="Sync to main component"
                      onClick={() => syncInstance('remove-source-match')}
                    >
                      Sync to main component
                    </button>
                  )}
                  <button
                    type="button"
                    className="component-create component-keep-local"
                    aria-label="Keep local structure"
                    onClick={() => syncInstance('keep-local')}
                  >
                    Keep local
                  </button>
                </div>
              ) : null}
              {instanceOverrideCount > 0 ? (
                <button
                  type="button"
                  className="component-create component-reset"
                  aria-label="Reset instance overrides"
                  onClick={() => onResetInstanceOverrides(node.id)}
                >
                  Reset {instanceOverrideCount} override{instanceOverrideCount === 1 ? '' : 's'}
                </button>
              ) : null}
            </>
          ) : component === undefined ? null : (
            <>
              <div className="component-name" title={component.id}>
                {component.name}
              </div>
              <button
                type="button"
                className="component-create"
                aria-label="Create instance"
                onClick={() => onCreateInstance(node.id)}
              >
                Create instance
              </button>
            </>
          )}
          </section>
        ) : null}

        <section className="insp-section inspector-design-only">
          <span className="insp-label">{ed.inspLayout}</span>
          {(() => {
            const parentNode = node.parent === null ? undefined : doc.nodes[node.parent];
            const inAutoParent = isAutoLayoutFrame(parentNode);
            // v53.1 (review P0-1): for an in-flow Auto Layout child the
            // position is owned by the container, so X/Y are read-only
            // instead of editable-but-ignored ("lying field").
            const inFlow = inAutoParent && effectiveLayoutPositioning(node) === 'auto';
            const positionHint = inFlow
              ? 'Position is controlled by the parent Auto Layout container'
              : undefined;
            return (
              <>
                <div className="insp-grid">
                  <div className="insp-cell">
                    <span className="insp-axis">X</span>
                    <NumberField
                      value={round(node.position.x)}
                      label="Position X"
                      scrubLabel="Move"
                      min={-1000000}
                      max={1000000}
                      step={1}
                      disabled={inFlow}
                      {...(inFlow ? { title: positionHint } : {})}
                      onCommit={(x) => store.setPosition(node.id, { x, y: node.position.y }, 'Move')}
                    />
                  </div>
                  <div className="insp-cell">
                    <span className="insp-axis">Y</span>
                    <NumberField
                      value={round(node.position.y)}
                      label="Position Y"
                      scrubLabel="Move"
                      min={-1000000}
                      max={1000000}
                      step={1}
                      disabled={inFlow}
                      {...(inFlow ? { title: positionHint } : {})}
                      onCommit={(y) => store.setPosition(node.id, { x: node.position.x, y }, 'Move')}
                    />
                  </div>
                  <div className="insp-cell">
                    <span className="insp-axis">W</span>
                    <NumberField
                      value={round(node.size.width)}
                      label="Width"
                      scrubLabel="Resize"
                      min={MIN_RESIZE_SIZE}
                      max={1000000}
                      step={1}
                      onCommit={(width) => {
                        if (node.type === 'text' && node.autoSize !== 'fixed') {
                          const nextAuto: TextAutoSize = 'auto-height';
                          const measure = createTextMeasure({
                            fontFamily: node.fontFamily,
                            fontSize: node.fontSize,
                            fontWeight: node.fontWeight,
                            fontStyle: node.fontStyle,
                            letterSpacing: node.letterSpacing,
                          });
                          const fontMetrics = measureTextFontMetrics({
                            fontFamily: node.fontFamily,
                            fontSize: node.fontSize,
                            fontWeight: node.fontWeight,
                            fontStyle: node.fontStyle,
                          });
                          const laid = layoutText({
                            text: node.text,
                            fontSize: node.fontSize,
                            lineHeight: node.lineHeight,
                            autoSize: nextAuto,
                            boxSize: { width, height: node.size.height },
                            measure,
                            fontMetrics,
                            letterSpacing: node.letterSpacing,
                            paragraphSpacing: node.paragraphSpacing,
                            textTransform: node.textTransform,
                            verticalAlign: node.verticalAlign,
                            verticalTrim: node.verticalTrim,
                            textDirection: node.textDirection,
                          });
                          const nextSize = { width, height: laid.fittedSize.height };
                          const nextPos = computeAnchoredTextPosition(
                            { ...node, autoSize: nextAuto },
                            nextSize,
                          );
                          store.update(
                            node.id,
                            {
                              autoSize: nextAuto,
                              size: nextSize,
                              position: { x: round3(nextPos.x), y: round3(nextPos.y) },
                            },
                            'Resize',
                          );
                          return;
                        }
                        store.setSize(node.id, { width, height: node.size.height }, 'Resize');
                      }}
                    />
                  </div>
                  <div className="insp-cell">
                    <span className="insp-axis">H</span>
                    <NumberField
                      value={round(node.size.height)}
                      label="Height"
                      scrubLabel="Resize"
                      min={MIN_RESIZE_SIZE}
                      max={1000000}
                      step={1}
                      onCommit={(height) => {
                        if (node.type === 'text' && node.autoSize !== 'fixed') {
                          store.update(
                            node.id,
                            {
                              autoSize: 'fixed',
                              size: { width: node.size.width, height },
                            },
                            'Resize',
                          );
                          return;
                        }
                        store.setSize(node.id, { width: node.size.width, height }, 'Resize');
                      }}
                    />
                  </div>
                  <div className="insp-cell" title="Rotation">
                    <span className="insp-axis-icon"><RotationIcon size={13} /></span>
                    <NumberField
                      value={degrees}
                      label="Rotation"
                      scrubLabel="Rotate"
                      suffix="°"
                      min={-180}
                      max={180}
                      step={1}
                      onCommit={(value) => store.setRotation(node.id, value / DEG)}
                    />
                  </div>
                  {onFlip !== undefined && !(node.type === 'frame' && node.isArtboard) ? (
                    <div className="insp-flip-group" role="group" aria-label="Flip layer">
                      <button
                        type="button"
                        className="insp-flip-btn"
                        aria-label={ed.inspFlipH}
                        title={`${ed.inspFlipH} (Shift+H)`}
                        onClick={() => onFlip('horizontal')}
                      >
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path d="M8 2.5v11" stroke="currentColor" strokeWidth="1.25" strokeDasharray="1.6 1.6" />
                          <path d="M6 4.5 2.5 8 6 11.5V4.5Z" fill="currentColor" />
                          <path d="M10 4.5 13.5 8 10 11.5V4.5Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="insp-flip-btn"
                        aria-label={ed.inspFlipV}
                        title={`${ed.inspFlipV} (Shift+V)`}
                        onClick={() => onFlip('vertical')}
                      >
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path d="M2.5 8h11" stroke="currentColor" strokeWidth="1.25" strokeDasharray="1.6 1.6" />
                          <path d="M4.5 6 8 2.5 11.5 6H4.5Z" fill="currentColor" />
                          <path d="M4.5 10 8 13.5 11.5 10H4.5Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
                        </svg>
                      </button>
                    </div>
                  ) : null}
                  {degrees !== 0 ? (
                    <button
                      type="button"
                      className="insp-reset-chip"
                      aria-label="Reset rotation"
                      title="Reset rotation to 0°"
                      onClick={() => store.setRotation(node.id, 0)}
                    >
                      Reset 0°
                    </button>
                  ) : null}
                </div>
                {inFlow ? (
                  <span className="muted" style={{ display: 'block', marginTop: 6 }}>
                    Position follows the parent container layout.
                  </span>
                ) : null}
                {(() => {
                  // v53.1 (review P1): ONE home for sizing — right under the
                  // W/H fields it governs. Replaces the old "Container
                  // width/height" rows, the child Width/Height sizing rows,
                  // and the text "Width mode" pills.
                  const hSizing = effectiveHorizontalSizing(node, parentNode);
                  const vSizing = effectiveVerticalSizing(node, parentNode);
                  const canHug = isAutoLayoutFrame(node) || node.type === 'text';
                  const showSegs =
                    isAutoLayoutFrame(node) || node.type === 'text' || inAutoParent;
                  if (!showSegs) return null;

                  const refitTextSizing = (
                    axisPatch: {
                      layoutSizingHorizontal?: LayoutSizing;
                      layoutSizingVertical?: LayoutSizing;
                      layoutWidthPercent?: number;
                      layoutHeightPercent?: number;
                    },
                    nextAuto: TextAutoSize,
                    label: string,
                  ): void => {
                    if (node.type !== 'text') return;
                    const measure = createTextMeasure({
                      fontFamily: node.fontFamily,
                      fontSize: node.fontSize,
                      fontWeight: node.fontWeight,
                      fontStyle: node.fontStyle,
                      letterSpacing: node.letterSpacing,
                    });
                    const fontMetrics = measureTextFontMetrics({
                      fontFamily: node.fontFamily,
                      fontSize: node.fontSize,
                      fontWeight: node.fontWeight,
                      fontStyle: node.fontStyle,
                    });
                    const laid = layoutText({
                      text: node.text,
                      fontSize: node.fontSize,
                      lineHeight: node.lineHeight,
                      autoSize: nextAuto,
                      boxSize: node.size,
                      measure,
                      fontMetrics,
                      letterSpacing: node.letterSpacing,
                      paragraphSpacing: node.paragraphSpacing,
                      textTransform: node.textTransform,
                      verticalAlign: node.verticalAlign,
                      verticalTrim: node.verticalTrim,
                      textDirection: node.textDirection,
                    });
                    const fitted = laid.fittedSize;
                    const sizeChanged =
                      nextAuto !== 'fixed' &&
                      (Math.abs(fitted.width - node.size.width) > 1e-6 ||
                        Math.abs(fitted.height - node.size.height) > 1e-6);
                    const nextPos = sizeChanged
                      ? computeAnchoredTextPosition({ ...node, autoSize: nextAuto }, fitted)
                      : null;
                    store.update(
                      node.id,
                      {
                        ...axisPatch,
                        autoSize: nextAuto,
                        ...(sizeChanged ? { size: fitted } : {}),
                        ...(nextPos === null
                          ? {}
                          : { position: { x: round3(nextPos.x), y: round3(nextPos.y) } }),
                      },
                      label,
                    );
                  };

                  const setHSizing = (next: LayoutSizing): void => {
                    const pctPatch =
                      next === 'percent' && node.layoutWidthPercent === undefined
                        ? { layoutWidthPercent: 50 }
                        : {};
                    if (node.type === 'text') {
                      const nextAuto: TextAutoSize =
                        next === 'hug'
                          ? 'auto-width'
                          : vSizing === 'hug'
                            ? 'auto-height'
                            : 'fixed';
                      refitTextSizing(
                        { layoutSizingHorizontal: next, ...pctPatch },
                        nextAuto,
                        'Change horizontal sizing',
                      );
                    } else {
                      store.update(
                        node.id,
                        { layoutSizingHorizontal: next, ...pctPatch },
                        'Change horizontal sizing',
                      );
                    }
                  };
                  const setVSizing = (next: LayoutSizing): void => {
                    const pctPatch =
                      next === 'percent' && node.layoutHeightPercent === undefined
                        ? { layoutHeightPercent: 50 }
                        : {};
                    if (node.type === 'text') {
                      const nextAuto: TextAutoSize =
                        hSizing === 'hug' && next === 'hug'
                          ? 'auto-width'
                          : next === 'hug'
                            ? 'auto-height'
                            : 'fixed';
                      refitTextSizing(
                        { layoutSizingVertical: next, ...pctPatch },
                        nextAuto,
                        'Change vertical sizing',
                      );
                    } else {
                      store.update(
                        node.id,
                        { layoutSizingVertical: next, ...pctPatch },
                        'Change vertical sizing',
                      );
                    }
                  };

                  const renderSeg = (
                    axis: 'W' | 'H',
                    current: LayoutSizing,
                    setter: (next: LayoutSizing) => void,
                  ) => {
                    const options: ReadonlyArray<{
                      readonly value: LayoutSizing;
                      readonly label: string;
                    }> = [
                      { value: 'fixed', label: 'Fixed' },
                      ...(canHug ? [{ value: 'hug' as const, label: 'Hug' }] : []),
                      ...(inFlow ? [{ value: 'fill' as const, label: 'Fill' }] : []),
                      ...(inFlow ? [{ value: 'percent' as const, label: '%' }] : []),
                    ];
                    return (
                      <div className="autolayout-sizing-row">
                        <span className="insp-axis">{axis}</span>
                        <div
                          className="seg"
                          style={{ marginTop: 0, flex: '1 1 auto' }}
                          role="group"
                          aria-label={axis === 'W' ? 'Horizontal sizing' : 'Vertical sizing'}
                        >
                          {options.map((option) => (
                            <button
                              key={option.value}
                              type="button"
                              className="seg-btn"
                              style={{ fontSize: 10.5, height: 22 }}
                              aria-pressed={current === option.value}
                              title={
                                option.value === 'fixed'
                                  ? 'Explicit size'
                                  : option.value === 'hug'
                                    ? 'Fit to content'
                                    : option.value === 'percent'
                                      ? 'Percentage of container width/height'
                                      : 'Fill the remaining container space'
                              }
                              onClick={() => setter(option.value)}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  };

                  const hasMinMax =
                    (node.minWidth ?? 0) > 0 ||
                    (node.minHeight ?? 0) > 0 ||
                    (node.maxWidth ?? 0) > 0 ||
                    (node.maxHeight ?? 0) > 0;
                  const showWPercent = inFlow && hSizing === 'percent';
                  const showHPercent = inFlow && vSizing === 'percent';
                  return (
                    <>
                      <div className="autolayout-sizing-rows">
                        {renderSeg('W', hSizing, setHSizing)}
                        {renderSeg('H', vSizing, setVSizing)}
                      </div>
                      {showWPercent || showHPercent ? (
                        <div className="insp-grid autolayout-percent-row">
                          {showWPercent ? (
                            <div className="insp-cell" title="Width percentage of container">
                              <span className="insp-axis">W %</span>
                              <NumberField
                                value={round(effectiveWidthPercent(node))}
                                label="Width percent"
                                scrubLabel="Change width percent"
                                suffix="%"
                                min={1}
                                max={100}
                                step={1}
                                onCommit={(val) =>
                                  applyLayout(
                                    node.id,
                                    { layoutWidthPercent: Math.max(1, Math.min(100, val)) },
                                    'Change width percent',
                                  )
                                }
                                onEditStart={() => layoutEdits.begin('Change width percent')}
                                onEditEnd={layoutEdits.commit}
                                onEditCancel={layoutEdits.cancel}
                              />
                            </div>
                          ) : (
                            <div />
                          )}
                          {showHPercent ? (
                            <div className="insp-cell" title="Height percentage of container">
                              <span className="insp-axis">H %</span>
                              <NumberField
                                value={round(effectiveHeightPercent(node))}
                                label="Height percent"
                                scrubLabel="Change height percent"
                                suffix="%"
                                min={1}
                                max={100}
                                step={1}
                                onCommit={(val) =>
                                  applyLayout(
                                    node.id,
                                    { layoutHeightPercent: Math.max(1, Math.min(100, val)) },
                                    'Change height percent',
                                  )
                                }
                                onEditStart={() => layoutEdits.begin('Change height percent')}
                                onEditEnd={layoutEdits.commit}
                                onEditCancel={layoutEdits.cancel}
                              />
                            </div>
                          ) : (
                            <div />
                          )}
                        </div>
                      ) : null}
                      <details className="insp-disclosure" open={hasMinMax}>
                        <summary>Min / Max size</summary>
                        <div className="insp-disclosure-body">
                          <div className="insp-grid">
                            <div className="insp-cell" title="Min width">
                              <span className="insp-axis">Min W</span>
                              <NumberField
                                value={round(node.minWidth ?? 0)}
                                label="Min width"
                                scrubLabel="Change min width"
                                suffix="px"
                                min={0}
                                max={10000}
                                step={1}
                                onCommit={(val) => {
                                  const nextMin = val > 0 ? val : undefined;
                                  const bumpMax =
                                    nextMin !== undefined &&
                                    node.maxWidth !== undefined &&
                                    node.maxWidth > 0 &&
                                    nextMin > node.maxWidth
                                      ? { maxWidth: nextMin }
                                      : {};
                                  applyLayout(
                                    node.id,
                                    { minWidth: nextMin, ...bumpMax },
                                    'Change min width',
                                  );
                                }}
                                onEditStart={() => layoutEdits.begin('Change min width')}
                                onEditEnd={layoutEdits.commit}
                                onEditCancel={layoutEdits.cancel}
                              />
                            </div>
                            <div className="insp-cell" title="Min height">
                              <span className="insp-axis">Min H</span>
                              <NumberField
                                value={round(node.minHeight ?? 0)}
                                label="Min height"
                                scrubLabel="Change min height"
                                suffix="px"
                                min={0}
                                max={10000}
                                step={1}
                                onCommit={(val) => {
                                  const nextMin = val > 0 ? val : undefined;
                                  const bumpMax =
                                    nextMin !== undefined &&
                                    node.maxHeight !== undefined &&
                                    node.maxHeight > 0 &&
                                    nextMin > node.maxHeight
                                      ? { maxHeight: nextMin }
                                      : {};
                                  applyLayout(
                                    node.id,
                                    { minHeight: nextMin, ...bumpMax },
                                    'Change min height',
                                  );
                                }}
                                onEditStart={() => layoutEdits.begin('Change min height')}
                                onEditEnd={layoutEdits.commit}
                                onEditCancel={layoutEdits.cancel}
                              />
                            </div>
                            <div className="insp-cell" title="Max width">
                              <span className="insp-axis">Max W</span>
                              <NumberField
                                value={round(node.maxWidth ?? 0)}
                                label="Max width"
                                scrubLabel="Change max width"
                                suffix="px"
                                min={0}
                                max={10000}
                                step={1}
                                onCommit={(val) => {
                                  const nextMax = val > 0 ? val : undefined;
                                  const clampMin =
                                    nextMax !== undefined &&
                                    node.minWidth !== undefined &&
                                    node.minWidth > nextMax
                                      ? { minWidth: nextMax }
                                      : {};
                                  applyLayout(
                                    node.id,
                                    { maxWidth: nextMax, ...clampMin },
                                    'Change max width',
                                  );
                                }}
                                onEditStart={() => layoutEdits.begin('Change max width')}
                                onEditEnd={layoutEdits.commit}
                                onEditCancel={layoutEdits.cancel}
                              />
                            </div>
                            <div className="insp-cell" title="Max height">
                              <span className="insp-axis">Max H</span>
                              <NumberField
                                value={round(node.maxHeight ?? 0)}
                                label="Max height"
                                scrubLabel="Change max height"
                                suffix="px"
                                min={0}
                                max={10000}
                                step={1}
                                onCommit={(val) => {
                                  const nextMax = val > 0 ? val : undefined;
                                  const clampMin =
                                    nextMax !== undefined &&
                                    node.minHeight !== undefined &&
                                    node.minHeight > nextMax
                                      ? { minHeight: nextMax }
                                      : {};
                                  applyLayout(
                                    node.id,
                                    { maxHeight: nextMax, ...clampMin },
                                    'Change max height',
                                  );
                                }}
                                onEditStart={() => layoutEdits.begin('Change max height')}
                                onEditEnd={layoutEdits.commit}
                                onEditCancel={layoutEdits.cancel}
                              />
                            </div>
                          </div>
                        </div>
                      </details>
                    </>
                  );
                })()}
              </>
            );
          })()}
        </section>

        {(() => {
          const parentNode = node.parent === null ? undefined : doc.nodes[node.parent];
          if (!isAutoLayoutFrame(parentNode)) return null;
          const posMode = effectiveLayoutPositioning(node);
          const childIdx = parentNode.children.indexOf(node.id);
          const childCount = parentNode.children.length;

          // v53.1 (review P1): slimmed card — sizing lives under the W/H
          // fields now, the debug-purple styling is gone, and the card keeps
          // only what an in-flow child really controls: flow vs absolute and
          // its order in the container.
          return (
            <section className="insp-section autolayout-child-section inspector-design-only">
              <div className="insp-row">
                <span className="insp-label">In container “{parentNode.name}”</span>
                <button
                  type="button"
                  className="seg-btn"
                  style={{ padding: '2px 8px', fontSize: 11, flex: '0 0 auto' }}
                  aria-label="Select parent Auto Layout container"
                  title="Select parent container"
                  onClick={() => onSelect?.([parentNode.id])}
                >
                  ↖ Select
                </button>
              </div>

              <span className="text-control-label">Positioning</span>
              <div className="seg" role="group" aria-label="Absolute position">
                <button
                  type="button"
                  className="seg-btn"
                  aria-pressed={posMode === 'auto'}
                  onClick={() =>
                    store.update(node.id, { layoutPositioning: 'auto' }, 'Set in-flow positioning')
                  }
                >
                  In flow
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  aria-label="Absolute position"
                  aria-pressed={posMode === 'absolute'}
                  onClick={() =>
                    store.update(
                      node.id,
                      {
                        layoutPositioning:
                          posMode === 'absolute' ? ('auto' as LayoutPositioning) : ('absolute' as LayoutPositioning),
                      },
                      'Toggle absolute position',
                    )
                  }
                >
                  Absolute
                </button>
              </div>
              <span className="muted" style={{ display: 'block', marginTop: 6 }}>
                While dragging into a container, Ctrl/Cmd+Shift drops as Ignore Auto Layout.
              </span>

              {posMode === 'auto' ? (
                <>
                  {parentNode.layoutMode === 'grid' ? (
                    <div className="insp-grid autolayout-grid-span-row">
                      <div className="insp-cell" title="Grid column span (Bento card)">
                        <span className="insp-axis">Col</span>
                        <NumberField
                          value={effectiveGridColumnSpan(node, effectiveGridColumns(parentNode))}
                          label="Grid column span"
                          scrubLabel="Change column span"
                          suffix="×"
                          min={1}
                          max={effectiveGridColumns(parentNode)}
                          step={1}
                          onCommit={(span) =>
                            store.update(
                              node.id,
                              {
                                gridColumnSpan: Math.max(
                                  1,
                                  Math.min(effectiveGridColumns(parentNode), Math.round(span)),
                                ),
                              },
                              'Change grid column span',
                            )
                          }
                          onEditStart={() => layoutEdits.begin('Change grid column span')}
                          onEditEnd={layoutEdits.commit}
                          onEditCancel={layoutEdits.cancel}
                        />
                      </div>
                      <div className="insp-cell" title="Grid row span (Bento card)">
                        <span className="insp-axis">Row</span>
                        <NumberField
                          value={effectiveGridRowSpan(node)}
                          label="Grid row span"
                          scrubLabel="Change row span"
                          suffix="×"
                          min={1}
                          max={12}
                          step={1}
                          onCommit={(span) =>
                            store.update(
                              node.id,
                              { gridRowSpan: Math.max(1, Math.min(12, Math.round(span))) },
                              'Change grid row span',
                            )
                          }
                          onEditStart={() => layoutEdits.begin('Change grid row span')}
                          onEditEnd={layoutEdits.commit}
                          onEditCancel={layoutEdits.cancel}
                        />
                      </div>
                    </div>
                  ) : (() => {
                    const parentIsHoriz =
                      parentNode.layoutMode === 'horizontal' || parentNode.layoutMode === 'wrap';
                    const isPrimaryFill = parentIsHoriz
                      ? effectiveHorizontalSizing(node, parentNode) === 'fill'
                      : effectiveVerticalSizing(node, parentNode) === 'fill';
                    if (!isPrimaryFill) return null;
                    return (
                      <div className="autolayout-flexgrow-row">
                        <span className="text-control-label" style={{ marginTop: 0 }}>
                          Flex grow
                        </span>
                        <div className="autolayout-flexgrow-field">
                          <NumberField
                            value={round(effectiveLayoutGrow(node))}
                            label="Flex grow"
                            scrubLabel="Change flex grow"
                            suffix="×"
                            min={0.1}
                            max={12}
                            step={0.5}
                            onCommit={(grow) =>
                              store.update(
                                node.id,
                                { layoutGrow: Math.max(0.1, grow) },
                                'Change flex grow',
                              )
                            }
                            onEditStart={() => layoutEdits.begin('Change flex grow')}
                            onEditEnd={layoutEdits.commit}
                            onEditCancel={layoutEdits.cancel}
                          />
                        </div>
                      </div>
                    );
                  })()}

                  <span className="text-control-label" style={{ marginTop: 6 }}>
                    Align self
                  </span>
                  <div className="seg" role="group" aria-label="Child cross-axis alignment">
                    {(
                      [
                        ['auto', 'Auto'],
                        ['start', 'Start'],
                        ['center', 'Center'],
                        ['end', 'End'],
                        ['stretch', 'Stretch'],
                      ] as const
                    ).map(([val, label]) => {
                      const currentSelf: LayoutAlignSelf = node.layoutAlignSelf ?? 'auto';
                      return (
                        <button
                          key={val}
                          type="button"
                          className="seg-btn"
                          style={{ fontSize: 10.5 }}
                          aria-pressed={currentSelf === val}
                          aria-label={`Align self ${val}`}
                          onClick={() =>
                            store.update(
                              node.id,
                              { layoutAlignSelf: val },
                              'Change child align self',
                            )
                          }
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  <span className="text-control-label" style={{ marginTop: 6 }}>
                    Order ({childIdx + 1} of {childCount})
                  </span>
                  <div className="seg" role="group" aria-label="Order in container">
                    <button
                      type="button"
                      className="seg-btn"
                      disabled={childIdx <= 0}
                      onClick={() => {
                        if (childIdx > 0) store.reorder(node.id, childIdx - 1, 'Move earlier');
                      }}
                    >
                      ← Earlier
                    </button>
                    <button
                      type="button"
                      className="seg-btn"
                      disabled={childIdx < 0 || childIdx >= childCount - 1}
                      onClick={() => {
                        if (childIdx >= 0 && childIdx < childCount - 1) {
                          store.reorder(node.id, childIdx + 1, 'Move later');
                        }
                      }}
                    >
                      Later →
                    </button>
                  </div>
                </>
              ) : null}
              <span className="muted" style={{ display: 'block', marginTop: 6 }}>
                {posMode === 'auto'
                  ? 'Size and position are governed by the container.'
                  : 'Absolute items keep their own position; constraints apply.'}
              </span>
            </section>
          );
        })()}

        {node.type === 'frame' ? (() => {
          const handleInsertPreset = (presetId: AutoLayoutPresetId): void => {
            let nextY = 40;
            if (!isAutoLayoutFrame(node) && node.children.length > 0) {
              let maxBottom = 0;
              for (const childId of node.children) {
                const child = doc.nodes[childId];
                if (child !== undefined) {
                  maxBottom = Math.max(maxBottom, child.position.y + child.size.height);
                }
              }
              if (maxBottom > 0) nextY = Math.round(maxBottom + 32);
            }
            const createdId = insertAutoLayoutPreset(store, presetId, {
              parentId: node.id,
              position: { x: 40, y: nextY },
            });
            onSelect?.([createdId]);
          };

          const renderStructurePresets = () => (
            <div className="autolayout-presets-block">
              <span className="text-control-label">Structure presets</span>
              <div
                className="autolayout-presets-grid"
                role="group"
                aria-label="Structure presets"
              >
                {AUTO_LAYOUT_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="autolayout-preset-btn"
                    title={preset.description}
                    aria-label={`Insert ${preset.label}`}
                    onClick={() => handleInsertPreset(preset.id)}
                  >
                    <span
                      className={`autolayout-preset-thumb${preset.boxed ? ' is-boxed' : ''}`}
                      aria-hidden="true"
                      style={{
                        gridTemplateColumns: preset.previewCols.map((fr) => `${fr}fr`).join(' '),
                        gridTemplateRows: preset.previewRows
                          ? `repeat(${preset.previewRows}, 1fr)`
                          : '1fr',
                      }}
                    >
                      {Array.from(
                        { length: preset.previewCols.length * (preset.previewRows ?? 1) },
                        (_, idx) => (
                          <span key={idx} className="autolayout-preset-cell" />
                        ),
                      )}
                    </span>
                    <span className="autolayout-preset-label">{preset.shortLabel}</span>
                  </button>
                ))}
              </div>
            </div>
          );

          return (
          <section className="insp-section autolayout-section inspector-design-only">
            <div className="insp-row">
              <span className="insp-label">{ed.inspAutoLayout}</span>
              {isAutoLayoutFrame(node) ? (
                <button
                  type="button"
                  className="paint-remove"
                  aria-label="Remove Auto Layout"
                  title="Remove Auto Layout (Alt+Shift+A)"
                  onClick={() => store.removeAutoLayout(node.id)}
                >
                  <TrashIcon size={14} />
                </button>
              ) : (
                <span className="insp-meta-kbd">Shift+A</span>
              )}
            </div>
            {!isAutoLayoutFrame(node) ? (
              <>
                <div className="seg" role="group" aria-label="Enable Auto Layout">
                  {(['horizontal', 'vertical', 'wrap', 'grid'] as const).map((dir) => (
                    <button
                      key={dir}
                      type="button"
                      className="seg-btn"
                      style={{ fontSize: 10.5 }}
                      aria-label={`Enable ${dir} Auto Layout`}
                      title={
                        dir === 'horizontal'
                          ? 'Horizontal row container'
                          : dir === 'vertical'
                            ? 'Vertical column container'
                            : dir === 'wrap'
                              ? 'Wrapped rows'
                              : '2D CSS Grid container'
                      }
                      onClick={() => store.enableAutoLayout(node.id, { layoutMode: dir })}
                    >
                      {dir === 'horizontal'
                        ? '→ Row'
                        : dir === 'vertical'
                          ? '↓ Col'
                          : dir === 'wrap'
                            ? '↵ Wrap'
                            : '⊞ Grid'}
                    </button>
                  ))}
                </div>
                {renderStructurePresets()}
              </>
            ) : (
              <>
                <div className="insp-row" style={{ marginTop: 4 }}>
                  <span className="text-control-label" style={{ marginTop: 0 }}>Direction</span>
                  <button
                    type="button"
                    className={`corner-toggle${node.layoutReverse === true ? ' is-active' : ''}`}
                    aria-label="Reverse item order"
                    aria-pressed={node.layoutReverse === true}
                    title="Reverse visual item order"
                    onClick={() =>
                      store.update(
                        node.id,
                        { layoutReverse: !(node.layoutReverse === true) },
                        'Toggle reverse item order',
                      )
                    }
                  >
                    {node.layoutMode === 'vertical' ? '⇅' : '⇄'}
                  </button>
                </div>
                <div className="seg" role="group" aria-label="Auto Layout direction">
                  {(['horizontal', 'vertical', 'wrap', 'grid'] as const).map((dir) => (
                    <button
                      key={dir}
                      type="button"
                      className="seg-btn"
                      style={{ fontSize: 10.5 }}
                      aria-label={`Direction ${dir}`}
                      aria-pressed={node.layoutMode === dir}
                      onClick={() =>
                        store.update(
                          node.id,
                          dir === 'grid'
                            ? {
                                layoutMode: 'grid' as LayoutMode,
                                gridColumns: node.gridColumns ?? 3,
                              }
                            : { layoutMode: dir as LayoutMode },
                          'Change layout direction',
                        )
                      }
                    >
                      {dir === 'horizontal'
                        ? '→ Row'
                        : dir === 'vertical'
                          ? '↓ Col'
                          : dir === 'wrap'
                            ? '↵ Wrap'
                            : '⊞ Grid'}
                    </button>
                  ))}
                </div>

                {(() => {
                  const isGrid = node.layoutMode === 'grid';
                  const isHoriz = node.layoutMode !== 'vertical';
                  const pAlign = effectivePrimaryAlign(node);
                  const cAlign = effectiveCounterAlign(node);
                  const isDistributed =
                    !isGrid &&
                    (pAlign === 'space-between' ||
                      pAlign === 'space-around' ||
                      pAlign === 'space-evenly');

                  const expandMainAxisIfHug = (): Partial<NodePatch> =>
                    isHoriz && effectiveHorizontalSizing(node) === 'hug'
                      ? {
                          layoutSizingHorizontal: 'fixed' as const,
                          size: {
                            width: Math.max(node.size.width + 80, 240),
                            height: node.size.height,
                          },
                        }
                      : !isHoriz && effectiveVerticalSizing(node) === 'hug'
                        ? {
                            layoutSizingVertical: 'fixed' as const,
                            size: {
                              width: node.size.width,
                              height: Math.max(node.size.height + 80, 200),
                            },
                          }
                        : {};

                  const matrixAxes: readonly ('start' | 'center' | 'end')[] = [
                    'start',
                    'center',
                    'end',
                  ];
                  const rowNames = ['top', 'middle', 'bottom'] as const;
                  const colNames = ['left', 'center', 'right'] as const;

                  return (
                    <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
                      <div className="autolayout-align-panel">
                        <div
                          className={`autolayout-matrix${isHoriz ? ' is-row' : ' is-col'}`}
                          role="group"
                          aria-label="Alignment grid"
                        >
                          {matrixAxes.map((vAxis, rIdx) =>
                            matrixAxes.map((hAxis, cIdx) => {
                              const cellPrimary: LayoutPrimaryAlign = isHoriz ? hAxis : vAxis;
                              const cellCounter: LayoutCounterAlign = isHoriz ? vAxis : hAxis;
                              const isExactActive =
                                !isDistributed &&
                                pAlign === cellPrimary &&
                                (cAlign === cellCounter || (cAlign === 'stretch' && cellCounter === 'center'));
                              const isDistributedActive =
                                isDistributed &&
                                (cAlign === cellCounter || (cAlign === 'stretch' && cellCounter === 'center'));
                              const label = `Align ${rowNames[rIdx]} ${colNames[cIdx]}`;
                              return (
                                <button
                                  key={`${vAxis}-${hAxis}`}
                                  type="button"
                                  className={`autolayout-matrix-cell${isExactActive ? ' is-active' : ''}${isDistributedActive ? ' is-distributed' : ''}`}
                                  aria-label={label}
                                  title={label}
                                  aria-pressed={isExactActive}
                                  onClick={() =>
                                    store.update(
                                      node.id,
                                      {
                                        primaryAxisAlignItems: cellPrimary,
                                        counterAxisAlignItems: cellCounter,
                                      },
                                      'Change alignment',
                                    )
                                  }
                                >
                                  {isExactActive || isDistributedActive ? (
                                    <span className="autolayout-matrix-bars" aria-hidden="true">
                                      <span />
                                      <span />
                                      <span />
                                    </span>
                                  ) : (
                                    <span className="autolayout-matrix-dot" aria-hidden="true" />
                                  )}
                                </button>
                              );
                            }),
                          )}
                        </div>
                        <div className="autolayout-align-side">
                          {isGrid ? (
                            <div className="autolayout-grid-cols-field">
                              <span className="text-control-label" style={{ marginTop: 0 }}>
                                Columns
                              </span>
                              <NumberField
                                value={effectiveGridColumns(node)}
                                label="Grid columns"
                                scrubLabel="Change grid columns"
                                suffix="cols"
                                min={1}
                                max={12}
                                step={1}
                                onCommit={(cols) =>
                                  store.update(
                                    node.id,
                                    { gridColumns: Math.max(1, Math.min(12, Math.round(cols))) },
                                    'Change grid columns',
                                  )
                                }
                                onEditStart={() => layoutEdits.begin('Change grid columns')}
                                onEditEnd={layoutEdits.commit}
                                onEditCancel={layoutEdits.cancel}
                              />
                            </div>
                          ) : (
                            <div
                              className="autolayout-dist-grid"
                              role="group"
                              aria-label="Space distribution mode"
                            >
                              {(
                                [
                                  ['packed', 'Packed'],
                                  ['space-between', 'Between'],
                                  ['space-around', 'Around'],
                                  ['space-evenly', 'Evenly'],
                                ] as const
                              ).map(([distVal, distLabel]) => {
                                const isActive =
                                  distVal === 'packed' ? !isDistributed : pAlign === distVal;
                                return (
                                  <button
                                    key={distVal}
                                    type="button"
                                    className="seg-btn"
                                    style={{ fontSize: 10 }}
                                    aria-pressed={isActive}
                                    aria-label={
                                      distVal === 'packed'
                                        ? 'Packed spacing'
                                        : `Distribute ${distVal}`
                                    }
                                    onClick={() => {
                                      if (distVal === 'packed' || pAlign === distVal) {
                                        store.update(
                                          node.id,
                                          { primaryAxisAlignItems: 'start' },
                                          'Reset space distribution',
                                        );
                                        return;
                                      }
                                      store.update(
                                        node.id,
                                        { primaryAxisAlignItems: distVal, ...expandMainAxisIfHug() },
                                        `Set ${distVal}`,
                                      );
                                    }}
                                  >
                                    {distLabel}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                          <button
                            type="button"
                            className={`autolayout-stretch-btn${cAlign === 'stretch' ? ' is-active' : ''}`}
                            aria-pressed={cAlign === 'stretch'}
                            aria-label="Stretch items across cross axis"
                            title={
                              isHoriz
                                ? 'Stretch items to fill container height'
                                : 'Stretch items to fill container width'
                            }
                            onClick={() =>
                              store.update(
                                node.id,
                                {
                                  counterAxisAlignItems:
                                    cAlign === 'stretch' ? 'start' : 'stretch',
                                },
                                'Toggle stretch items',
                              )
                            }
                          >
                            <span aria-hidden="true">⇕</span>
                            <span>Stretch</span>
                          </button>
                        </div>
                      </div>
                      {node.layoutMode === 'wrap' ? (
                        <div>
                          <span className="text-control-label" style={{ marginTop: 2 }}>
                            Align content (lines)
                          </span>
                          <div
                            className="autolayout-content-grid"
                            role="group"
                            aria-label="Wrapped lines alignment"
                          >
                            {(
                              [
                                ['start', 'Start'],
                                ['center', 'Center'],
                                ['end', 'End'],
                                ['space-between', 'Between'],
                                ['space-around', 'Around'],
                                ['space-evenly', 'Evenly'],
                              ] as readonly (readonly [LayoutAlignContent, string])[]
                            ).map(([contentVal, contentLabel]) => {
                              const currentContent = effectiveAlignContent(node);
                              return (
                                <button
                                  key={contentVal}
                                  type="button"
                                  className="seg-btn"
                                  style={{ fontSize: 10.5 }}
                                  aria-pressed={currentContent === contentVal}
                                  aria-label={`Align content ${contentVal}`}
                                  onClick={() =>
                                    store.update(
                                      node.id,
                                      { counterAxisAlignContent: contentVal },
                                      'Change wrapped lines alignment',
                                    )
                                  }
                                >
                                  {contentLabel}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })()}

                <div className="insp-grid" style={{ marginTop: 8 }}>
                  <div className="text-control-label">
                    {node.layoutMode === 'grid' ? 'Col gap' : 'Gap'}
                    <NumberField
                      value={round(effectiveItemSpacing(node, doc.variables))}
                      label="Item spacing"
                      scrubLabel="Change item spacing"
                      suffix="px"
                      min={node.layoutMode === 'grid' ? 0 : -500}
                      max={2000}
                      step={1}
                      onCommit={(gap) =>
                        applyLayoutField(
                          { itemSpacing: gap },
                          'Change item spacing',
                          ['itemSpacing'],
                        )
                      }
                      onEditStart={() => layoutEdits.begin('Change item spacing')}
                      onEditEnd={layoutEdits.commit}
                      onEditCancel={layoutEdits.cancel}
                    />
                  </div>
                  {node.layoutMode === 'wrap' || node.layoutMode === 'grid' ? (
                    <div className="text-control-label">
                      Row gap
                      <NumberField
                        value={round(effectiveCounterSpacing(node, doc.variables))}
                        label="Counter axis spacing"
                        scrubLabel="Change row gap"
                        suffix="px"
                        min={0}
                        max={2000}
                        step={1}
                        onCommit={(cgap) =>
                          applyLayoutField(
                            { counterAxisSpacing: cgap },
                            'Change row gap',
                            ['counterAxisSpacing'],
                          )
                        }
                        onEditStart={() => layoutEdits.begin('Change row gap')}
                        onEditEnd={layoutEdits.commit}
                        onEditCancel={layoutEdits.cancel}
                      />
                    </div>
                  ) : null}
                </div>

                {(() => {
                  const pad = effectivePadding(node, doc.variables);
                  const hasAsymmetricPad =
                    Math.abs(pad[0] - pad[2]) > 0.01 || Math.abs(pad[1] - pad[3]) > 0.01;
                  const usePaired = pairedPadding && !hasAsymmetricPad;
                  const setPad = (idx: 0 | 1 | 2 | 3, val: number): void => {
                    const next: [number, number, number, number] = [
                      pad[0],
                      pad[1],
                      pad[2],
                      pad[3],
                    ];
                    next[idx] = Math.max(0, val);
                    const bindingKey: VariableBindingKey =
                      idx === 0
                        ? 'paddingTop'
                        : idx === 1
                          ? 'paddingRight'
                          : idx === 2
                            ? 'paddingBottom'
                            : 'paddingLeft';
                    applyLayoutField(
                      { padding: next },
                      'Change padding',
                      [bindingKey],
                    );
                  };
                  const setAxisPad = (axis: 'horizontal' | 'vertical', val: number): void => {
                    const clamped = Math.max(0, val);
                    const next: [number, number, number, number] =
                      axis === 'horizontal'
                        ? [pad[0], clamped, pad[2], clamped]
                        : [clamped, pad[1], clamped, pad[3]];
                    applyLayoutField(
                      { padding: next },
                      'Change padding',
                      axis === 'horizontal'
                        ? ['paddingLeft', 'paddingRight']
                        : ['paddingTop', 'paddingBottom'],
                    );
                  };
                  const hasAnyLayoutBinding =
                    node.variableBindings?.itemSpacing !== undefined ||
                    node.variableBindings?.counterAxisSpacing !== undefined ||
                    node.variableBindings?.paddingTop !== undefined ||
                    node.variableBindings?.paddingRight !== undefined ||
                    node.variableBindings?.paddingBottom !== undefined ||
                    node.variableBindings?.paddingLeft !== undefined;

                  return (
                    <>
                      <div className="insp-row" style={{ marginTop: 8 }}>
                        <span className="text-control-label" style={{ marginTop: 0 }}>
                          {usePaired ? 'Padding (H / V)' : 'Padding (T / R / B / L)'}
                        </span>
                        <button
                          type="button"
                          className={`corner-toggle${usePaired ? ' is-active' : ''}`}
                          aria-label="Toggle paired axis padding"
                          aria-pressed={usePaired}
                          title={usePaired ? 'Switch to 4-sided padding' : 'Pair Horizontal / Vertical padding'}
                          onClick={() => {
                            if (!usePaired) {
                              if (hasAsymmetricPad) {
                                applyLayoutField(
                                  { padding: [pad[0], pad[1], pad[0], pad[1]] },
                                  'Pair axis padding',
                                  ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'],
                                );
                              }
                              setPairedPadding(true);
                            } else {
                              setPairedPadding(false);
                            }
                          }}
                        >
                          ⫴
                        </button>
                      </div>
                      {usePaired ? (
                        <div className="insp-grid">
                          <NumberField
                            value={round(pad[3])}
                            label="Horizontal padding"
                            scrubLabel="Change horizontal padding"
                            prefix="H"
                            suffix="px"
                            min={0}
                            max={2000}
                            step={1}
                            onCommit={(v) => setAxisPad('horizontal', v)}
                            onEditStart={() => layoutEdits.begin('Change padding')}
                            onEditEnd={layoutEdits.commit}
                            onEditCancel={layoutEdits.cancel}
                          />
                          <NumberField
                            value={round(pad[0])}
                            label="Vertical padding"
                            scrubLabel="Change vertical padding"
                            prefix="V"
                            suffix="px"
                            min={0}
                            max={2000}
                            step={1}
                            onCommit={(v) => setAxisPad('vertical', v)}
                            onEditStart={() => layoutEdits.begin('Change padding')}
                            onEditEnd={layoutEdits.commit}
                            onEditCancel={layoutEdits.cancel}
                          />
                        </div>
                      ) : (
                        <div className="corner-grid">
                          <NumberField
                            value={round(pad[0])}
                            label="Padding top"
                            scrubLabel="Change padding"
                            prefix="T"
                            suffix="px"
                            min={0}
                            max={2000}
                            step={1}
                            onCommit={(v) => setPad(0, v)}
                            onEditStart={() => layoutEdits.begin('Change padding')}
                            onEditEnd={layoutEdits.commit}
                            onEditCancel={layoutEdits.cancel}
                          />
                          <NumberField
                            value={round(pad[1])}
                            label="Padding right"
                            scrubLabel="Change padding"
                            prefix="R"
                            suffix="px"
                            min={0}
                            max={2000}
                            step={1}
                            onCommit={(v) => setPad(1, v)}
                            onEditStart={() => layoutEdits.begin('Change padding')}
                            onEditEnd={layoutEdits.commit}
                            onEditCancel={layoutEdits.cancel}
                          />
                          <NumberField
                            value={round(pad[2])}
                            label="Padding bottom"
                            scrubLabel="Change padding"
                            prefix="B"
                            suffix="px"
                            min={0}
                            max={2000}
                            step={1}
                            onCommit={(v) => setPad(2, v)}
                            onEditStart={() => layoutEdits.begin('Change padding')}
                            onEditEnd={layoutEdits.commit}
                            onEditCancel={layoutEdits.cancel}
                          />
                          <NumberField
                            value={round(pad[3])}
                            label="Padding left"
                            scrubLabel="Change padding"
                            prefix="L"
                            suffix="px"
                            min={0}
                            max={2000}
                            step={1}
                            onCommit={(v) => setPad(3, v)}
                            onEditStart={() => layoutEdits.begin('Change padding')}
                            onEditEnd={layoutEdits.commit}
                            onEditCancel={layoutEdits.cancel}
                          />
                        </div>
                      )}

                      <div className="autolayout-clip-row">
                        <span className="text-control-label" style={{ marginTop: 0 }}>
                          Clip content
                        </span>
                        <button
                          type="button"
                          className={`autolayout-clip-toggle${node.clipsContent ? ' is-active' : ''}`}
                          aria-label="Clip content"
                          aria-pressed={node.clipsContent}
                          onClick={() =>
                            store.update(
                              node.id,
                              { clipsContent: !node.clipsContent },
                              'Toggle clip content',
                            )
                          }
                        >
                          {node.clipsContent ? 'On' : 'Off'}
                        </button>
                      </div>

                      <details className="insp-disclosure" open={hasAnyLayoutBinding}>
                        <summary>Layout tokens</summary>
                        <div className="insp-disclosure-body">
                          <div className="layout-binding-grid">
                            <VariableBindingField
                              label="Item spacing variable"
                              type="number"
                              value={node.variableBindings?.itemSpacing}
                              variables={doc.variables}
                              suggestedName={`${node.name} itemSpacing`}
                              onChange={(id) => setLayoutBinding('itemSpacing', id)}
                              onCreate={(name) =>
                                createAndBind(
                                  'itemSpacing',
                                  'number',
                                  effectiveItemSpacing(node, doc.variables),
                                  name,
                                )
                              }
                              onValueChange={updateLayoutVariable}
                            />
                            {node.layoutMode === 'wrap' || node.layoutMode === 'grid' ? (
                              <VariableBindingField
                                label="Counter axis spacing variable"
                                type="number"
                                value={node.variableBindings?.counterAxisSpacing}
                                variables={doc.variables}
                                suggestedName={`${node.name} counterAxisSpacing`}
                                onChange={(id) => setLayoutBinding('counterAxisSpacing', id)}
                                onCreate={(name) =>
                                  createAndBind(
                                    'counterAxisSpacing',
                                    'number',
                                    effectiveCounterSpacing(node, doc.variables),
                                    name,
                                  )
                                }
                                onValueChange={updateLayoutVariable}
                              />
                            ) : null}
                            {(
                              [
                                ['paddingTop', 'Padding top variable', pad[0]],
                                ['paddingRight', 'Padding right variable', pad[1]],
                                ['paddingBottom', 'Padding bottom variable', pad[2]],
                                ['paddingLeft', 'Padding left variable', pad[3]],
                              ] as const
                            ).map(([key, label, fallback]) => (
                              <VariableBindingField
                                key={key}
                                label={label}
                                type="number"
                                value={node.variableBindings?.[key]}
                                variables={doc.variables}
                                suggestedName={`${node.name} ${key}`}
                                onChange={(id) => setLayoutBinding(key, id)}
                                onCreate={(name) => createAndBind(key, 'number', fallback, name)}
                                onValueChange={updateLayoutVariable}
                              />
                            ))}
                          </div>
                        </div>
                      </details>
                    </>
                  );
                })()}

                {(() => {
                  const overflow = autoLayoutOverflowInfo(doc.nodes, node.id);
                  if (overflow === null) return null;
                  const worst = Math.max(
                    overflow.top,
                    overflow.right,
                    overflow.bottom,
                    overflow.left,
                  );
                  if (worst <= 0.5) return null;
                  return (
                    <div className="autolayout-overflow-warning" role="status">
                      <span>⚠ Content overflows by {Math.round(worst)}px</span>
                      <button
                        type="button"
                        className="autolayout-overflow-action"
                        aria-label="Fit container to content"
                        onClick={() =>
                          store.update(
                            node.id,
                            { layoutSizingHorizontal: 'hug', layoutSizingVertical: 'hug' },
                            'Fit container to content',
                          )
                        }
                      >
                        Fit content
                      </button>
                    </div>
                  );
                })()}

                {renderStructurePresets()}

                <button
                  type="button"
                  className="component-create"
                  style={{ marginTop: 10 }}
                  aria-label="Add child item to Auto Layout container"
                  onClick={() => {
                    const idx = node.children.length;
                    const item = createFrame({
                      name: `Item ${idx + 1}`,
                      size: { width: 96, height: 48 },
                      cornerRadius: 8,
                      clipsContent: false,
                      fills: [{ type: 'solid', color: '#94A3B8', opacity: 0.35 }],
                    });
                    store.add(item, node.id, undefined, 'Add container item');
                  }}
                >
                  + Add item
                </button>
              </>
            )}
          </section>
          );
        })() : (() => {
          // v53.1 (review P1): no "wrap this layer again" upsell while the
          // layer is already an in-flow item of a container.
          const parentNode = node.parent === null ? undefined : doc.nodes[node.parent];
          const inFlow =
            isAutoLayoutFrame(parentNode) && effectiveLayoutPositioning(node) === 'auto';
          if (inFlow) return null;
          return (
            <section className="insp-section autolayout-wrap-single-section inspector-design-only">
              <div className="insp-row">
                <span className="insp-label">{ed.inspAutoLayout}</span>
                <span className="insp-meta-kbd">Shift+A</span>
              </div>
              <div className="seg" role="group" aria-label="Convert to Auto Layout container">
                {(['horizontal', 'vertical'] as const).map((dir) => (
                  <button
                    key={dir}
                    type="button"
                    className="seg-btn"
                    title={
                      node.type === 'group'
                        ? `Convert group into ${dir} Auto Layout container`
                        : `Wrap layer in ${dir} Auto Layout container`
                    }
                    onClick={() => {
                      const wrappedId = store.enableAutoLayout([node.id], { layoutMode: dir });
                      if (wrappedId !== null) onSelect?.([wrappedId]);
                    }}
                  >
                    {dir === 'horizontal' ? '→ Row' : '↓ Column'}
                  </button>
                ))}
              </div>
            </section>
          );
        })()}

        {(() => {
          const parentNode = node.parent === null ? undefined : doc.nodes[node.parent];
          if (parentNode === undefined || parentNode.type !== 'frame') return null;
          if (isAutoLayoutFrame(parentNode) && effectiveLayoutPositioning(node) !== 'absolute') {
            return null;
          }
          const c = effectiveConstraints(node);
          return (
            <section className="insp-section constraints-section inspector-design-only">
              <span className="insp-label">{ed.inspConstraints}</span>
              <div className="constraints-layout">
                <ConstraintsPinBox
                  horizontal={c.horizontal}
                  vertical={c.vertical}
                  onHorizontalChange={(nextH) =>
                    store.update(
                      node.id,
                      { constraints: { horizontal: nextH, vertical: c.vertical } },
                      'Change horizontal constraint',
                    )
                  }
                  onVerticalChange={(nextV) =>
                    store.update(
                      node.id,
                      { constraints: { horizontal: c.horizontal, vertical: nextV } },
                      'Change vertical constraint',
                    )
                  }
                />
                <div className="constraints-selects">
                  <label className="text-control-label" htmlFor="insp-constraint-h">
                    Horizontal
                    <select
                      id="insp-constraint-h"
                      className="insp-select"
                      aria-label="Horizontal constraint"
                      value={c.horizontal}
                      onChange={(e) =>
                        store.update(
                          node.id,
                          {
                            constraints: {
                              horizontal: e.target.value as ConstraintHorizontal,
                              vertical: c.vertical,
                            },
                          },
                          'Change horizontal constraint',
                        )
                      }
                    >
                      <option value="left">{ed.inspLeft}</option>
                      <option value="right">{ed.inspRight}</option>
                      <option value="left-right">{ed.inspLeftRight}</option>
                      <option value="center">{ed.inspCenter}</option>
                      <option value="scale">{ed.inspScale}</option>
                    </select>
                  </label>
                  <label className="text-control-label" htmlFor="insp-constraint-v">
                    Vertical
                    <select
                      id="insp-constraint-v"
                      className="insp-select"
                      aria-label="Vertical constraint"
                      value={c.vertical}
                      onChange={(e) =>
                        store.update(
                          node.id,
                          {
                            constraints: {
                              horizontal: c.horizontal,
                              vertical: e.target.value as ConstraintVertical,
                            },
                          },
                          'Change vertical constraint',
                        )
                      }
                    >
                      <option value="top">{ed.inspTop}</option>
                      <option value="bottom">{ed.inspBottom}</option>
                      <option value="top-bottom">{ed.inspTopBottom}</option>
                      <option value="center">{ed.inspCenter}</option>
                      <option value="scale">{ed.inspScale}</option>
                    </select>
                  </label>
                </div>
              </div>
            </section>
          );
        })()}

        <section className="insp-section inspector-design-only">
          <div className="insp-row">
            <span className="insp-label">{ed.inspAppearance}</span>
            {showCornerRadius ? (
              <button
                type="button"
                className={`corner-toggle${independentCorners ? ' is-active' : ''}`}
                aria-pressed={independentCorners}
                aria-label="Independent corners"
                title="Independent corners"
                onClick={toggleIndependentCorners}
              >
                <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M1 5V3a2 2 0 0 1 2-2h2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                  <path d="M13 5V3a2 2 0 0 0-2-2H9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity={independentCorners ? 1 : 0.45} />
                  <path d="M1 9v2a2 2 0 0 0 2 2h2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity={independentCorners ? 1 : 0.45} />
                  <path d="M13 9v2a2 2 0 0 1-2 2H9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity={independentCorners ? 1 : 0.45} />
                </svg>
              </button>
            ) : null}
          </div>
          <div className="insp-grid">
            <div className="insp-cell" title="Layer opacity">
              <span className="insp-axis-icon"><OpacityIcon size={13} /></span>
              <NumberField
                value={Math.round(effectiveOpacity * 100)}
                label="Opacity"
                scrubLabel="Change opacity"
                suffix="%"
                min={0}
                max={100}
                step={1}
                onCommit={(percent) => {
                  unbind('opacity');
                  store.setOpacity(node.id, percent / 100);
                }}
              />
            </div>
            {showCornerRadius && !independentCorners ? (
              <div className="insp-cell" title="Corner radius">
                <span className="insp-axis-icon"><CornerRadiusIcon size={13} /></span>
                <NumberField
                  value={round(cornerRadiusValue)}
                  label="Corner radius"
                  scrubLabel="Change corner radius"
                  suffix="px"
                  min={0}
                  max={cornerRadiusMax}
                  step={1}
                  onCommit={(value) => {
                    applyCornerRadius(
                      node.id,
                      { cornerRadius: clampCornerRadius(doc.nodes, node.id, value) },
                      'Change corner radius',
                    );
                  }}
                />
              </div>
            ) : null}
          </div>
          {showCornerRadius && independentCorners && perCorner !== null ? (
            <div className="corner-grid" style={{ marginTop: 6 }}>
              <NumberField
                value={round(perCorner[0])}
                label="Top left corner radius"
                scrubLabel="Change corner radius"
                suffix="px"
                min={0}
                max={cornerRadiusMax}
                step={1}
                onCommit={(value) => setPerCorner(0, value)}
              />
              <NumberField
                value={round(perCorner[1])}
                label="Top right corner radius"
                scrubLabel="Change corner radius"
                suffix="px"
                min={0}
                max={cornerRadiusMax}
                step={1}
                onCommit={(value) => setPerCorner(1, value)}
              />
              <NumberField
                value={round(perCorner[2])}
                label="Bottom right corner radius"
                scrubLabel="Change corner radius"
                suffix="px"
                min={0}
                max={cornerRadiusMax}
                step={1}
                onCommit={(value) => setPerCorner(2, value)}
              />
              <NumberField
                value={round(perCorner[3])}
                label="Bottom left corner radius"
                scrubLabel="Change corner radius"
                suffix="px"
                min={0}
                max={cornerRadiusMax}
                step={1}
                onCommit={(value) => setPerCorner(3, value)}
              />
            </div>
          ) : showCornerRadius ? (
            <input
              className="insp-range insp-range-slim"
              type="range"
              aria-label="Corner radius slider"
              min={0}
              max={cornerRadiusMax}
              step={1}
              value={cornerRadiusValue}
              onChange={(event) => {
                applyCornerRadius(
                  node.id,
                  {
                    cornerRadius: clampCornerRadius(
                      doc.nodes,
                      node.id,
                      Number(event.target.value),
                    ),
                  },
                  'Change corner radius',
                );
              }}
            />
          ) : null}
          <details className="insp-disclosure">
            <summary>Bind opacity variable</summary>
            <div className="insp-disclosure-body">
              <VariableBindingField
                label="Opacity variable"
                type="number"
                value={node.variableBindings?.opacity}
                variables={variables}
                suggestedName={`${node.name} opacity`}
                onChange={(id) => {
                  if (id === null) store.unbindVariable(node.id, 'opacity');
                  else store.bindVariable(node.id, 'opacity', id);
                }}
                onCreate={(name) => createAndBind('opacity', 'number', effectiveOpacity, name)}
                onValueChange={(id, value) => store.updateVariable(id, { value }, 'Update variable')}
              />
            </div>
          </details>
        </section>

        {node.type === 'path' && node.shapeKind !== undefined ? (
          <section className="insp-section vector-section inspector-design-only">
            <div className="insp-row">
              <span className="insp-label">{ed.inspShape}</span>
              <span className="insp-num">{shapeDef(node.shapeKind).title}</span>
            </div>
            <span className="muted">Double-click on canvas to edit vector points.</span>
          </section>
        ) : node.type === 'path' ? (
          <section className="insp-section vector-section inspector-design-only">
            <div className="insp-row">
              <span className="insp-label">{ed.inspVectorPath}</span>
              <span className="insp-num">
                {node.points.length} {node.points.length === 1 ? 'point' : 'points'}
              </span>
            </div>
            <button
              type="button"
              className="component-create"
              aria-label={node.closed ? 'Open path' : 'Close path'}
              onClick={() => store.setPathClosed(node.id, !node.closed)}
            >
              {node.closed ? 'Open path' : 'Close path'}
            </button>
          </section>
        ) : null}

        {node.type === 'image' ? (
          <section className="insp-section image-section inspector-design-only">
            <div className="insp-row">
              <span className="insp-label">{ed.inspImage}</span>
              <span className="insp-num">
                {node.assetId !== undefined
                  ? store.assetStore.has(node.assetId)
                    ? 'asset'
                    : 'missing asset'
                  : node.src?.length === 0
                    ? 'empty'
                    : 'bitmap'}
              </span>
            </div>
            <div className="seg" role="group" aria-label="Image fit">
              {(['fill', 'contain', 'cover'] as const).map((fit) => (
                <button
                  key={fit}
                  type="button"
                  className="seg-btn"
                  aria-label={`Image ${fit}`}
                  aria-pressed={node.fit === fit}
                  onClick={() => store.update(node.id, { fit }, 'Change image fit')}
                >
                  {fit.charAt(0).toUpperCase() + fit.slice(1)}
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {node.type === 'text' ? (
          <section className="insp-section typography-section inspector-design-only">
            <span className="insp-label">{ed.inspTypography}</span>
            <select
              id="insp-font-family"
              className="insp-select"
              aria-label="Font family"
              value={node.fontFamily}
              onChange={(event) => setTextStyle({ fontFamily: event.target.value }, 'Change font family')}
            >
              {TEXT_FONT_FAMILIES.some((font) => font.value === node.fontFamily) ? null : (
                <option value={node.fontFamily}>{node.fontFamily}</option>
              )}
              {TEXT_FONT_FAMILIES.map((font) => (
                <option key={font.value} value={font.value}>
                  {font.label}
                </option>
              ))}
            </select>

            <div className="insp-grid insp-type-row">
              <select
                id="insp-font-weight"
                className="insp-select"
                aria-label="Font weight"
                title="Font weight"
                value={node.fontWeight}
                onChange={(event) => setTextStyle({ fontWeight: Number(event.target.value) }, 'Change font weight')}
              >
                {TEXT_FONT_WEIGHTS.some((weight) => weight.value === node.fontWeight) ? null : (
                  <option value={node.fontWeight}>{node.fontWeight}</option>
                )}
                {TEXT_FONT_WEIGHTS.map((weight) => (
                  <option key={weight.value} value={weight.value}>
                    {weight.label}
                  </option>
                ))}
              </select>
              <div className="insp-cell" title="Font size">
                <span className="insp-axis">Aa</span>
                <NumberField
                  value={round(node.fontSize)}
                  label="Font size"
                  scrubLabel="Change font size"
                  suffix="px"
                  min={1}
                  max={1000}
                  step={1}
                  onCommit={(value) => setTextStyle({ fontSize: value }, 'Change font size')}
                />
              </div>
            </div>

            <div className="insp-grid insp-type-row">
              <div className="insp-cell" title="Line height">
                <span className="insp-axis">LH</span>
                <NumberField
                  value={round(node.lineHeight * 100)}
                  label="Line height"
                  scrubLabel="Change line height"
                  suffix="%"
                  min={50}
                  max={500}
                  step={5}
                  onCommit={(value) => setTextStyle({ lineHeight: value / 100 }, 'Change line height')}
                />
              </div>
              <div className="insp-cell" title="Letter spacing">
                <span className="insp-axis">LS</span>
                <NumberField
                  value={round(node.letterSpacing)}
                  label="Letter spacing"
                  scrubLabel="Change letter spacing"
                  suffix="px"
                  min={-100}
                  max={200}
                  step={0.1}
                  onCommit={(value) => setTextStyle({ letterSpacing: value }, 'Change letter spacing')}
                />
              </div>
            </div>

            <div className="insp-grid insp-type-row">
              <div className="seg insp-seg-compact" role="group" aria-label="Text alignment">
                {(['left', 'center', 'right'] as const).map((align) => (
                  <button
                    key={align}
                    type="button"
                    className="seg-btn"
                    aria-label={`Align ${align}`}
                    title={`Align ${align}`}
                    aria-pressed={node.textAlign === align}
                    onClick={() => setTextStyle({ textAlign: align }, 'Change text alignment')}
                  >
                    <TextAlignIcon align={align} size={13} />
                  </button>
                ))}
              </div>
              <select
                id="insp-autosize"
                className="insp-select"
                aria-label="Text resizing"
                aria-describedby="insp-autosize-hint"
                title="Text resizing mode"
                value={node.autoSize}
                onChange={(event) => setTextStyle({ autoSize: event.target.value as TextAutoSize }, 'Text resizing')}
              >
                <option value="auto-width">Auto width</option>
                <option value="auto-height">Auto height</option>
                <option value="fixed">Fixed size</option>
              </select>
              <span id="insp-autosize-hint" className="sr-only">
                {node.autoSize === 'auto-width'
                  ? 'Wraps only at explicit line breaks.'
                  : node.autoSize === 'auto-height'
                    ? 'Wraps at width and grows vertically.'
                    : 'Wraps inside the frame; overflow is clipped and marked.'}
              </span>
            </div>

            <div className="insp-grid insp-type-row">
              <div className="seg insp-seg-compact" role="group" aria-label="Vertical alignment">
                {(['top', 'middle', 'bottom'] as const).map((valign) => (
                  <button
                    key={valign}
                    type="button"
                    className="seg-btn"
                    aria-label={`Vertical align ${valign}`}
                    title={node.autoSize === 'fixed' ? `Align ${valign}` : `Align ${valign} (applies in Fixed size)`}
                    aria-pressed={(node.verticalAlign ?? 'top') === valign}
                    onClick={() =>
                      setTextStyle({ verticalAlign: valign as TextVerticalAlign }, 'Change vertical alignment')
                    }
                  >
                    <VerticalAlignIcon align={valign} size={13} />
                  </button>
                ))}
              </div>
              <div className="seg insp-seg-compact text-style-seg" role="group" aria-label="Text style">
                <button
                  type="button"
                  className="seg-btn"
                  aria-label="Italic"
                  title="Italic"
                  aria-pressed={node.fontStyle === 'italic'}
                  onClick={() =>
                    setTextStyle(
                      { fontStyle: (node.fontStyle === 'italic' ? 'normal' : 'italic') as TextFontStyle },
                      'Toggle italic',
                    )
                  }
                >
                  <span style={{ fontStyle: 'italic', fontFamily: 'Georgia, serif' }}>I</span>
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  aria-label="Underline"
                  title="Underline"
                  aria-pressed={node.textDecoration === 'underline'}
                  onClick={() =>
                    setTextStyle(
                      {
                        textDecoration: (node.textDecoration === 'underline'
                          ? 'none'
                          : 'underline') as TextDecoration,
                      },
                      'Toggle underline',
                    )
                  }
                >
                  <span style={{ textDecoration: 'underline' }}>U</span>
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  aria-label="Strikethrough"
                  title="Strikethrough"
                  aria-pressed={node.textDecoration === 'line-through'}
                  onClick={() =>
                    setTextStyle(
                      {
                        textDecoration: (node.textDecoration === 'line-through'
                          ? 'none'
                          : 'line-through') as TextDecoration,
                      },
                      'Toggle strikethrough',
                    )
                  }
                >
                  <span style={{ textDecoration: 'line-through' }}>S</span>
                </button>
              </div>
            </div>

            <div className="insp-grid insp-type-row">
              <div className="seg insp-seg-compact text-style-seg" role="group" aria-label="Text direction">
                {(
                  [
                    { value: 'auto', label: 'Auto' },
                    { value: 'ltr', label: 'LTR' },
                    { value: 'rtl', label: 'RTL' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className="seg-btn"
                    aria-label={`Direction ${item.label}`}
                    title={`Text direction: ${item.label}`}
                    aria-pressed={(node.textDirection ?? 'auto') === item.value}
                    onClick={() =>
                      setTextStyle(
                        { textDirection: item.value as TextDirection },
                        'Change text direction',
                      )
                    }
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="seg insp-seg-compact text-style-seg" role="group" aria-label="Vertical trim">
                {(
                  [
                    {
                      value: 'none',
                      label: 'Std',
                      aria: 'standard',
                      title: 'Standard bounding box with symmetric half-leading',
                    },
                    {
                      value: 'cap',
                      label: 'Cap',
                      aria: 'cap',
                      title: 'Trim box tightly to cap height and baseline for optical centering',
                    },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className="seg-btn"
                    aria-label={`Vertical trim ${item.aria}`}
                    title={item.title}
                    aria-pressed={(node.verticalTrim ?? 'none') === item.value}
                    onClick={() =>
                      setTextStyle(
                        { verticalTrim: item.value as TextVerticalTrim },
                        'Change vertical trim',
                      )
                    }
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <details className="insp-disclosure">
              <summary>Type details</summary>
              <div className="insp-disclosure-body">
                <div className="insp-grid">
                  <div className="insp-cell" title="Paragraph spacing">
                    <span className="insp-axis">¶</span>
                    <NumberField
                      value={round(node.paragraphSpacing ?? 0)}
                      label="Paragraph spacing"
                      scrubLabel="Change paragraph spacing"
                      suffix="px"
                      min={0}
                      max={400}
                      step={1}
                      onCommit={(value) =>
                        setTextStyle({ paragraphSpacing: value }, 'Change paragraph spacing')
                      }
                    />
                  </div>
                  <div className="seg insp-seg-compact text-style-seg" role="group" aria-label="Text case">
                    {(
                      [
                        { value: 'none', label: 'Aa', title: 'Original case' },
                        { value: 'uppercase', label: 'AA', title: 'Uppercase' },
                        { value: 'lowercase', label: 'aa', title: 'Lowercase' },
                        { value: 'capitalize', label: 'Tt', title: 'Title case' },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.value}
                        type="button"
                        className="seg-btn"
                        aria-label={item.title}
                        title={item.title}
                        aria-pressed={(node.textTransform ?? 'none') === item.value}
                        onClick={() =>
                          setTextStyle(
                            { textTransform: item.value as TextTransform },
                            'Change text case',
                          )
                        }
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </details>
          </section>
        ) : null}

        {showFill ? (
          <section className="insp-section inspector-design-only">
            <div className={`insp-row${fill === null ? ' is-empty-head' : ''}`}>
              <span className="insp-label">{ed.inspFill}</span>
              {fill === null ? (
                <button
                  type="button"
                  className="insp-inline-add"
                  onClick={() => setSolidFill({ ...DEFAULT_FILL })}
                >
                  <PlusIcon size={12} />
                  <span>Add fill</span>
                </button>
              ) : (
                <span className="insp-num">
                  {node.type === 'text' ? '' : `${Math.round(fill.opacity * 100)}%`}
                </span>
              )}
            </div>
            {fill === null ? null : (
              <FillPaintControls
                fill={fill}
                size={node.size}
                gradientCapable={gradientCapable}
                allowOpacity={node.type !== 'text'}
                onSwitchType={convertFill}
                onSolidChange={(next) => setSolidFill(next)}
                onGradientChange={(next) => setGradientFill(next)}
                {...(node.type === 'text'
                  ? {}
                  : {
                      onRemove: () =>
                        fill.type === 'gradient' ? setGradientFill(null) : setSolidFill(null),
                    })}
              />
            )}
            {fill === null ? null : (
              <details className="insp-disclosure">
                <summary>Bind variables</summary>
                <div className="insp-disclosure-body">
                  {fill.type === 'solid' ? (
                    <VariableBindingField
                      label={`${node.type === 'text' ? 'Text' : 'Fill'} color variable`}
                      type="color"
                      value={node.variableBindings?.[fillBindingKey]}
                      variables={variables}
                      suggestedName={`${node.name} ${fillBindingKey}`}
                      onChange={(id) => {
                        if (id === null) store.unbindVariable(node.id, fillBindingKey);
                        else store.bindVariable(node.id, fillBindingKey, id);
                      }}
                      onCreate={(name) =>
                        createAndBind(
                          fillBindingKey,
                          'color',
                          fill.type === 'solid' ? fill.color : '#000000',
                          name,
                        )
                      }
                      onValueChange={(id, value) => store.updateVariable(id, { value }, 'Update variable')}
                    />
                  ) : null}
                  {node.type === 'text' ? null : (
                    <VariableBindingField
                      label="Fill opacity variable"
                      type="number"
                      value={node.variableBindings?.['fill.opacity']}
                      variables={variables}
                      suggestedName={`${node.name} fill.opacity`}
                      onChange={(id) => {
                        if (id === null) store.unbindVariable(node.id, 'fill.opacity');
                        else store.bindVariable(node.id, 'fill.opacity', id);
                      }}
                      onCreate={(name) => createAndBind('fill.opacity', 'number', fill.opacity, name)}
                      onValueChange={(id, value) => store.updateVariable(id, { value }, 'Update variable')}
                    />
                  )}
                </div>
              </details>
            )}
          </section>
        ) : null}

        {showStroke ? (
          <section className="insp-section inspector-design-only">
            <div className={`insp-row${stroke === null ? ' is-empty-head' : ''}`}>
              <span className="insp-label">{strokeLabel}</span>
              {stroke === null ? (
                <button
                  type="button"
                  className="insp-inline-add"
                  onClick={() => setStroke({ ...DEFAULT_STROKE })}
                >
                  <PlusIcon size={12} />
                  <span>{`Add ${strokeLabel.toLowerCase()}`}</span>
                </button>
              ) : (
                <span className="insp-num">{`${round(stroke.width)} px`}</span>
              )}
            </div>
            {stroke === null ? null : (
              <>
                <PaintRow
                  hex={stroke.color}
                  swatch={strokeCss(stroke)}
                  label={strokeLabel}
                  onColor={(hex) => setStroke({ ...stroke, color: hex })}
                  onRemove={() => setStroke(null)}
                >
                  <NumberField
                    value={round(stroke.width)}
                    label={`${strokeLabel} width`}
                    scrubLabel="Change stroke"
                    suffix="px"
                    min={0.1}
                    max={200}
                    step={0.5}
                    onCommit={(width) => setStroke({ ...stroke, width: clampStrokeWidth(width) })}
                  />
                </PaintRow>
                {showStrokeAlign ? (
                  <div
                    className="seg"
                    role="group"
                    aria-label={`${strokeLabel} alignment`}
                  >
                    {STROKE_ALIGNS.map((align) => (
                      <button
                        key={align}
                        type="button"
                        className="seg-btn"
                        aria-pressed={stroke.align === align}
                        aria-label={`${strokeAlignLabel(align)} ${strokeLabel.toLowerCase()}`}
                        title={`${strokeAlignLabel(align)} ${strokeLabel.toLowerCase()}`}
                        onClick={() => setStroke({ ...stroke, align })}
                      >
                        <StrokeAlignIcon align={align} />
                      </button>
                    ))}
                  </div>
                ) : null}
                {node.type === 'line' ? (
                  <div className="seg" role="group" aria-label="Cap style">
                    {LINE_CAPS.map((cap) => (
                      <button
                        key={cap}
                        type="button"
                        className="seg-btn"
                        aria-pressed={(node.capStyle ?? 'butt') === cap}
                        aria-label={`${lineCapLabel(cap)} cap`}
                        title={`${lineCapLabel(cap)} cap`}
                        onClick={() =>
                          store.update(node.id, { capStyle: cap }, 'Change line cap')
                        }
                      >
                        {lineCapLabel(cap)}
                      </button>
                    ))}
                  </div>
                ) : null}
                <details className="insp-disclosure">
                  <summary>Bind variables</summary>
                  <div className="insp-disclosure-body">
                    <VariableBindingField
                      label={`${strokeLabel} color variable`}
                      type="color"
                      value={node.variableBindings?.['stroke.color']}
                      variables={variables}
                      suggestedName={`${node.name} stroke.color`}
                      onChange={(id) => {
                        if (id === null) store.unbindVariable(node.id, 'stroke.color');
                        else store.bindVariable(node.id, 'stroke.color', id);
                      }}
                      onCreate={(name) => createAndBind('stroke.color', 'color', stroke.color, name)}
                      onValueChange={(id, value) => store.updateVariable(id, { value }, 'Update variable')}
                    />
                    <VariableBindingField
                      label={`${strokeLabel} width variable`}
                      type="number"
                      value={node.variableBindings?.['stroke.width']}
                      variables={variables}
                      suggestedName={`${node.name} stroke.width`}
                      onChange={(id) => {
                        if (id === null) store.unbindVariable(node.id, 'stroke.width');
                        else store.bindVariable(node.id, 'stroke.width', id);
                      }}
                      onCreate={(name) => createAndBind('stroke.width', 'number', stroke.width, name)}
                      onValueChange={(id, value) => store.updateVariable(id, { value }, 'Update variable')}
                    />
                  </div>
                </details>
              </>
            )}
          </section>
        ) : null}

        {node.type !== 'group' ? (
          <section className="insp-section effects-section inspector-design-only">
            <div className="insp-row">
              <span className="insp-label">{ed.inspEffects}</span>
              <span className="insp-num">
                {(shadowEffect !== undefined ? 1 : 0) +
                (blurEffect !== undefined ? 1 : 0) +
                (backgroundBlurEffect !== undefined ? 1 : 0) ||
                  ''}
              </span>
            </div>

            {shadowEffect === undefined ? null : (
              <div className={shadowEffect.visible ? 'effect-block' : 'effect-block effect-off'}>
                <PaintRow
                  hex={shadowEffect.color}
                  swatch={paintCss(shadowEffect)}
                  label="Drop shadow"
                  onColor={(hex) => updateShadowEffect({ color: hex }, 'Change shadow colour')}
                  onRemove={removeShadowEffect}
                />
                <div className="effect-grid">
                  <NumberField
                    value={round(shadowEffect.x)}
                    label="Shadow offset X"
                    scrubLabel="Change shadow offset"
                    suffix="px"
                    min={-200}
                    max={200}
                    step={1}
                    onCommit={(value) => updateShadowEffect({ x: value }, 'Change shadow offset')}
                  />
                  <NumberField
                    value={round(shadowEffect.y)}
                    label="Shadow offset Y"
                    scrubLabel="Change shadow offset"
                    suffix="px"
                    min={-200}
                    max={200}
                    step={1}
                    onCommit={(value) => updateShadowEffect({ y: value }, 'Change shadow offset')}
                  />
                  <NumberField
                    value={round(shadowEffect.blur)}
                    label="Shadow blur"
                    scrubLabel="Change shadow blur"
                    suffix="px"
                    min={0}
                    max={200}
                    step={1}
                    onCommit={(value) => updateShadowEffect({ blur: value }, 'Change shadow blur')}
                  />
                  <NumberField
                    value={Math.round(shadowEffect.opacity * 100)}
                    label="Shadow opacity"
                    scrubLabel="Change shadow opacity"
                    suffix="%"
                    min={0}
                    max={100}
                    step={1}
                    onCommit={(value) =>
                      updateShadowEffect({ opacity: value / 100 }, 'Change shadow opacity')
                    }
                  />
                </div>
                <EffectVisibilityToggle
                  visible={shadowEffect.visible}
                  label="Drop shadow"
                  onToggle={() =>
                    updateShadowEffect(
                      { visible: !shadowEffect.visible },
                      'Toggle drop shadow',
                    )
                  }
                />
              </div>
            )}

            {blurEffect === undefined ? null : (
              <div className={blurEffect.visible ? 'effect-block' : 'effect-block effect-off'}>
                <div className="effect-head">
                  <span className="effect-name">Layer blur</span>
                  <button
                    type="button"
                    className="paint-remove"
                    title="Remove layer blur"
                    aria-label="Remove layer blur"
                    onClick={removeBlurEffect}
                  >
                    <TrashIcon size={14} />
                  </button>
                </div>
                <NumberField
                  value={round(blurEffect.radius)}
                  label="Blur radius"
                  scrubLabel="Change blur radius"
                  suffix="px"
                  min={0}
                  max={100}
                  step={1}
                  onCommit={(value) => updateBlurEffect({ radius: value }, 'Change blur radius')}
                />
                <EffectVisibilityToggle
                  visible={blurEffect.visible}
                  label="Layer blur"
                  onToggle={() =>
                    updateBlurEffect({ visible: !blurEffect.visible }, 'Toggle layer blur')
                  }
                />
              </div>
            )}

            {backgroundBlurEffect === undefined ? null : (
              <div
                className={
                  backgroundBlurEffect.visible ? 'effect-block' : 'effect-block effect-off'
                }
              >
                <div className="effect-head">
                  <span className="effect-name">Background blur</span>
                  <button
                    type="button"
                    className="paint-remove"
                    title="Remove background blur"
                    aria-label="Remove background blur"
                    onClick={removeBackgroundBlurEffect}
                  >
                    <TrashIcon size={14} />
                  </button>
                </div>
                <div className="effect-grid">
                  <NumberField
                    value={round(backgroundBlurEffect.radius)}
                    label="Amount"
                    scrubLabel="Change background blur amount"
                    suffix="px"
                    min={0}
                    max={100}
                    step={1}
                    onCommit={(value) =>
                      updateBackgroundBlurEffect({ radius: value }, 'Change background blur amount')
                    }
                  />
                  <NumberField
                    value={round(backgroundBlurEffect.brightness ?? 100)}
                    label="Glass brightness"
                    scrubLabel="Change glass brightness"
                    suffix="%"
                    min={0}
                    max={200}
                    step={1}
                    onCommit={(value) =>
                      updateBackgroundBlurEffect({ brightness: value }, 'Change glass brightness')
                    }
                  />
                  <NumberField
                    value={round(backgroundBlurEffect.saturation ?? 100)}
                    label="Glass saturation"
                    scrubLabel="Change glass saturation"
                    suffix="%"
                    min={0}
                    max={200}
                    step={1}
                    onCommit={(value) =>
                      updateBackgroundBlurEffect({ saturation: value }, 'Change glass saturation')
                    }
                  />
                  <NumberField
                    value={round(backgroundBlurEffect.opacity ?? 100)}
                    label="Glass opacity"
                    scrubLabel="Change glass opacity"
                    suffix="%"
                    min={0}
                    max={100}
                    step={1}
                    onCommit={(value) =>
                      updateBackgroundBlurEffect({ opacity: value }, 'Change glass opacity')
                    }
                  />
                </div>
                <EffectVisibilityToggle
                  visible={backgroundBlurEffect.visible}
                  label="Background blur"
                  onToggle={toggleBackgroundBlurVisibility}
                />
                {glassCapable && fillHidesGlass ? (
                  <AddPaintButton
                    label="Fill is opaque — make it 30% for the glass"
                    onClick={() =>
                      store.transact('Adjust fill for glass', () =>
                        applyGlassSeedFill('Adjust fill for glass'),
                      )
                    }
                  />
                ) : null}
              </div>
            )}

            {shadowEffect === undefined ||
            blurEffect === undefined ||
            (backgroundBlurEffect === undefined && GLASS_NODE_TYPES.has(node.type)) ? (
              <div className="effects-add-row">
                {shadowEffect === undefined ? (
                  <button
                    type="button"
                    className="paint-add effect-add-chip"
                    onClick={() =>
                      setNodeEffects(
                        { ...nodeEffects, dropShadow: { ...DEFAULT_DROP_SHADOW } },
                        'Add drop shadow',
                      )
                    }
                  >
                    <PlusIcon size={11} />
                    <span>Drop shadow</span>
                  </button>
                ) : null}
                {blurEffect === undefined ? (
                  <button
                    type="button"
                    className="paint-add effect-add-chip"
                    onClick={() =>
                      setNodeEffects(
                        { ...nodeEffects, layerBlur: { ...DEFAULT_LAYER_BLUR } },
                        'Add layer blur',
                      )
                    }
                  >
                    <PlusIcon size={11} />
                    <span>Layer blur</span>
                  </button>
                ) : null}
                {backgroundBlurEffect === undefined && GLASS_NODE_TYPES.has(node.type) ? (
                  <button
                    type="button"
                    className="paint-add effect-add-chip"
                    onClick={addBackgroundBlur}
                  >
                    <PlusIcon size={11} />
                    <span>Background blur</span>
                  </button>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </aside>
    </ScrubBatchContext.Provider>
  );
}

/**
 * v48: memoized. The Inspector previously re-rendered on EVERY EditorShell
 * render — a camera pan fires one render per pointermove, and each of those
 * re-ran this ~2700-line panel tree with a full prop diff. Its props are all
 * stable (useCallback handlers, primitive flags, and the selection array that
 * only changes on real selection edits), so memo skips exactly the frames
 * that cannot change anything the Inspector shows. Store writes still
 * re-render it through `useDocumentForPanel` (throttled during bulk
 * transactions) — memo only silences parent-driven, no-op renders.
 */
export const Inspector = memo(InspectorBase);
