import { useEffect, useState } from 'react';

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
  description = 'Save changes before returning to the Start Center?',
  discardLabel = 'Discard and close',
  saveLabel = 'Save and close',
  testIdPrefix = 'close-project',
}: CloseProjectDialogProps) {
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
        className="modal-card close-project-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="close-project-title"
      >
        <header className="modal-head">
          <div>
            <h2 id="close-project-title">Unsaved changes</h2>
            <p>{description}</p>
          </div>
          <button
            type="button"
            className="modal-close"
            aria-label="Cancel close project"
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
            Cancel
          </button>
          <button
            type="button"
            className="modal-danger"
            data-testid={`${testIdPrefix}-discard`}
            onClick={onDiscard}
            disabled={saving}
          >
            {discardLabel}
          </button>
          <button
            type="button"
            className="modal-primary"
            data-testid={`${testIdPrefix}-save`}
            onClick={() => void saveAndClose()}
            disabled={saving}
          >
            {saving ? 'Saving…' : saveLabel}
          </button>
        </footer>
      </section>
    </div>
  );
}
