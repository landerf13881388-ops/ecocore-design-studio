import { useEffect, useState } from 'react';
import { useWorkspaceI18n } from './i18n-workspace';

interface CloseProjectDialogProps {
  readonly open: boolean;
  readonly onCancel: () => void;
  readonly onDiscard: () => void;
  readonly onSave: () => Promise<boolean>;
  readonly onSaved: () => void;
  /** Copy overrides — the same dialog also serves the app-exit guard. */
  readonly description?: string;
  readonly discardLabel?: string;
  readonly saveLabel?: string;
  /** Prefix for the action test ids, so two instances never collide. */
  readonly testIdPrefix?: string;
}

export function CloseProjectDialog({
  open,
  onCancel,
  onDiscard,
  onSave,
  onSaved,
  description,
  discardLabel,
  saveLabel,
  testIdPrefix = 'close-project',
}: CloseProjectDialogProps) {
  const { w, dir, isRtl } = useWorkspaceI18n();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) setSaving(false);
  }, [open]);

  if (!open) return null;

  const saveAndClose = async (): Promise<void> => {
    if (saving) return;
    setSaving(true);
    const saved = await onSave();
    if (saved) {
      onSaved();
      return;
    }
    setSaving(false);
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        className={`modal-card close-project-dialog${isRtl ? ' is-rtl' : ''}`}
        dir={dir}
        role="dialog"
        aria-modal="true"
        aria-labelledby="close-project-title"
      >
        <header className="modal-head">
          <div>
            <h2 id="close-project-title">{w.closeTitle}</h2>
            <p>{description ?? w.closeDesc}</p>
          </div>
          <button
            type="button"
            className="modal-close"
            aria-label={w.closeCancel}
            onClick={onCancel}
            disabled={saving}
          >
            ×
          </button>
        </header>
        <footer className="modal-actions">
          <button
            type="button"
            className="modal-secondary"
            data-testid={`${testIdPrefix}-cancel`}
            onClick={onCancel}
            disabled={saving}
          >
            {w.closeCancel}
          </button>
          <button
            type="button"
            className="modal-danger"
            data-testid={`${testIdPrefix}-discard`}
            onClick={onDiscard}
            disabled={saving}
          >
            {discardLabel ?? w.closeDiscard}
          </button>
          <button
            type="button"
            className="modal-primary"
            data-testid={`${testIdPrefix}-save`}
            onClick={() => void saveAndClose()}
            disabled={saving}
          >
            {saving ? w.closeSaving : (saveLabel ?? w.closeSave)}
          </button>
        </footer>
      </section>
    </div>
  );
}
