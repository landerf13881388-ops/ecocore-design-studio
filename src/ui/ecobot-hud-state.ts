import type { EcoBotMessage } from '../engine/agent/types';

export type EcoBotHudMode = 'peeking' | 'composer' | 'expanded';

export interface EcoBotPreviewBannerState {
  readonly visible: boolean;
  readonly text: string;
  readonly isRunning: boolean;
  readonly signature: string;
}

/**
 * Pure state transitions for the Phase 3 Floating Glass EcoBot HUD.
 * Decoupled from React so transitions and unread reply preview rules can be
 * verified deterministically with unit tests.
 */
export function resolveTopBarEcoBotTransition(
  current: EcoBotHudMode,
  hasMessagesOrRunning: boolean,
): EcoBotHudMode {
  if (current === 'expanded') return 'peeking';
  if (current === 'composer') return 'expanded';
  return hasMessagesOrRunning ? 'expanded' : 'composer';
}

export function resolvePeekingClickTransition(
  hasUnreadOrRunning: boolean,
): EcoBotHudMode {
  return hasUnreadOrRunning ? 'expanded' : 'composer';
}

export function resolveDraftChangeHudMode(
  current: EcoBotHudMode,
  nextDraft: string,
): EcoBotHudMode {
  if (current === 'composer' && nextDraft.trim().length > 0) {
    return 'expanded';
  }
  return current;
}

export function getLatestAssistantMessage(
  messages: readonly EcoBotMessage[],
): EcoBotMessage | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg !== undefined && msg.role === 'assistant') {
      return msg;
    }
  }
  return null;
}

export function buildAssistantPreviewSignature(
  latestAssistant: EcoBotMessage | null,
): string {
  if (latestAssistant === null) return '';
  const stateTag = latestAssistant.streaming
    ? 'streaming'
    : latestAssistant.failed
      ? 'failed'
      : latestAssistant.aborted
        ? 'aborted'
        : 'done';
  return `${latestAssistant.id}:${stateTag}:${latestAssistant.text.length}`;
}

export function compactPreviewText(raw: string, maxChars = 140): string {
  const singleLine = raw
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
    .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (singleLine.length <= maxChars) return singleLine;
  return `${singleLine.slice(0, maxChars - 1).trimEnd()}…`;
}

export function computePeekingPreviewBanner(params: {
  readonly hudMode: EcoBotHudMode;
  readonly isRunning: boolean;
  readonly statusText: string;
  readonly messages: readonly EcoBotMessage[];
  readonly activities?: readonly {
    readonly turnId: string;
    readonly label: string;
    readonly status: string;
  }[];
  readonly activeTurnId?: string | null;
  readonly lastSeenSignature: string;
  readonly dismissedSignature: string;
}): EcoBotPreviewBannerState {
  if (params.hudMode !== 'peeking') {
    return { visible: false, text: '', isRunning: false, signature: '' };
  }

  const latestAssistant = getLatestAssistantMessage(params.messages);
  const signature = buildAssistantPreviewSignature(latestAssistant);

  if (params.isRunning) {
    let activeToolLabel = '';
    if (Array.isArray(params.activities)) {
      for (let i = params.activities.length - 1; i >= 0; i -= 1) {
        const act = params.activities[i];
        if (
          act !== undefined &&
          (params.activeTurnId === undefined ||
            params.activeTurnId === null ||
            act.turnId === params.activeTurnId) &&
          (act.status === 'running' || act.status === 'awaiting-approval')
        ) {
          activeToolLabel = act.label;
          break;
        }
      }
    }

    const trimmedStatus = params.statusText.trim();
    const isActivelyWriting =
      trimmedStatus.length === 0 || trimmedStatus.toLowerCase().startsWith('writing reply');
    const liveCopy =
      activeToolLabel.length > 0
        ? compactPreviewText(activeToolLabel)
        : isActivelyWriting && latestAssistant !== null && latestAssistant.text.trim().length > 0
          ? compactPreviewText(latestAssistant.text)
          : compactPreviewText(trimmedStatus || 'EcoBot is working…');
    return {
      visible: true,
      text: liveCopy,
      isRunning: true,
      signature: signature || `running:${liveCopy}`,
    };
  }

  if (latestAssistant === null) {
    return { visible: false, text: '', isRunning: false, signature: '' };
  }

  if (signature === params.lastSeenSignature || signature === params.dismissedSignature) {
    return { visible: false, text: '', isRunning: false, signature };
  }

  const fallbackText = latestAssistant.failed
    ? 'EcoBot ran into an error — open to inspect.'
    : latestAssistant.aborted
      ? 'Turn stopped.'
      : 'EcoBot finished responding.';

  const previewText =
    latestAssistant.text.trim().length > 0
      ? compactPreviewText(latestAssistant.text)
      : fallbackText;

  return {
    visible: true,
    text: previewText,
    isRunning: false,
    signature,
  };
}
