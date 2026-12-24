import { memo, useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import type { DocumentStore } from '../../engine/document/store';
import type { NodeId } from '../../engine/scene/ids';
import type { Camera } from '../../engine/viewport/camera';
import type { Tool } from '../tool';
import { collectDeviceInfo, BENCH_APP_VERSION } from './bench-core';
import {
  QA_HARNESS_VERSION,
  appendQaAction,
  createScenarioResult,
  formatQaReportText,
  qaReportStatus,
  type QaActionRecord,
  type QaArtifactReference,
  type QaReport,
  type QaScenarioResult,
  type QaTraceEvent,
  validateDocumentTree,
  validateSelection,
} from './qa-core';
import { emitTraceLine } from '../../engine/document/trace-echo';
import { downloadTextFile, timestampSlug as sharedTimestampSlug } from '../download';
import { runFunctionalQaWorkflows } from './qa-driver';

export interface FunctionalQaDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly store: DocumentStore;
  readonly selection: readonly NodeId[];
  readonly cameraRef: MutableRefObject<Camera>;
  readonly onCameraChange: (camera: Camera) => void;
  readonly tool: Tool;
  readonly onToolChange: (tool: Tool) => void;
  readonly onSelectionChange: (selection: NodeId[]) => void;
  readonly onNotify?: (message: string) => void;
}

function timestampSlug(): string {
  return sharedTimestampSlug();
}

function statusClass(status: ReturnType<typeof qaReportStatus>): string {
  if (status === 'pass') return 'perf-finding-ok';
  if (status === 'warn') return 'perf-finding-warn';
  return 'perf-finding-bad';
}

function findingClass(severity: string): string {
  if (severity === 'low') return 'perf-finding-ok';
  if (severity === 'medium') return 'perf-finding-warn';
  return 'perf-finding-bad';
}

function collectQaArtifactRefs(): {
  screenshotRefs: readonly QaArtifactReference[];
  traceRefs: readonly QaArtifactReference[];
} {
  const screenshotRefs = Array.from(document.querySelectorAll('canvas')).map(
    (canvas, index): QaArtifactReference => ({
      kind: 'screenshot',
      label: `live canvas ${index + 1}`,
      ref: `canvas:${index}:${canvas.width}x${canvas.height}`,
    }),
  );
  return {
    screenshotRefs,
    traceRefs: [
      {
        kind: 'trace',
        label: 'console/terminal Functional QA trace',
        ref: '[Studio][FunctionalQA]',
      },
    ],
  };
}

/**
 * Functional QA panel. V1 keeps the safe read-only snapshot; V2 adds
 * deterministic pointer/wheel/history workflows through the real canvas and
 * shell entry points. Temporary fixture mutations are restored before the
 * report completes; Save, persistence and performance counters stay outside
 * this mode.
 */
export const FunctionalQaDialog = memo(function FunctionalQaDialog({
  open,
  onClose,
  store,
  selection,
  cameraRef,
  onCameraChange,
  tool,
  onToolChange,
  onSelectionChange,
  onNotify,
}: FunctionalQaDialogProps) {
  const [report, setReport] = useState<QaReport | null>(null);
  const runningRef = useRef(false);
  const selectionRef = useRef<readonly NodeId[]>(selection);
  selectionRef.current = selection;

  useEffect(() => {
    if (!open) return;
    return () => {
      runningRef.current = false;
    };
  }, [open]);

  const runChecks = (): void => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      const startedAt = performance.now();
      const startedAtIso = new Date().toISOString();
      const actions: readonly QaActionRecord[] = appendQaAction(
        [],
        'capture-document-and-selection',
        0,
        {
          nodeCount: Object.keys(store.nodes).length,
          selectionCount: selection.length,
          rootId: store.rootId,
        },
      );
      const events: readonly QaTraceEvent[] = [
        {
          atMs: 0,
          kind: 'action',
          name: 'capture-document-and-selection',
          data: {
            nodeCount: Object.keys(store.nodes).length,
            selectionCount: selection.length,
          },
        },
      ];
      const findings = [
        ...validateDocumentTree(store.nodes, store.rootId),
        ...validateSelection(selection, store.nodes),
      ];
      const scenario: QaScenarioResult = createScenarioResult({
        id: 'document-invariants',
        label: 'Document and selection invariants',
        startedAtIso,
        durationMs: Math.max(0, performance.now() - startedAt),
        actions,
        events: [
          ...events,
          {
            atMs: Math.max(0, performance.now() - startedAt),
            kind: 'assertion',
            name: 'validate-document-and-selection',
            data: { findings: findings.length },
          },
        ],
        findings,
        notes: [
          'read-only snapshot of the live editor state',
          'no Save/Open, persistence or benchmark counters were touched',
        ],
        replay: actions.map((action) => ({
          index: action.index,
          name: action.name,
          ...(action.input === undefined ? {} : { input: action.input }),
        })),
      });
      const artifacts = collectQaArtifactRefs();
      const nextReport: QaReport = {
        kind: 'functional-qa',
        appVersion: BENCH_APP_VERSION,
        harnessVersion: QA_HARNESS_VERSION,
        startedAtIso,
        device: collectDeviceInfo(),
        source: 'real-app-entry-points',
        scenarios: [scenario],
        ...artifacts,
        notes: [
          'V2 includes real pointer/wheel/history workflow replay; snapshot mode remains read-only.',
          'Performance budgets remain in the performance benchmark report.',
        ],
      };
      emitTraceLine('[Studio][FunctionalQA]', nextReport);
      setReport(nextReport);
      const status = qaReportStatus(nextReport);
      onNotify?.(`Functional QA snapshot: ${status.toUpperCase()}`);
    } catch (error) {
      onNotify?.(`Functional QA failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      runningRef.current = false;
    }
  };

  const runWorkflowChecks = async (): Promise<void> => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      const startedAtIso = new Date().toISOString();
      const scenarios = await runFunctionalQaWorkflows({
        store,
        cameraRef,
        tool,
        onToolChange,
        onCameraChange,
        onSelectionChange,
        getSelection: () => selectionRef.current,
      });
      const artifacts = collectQaArtifactRefs();
      const nextReport: QaReport = {
        kind: 'functional-qa',
        appVersion: BENCH_APP_VERSION,
        harnessVersion: QA_HARNESS_VERSION,
        startedAtIso,
        device: collectDeviceInfo(),
        source: 'real-app-entry-points',
        scenarios,
        ...artifacts,
        notes: [
          'V2 real-entry-point workflows: pointer drag, wheel pan/zoom, and EditorShell undo/redo.',
          'Temporary mutation fixtures are restored through the real Ctrl/Cmd+Z path.',
          'No Save/Open, persistence or performance benchmark counters were touched.',
          'Performance budgets remain in the separate performance benchmark report.',
        ],
      };
      emitTraceLine('[Studio][FunctionalQA]', nextReport);
      setReport(nextReport);
      onNotify?.(`Functional QA workflows: ${qaReportStatus(nextReport).toUpperCase()}`);
    } catch (error) {
      onNotify?.(`Functional QA workflows failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      runningRef.current = false;
    }
  };

  const downloadJson = (): void => {
    if (report === null) return;
    downloadTextFile(
      `studio-qa-${timestampSlug()}.json`,
      JSON.stringify(report, null, 2),
      'application/json',
    );
  };

  const downloadText = (): void => {
    if (report === null) return;
    downloadTextFile(`studio-qa-${timestampSlug()}.txt`, formatQaReportText(report), 'text/plain');
  };

  const copyText = (): void => {
    if (report === null) return;
    void navigator.clipboard
      .writeText(formatQaReportText(report))
      .then(() => onNotify?.('Functional QA report copied to clipboard.'))
      .catch(() => onNotify?.('Clipboard copy was blocked — use Download .txt instead.'));
  };

  if (!open) return null;
  const status = report === null ? null : qaReportStatus(report);

  return (
    <div
      className="perf-bench"
      role="dialog"
      aria-label="Functional QA"
      data-testid="functional-qa"
    >
      <header className="perf-bench-head">
        <span>Functional QA · {QA_HARNESS_VERSION}</span>
        <button
          type="button"
          className="palette-row-close"
          aria-label="Close functional QA"
          title="Close"
          onClick={onClose}
        >
          ×
        </button>
      </header>
      <div className="perf-bench-body">
        <p className="perf-bench-hint">
          Snapshot mode is read-only. Workflow mode drives real pointer, wheel and history entry
          points, creates a temporary overlapping fixture, then restores it through undo. If an
          existing redo branch is present, workflow mode blocks mutation rather than discarding it;
          redo to the latest state first. Save and persistence are not exercised, and the
          Performance benchmark remains a separate report.
        </p>
        <div className="perf-bench-actions">
          <button
            type="button"
            className="perf-bench-run"
            onClick={runChecks}
            data-testid="functional-qa-run"
          >
            Run QA snapshot
          </button>
          <button
            type="button"
            className="perf-bench-run"
            onClick={() => void runWorkflowChecks()}
            data-testid="functional-qa-workflows"
          >
            Run real workflows
          </button>
        </div>
        {report === null || status === null ? null : (
          <div className="perf-bench-results" data-testid="functional-qa-results">
            <p className={statusClass(status)}>
              QA status: <strong>{status.toUpperCase()}</strong>
            </p>
            <p className="perf-bench-meta">
              Artifacts: {report.screenshotRefs.length} screenshot ref · {report.traceRefs.length}{' '}
              trace ref
            </p>
            {report.scenarios.map((scenario) => (
              <section key={scenario.id}>
                <p className={statusClass(scenario.status)}>
                  {scenario.id}: {scenario.status.toUpperCase()} · {scenario.actions.length} action
                  {scenario.actions.length === 1 ? '' : 's'}
                </p>
                <ul className="perf-bench-findings">
                  {scenario.findings.length === 0 ? (
                    <li className="perf-finding-ok">No functional findings.</li>
                  ) : (
                    scenario.findings.map((item) => (
                      <li key={`${item.code}-${item.message}`} className={findingClass(item.severity)}>
                        [{item.severity.toUpperCase()}] {item.code}: {item.message}
                      </li>
                    ))
                  )}
                </ul>
              </section>
            ))}
            <div className="perf-bench-actions">
              <button type="button" onClick={downloadText}>
                Download QA .txt
              </button>
              <button type="button" onClick={downloadJson}>
                Download QA .json
              </button>
              <button type="button" onClick={copyText}>
                Copy QA report
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
