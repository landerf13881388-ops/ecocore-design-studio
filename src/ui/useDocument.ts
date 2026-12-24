import { useCallback, useSyncExternalStore } from 'react';
import type { DesignDocument, DocumentStore } from '../engine';

/** Subscribes a component to the store and returns the current snapshot. */
export function useDocument(store: DocumentStore): DesignDocument {
  const subscribe = useCallback(
    (onStoreChange: () => void) => store.subscribe(onStoreChange),
    [store],
  );
  return useSyncExternalStore(
    subscribe,
    useCallback(() => store.document, [store]),
  );
}

/**
 * v46: panel variant of `useDocument`.
 *
 * The side panels (shell, Inspector) re-rendered on every document write.
 * During a hundreds-layer drag that is one full React render of the panel
 * tree per coalesced commit — measured as the second-largest cost of a
 * 690-image drag after the alignment storm. None of it is visible work: a
 * position write changes nothing a panel shows at drag speed.
 *
 * While the open transaction has written at least this many nodes, panel
 * notifications are held back. The store's immutable snapshots make serving
 * the pre-gesture snapshot safe, and the transaction's close ALWAYS notifies
 * once more — `commitTransaction` flushes through the history emitter and a
 * rollback emits directly — so the final document re-renders the panels the
 * moment the gesture ends. Smaller transactions (single-layer drags, every
 * button and field edit) never reach the threshold and stay fully live.
 *
 * v47: 200 → 24. The original threshold only covered the 690-image drag;
 * the user's 170-image import wrote 170 nodes — below 200 — so the panels
 * re-rendered on every one of the 170 inserts and read as a mid-import
 * hitch. Any transaction writing ≥24 nodes is a bulk operation by
 * definition (the largest everyday edit — a multi-recolor — touches a
 * handful), so the bar stays far above interactive edits while covering
 * imports and mid-size selections.
 */
const PANEL_FREEZE_TRANSACTION_NODES = 24;

export function useDocumentForPanel(store: DocumentStore): DesignDocument {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const release = (): void => {
        // v52.14: a mutating pointer gesture pauses panel notifications
        // entirely (store.isPanelPaused) — a 1-photo drag writes one node per
        // coalesced frame, under the bulk bar, and the shell/Inspector/TopBar
        // re-rendered for nothing on every one of those commits. The gesture's
        // release and the transaction close both notify once more, so the
        // final document always re-renders the panels.
        if (
          store.openTransactionNodeCount < PANEL_FREEZE_TRANSACTION_NODES &&
          !store.isPanelPaused()
        ) {
          onStoreChange();
        }
      };
      const unsubscribeDocument = store.subscribe(release);
      const unsubscribeHistory = store.subscribeHistory(release);
      return () => {
        unsubscribeDocument();
        unsubscribeHistory();
      };
    },
    [store],
  );
  return useSyncExternalStore(
    subscribe,
    useCallback(() => store.document, [store]),
  );
}
