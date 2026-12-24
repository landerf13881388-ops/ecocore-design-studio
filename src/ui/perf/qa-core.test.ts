import { describe, expect, it } from 'vitest';
import { createDocument } from '../../engine/document/document';
import { createFrame, createRect } from '../../engine/scene/factory';
import type { NodeMap } from '../../engine/scene/scene';
import {
  FUNCTIONAL_QA_SCENARIOS,
  QA_HARNESS_VERSION,
  createScenarioResult,
  documentFingerprint,
  expectDocumentChanged,
  expectDocumentEqual,
  expectNodePositionChanged,
  firstDivergence,
  expectTopmostSelection,
  formatQaReportText,
  qaReportHasBlockingFindings,
  qaReportStatus,
  qaStatusForFindings,
  stableValue,
  validateDocumentTree,
  validateSelection,
  type QaReport,
  type QaScenarioResult,
} from './qa-core';

function device(): QaReport['device'] {
  return {
    userAgent: 'qa-test-agent',
    platform: 'Win32',
    threads: 16,
    deviceMemoryGB: 32,
    devicePixelRatio: 1,
    screen: '1920×1080',
    viewport: '1200×800',
    gpu: 'QA GPU',
    runtime: 'Tauri WebView (desktop app)',
  };
}

function validScene(): ReturnType<typeof createDocument> {
  const document = createDocument('QA fixture');
  const frame = createFrame({ id: 'qa-frame', size: { width: 800, height: 600 } });
  const rect = createRect({ id: 'qa-rect', position: { x: 20, y: 30 } });
  const nodes: NodeMap = {
    ...document.nodes,
    [document.rootId]: {
      ...document.nodes[document.rootId]!,
      children: [frame.id],
    },
    [frame.id]: { ...frame, parent: document.rootId, children: [rect.id] },
    [rect.id]: { ...rect, parent: frame.id },
  };
  return { ...document, nodes };
}

function scenario(overrides: Partial<QaScenarioResult> & Pick<QaScenarioResult, 'id'>): QaScenarioResult {
  return createScenarioResult({
    label: overrides.id,
    startedAtIso: '2026-11-07T00:00:00.000Z',
    durationMs: 12,
    actions: [],
    events: [],
    findings: [],
    notes: [],
    replay: [],
    ...overrides,
  });
}

describe('qa-core scenario definitions', () => {
  it('starts with a small deterministic smoke set separate from performance scenarios', () => {
    expect(QA_HARNESS_VERSION).toBe('qa-v2');
    expect(FUNCTIONAL_QA_SCENARIOS.map((item) => item.id)).toEqual([
      'selection-drag-undo',
      'z-order-hit-test',
      'document-invariants',
      'camera-gesture-observation',
    ]);
    expect(FUNCTIONAL_QA_SCENARIOS.every((item) => item.tier !== 'soak')).toBe(true);
  });
});

describe('qa-core document oracles', () => {
  it('accepts a valid root, parent and child graph', () => {
    const document = validScene();
    expect(validateDocumentTree(document.nodes, document.rootId)).toEqual([]);
  });

  it('reports missing links, orphans and cycles as structured findings', () => {
    const document = validScene();
    const broken: NodeMap = {
      ...document.nodes,
      [document.rootId]: {
        ...document.nodes[document.rootId]!,
        children: ['qa-frame', 'missing-child'],
      },
      'qa-frame': {
        ...document.nodes['qa-frame']!,
        parent: 'qa-rect',
        children: ['qa-rect'],
      },
      'qa-rect': {
        ...document.nodes['qa-rect']!,
        parent: 'qa-frame',
        children: ['qa-frame'],
      },
    };
    const findings = validateDocumentTree(broken, document.rootId);
    const codes = findings.map((item) => item.code);
    expect(codes).toContain('missing-child');
    expect(codes).toContain('child-parent-mismatch');
    expect(codes).toContain('cycle');
    expect(findings.some((item) => item.severity === 'blocker')).toBe(true);
  });

  it('validates selection ids and rejects duplicates or missing nodes', () => {
    const document = validScene();
    const findings = validateSelection(['qa-rect', 'qa-rect', 'missing'], document.nodes);
    expect(findings.map((item) => item.code)).toEqual([
      'duplicate-selection',
      'missing-selection-node',
    ]);
    expect(findings.every((item) => item.severity === 'high')).toBe(true);
  });

  it('keeps document fingerprints stable for object key order but not child order', () => {
    const document = validScene();
    const reorderedKeys = {
      ...document,
      nodes: Object.fromEntries(Object.entries(document.nodes).reverse()),
    };
    expect(documentFingerprint(document)).toBe(documentFingerprint(reorderedKeys));
    const changed = {
      ...document,
      nodes: {
        ...document.nodes,
        [document.rootId]: {
          ...document.nodes[document.rootId]!,
          children: [],
        },
      },
    };
    expect(documentFingerprint(document)).not.toBe(documentFingerprint(changed));
  });

  it('compares drag and undo/redo checkpoints without touching persistence', () => {
    const before = validScene();
    const after = {
      ...before,
      nodes: {
        ...before.nodes,
        'qa-rect': {
          ...before.nodes['qa-rect']!,
          position: { x: 80, y: 90 },
        },
      },
    };
    expect(expectDocumentChanged(before, after, 'drag-noop', 'drag')).toBeNull();
    expect(expectNodePositionChanged(before, after, 'qa-rect')).toBeNull();
    expect(expectDocumentEqual(before, before, 'undo-mismatch', 'undo')).toBeNull();
    expect(expectDocumentEqual(before, after, 'undo-mismatch', 'undo')?.severity).toBe('high');
  });

  it('checks the topmost hit-test result explicitly', () => {
    expect(expectTopmostSelection(['top'], 'top')).toBeNull();
    expect(expectTopmostSelection(['bottom'], 'top')?.code).toBe('wrong-hit-target');
    expect(expectTopmostSelection([], 'top')?.expected).toBe('top');
  });
});

describe('qa-core verdicts and report formatting', () => {
  it('maps no findings, warnings and high findings to distinct statuses', () => {
    expect(qaStatusForFindings([])).toBe('pass');
    expect(
      qaStatusForFindings([{ code: 'minor', severity: 'low', message: 'minor issue' }]),
    ).toBe('warn');
    expect(
      qaStatusForFindings([{ code: 'wrong', severity: 'high', message: 'wrong result' }]),
    ).toBe('fail');
    expect(
      qaStatusForFindings([{ code: 'broken', severity: 'blocker', message: 'broken tree' }]),
    ).toBe('blocked');
  });

  it('creates a replayable scenario result and a lossless text report', () => {
    const report: QaReport = {
      kind: 'functional-qa',
      appVersion: 'v52.20',
      harnessVersion: QA_HARNESS_VERSION,
      startedAtIso: '2026-11-07T00:00:00.000Z',
      device: device(),
      source: 'real-app-entry-points',
      scenarios: [
        scenario({
          id: 'z-order-hit-test',
          label: 'Z-order',
          actions: [{ index: 0, atMs: 2, name: 'pointerdown', input: { x: 20, y: 20 } }],
          replay: [{ index: 0, name: 'pointerdown', input: { x: 20, y: 20 } }],
          notes: ['fixture: overlapping rectangles'],
        }),
      ],
      screenshotRefs: [
        { kind: 'screenshot', label: 'canvas', ref: 'canvas:0' },
      ],
      traceRefs: [{ kind: 'trace', label: 'console', ref: '[Studio][FunctionalQA]' }],
      notes: ['performance metrics are stored in the separate benchmark report'],

    };
    expect(qaReportStatus(report)).toBe('pass');
    expect(qaReportHasBlockingFindings(report)).toBe(false);
    const text = formatQaReportText(report);
    expect(text).toContain('Studio Functional QA');
    expect(text).toContain('z-order-hit-test');
    expect(text).toContain('replay steps: 1');
    expect(text).toContain('Performance budgets remain in the separate performance benchmark report.');
    expect(text).not.toContain('undefined');
  });

  it('marks a report with a high finding as failed and blocking', () => {
    const report: QaReport = {
      kind: 'functional-qa',
      appVersion: 'v52.20',
      harnessVersion: QA_HARNESS_VERSION,
      startedAtIso: '2026-11-07T00:00:00.000Z',
      device: device(),
      source: 'real-app-entry-points',
      scenarios: [
        scenario({
          id: 'selection-drag-undo',
          findings: [
            {
              code: 'wrong-hit-target',
              severity: 'high',
              message: 'wrong node selected',
              expected: 'top',
              actual: 'bottom',
              actionIndex: 3,
            },
          ],
        }),
      ],
      screenshotRefs: [],
      traceRefs: [],
      notes: [],
    };
    expect(qaReportStatus(report)).toBe('fail');
    expect(qaReportHasBlockingFindings(report)).toBe(true);
    expect(formatQaReportText(report)).toContain('[HIGH] wrong-hit-target @action 3');
  });

  it('reports the first deterministic divergence path', () => {
    expect(firstDivergence({ a: { b: 1 }, z: [1, 2] }, { a: { b: 9 }, z: [1, 2] })).toEqual({
      path: '$.a.b',
      expected: '1',
      actual: '9',
    });
    expect(firstDivergence([1], [1, 2])).toEqual({
      path: '$.length',
      expected: '1',
      actual: '2',
    });
  });

  it('sorts plain objects recursively without changing array order', () => {
    expect(stableValue({ z: 1, a: { y: 2, x: 3 }, list: [2, 1] })).toEqual({
      a: { x: 3, y: 2 },
      list: [2, 1],
      z: 1,
    });
  });
});
