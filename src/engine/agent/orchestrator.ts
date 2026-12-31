import type { DocumentStore } from '../document/store';
import { sanitizeToolCallArgs } from './argSanitizer';
import { sanitizeModelHistory } from './historySanitizer';
import { auditIssueKey, auditProject, formatAuditIssuesForPrompt } from './projectAudit';
import { buildEcoBotSystemPrompt, isImmediateBuildDelegationPrompt } from './providers';
import {
  EcoBotStateStore,
  labelForTool,
  resolveEffectiveLanguage,
  stateForTool,
} from './stateMachine';
import {
  checkDestructiveReason,
  createEcoBotToolRegistry,
  findRegisteredTool,
  type EcoBotRegisteredTool,
  type EcoBotToolContext,
} from './tools';
import {
  appendActivityToSegments,
  appendTextDeltaToSegments,
  appendThinkingDeltaToSegments,
  finalizeActiveThinkingSegment,
  flattenSegmentsText,
  stripPlaceholderOrErrorFromSegments,
} from './timelineSegments';
import type {
  EcoBotActivityItem,
  EcoBotConfig,
  EcoBotImageAttachment,
  EcoBotMessage,
  EcoBotMessageSegment,
  EcoBotModelHistoryItem,
  EcoBotModelProvider,
  EcoBotProviderId,
  EcoBotToolCall,
  EcoBotToolProgress,
  EcoBotToolResult,
  EcoBotWorkspaceBridge,
} from './types';

let ecoBotIdSeq = 0;

/**
 * Generates collision-proof IDs for EcoBot turns, messages, activities, and approvals
 * so restored conversations from localStorage never collide with fresh session IDs.
 */
export function createEcoBotId(prefix: string): string {
  ecoBotIdSeq += 1;
  const ts = Date.now().toString(36);
  const seq = ecoBotIdSeq.toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return `${prefix}_${ts}_${seq}_${rand}`;
}

function formatProviderDisplayName(provider: EcoBotProviderId): string {
  switch (provider) {
    case 'gemini':
      return 'Gemini';
    case 'openai':
      return 'OpenAI';
    case 'anthropic':
      return 'Claude';
    case 'openrouter':
      return 'OpenRouter';
    case 'deepseek':
      return 'DeepSeek';
    case 'groq':
      return 'Groq';
    case 'lmstudio':
      return 'LM Studio';
    case 'ollama':
      return 'Ollama';
    case 'custom':
      return 'Custom server';
  }
}

function summarizeCompletedStep(
  executedTools: readonly {
    readonly category: EcoBotActivityItem['category'];
    readonly ok: boolean;
    readonly label: string;
  }[],
): string {
  if (executedTools.length === 0) {
    return 'Planning next step…';
  }
  const okCount = executedTools.filter((t) => t.ok).length;
  if (okCount === 0) {
    return 'Adjusting plan after tool issue…';
  }
  const categories = new Set(executedTools.map((t) => t.category));
  if (categories.has('ecoflow')) {
    return `Updated EcoFlow (${okCount} ${okCount === 1 ? 'step' : 'steps'}) · planning next…`;
  }
  if (categories.has('motion')) {
    return `Updated EcoMotion (${okCount} ${okCount === 1 ? 'step' : 'steps'}) · planning next…`;
  }
  if (categories.has('code')) {
    return `Updated EcoCode (${okCount} ${okCount === 1 ? 'file' : 'files'}) · planning next…`;
  }
  if (categories.has('design')) {
    return `Updated canvas (${okCount} ${okCount === 1 ? 'edit' : 'edits'}) · planning next…`;
  }
  if (categories.has('present')) {
    return 'Verified preview · summarizing…';
  }
  return 'Reviewed workspace · designing next step…';
}

export interface EcoBotOrchestratorOptions {
  readonly store: DocumentStore;
  readonly stateStore: EcoBotStateStore;
  readonly provider: EcoBotModelProvider;
  readonly bridge?: EcoBotWorkspaceBridge;
  readonly tools?: readonly EcoBotRegisteredTool[];
  /** Optional pre-flight readiness check; return a user-facing error message if not ready. */
  readonly checkReady?: (config: EcoBotConfig) => string | null;
  /** Runs the deterministic post-edit Quality Gate (max 1 auto-repair pass). Defaults to true. */
  readonly runQualityGate?: boolean;
}

export interface EcoBotTurnOutcome {
  readonly turnId: string;
  readonly ok: boolean;
  readonly aborted: boolean;
  readonly text: string;
  readonly mutatedDocument: boolean;
  readonly toolCallsExecuted: number;
  readonly error?: string;
}

interface ActiveTurnHandle {
  readonly turnId: string;
  readonly assistantMsgId: string;
  readonly displayPrompt: string;
  readonly controller: AbortController;
  finalized: boolean;
  readonly finalize: (outcome: {
    readonly aborted: boolean;
    readonly turnError?: string;
    readonly pausedAtStepLimit?: boolean;
  }) => void;
}

const TOOL_EXECUTION_TIMEOUT_MS = 45_000;
const ABORTED_PLACEHOLDER_TEXT = 'Stopped by user.';
const ABORTED_KEPT_PLACEHOLDER_TEXT = 'Stopped by user — completed edits were kept.';

function isThinkingHeartbeatStatus(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 110 || trimmed.includes('\n')) return false;
  return (
    /^Reasoning\b.*…(?:\s*\(\d+s\))?$/i.test(trimmed) ||
    /^Thinking\b.*…(?:\s*\(\d+s\))?$/i.test(trimmed) ||
    /^Analyzing prompt\b.*…(?:\s*\(\d+s\))?$/i.test(trimmed) ||
    /^Waiting for\b.*…(?:\s*\(\d+s\))?$/i.test(trimmed) ||
    /^Connecting to\b.*…(?:\s*\(\d+s\))?$/i.test(trimmed) ||
    /^Reconnecting to\b.*…$/i.test(trimmed) ||
    /^Retrying\b.*…$/i.test(trimmed) ||
    /^Reviewed workspace\b.*…$/i.test(trimmed) ||
    /^Planning\b.*…$/i.test(trimmed)
  );
}

/**
 * Coordinates the multi-step EcoBot agent loop:
 * Plan -> Tool Call (per-tool atomic commit + Autonomy & Destructive Guard) -> Observe (+ Vision) -> 1-click Turn Undo.
 */
export class EcoBotOrchestrator {
  private readonly store: DocumentStore;
  private readonly stateStore: EcoBotStateStore;
  private provider: EcoBotModelProvider;
  private readonly bridge: EcoBotWorkspaceBridge;
  private readonly registry: readonly EcoBotRegisteredTool[];
  private readonly checkReady: ((config: EcoBotConfig) => string | null) | undefined;
  private readonly runQualityGate: boolean;
  private modelHistory: EcoBotModelHistoryItem[] = [];
  private readonly turnHistoryIndex = new Map<string, number>();
  private readonly turnCommittedSteps = new Map<string, number>();
  private activeRun: ActiveTurnHandle | null = null;
  private pendingApprovalResolver: ((approved: boolean) => void) | null = null;

  constructor(options: EcoBotOrchestratorOptions) {
    this.store = options.store;
    this.stateStore = options.stateStore;
    this.provider = options.provider;
    this.bridge = options.bridge ?? {};
    this.registry = options.tools ?? createEcoBotToolRegistry();
    this.checkReady = options.checkReady;
    this.runQualityGate = options.runQualityGate !== false;
  }

  setProvider(provider: EcoBotModelProvider): void {
    this.provider = provider;
  }

  getToolDeclarations() {
    return this.registry.map((t) => t.declaration);
  }

  getModelHistory(): readonly EcoBotModelHistoryItem[] {
    return this.modelHistory;
  }

  /**
   * Immediately and synchronously aborts any in-progress turn, settles UI state
   * back to idle without waiting on stalled network/tool promises, and rolls
   * back uncommitted document edits.
   */
  stopActiveTurn(): void {
    if (this.pendingApprovalResolver !== null) {
      const resolve = this.pendingApprovalResolver;
      this.pendingApprovalResolver = null;
      try {
        this.stateStore.setPendingApproval(null);
      } catch {
        // Never let UI notification error block stop
      }
      try {
        resolve(false);
      } catch {
        // Ignore resolver errors
      }
    }

    const run = this.activeRun;
    if (run !== null) {
      this.activeRun = null;
      try {
        run.controller.abort();
      } catch {
        // Ignore controller abort errors
      }
      run.finalize({ aborted: true });
      return;
    }

    // Failsafe: if stateStore ever got stuck with an activeTurnId while activeRun is null,
    // force-recover UI state immediately so Stop can never become a dead button.
    const snap = this.stateStore.getSnapshot();
    if (snap.activeTurnId !== null) {
      const stuckTurnId = snap.activeTurnId;
      const now = Date.now();
      for (const act of snap.activities) {
        if (
          act.turnId === stuckTurnId &&
          (act.status === 'running' || act.status === 'awaiting-approval')
        ) {
          this.stateStore.updateActivity(act.id, (prev) => ({
            ...prev,
            status: 'aborted',
            finishedAt: now,
          }));
        }
      }
      for (const msg of snap.messages) {
        if (msg.role === 'assistant' && msg.streaming) {
          this.stateStore.updateMessage(msg.id, (prev) => ({
            ...prev,
            text:
              prev.text.length > 0
                ? prev.text
                : ABORTED_PLACEHOLDER_TEXT,
            streaming: false,
            aborted: true,
            failed: false,
          }));
        }
      }
      this.stateStore.setPendingApproval(null);
      this.stateStore.setActiveTurn(null);
      this.stateStore.setMood('idle', 'Stopped');
    }
  }

  /** Resolves a paused destructive-action approval request from the UI. */
  resolvePendingApproval(approved: boolean): boolean {
    if (this.pendingApprovalResolver === null) return false;
    const resolve = this.pendingApprovalResolver;
    this.pendingApprovalResolver = null;
    this.stateStore.setPendingApproval(null);
    resolve(approved);
    return true;
  }

  /** Undoes all committed document mutations performed during the most recent mutating turn. */
  revertLastTurn(): boolean {
    const snap = this.stateStore.getSnapshot();
    if (snap.activeTurnId !== null) return false;
    const targetTurnId = snap.lastMutatedTurnId;
    if (targetTurnId === null) return false;
    const targetAssistantMsg = snap.messages.find(
      (m) => m.turnId === targetTurnId && m.role === 'assistant',
    );
    const stepsToUndo = Math.max(
      1,
      this.turnCommittedSteps.get(targetTurnId) ?? targetAssistantMsg?.committedSteps ?? 1,
    );
    let undoneAny = false;
    for (let i = 0; i < stepsToUndo; i += 1) {
      if (!this.store.undo()) break;
      undoneAny = true;
    }
    if (!undoneAny) return false;
    this.turnCommittedSteps.delete(targetTurnId);
    for (const msg of snap.messages) {
      if (msg.turnId === targetTurnId && msg.role === 'assistant') {
        this.stateStore.updateMessage(msg.id, (prev) => ({ ...prev, reverted: true }));
      }
    }
    this.stateStore.setLastMutatedTurnId(null);
    return true;
  }

  resetConversation(): void {
    this.stopActiveTurn();
    this.modelHistory = [];
    this.turnHistoryIndex.clear();
    this.turnCommittedSteps.clear();
    this.stateStore.clearConversation();
  }

  loadConversation(payload: {
    readonly messages: readonly EcoBotMessage[];
    readonly activities: readonly EcoBotActivityItem[];
    readonly modelHistory: readonly EcoBotModelHistoryItem[];
    readonly lastMutatedTurnId?: string | null;
  }): void {
    this.stopActiveTurn();
    this.modelHistory = [...payload.modelHistory];
    this.turnHistoryIndex.clear();
    this.turnCommittedSteps.clear();
    for (const msg of payload.messages) {
      if (msg.role === 'assistant' && typeof msg.committedSteps === 'number' && msg.committedSteps > 0) {
        this.turnCommittedSteps.set(msg.turnId, msg.committedSteps);
      }
    }
    this.stateStore.restoreConversation({
      messages: payload.messages,
      activities: payload.activities,
      lastMutatedTurnId: payload.lastMutatedTurnId ?? null,
    });
  }

  private sliceHistoryBeforeTurn(turnId: string): void {
    const recordedIdx = this.turnHistoryIndex.get(turnId);
    if (recordedIdx !== undefined) {
      this.modelHistory = this.modelHistory.slice(0, recordedIdx);
      for (const [tid, idx] of this.turnHistoryIndex.entries()) {
        if (idx >= recordedIdx) this.turnHistoryIndex.delete(tid);
      }
      return;
    }
    // Fallback for sessions restored from localStorage: match user turn ordinal
    const snap = this.stateStore.getSnapshot();
    const userTurns = snap.messages.filter((m) => m.role === 'user');
    const targetOrdinal = userTurns.findIndex((m) => m.turnId === turnId);
    if (targetOrdinal < 0) return;
    let seenUsers = 0;
    let sliceAt = this.modelHistory.length;
    for (let i = 0; i < this.modelHistory.length; i += 1) {
      const entry = this.modelHistory[i];
      if (entry?.role === 'user' && entry.text !== '[Visual snapshot captured for inspection]') {
        if (seenUsers === targetOrdinal) {
          sliceAt = i;
          break;
        }
        seenUsers += 1;
      }
    }
    this.modelHistory = this.modelHistory.slice(0, sliceAt);
  }

  /** Edits an existing user message, truncates conversation from that turn onward, and re-sends. */
  async editAndResendMessage(
    messageId: string,
    newPrompt: string,
    contextNote?: string,
  ): Promise<EcoBotTurnOutcome> {
    const snap = this.stateStore.getSnapshot();
    if (snap.activeTurnId !== null) {
      this.stopActiveTurn();
    }
    const targetMsg = snap.messages.find((m) => m.id === messageId && m.role === 'user');
    if (targetMsg === undefined) {
      return this.sendUserMessage(newPrompt, undefined, contextNote);
    }
    this.sliceHistoryBeforeTurn(targetMsg.turnId);
    this.stateStore.truncateFromTurn(targetMsg.turnId);
    return this.sendUserMessage(newPrompt, undefined, contextNote);
  }

  /**
   * Retries an existing turn after an error, timeout, or stop.
   * - If the turn already made progress (executed tools or mutated the document), resumes seamlessly
   *   from the failure point while preserving all completed work, activity history, and informing
   *   the model of the exact error that occurred.
   * - If the turn failed immediately before doing any work (0 tools, no mutations), re-runs cleanly.
   */
  async retryTurn(turnId: string, contextNote?: string): Promise<EcoBotTurnOutcome> {
    const snap = this.stateStore.getSnapshot();
    if (snap.activeTurnId !== null) {
      this.stopActiveTurn();
    }
    const freshSnap = this.stateStore.getSnapshot();
    const userMsg = freshSnap.messages.find((m) => m.turnId === turnId && m.role === 'user');
    if (userMsg === undefined) {
      return {
        turnId: createEcoBotId('ebturn'),
        ok: false,
        aborted: false,
        text: '',
        mutatedDocument: false,
        toolCallsExecuted: 0,
        error: 'Original message not found for retry.',
      };
    }

    const assistantMsg = freshSnap.messages.find(
      (m) => m.turnId === turnId && m.role === 'assistant',
    );
    const existingActivities = freshSnap.activities.filter((a) => a.turnId === turnId);
    const hasPriorProgress =
      assistantMsg !== undefined &&
      (existingActivities.length > 0 ||
        assistantMsg.mutatedDocument === true ||
        assistantMsg.pausedAtStepLimit === true);

    if (!hasPriorProgress || assistantMsg === undefined) {
      this.sliceHistoryBeforeTurn(turnId);
      this.stateStore.truncateFromTurn(turnId);
      return this.sendUserMessage(userMsg.text, undefined, contextNote);
    }

    // Resume in place: preserve ALL completed document edits, chat history, and activity log.
    const priorError =
      assistantMsg.aborted === true
        ? 'The previous run was stopped by the user before finishing.'
        : (assistantMsg.errorText ??
          (assistantMsg.failed === true && assistantMsg.text.trim().length > 0
            ? assistantMsg.text.trim()
            : freshSnap.lastError) ??
          'An unexpected error interrupted the previous step.');

    const recentErrors = existingActivities
      .filter((a) => a.status === 'error')
      .slice(-4)
      .map((a) => `- ${a.toolName ?? a.label}: ${a.detail ?? 'failed'}`);

    const recoveryLines = [
      contextNote !== undefined && contextNote.trim().length > 0 ? contextNote.trim() : null,
      assistantMsg.aborted === true
        ? '[Resume after pause] The user paused the previous run and clicked Continue.'
        : `[Recovery after error] The previous step stopped with: "${priorError}".`,
      recentErrors.length > 0 ? `Recent failed tool calls:\n${recentErrors.join('\n')}` : null,
      'All completed canvas, EcoMotion, and EcoFlow edits from earlier steps are STILL saved in the document. Do NOT recreate already-created artboards, layers, or nodes.',
      'Inspect the current workspace or EcoFlow graph if needed, resolve any remaining issue, and continue from where you left off to finish the original request:',
      userMsg.text,
    ].filter((line): line is string => line !== null && line.length > 0);

    // Ensure model history is clean and strictly alternated after appending the recovery turn.
    this.modelHistory = sanitizeModelHistory(
      [
        ...this.modelHistory,
        {
          role: 'user',
          text: recoveryLines.join('\n\n'),
        },
      ],
      { maxItems: 160 },
    );

    let preservePriorText = assistantMsg.text;
    const trimmedPrior = preservePriorText.trim();
    if (
      trimmedPrior === ABORTED_PLACEHOLDER_TEXT ||
      trimmedPrior === ABORTED_KEPT_PLACEHOLDER_TEXT ||
      trimmedPrior === 'Stopped by user; uncommitted edits were rolled back.'
    ) {
      preservePriorText = '';
    } else if (assistantMsg.errorText !== undefined) {
      const errTrimmed = assistantMsg.errorText.trim();
      if (trimmedPrior === errTrimmed) {
        preservePriorText = '';
      } else if (errTrimmed.length > 0 && trimmedPrior.endsWith(errTrimmed)) {
        preservePriorText = trimmedPrior.slice(0, -errTrimmed.length).trimEnd();
      }
    }

    let preservedSegments: readonly EcoBotMessageSegment[] =
      assistantMsg.segments !== undefined && assistantMsg.segments.length > 0
        ? assistantMsg.segments
        : [
            ...(existingActivities.length > 0
              ? [
                  {
                    id: createEcoBotId('ebseg'),
                    type: 'tools' as const,
                    activityIds: existingActivities.map((a) => a.id),
                  },
                ]
              : []),
            ...(preservePriorText.trim().length > 0
              ? [
                  {
                    id: createEcoBotId('ebseg'),
                    type: 'text' as const,
                    text: preservePriorText,
                  },
                ]
              : []),
          ];

    preservedSegments = stripPlaceholderOrErrorFromSegments(
      preservedSegments,
      ABORTED_PLACEHOLDER_TEXT,
    );
    preservedSegments = stripPlaceholderOrErrorFromSegments(
      preservedSegments,
      ABORTED_KEPT_PLACEHOLDER_TEXT,
    );
    if (assistantMsg.errorText !== undefined) {
      preservedSegments = stripPlaceholderOrErrorFromSegments(
        preservedSegments,
        assistantMsg.errorText,
      );
    }

    this.stateStore.updateMessage(assistantMsg.id, (prev) => {
      const { errorText: _clearedErr, ...rest } = prev;
      return {
        ...rest,
        text: preservePriorText,
        segments: preservedSegments,
        streaming: true,
        failed: false,
        aborted: false,
        pausedAtStepLimit: false,
      };
    });

    const priorCommittedSteps =
      this.turnCommittedSteps.get(turnId) ?? assistantMsg.committedSteps ?? 0;

    return this.executeTurnLoop({
      turnId,
      assistantMsgId: assistantMsg.id,
      displayPrompt: userMsg.text,
      initialAccumulatedText: preservePriorText,
      initialSegments: preservedSegments,
      priorMutatedDocument: assistantMsg.mutatedDocument === true,
      priorCommittedSteps,
    });
  }

  private requestApproval(
    turnId: string,
    call: EcoBotToolCall,
    reason: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        if (this.pendingApprovalResolver === done) {
          this.pendingApprovalResolver = null;
          this.stateStore.setPendingApproval(null);
        }
        resolve(false);
      };
      const done = (approved: boolean) => {
        signal.removeEventListener('abort', onAbort);
        resolve(approved);
      };
      this.pendingApprovalResolver = done;
      signal.addEventListener('abort', onAbort, { once: true });
      this.stateStore.setPendingApproval({
        id: createEcoBotId('efapr'),
        turnId,
        call,
        reason,
      });
    });
  }

  async sendUserMessage(
    prompt: string,
    attachments?: readonly EcoBotImageAttachment[],
    contextNote?: string,
  ): Promise<EcoBotTurnOutcome> {
    const trimmed = prompt.trim();
    const snap = this.stateStore.getSnapshot();
    const turnId = createEcoBotId('ebturn');

    if (!snap.config.enabled) {
      return {
        turnId,
        ok: false,
        aborted: false,
        text: '',
        mutatedDocument: false,
        toolCallsExecuted: 0,
        error: 'EcoBot Agent Mode is currently disabled.',
      };
    }
    if (trimmed.length === 0) {
      return {
        turnId,
        ok: false,
        aborted: false,
        text: '',
        mutatedDocument: false,
        toolCallsExecuted: 0,
        error: 'Message cannot be empty.',
      };
    }
    if (snap.activeTurnId !== null) {
      return {
        turnId,
        ok: false,
        aborted: false,
        text: '',
        mutatedDocument: false,
        toolCallsExecuted: 0,
        error: 'EcoBot is already running a turn.',
      };
    }

    const readinessIssue =
      snap.config.model.trim().length === 0
        ? 'No AI model is selected. Open EcoBot Settings to choose a model or connect LM Studio / Ollama.'
        : (this.checkReady?.(snap.config) ?? null);

    const userMsgId = createEcoBotId('ebmsg');
    this.stateStore.addMessage({
      id: userMsgId,
      turnId,
      role: 'user',
      text: trimmed,
      createdAt: Date.now(),
    });

    if (readinessIssue !== null) {
      const assistantMsgId = createEcoBotId('ebmsg');
      this.stateStore.addMessage({
        id: assistantMsgId,
        turnId,
        role: 'assistant',
        text: readinessIssue,
        createdAt: Date.now(),
        streaming: false,
        failed: true,
        errorText: readinessIssue,
      });
      this.stateStore.setError(readinessIssue);
      return {
        turnId,
        ok: false,
        aborted: false,
        text: readinessIssue,
        mutatedDocument: false,
        toolCallsExecuted: 0,
        error: readinessIssue,
      };
    }

    const assistantMsgId = createEcoBotId('ebmsg');
    this.stateStore.addMessage({
      id: assistantMsgId,
      turnId,
      role: 'assistant',
      text: '',
      segments: [],
      createdAt: Date.now(),
      streaming: true,
    });

    const modelUserText =
      contextNote !== undefined && contextNote.trim().length > 0
        ? `${contextNote.trim()}\n\n${trimmed}`
        : trimmed;

    // Repair any prior interrupted history before starting a fresh user turn.
    this.modelHistory = sanitizeModelHistory(this.modelHistory, { maxItems: 160 });
    this.turnHistoryIndex.set(turnId, this.modelHistory.length);
    this.modelHistory.push({
      role: 'user',
      text: modelUserText,
      ...(attachments && attachments.length > 0 ? { images: attachments } : {}),
    });

    return this.executeTurnLoop({
      turnId,
      assistantMsgId,
      displayPrompt: trimmed,
      initialAccumulatedText: '',
      initialSegments: [],
      priorMutatedDocument: false,
      priorCommittedSteps: 0,
    });
  }

  private async executeTurnLoop(params: {
    readonly turnId: string;
    readonly assistantMsgId: string;
    readonly displayPrompt: string;
    readonly initialAccumulatedText: string;
    readonly initialSegments: readonly EcoBotMessageSegment[];
    readonly priorMutatedDocument: boolean;
    readonly priorCommittedSteps: number;
  }): Promise<EcoBotTurnOutcome> {
    const {
      turnId,
      assistantMsgId,
      displayPrompt,
      priorMutatedDocument,
      priorCommittedSteps,
    } = params;
    const snap = this.stateStore.getSnapshot();
    const lang = resolveEffectiveLanguage(snap.config.language, displayPrompt);
    const controller = new AbortController();
    const hasPriorAssistantReply = this.modelHistory.some((m) => m.role === 'model');
    const allowDiscoveryQuestions =
      !hasPriorAssistantReply && !isImmediateBuildDelegationPrompt(displayPrompt);
    const systemInstruction = buildEcoBotSystemPrompt(snap.config.language, {
      allowDiscoveryQuestions,
    });
    const declarations = this.getToolDeclarations();
    const toolCtx: EcoBotToolContext = { store: this.store, bridge: this.bridge };

    // Only a SINGLE currently-executing mutating tool holds an open micro-transaction.
    // Completed tools commit immediately so errors, timeouts, or Stop NEVER wipe earlier work!
    let activeToolTxOpen = false;
    let committedStepsThisRun = 0;
    let mutatedThisRun = false;
    let toolCallsExecuted = 0;
    let qualityGateRetried = false;
    const qualityGateEnabled = this.runQualityGate;
    const baselineErrorKeys = new Set<string>();
    if (qualityGateEnabled) {
      const baseCode = this.bridge.getCodeState?.();
      const baseAudit = auditProject(this.store.document, {
        ...(this.bridge.hasAsset !== undefined ? { hasAsset: this.bridge.hasAsset } : {}),
        ...(baseCode !== undefined ? { codeFiles: baseCode.files } : {}),
        maxIssues: 200,
      });
      for (const issue of baseAudit.issues) {
        if (issue.severity === 'error') {
          baselineErrorKeys.add(auditIssueKey(issue));
        }
      }
    }
    let currentSegments: readonly EcoBotMessageSegment[] = params.initialSegments;
    let accumulatedText =
      params.initialSegments.length > 0
        ? flattenSegmentsText(params.initialSegments)
        : params.initialAccumulatedText;
    let accumulatedThinking = '';
    let thinkingStartedAt: number | null = null;
    let thinkingDurationMs = 0;
    let roundThinkingDurationMs = 0;
    let lastThinkingFlushAt = 0;
    const flushThinkingTiming = (): void => {
      if (thinkingStartedAt !== null) {
        const deltaMs = Math.max(0, Date.now() - thinkingStartedAt);
        thinkingDurationMs += deltaMs;
        roundThinkingDurationMs += deltaMs;
        thinkingStartedAt = null;
      }
      currentSegments = finalizeActiveThinkingSegment(
        currentSegments,
        roundThinkingDurationMs > 0 ? roundThinkingDurationMs : undefined,
      );
      roundThinkingDurationMs = 0;
    };
    let aborted = false;
    let pausedAtStepLimit = false;
    let turnError: string | undefined;

    const run: ActiveTurnHandle = {
      turnId,
      assistantMsgId,
      displayPrompt,
      controller,
      finalized: false,
      finalize: (outcome) => {
        if (run.finalized) return;
        run.finalized = true;

        const isAborted = outcome.aborted;
        const finalError = outcome.turnError;
        const isPaused = outcome.pausedAtStepLimit === true;

        if (this.activeRun === run) {
          this.activeRun = null;
        }
        this.pendingApprovalResolver = null;
        try {
          this.stateStore.setPendingApproval(null);
        } catch {
          // Never block finalization
        }

        // If an individual tool call was interrupted mid-flight, roll back ONLY that single
        // incomplete tool call — every previously completed tool in this turn stays safely committed!
        if (activeToolTxOpen) {
          activeToolTxOpen = false;
          try {
            this.store.cancelTransaction();
          } catch {
            // Transaction may already have been closed externally; never block Stop!
          }
        }

        if (isAborted) {
          try {
            const now = Date.now();
            const currentActivities = this.stateStore.getSnapshot().activities;
            for (const act of currentActivities) {
              if (
                act.turnId === turnId &&
                (act.status === 'running' || act.status === 'awaiting-approval')
              ) {
                this.stateStore.updateActivity(act.id, (prev) => ({
                  ...prev,
                  status: 'aborted',
                  finishedAt: now,
                }));
              }
            }
          } catch {
            // Ignore activity cleanup errors
          }
        }

        if (isAborted || finalError !== undefined) {
          try {
            this.modelHistory = sanitizeModelHistory(this.modelHistory, { maxItems: 160 });
          } catch {
            // Never let history sanitization block UI recovery
          }
        }

        const totalCommittedSteps = Math.max(0, priorCommittedSteps + committedStepsThisRun);
        const finalMutatedDocument =
          priorMutatedDocument || mutatedThisRun || totalCommittedSteps > 0;
        let turnActivities: EcoBotActivityItem[] = [];
        try {
          turnActivities = this.stateStore
            .getSnapshot()
            .activities.filter((a) => a.turnId === turnId);
        } catch {
          turnActivities = [];
        }

        const stopPlaceholder = finalMutatedDocument
          ? ABORTED_KEPT_PLACEHOLDER_TEXT
          : ABORTED_PLACEHOLDER_TEXT;

        try {
          flushThinkingTiming();
          this.stateStore.updateMessage(assistantMsgId, (prev) => ({
            ...prev,
            text:
              accumulatedText.length > 0
                ? finalError !== undefined && !isAborted
                  ? `${accumulatedText}\n\n${finalError}`
                  : accumulatedText
                : isAborted
                  ? stopPlaceholder
                  : finalError !== undefined
                    ? finalError
                    : prev.text,
            ...(accumulatedThinking.trim().length > 0
              ? {
                  thinkingText: accumulatedThinking,
                  thinkingDurationMs,
                }
              : {}),
            segments: currentSegments,
            streaming: false,
            failed: finalError !== undefined && !isAborted,
            ...(finalError !== undefined && !isAborted ? { errorText: finalError } : {}),
            aborted: isAborted,
            ...(isPaused ? { pausedAtStepLimit: true } : {}),
            mutatedDocument: finalMutatedDocument,
            committedSteps: totalCommittedSteps,
            activities: turnActivities,
          }));
        } catch {
          // Ignore message update error
        }

        if (finalMutatedDocument && totalCommittedSteps > 0) {
          this.turnCommittedSteps.set(turnId, totalCommittedSteps);
          try {
            this.stateStore.setLastMutatedTurnId(turnId);
          } catch {
            // Ignore
          }
        } else if (finalMutatedDocument) {
          try {
            this.stateStore.setLastMutatedTurnId(turnId);
          } catch {
            // Ignore
          }
        }

        // Guaranteed UI exit from running state — even if earlier cleanup threw.
        try {
          this.stateStore.setActiveTurn(null);
        } catch {
          // Ignore
        }

        try {
          if (finalError !== undefined && !isAborted) {
            this.stateStore.setError(finalError);
          } else if (isAborted) {
            this.stateStore.setMood('idle', 'Stopped', displayPrompt);
          } else {
            this.stateStore.setMood('done', undefined, displayPrompt);
          }
        } catch {
          // Ignore mood update error
        }
      },
    };

    const initialProviderLabel = formatProviderDisplayName(snap.config.provider);
    this.activeRun = run;
    this.stateStore.setActiveTurn(turnId);
    this.stateStore.setMood('thinking', `Connecting to ${initialProviderLabel}…`, displayPrompt);

    const executeToolWithGuards = async (
      registered: EcoBotRegisteredTool,
      call: EcoBotToolCall,
      activityId: string,
    ): Promise<EcoBotToolResult | 'aborted'> => {
      if (run.finalized || controller.signal.aborted) return 'aborted';
      let timer: ReturnType<typeof setTimeout> | null = null;
      let maxTimer: ReturnType<typeof setTimeout> | null = null;
      let resolveAbort: (() => void) | null = null;
      let settled = false;
      const abortPromise = new Promise<'aborted'>((resolve) => {
        if (run.finalized || controller.signal.aborted) {
          resolve('aborted');
          return;
        }
        resolveAbort = () => resolve('aborted');
      });
      const onToolAbort = () => resolveAbort?.();
      controller.signal.addEventListener('abort', onToolAbort, { once: true });

      const toolTimeoutMs = registered.declaration.timeoutMs ?? TOOL_EXECUTION_TIMEOUT_MS;
      let lastProgressKey = '';
      let resolveTimeout: ((res: EcoBotToolResult) => void) | null = null;
      const timeoutPromise = new Promise<EcoBotToolResult>((resolve) => {
        resolveTimeout = resolve;
      });
      const fireTimeout = (ms: number) => {
        if (settled) return;
        settled = true;
        resolveTimeout?.({
          callId: call.id,
          name: call.name,
          ok: false,
          summary: `Tool "${call.name}" timed out after ${Math.round(ms / 1000)}s.`,
          error: `Tool "${call.name}" timed out.`,
        });
      };
      const armStallTimer = () => {
        if (settled) return;
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => fireTimeout(toolTimeoutMs), toolTimeoutMs);
      };
      armStallTimer();
      // Allow actively-progressing tools (like model downloads) to keep running up to 2x timeoutMs capped at 300s.
      const hardCapMs = Math.max(toolTimeoutMs, Math.min(300_000, toolTimeoutMs * 2));
      maxTimer = setTimeout(() => fireTimeout(hardCapMs), hardCapMs);

      const reportProgress = (progress: EcoBotToolProgress) => {
        if (settled || run.finalized || controller.signal.aborted) return;
        armStallTimer();
        const pct = Math.max(0, Math.min(100, Math.round(progress.percent)));
        const nextMood = progress.phase === 'loading' ? 'downloading' : 'working';
        const statusMsg =
          progress.label !== undefined && progress.label.trim().length > 0
            ? progress.label.trim()
            : progress.phase === 'loading'
              ? `Downloading model… ${pct}%`
              : `Processing… ${pct}%`;
        const dedupeKey = `${nextMood}:${pct}:${statusMsg}`;
        if (dedupeKey === lastProgressKey) return;
        lastProgressKey = dedupeKey;
        this.stateStore.setMood(nextMood, statusMsg, displayPrompt);
        this.stateStore.updateActivity(activityId, (prev) => ({
          ...prev,
          label: statusMsg,
          detail: `${pct}%`,
        }));
      };

      const callCtx: EcoBotToolContext = {
        store: this.store,
        bridge: this.bridge,
        signal: controller.signal,
        reportProgress,
      };

      const execPromise = Promise.resolve().then(() =>
        registered.execute(callCtx, call.args, call.id),
      );
      void execPromise.catch(() => {});

      try {
        return await Promise.race([execPromise, abortPromise, timeoutPromise]);
      } finally {
        settled = true;
        if (timer !== null) clearTimeout(timer);
        if (maxTimer !== null) clearTimeout(maxTimer);
        controller.signal.removeEventListener('abort', onToolAbort);
      }
    };

    try {
      const maxSteps = Math.max(1, snap.config.maxSteps);
      let nextStepStatus: string | undefined;
      for (let step = 0; step <= maxSteps; step += 1) {
        if (run.finalized || controller.signal.aborted) {
          aborted = true;
          break;
        }
        if (step === maxSteps) {
          pausedAtStepLimit = true;
          turnError = `Reached maximum tool step limit (${maxSteps}) to prevent loops. Your progress so far has been kept — click Continue to keep building.`;
          break;
        }

        const liveConfig = this.stateStore.getSnapshot().config;
        const stepConnectingLabel =
          nextStepStatus ?? `Connecting to ${formatProviderDisplayName(liveConfig.provider)}…`;
        this.stateStore.setMood('thinking', stepConnectingLabel, displayPrompt);

        const stepBaseAccumulatedText = accumulatedText;
        const stepBaseAccumulatedThinking = accumulatedThinking;
        const stepBaseThinkingDurationMs = thinkingDurationMs;
        const stepBaseRoundThinkingDurationMs = roundThinkingDurationMs;
        const stepBaseThinkingStartedAt: number | null = thinkingStartedAt;
        const stepBaseSegments = currentSegments;

        let stepText = '';
        let stepToolCalls: readonly EcoBotToolCall[] = [];
        let rawProviderContent: unknown;
        let stepError: string | undefined;
        let announcedWriting = false;

        const stream = this.provider.runTurn({
          provider: liveConfig.provider,
          ...(liveConfig.activeConnectionId !== undefined && liveConfig.activeConnectionId.length > 0
            ? { connectionId: liveConfig.activeConnectionId }
            : {}),
          model: liveConfig.model,
          ...(liveConfig.customBaseUrl !== undefined && liveConfig.customBaseUrl.length > 0
            ? { customBaseUrl: liveConfig.customBaseUrl }
            : {}),
          systemInstruction,
          history: this.modelHistory,
          tools: declarations,
          signal: controller.signal,
        });

        const iterator = stream[Symbol.asyncIterator]();
        let resolveAbortRace: (() => void) | null = null;
        const abortRace = new Promise<'aborted'>((resolve) => {
          if (run.finalized || controller.signal.aborted) {
            resolve('aborted');
            return;
          }
          resolveAbortRace = () => resolve('aborted');
        });
        const onStepAbort = () => resolveAbortRace?.();
        controller.signal.addEventListener('abort', onStepAbort, { once: true });

        try {
          while (true) {
            if (run.finalized || controller.signal.aborted) {
              aborted = true;
              void iterator.return?.().catch(() => {});
              break;
            }
            const nextPromise = iterator.next();
            void nextPromise.catch(() => {});
            const raced = await Promise.race([nextPromise, abortRace]);
            if (raced === 'aborted' || run.finalized || controller.signal.aborted) {
              aborted = true;
              void iterator.return?.().catch(() => {});
              break;
            }
            if (raced.done) break;
            const event = raced.value;
            if (event === null || typeof event !== 'object') continue;

            if (event.type === 'thinking') {
              const delta = typeof event.text === 'string' ? event.text : '';
              if (isThinkingHeartbeatStatus(delta)) {
                this.stateStore.setMood('thinking', delta.trim(), displayPrompt);
              } else {
                const now = Date.now();
                const isNewThinkingBlock =
                  thinkingStartedAt === null ||
                  currentSegments[currentSegments.length - 1]?.type !== 'thinking';
                if (thinkingStartedAt === null) {
                  thinkingStartedAt = now;
                  roundThinkingDurationMs = 0;
                  this.stateStore.setMood('thinking', 'Thinking…', displayPrompt);
                }
                if (delta.length > 0 && accumulatedThinking.length < 24_000) {
                  accumulatedThinking = (accumulatedThinking + delta).slice(0, 24_000);
                  const roundElapsed =
                    roundThinkingDurationMs +
                    (thinkingStartedAt !== null ? Math.max(0, now - thinkingStartedAt) : 0);
                  currentSegments = appendThinkingDeltaToSegments(
                    currentSegments,
                    delta,
                    () => createEcoBotId('ebseg'),
                    roundElapsed,
                  );
                  if (isNewThinkingBlock || now - lastThinkingFlushAt >= 40) {
                    lastThinkingFlushAt = now;
                    const liveThinking = accumulatedThinking;
                    const elapsed =
                      thinkingDurationMs +
                      (thinkingStartedAt !== null ? Math.max(0, now - thinkingStartedAt) : 0);
                    const liveSegments = currentSegments;
                    this.stateStore.updateMessage(assistantMsgId, (prev) => ({
                      ...prev,
                      thinkingText: liveThinking,
                      thinkingDurationMs: elapsed,
                      segments: liveSegments,
                    }));
                  }
                }
              }
            } else if (event.type === 'text-delta') {
              if (typeof event.delta === 'string' && event.delta.length > 0) {
                if (thinkingStartedAt !== null) {
                  flushThinkingTiming();
                  const finalThinking = accumulatedThinking;
                  const finalDuration = thinkingDurationMs;
                  const flushedSegments = currentSegments;
                  this.stateStore.updateMessage(assistantMsgId, (prev) => ({
                    ...prev,
                    ...(finalThinking.trim().length > 0
                      ? { thinkingText: finalThinking, thinkingDurationMs: finalDuration }
                      : {}),
                    segments: flushedSegments,
                  }));
                }
                if (!announcedWriting) {
                  announcedWriting = true;
                  this.stateStore.setMood('working', 'Writing reply…', displayPrompt);
                }
                stepText += event.delta;
                currentSegments = appendTextDeltaToSegments(currentSegments, event.delta, () =>
                  createEcoBotId('ebseg'),
                );
                accumulatedText = flattenSegmentsText(currentSegments);
                this.stateStore.updateMessage(assistantMsgId, (prev) => ({
                  ...prev,
                  text: accumulatedText,
                  segments: currentSegments,
                }));
              }
            } else if (event.type === 'tool-calls') {
              if (thinkingStartedAt !== null) {
                flushThinkingTiming();
                const finalThinking = accumulatedThinking;
                const finalDuration = thinkingDurationMs;
                const flushedSegments = currentSegments;
                this.stateStore.updateMessage(assistantMsgId, (prev) => ({
                  ...prev,
                  ...(finalThinking.trim().length > 0
                    ? { thinkingText: finalThinking, thinkingDurationMs: finalDuration }
                    : {}),
                  segments: flushedSegments,
                }));
              }
              if (Array.isArray(event.calls)) {
                stepToolCalls = event.calls.map((c) => ({
                  ...c,
                  args:
                    typeof c.args === 'object' && c.args !== null && !Array.isArray(c.args)
                      ? sanitizeToolCallArgs(c.args)
                      : {},
                }));
              }
              rawProviderContent = event.rawProviderContent;
            } else if (event.type === 'done') {
              const fullText = typeof event.fullText === 'string' ? event.fullText : '';
              if (fullText.length > stepText.length) {
                const remainder = fullText.slice(stepText.length);
                stepText = fullText;
                currentSegments = appendTextDeltaToSegments(currentSegments, remainder, () =>
                  createEcoBotId('ebseg'),
                );
                accumulatedText = flattenSegmentsText(currentSegments);
                this.stateStore.updateMessage(assistantMsgId, (prev) => ({
                  ...prev,
                  text: accumulatedText,
                  segments: currentSegments,
                }));
              }
              if (event.rawProviderContent !== undefined) {
                rawProviderContent = event.rawProviderContent;
              }
            } else if (event.type === 'retry-reset') {
              // Discard incomplete partial thinking/text from a dropped attempt while
              // preserving every earlier committed step and tool activity intact.
              stepText = '';
              stepToolCalls = [];
              rawProviderContent = undefined;
              announcedWriting = false;
              accumulatedText = stepBaseAccumulatedText;
              accumulatedThinking = stepBaseAccumulatedThinking;
              thinkingDurationMs = stepBaseThinkingDurationMs;
              roundThinkingDurationMs = stepBaseRoundThinkingDurationMs;
              thinkingStartedAt = stepBaseThinkingStartedAt;
              currentSegments = stepBaseSegments;
              this.stateStore.updateMessage(assistantMsgId, (prev) => ({
                ...prev,
                text: accumulatedText,
                ...(accumulatedThinking.trim().length > 0
                  ? { thinkingText: accumulatedThinking, thinkingDurationMs }
                  : { thinkingText: '', thinkingDurationMs: 0 }),
                segments: currentSegments,
              }));
            } else if (event.type === 'error') {
              stepError =
                typeof event.message === 'string' && event.message.trim().length > 0
                  ? event.message
                  : 'Unexpected model stream error.';
              break;
            }
          }
        } finally {
          controller.signal.removeEventListener('abort', onStepAbort);
        }

        if (aborted || run.finalized || controller.signal.aborted) {
          aborted = true;
          break;
        }
        if (stepError !== undefined) {
          turnError = stepError;
          break;
        }

        if (stepText.length > 0 || stepToolCalls.length > 0) {
          this.modelHistory.push({
            role: 'model',
            ...(stepText.length > 0 ? { text: stepText } : {}),
            ...(stepToolCalls.length > 0 ? { toolCalls: stepToolCalls } : {}),
            ...(rawProviderContent !== undefined ? { rawProviderContent } : {}),
          });
        }

        // No tool calls means the assistant is ready to finish — run deterministic Quality Gate first.
        if (stepToolCalls.length === 0) {
          if (qualityGateEnabled && mutatedThisRun) {
            const postCode = this.bridge.getCodeState?.();
            const postAudit = auditProject(this.store.document, {
              ...(this.bridge.hasAsset !== undefined ? { hasAsset: this.bridge.hasAsset } : {}),
              ...(postCode !== undefined ? { codeFiles: postCode.files } : {}),
              maxIssues: 200,
            });
            const newErrors = postAudit.issues.filter(
              (issue) => issue.severity === 'error' && !baselineErrorKeys.has(auditIssueKey(issue)),
            );
            if (newErrors.length > 0) {
              const gateActivityId = createEcoBotId('ebact');
              const gateStartedAt = Date.now();
              if (!qualityGateRetried) {
                qualityGateRetried = true;
                this.stateStore.addActivity({
                  id: gateActivityId,
                  turnId,
                  category: 'inspect',
                  label: `Quality gate: fixing ${newErrors.length} issue(s)…`,
                  detail: newErrors[0]?.message ?? 'Detected newly introduced errors.',
                  status: 'success',
                  startedAt: gateStartedAt,
                  finishedAt: Date.now(),
                });
                currentSegments = appendActivityToSegments(currentSegments, gateActivityId, () =>
                  createEcoBotId('ebseg'),
                );
                this.stateStore.updateMessage(assistantMsgId, (prev) => ({
                  ...prev,
                  segments: currentSegments,
                }));
                this.modelHistory.push({
                  role: 'user',
                  text:
                    `[Quality Gate] Automated project audit detected ${newErrors.length} newly introduced error(s). ` +
                    `Fix them concisely now (1 repair pass) and verify cleanly before replying:\n` +
                    formatAuditIssuesForPrompt(newErrors, 10),
                });
                nextStepStatus = 'Repairing quality issues…';
                this.stateStore.setMood('inspecting', nextStepStatus, displayPrompt);
                continue;
              }
              this.stateStore.addActivity({
                id: gateActivityId,
                turnId,
                category: 'inspect',
                label: `Quality gate: ${newErrors.length} issue(s) remain`,
                detail: formatAuditIssuesForPrompt(newErrors, 3),
                status: 'error',
                startedAt: gateStartedAt,
                finishedAt: Date.now(),
              });
              currentSegments = appendActivityToSegments(currentSegments, gateActivityId, () =>
                createEcoBotId('ebseg'),
              );
              this.stateStore.updateMessage(assistantMsgId, (prev) => ({
                ...prev,
                segments: currentSegments,
              }));
            }
          }
          break;
        }

        // Execute each requested tool sequentially with live activity updates & safety guards.
        const results: EcoBotToolResult[] = [];
        const visionSnapshots: EcoBotImageAttachment[] = [];
        const stepExecutedSummary: {
          readonly category: EcoBotActivityItem['category'];
          readonly ok: boolean;
          readonly label: string;
        }[] = [];

        for (const call of stepToolCalls) {
          if (run.finalized || controller.signal.aborted) {
            aborted = true;
            break;
          }
          const registered = findRegisteredTool(this.registry, call.name);
          const activityId = createEcoBotId('ebact');
          const startedAt = Date.now();

          if (registered === undefined) {
            const unknownRes: EcoBotToolResult = {
              callId: call.id,
              name: call.name,
              ok: false,
              summary: `Unknown tool: ${call.name}`,
              error: `Unknown tool: ${call.name}`,
            };
            results.push(unknownRes);
            this.stateStore.addActivity({
              id: activityId,
              turnId,
              toolCallId: call.id,
              toolName: call.name,
              category: 'inspect',
              label: `Unknown tool: ${call.name}`,
              status: 'error',
              startedAt,
              finishedAt: Date.now(),
            });
            currentSegments = appendActivityToSegments(currentSegments, activityId, () =>
              createEcoBotId('ebseg'),
            );
            this.stateStore.updateMessage(assistantMsgId, (prev) => ({
              ...prev,
              segments: currentSegments,
            }));
            continue;
          }

          const runningLabel = labelForTool(registered.declaration, lang);
          const activity: EcoBotActivityItem = {
            id: activityId,
            turnId,
            toolCallId: call.id,
            toolName: call.name,
            category: registered.declaration.category,
            label: runningLabel,
            status: 'running',
            startedAt,
          };
          this.stateStore.addActivity(activity);
          currentSegments = appendActivityToSegments(currentSegments, activityId, () =>
            createEcoBotId('ebseg'),
          );
          this.stateStore.updateMessage(assistantMsgId, (prev) => ({
            ...prev,
            segments: currentSegments,
          }));
          this.stateStore.setMood(stateForTool(registered.declaration), runningLabel, displayPrompt);

          // Autonomy guard #1: read-only mode blocks mutating tools cleanly.
          const currentConfig = this.stateStore.getSnapshot().config;
          if (registered.declaration.mutatesDocument && currentConfig.autonomy === 'read-only') {
            const deniedMsg = 'Blocked by read-only autonomy mode.';
            results.push({
              callId: call.id,
              name: call.name,
              ok: false,
              summary: deniedMsg,
              error: deniedMsg,
            });
            this.stateStore.updateActivity(activityId, (prev) => ({
              ...prev,
              status: 'error',
              detail: deniedMsg,
              finishedAt: Date.now(),
            }));
            continue;
          }

          // Autonomy guard #2: destructive actions ask for confirmation in `confirm-destructive`.
          if (registered.declaration.mutatesDocument && currentConfig.autonomy === 'confirm-destructive') {
            const destructiveReason = checkDestructiveReason(this.registry, toolCtx, call);
            if (destructiveReason !== null) {
              this.stateStore.updateActivity(activityId, (prev) => ({
                ...prev,
                status: 'awaiting-approval',
                detail: destructiveReason,
              }));
              this.stateStore.setMood(
                'listening',
                `Awaiting approval: ${destructiveReason}`,
                displayPrompt,
              );
              const approved = await this.requestApproval(turnId, call, destructiveReason, controller.signal);
              if (run.finalized || controller.signal.aborted) {
                aborted = true;
                this.stateStore.updateActivity(activityId, (prev) => ({
                  ...prev,
                  status: 'aborted',
                  finishedAt: Date.now(),
                }));
                break;
              }
              if (!approved) {
                const declinedMsg = `User declined destructive action: ${destructiveReason}`;
                results.push({
                  callId: call.id,
                  name: call.name,
                  ok: false,
                  summary: declinedMsg,
                  error: declinedMsg,
                });
                this.stateStore.updateActivity(activityId, (prev) => ({
                  ...prev,
                  status: 'error',
                  detail: declinedMsg,
                  finishedAt: Date.now(),
                }));
                continue;
              }
              this.stateStore.updateActivity(activityId, (prev) => ({
                ...prev,
                status: 'running',
              }));
              this.stateStore.setMood(stateForTool(registered.declaration), runningLabel, displayPrompt);
            }
          }

          const wrapToolTransaction =
            registered.declaration.mutatesDocument && registered.declaration.manageHistory !== true;
          const docBeforeTool = this.store.document;
          if (wrapToolTransaction) {
            this.store.beginTransaction(`EcoBot: ${call.name}`);
            activeToolTxOpen = true;
          }

          let result: EcoBotToolResult;
          try {
            const racedTool = await executeToolWithGuards(registered, call, activityId);
            if (racedTool === 'aborted' || run.finalized || controller.signal.aborted) {
              if (activeToolTxOpen) {
                activeToolTxOpen = false;
                try {
                  this.store.cancelTransaction();
                } catch {
                  // Ignore
                }
              }
              aborted = true;
              break;
            }
            result = racedTool;
          } catch (err) {
            if (activeToolTxOpen) {
              activeToolTxOpen = false;
              try {
                this.store.cancelTransaction();
              } catch {
                // Ignore
              }
            }
            if (run.finalized || controller.signal.aborted) {
              aborted = true;
              break;
            }
            const msg = err instanceof Error ? err.message : String(err);
            result = {
              callId: call.id,
              name: call.name,
              ok: false,
              summary: msg,
              error: msg,
            };
          }

          if (activeToolTxOpen) {
            activeToolTxOpen = false;
            try {
              if (result.ok) {
                this.store.commitTransaction();
              } else {
                this.store.cancelTransaction();
              }
            } catch {
              // Ignore external transaction closure
            }
          }

          if (run.finalized || controller.signal.aborted) {
            aborted = true;
            break;
          }

          toolCallsExecuted += 1;
          if (result.ok && registered.declaration.mutatesDocument) {
            if (registered.declaration.manageHistory === true) {
              if (call.name === 'undo_last_action') {
                const undoneSteps = Number(result.data?.undoneSteps ?? 0);
                if (Number.isFinite(undoneSteps) && undoneSteps > 0) {
                  committedStepsThisRun = Math.max(0, committedStepsThisRun - undoneSteps);
                }
              } else if (call.name === 'redo_action') {
                const redoneSteps = Number(result.data?.redoneSteps ?? 0);
                if (Number.isFinite(redoneSteps) && redoneSteps > 0) {
                  committedStepsThisRun += redoneSteps;
                  mutatedThisRun = true;
                }
              }
            } else if (this.store.document !== docBeforeTool) {
              committedStepsThisRun += 1;
              mutatedThisRun = true;
            }
          }
          if (result.ok && result.image !== undefined) {
            visionSnapshots.push(result.image);
          }
          results.push(result);

          stepExecutedSummary.push({
            category: registered.declaration.category,
            ok: result.ok,
            label: runningLabel,
          });

          this.stateStore.updateActivity(activityId, (prev) => ({
            ...prev,
            label: runningLabel,
            status: result.ok ? 'success' : 'error',
            detail: result.summary,
            finishedAt: Date.now(),
          }));
        }

        if (aborted || run.finalized || controller.signal.aborted) {
          aborted = true;
          // Never leave an unmatched `model(toolCalls)` entry dangling at the tail of modelHistory.
          this.modelHistory = sanitizeModelHistory(this.modelHistory, { maxItems: 160 });
          break;
        }

        nextStepStatus = summarizeCompletedStep(stepExecutedSummary);

        this.modelHistory.push({
          role: 'tool',
          results,
        });

        // Attach captured artboard/Present images cleanly for multimodal Vision self-critique.
        if (visionSnapshots.length > 0) {
          this.modelHistory.push({
            role: 'user',
            text: '[Visual snapshot captured for inspection]',
            images: visionSnapshots,
          });
        }
      }
    } catch (err) {
      if (run.finalized || controller.signal.aborted) {
        aborted = true;
      } else {
        turnError = err instanceof Error ? err.message : String(err);
      }
    } finally {
      run.finalize({
        aborted,
        ...(turnError !== undefined ? { turnError } : {}),
        ...(pausedAtStepLimit ? { pausedAtStepLimit } : {}),
      });
    }

    return {
      turnId,
      ok: !aborted && turnError === undefined,
      aborted,
      text: accumulatedText,
      mutatedDocument: priorMutatedDocument || mutatedThisRun,
      toolCallsExecuted,
      ...(turnError !== undefined ? { error: turnError } : {}),
    };
  }
}
