import type { NodeId } from '../scene/ids';
import type {
  CropAspectId,
  ImageAdjustments,
  ImageEditState,
  ImageOutputFormat,
} from '../image/image-editor';

/**
 * Single-source-of-truth runtime state for EcoBot.
 * Both the live Chat Panel and the bottom Digital-Eye Companion subscribe to this state.
 */
export type EcoBotState =
  | 'off'
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'downloading'
  | 'working'
  | 'inspecting'
  | 'done'
  | 'error';

export interface EcoBotToolProgress {
  readonly phase: 'loading' | 'processing';
  readonly percent: number;
  readonly label?: string;
}

export type EcoBotWorkspaceTab = 'design' | 'ecomotion' | 'ecoflow' | 'code';

export type EcoBotAutonomyMode = 'read-only' | 'confirm-destructive' | 'full';

export type EcoBotLanguage = 'auto' | 'fa' | 'en';

export type EcoBotProviderId =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'openrouter'
  | 'deepseek'
  | 'groq'
  | 'lmstudio'
  | 'ollama'
  | 'custom';

export type EcoBotToolCategory = 'inspect' | 'design' | 'motion' | 'ecoflow' | 'code' | 'present';

export interface EcoBotConfig {
  /** Agent Mode is OFF by default and only activates when the user explicitly enables it. */
  readonly enabled: boolean;
  /** Selected AI provider adapter on the server proxy (provider-agnostic). */
  readonly provider: EcoBotProviderId;
  /** Target model ID for the selected provider (user can enter any valid model name). */
  readonly model: string;
  /** Optional custom API route endpoint (default: `/api/ecobot/turn`). */
  readonly endpoint: string;
  /** Optional ID of the active multi-provider connection in Settings → EcoBot. */
  readonly activeConnectionId?: string;
  /** Optional HTTPS base URL when provider is `custom` (e.g. OpenAI-compatible gateway). */
  readonly customBaseUrl?: string;
  /** Controls whether EcoBot can mutate the document freely or ask before destructive actions. */
  readonly autonomy: EcoBotAutonomyMode;
  /** Auto language matching (kept for engine compatibility; always defaults to 'auto'). */
  readonly language: EcoBotLanguage;
  /** Hard loop-guard cap on tool-calling steps per user turn. */
  readonly maxSteps: number;
  /** Whether EcoBot may capture artboard snapshots for visual self-review. */
  readonly autoVisualReview?: boolean;
}

export const DEFAULT_ECOBOT_CONFIG: EcoBotConfig = {
  enabled: false,
  provider: 'gemini',
  model: 'gemini-4-hydrogen',
  endpoint: '/api/ecobot/turn',
  autonomy: 'confirm-destructive',
  language: 'auto',
  maxSteps: 48,
  autoVisualReview: true,
};

export interface EcoBotJsonSchema {
  readonly type: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array';
  readonly description?: string;
  readonly enum?: readonly (string | number)[];
  readonly items?: EcoBotJsonSchema;
  readonly properties?: Readonly<Record<string, EcoBotJsonSchema>>;
  readonly required?: readonly string[];
}

export interface EcoBotToolDeclaration {
  readonly name: string;
  readonly category: EcoBotToolCategory;
  readonly description: string;
  /** Whether executing this tool modifies `DocumentStore`. */
  readonly mutatesDocument: boolean;
  /** True for tools like `undo_last_action`/`redo_action` that manage `DocumentStore` history directly (must run outside a transaction). */
  readonly manageHistory?: boolean;
  /** Localized short status caption shown while this tool is running. */
  readonly runningLabelFa: string;
  readonly runningLabelEn: string;
  /** Optional per-tool execution timeout in ms (defaults to orchestrator global timeout). */
  readonly timeoutMs?: number;
  readonly parameters: EcoBotJsonSchema;
}

export interface EcoBotToolCall {
  readonly id: string;
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
}

export interface EcoBotImageAttachment {
  readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  readonly base64Data: string;
  readonly label?: string;
  readonly width?: number;
  readonly height?: number;
}

export interface EcoBotToolResult {
  readonly callId: string;
  readonly name: string;
  readonly ok: boolean;
  readonly summary: string;
  readonly data?: Readonly<Record<string, unknown>>;
  readonly error?: string;
  /** Optional visual snapshot attached to the tool result for multimodal Vision critique. */
  readonly image?: EcoBotImageAttachment;
}

export type EcoBotActivityStatus = 'running' | 'success' | 'error' | 'aborted' | 'awaiting-approval';

export interface EcoBotActivityItem {
  readonly id: string;
  readonly turnId: string;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly category: EcoBotToolCategory | 'model';
  readonly label: string;
  readonly detail?: string;
  readonly status: EcoBotActivityStatus;
  readonly startedAt: number;
  readonly finishedAt?: number;
}

export type EcoBotMessageSegment =
  | {
      readonly id: string;
      readonly type: 'thinking';
      readonly text: string;
      readonly durationMs?: number;
      readonly active?: boolean;
    }
  | {
      readonly id: string;
      readonly type: 'text';
      readonly text: string;
    }
  | {
      readonly id: string;
      readonly type: 'tools';
      readonly activityIds: readonly string[];
    };

export interface EcoBotMessage {
  readonly id: string;
  readonly turnId: string;
  readonly role: 'user' | 'assistant' | 'system';
  readonly text: string;
  /** Accumulated reasoning / thinking trace emitted by thinking models (collapsed by default). */
  readonly thinkingText?: string;
  /** Total elapsed milliseconds spent in the model's thinking phase. */
  readonly thinkingDurationMs?: number;
  readonly createdAt: number;
  readonly streaming?: boolean;
  readonly failed?: boolean;
  readonly errorText?: string;
  readonly aborted?: boolean;
  readonly pausedAtStepLimit?: boolean;
  readonly mutatedDocument?: boolean;
  readonly reverted?: boolean;
  /** Net number of committed DocumentStore history steps from this turn for 1-click Undo turn. */
  readonly committedSteps?: number;
  /** Chronological interleaved text and tool-activity segments. */
  readonly segments?: readonly EcoBotMessageSegment[];
  readonly activities?: readonly EcoBotActivityItem[];
}

export interface EcoBotPendingApproval {
  readonly id: string;
  readonly turnId: string;
  readonly call: EcoBotToolCall;
  readonly reason: string;
}

export interface EcoBotStateSnapshot {
  readonly config: EcoBotConfig;
  readonly state: EcoBotState;
  /** Live human-readable activity banner (e.g. "در حال کشیدن طرح..." / "Inspecting layout..."). */
  readonly statusText: string;
  readonly activeTurnId: string | null;
  readonly messages: readonly EcoBotMessage[];
  readonly activities: readonly EcoBotActivityItem[];
  readonly pendingApproval: EcoBotPendingApproval | null;
  readonly lastError: string | null;
  readonly lastMutatedTurnId: string | null;
}

/**
 * Optional UI bridge injected by `EditorShell` so EcoBot can read/switch tabs,
 * update selection, toggle Present, and capture real canvas snapshots.
 * All methods have safe headless defaults for unit tests.
 */
export interface EcoBotCodeFileSnapshot {
  readonly path: string;
  readonly language: string;
  readonly content: string;
  readonly lineCount: number;
  readonly modified: boolean;
  readonly added: boolean;
}

export interface EcoBotCodeStateSnapshot {
  readonly format: 'react-tailwind' | 'html-css-js';
  readonly activeFilePath: string | null;
  readonly modifiedCount: number;
  readonly files: readonly EcoBotCodeFileSnapshot[];
}

export interface EcoBotWorkspaceBridge {
  readonly getActiveTab?: () => EcoBotWorkspaceTab;
  readonly setActiveTab?: (tab: EcoBotWorkspaceTab) => void;
  readonly getSelectedNodeIds?: () => readonly NodeId[];
  readonly setSelectedNodeIds?: (ids: readonly NodeId[]) => void;
  readonly openPresent?: (startArtboardId?: NodeId) => void;
  readonly closePresent?: () => void;
  readonly isPresentOpen?: () => boolean;
  readonly captureArtboardSnapshot?: (
    artboardId: NodeId,
    options?: { readonly maxWidth?: number },
  ) => Promise<EcoBotImageAttachment | null>;
  readonly getCodeState?: () => EcoBotCodeStateSnapshot;
  readonly setCodeFormat?: (format: 'react-tailwind' | 'html-css-js') => void;
  readonly writeCodeFile?: (
    path: string,
    content: string,
    options?: { readonly focusFile?: boolean },
  ) => void;
  readonly resetCodeFiles?: (path?: string) => void;
  readonly syncCodeToDesign?: (options?: {
    readonly mode?: 'sync' | 'new-artboard';
    readonly targetArtboardId?: NodeId | null;
    readonly artboardName?: string;
    readonly openDesignTab?: boolean;
  }) => Promise<{
    readonly artboardId: NodeId;
    readonly artboardName: string;
    readonly createdCount: number;
    readonly updatedCount: number;
    readonly removedCount: number;
    readonly totalLayers: number;
    readonly motionClipsCount: number;
    readonly flowNodesCount: number;
    readonly flowEdgesCount: number;
    readonly flowPattern: 'calculator' | 'counter' | 'login' | 'form' | 'chat' | 'events' | 'none';
  } | null>;
  readonly editImageLayer?: (request: EcoBotImageEditRequest) => Promise<EcoBotImageEditResult>;
  readonly renderCodeAsset?: (request: EcoBotRenderCodeAssetRequest) => Promise<EcoBotRenderCodeAssetResult>;
  readonly hasAsset?: (assetId: string) => boolean;
  readonly isSmartBgModelCached?: () => boolean;
  readonly getProjectInfo?: () => EcoBotProjectInfo;
  readonly listRecentProjects?: () => Promise<readonly EcoBotRecentProjectSummary[]>;
  readonly exportProject?: (request: EcoBotExportRequest) => Promise<EcoBotExportResult>;
}

export interface EcoBotRenderCodeAssetRequest {
  readonly name: string;
  readonly mode: 'svg' | 'html';
  readonly code: string;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly backgroundColor?: string;
}

export interface EcoBotRenderCodeAssetResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly assetId?: string;
  readonly name?: string;
  readonly mime?: string;
  readonly width?: number;
  readonly height?: number;
  readonly byteLength?: number;
  readonly addedToLibrary?: boolean;
}

export interface EcoBotProjectInfo {
  readonly name: string;
  readonly fileName: string;
  readonly documentName: string;
  readonly isDirty: boolean;
  readonly isDesktopApp: boolean;
}

export interface EcoBotRecentProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly fileName: string;
  readonly lastOpenedAt: number;
  readonly lastSavedAt: number | null;
  readonly state: string;
}

export interface EcoBotExportRequest {
  readonly scope: 'all-artboards' | 'artboard' | 'selection' | 'frames-pdf';
  readonly artboardIds?: readonly NodeId[];
  readonly format: 'png' | 'jpeg' | 'svg' | 'pdf';
  readonly scale: number;
  readonly quality: number;
  readonly transparent: boolean;
  readonly fileName?: string;
  readonly outputDir?: string;
}

export interface EcoBotExportResult {
  readonly ok: boolean;
  readonly mode: 'native-folder' | 'browser-download';
  readonly outputDir?: string;
  readonly files: readonly {
    readonly fileName: string;
    readonly bytes: number;
    readonly format: 'png' | 'jpeg' | 'svg' | 'pdf';
  }[];
  readonly error?: string;
}

export interface EcoBotImageEditRequest {
  readonly nodeId: NodeId;
  readonly label: string;
  readonly state: ImageEditState;
  readonly adjustmentOverrides?: Partial<ImageAdjustments>;
  readonly autoAdjust?: boolean;
  readonly useSmartBg?: boolean;
  readonly trimTransparent?: boolean;
  readonly trimPaddingPercent?: number;
  readonly aspectRatio?: CropAspectId;
  readonly outputFormat?: ImageOutputFormat;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: EcoBotToolProgress) => void;
}

export interface EcoBotImageEditResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly nodeId?: NodeId;
  readonly width?: number;
  readonly height?: number;
  readonly oldWidth?: number;
  readonly oldHeight?: number;
  readonly mime?: string;
  readonly format?: ImageOutputFormat;
  readonly byteLength?: number;
  readonly trimmedToSubject?: boolean;
  readonly appliedAdjustments?: ImageAdjustments;
}

/** Conversation entry passed to a model provider (text, tool calls, tool responses, vision). */
export type EcoBotModelHistoryItem =
  | {
      readonly role: 'user';
      readonly text: string;
      readonly images?: readonly EcoBotImageAttachment[];
    }
  | {
      readonly role: 'model';
      readonly text?: string;
      readonly toolCalls?: readonly EcoBotToolCall[];
      /** Opaque provider-specific raw turn payload (e.g. Gemini `candidates[0].content`). */
      readonly rawProviderContent?: unknown;
    }
  | {
      readonly role: 'tool';
      readonly results: readonly EcoBotToolResult[];
    };

export interface EcoBotModelTurnRequest {
  readonly provider?: EcoBotProviderId;
  readonly connectionId?: string;
  readonly model: string;
  readonly customBaseUrl?: string;
  readonly systemInstruction: string;
  readonly history: readonly EcoBotModelHistoryItem[];
  readonly tools: readonly EcoBotToolDeclaration[];
  readonly signal: AbortSignal;
}

export type EcoBotModelStreamEvent =
  | { readonly type: 'thinking'; readonly text?: string }
  | { readonly type: 'text-delta'; readonly delta: string }
  | { readonly type: 'tool-calls'; readonly calls: readonly EcoBotToolCall[]; readonly rawProviderContent?: unknown }
  | { readonly type: 'done'; readonly fullText: string; readonly rawProviderContent?: unknown }
  | { readonly type: 'retry-reset' }
  | { readonly type: 'error'; readonly message: string; readonly code?: string };

export interface EcoBotModelProvider {
  readonly id: string;
  readonly name: string;
  runTurn(request: EcoBotModelTurnRequest): AsyncIterable<EcoBotModelStreamEvent>;
}
