import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DOCUMENT_PRESETS,
  isValidArtboardSize,
  MAX_ARTBOARD_DIMENSION,
  type NewDocumentSpec,
} from '../engine';
import {
  aspectLabel,
  computeArtboardPreviewRect,
  megapixelsLabel,
  orientationLabel,
} from './new-document-preview';
import { useWorkspaceI18n } from './i18n-workspace';

interface NewDocumentDialogProps {
  readonly open: boolean;
  readonly dirty: boolean;
  readonly onClose: () => void;
  readonly onCreate: (spec: NewDocumentSpec) => void;
  readonly onSave: () => Promise<boolean>;
}

type PresetId = (typeof DOCUMENT_PRESETS)[number]['id'] | 'custom';

function parseWholeNumber(value: string): number {
  if (!/^\d+$/.test(value.trim())) return Number.NaN;
  return Number(value);
}

function PresetRatioGlyph({ width, height }: { readonly width: number; readonly height: number }) {
  const maxBox = 12;
  const scale = Math.min(maxBox / width, maxBox / height);
  const w = Math.max(4.5, Math.round(width * scale * 10) / 10);
  const h = Math.max(4.5, Math.round(height * scale * 10) / 10);
  const x = (16 - w) / 2;
  const y = (16 - h) / 2;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        rx="1.4"
        stroke="currentColor"
        strokeWidth="1.35"
      />
    </svg>
  );
}

function PresetCustomGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="2.25"
        y="3.25"
        width="11.5"
        height="9.5"
        rx="1.4"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeDasharray="2.2 1.8"
      />
      <path
        d="M8 5.75v4.5M5.75 8h4.5"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SwapOrientationIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.2 5.25h9.2m0 0L10.2 3.1m2.2 2.15L10.2 7.4M12.8 10.75H3.6m0 0 2.2-2.15m-2.2 2.15 2.2 2.15"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function NewDocumentDialog({ open, dirty, onClose, onCreate, onSave }: NewDocumentDialogProps) {
  const { w, dir, isRtl } = useWorkspaceI18n();
  const [selected, setSelected] = useState<PresetId>('blank');
  const [hovered, setHovered] = useState<PresetId | null>(null);
  const [customWidth, setCustomWidth] = useState('1440');
  const [customHeight, setCustomHeight] = useState('900');
  const [pending, setPending] = useState<NewDocumentSpec | null>(null);
  const [saving, setSaving] = useState(false);
  const widthInputRef = useRef<HTMLInputElement | null>(null);
  const lastValidPreviewRef = useRef<{ width: number; height: number }>({ width: 1440, height: 900 });

  useEffect(() => {
    if (!open) return;
    setSelected('blank');
    setHovered(null);
    setCustomWidth('1440');
    setCustomHeight('900');
    lastValidPreviewRef.current = { width: 1440, height: 900 };
    setPending(null);
    setSaving(false);
  }, [open]);

  const customSize = useMemo(
    () => ({ width: parseWholeNumber(customWidth), height: parseWholeNumber(customHeight) }),
    [customHeight, customWidth],
  );
  const selectedPreset = DOCUMENT_PRESETS.find((preset) => preset.id === selected);
  const width = selectedPreset?.width ?? customSize.width;
  const height = selectedPreset?.height ?? customSize.height;
  const valid = isValidArtboardSize(width, height);
  const spec: NewDocumentSpec = {
    documentName: selectedPreset?.id === 'blank' || selectedPreset === undefined ? 'Untitled' : selectedPreset.name,
    artboardName: selectedPreset?.name ?? 'Custom',
    width,
    height,
  };

  const previewSourceId = hovered ?? selected;
  const hoveredPreset =
    previewSourceId === 'custom'
      ? undefined
      : DOCUMENT_PRESETS.find((preset) => preset.id === previewSourceId);

  const previewWidth = hoveredPreset?.width ?? customSize.width;
  const previewHeight = hoveredPreset?.height ?? customSize.height;
  const previewValid = isValidArtboardSize(previewWidth, previewHeight);
  const previewName = hoveredPreset?.name ?? 'Custom';
  const previewCategory = hoveredPreset?.category ?? 'Custom Size';
  const isHoverPreview = hovered !== null && hovered !== selected;

  if (previewValid) {
    lastValidPreviewRef.current = { width: previewWidth, height: previewHeight };
  }

  const stageWidth = previewValid ? previewWidth : lastValidPreviewRef.current.width;
  const stageHeight = previewValid ? previewHeight : lastValidPreviewRef.current.height;
  const stageRect = useMemo(
    () => computeArtboardPreviewRect(stageWidth, stageHeight, 246, 174, 18),
    [stageHeight, stageWidth],
  );

  const submitSpec = (nextSpec: NewDocumentSpec): void => {
    if (!isValidArtboardSize(nextSpec.width, nextSpec.height)) return;
    if (dirty) {
      setPending(nextSpec);
      return;
    }
    onCreate(nextSpec);
  };

  const submit = (): void => {
    if (!valid) return;
    submitSpec(spec);
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (pending !== null) {
          setPending(null);
        } else {
          onClose();
        }
        return;
      }
      if (event.key === 'Enter' && pending === null && valid) {
        const target = event.target;
        if (target instanceof HTMLButtonElement && target.classList.contains('modal-secondary')) {
          return;
        }
        event.preventDefault();
        submitSpec(spec);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, pending, valid, spec, dirty, onClose, onCreate]);

  if (!open) return null;

  const selectBuiltInPreset = (preset: (typeof DOCUMENT_PRESETS)[number]): void => {
    setSelected(preset.id);
    setCustomWidth(String(preset.width));
    setCustomHeight(String(preset.height));
  };

  const selectCustomPreset = (): void => {
    setSelected('custom');
    requestAnimationFrame(() => {
      widthInputRef.current?.focus();
      widthInputRef.current?.select();
    });
  };

  const handleWidthChange = (nextValue: string): void => {
    if (selected !== 'custom') {
      setSelected('custom');
      if (selectedPreset !== undefined) {
        setCustomHeight(String(selectedPreset.height));
      }
    }
    setCustomWidth(nextValue);
  };

  const handleHeightChange = (nextValue: string): void => {
    if (selected !== 'custom') {
      setSelected('custom');
      if (selectedPreset !== undefined) {
        setCustomWidth(String(selectedPreset.width));
      }
    }
    setCustomHeight(nextValue);
  };

  const swapDimensions = (): void => {
    const currentW = selectedPreset !== undefined ? String(selectedPreset.width) : customWidth;
    const currentH = selectedPreset !== undefined ? String(selectedPreset.height) : customHeight;
    setSelected('custom');
    setHovered(null);
    setCustomWidth(currentH);
    setCustomHeight(currentW);
  };

  const discardAndCreate = (): void => {
    if (pending === null) return;
    const next = pending;
    setPending(null);
    onCreate(next);
  };

  const saveAndCreate = async (): Promise<void> => {
    if (pending === null || saving) return;
    setSaving(true);
    const saved = await onSave();
    setSaving(false);
    if (!saved) return;
    const next = pending;
    setPending(null);
    onCreate(next);
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) {
          if (pending !== null) setPending(null);
          else onClose();
        }
      }}
    >
      <section
        className={`modal-card new-document-dialog${isRtl ? ' is-rtl' : ''}`}
        dir={dir}
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-document-title"
      >
        {pending === null ? (
          <>
            <header className="modal-head new-doc-head">
              <div>
                <h2 id="new-document-title">{w.newDocTitle}</h2>
                <p>{w.newDocSubtitle}</p>
              </div>
              <button type="button" className="modal-close" aria-label={w.closeCancel} onClick={onClose}>
                ×
              </button>
            </header>

            <div className="new-doc-workspace">
              <div
                className="new-doc-preset-list"
                role="listbox"
                aria-label={w.newDocPresetsAria}
                onMouseLeave={() => setHovered(null)}
              >
                {DOCUMENT_PRESETS.map((preset) => {
                  const isSelected = selected === preset.id;
                  const isHovered = hovered === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-testid={`preset-option-${preset.id}`}
                      className={`new-doc-preset-row${isSelected ? ' is-selected' : ''}${isHovered ? ' is-hovered' : ''}`}
                      onMouseEnter={() => setHovered(preset.id)}
                      onFocus={() => setHovered(preset.id)}
                      onBlur={() => setHovered((prev) => (prev === preset.id ? null : prev))}
                      onClick={() => selectBuiltInPreset(preset)}
                      onDoubleClick={() => {
                        selectBuiltInPreset(preset);
                        submitSpec({
                          documentName: preset.id === 'blank' ? 'Untitled' : preset.name,
                          artboardName: preset.name,
                          width: preset.width,
                          height: preset.height,
                        });
                      }}
                    >
                      <span className="new-doc-preset-glyph">
                        <PresetRatioGlyph width={preset.width} height={preset.height} />
                      </span>
                      <span className="new-doc-preset-main">
                        <span className="new-doc-preset-name">{preset.name}</span>
                        <span className="new-doc-preset-cat">{preset.category}</span>
                      </span>
                      <span className="new-doc-preset-dims">
                        {preset.width}×{preset.height}
                      </span>
                    </button>
                  );
                })}

                <div className="new-doc-preset-divider" role="separator" />

                <button
                  type="button"
                  role="option"
                  aria-selected={selected === 'custom'}
                  data-testid="preset-option-custom"
                  className={`new-doc-preset-row is-custom${selected === 'custom' ? ' is-selected' : ''}${hovered === 'custom' ? ' is-hovered' : ''}`}
                  onMouseEnter={() => setHovered('custom')}
                  onFocus={() => setHovered('custom')}
                  onBlur={() => setHovered((prev) => (prev === 'custom' ? null : prev))}
                  onClick={selectCustomPreset}
                >
                  <span className="new-doc-preset-glyph">
                    <PresetCustomGlyph />
                  </span>
                  <span className="new-doc-preset-main">
                    <span className="new-doc-preset-name">{w.newDocCustom}</span>
                    <span className="new-doc-preset-cat">{w.newDocFreeform}</span>
                  </span>
                  <span className="new-doc-preset-dims">
                    {isValidArtboardSize(customSize.width, customSize.height)
                      ? `${customSize.width}×${customSize.height}`
                      : `≤ ${MAX_ARTBOARD_DIMENSION}`}
                  </span>
                </button>
              </div>

              <div className="new-doc-preview-pane">
                <div className="new-doc-stage-header">
                  <div className="new-doc-stage-title-row">
                    <span className="new-doc-stage-name">{previewName}</span>
                    <span className="new-doc-stage-sep" aria-hidden="true">·</span>
                    <span className="new-doc-stage-meta">
                      {previewValid
                        ? `${aspectLabel(previewWidth, previewHeight)} ${orientationLabel(previewWidth, previewHeight)} · ${megapixelsLabel(previewWidth, previewHeight)}`
                        : previewCategory}
                    </span>
                  </div>
                  <span className={`new-doc-stage-mode${isHoverPreview ? ' is-previewing' : ''}`}>
                    {isHoverPreview ? w.newDocHoverPreview : w.newDocSelected}
                  </span>
                </div>

                <div className="new-doc-stage" dir="ltr" data-testid="new-doc-preview-stage">
                  <div className="new-doc-stage-box">
                    <div
                      className={`new-doc-stage-artboard${previewValid ? '' : ' is-invalid'}`}
                      data-testid="new-doc-preview-artboard"
                      style={{
                        width: `${stageRect.width}px`,
                        height: `${stageRect.height}px`,
                      }}
                    >
                      <span className="new-doc-edge-width" aria-hidden="true">
                        {previewValid ? `${previewWidth} px` : '—'}
                      </span>
                      <span className="new-doc-edge-height" aria-hidden="true">
                        {previewValid ? `${previewHeight} px` : '—'}
                      </span>

                      <span className="new-doc-handle is-nw" aria-hidden="true" />
                      <span className="new-doc-handle is-ne" aria-hidden="true" />
                      <span className="new-doc-handle is-sw" aria-hidden="true" />
                      <span className="new-doc-handle is-se" aria-hidden="true" />

                      <span className="new-doc-crosshair-h" aria-hidden="true" />
                      <span className="new-doc-crosshair-v" aria-hidden="true" />
                    </div>
                  </div>

                  {!previewValid ? (
                    <div className="new-doc-stage-invalid-note">
                      Bounds must be 1–{MAX_ARTBOARD_DIMENSION} px
                    </div>
                  ) : null}
                </div>

                <div className="new-doc-dimensions-bar">
                  <label className="new-doc-dim-field">
                    <span className="new-doc-dim-label">{w.newDocWidth}</span>
                    <span className="new-doc-dim-input-wrap" dir="ltr">
                      <input
                        ref={widthInputRef}
                        aria-label="Custom width"
                        type="text"
                        inputMode="numeric"
                        value={selectedPreset !== undefined ? String(selectedPreset.width) : customWidth}
                        onChange={(event) => handleWidthChange(event.target.value)}
                      />
                      <span className="new-doc-dim-unit">px</span>
                    </span>
                  </label>

                  <button
                    type="button"
                    className="new-doc-swap-btn"
                    aria-label={w.newDocSwap === 'Swap orientation' ? 'Swap width and height' : w.newDocSwap}
                    title={w.newDocSwap}
                    onClick={swapDimensions}
                  >
                    <SwapOrientationIcon />
                  </button>

                  <label className="new-doc-dim-field">
                    <span className="new-doc-dim-label">{w.newDocHeight}</span>
                    <span className="new-doc-dim-input-wrap" dir="ltr">
                      <input
                        aria-label="Custom height"
                        type="text"
                        inputMode="numeric"
                        value={selectedPreset !== undefined ? String(selectedPreset.height) : customHeight}
                        onChange={(event) => handleHeightChange(event.target.value)}
                      />
                      <span className="new-doc-dim-unit">px</span>
                    </span>
                  </label>

                  {!valid ? (
                    <span className="custom-size-error new-doc-dim-error" role="alert">
                      {w.newDocAdjust} (1–{MAX_ARTBOARD_DIMENSION} px)
                    </span>
                  ) : null}
                </div>
              </div>
            </div>

            <footer className="modal-actions new-doc-actions">
              <span className="new-doc-footer-summary" dir="ltr">
                {valid ? `${spec.artboardName} · ${spec.width} × ${spec.height} px` : w.newDocAdjust}
              </span>
              <div className="new-doc-actions-btns">
                <button type="button" className="modal-secondary" onClick={onClose}>
                  {w.closeCancel}
                </button>
                <button type="button" className="modal-primary" disabled={!valid} onClick={submit}>
                  {w.newDocCreate} {spec.artboardName}
                </button>
              </div>
            </footer>
          </>
        ) : (
          <div className="confirm-panel">
            <span className="confirm-icon">!</span>
            <h2>{w.closeTitle}</h2>
            <p>{w.newDocDirtyDesc}</p>
            <div className="confirm-actions">
              <button type="button" className="modal-primary" disabled={saving} onClick={() => void saveAndCreate()}>
                {saving ? w.closeSaving : w.newDocSaveCreate}
              </button>
              <button type="button" className="modal-danger" onClick={discardAndCreate}>
                {w.newDocDiscardCreate}
              </button>
              <button type="button" className="modal-secondary" onClick={() => setPending(null)}>
                {w.closeCancel}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
