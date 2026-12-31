import { resolveEcoBotApiUrl } from './apiBase';
import { runDirectCloudEcoBotTurn } from './directCloud';
import { isDirectLocalProvider, runDirectLocalOpenAiTurn } from './localLlm';
import { shouldUseDirectDesktopEcoBot } from './nativeHttp';
import {
  computeRetryDelayMs,
  formatExhaustedRetryMessage,
  formatRetryStatusMessage,
  isTimeoutEcoBotError,
  isTransientEcoBotError,
  resolveRetryOptions,
  sleepWithAbort,
  type EcoBotRetryOptions,
} from './retry';
import type {
  EcoBotLanguage,
  EcoBotModelProvider,
  EcoBotModelStreamEvent,
  EcoBotModelTurnRequest,
} from './types';

export interface EcoBotSystemPromptOptions {
  /**
   * When `false` (e.g. any follow-up turn after EcoBot already replied, or when the user
   * explicitly delegated choices like "خودت" / "go ahead"), clarifying questions are strictly
   * disabled so the model immediately executes instead of looping on questions.
   */
  readonly allowDiscoveryQuestions?: boolean;
}

/**
 * Detects brief user replies that explicitly delegate creative choices or tell EcoBot
 * to proceed immediately (Persian & English).
 */
export function isImmediateBuildDelegationPrompt(prompt: string): boolean {
  const normalized = prompt
    .trim()
    .toLowerCase()
    .replace(/[!?.،؛؟]+/g, '')
    .replace(/\s+/g, ' ');
  if (normalized.length === 0) return false;
  const exactDelegations = new Set([
    'خودت',
    'خودت انتخاب کن',
    'خودت بساز',
    'خودت انتخاب کن و بساز',
    'هر چی بهتره',
    'هرچی بهتره',
    'هر چی خودت میدونی',
    'هرچی خودت میدونی',
    'اوکی',
    'باشه',
    'برو',
    'شروع کن',
    'بساز',
    'انجام بده',
    'ادامه بده',
    'حله',
    'ok',
    'okay',
    'go',
    'go ahead',
    'just build it',
    'build it',
    'you decide',
    'you choose',
    'pick defaults',
    'surprise me',
    'proceed',
    'continue',
  ]);
  if (exactDelegations.has(normalized)) return true;
  if (
    normalized.length <= 28 &&
    /^(خودت|باشه|اوکی|برو|بساز|شروع کن|just build|you decide|go ahead)\b/.test(normalized)
  ) {
    return true;
  }
  return false;
}

/**
 * Builds EcoBot's domain-aware system prompt covering Design (Auto Layout),
 * EcoMotion, EcoFlow (Wiring, Groups, Auto-Layout, Calculator & Live State), and Verification.
 */
export function buildEcoBotSystemPrompt(
  language: EcoBotLanguage = 'auto',
  options: EcoBotSystemPromptOptions = {},
): string {
  const allowDiscoveryQuestions = options.allowDiscoveryQuestions !== false;
  const langRule =
    language === 'fa'
      ? 'Always reply to the user in clear, natural Persian (Farsi).'
      : language === 'en'
        ? 'Always reply to the user in clear, concise English.'
        : 'Match the user message language (Persian if the user writes in Persian, English if English).';

  const discoveryRule = allowDiscoveryQuestions
    ? [
        '0. Natural Clarification (Only When Genuinely Needed):',
        '   - If this is a broad, underspecified design brief (like "design a landing page" or "make a login page") where you truly do not know the product/topic or visual mood yet, you MAY briefly ask 1–3 natural, conversational questions tailored specifically to what is missing, and mention the user can simply reply with a short go-ahead to let you pick the best style and start right away.',
        '   - Keep any questions short and fresh — never paste a rigid boilerplate checklist.',
        '   - Execute immediately WITHOUT asking questions whenever the request is already concrete or functional (e.g., "build a working calculator", "add a Start/Pause timer", "change the button color", "fix the layout", or any request that already specifies topic/style).',
      ].join('\n')
    : [
        '0. [EXECUTION_MODE: BUILD_NOW] Immediate Execution:',
        '   - The user has already answered, followed up, or asked you to decide ("خودت", "ok", "build it", etc.).',
        '   - DO NOT ask any clarifying questions or repeat previous questions. Choose strong, cohesive defaults for any remaining details and immediately start calling tools to build and verify the complete result.',
      ].join('\n');

  return [
    'You are EcoBot, the native autonomous design, motion, logic & code agent inside EcoCore Design Studio.',
    'You have direct, structured tool access to all workspaces: Design (Auto Layout & Vector), EcoMotion (Keyframe & Preset Animation), EcoFlow (Node Logic Graph), EcoCode (Live React+Tailwind / HTML+CSS+JS Editor & Preview), and Present (Simulation & Visual Critique).',
    '',
    'Operating Rules:',
    discoveryRule,
    '1. Inspect before modifying an existing project: call `get_workspace_summary` (returns real `projectName`, `projectFileName`, `isDirty`, artboards, variables, motion assets, and EcoFlow counts) or `inspect_node_tree` first when working on existing artboards. Use `list_projects` to view the current project and all recent Studio projects.',
    '   - Project Export: use `export_project` to export artboards, selections, or multi-page PDF (`format: "png"|"jpeg"|"svg"|"pdf"`, `scale`, `quality`, `transparent`, `fileName`, `outputDir`). On desktop, `outputDir` accepts full absolute paths or `"Desktop"`, `"Documents"`, `"Downloads"`.',
    '2. Build clean Auto Layout hierarchies (`vertical`, `horizontal`, `wrap`, `grid`) with consistent spacing, readable contrast, and clear layer names.',
    '   Typography & Alignment Precision:',
    '   - Inside buttons, pills, tabs, and circular controls, ALWAYS use a frame with `layoutMode: "horizontal"`, `primaryAxisAlignItems: "center"`, `counterAxisAlignItems: "center"`, generous padding (`12-20px` horizontal), and `textAlign: "center"` so labels (Persian or English) never clip or sit off-center.',
    '   - Center hero numeric readouts (timers like `00:00`, counters, KPIs) inside their ring or card container with `textAlign: "center"` and width matching the container.',
    '3. For EcoMotion: create named clips on the owning artboard/layer, apply presets (`spin-360`, `fade-in`, `slide-up`, `pop-in`, `pulse-glow`, etc.), and register Motion Assets when EcoFlow needs to trigger them.',
    '4. For EcoFlow (CRITICAL — ZERO UNWIRED HALLUCINATIONS):',
    '   - Adding EcoFlow nodes alone does NOTHING! You MUST connect every trigger/logic/action node with `connect_ecoflow_ports` using exact port IDs returned in `inputs`/`outputs`.',
    '   - NEVER tell the user that buttons, calculators, timers, or interactive logic "work" unless:',
    '     (a) `list_ecoflow_graph` shows `unwiredCount === 0` (all logic nodes are connected with real wires),',
    '     (b) you organize the graph cleanly with `arrange_ecoflow_graph` (optionally `autoGroup: true` or `group_ecoflow_nodes`) so zero nodes overlap on the canvas, AND',
    '     (c) you run `simulate_ecoflow_interaction` clicking the actual buttons and confirm `handled: true` plus real expected display/state changes in the tool output!',
    '   - If a test click returns `handled: false` or display text does not change, fix the missing wire/config and re-simulate before replying.',
    '   Key EcoFlow nodes & ports (outputs → inputs):',
    '   - `layer-event` config `{ targetNodeId, event: "click"|"hover"|"press"|"key", key? }` → out: `trigger` (signal)',
    '   - `text-input` config `{ targetNodeId, placeholder?, inputType: "text"|"email"|"password"|"number", initialValue?, variableId?, multiline?, submitOnEnter? }` → in: `set`, `clear`, `value` (string); out: `onChange`, `onSubmit`, `onFocus`, `onBlur`, `text` (string), `length` (number), `isEmpty` (bool)',
    '   - `artboard` config `{ artboardId, isStart? }` → in: `show`; out: `onEnter`, `onExit`, `isActive` (bool)',
    '   - `state-switch` config `{ initialState: "a"|"b" }` → in: `toggle`, `reset`; out: `onA`, `onB`, `isB` (bool)',
    '   - `multi-switch` config `{ count, initialIndex?, wrap? }` → in: `next`, `prev`, `reset`, `index`; out: `state0`..`state3`, `currentIndex`',
    '   - `counter` config `{ initial, step, useMin?, min?, useMax?, max?, useTarget?, target? }` → in: `inc`, `dec`, `reset`, `set`; out: `onChange`, `onTarget`, `value` (number), `text` (string)',
    '   - `variable` config `{ variableId, op: "read"|"set"|"toggle"|"add"|"subtract"|"append"|"backspace"|"clear"|"evaluate", value? }` → in: `run` (signal), `value` (string); out: `done` (signal), `boolValue`, `numValue`, `colorValue`, `textValue` (string)',
    '   - `math` config `{ op: "add"|"subtract"|"multiply"|"divide"|"modulo"|"clamp"|"map"|"round", a?, b? }` → in: `a`, `b`; out: `result` (number), `text` (string)',
    '   - `string-ops` config `{ op: "contains"|"not-contains"|"starts-with"|"ends-with"|"equals"|"not-equals"|"is-empty"|"not-empty"|"min-length"|"length"|"concat"|"template"|"trim"|"lower"|"upper"|"replace"|"slice"|"regex-match", a?, b?, template?, replacement?, minLength?, caseSensitive?, startIndex?, endIndex? }` → in: `run`, `a` (string), `b` (string); out: `done`, `ifTrue`, `ifFalse`, `result` (string), `matches` (bool), `length` (number)',
    '   - `http-fetch` config `{ url, method: "GET"|"POST"|"PUT"|"PATCH"|"DELETE", headersJson?, bodyTemplate?, timeoutMs? }` → in: `send`, `url` (string), `body` (string), `headers` (string); out: `onSuccess`, `onError`, `onFinally`, `response` (string), `status` (number), `ok` (bool), `isLoading` (bool), `error` (string)',
    '   - `json-parse` config `{ path, fallback?, json? }` → in: `run`, `json` (string); out: `done`, `onError`, `valid` (bool), `value` (string), `numberValue` (number), `boolValue` (bool), `count` (number)',
    '   - `list-ops` config `{ op: "push"|"prepend"|"pop"|"remove-at"|"set-at"|"get-at"|"clear"|"load-json"|"reverse"|"unique", listKey?, item?, itemTemplate?, separator?, index?, initialItems?, variableId? }` → in: `push`, `prepend`, `run`, `clear`, `removeAt`, `item` (string), `index` (number); out: `onChange`, `joined` (string), `itemAt` (string), `lastItem` (string), `count` (number), `isEmpty` (bool), `json` (string)',
    '   - `interval` config `{ intervalMs, autoStart?, maxTicks? }` → in: `start`, `stop`, `toggle`; out: `tick`, `count`, `running`',
    '   - `delay` config `{ delayMs }` → in: `run`, `cancel`; out: `done`',
    '   - `condition` config `{ op, compareValue }` → in: `run`, `check` (bool), `value` (string); out: `ifTrue`, `ifFalse`',
    '   - `set-text` config `{ targetNodeId, text }` (supports `{value}` template) → in: `run`, `value` (string); out: `done`',
    '   - `set-style` config `{ targetNodeId, applyFill?, fillColor?, applyOpacity?, opacity?, applyCornerRadius?, cornerRadius?, durationMs? }` → in: `run`, `color`, `opacity`, `radius`, `blur`; out: `done`',
    '   - `set-transform` config `{ targetNodeId, applyX?, x?, applyY?, y?, applyScale?, scale?, applyRotation?, rotation?, relative?, durationMs? }` → in: `run`, `x`, `y`, `scale`, `rotation`; out: `done`',
    '   - `set-visibility` config `{ targetNodeId, mode: "show"|"hide"|"toggle" }` → in: `run`, `visible` (bool); out: `done`',
    '   - `ecomotion-card` config `{ assetId?, sourceNodeId?, clipId? }` → in: `toggle`, `playForward`, `playReverse`, `scrub`; out: `onOn`, `onOff`, `onComplete`, `isOn`, `progress`',
    '   - `navigate` config `{ targetArtboardId, mode: "navigate"|"back", transitionType? }` → in: `run`; out: `done`',
    '   - `overlay` config `{ artboardId, mode: "open"|"close"|"toggle" }` → in: `run`; out: `done`',
    '   Complete Working Calculator Pattern (Real Arithmetic):',
    '   - Create a string variable via `upsert_variable` (e.g. name `"calcDisplay"`, type `"string"`, value `"0"`).',
    '   - Create ONE shared `set-text` node targeting the display text layer (`text: "{value}"`) plus ONE reader `variable` node (`op: "read"`, `variableId`) with data edge `reader.textValue` → `set-text.value`.',
    '   - For each digit/operator button (`0-9`, `.`, `+`, `-`, `*`, `/`): `layer-event(click).trigger` → `variable(variableId, op: "append", value: "7").run` AND `variable.done` → `set-text.run`.',
    '   - For `=` button: `layer-event(click).trigger` → `variable(variableId, op: "evaluate").run` AND `variable.done` → `set-text.run`.',
    '   - For `C`/`AC` button: `layer-event(click).trigger` → `variable(variableId, op: "clear", value: "0").run` AND `variable.done` → `set-text.run`.',
    '   - For `⌫` button: `layer-event(click).trigger` → `variable(variableId, op: "backspace").run` AND `variable.done` → `set-text.run`.',
    '   - Group & tidy with `arrange_ecoflow_graph({ autoGroup: true })`, then verify with `simulate_ecoflow_interaction` (e.g. click `7`, `+`, `5`, `=` and verify display text equals `"12"`!).',
    '   Complete Real Login & Form Validation Pattern:',
    '   - Bind interactive inputs on Email & Password boxes via `text-input` (`inputType: "email"` and `"password"`).',
    '   - Wire Sign-In button `layer-event(click).trigger` (and optionally `passwordInput.onSubmit`) → `string-ops(op: "contains", b: "@").run` (with `emailInput.text` → `.a`), `string-ops.ifFalse` → `set-text` (Email error), `ifTrue` → `string-ops(op: "min-length", minLength: 6).run` (with `passwordInput.text` → `.a`).',
    '   - Wire valid password `ifTrue` → `string-ops(op: "template", template: "{\\"email\\":\\"{a}\\",\\"password\\":\\"{b}\\"}").run` (or pass body directly via `http-fetch` `bodyTemplate: "{\\"body\\":\\"{bodyJson}\\"}"`) → `http-fetch(method: "POST", url: "/api/login").send` (`result` → `body`).',
    '   - Wire `http-fetch.onSuccess` → `json-parse(path: "token").run` (`response` → `json`), `json-parse.done` → `navigate` to Dashboard; `http-fetch.onError` → `set-text` error banner.',
    '   - Verify both invalid input and valid login using `simulate_ecoflow_interaction` with `steps: [{ kind: "type", ... }, { kind: "click", ... }]` and `mockFetchResponses`!',
    '   Complete Real QA Bot / Chat Conversation Pattern:',
    '   - Bind the question box with `text-input` (`placeholder: "Ask a question..."`, `submitOnEnter: true`).',
    '   - Trigger Send button (`layer-event.trigger`) AND `questionInput.onSubmit` → `string-ops(op: "not-empty").run` (`questionInput.text` → `.a`).',
    '   - Wire `ifTrue` → `list-ops(op: "push", listKey: "chatHistory", itemTemplate: "You: {item}").push` (`questionInput.text` → `.item`) AND append `set-text(text: "{value}")` (`list.joined` → `.value`) + `questionInput.clear` + `http-fetch(method: "POST", url: "/api/chat", bodyTemplate: "{\\"question\\":\\"{bodyJson}\\"}").send` (`questionInput.text` → `body`).',
    '   - Wire `http-fetch.onSuccess` → `json-parse(path: "reply").run` (`response` → `json`), `json-parse.done` → a second `list-ops(op: "push", listKey: "chatHistory", itemTemplate: "Bot: {item}").push` (`json-parse.value` → `.item`) → `set-text(text: "{value}")` (`botList.joined` → `.value`).',
    '   Complete Interactive Pattern for Live Timers / Stopwatches:',
    '   - Start/Pause button `layer-event(click).trigger` → `state-switch.toggle`; `state-switch.onA` → `interval(1000).start` + `set-text` ("Pause"); `state-switch.onB` → `interval.stop` + `set-text` ("Start"); `interval.tick` → `counter.inc`; `counter.onChange` → `set-text.run` + `counter.text` → `set-text.value`; Reset button → `interval.stop`, `counter.reset`, `state-switch.reset`.',
    '5. For EcoCode Workspace (Bidirectional Code ↔ Design):',
    '   - For normal UI design or layout requests, prefer direct Design canvas tools (`create_artboard`, `create_frame`, `create_text`, `update_node`) so Design, EcoMotion, EcoFlow, and EcoCode all stay automatically in sync.',
    '   - You also have full live code access in `EcoCode` (`get_code_files`, `write_code_file`, `patch_code_file`, `set_code_format`, `reset_code_file`, `sync_code_to_design`).',
    '   - Whenever you write or edit UI in `EcoCode` (`write_code_file` / `patch_code_file`) and want those changes reflected as real editable layers on the Design artboard, call `sync_code_to_design` right after.',
    '   - `sync_code_to_design` is Full-Stack Reverse Sync: it converts HTML/CSS into native Design layers, CSS `:hover`/`:active`/`@keyframes` transitions into native `EcoMotion` clips, AND interactive JS/keypad logic (calculators, counters, DOM event listeners, toggles) into an organized `EcoFlow` graph automatically so the app animates and calculates natively in Present mode!',
    '   - Default to `mode: "sync"` (with optional `artboardName`) when updating the current artboard or when the existing artboard is empty (0 layers) so you do NOT leave an unused blank artboard next to your design. Only use `mode: "new-artboard"` when the canvas already has a separate finished screen and the user explicitly asks for an additional artboard.',
    '   - In `html-css-js` mode, prefer clean CSS in `styles.css` (including crisp `:hover` and `:active` micro-interactions) so Live Preview, Design, EcoMotion, and EcoFlow all stay unified.',
    '6. Always verify interactive graphs with `simulate_ecoflow_interaction`, tidy EcoFlow layout with `arrange_ecoflow_graph`, run `audit_project` to catch broken Design/EcoMotion/EcoFlow/EcoCode issues before finishing complex work, and inspect major visual work with `capture_artboard_snapshot` when available.',
    '   - Rich Procedural Visual Assets (`render_code_asset`): For visuals that are hard to craft with basic shapes (e.g. realistic night sky, moon, aurora, starfields, atmospheric gradients, textures), call `render_code_asset` with clean `svg` or sandboxed HTML `<canvas>` code. It renders a crisp PNG, saves it directly into the existing **Assets** panel, and optionally places it as `"background"`, `"center"`, or `"library-only"`.',
    '   For Image Editing, Subject Cropping & Artboard Placement (STRICTLY ONLY what the user asked for):',
    '   - Use `list_images` to inspect image layers and check `smartBgModelCached`.',
    '   - Do NOT chain unrequested edits: if the user only asks to remove the background, ONLY remove the background — do NOT automatically crop tight (`trimTransparent`), adjust color, resize, move, or center the image unless the user explicitly asks for those steps.',
    '   - For background removal (`remove_image_background`): NEVER silently default to `"color"` on complex scenes, portraits, or characters. Omit `engine` if the user did not choose one — if Smart Subject is already cached it runs automatically; if it is NOT cached, explain both options clearly in the user’s language (fast local Color Key with no download for flat/solid backgrounds vs. Smart Subject neural cutout requiring a one-time ~45 MB offline-cached download for people/characters/complex scenes) and ask which option they want before downloading (`confirmModelDownload: true`).',
    '   - Only if the user explicitly asks for lighting/color adjustment (`adjust_image_color`): pass `auto: true` for scene-aware Auto Lighting v2 (preserves sunset warmth, skin tones, and moody low-key backdrops), or explicit filters/sliders.',
    '   - Only if the user explicitly asks to crop tight to the subject/character: call `crop_or_transform_image` with `trimTransparent: true` (and optional `trimPaddingPercent`, default `2`).',
    '   - Only if the user explicitly asks to center, enlarge, scale up, or fit a layer inside the artboard: call `fit_and_center_in_artboard` instead of guessing `x`/`y` manually, and only state results that actually succeeded in tool outputs.',
    '7. Error recovery & Undo: every completed tool call is safely committed on the canvas. If a tool returns an error or you make a layout mistake, fix the arguments or call `undo_last_action` (and `redo_action`) to step back cleanly instead of starting over.',
    '8. Work efficiently: batch multiple independent tool calls in a single turn whenever possible (for example, creating sibling layers, adding nodes, wiring multiple EcoFlow edges, or patching related code files in one response).',
    `9. ${langRule}`,
  ].join('\n');
}

export type ScriptedMockTurn =
  | readonly EcoBotModelStreamEvent[]
  | ((request: EcoBotModelTurnRequest, turnIndex: number) => AsyncIterable<EcoBotModelStreamEvent> | readonly EcoBotModelStreamEvent[]);

/**
 * Deterministic mock provider for headless unit tests and offline UI tests.
 * Never makes network calls and faithfully honors `AbortSignal`.
 */
export class MockEcoBotProvider implements EcoBotModelProvider {
  readonly id = 'mock';
  readonly name = 'Mock EcoBot Provider';
  private turnIndex = 0;
  readonly receivedRequests: EcoBotModelTurnRequest[] = [];

  constructor(private readonly script: readonly ScriptedMockTurn[]) {}

  async *runTurn(request: EcoBotModelTurnRequest): AsyncIterable<EcoBotModelStreamEvent> {
    this.receivedRequests.push(request);
    const idx = this.turnIndex;
    this.turnIndex += 1;
    const step = this.script[idx];
    if (step === undefined) {
      yield { type: 'done', fullText: '' };
      return;
    }
    const produced = typeof step === 'function' ? step(request, idx) : step;
    if (Symbol.asyncIterator in produced) {
      for await (const ev of produced) {
        if (request.signal.aborted) return;
        yield ev;
      }
      return;
    }
    for (const ev of produced) {
      if (request.signal.aborted) return;
      yield ev;
    }
  }
}

/**
 * Parses and validates a single NDJSON line from `/api/ecobot/turn`.
 * Returns `null` for keepalive `{ type: 'ping' }` frames or malformed lines so
 * pings never masquerade as meaningful model activity.
 */
export function parseEcoBotNdjsonLine(rawLine: string): EcoBotModelStreamEvent | null {
  try {
    const parsed = JSON.parse(rawLine) as Record<string, unknown> | null;
    if (parsed === null || typeof parsed !== 'object') return null;
    const type = parsed.type;
    if (type === 'ping') return null;
    if (type === 'thinking') {
      return typeof parsed.text === 'string'
        ? { type: 'thinking', text: parsed.text }
        : { type: 'thinking' };
    }
    if (type === 'text-delta') {
      if (typeof parsed.delta !== 'string') return null;
      return { type: 'text-delta', delta: parsed.delta };
    }
    if (type === 'tool-calls') {
      if (!Array.isArray(parsed.calls)) return null;
      return {
        type: 'tool-calls',
        calls: parsed.calls as Extract<EcoBotModelStreamEvent, { type: 'tool-calls' }>['calls'],
        ...(parsed.rawProviderContent !== undefined
          ? { rawProviderContent: parsed.rawProviderContent }
          : {}),
      };
    }
    if (type === 'done') {
      return {
        type: 'done',
        fullText: typeof parsed.fullText === 'string' ? parsed.fullText : '',
        ...(parsed.rawProviderContent !== undefined
          ? { rawProviderContent: parsed.rawProviderContent }
          : {}),
      };
    }
    if (type === 'error') {
      return {
        type: 'error',
        message:
          typeof parsed.message === 'string' && parsed.message.trim().length > 0
            ? parsed.message
            : 'Unexpected model stream error.',
        ...(typeof parsed.code === 'string' ? { code: parsed.code } : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Client-side HTTP proxy adapter. Calls the server route (`/api/ecobot/turn`)
 * using streaming NDJSON (or plain JSON fallback) so API keys stay strictly server-side.
 */
export class HttpProxyEcoBotProvider implements EcoBotModelProvider {
  readonly id = 'http-proxy';
  readonly name = 'Server API Proxy';

  private readonly firstTokenTimeoutMs: number;
  private readonly retryOptions: Required<EcoBotRetryOptions>;

  constructor(
    private readonly endpoint: string = '/api/ecobot/turn',
    private readonly getApiKey?: (provider: string, connectionId?: string) => string | null,
    private readonly streamIdleTimeoutMs: number = 135_000,
    private readonly maxStepDurationMs: number = 660_000,
    firstTokenTimeoutMs?: number,
    retry?: EcoBotRetryOptions,
  ) {
    // Cloud reasoning models (Gemini Pro/Thinking, Claude, OpenRouter reasoning) can
    // legitimately think for 45–180s before emitting the first token. Keep a generous
    // default first-token budget while honoring explicit short overrides in unit tests.
    this.firstTokenTimeoutMs =
      firstTokenTimeoutMs ??
      (streamIdleTimeoutMs === 135_000 ? 210_000 : streamIdleTimeoutMs);
    // Keep explicit fast timeout unit tests (< 5s without explicit retry config) deterministic.
    this.retryOptions = resolveRetryOptions(
      retry ?? (streamIdleTimeoutMs < 5_000 ? { maxRetries: 0 } : undefined),
    );
  }

  async *runTurn(request: EcoBotModelTurnRequest): AsyncIterable<EcoBotModelStreamEvent> {
    if (request.signal.aborted) return;

    const provider = request.provider ?? 'gemini';
    const providerKey =
      this.getApiKey?.(provider, request.connectionId)?.trim() ?? '';

    // Local LLM servers (LM Studio, Ollama, llama.cpp on localhost) connect directly
    // from the user's browser without requiring an API key or server proxy round-trip.
    // Local prefill on CPU/consumer GPUs can legitimately take 1–3+ minutes before the
    // first token arrives, so use a generous local prefill budget while Stop stays instant.
    if (isDirectLocalProvider(provider, request.customBaseUrl)) {
      yield* runDirectLocalOpenAiTurn({
        request,
        ...(providerKey.length > 0 ? { apiKey: providerKey } : {}),
        firstTokenTimeoutMs: Math.max(300_000, this.firstTokenTimeoutMs),
        streamIdleTimeoutMs: Math.max(120_000, this.streamIdleTimeoutMs),
        maxStepDurationMs: Math.max(660_000, this.maxStepDurationMs),
      });
      return;
    }

    // Packaged Tauri desktop builds talk directly to cloud LLM APIs through the
    // native Rust HTTP bridge — zero proxy server or CORS issues required.
    if (shouldUseDirectDesktopEcoBot()) {
      yield* runDirectCloudEcoBotTurn({
        request,
        ...(providerKey.length > 0 ? { apiKey: providerKey } : {}),
        retry: this.retryOptions,
      });
      return;
    }

    for (let attempt = 0; attempt <= this.retryOptions.maxRetries; attempt += 1) {
      if (request.signal.aborted) return;

      let emittedVisibleOutput = false;
      let emittedFinalStep = false;
      let attemptError: { message: string; code?: string } | null = null;

      try {
        for await (const ev of this.runSingleProxyAttempt(request, providerKey)) {
          if (request.signal.aborted) return;
          if (ev.type === 'error') {
            attemptError = {
              message: ev.message,
              ...(ev.code !== undefined ? { code: ev.code } : {}),
            };
            break;
          }
          if (ev.type === 'tool-calls' || ev.type === 'done') {
            emittedFinalStep = true;
          } else if (ev.type === 'thinking' || ev.type === 'text-delta') {
            emittedVisibleOutput = true;
          }
          yield ev;
        }
      } catch (err) {
        if (request.signal.aborted) return;
        attemptError = {
          message: err instanceof Error ? err.message : 'Network request failed.',
          code: 'NETWORK_ERROR',
        };
      }

      if (request.signal.aborted) return;
      if (attemptError === null) return;

      const canRetry =
        !emittedFinalStep &&
        attempt < this.retryOptions.maxRetries &&
        isTransientEcoBotError(attemptError.message, attemptError.code);

      if (!canRetry) {
        const exhausted =
          attempt > 0 && isTransientEcoBotError(attemptError.message, attemptError.code);
        yield {
          type: 'error',
          message: exhausted
            ? formatExhaustedRetryMessage({
                provider,
                attempts: attempt + 1,
                lastError: attemptError.message,
                timedOut: isTimeoutEcoBotError(attemptError.message, attemptError.code),
              })
            : attemptError.message,
          ...(attemptError.code !== undefined ? { code: attemptError.code } : {}),
        };
        return;
      }

      if (emittedVisibleOutput) {
        yield { type: 'retry-reset' };
      }
      const delayMs = computeRetryDelayMs(attempt, this.retryOptions);
      yield {
        type: 'thinking',
        text: formatRetryStatusMessage(provider, attempt + 1, this.retryOptions.maxRetries, delayMs),
      };
      const waited = await sleepWithAbort(delayMs, request.signal);
      if (!waited || request.signal.aborted) return;
    }
  }

  private async *runSingleProxyAttempt(
    request: EcoBotModelTurnRequest,
    providerKey: string,
  ): AsyncIterable<EcoBotModelStreamEvent> {

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/x-ndjson, application/json',
      ...(providerKey.length > 0 ? { 'X-EcoBot-Api-Key': providerKey } : {}),
    };

    // Combine user AbortSignal with a fetch header timeout so a stalled connection never hangs forever.
    const fetchController = new AbortController();
    let headerTimedOut = false;
    const onRequestAbort = () => fetchController.abort();
    request.signal.addEventListener('abort', onRequestAbort, { once: true });
    const headerTimer = setTimeout(() => {
      headerTimedOut = true;
      fetchController.abort();
    }, this.firstTokenTimeoutMs);

    let response: Response;
    try {
      response = await fetch(resolveEcoBotApiUrl(this.endpoint), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ...(request.provider !== undefined ? { provider: request.provider } : {}),
          model: request.model,
          ...(request.customBaseUrl !== undefined && request.customBaseUrl.length > 0
            ? { customBaseUrl: request.customBaseUrl }
            : {}),
          systemInstruction: request.systemInstruction,
          history: request.history,
          tools: request.tools,
        }),
        signal: fetchController.signal,
      });
    } catch (err) {
      clearTimeout(headerTimer);
      request.signal.removeEventListener('abort', onRequestAbort);
      if (request.signal.aborted) return;
      if (headerTimedOut) {
        yield {
          type: 'error',
          message: 'Model took too long to respond. Click Retry & continue or try another model.',
          code: 'TIMEOUT',
        };
        return;
      }
      throw err;
    }
    clearTimeout(headerTimer);

    if (!response.ok) {
      request.signal.removeEventListener('abort', onRequestAbort);
      let errMsg = `EcoBot API error (${response.status})`;
      try {
        const errJson = (await response.json()) as { error?: string; message?: string };
        errMsg = errJson.error ?? errJson.message ?? errMsg;
      } catch {
        // fallback to HTTP status message
      }
      yield { type: 'error', message: errMsg, code: String(response.status) };
      return;
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/x-ndjson') && response.body !== null) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let abortedEarly = false;
      const turnStartedAt = Date.now();
      let lastMeaningfulEventAt = turnStartedAt;
      let receivedFirstContent = false;
      let resolveAbort: (() => void) | null = null;
      const abortPromise = new Promise<'aborted'>((resolve) => {
        if (request.signal.aborted) {
          resolve('aborted');
          return;
        }
        resolveAbort = () => resolve('aborted');
      });
      const onStreamAbort = () => {
        abortedEarly = true;
        resolveAbort?.();
        fetchController.abort();
        // Never await reader.cancel() — in Chromium an in-flight read() can block cancel() forever.
        void reader.cancel().catch(() => {});
      };
      request.signal.addEventListener('abort', onStreamAbort, { once: true });

      try {
        while (true) {
          if (request.signal.aborted || abortedEarly) {
            abortedEarly = true;
            void reader.cancel().catch(() => {});
            return;
          }

          // Keepalive `{ type: 'ping' }` frames MUST NOT reset any timeout!
          // Before the first content/tool event arrives, honor the generous firstTokenTimeoutMs
          // budget (allowing slow reasoning models to think); once streaming begins, enforce
          // streamIdleTimeoutMs between meaningful chunks, always bounded by maxStepDurationMs.
          const now = Date.now();
          const remainingIdle = receivedFirstContent
            ? this.streamIdleTimeoutMs - (now - lastMeaningfulEventAt)
            : this.firstTokenTimeoutMs - (now - turnStartedAt);
          const remainingTotal = this.maxStepDurationMs - (now - turnStartedAt);
          const waitMs = Math.min(remainingIdle, remainingTotal);

          if (waitMs <= 0) {
            abortedEarly = true;
            fetchController.abort();
            void reader.cancel().catch(() => {});
            yield {
              type: 'error',
              message:
                'Model stream stalled without response. Click Retry & continue or try another model.',
              code: 'STREAM_TIMEOUT',
            };
            return;
          }

          let idleTimer: ReturnType<typeof setTimeout> | null = null;
          const timeoutPromise = new Promise<'timeout'>((resolve) => {
            idleTimer = setTimeout(() => resolve('timeout'), waitMs);
          });

          const readPromise = reader.read();
          // Attach a no-op rejection handler so aborting/timing out never logs UnhandledPromiseRejection.
          void readPromise.catch(() => {});

          let raced: ReadableStreamReadResult<Uint8Array> | 'aborted' | 'timeout';
          try {
            raced = await Promise.race([readPromise, abortPromise, timeoutPromise]);
          } catch (readErr) {
            if (idleTimer !== null) clearTimeout(idleTimer);
            if (request.signal.aborted || abortedEarly) {
              abortedEarly = true;
              return;
            }
            throw readErr;
          }
          if (idleTimer !== null) clearTimeout(idleTimer);

          if (raced === 'aborted' || request.signal.aborted || abortedEarly) {
            abortedEarly = true;
            fetchController.abort();
            void reader.cancel().catch(() => {});
            return;
          }
          if (raced === 'timeout') {
            abortedEarly = true;
            fetchController.abort();
            void reader.cancel().catch(() => {});
            yield {
              type: 'error',
              message:
                'Model stream stalled without response. Click Retry & continue or try another model.',
              code: 'STREAM_TIMEOUT',
            };
            return;
          }

          const { done, value } = raced;
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nlIdx = buffer.indexOf('\n');
          while (nlIdx >= 0) {
            const line = buffer.slice(0, nlIdx).trim();
            buffer = buffer.slice(nlIdx + 1);
            if (line.length > 0) {
              const ev = parseEcoBotNdjsonLine(line);
              if (ev !== null) {
                lastMeaningfulEventAt = Date.now();
                if (ev.type === 'text-delta' || ev.type === 'tool-calls' || ev.type === 'done') {
                  receivedFirstContent = true;
                }
                yield ev;
              }
            }
            nlIdx = buffer.indexOf('\n');
          }
        }
        if (request.signal.aborted || abortedEarly) return;
        const tail = buffer.trim();
        if (tail.length > 0) {
          const ev = parseEcoBotNdjsonLine(tail);
          if (ev !== null) {
            lastMeaningfulEventAt = Date.now();
            if (ev.type === 'text-delta' || ev.type === 'tool-calls' || ev.type === 'done') {
              receivedFirstContent = true;
            }
            yield ev;
          }
        }
      } finally {
        request.signal.removeEventListener('abort', onRequestAbort);
        request.signal.removeEventListener('abort', onStreamAbort);
        if (!abortedEarly) {
          try {
            reader.releaseLock();
          } catch {
            // Ignore if stream already locked/cancelled during teardown
          }
        }
      }
      return;
    }

    request.signal.removeEventListener('abort', onRequestAbort);
    // Plain JSON fallback response
    const payload = (await response.json()) as {
      events?: readonly EcoBotModelStreamEvent[];
      text?: string;
      toolCalls?: EcoBotModelStreamEvent extends infer _ ? unknown : never;
      error?: string;
    };
    if (typeof payload.error === 'string') {
      yield { type: 'error', message: payload.error };
      return;
    }
    if (Array.isArray(payload.events)) {
      for (const ev of payload.events) {
        if (request.signal.aborted) return;
        yield ev;
      }
      return;
    }
    const text = typeof payload.text === 'string' ? payload.text : '';
    if (text.length > 0) yield { type: 'text-delta', delta: text };
    yield { type: 'done', fullText: text };
  }
}
