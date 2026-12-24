/**
 * v52.20 — Functional QA core.
 *
 * This is deliberately separate from bench-core.ts. The performance benchmark
 * measures frame/Long Task budgets; this module records user-workflow actions,
 * document invariants and replay data. A run can therefore say "the frame rate
 * was healthy but selection was wrong" without mixing the two verdict systems.
 *
 * The runner that drives the real canvas lives at the UI boundary. Everything
 * here is pure and serialisable so a Windows/Tauri run produces a lossless
 * JSON report plus a copy/paste-friendly TXT report.
 */
import type { DesignDocument } from '../../engine/document/document';
import type { NodeId } from '../../engine/scene/ids';
import type { NodeMap } from '../../engine/scene/scene';
import type { DeviceInfo } from './bench-core';

export const QA_HARNESS_VERSION = 'qa-v2';

export type QaSeverity = 'blocker' | 'high' | 'medium' | 'low';
export type QaStatus = 'pass' | 'fail' | 'warn' | 'blocked';
export type QaEventKind = 'action' | 'observation' | 'assertion' | 'error';
export type QaRunKind = 'functional-qa';

export interface QaScalarMap {
  readonly [key: string]: string | number | boolean | null;
}

export interface QaActionRecord {
  readonly index: number;
  readonly atMs: number;
  readonly name: string;
  readonly input?: QaScalarMap;
}

export interface QaTraceEvent {
  readonly atMs: number;
  readonly kind: QaEventKind;
  readonly name: string;
  readonly data?: QaScalarMap;
}

export interface QaReplayStep {
  readonly index: number;
  readonly name: string;
  readonly input?: QaScalarMap;
}

export interface QaFinding {
  readonly code: string;
  readonly severity: QaSeverity;
  readonly message: string;
  readonly expected?: string;
  readonly actual?: string;
  readonly actionIndex?: number;
}

export interface QaScenarioResult {
  readonly id: string;
  readonly label: string;
  readonly status: QaStatus;
  readonly startedAtIso: string;
  readonly durationMs: number;
  readonly actions: readonly QaActionRecord[];
  readonly events: readonly QaTraceEvent[];
  readonly findings: readonly QaFinding[];
  readonly notes: readonly string[];
  readonly replay: readonly QaReplayStep[];
}

export interface QaArtifactReference {
  readonly kind: 'screenshot' | 'trace';
  readonly label: string;
  /** A stable browser/console reference, not a hidden binary payload. */
  readonly ref: string;
}

export interface QaReport {
  readonly kind: QaRunKind;
  readonly appVersion: string;
  readonly harnessVersion: string;
  readonly startedAtIso: string;
  readonly device: DeviceInfo;
  readonly source: 'real-app-entry-points';
  readonly scenarios: readonly QaScenarioResult[];
  readonly screenshotRefs: readonly QaArtifactReference[];
  readonly traceRefs: readonly QaArtifactReference[];
  readonly notes: readonly string[];
}

export interface QaScenarioDefinition {
  readonly id: string;
  readonly label: string;
  readonly tier: 'smoke' | 'regression' | 'soak';
  readonly description: string;
}

/** The first small, deterministic workflow set. No Save algorithm is driven here. */
export const FUNCTIONAL_QA_SCENARIOS: readonly QaScenarioDefinition[] = [
  {
    id: 'selection-drag-undo',
    label: 'Selection, drag, undo and redo',
    tier: 'smoke',
    description: 'Real pointer drag followed by document and history oracles.',
  },
  {
    id: 'z-order-hit-test',
    label: 'Z-order and selection hit-test',
    tier: 'smoke',
    description: 'Overlapping nodes must select the visually topmost node.',
  },
  {
    id: 'document-invariants',
    label: 'Document and selection invariants',
    tier: 'smoke',
    description: 'Tree links and selection ids must remain structurally valid.',
  },
  {
    id: 'camera-gesture-observation',
    label: 'Camera gesture observation',
    tier: 'regression',
    description: 'Camera input is recorded alongside performance annotations.',
  },
];

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function finding(
  code: string,
  severity: QaSeverity,
  message: string,
  extra: Omit<QaFinding, 'code' | 'severity' | 'message'> = {},
): QaFinding {
  return { code, severity, message, ...extra };
}

/** Converts findings into the scenario-level status without hiding warnings. */
export function qaStatusForFindings(findings: readonly QaFinding[]): QaStatus {
  if (findings.some((item) => item.severity === 'blocker')) return 'blocked';
  if (findings.some((item) => item.severity === 'high')) return 'fail';
  if (findings.length > 0) return 'warn';
  return 'pass';
}

export function qaReportStatus(report: QaReport): QaStatus {
  if (report.scenarios.some((scenario) => scenario.status === 'blocked')) return 'blocked';
  if (report.scenarios.some((scenario) => scenario.status === 'fail')) return 'fail';
  if (report.scenarios.some((scenario) => scenario.status === 'warn')) return 'warn';
  return 'pass';
}

/**
 * Stable JSON for document checkpoints. Object keys are sorted, array order is
 * preserved because child/layer order is functional state, and no bytes are
 * written or read. This is an in-memory QA oracle, not a persistence path.
 */
export function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(source)
        .sort()
        .map((key) => [key, stableValue(source[key])]),
    );
  }
  return value;
}

export function documentFingerprint(document: DesignDocument): string {
  return JSON.stringify(stableValue(document));
}

/**
 * Structural tree oracle. It is intentionally independent from rendering and
 * persistence so it can run after any tool action, including a drag frame.
 */
export function validateDocumentTree(
  nodes: NodeMap,
  rootId: NodeId,
): readonly QaFinding[] {
  const findings: QaFinding[] = [];
  const root = nodes[rootId];
  if (root === undefined) {
    return [
      finding('root-missing', 'blocker', `Document root ${rootId} is missing.`, {
        expected: 'root node exists',
        actual: 'root node missing',
      }),
    ];
  }
  if (root.parent !== null) {
    findings.push(
      finding('root-parent', 'blocker', 'Document root has a parent.', {
        expected: 'root.parent = null',
        actual: text(root.parent),
      }),
    );
  }

  for (const [id, node] of Object.entries(nodes)) {
    if (id !== node.id) {
      findings.push(
        finding('node-key-mismatch', 'blocker', `Node map key ${id} does not match node.id.`, {
          expected: id,
          actual: node.id,
        }),
      );
    }
    if (id !== rootId && node.parent === null) {
      findings.push(
        finding('orphan-node', 'high', `Node ${id} is not attached to the document root.`, {
          expected: 'reachable from root',
          actual: 'parent = null',
        }),
      );
    }
    if (node.parent !== null) {
      const parent = nodes[node.parent];
      if (parent === undefined) {
        findings.push(
          finding('missing-parent', 'blocker', `Node ${id} points to missing parent ${node.parent}.`, {
            expected: 'parent exists',
            actual: node.parent,
          }),
        );
      } else if (!parent.children.includes(id as NodeId)) {
        findings.push(
          finding('parent-child-mismatch', 'blocker', `Parent ${node.parent} does not list child ${id}.`, {
            expected: `${node.parent}.children includes ${id}`,
            actual: text(parent.children),
          }),
        );
      }
    }
    const seenChildren = new Set<NodeId>();
    for (const childId of node.children) {
      if (seenChildren.has(childId)) {
        findings.push(
          finding('duplicate-child', 'blocker', `Node ${id} lists child ${childId} more than once.`),
        );
      }
      seenChildren.add(childId);
      const child = nodes[childId];
      if (child === undefined) {
        findings.push(
          finding('missing-child', 'blocker', `Node ${id} points to missing child ${childId}.`, {
            expected: 'child exists',
            actual: childId,
          }),
        );
      } else if (child.parent !== id) {
        findings.push(
          finding('child-parent-mismatch', 'blocker', `Child ${childId} does not point back to ${id}.`, {
            expected: `${childId}.parent = ${id}`,
            actual: text(child.parent),
          }),
        );
      }
    }
  }

  const visiting = new Set<NodeId>();
  const visited = new Set<NodeId>();
  const walk = (id: NodeId): void => {
    if (visiting.has(id)) {
      findings.push(
        finding('cycle', 'blocker', `Document tree contains a cycle at ${id}.`, {
          expected: 'acyclic parent/child graph',
          actual: `cycle through ${id}`,
        }),
      );
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    const node = nodes[id];
    if (node !== undefined) {
      for (const childId of node.children) walk(childId);
    }
    visiting.delete(id);
    visited.add(id);
  };
  walk(rootId);
  for (const id of Object.keys(nodes)) {
    if (!visited.has(id as NodeId)) {
      findings.push(
        finding('unreachable-node', 'high', `Node ${id} is unreachable from the document root.`),
      );
    }
  }
  return findings;
}

export function validateSelection(
  selection: readonly NodeId[],
  nodes: NodeMap,
): readonly QaFinding[] {
  const findings: QaFinding[] = [];
  const seen = new Set<NodeId>();
  for (const id of selection) {
    if (seen.has(id)) {
      findings.push(finding('duplicate-selection', 'high', `Selection contains ${id} more than once.`));
    }
    seen.add(id);
    if (nodes[id] === undefined) {
      findings.push(
        finding('missing-selection-node', 'high', `Selection points to missing node ${id}.`, {
          expected: 'selected node exists',
          actual: 'node missing',
        }),
      );
    }
  }
  return findings;
}

export interface QaDivergence {
  readonly path: string;
  readonly expected: string;
  readonly actual: string;
}

/** Returns the first deterministic JSON-path divergence between two values. */
export function firstDivergence(
  expected: unknown,
  actual: unknown,
  path = '$',
): QaDivergence | null {
  if (Object.is(expected, actual)) return null;
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) {
      return { path, expected: text(expected), actual: text(actual) };
    }
    if (expected.length !== actual.length) {
      return {
        path: `${path}.length`,
        expected: String(expected.length),
        actual: String(actual.length),
      };
    }
    for (let index = 0; index < expected.length; index += 1) {
      const divergence = firstDivergence(expected[index], actual[index], `${path}[${index}]`);
      if (divergence !== null) return divergence;
    }
    return null;
  }
  if (
    expected !== null &&
    actual !== null &&
    typeof expected === 'object' &&
    typeof actual === 'object'
  ) {
    const expectedRecord = expected as Record<string, unknown>;
    const actualRecord = actual as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(expectedRecord), ...Object.keys(actualRecord)])].sort();
    for (const key of keys) {
      if (!(key in expectedRecord) || !(key in actualRecord)) {
        return {
          path: `${path}.${key}`,
          expected: text(expectedRecord[key]),
          actual: text(actualRecord[key]),
        };
      }
      const divergence = firstDivergence(expectedRecord[key], actualRecord[key], `${path}.${key}`);
      if (divergence !== null) return divergence;
    }
    return null;
  }
  return { path, expected: text(expected), actual: text(actual) };
}

export function expectDocumentChanged(
  before: DesignDocument,
  after: DesignDocument,
  code: string,
  label: string,
): QaFinding | null {
  if (documentFingerprint(before) !== documentFingerprint(after)) return null;
  return finding(code, 'high', `${label} did not change the document.`, {
    expected: 'document fingerprint changes',
    actual: 'fingerprint unchanged',
  });
}

export function expectDocumentEqual(
  expected: DesignDocument,
  actual: DesignDocument,
  code: string,
  label: string,
): QaFinding | null {
  const divergence = firstDivergence(expected, actual);
  if (divergence === null) return null;
  return finding(code, 'high', `${label} did not restore the expected document state.`, {
    expected: `document fingerprints equal; first divergence ${divergence.path} = ${divergence.expected}`,
    actual: `first divergence ${divergence.path} = ${divergence.actual}`,
  });
}

export function expectNodePositionChanged(
  before: DesignDocument,
  after: DesignDocument,
  nodeId: NodeId,
  code = 'position-unchanged',
): QaFinding | null {
  const beforeNode = before.nodes[nodeId];
  const afterNode = after.nodes[nodeId];
  if (beforeNode === undefined || afterNode === undefined) {
    return finding(code, 'blocker', `Cannot compare position of missing node ${nodeId}.`);
  }
  if (
    beforeNode.position.x !== afterNode.position.x ||
    beforeNode.position.y !== afterNode.position.y
  ) {
    return null;
  }
  return finding(code, 'high', `Node ${nodeId} did not move.`, {
    expected: 'position changes after drag',
    actual: `unchanged at ${beforeNode.position.x},${beforeNode.position.y}`,
  });
}

export function expectTopmostSelection(
  selection: readonly NodeId[],
  expectedId: NodeId,
): QaFinding | null {
  if (selection.length === 1 && selection[0] === expectedId) return null;
  return finding('wrong-hit-target', 'high', 'Hit-test selected the wrong node.', {
    expected: expectedId,
    actual: selection.length === 0 ? 'empty selection' : selection.join(', '),
  });
}

export function appendQaAction(
  actions: readonly QaActionRecord[],
  name: string,
  atMs: number,
  input?: QaScalarMap,
): readonly QaActionRecord[] {
  const action: QaActionRecord = {
    index: actions.length,
    atMs: Math.max(0, atMs),
    name,
    ...(input === undefined ? {} : { input }),
  };
  return [...actions, action];
}

export function createScenarioResult(
  input: Omit<QaScenarioResult, 'status'>,
): QaScenarioResult {
  return { ...input, status: qaStatusForFindings(input.findings) };
}

function severityTag(severity: QaSeverity): string {
  return severity.toUpperCase();
}

export function formatQaReportText(report: QaReport): string {
  const lines: string[] = [];
  const status = qaReportStatus(report).toUpperCase();
  lines.push(`Studio Functional QA — ${report.appVersion} — ${status}`);
  lines.push(`Harness: ${report.harnessVersion}`);
  lines.push(`Started: ${report.startedAtIso}`);
  lines.push(`Source: ${report.source}`);
  lines.push(`Runtime: ${report.device.runtime}`);
  lines.push(`Platform: ${report.device.platform}`);
  lines.push(`GPU: ${report.device.gpu ?? 'unavailable'}`);
  lines.push(`Screenshot refs: ${report.screenshotRefs.length}`);
  for (const ref of report.screenshotRefs) lines.push(`  screenshot: ${ref.label} -> ${ref.ref}`);
  lines.push(`Trace refs: ${report.traceRefs.length}`);
  for (const ref of report.traceRefs) lines.push(`  trace: ${ref.label} -> ${ref.ref}`);
  lines.push('');
  for (const scenario of report.scenarios) {
    lines.push(
      `[${scenario.status.toUpperCase()}] ${scenario.id} — ${scenario.label} (${scenario.durationMs.toFixed(0)} ms)`,
    );
    lines.push(`  actions: ${scenario.actions.length} · replay steps: ${scenario.replay.length}`);
    for (const note of scenario.notes) lines.push(`  note: ${note}`);
    for (const item of scenario.findings) {
      const action = item.actionIndex === undefined ? '' : ` @action ${item.actionIndex}`;
      lines.push(`  [${severityTag(item.severity)}] ${item.code}${action}: ${item.message}`);
      if (item.expected !== undefined) lines.push(`    expected: ${item.expected}`);
      if (item.actual !== undefined) lines.push(`    actual: ${item.actual}`);
    }
    if (scenario.findings.length === 0) lines.push('  [OK] no functional findings');
  }
  lines.push('');
  lines.push('JSON report contains full actions, observations, findings and replay steps.');
  lines.push('Performance budgets remain in the separate performance benchmark report.');
  return lines.join('\n');
}

export function qaReportHasBlockingFindings(report: QaReport): boolean {
  return report.scenarios.some((scenario) =>
    scenario.findings.some((item) => item.severity === 'blocker' || item.severity === 'high'),
  );
}
