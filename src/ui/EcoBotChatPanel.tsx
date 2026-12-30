import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { isDirectLocalProvider } from '../engine/agent/localLlm';
import type { EcoBotStateStore } from '../engine/agent/stateMachine';
import type {
  EcoBotActivityItem,
  EcoBotMessage,
  EcoBotState,
  EcoBotStateSnapshot,
  EcoBotWorkspaceTab,
} from '../engine/agent/types';
import {
  describeToolGroupStatus,
  resolveDisplaySegments,
} from '../engine/agent/timelineSegments';
import { EcoBotMarkdown } from './EcoBotMarkdown';
import {
  buildAssistantPreviewSignature,
  computePeekingPreviewBanner,
  getLatestAssistantMessage,
  resolveDraftChangeHudMode,
  resolvePeekingClickTransition,
  type EcoBotHudMode,
} from './ecobot-hud-state';
import {
  checkEcoBotServerHealth,
  fetchEcoBotConnectionModels,
  getCachedEcoBotModels,
  getEcoBotConnectionCacheKey,
  getEcoBotProviderPreset,
  readEcoBotConnectionApiKey,
  setActiveEcoBotConnection,
  subscribeEcoBotKeys,
  useEcoBotConnections,
  type EcoBotModelOption,
  type EcoBotProviderConnection,
  type EcoBotServerHealth,
} from './ecobot-settings';
import type { EcoBotChatSessionSummary } from './ecobot-sessions';
import { useEditorI18n } from './i18n-editor';
import { usePanelsI18n } from './i18n-panels';
import {
  computeEcoBotGazeOffset,
  planNextIdleStep,
  resolveWakeFromSleepyTransition,
  type EcoBotIdleScene,
  type IdleBagState,
  type IdleSceneVariant,
} from './ecobot-idle-mood';
import {
  createPongState,
  PONG_BALL_SIZE,
  PONG_LEFT_X,
  PONG_PADDLE_H,
  PONG_PADDLE_W,
  PONG_RIGHT_X,
  stepPong,
} from './ecobot-pong';
import {
  createTetrisState,
  getTetrisRenderCells,
  stepTetris,
  TETRIS_COLS,
  TETRIS_ROWS,
} from './ecobot-tetris';

export interface EcoBotContextInfo {
  readonly activeTab: EcoBotWorkspaceTab;
  readonly selectedNames: readonly string[];
  readonly artboardCount: number;
}

export interface EcoBotChatPanelProps {
  readonly mode: EcoBotHudMode;
  readonly onModeChange: (next: EcoBotHudMode) => void;
  readonly stateStore: EcoBotStateStore;
  readonly contextInfo: EcoBotContextInfo;
  readonly sessions?: readonly EcoBotChatSessionSummary[];
  readonly activeSessionId?: string;
  readonly onOpenSettings: () => void;
  readonly onSendMessage: (prompt: string, includeContext: boolean) => void;
  readonly onEditMessage?: (messageId: string, newPrompt: string, includeContext: boolean) => void;
  readonly onRetryTurn?: (turnId: string, includeContext: boolean) => void;
  readonly onStop: () => void;
  readonly onRevertLastTurn: () => void;
  readonly onNewChat: () => void;
  readonly onSelectSession?: (sessionId: string) => void;
  readonly onDeleteSession?: (sessionId: string) => void;
  readonly onResolveApproval: (approved: boolean) => void;
  readonly onComposerFocusChange?: (focused: boolean) => void;
}

const STARTER_PROMPTS: readonly { readonly title: string; readonly prompt: string }[] = [
  {
    title: 'Build a Smart Home screen with Auto Layout',
    prompt:
      'Create a clean HomeHub screen with a header, temperature status card, and control button organized with Auto Layout.',
  },
  {
    title: 'Create a smooth animation in EcoMotion',
    prompt:
      'Create a click animation clip in EcoMotion for the active artboard and apply a smooth entrance effect to the main card.',
  },
  {
    title: 'Wire an interactive Toggle in EcoFlow',
    prompt:
      'Inspect the active artboard and wire a clean Toggle interaction using a State Switch node in EcoFlow.',
  },
];

export type EcoBotVisorPose = 'rest' | 'design' | 'ecomotion' | 'ecoflow' | 'code';

function isVisorActiveMood(mood: EcoBotState): boolean {
  return (
    mood === 'thinking' ||
    mood === 'downloading' ||
    mood === 'inspecting' ||
    mood === 'working'
  );
}

function mapActivityCategoryToPose(
  category: EcoBotActivityItem['category'],
): EcoBotVisorPose | null {
  if (category === 'design') return 'design';
  if (category === 'motion') return 'ecomotion';
  if (category === 'ecoflow') return 'ecoflow';
  if (category === 'code') return 'code';
  return null;
}

/**
 * Resolves the visor's specialized work pose strictly from what EcoBot is
 * actually doing right now (active/latest tool category in the current turn).
 * When EcoBot is idle — regardless of which workspace tab the user opens —
 * it returns `'rest'`.
 */
export function resolveEcoBotVisorPose(
  snapshot: Pick<EcoBotStateSnapshot, 'state' | 'activeTurnId' | 'activities' | 'statusText'>,
): EcoBotVisorPose {
  if (!isVisorActiveMood(snapshot.state)) {
    return 'rest';
  }

  const turnItems = snapshot.activeTurnId
    ? snapshot.activities.filter((item) => item.turnId === snapshot.activeTurnId)
    : snapshot.activities;

  for (let i = turnItems.length - 1; i >= 0; i -= 1) {
    const item = turnItems[i];
    if (item && item.status === 'running') {
      const mapped = mapActivityCategoryToPose(item.category);
      if (mapped) return mapped;
    }
  }
  for (let i = turnItems.length - 1; i >= 0; i -= 1) {
    const item = turnItems[i];
    if (item) {
      const mapped = mapActivityCategoryToPose(item.category);
      if (mapped) return mapped;
    }
  }

  const text = snapshot.statusText.toLowerCase();
  if (text.includes('ecocode') || text.includes('code') || text.includes('کد')) return 'code';
  if (text.includes('ecoflow') || text.includes('flow') || text.includes('جریان')) return 'ecoflow';
  if (text.includes('ecomotion') || text.includes('motion') || text.includes('anim') || text.includes('انیمیشن')) {
    return 'ecomotion';
  }
  if (text.includes('design') || text.includes('layer') || text.includes('طرح') || text.includes('دیزاین')) {
    return 'design';
  }

  return 'rest';
}

function MiniEcoBotVisor({
  mood,
  pose = 'rest',
}: {
  readonly mood: EcoBotState;
  readonly pose?: EcoBotVisorPose;
}) {
  const active = isVisorActiveMood(mood);
  const modeClass = pose !== 'rest' ? ` is-mode-${pose}` : '';
  const workClass = active ? ' is-active-work' : '';

  return (
    <span
      className={`ecobot-mini-visor is-${mood}${modeClass}${workClass}`}
      data-pose={pose}
      aria-hidden="true"
    >
      <span className="ecobot-mini-oled-frame">
        <svg width="30" height="18" viewBox="0 0 28 16" fill="none">
          <rect x="0" y="0" width="28" height="16" rx="4.5" className="ecobot-oled-glass-sheen" />
          {active ? (
            <rect x="2" y="1" width="24" height="1.5" rx="0.75" className="ecobot-oled-scanbar" />
          ) : null}
          {mood === 'done' ? (
            <>
              <path
                d="M7 9.8C8 7.2 10.6 7.2 11.6 9.8"
                className="ecobot-mini-eye-stroke"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <path
                d="M16.4 9.8C17.4 7.2 20 7.2 21 9.8"
                className="ecobot-mini-eye-stroke"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </>
          ) : mood === 'error' ? (
            <>
              <rect x="7.4" y="4.9" width="3.4" height="6" rx="1.5" className="ecobot-mini-eye-fill" />
              <rect x="17.2" y="6.8" width="3.4" height="3.4" rx="1.4" className="ecobot-mini-eye-fill" />
            </>
          ) : mood === 'downloading' ? (
            <g className="ecobot-mini-scene is-downloading">
              <path
                d="M14 3.4V9.6M11 7.1L14 10.1L17 7.1"
                className="ecobot-mini-eye-stroke ecobot-download-arrow"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <rect x="7.5" y="11.9" width="13" height="1.8" rx="0.9" className="ecobot-mini-detail-fill" />
              <rect x="7.5" y="11.9" width="6.5" height="1.8" rx="0.9" className="ecobot-mini-eye-fill ecobot-download-bar" />
            </g>
          ) : pose === 'ecomotion' ? (
            <g className="ecobot-mini-scene is-ecomotion">
              <path
                d="M5.5 12.4C10 10.7 18 10.7 22.5 12.4"
                className="ecobot-mini-detail-stroke"
                strokeWidth="1.1"
                strokeLinecap="round"
              />
              <polygon points="14,9.8 16.2,11.9 14,14 11.8,11.9" className="ecobot-mini-motion-kf" />
              <g className="ecobot-mini-eyes">
                <rect x="7.2" y="3.8" width="3.6" height="5.2" rx="1.6" className="ecobot-mini-eye-fill" />
                <rect x="17.2" y="3.8" width="3.6" height="5.2" rx="1.6" className="ecobot-mini-eye-fill" />
              </g>
            </g>
          ) : pose === 'ecoflow' ? (
            <g className="ecobot-mini-scene is-ecoflow">
              <line x1="10.4" y1="8" x2="17.6" y2="8" className="ecobot-mini-detail-stroke" strokeWidth="1.2" />
              <circle cx="8.6" cy="8" r="2.8" className="ecobot-mini-eye-fill" />
              <circle cx="19.4" cy="8" r="2.8" className="ecobot-mini-eye-fill" />
              <circle cx="14" cy="8" r="1.35" className="ecobot-mini-flow-packet" />
            </g>
          ) : pose === 'code' ? (
            <g className="ecobot-mini-scene is-code">
              <path
                d="M6.8 5L10.8 8L6.8 11"
                className="ecobot-mini-eye-stroke"
                strokeWidth="1.85"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <rect x="14.6" y="9.5" width="6.4" height="2" rx="0.9" className="ecobot-mini-eye-fill ecobot-code-cursor" />
              <rect x="14.6" y="5.1" width="5" height="1.35" rx="0.65" className="ecobot-mini-detail-fill" />
            </g>
          ) : pose === 'design' ? (
            <g className="ecobot-mini-scene is-design">
              <path
                d="M3.2 5.2V3H5.4M22.6 3H24.8V5.2M3.2 10.8V13H5.4M24.8 10.8V13H22.6"
                className="ecobot-mini-detail-stroke"
                strokeWidth="1.15"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <g className="ecobot-mini-eyes">
                <rect x="7.4" y="5" width="3.4" height="6" rx="1.4" className="ecobot-mini-eye-fill" />
                <rect x="17.2" y="5" width="3.4" height="6" rx="1.4" className="ecobot-mini-eye-fill" />
              </g>
            </g>
          ) : mood === 'thinking' ? (
            <>
              <rect x="8" y="4.2" width="3.2" height="5" rx="1.5" className="ecobot-mini-eye-fill" />
              <rect x="16.8" y="4.2" width="3.2" height="5" rx="1.5" className="ecobot-mini-eye-fill" />
            </>
          ) : mood === 'inspecting' || mood === 'working' ? (
            <>
              <rect x="6.8" y="6.4" width="4.6" height="3.2" rx="1.3" className="ecobot-mini-eye-fill" />
              <rect x="16.6" y="6.4" width="4.6" height="3.2" rx="1.3" className="ecobot-mini-eye-fill" />
            </>
          ) : (
            <g className="ecobot-mini-eyes is-idle">
              <rect x="7.6" y="5" width="3.4" height="6" rx="1.5" className="ecobot-mini-eye-fill" />
              <rect x="17" y="5" width="3.4" height="6" rx="1.5" className="ecobot-mini-eye-fill" />
            </g>
          )}
        </svg>
      </span>
    </span>
  );
}

const TETRIS_CELL = 2.52;
const TETRIS_PITCH = 2.8;
const TETRIS_WELL_W = TETRIS_COLS * TETRIS_PITCH - (TETRIS_PITCH - TETRIS_CELL);
const TETRIS_WELL_H = TETRIS_ROWS * TETRIS_PITCH - (TETRIS_PITCH - TETRIS_CELL);
const TETRIS_ORIGIN_X = (60 - TETRIS_WELL_W) / 2;
const TETRIS_ORIGIN_Y = (24 - TETRIS_WELL_H) / 2;

function LivePongScene({ speed }: { readonly speed: number }) {
  const leftPaddleRef = useRef<SVGRectElement | null>(null);
  const rightPaddleRef = useRef<SVGRectElement | null>(null);
  const ballRef = useRef<SVGRectElement | null>(null);
  const leftFlashRef = useRef<SVGLineElement | null>(null);
  const rightFlashRef = useRef<SVGLineElement | null>(null);

  useEffect(() => {
    const state = createPongState();
    const speedFactor = 1 / Math.max(0.75, Math.min(1.4, speed));
    let rafId: number | null = null;
    let lastTs = performance.now();

    const applyDom = () => {
      leftPaddleRef.current?.setAttribute(
        'transform',
        `translate(${PONG_LEFT_X} ${(state.leftY - PONG_PADDLE_H / 2).toFixed(2)})`,
      );
      rightPaddleRef.current?.setAttribute(
        'transform',
        `translate(${PONG_RIGHT_X} ${(state.rightY - PONG_PADDLE_H / 2).toFixed(2)})`,
      );
      ballRef.current?.setAttribute(
        'transform',
        `translate(${(state.ballX - PONG_BALL_SIZE / 2).toFixed(2)} ${(state.ballY - PONG_BALL_SIZE / 2).toFixed(2)})`,
      );
      if (ballRef.current !== null) {
        ballRef.current.setAttribute('opacity', state.pauseTimer > 0 ? '0.2' : '1');
      }
      leftFlashRef.current?.setAttribute(
        'opacity',
        state.pauseTimer > 0 && state.lastScorer === 'left' ? '0.85' : '0',
      );
      rightFlashRef.current?.setAttribute(
        'opacity',
        state.pauseTimer > 0 && state.lastScorer === 'right' ? '0.85' : '0',
      );
    };

    applyDom();

    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;

    const tick = (now: number) => {
      if (document.visibilityState === 'visible') {
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000)) * speedFactor;
        stepPong(state, dt);
        applyDom();
      }
      lastTs = now;
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [speed]);

  return (
    <g className="ecobot-idle-pong">
      <line x1="30" y1="3" x2="30" y2="21" className="ecobot-idle-net" strokeWidth="1" strokeDasharray="2 2.4" />
      <line ref={leftFlashRef} x1="6" y1="3.5" x2="6" y2="20.5" className="ecobot-idle-pong-flash" strokeWidth="1.2" opacity="0" />
      <line ref={rightFlashRef} x1="54" y1="3.5" x2="54" y2="20.5" className="ecobot-idle-pong-flash" strokeWidth="1.2" opacity="0" />
      <rect
        ref={leftPaddleRef}
        x="0"
        y="0"
        width={PONG_PADDLE_W}
        height={PONG_PADDLE_H}
        rx="1.1"
        className="ecobot-idle-paddle"
      />
      <rect
        ref={rightPaddleRef}
        x="0"
        y="0"
        width={PONG_PADDLE_W}
        height={PONG_PADDLE_H}
        rx="1.1"
        className="ecobot-idle-paddle"
      />
      <rect
        ref={ballRef}
        x="0"
        y="0"
        width={PONG_BALL_SIZE}
        height={PONG_BALL_SIZE}
        rx="1.05"
        className="ecobot-idle-ball"
      />
    </g>
  );
}

function LiveTetrisScene({ speed }: { readonly speed: number }) {
  const [game, setGame] = useState(() => createTetrisState(Math.random, true));

  useEffect(() => {
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;

    const tickMs = Math.max(190, Math.min(400, Math.round(275 * speed)));
    const id = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      setGame((prev) => stepTetris(prev));
    }, tickMs);

    return () => window.clearInterval(id);
  }, [speed]);

  const { settled, active } = getTetrisRenderCells(game);
  const clearingSet = new Set(game.clearingRows);

  return (
    <g className="ecobot-idle-tetris">
      {/* Subtle game well rails */}
      <path
        d={`M${TETRIS_ORIGIN_X - 1.3} ${TETRIS_ORIGIN_Y - 0.3}V${TETRIS_ORIGIN_Y + TETRIS_WELL_H + 0.7}H${TETRIS_ORIGIN_X + TETRIS_WELL_W + 1.3}V${TETRIS_ORIGIN_Y - 0.3}`}
        className="ecobot-idle-tetris-well"
        strokeWidth="0.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {settled.map((cell) => {
        const isClearing = clearingSet.has(cell.y);
        return (
          <rect
            key={`s-${cell.x}-${cell.y}`}
            x={(TETRIS_ORIGIN_X + cell.x * TETRIS_PITCH).toFixed(2)}
            y={(TETRIS_ORIGIN_Y + cell.y * TETRIS_PITCH).toFixed(2)}
            width={TETRIS_CELL}
            height={TETRIS_CELL}
            rx="0.55"
            fill={isClearing ? '#f8fafc' : cell.color}
            opacity={game.resetTicks > 0 ? 0.35 : isClearing ? 1 : 0.78}
          />
        );
      })}
      {active.map((cell) => (
        <rect
          key={`a-${cell.x}-${cell.y}`}
          x={(TETRIS_ORIGIN_X + cell.x * TETRIS_PITCH).toFixed(2)}
          y={(TETRIS_ORIGIN_Y + cell.y * TETRIS_PITCH).toFixed(2)}
          width={TETRIS_CELL}
          height={TETRIS_CELL}
          rx="0.55"
          fill={cell.color}
        />
      ))}
    </g>
  );
}

function PeekingEcoBotEyes({
  mood,
  pose,
  idleScene = 'calm',
  sceneVariant = { speed: 1, dir: 1 },
  activeTab = 'design',
}: {
  readonly mood: EcoBotState;
  readonly pose: EcoBotVisorPose;
  readonly idleScene?: EcoBotIdleScene;
  readonly sceneVariant?: IdleSceneVariant;
  readonly activeTab?: EcoBotWorkspaceTab;
}) {
  const active = isVisorActiveMood(mood);
  const showIdleScene =
    !active && mood === 'idle' && pose === 'rest' && idleScene !== 'calm';
  const sceneAttr = showIdleScene ? idleScene : 'calm';

  return (
    <span
      className={`ecobot-oled-screen is-${mood} is-mode-${pose}${active ? ' is-active-work' : ''}${
        showIdleScene ? ` is-idle-scene is-scene-${idleScene}` : ''
      }`}
      data-pose={pose}
      data-idle-scene={sceneAttr}
      aria-hidden="true"
    >
      <svg
        className={`ecobot-peeking-svg is-${mood} is-mode-${pose}${active ? ' is-active-work' : ''}`}
        width="68"
        height="28"
        viewBox="0 0 60 24"
        fill="none"
        aria-hidden="true"
      >
        <rect x="0" y="0" width="60" height="24" rx="10" className="ecobot-oled-glass-sheen" />
        {active ? (
          <rect x="3" y="1.5" width="54" height="2" rx="1" className="ecobot-oled-scanbar" />
        ) : null}

        {mood === 'done' ? (
          <g className="ecobot-peeking-eyes-group is-done">
            <path
              d="M14 14.8C16 9.4 22 9.4 24 14.8"
              className="ecobot-peeking-eye-stroke"
              strokeWidth="2.8"
              strokeLinecap="round"
            />
            <path
              d="M36 14.8C38 9.4 44 9.4 46 14.8"
              className="ecobot-peeking-eye-stroke"
              strokeWidth="2.8"
              strokeLinecap="round"
            />
          </g>
        ) : mood === 'error' ? (
          <g className="ecobot-peeking-eyes-group is-error">
            <rect x="15" y="6.2" width="6.4" height="10.8" rx="3" className="ecobot-peeking-eye-fill" />
            <rect x="38.6" y="9.8" width="6.4" height="5.6" rx="2.6" className="ecobot-peeking-eye-fill" />
          </g>
        ) : mood === 'downloading' ? (
          <g className="ecobot-peeking-scene is-downloading">
            <path
              d="M30 4.8V14.4M24.8 10.2L30 15.2L35.2 10.2"
              className="ecobot-peeking-eye-stroke ecobot-download-arrow"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <rect x="16" y="17.8" width="28" height="2.4" rx="1.2" className="ecobot-download-track" />
            <rect x="16" y="17.8" width="14" height="2.4" rx="1.2" className="ecobot-peeking-eye-fill ecobot-download-bar" />
          </g>
        ) : pose === 'design' ? (
          <g className="ecobot-peeking-scene is-design">
            {/* Selection bounding-box corners framing the full OLED monitor */}
            <path
              d="M7.5 8V4.2H11.5M48.5 4.2H52.5V8M7.5 16V19.8H11.5M52.5 16V19.8H48.5"
              className="ecobot-oled-frame-ticks"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="30" cy="12" r="1.4" className="ecobot-oled-center-dot" />
            <g className="ecobot-peeking-eyes-group is-scanning">
              <rect x="15.2" y="6.6" width="6.6" height="10.8" rx="2.9" className="ecobot-peeking-eye-fill" />
              <rect x="38.2" y="6.6" width="6.6" height="10.8" rx="2.9" className="ecobot-peeking-eye-fill" />
              <rect x="16.8" y="8.2" width="2" height="2.3" rx="0.9" className="ecobot-oled-eye-spec" />
              <rect x="39.8" y="8.2" width="2" height="2.3" rx="0.9" className="ecobot-oled-eye-spec" />
            </g>
          </g>
        ) : pose === 'ecomotion' ? (
          <g className="ecobot-peeking-scene is-ecomotion">
            {/* Easing timeline track with diamond keyframes */}
            <path
              d="M8.5 19.2C18.5 16.2 41.5 16.2 51.5 19.2"
              className="ecobot-oled-track-stroke"
              strokeWidth="1.35"
              strokeLinecap="round"
            />
            <polygon points="17.5,15.3 20.1,17.9 17.5,20.5 14.9,17.9" className="ecobot-oled-kf-static" />
            <polygon points="42.5,15.3 45.1,17.9 42.5,20.5 39.9,17.9" className="ecobot-oled-kf-static" />
            <polygon points="30,13.9 33.2,17.1 30,20.3 26.8,17.1" className="ecobot-oled-playhead" />
            <g className="ecobot-peeking-eyes-group is-motion-work">
              <rect x="15.4" y="4.8" width="7" height="8.4" rx="3.2" className="ecobot-peeking-eye-fill" />
              <rect x="37.6" y="4.8" width="7" height="8.4" rx="3.2" className="ecobot-peeking-eye-fill" />
            </g>
          </g>
        ) : pose === 'ecoflow' ? (
          <g className="ecobot-peeking-scene is-ecoflow">
            {/* Connected node ports + live moving signal packet */}
            <path
              d="M21.8 12C26 8.8 34 15.2 38.2 12"
              className="ecobot-oled-bridge-stroke"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
            <circle cx="17.4" cy="12" r="5.2" className="ecobot-oled-node-ring" strokeWidth="1.35" />
            <circle cx="42.6" cy="12" r="5.2" className="ecobot-oled-node-ring" strokeWidth="1.35" />
            <circle cx="17.4" cy="12" r="3" className="ecobot-peeking-eye-fill ecobot-oled-node-core is-left" />
            <circle cx="42.6" cy="12" r="3" className="ecobot-peeking-eye-fill ecobot-oled-node-core is-right" />
            <circle cx="30" cy="12" r="2.2" className="ecobot-oled-packet" />
          </g>
        ) : pose === 'code' ? (
          <g className="ecobot-peeking-scene is-code">
            {/* Digital terminal screen: > prompt, streaming micro-code lines, cursor _ */}
            <path
              d="M12.5 7L19.8 12L12.5 17"
              className="ecobot-peeking-eye-stroke ecobot-oled-chevron"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <rect x="25.5" y="7" width="14" height="2.3" rx="1.1" className="ecobot-oled-code-line is-l1" />
            <rect x="25.5" y="11" width="19" height="2.3" rx="1.1" className="ecobot-oled-code-line is-l2" />
            <rect x="25.5" y="15.3" width="12.5" height="2.7" rx="1.2" className="ecobot-peeking-eye-fill ecobot-code-cursor" />
          </g>
        ) : mood === 'thinking' ? (
          <g className="ecobot-peeking-eyes-group is-thinking">
            <rect x="15.6" y="5.6" width="6.2" height="9.8" rx="3" className="ecobot-peeking-eye-fill" />
            <rect x="38.2" y="5.6" width="6.2" height="9.8" rx="3" className="ecobot-peeking-eye-fill" />
          </g>
        ) : mood === 'inspecting' || mood === 'working' ? (
          <g className="ecobot-peeking-eyes-group is-scanning">
            <rect x="14" y="8.4" width="9.2" height="5.8" rx="2.7" className="ecobot-peeking-eye-fill" />
            <rect x="36.8" y="8.4" width="9.2" height="5.8" rx="2.7" className="ecobot-peeking-eye-fill" />
          </g>
        ) : showIdleScene && idleScene === 'pong' ? (
          <LivePongScene speed={sceneVariant.speed} />
        ) : showIdleScene && idleScene === 'tetris' ? (
          <LiveTetrisScene speed={sceneVariant.speed} />
        ) : showIdleScene && idleScene === 'doodle' ? (
          activeTab === 'ecomotion' ? (
            <g className="ecobot-idle-doodle is-ecomotion">
              <path
                d="M10 17.5C18 9 42 9 50 17.5"
                className="ecobot-idle-track"
                strokeWidth="1.3"
                strokeLinecap="round"
              />
              <polygon points="15,12.5 17.4,14.9 15,17.3 12.6,14.9" className="ecobot-idle-doodle-dot" />
              <polygon points="45,12.5 47.4,14.9 45,17.3 42.6,14.9" className="ecobot-idle-doodle-dot" />
              <circle cx="30" cy="11.2" r="2.7" className="ecobot-idle-doodle-spark" />
            </g>
          ) : activeTab === 'ecoflow' ? (
            <g className="ecobot-idle-doodle is-ecoflow">
              <path
                d="M17.5 12C24 6.8 36 17.2 42.5 12"
                className="ecobot-idle-flow-line"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
              <circle cx="15.5" cy="12" r="3.4" className="ecobot-idle-doodle-dot" />
              <circle cx="44.5" cy="12" r="3.4" className="ecobot-idle-doodle-dot" />
              <circle cx="30" cy="12" r="2.1" className="ecobot-idle-doodle-packet" />
            </g>
          ) : activeTab === 'code' ? (
            <g className="ecobot-idle-doodle is-code">
              <path
                d="M12.5 7.2L19 12L12.5 16.8"
                className="ecobot-idle-code-chevron"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <rect x="23.5" y="7.5" width="15" height="2.2" rx="1.1" className="ecobot-idle-code-l1" />
              <rect x="23.5" y="11.4" width="21" height="2.2" rx="1.1" className="ecobot-idle-code-l2" />
              <rect x="23.5" y="15.4" width="9" height="2.4" rx="1.1" className="ecobot-idle-code-cursor" />
            </g>
          ) : (
            <g className="ecobot-idle-doodle is-design">
              <rect x="19" y="5.8" width="22" height="12.4" rx="2.6" className="ecobot-idle-wire-box" strokeWidth="1.35" />
              <rect x="23" y="9" width="8.5" height="6" rx="1.2" className="ecobot-idle-wire-fill" />
              <rect x="33.5" y="9" width="4" height="2.3" rx="0.8" className="ecobot-idle-wire-fill is-dim" />
              <rect x="33.5" y="12.6" width="4" height="2.3" rx="0.8" className="ecobot-idle-wire-fill is-dim" />
              <circle cx="19" cy="5.8" r="1.45" className="ecobot-idle-doodle-spark" />
              <circle cx="41" cy="18.2" r="1.45" className="ecobot-idle-doodle-spark" />
            </g>
          )
        ) : showIdleScene && idleScene === 'music' ? (
          <g className="ecobot-idle-music">
            {/* Floating musical notes drifting gently from the headphones */}
            <g className="ecobot-music-note is-n1">
              <path d="M9.6 8.2V4.1L12.1 3.4V7.3" stroke="#67e8f9" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="8.6" cy="8.3" r="1.15" fill="#67e8f9" />
            </g>
            <g className="ecobot-music-note is-n2">
              <path d="M50.2 7.8V3.8L52.6 3.1V6.8" stroke="#c4b5fd" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="49.2" cy="7.9" r="1.15" fill="#c4b5fd" />
            </g>
            {/* Head-bobbing group: headphones + happy vibing eyes */}
            <g className="ecobot-music-head">
              {/* Curved headband */}
              <path
                d="M15.8 11.4C16.2 3.2 43.8 3.2 44.2 11.4"
                className="ecobot-music-band"
                strokeWidth="2.1"
                strokeLinecap="round"
              />
              {/* Left earcup */}
              <rect x="11.6" y="8.8" width="4.6" height="8.8" rx="2.2" className="ecobot-music-cup" />
              <rect x="12.5" y="11" width="1.8" height="4.4" rx="0.9" className="ecobot-music-cup-ring is-left" />
              {/* Right earcup */}
              <rect x="43.8" y="8.8" width="4.6" height="8.8" rx="2.2" className="ecobot-music-cup" />
              <rect x="45.7" y="11" width="1.8" height="4.4" rx="0.9" className="ecobot-music-cup-ring is-right" />
              {/* Happy vibing closed eyes */}
              <path
                d="M19.8 14.2C21.4 10.6 25.4 10.6 27 14.2"
                className="ecobot-peeking-eye-stroke"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <path
                d="M33 14.2C34.6 10.6 38.6 10.6 40.2 14.2"
                className="ecobot-peeking-eye-stroke"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
            </g>
          </g>
        ) : showIdleScene && idleScene === 'bounce' ? (
          <g className="ecobot-idle-bounce">
            <g className="ecobot-idle-dvd-x">
              <g className="ecobot-idle-dvd-y">
                <polygon points="30,8.2 33.8,12 30,15.8 26.2,12" className="ecobot-idle-dvd-gem" />
              </g>
            </g>
          </g>
        ) : showIdleScene && idleScene === 'loader' ? (
          <g className="ecobot-idle-loader">
            <rect x="13" y="9.2" width="34" height="5.6" rx="2.8" className="ecobot-idle-bar-track" strokeWidth="1.2" />
            <rect x="15" y="10.8" width="30" height="2.4" rx="1.2" className="ecobot-idle-bar-fill" />
          </g>
        ) : showIdleScene && idleScene === 'bored' ? (
          <g className="ecobot-peeking-eyes-group is-bored">
            <rect x="14.6" y="10.2" width="8" height="4.8" rx="2.2" className="ecobot-peeking-eye-fill" />
            <rect x="37.4" y="10.2" width="8" height="4.8" rx="2.2" className="ecobot-peeking-eye-fill" />
          </g>
        ) : showIdleScene && idleScene === 'drowsy' ? (
          <g className="ecobot-peeking-eyes-group is-drowsy">
            <rect x="15" y="7.8" width="7" height="9.2" rx="3" className="ecobot-peeking-eye-fill" />
            <rect x="38" y="7.8" width="7" height="9.2" rx="3" className="ecobot-peeking-eye-fill" />
          </g>
        ) : showIdleScene && idleScene === 'sleep' ? (
          <g className="ecobot-idle-sleep">
            <path
              d="M14.2 13.6C16.2 16.6 21.8 16.6 23.8 13.6"
              className="ecobot-peeking-eye-stroke ecobot-sleep-arc"
              strokeWidth="2.4"
              strokeLinecap="round"
            />
            <path
              d="M36.2 13.6C38.2 16.6 43.8 16.6 45.8 13.6"
              className="ecobot-peeking-eye-stroke ecobot-sleep-arc"
              strokeWidth="2.4"
              strokeLinecap="round"
            />
            <path d="M44.5 7.4H48L44.5 10.6H48" className="ecobot-sleep-z is-z1" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M49.5 4.2H52.2L49.5 6.8H52.2" className="ecobot-sleep-z is-z2" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
          </g>
        ) : showIdleScene && idleScene === 'pout' ? (
          <g className="ecobot-peeking-eyes-group is-pout">
            <g transform="rotate(14 18.5 12.2)">
              <rect x="15" y="8.6" width="7" height="7.4" rx="2.8" className="ecobot-peeking-eye-fill" />
            </g>
            <g transform="rotate(-14 41.5 12.2)">
              <rect x="38" y="8.6" width="7" height="7.4" rx="2.8" className="ecobot-peeking-eye-fill" />
            </g>
            <path
              d="M27.2 17.6C28.8 16.2 31.2 16.2 32.8 17.6"
              className="ecobot-pout-mouth"
              strokeWidth="1.35"
              strokeLinecap="round"
            />
          </g>
        ) : showIdleScene && idleScene === 'wink' ? (
          <g className="ecobot-peeking-eyes-group is-wink">
            <rect x="15.2" y="6.8" width="6.6" height="10.4" rx="3.1" className="ecobot-peeking-eye-fill" />
            <path
              d="M37.4 13.6C39.2 9.2 43.8 9.2 45.6 13.6"
              className="ecobot-peeking-eye-stroke"
              strokeWidth="2.7"
              strokeLinecap="round"
            />
          </g>
        ) : showIdleScene && idleScene === 'spark' ? (
          <g className="ecobot-peeking-eyes-group is-spark">
            <path
              d="M14.8 14C16.6 9.6 21.4 9.6 23.2 14"
              className="ecobot-peeking-eye-stroke"
              strokeWidth="2.6"
              strokeLinecap="round"
            />
            <path
              d="M36.8 14C38.6 9.6 43.4 9.6 45.2 14"
              className="ecobot-peeking-eye-stroke"
              strokeWidth="2.6"
              strokeLinecap="round"
            />
            <path
              d="M49 4.4L49.7 6.3L51.6 7L49.7 7.7L49 9.6L48.3 7.7L46.4 7L48.3 6.3Z"
              className="ecobot-idle-spark-star"
            />
          </g>
        ) : (
          <g className="ecobot-peeking-gaze">
            <g className={`ecobot-peeking-eyes-group ${idleScene === 'peek' ? 'is-curious-peek' : 'is-idle'}`}>
              <rect x="15.2" y="6.6" width="6.6" height="10.8" rx="3.1" className="ecobot-peeking-eye-fill" />
              <rect x="38.2" y="6.6" width="6.6" height="10.8" rx="3.1" className="ecobot-peeking-eye-fill" />
            </g>
          </g>
        )}
      </svg>
    </span>
  );
}

function ActivityStatusGlyph({ status }: { readonly status: EcoBotActivityItem['status'] }) {
  if (status === 'running') {
    return (
      <svg className="ecobot-spin" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="5.6" stroke="currentColor" strokeOpacity="0.24" strokeWidth="1.8" />
        <path d="M13.6 8a5.6 5.6 0 0 0-5.6-5.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  if (status === 'success') {
    return (
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M3.5 8.4L6.6 11.4L12.6 4.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (status === 'awaiting-approval') {
    return (
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="5.6" stroke="currentColor" strokeWidth="1.5" />
        <path d="M8 5.2V8.6M8 10.8V11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4.8 4.8L11.2 11.2M11.2 4.8L4.8 11.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function formatDurationMs(startedAt: number, finishedAt?: number): string {
  if (finishedAt === undefined) return '';
  const delta = Math.max(0, finishedAt - startedAt);
  if (delta < 1000) return `${delta}ms`;
  return `${(delta / 1000).toFixed(1)}s`;
}

function formatTotalDurationMs(durationMs: number | null): string {
  if (durationMs === null) return '';
  if (durationMs < 1000) return `${durationMs}ms`;
  return `${(durationMs / 1000).toFixed(1)}s`;
}

function EcoBotLiveStatusBadge({
  label,
  stepCount,
  expanded,
  onToggle,
}: {
  readonly label: string;
  readonly stepCount?: number;
  readonly expanded?: boolean;
  readonly onToggle?: () => void;
}) {
  const inner = (
    <>
      <span className="ecobot-live-orb" aria-hidden="true" />
      <span className="ecobot-live-label" dir="auto">
        {label}
      </span>
      {stepCount !== undefined && stepCount > 0 ? (
        <span className="ecobot-live-count">
          {stepCount} {stepCount === 1 ? 'step' : 'steps'}
        </span>
      ) : null}
      {onToggle !== undefined ? (
        <svg
          className={`ecobot-disclosure-chevron${expanded ? ' is-open' : ''}`}
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M6 4.2L10.2 8L6 11.8"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
    </>
  );

  if (onToggle !== undefined) {
    return (
      <button
        type="button"
        className="ecobot-live-status is-interactive"
        aria-expanded={expanded}
        data-testid="ecobot-live-status"
        onClick={onToggle}
      >
        {inner}
      </button>
    );
  }

  return (
    <div className="ecobot-live-status" role="status" aria-live="polite" data-testid="ecobot-live-status">
      {inner}
    </div>
  );
}

function formatThinkingDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 200) return '';
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  const secs = ms / 1_000;
  return `${secs >= 10 ? Math.round(secs) : secs.toFixed(1)}s`;
}

function EcoBotThinkingBlock({
  thinkingText,
  durationMs,
  isThinkingNow,
}: {
  readonly thinkingText: string;
  readonly durationMs?: number | undefined;
  readonly isThinkingNow: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const durationLabel = formatThinkingDuration(durationMs);

  useEffect(() => {
    if (!expanded || !isThinkingNow) return;
    const el = bodyRef.current;
    if (el !== null) {
      el.scrollTop = el.scrollHeight;
    }
  }, [expanded, isThinkingNow, thinkingText]);

  const titleLabel = isThinkingNow
    ? 'Thinking…'
    : durationLabel.length > 0
      ? `Thought for ${durationLabel}`
      : 'Thought process';

  return (
    <div
      className={`ecobot-thinking-block${isThinkingNow ? ' is-active' : ''}${
        expanded ? ' is-open' : ''
      }`}
      data-testid="ecobot-thinking-block"
    >
      <button
        type="button"
        className="ecobot-thinking-toggle"
        aria-expanded={expanded}
        data-testid="ecobot-thinking-toggle"
        onClick={() => setExpanded((prev) => !prev)}
      >
        <span className="ecobot-thinking-left">
          {isThinkingNow ? (
            <span className="ecobot-live-orb" aria-hidden="true" />
          ) : (
            <svg
              className="ecobot-thinking-spark"
              width="13"
              height="13"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M8 2.2C5.2 2.2 3.1 4.1 3.1 6.7c0 1.4.6 2.5 1.5 3.3.5.5.8 1 .9 1.6h5c.1-.6.4-1.1.9-1.6.9-.8 1.5-1.9 1.5-3.3 0-2.6-2.1-4.5-4.9-4.5Z"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinejoin="round"
              />
              <path d="M6 13.6h4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
            </svg>
          )}
          <span className="ecobot-thinking-label">{titleLabel}</span>
        </span>
        <span className="ecobot-thinking-right">
          <span className="ecobot-thinking-action">
            {expanded ? 'Hide thinking' : 'Show thinking'}
          </span>
          <svg
            className={`ecobot-disclosure-chevron${expanded ? ' is-open' : ''}`}
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M6 4.2L10.2 8L6 11.8"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </button>

      {expanded ? (
        <div
          ref={bodyRef}
          className="ecobot-thinking-body"
          dir="auto"
          data-testid="ecobot-thinking-body"
        >
          {thinkingText.trim().length > 0 ? thinkingText : 'Reasoning…'}
        </div>
      ) : null}
    </div>
  );
}

function EcoBotToolGroupBlock({
  activities,
  isTailOfStreamingTurn,
  liveStatusText,
}: {
  readonly activities: readonly EcoBotActivityItem[];
  readonly isTailOfStreamingTurn: boolean;
  readonly liveStatusText?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const presentation = useMemo(
    () =>
      describeToolGroupStatus(activities, {
        isTailOfStreamingTurn,
        liveStatusText,
      }),
    [activities, isTailOfStreamingTurn, liveStatusText],
  );
  const durationLabel = formatTotalDurationMs(presentation.durationMs);

  return (
    <div
      className={`ecobot-tool-group is-${presentation.tone}${presentation.isActive ? ' is-active' : ''}`}
      data-testid="ecobot-tool-group"
    >
      {presentation.isActive ? (
        <EcoBotLiveStatusBadge
          label={presentation.label}
          stepCount={presentation.stepCount}
          expanded={expanded}
          onToggle={() => setExpanded((prev) => !prev)}
        />
      ) : (
        <button
          type="button"
          className={`ecobot-tool-disclosure is-${presentation.tone}`}
          aria-expanded={expanded}
          data-testid="ecobot-tool-disclosure"
          onClick={() => setExpanded((prev) => !prev)}
        >
          <span className="ecobot-tool-disclosure-icon" aria-hidden="true">
            {presentation.tone === 'success' ? (
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                <path
                  d="M3.5 8.4L6.6 11.4L12.6 4.8"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            ) : presentation.tone === 'warning' ? (
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                <path
                  d="M8 2.8L13.6 12.6H2.4L8 2.8Z"
                  stroke="currentColor"
                  strokeWidth="1.45"
                  strokeLinejoin="round"
                />
                <path d="M8 6.4V9.2M8 10.9V11.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            ) : (
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                <path
                  d="M4.8 4.8L11.2 11.2M11.2 4.8L4.8 11.2"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
            )}
          </span>
          <span className="ecobot-tool-disclosure-label" dir="auto">
            {presentation.label}
          </span>
          {presentation.errorCount > 0 ? (
            <span className="ecobot-tool-disclosure-err">
              {presentation.errorCount} {presentation.errorCount === 1 ? 'issue' : 'issues'}
            </span>
          ) : null}
          {durationLabel.length > 0 ? (
            <span className="ecobot-tool-disclosure-time">{durationLabel}</span>
          ) : null}
          <svg
            className={`ecobot-disclosure-chevron${expanded ? ' is-open' : ''}`}
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M6 4.2L10.2 8L6 11.8"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}

      {expanded ? (
        <div className="ecobot-activity-list is-glass is-nested" aria-label="EcoBot tool steps">
          {activities.map((act) => (
            <div key={act.id} className={`ecobot-activity-row is-${act.status}`}>
              <span className="ecobot-activity-glyph">
                <ActivityStatusGlyph status={act.status} />
              </span>
              <div className="ecobot-activity-body">
                <span className="ecobot-activity-label" dir="auto">
                  {act.label}
                </span>
                {act.detail ? (
                  <span className="ecobot-activity-detail" dir="auto">
                    {act.detail}
                  </span>
                ) : null}
              </div>
              <span className="ecobot-activity-meta">
                {categoryLabel(act.category)}
                {act.finishedAt !== undefined
                  ? ` · ${formatDurationMs(act.startedAt, act.finishedAt)}`
                  : ''}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function tabLabel(tab: EcoBotWorkspaceTab): string {
  if (tab === 'ecomotion') return 'EcoMotion';
  if (tab === 'ecoflow') return 'EcoFlow';
  if (tab === 'code') return 'EcoCode';
  return 'Design';
}

function categoryLabel(cat: EcoBotActivityItem['category']): string {
  switch (cat) {
    case 'design':
      return 'Design';
    case 'motion':
      return 'EcoMotion';
    case 'ecoflow':
      return 'EcoFlow';
    case 'code':
      return 'EcoCode';
    case 'present':
      return 'Present';
    case 'inspect':
      return 'Inspect';
    default:
      return 'EcoBot';
  }
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

interface GroupedModelPickerProps {
  readonly activeProviderId: string;
  readonly activeConnectionId?: string;
  readonly activeModel: string;
  readonly disabled: boolean;
  readonly onOpenSettings: () => void;
}

function GroupedModelPicker({
  activeProviderId,
  activeConnectionId,
  activeModel,
  disabled,
  onOpenSettings,
}: GroupedModelPickerProps) {
  const { e } = useEditorI18n();
  const { p } = usePanelsI18n();
  const connections = useEcoBotConnections();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [loadingMap, setLoadingMap] = useState<Record<string, boolean>>({});
  const [errorMap, setErrorMap] = useState<Record<string, string>>({});
  const [remoteModelsMap, setRemoteModelsMap] = useState<
    Record<string, readonly EcoBotModelOption[]>
  >({});
  const [serverHealth, setServerHealth] = useState<EcoBotServerHealth | null>(null);
  const [keyVersion, setKeyVersion] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const connectionsRef = useRef(connections);
  connectionsRef.current = connections;
  const serverHealthRef = useRef(serverHealth);
  serverHealthRef.current = serverHealth;
  const activeFetchAbortRef = useRef<AbortController | null>(null);
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const fetchGenRef = useRef(0);

  useEffect(() => subscribeEcoBotKeys(() => setKeyVersion((v) => v + 1)), []);

  const activeConnection: EcoBotProviderConnection =
    connections.find((c) => c.id === activeConnectionId) ??
    connections.find((c) => c.provider === activeProviderId) ??
    connections[0]!;
  const activePreset = getEcoBotProviderPreset(activeConnection.provider);

  const loadModelsForConnections = useCallback(
    async (
      forceRefresh = false,
      healthOverride?: EcoBotServerHealth | null,
      signal?: AbortSignal,
    ) => {
      const effectiveHealth =
        healthOverride !== undefined ? healthOverride : serverHealthRef.current;
      const currentConnections = connectionsRef.current;
      const gen = fetchGenRef.current;

      if (forceRefresh) {
        inFlightKeysRef.current.clear();
      }

      const cachedUpdates: Record<string, readonly EcoBotModelOption[]> = {};
      const targets: { readonly conn: EcoBotProviderConnection; readonly cacheKey: string }[] = [];

      for (const conn of currentConnections) {
        const cacheKey = getEcoBotConnectionCacheKey(conn);
        const cached = !forceRefresh ? getCachedEcoBotModels(conn) : null;
        if (cached !== null && cached.ok && cached.models.length > 0) {
          cachedUpdates[cacheKey] = cached.models;
          continue;
        }
        if (inFlightKeysRef.current.has(cacheKey)) {
          continue;
        }
        const canFetchModels =
          readEcoBotConnectionApiKey(conn.id, conn.provider).length > 0 ||
          conn.provider === 'openrouter' ||
          effectiveHealth?.providers?.[conn.provider]?.configured === true ||
          isDirectLocalProvider(conn.provider, conn.customBaseUrl);
        if (!canFetchModels) continue;
        targets.push({ conn, cacheKey });
      }

      if (Object.keys(cachedUpdates).length > 0) {
        setRemoteModelsMap((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const [k, v] of Object.entries(cachedUpdates)) {
            if (prev[k] !== v) {
              next[k] = v;
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }

      if (targets.length === 0) return;

      const loadingPatch: Record<string, boolean> = {};
      for (const t of targets) {
        inFlightKeysRef.current.add(t.cacheKey);
        loadingPatch[t.cacheKey] = true;
      }
      setLoadingMap((prev) => ({ ...prev, ...loadingPatch }));

      await Promise.allSettled(
        targets.map(async ({ conn, cacheKey }) => {
          try {
            const result = await fetchEcoBotConnectionModels(conn, forceRefresh, signal);
            if (signal?.aborted || fetchGenRef.current !== gen) return;
            if (result.ok && result.models.length > 0) {
              setRemoteModelsMap((prev) =>
                prev[cacheKey] === result.models ? prev : { ...prev, [cacheKey]: result.models },
              );
              setErrorMap((prev) => {
                if (!(cacheKey in prev)) return prev;
                const next = { ...prev };
                delete next[cacheKey];
                return next;
              });
            } else if (!result.ok && result.error) {
              setErrorMap((prev) =>
                prev[cacheKey] === result.error ? prev : { ...prev, [cacheKey]: result.error! },
              );
            }
          } catch (err) {
            if (signal?.aborted || fetchGenRef.current !== gen) return;
            const msg = err instanceof Error ? err.message : 'Unable to fetch models.';
            setErrorMap((prev) => (prev[cacheKey] === msg ? prev : { ...prev, [cacheKey]: msg }));
          } finally {
            inFlightKeysRef.current.delete(cacheKey);
            if (fetchGenRef.current === gen) {
              setLoadingMap((prev) =>
                prev[cacheKey] === false ? prev : { ...prev, [cacheKey]: false },
              );
            }
          }
        }),
      );
    },
    [],
  );

  const handleManualRefresh = useCallback(() => {
    activeFetchAbortRef.current?.abort();
    fetchGenRef.current += 1;
    const controller = new AbortController();
    activeFetchAbortRef.current = controller;
    void loadModelsForConnections(true, undefined, controller.signal);
  }, [loadModelsForConnections]);

  useEffect(() => {
    if (!open) {
      activeFetchAbortRef.current?.abort();
      activeFetchAbortRef.current = null;
      fetchGenRef.current += 1;
      inFlightKeysRef.current.clear();
      setLoadingMap((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return;
    }

    searchRef.current?.focus();
    const controller = new AbortController();
    activeFetchAbortRef.current = controller;
    fetchGenRef.current += 1;
    inFlightKeysRef.current.clear();

    void loadModelsForConnections(false, undefined, controller.signal);
    void checkEcoBotServerHealth(controller.signal).then((h) => {
      if (controller.signal.aborted) return;
      setServerHealth((prev) => {
        if (
          prev !== null &&
          prev.ok === h.ok &&
          prev.configured === h.configured &&
          JSON.stringify(prev.providers ?? null) === JSON.stringify(h.providers ?? null)
        ) {
          return prev;
        }
        return h;
      });
      serverHealthRef.current = h;
      void loadModelsForConnections(false, h, controller.signal);
    });

    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current !== null && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      controller.abort();
      if (activeFetchAbortRef.current === controller) {
        activeFetchAbortRef.current = null;
      }
      fetchGenRef.current += 1;
      inFlightKeysRef.current.clear();
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, keyVersion, loadModelsForConnections]);

  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const query = search.trim().toLowerCase();

  const grouped = useMemo(() => {
    const multiProvider = connections.length > 1;
    return connections.map((conn) => {
      const preset = getEcoBotProviderPreset(conn.provider);
      const cacheKey = getEcoBotConnectionCacheKey(conn);
      const remote = remoteModelsMap[cacheKey] ?? [];
      const merged: EcoBotModelOption[] = [];
      const seen = new Set<string>();

      if (remote.length > 0) {
        const currentMatch = remote.find((r) => r.id === conn.model);
        if (currentMatch !== undefined) {
          seen.add(currentMatch.id);
          merged.push(currentMatch);
        }
        for (const r of remote) {
          if (!seen.has(r.id)) {
            seen.add(r.id);
            merged.push(r);
          }
        }
      } else {
        if (conn.model.length > 0) {
          seen.add(conn.model);
          merged.push({ id: conn.model, label: conn.model });
        }
        for (const s of preset.suggestedModels) {
          if (!seen.has(s.id)) {
            seen.add(s.id);
            merged.push(s);
          }
        }
      }

      const isExpanded = expandedGroups[conn.id] === true;
      const defaultLimit = multiProvider && !isExpanded ? 10 : isExpanded ? merged.length : 80;
      const filtered =
        query.length === 0
          ? merged.slice(0, defaultLimit)
          : merged
              .filter(
                (m) =>
                  m.id.toLowerCase().includes(query) ||
                  m.label.toLowerCase().includes(query) ||
                  conn.label.toLowerCase().includes(query),
              )
              .slice(0, 150);

      const isLocalConn = isDirectLocalProvider(conn.provider, conn.customBaseUrl);
      const hasSessionKey = readEcoBotConnectionApiKey(conn.id, conn.provider).length > 0;
      const hasServerDefault = serverHealth?.providers?.[conn.provider]?.configured === true;

      return {
        conn,
        preset,
        models: filtered,
        totalAvailable: merged.length,
        isLiveCatalog: remote.length > 0,
        fetchError: errorMap[cacheKey],
        hasMore: query.length === 0 && merged.length > filtered.length,
        loading: loadingMap[cacheKey] === true,
        ready: isLocalConn || hasSessionKey || hasServerDefault,
      };
    });
  }, [connections, remoteModelsMap, errorMap, query, loadingMap, serverHealth, expandedGroups, keyVersion]);

  const exactMatchExists = grouped.some((g) =>
    g.models.some((m) => m.id.toLowerCase() === query),
  );

  return (
    <div className="ecobot-model-picker is-compact" ref={rootRef}>
      <button
        type="button"
        className={`ecobot-model-trigger${open ? ' is-open' : ''}`}
        data-testid="ecobot-model-picker-btn"
        disabled={disabled}
        title={`${activeConnection.label} · ${activeModel}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="ecobot-model-trigger-provider">{activePreset.shortLabel}</span>
        <span aria-hidden="true" className="ecobot-model-trigger-sep">·</span>
        <span className="ecobot-model-trigger-name">{activeModel}</span>
        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path
            d="M3 7.5L6 4.5L9 7.5"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {open ? (
        <div
          className="ecobot-model-popover is-hud"
          role="dialog"
          aria-label="Select AI model"
          data-testid="ecobot-model-picker-popover"
        >
          <div className="ecobot-model-search-bar">
            <input
              ref={searchRef}
              type="search"
              className="ecobot-model-search-input"
              data-testid="ecobot-model-search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={e.ebSearchModels}
              aria-label={e.ebSearchModels}
            />
            <button
              type="button"
              className="ecobot-icon-btn"
              title={e.ebRefreshModels}
              aria-label={e.ebRefreshModels}
              data-testid="ecobot-model-refresh-btn"
              onClick={handleManualRefresh}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M13 8a5 5 0 1 1-1.4-3.5M13 3.2V6.6H9.6"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>

          <div className="ecobot-model-groups">
            {grouped.map((group) => (
              <div key={group.conn.id} className="ecobot-model-group">
                <div className="ecobot-model-group-head">
                  <span className="ecobot-model-group-title">{group.conn.label}</span>
                  <span className="ecobot-model-group-meta" title={group.fetchError ?? undefined}>
                    {group.loading
                      ? 'Loading…'
                      : group.ready
                        ? `${group.totalAvailable} models`
                        : group.isLiveCatalog
                          ? `${group.totalAvailable} models · Key needed`
                          : 'Key needed'}
                  </span>
                </div>
                {group.models.length === 0 ? (
                  <p className="ecobot-model-group-empty">No matching models</p>
                ) : (
                  <div className="ecobot-model-option-list">
                    {group.models.map((item) => {
                      const isCurrent =
                        group.conn.id === activeConnection.id && item.id === activeModel;
                      return (
                        <button
                          key={`${group.conn.id}-${item.id}`}
                          type="button"
                          data-testid={`ecobot-pick-model-${item.id}`}
                          className={`ecobot-model-option${isCurrent ? ' is-active' : ''}`}
                          onClick={() => {
                            setActiveEcoBotConnection(group.conn.id, item.id);
                            setOpen(false);
                            setSearch('');
                          }}
                        >
                          <span className="ecobot-model-option-label">{item.label}</span>
                          {item.label !== item.id ? (
                            <span className="ecobot-model-option-id">{item.id}</span>
                          ) : null}
                        </button>
                      );
                    })}
                    {group.hasMore ? (
                      <button
                        type="button"
                        className="ecobot-model-more-btn"
                        onClick={() =>
                          setExpandedGroups((prev) => ({ ...prev, [group.conn.id]: true }))
                        }
                      >
                        Show all {group.totalAvailable} {group.conn.label} models…
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            ))}

            {query.length > 0 && !exactMatchExists ? (
              <div className="ecobot-model-custom-use">
                <button
                  type="button"
                  className="ecobot-model-option"
                  data-testid="ecobot-use-custom-model-btn"
                  onClick={() => {
                    setActiveEcoBotConnection(activeConnection.id, search.trim());
                    setOpen(false);
                    setSearch('');
                  }}
                >
                  <span className="ecobot-model-option-label">
                    Use &ldquo;{search.trim()}&rdquo; on {activeConnection.label}
                  </span>
                </button>
              </div>
            ) : null}
          </div>

          <div className="ecobot-model-popover-foot">
            <button
              type="button"
              className="ecobot-model-manage-btn"
              onClick={() => {
                setOpen(false);
                onOpenSettings();
              }}
            >
              {p.ebManageProviders}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const EMPTY_ACTIVITIES: readonly EcoBotActivityItem[] = [];

interface EcoBotMessageRowProps {
  readonly msg: EcoBotMessage;
  readonly turnActs: readonly EcoBotActivityItem[];
  readonly canRevert: boolean;
  readonly isEditing: boolean;
  readonly editDraft: string;
  readonly isCopied: boolean;
  readonly isRunning: boolean;
  readonly visorMood: EcoBotState;
  readonly liveStatusText: string;
  readonly canEdit: boolean;
  readonly canRetry: boolean;
  readonly onStartEdit: (msgId: string, text: string) => void;
  readonly onCancelEdit: () => void;
  readonly onEditDraftChange: (next: string) => void;
  readonly onSaveEdit: (msgId: string, nextPrompt: string) => void;
  readonly onCopyText: (msgId: string, text: string) => void;
  readonly onContinueTurn: () => void;
  readonly onRetryTurn: (turnId: string) => void;
  readonly onRevertLastTurn: () => void;
}

const EcoBotMessageRow = memo(function EcoBotMessageRow({
  msg,
  turnActs,
  canRevert,
  isEditing,
  editDraft,
  isCopied,
  isRunning,
  visorMood,
  liveStatusText,
  canEdit,
  canRetry,
  onStartEdit,
  onCancelEdit,
  onEditDraftChange,
  onSaveEdit,
  onCopyText,
  onContinueTurn,
  onRetryTurn,
  onRevertLastTurn,
}: EcoBotMessageRowProps) {
  const { e } = useEditorI18n();
  const { p } = usePanelsI18n();
  const isAssistantFailed =
    msg.role === 'assistant' &&
    !msg.streaming &&
    (msg.failed === true || msg.aborted === true || msg.text.trim().length === 0);

  const displaySegments = useMemo(
    () => (msg.role === 'assistant' ? resolveDisplaySegments(msg, turnActs) : []),
    [msg, turnActs],
  );

  return (
    <article
      className={`ecobot-msg is-${msg.role}${msg.streaming ? ' is-streaming' : ''}${
        isAssistantFailed ? ' is-failed' : ''
      }`}
      data-testid={`ecobot-msg-${msg.role}`}
    >
      {msg.role === 'user' ? (
        isEditing ? (
          <div className="ecobot-edit-box" data-testid="ecobot-edit-box">
            <textarea
              className="ecobot-edit-input"
              data-testid="ecobot-edit-input"
              dir="auto"
              rows={3}
              value={editDraft}
              onChange={(event) => onEditDraftChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  const trimmed = editDraft.trim();
                  if (trimmed.length > 0 && canEdit) {
                    onSaveEdit(msg.id, trimmed);
                  }
                } else if (event.key === 'Escape') {
                  onCancelEdit();
                }
              }}
            />
            <div className="ecobot-edit-actions">
              <button
                type="button"
                className="ecobot-btn-subtle"
                onClick={onCancelEdit}
              >
                {p.ebCancel}
              </button>
              <button
                type="button"
                className="ecobot-primary-btn"
                data-testid="ecobot-edit-save-btn"
                disabled={editDraft.trim().length === 0}
                onClick={() => {
                  const trimmed = editDraft.trim();
                  if (trimmed.length > 0 && canEdit) {
                    onSaveEdit(msg.id, trimmed);
                  }
                }}
              >
                Save &amp; Send
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="ecobot-user-bubble is-glass" dir="auto">
              {msg.text}
            </div>
            <div className="ecobot-msg-actions is-user">
              {canEdit && !isRunning ? (
                <button
                  type="button"
                  className="ecobot-msg-action-btn"
                  title={e.ebEditResend}
                  aria-label={e.ebEditResend}
                  data-testid="ecobot-edit-msg-btn"
                  onClick={() => onStartEdit(msg.id, msg.text)}
                >
                  {p.ebEdit}
                </button>
              ) : null}
              <button
                type="button"
                className="ecobot-msg-action-btn"
                title={e.ebCopyMessage}
                aria-label={e.ebCopyMessage}
                onClick={() => onCopyText(msg.id, msg.text)}
              >
                {isCopied ? p.ebCopied : p.ebCopy}
              </button>
            </div>
          </>
        )
      ) : (
        <div className="ecobot-assistant-row">
          <div className="ecobot-assistant-avatar">
            <MiniEcoBotVisor mood={visorMood} />
          </div>
          <div className="ecobot-assistant-turn">
            {(() => {
              const lastSegment = displaySegments[displaySegments.length - 1];
              const tailIsToolGroup = lastSegment?.type === 'tools';
              const hasThinkingSegment = displaySegments.some((s) => s.type === 'thinking');
              const isThinkingNow = msg.streaming === true && liveStatusText === 'Thinking…';
              const showStandaloneThinking = !hasThinkingSegment && isThinkingNow;
              const showTailLiveStatus =
                msg.streaming === true &&
                !tailIsToolGroup &&
                !isThinkingNow &&
                (displaySegments.length === 0 || liveStatusText !== 'Writing reply…');
              const trimmedError = msg.errorText?.trim() ?? '';
              const errorAlreadyInText =
                trimmedError.length > 0 &&
                displaySegments.some(
                  (s) => s.type === 'text' && (s.text ?? '').includes(trimmedError),
                );
              const showErrorCallout =
                !msg.streaming &&
                msg.failed === true &&
                trimmedError.length > 0 &&
                !errorAlreadyInText;
              const showAbortedNotice =
                !msg.streaming &&
                msg.aborted === true &&
                !displaySegments.some(
                  (s) => s.type === 'text' && (s.text ?? '').includes('Stopped by user'),
                );

              return (
                <div className="ecobot-turn-timeline" data-testid="ecobot-turn-timeline">
                  {displaySegments.map((seg, segIdx) => {
                    const isLast = segIdx === displaySegments.length - 1;
                    if (seg.type === 'thinking') {
                      return (
                        <EcoBotThinkingBlock
                          key={seg.id}
                          thinkingText={seg.text ?? ''}
                          durationMs={seg.durationMs}
                          isThinkingNow={msg.streaming === true && (seg.active === true || (isLast && isThinkingNow))}
                        />
                      );
                    }
                    if (seg.type === 'tools' && seg.activities) {
                      return (
                        <EcoBotToolGroupBlock
                          key={seg.id}
                          activities={seg.activities}
                          isTailOfStreamingTurn={msg.streaming === true && isLast}
                          liveStatusText={liveStatusText}
                        />
                      );
                    }
                    return (
                      <div key={seg.id} className="ecobot-assistant-text" dir="auto">
                        <EcoBotMarkdown text={seg.text ?? ''} />
                      </div>
                    );
                  })}

                  {showStandaloneThinking ? (
                    <EcoBotThinkingBlock
                      thinkingText=""
                      durationMs={msg.thinkingDurationMs}
                      isThinkingNow
                    />
                  ) : null}

                  {showTailLiveStatus ? (
                    <EcoBotLiveStatusBadge label={liveStatusText || 'Working…'} />
                  ) : null}

                  {showAbortedNotice ? (
                    <div className="ecobot-turn-notice" dir="auto">
                      {msg.mutatedDocument
                        ? 'Stopped by user — completed edits were kept on the canvas.'
                        : 'Stopped by user.'}
                    </div>
                  ) : null}

                  {showErrorCallout ? (
                    <div className="ecobot-turn-error" role="alert" dir="auto">
                      {trimmedError}
                    </div>
                  ) : null}

                  {!msg.streaming &&
                  displaySegments.length === 0 &&
                  !showErrorCallout &&
                  !showAbortedNotice ? (
                    <div className="ecobot-assistant-text is-muted" dir="auto">
                      {msg.text.trim().length > 0 ? (
                        <EcoBotMarkdown text={msg.text} />
                      ) : (
                        'No response received from model.'
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })()}

            {!msg.streaming ? (
              <div className="ecobot-msg-actions is-assistant">
                {msg.pausedAtStepLimit === true && !isRunning ? (
                  <button
                    type="button"
                    className="ecobot-msg-action-btn is-emphasized"
                    title={e.ebContinueBuild}
                    aria-label={e.ebContinueBuild}
                    data-testid="ecobot-continue-btn"
                    onClick={onContinueTurn}
                  >
                    {p.ebContinue}
                  </button>
                ) : null}
                {canRetry && !isRunning ? (
                  <button
                    type="button"
                    className={`ecobot-msg-action-btn${
                      isAssistantFailed && !msg.pausedAtStepLimit ? ' is-emphasized' : ''
                    }`}
                    title={
                      isAssistantFailed &&
                      (turnActs.length > 0 || msg.mutatedDocument === true)
                        ? p.ebRetryContinue
                        : p.ebRetry
                    }
                    aria-label={
                      isAssistantFailed &&
                      (turnActs.length > 0 || msg.mutatedDocument === true)
                        ? p.ebRetryContinue
                        : p.ebRetry
                    }
                    data-testid="ecobot-retry-turn-btn"
                    onClick={() => onRetryTurn(msg.turnId)}
                  >
                    {isAssistantFailed &&
                    !msg.pausedAtStepLimit &&
                    (turnActs.length > 0 || msg.mutatedDocument === true)
                      ? p.ebRetryContinue
                      : p.ebRetry}
                  </button>
                ) : null}
                {msg.text.length > 0 ? (
                  <button
                    type="button"
                    className="ecobot-msg-action-btn"
                    title={e.ebCopyReply}
                    aria-label={e.ebCopyReply}
                    onClick={() => onCopyText(msg.id, msg.text)}
                  >
                    {isCopied ? p.ebCopied : p.ebCopy}
                  </button>
                ) : null}
                {canRevert ? (
                  <button
                    type="button"
                    className="ecobot-revert-btn"
                    data-testid="ecobot-revert-btn"
                    onClick={onRevertLastTurn}
                  >
                    Undo turn changes
                  </button>
                ) : msg.reverted ? (
                  <span className="ecobot-reverted-label" data-testid="ecobot-reverted-label">
                    Changes reverted
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </article>
  );
});

export function EcoBotChatPanel({
  mode,
  onModeChange,
  stateStore,
  contextInfo,
  sessions = [],
  activeSessionId,
  onOpenSettings,
  onSendMessage,
  onEditMessage,
  onRetryTurn,
  onStop,
  onRevertLastTurn,
  onNewChat,
  onSelectSession,
  onDeleteSession,
  onResolveApproval,
  onComposerFocusChange,
}: EcoBotChatPanelProps) {
  const { e } = useEditorI18n();
  const { p } = usePanelsI18n();
  const [snapshot, setSnapshot] = useState<EcoBotStateSnapshot>(() => stateStore.getSnapshot());
  const [draft, setDraft] = useState('');
  const [includeContext, setIncludeContext] = useState(true);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [threadQuery, setThreadQuery] = useState('');
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [lastSeenSignature, setLastSeenSignature] = useState<string>('');
  const [dismissedSignature, setDismissedSignature] = useState<string>('');

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const isPinnedToBottomRef = useRef(true);
  const autoScrollRafRef = useRef<number | null>(null);
  const lastComposerHeightRef = useRef<number>(30);

  const scheduleScrollToBottom = useCallback(() => {
    if (autoScrollRafRef.current !== null) return;
    autoScrollRafRef.current = window.requestAnimationFrame(() => {
      autoScrollRafRef.current = null;
      const el = scrollRef.current;
      if (el !== null && isPinnedToBottomRef.current) {
        el.scrollTop = el.scrollHeight;
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      if (autoScrollRafRef.current !== null) {
        window.cancelAnimationFrame(autoScrollRafRef.current);
        autoScrollRafRef.current = null;
      }
    };
  }, []);

  // Subscribe locally so streaming text deltas ONLY re-render this HUD, never EditorShell.
  useEffect(() => {
    setSnapshot(stateStore.getSnapshot());
    return stateStore.subscribe((next) => setSnapshot(next));
  }, [stateStore]);

  const isRunning = snapshot.activeTurnId !== null;
  const latestAssistant = useMemo(
    () => getLatestAssistantMessage(snapshot.messages),
    [snapshot.messages],
  );
  const latestSignature = useMemo(
    () => buildAssistantPreviewSignature(latestAssistant),
    [latestAssistant],
  );

  // Mark replies as seen whenever the glass chat sheet is open.
  useEffect(() => {
    if (mode === 'expanded') {
      if (latestSignature !== lastSeenSignature) {
        setLastSeenSignature(latestSignature);
      }
      if (dismissedSignature.length > 0) {
        setDismissedSignature('');
      }
    }
  }, [mode, latestSignature, lastSeenSignature, dismissedSignature]);

  // Reset transient sub-views when collapsed to peeking; focus composer when opening.
  useEffect(() => {
    if (mode === 'peeking') {
      setThreadsOpen(false);
      setThreadQuery('');
      setEditingMsgId(null);
      isPinnedToBottomRef.current = true;
      return;
    }
    if (mode === 'expanded') {
      isPinnedToBottomRef.current = true;
    }
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 50);
    return () => window.clearTimeout(timer);
  }, [mode]);

  // Auto-grow composer textarea smoothly up to 4 lines without forcing layout reflow when empty.
  useEffect(() => {
    const el = inputRef.current;
    if (el === null) return;
    if (draft.length === 0) {
      if (lastComposerHeightRef.current !== 30) {
        lastComposerHeightRef.current = 30;
        el.style.height = '30px';
      }
      return;
    }
    el.style.height = 'auto';
    const nextHeight = Math.min(96, Math.max(30, el.scrollHeight));
    lastComposerHeightRef.current = nextHeight;
    el.style.height = `${nextHeight}px`;
  }, [draft, mode]);

  const filteredSessions = useMemo(() => {
    const q = threadQuery.trim().toLowerCase();
    if (q.length === 0) return sessions;
    return sessions.filter((s) => s.title.toLowerCase().includes(q));
  }, [sessions, threadQuery]);

  const latestAssistantSegmentCount = latestAssistant?.segments?.length ?? 0;
  const latestAssistantTextLength = latestAssistant?.text.length ?? 0;

  useEffect(() => {
    isPinnedToBottomRef.current = true;
  }, [activeSessionId]);

  useEffect(() => {
    if (mode !== 'expanded' || threadsOpen) return;
    if (!isPinnedToBottomRef.current) return;
    scheduleScrollToBottom();
  }, [
    mode,
    threadsOpen,
    activeSessionId,
    snapshot.messages.length,
    snapshot.activities.length,
    snapshot.statusText,
    latestAssistantSegmentCount,
    latestAssistantTextLength,
    scheduleScrollToBottom,
  ]);

  const handleMessagesScroll = useCallback(() => {
    const el = scrollRef.current;
    if (el === null) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isPinnedToBottomRef.current = distanceFromBottom <= 52;
  }, []);

  const activitiesByTurn = useMemo(() => {
    const map = new Map<string, EcoBotActivityItem[]>();
    for (const act of snapshot.activities) {
      const list = map.get(act.turnId);
      if (list === undefined) {
        map.set(act.turnId, [act]);
      } else {
        list.push(act);
      }
    }
    return map;
  }, [snapshot.activities]);

  const previewBanner = useMemo(
    () =>
      computePeekingPreviewBanner({
        hudMode: mode,
        isRunning,
        statusText: snapshot.statusText,
        messages: snapshot.messages,
        activities: snapshot.activities,
        activeTurnId: snapshot.activeTurnId,
        lastSeenSignature,
        dismissedSignature,
      }),
    [
      mode,
      isRunning,
      snapshot.statusText,
      snapshot.messages,
      snapshot.activities,
      snapshot.activeTurnId,
      lastSeenSignature,
      dismissedSignature,
    ],
  );

  const handleStartEdit = useCallback((msgId: string, text: string) => {
    setEditingMsgId(msgId);
    setEditDraft(text);
  }, []);

  const handleCancelEdit = useCallback(() => {
    setEditingMsgId(null);
  }, []);

  const handleSaveEdit = useCallback(
    (msgId: string, nextPrompt: string) => {
      setEditingMsgId(null);
      onEditMessage?.(msgId, nextPrompt, includeContext);
    },
    [includeContext, onEditMessage],
  );

  const handleContinueTurn = useCallback(() => {
    isPinnedToBottomRef.current = true;
    onSendMessage(
      'Continue from where you left off and finish the remaining steps.',
      includeContext,
    );
  }, [includeContext, onSendMessage]);

  const handleRetryTurnMsg = useCallback(
    (turnId: string) => {
      isPinnedToBottomRef.current = true;
      onRetryTurn?.(turnId, includeContext);
    },
    [includeContext, onRetryTurn],
  );

  const handleCopyText = useCallback((msgId: string, text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedMsgId(msgId);
    window.setTimeout(() => {
      setCopiedMsgId((prev) => (prev === msgId ? null : prev));
    }, 1400);
  }, []);

  // Organic idle companion state machine (strictly above early return to preserve hook order).
  const [idleScene, setIdleScene] = useState<EcoBotIdleScene>('calm');
  const [sceneVariant, setSceneVariant] = useState<IdleSceneVariant>({ speed: 1, dir: 1 });
  const peekingBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastBotInteractRef = useRef<number>(Date.now());
  const lastAppInteractRef = useRef<number>(Date.now());
  const activityPulseRef = useRef<number[]>([]);
  const idleSceneRef = useRef<EcoBotIdleScene>('calm');
  const playfulBagRef = useRef<IdleBagState>({ queue: [], last: null, lastChapter: null, chapterQueue: [] });
  const chainCountRef = useRef<number>(0);
  const sleepyCountRef = useRef<number>(0);
  const needsRestRef = useRef<boolean>(false);
  const sceneEndsAtRef = useRef<number>(0);
  const idleTimerRef = useRef<number | null>(null);
  const gazeRafRef = useRef<number | null>(null);
  const pendingPointerRef = useRef<{ readonly x: number; readonly y: number } | null>(null);

  useEffect(() => {
    idleSceneRef.current = idleScene;
  }, [idleScene]);

  const wakeEcoBot = useCallback(() => {
    const now = Date.now();
    lastBotInteractRef.current = now;
    lastAppInteractRef.current = now;
    playfulBagRef.current = { ...playfulBagRef.current, chapterQueue: [] };
    chainCountRef.current = 0;
    sleepyCountRef.current = 0;
    needsRestRef.current = false;
    sceneEndsAtRef.current = 0;
    idleSceneRef.current = 'calm';
    setIdleScene((prev) => (prev === 'calm' ? prev : 'calm'));
  }, []);

  useEffect(() => {
    if (!snapshot.config.enabled || mode !== 'peeking' || snapshot.state !== 'idle') {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      if (snapshot.state !== 'idle' || mode !== 'peeking') {
        lastBotInteractRef.current = Date.now();
        playfulBagRef.current = { ...playfulBagRef.current, chapterQueue: [] };
        chainCountRef.current = 0;
        sleepyCountRef.current = 0;
        needsRestRef.current = false;
        sceneEndsAtRef.current = 0;
      }
      idleSceneRef.current = 'calm';
      setIdleScene((prev) => (prev === 'calm' ? prev : 'calm'));
      return;
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) {
      idleSceneRef.current = 'calm';
      setIdleScene((prev) => (prev === 'calm' ? prev : 'calm'));
      return;
    }

    let cancelled = false;

    const clearTimer = () => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };

    const scheduleNext = (delayMs: number) => {
      clearTimer();
      const clamped = Math.max(1000, delayMs);
      sceneEndsAtRef.current = Date.now() + clamped;
      if (cancelled || document.visibilityState === 'hidden') return;
      idleTimerRef.current = window.setTimeout(step, clamped);
    };

    const getRecentActivityScore = (now: number): number => {
      const windowMs = 20_000;
      const pruned = activityPulseRef.current.filter((t) => now - t <= windowMs);
      activityPulseRef.current = pruned;
      return Math.min(1, pruned.length / 8);
    };

    const step = () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      const now = Date.now();
      const plan = planNextIdleStep({
        botIdleMs: now - lastBotInteractRef.current,
        appIdleMs: now - lastAppInteractRef.current,
        recentActivityScore: getRecentActivityScore(now),
        currentScene: idleSceneRef.current,
        bag: playfulBagRef.current,
        chainCount: chainCountRef.current,
        sleepyCount: sleepyCountRef.current,
        needsRest: needsRestRef.current,
      });

      playfulBagRef.current = plan.nextBag;
      chainCountRef.current = plan.nextChainCount;
      sleepyCountRef.current = plan.nextSleepyCount;
      needsRestRef.current = plan.nextNeedsRest;
      idleSceneRef.current = plan.scene;
      setSceneVariant(plan.variant);
      setIdleScene(plan.scene);
      scheduleNext(plan.durationMs);
    };

    const onActivity = (event: Event) => {
      const now = Date.now();
      lastAppInteractRef.current = now;
      // Gently wake from sleep/bored/pout when the user resumes working in the app
      // (without re-triggering while already mid-wake in `drowsy`).
      const activeScene = idleSceneRef.current;
      if (
        activeScene === 'sleep' ||
        activeScene === 'bored' ||
        activeScene === 'pout'
      ) {
        const wake = resolveWakeFromSleepyTransition(activeScene);
        if (wake !== null) {
          sleepyCountRef.current = 0;
          chainCountRef.current = 0;
          needsRestRef.current = wake.nextNeedsRest;
          idleSceneRef.current = wake.scene;
          setIdleScene(wake.scene);
          scheduleNext(wake.durationMs);
        }
      }
      if (event.type === 'pointerdown' || event.type === 'keydown') {
        activityPulseRef.current.push(now);
        if (activityPulseRef.current.length > 24) {
          activityPulseRef.current.splice(0, activityPulseRef.current.length - 24);
        }
      }
      if (event instanceof PointerEvent && peekingBtnRef.current !== null) {
        pendingPointerRef.current = { x: event.clientX, y: event.clientY };
        if (gazeRafRef.current === null) {
          gazeRafRef.current = window.requestAnimationFrame(() => {
            gazeRafRef.current = null;
            const btn = peekingBtnRef.current;
            const pt = pendingPointerRef.current;
            if (btn === null || pt === null) return;
            const rect = btn.getBoundingClientRect();
            const offset = computeEcoBotGazeOffset(
              pt.x,
              pt.y,
              rect.left + rect.width / 2,
              rect.top + rect.height / 2,
              window.innerWidth,
              window.innerHeight,
            );
            btn.style.setProperty('--ecobot-look-x', `${offset.x}px`);
            btn.style.setProperty('--ecobot-look-y', `${offset.y}px`);
          });
        }
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        clearTimer();
      } else {
        const remaining = sceneEndsAtRef.current - Date.now();
        // Resume the remaining duration of the current scene instead of cutting it off!
        scheduleNext(remaining > 2_000 ? remaining : 4_000);
      }
    };

    window.addEventListener('pointermove', onActivity, { passive: true });
    window.addEventListener('pointerdown', onActivity, { passive: true });
    window.addEventListener('keydown', onActivity, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    // Initial first beat is calm and unhurried (22–48s) so EcoBot doesn't rush surprises
    scheduleNext(22_000 + Math.round(Math.random() * 26_000));

    return () => {
      cancelled = true;
      clearTimer();
      if (gazeRafRef.current !== null) {
        window.cancelAnimationFrame(gazeRafRef.current);
        gazeRafRef.current = null;
      }
      window.removeEventListener('pointermove', onActivity);
      window.removeEventListener('pointerdown', onActivity);
      window.removeEventListener('keydown', onActivity);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [snapshot.config.enabled, mode, snapshot.state]);

  if (!snapshot.config.enabled) return null;

  const submitDraft = () => {
    const trimmed = draft.trim();
    if (trimmed.length === 0 || isRunning || !snapshot.config.enabled) return;
    setDraft('');
    setThreadsOpen(false);
    isPinnedToBottomRef.current = true;
    if (mode !== 'expanded') {
      onModeChange('expanded');
    }
    onSendMessage(trimmed, includeContext);
  };

  const handleDraftChange = (nextValue: string) => {
    setDraft(nextValue);
    const nextMode = resolveDraftChangeHudMode(mode, nextValue);
    if (nextMode !== mode) {
      onModeChange(nextMode);
    }
  };

  const onKeyDownInput = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submitDraft();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (threadsOpen) {
        setThreadsOpen(false);
      } else {
        onModeChange('peeking');
      }
    }
  };

  const selectionSummary =
    contextInfo.selectedNames.length === 0
      ? `${contextInfo.artboardCount} artboard${contextInfo.artboardCount === 1 ? '' : 's'}`
      : contextInfo.selectedNames.length === 1
        ? contextInfo.selectedNames[0]
        : `${contextInfo.selectedNames.length} layers`;

  return (
    <div
      className={`ecobot-hud is-${mode}`}
      data-testid="ecobot-hud"
      data-hud-mode={mode}
    >
      {mode === 'peeking' ? (
        <div className="ecobot-peeking-stack">
          {previewBanner.visible ? (
            <div
              className={`ecobot-preview-bar${previewBanner.isRunning ? ' is-running' : ''}`}
              role="status"
              aria-live="polite"
              data-testid="ecobot-reply-preview"
            >
              {previewBanner.isRunning ? (
                <span className="ecobot-preview-spinner" aria-hidden="true">
                  <ActivityStatusGlyph status="running" />
                </span>
              ) : null}
              <button
                type="button"
                className="ecobot-preview-body"
                dir="auto"
                onClick={() => onModeChange('expanded')}
                title="Open EcoBot conversation"
              >
                {previewBanner.text}
              </button>
              <div className="ecobot-preview-actions">
                {previewBanner.isRunning ? (
                  <button
                    type="button"
                    className="ecobot-icon-btn is-stop"
                    title={e.ebStop}
                    aria-label={e.ebStop}
                    data-testid="ecobot-preview-stop-btn"
                    onClick={onStop}
                  >
                    <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                      <rect x="2" y="2" width="8" height="8" rx="1.6" fill="currentColor" />
                    </svg>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ecobot-icon-btn"
                    title={p.ebDismissPreview}
                    aria-label={p.ebDismissPreview}
                    data-testid="ecobot-preview-dismiss-btn"
                    onClick={() => setDismissedSignature(previewBanner.signature)}
                  >
                    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                      <path
                        d="M3 3L9 9M9 3L3 9"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                      />
                    </svg>
                  </button>
                )}
                <button
                  type="button"
                  className="ecobot-icon-btn ecobot-preview-expand"
                  title={e.ebOpenChat}
                  aria-label={e.ebOpenChat}
                  data-testid="ecobot-preview-expand-btn"
                  onClick={() => onModeChange('expanded')}
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M4 10L8 6L12 10"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </div>
            </div>
          ) : null}

          {(() => {
            const visorPose = resolveEcoBotVisorPose(snapshot);
            return (
              <button
                ref={peekingBtnRef}
                type="button"
                className={`ecobot-peeking-face is-${snapshot.state} is-mode-${visorPose}${
                  previewBanner.visible ? ' has-preview' : ''
                }`}
                data-testid="ecobot-peeking-face"
                data-pose={visorPose}
                data-idle-scene={snapshot.state === 'idle' && visorPose === 'rest' ? idleScene : 'calm'}
                aria-label={e.ebOpenChat}
                title={
                  isRunning
                    ? `EcoBot · ${snapshot.statusText} — click to open`
                    : 'Click to wake EcoBot'
                }
                style={
                  {
                    '--ecobot-scene-speed': String(sceneVariant.speed),
                    '--ecobot-scene-dir': String(sceneVariant.dir),
                  } as React.CSSProperties
                }
                onPointerEnter={wakeEcoBot}
                onFocus={wakeEcoBot}
                onClick={() => {
                  wakeEcoBot();
                  onModeChange(resolvePeekingClickTransition(previewBanner.visible || isRunning));
                }}
              >
                <PeekingEcoBotEyes
                  mood={snapshot.state}
                  pose={visorPose}
                  idleScene={idleScene}
                  sceneVariant={sceneVariant}
                  activeTab={contextInfo.activeTab}
                />
              </button>
            );
          })()}
        </div>
      ) : (
        <div className="ecobot-hud-column">
          {mode === 'expanded' ? (
            <section
              className="ecobot-glass-sheet"
              aria-label="EcoBot Assistant"
              data-testid="ecobot-chat-panel"
              onWheel={(event) => event.stopPropagation()}
            >
              <header className="ecobot-glass-header">
                <div className="ecobot-glass-meta">
                  <span className="ecobot-glass-context">
                    {tabLabel(contextInfo.activeTab)}
                    <span aria-hidden="true"> · </span>
                    <span className="ecobot-context-selection">{selectionSummary}</span>
                  </span>
                  <button
                    type="button"
                    className={`ecobot-context-link${includeContext ? ' is-on' : ''}`}
                    aria-pressed={includeContext}
                    data-testid="ecobot-context-toggle"
                    onClick={() => setIncludeContext((prev) => !prev)}
                  >
                    {includeContext ? 'Context on' : 'Context off'}
                  </button>
                  {isRunning || snapshot.state === 'error' ? (
                    <span
                      className={`ecobot-glass-status is-${snapshot.state}`}
                      data-testid="ecobot-status-text"
                    >
                      <span aria-hidden="true">· </span>
                      {snapshot.statusText}
                    </span>
                  ) : (
                    <span className="sr-only" data-testid="ecobot-status-text">
                      {snapshot.statusText}
                    </span>
                  )}
                </div>

                <div className="ecobot-header-actions">
                  <button
                    type="button"
                    className={`ecobot-icon-btn${threadsOpen ? ' is-active' : ''}`}
                    title={e.ebHistory}
                    aria-label={e.ebHistory}
                    aria-expanded={threadsOpen}
                    data-testid="ecobot-threads-btn"
                    onClick={() => setThreadsOpen((prev) => !prev)}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path
                        d="M2.5 4.2H13.5M2.5 8H10.5M2.5 11.8H8"
                        stroke="currentColor"
                        strokeWidth="1.4"
                        strokeLinecap="round"
                      />
                      <circle cx="12.2" cy="11.2" r="2.1" stroke="currentColor" strokeWidth="1.3" />
                    </svg>
                    {sessions.length > 0 ? (
                      <span className="ecobot-threads-count">{sessions.length}</span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    className="ecobot-icon-btn"
                    title={isRunning ? 'Stop current turn before starting a new chat' : e.ebNewChat}
                    aria-label={e.ebNewChat}
                    data-testid="ecobot-new-chat-btn"
                    disabled={isRunning}
                    onClick={() => {
                      setThreadsOpen(false);
                      onNewChat();
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path
                        d="M8 3.2V12.8M3.2 8H12.8"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                      />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="ecobot-icon-btn"
                    title={e.ebSettings}
                    aria-label={e.ebSettings}
                    data-testid="ecobot-settings-btn"
                    onClick={onOpenSettings}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path
                        d="M2.5 4.5H13.5M2.5 8H13.5M2.5 11.5H13.5"
                        stroke="currentColor"
                        strokeWidth="1.35"
                        strokeLinecap="round"
                      />
                      <circle cx="5.5" cy="4.5" r="1.6" fill="var(--surface)" stroke="currentColor" strokeWidth="1.35" />
                      <circle cx="10.5" cy="8" r="1.6" fill="var(--surface)" stroke="currentColor" strokeWidth="1.35" />
                      <circle cx="6.5" cy="11.5" r="1.6" fill="var(--surface)" stroke="currentColor" strokeWidth="1.35" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="ecobot-icon-btn"
                    title={e.ebCollapseChat}
                    aria-label={e.ebCollapseChat}
                    data-testid="ecobot-close-btn"
                    onClick={() => onModeChange('peeking')}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path
                        d="M4 6.2L8 10.2L12 6.2"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                </div>
              </header>

              {threadsOpen ? (
                <div
                  className="ecobot-threads-view is-glass"
                  role="region"
                  aria-label={p.ebConversations}
                  data-testid="ecobot-threads-view"
                >
                  <div className="ecobot-threads-view-head">
                    <div className="ecobot-threads-view-title-group">
                      <button
                        type="button"
                        className="ecobot-icon-btn"
                        title={e.ebBackToChat}
                        aria-label={e.ebBackToChat}
                        data-testid="ecobot-threads-back-btn"
                        onClick={() => setThreadsOpen(false)}
                      >
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path
                            d="M9.8 3.6L5.4 8L9.8 12.4"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                      <span className="ecobot-threads-title">{p.ebConversations} ({sessions.length})</span>
                    </div>
                    <button
                      type="button"
                      className="ecobot-threads-new"
                      data-testid="ecobot-threads-new-btn"
                      disabled={isRunning}
                      onClick={() => {
                        setThreadsOpen(false);
                        onNewChat();
                      }}
                    >
                      + {e.ebNewChat}
                    </button>
                  </div>

                  <div className="ecobot-threads-search-wrap">
                    <input
                      type="search"
                      className="ecobot-model-search-input"
                      data-testid="ecobot-threads-search"
                      value={threadQuery}
                      onChange={(event) => setThreadQuery(event.target.value)}
                      placeholder={e.ebSearchChats}
                      aria-label={e.ebSearchChats}
                    />
                  </div>

                  <div className="ecobot-threads-scroll">
                    {filteredSessions.length === 0 ? (
                      <div className="ecobot-threads-empty-state">
                        <p className="ecobot-threads-empty">
                          {sessions.length === 0
                            ? p.ebEmptyChatsHint
                            : p.ebNoMatchingChats}
                        </p>
                      </div>
                    ) : (
                      <ul className="ecobot-threads-list">
                        {filteredSessions.map((item) => {
                          const isActive = item.id === activeSessionId;
                          return (
                            <li
                              key={item.id}
                              className={`ecobot-thread-row${isActive ? ' is-active' : ''}`}
                              data-testid={`ecobot-thread-${item.id}`}
                            >
                              <button
                                type="button"
                                className="ecobot-thread-select"
                                disabled={isRunning && !isActive}
                                onClick={() => {
                                  if (!isActive) onSelectSession?.(item.id);
                                  setThreadsOpen(false);
                                }}
                              >
                                <span className="ecobot-thread-title" dir="auto">
                                  {item.title}
                                </span>
                                <span className="ecobot-thread-meta">
                                  {item.messageCount} {item.messageCount === 1 ? 'msg' : 'msgs'} ·{' '}
                                  {formatRelativeTime(item.updatedAt)}
                                  {isActive ? ` · ${p.ebCurrent}` : ''}
                                </span>
                              </button>
                              {onDeleteSession !== undefined ? (
                                <button
                                  type="button"
                                  className="ecobot-thread-del"
                                  aria-label={`${e.ebDeleteChat} ${item.title}`}
                                  title={e.ebDeleteChat}
                                  disabled={isRunning && isActive}
                                  onClick={() => onDeleteSession(item.id)}
                                >
                                  ×
                                </button>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <div
                    className="ecobot-messages is-glass"
                    ref={scrollRef}
                    data-testid="ecobot-messages"
                    onScroll={handleMessagesScroll}
                  >
                    {snapshot.messages.length === 0 ? (
                      <div className="ecobot-empty-state is-glass">
                        <p className="ecobot-empty-heading">What should we build together?</p>
                        <p className="ecobot-empty-copy">
                          Design Auto Layout screens, animate in EcoMotion, or wire interactive EcoFlow logic while watching the artboard update behind this glass sheet.
                        </p>
                        <div className="ecobot-starters is-glass">
                          {STARTER_PROMPTS.map((starter) => (
                            <button
                              key={starter.title}
                              type="button"
                              className="ecobot-starter-btn"
                              dir="auto"
                              onClick={() => onSendMessage(starter.prompt, includeContext)}
                            >
                              <span className="ecobot-starter-title">{starter.title}</span>
                              <span className="ecobot-starter-prompt">{starter.prompt}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      snapshot.messages.map((msg) => {
                        const turnActs =
                          msg.role === 'assistant'
                            ? (activitiesByTurn.get(msg.turnId) ?? msg.activities ?? EMPTY_ACTIVITIES)
                            : EMPTY_ACTIVITIES;
                        const canRevert =
                          msg.role === 'assistant' &&
                          msg.mutatedDocument === true &&
                          !msg.reverted &&
                          snapshot.lastMutatedTurnId === msg.turnId &&
                          !isRunning;
                        const isAssistantFailed =
                          msg.role === 'assistant' &&
                          !msg.streaming &&
                          (msg.failed === true || msg.aborted === true || msg.text.trim().length === 0);
                        const visorMood: EcoBotState = msg.streaming
                          ? snapshot.state
                          : isAssistantFailed
                            ? 'error'
                            : 'idle';
                        const isEditing = editingMsgId === msg.id;

                        return (
                          <EcoBotMessageRow
                            key={msg.id}
                            msg={msg}
                            turnActs={turnActs}
                            canRevert={canRevert}
                            isEditing={isEditing}
                            editDraft={isEditing ? editDraft : ''}
                            isCopied={copiedMsgId === msg.id}
                            isRunning={isRunning}
                            visorMood={visorMood}
                            liveStatusText={msg.streaming ? snapshot.statusText : ''}
                            canEdit={onEditMessage !== undefined}
                            canRetry={onRetryTurn !== undefined}
                            onStartEdit={handleStartEdit}
                            onCancelEdit={handleCancelEdit}
                            onEditDraftChange={setEditDraft}
                            onSaveEdit={handleSaveEdit}
                            onCopyText={handleCopyText}
                            onContinueTurn={handleContinueTurn}
                            onRetryTurn={handleRetryTurnMsg}
                            onRevertLastTurn={onRevertLastTurn}
                          />
                        );
                      })
                    )}
                  </div>

                  {snapshot.pendingApproval !== null ? (
                    <div
                      className="ecobot-approval-bar is-glass"
                      role="alertdialog"
                      aria-label="Confirm destructive action"
                      data-testid="ecobot-approval-bar"
                    >
                      <div className="ecobot-approval-copy">
                        <span className="ecobot-approval-title">Confirm action</span>
                        <span className="ecobot-approval-reason">{snapshot.pendingApproval.reason}</span>
                      </div>
                      <div className="ecobot-approval-actions">
                        <button
                          type="button"
                          className="ecobot-btn-subtle"
                          data-testid="ecobot-decline-btn"
                          onClick={() => onResolveApproval(false)}
                        >
                          Decline
                        </button>
                        <button
                          type="button"
                          className="ecobot-primary-btn"
                          data-testid="ecobot-approve-btn"
                          onClick={() => onResolveApproval(true)}
                        >
                          Approve
                        </button>
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </section>
          ) : null}

          <div
            className={`ecobot-floating-composer${mode === 'expanded' ? ' is-expanded' : ''}`}
            data-testid="ecobot-composer-bar"
          >
            <button
              type="button"
              className="ecobot-composer-visor-btn"
              data-testid="ecobot-composer-visor-btn"
              aria-label={mode === 'expanded' ? e.ebCollapseChat : e.ebExpandChat}
              title={mode === 'expanded' ? e.ebCollapseChat : e.ebExpandChat}
              onClick={() => onModeChange(mode === 'expanded' ? 'peeking' : 'expanded')}
            >
              <MiniEcoBotVisor mood={snapshot.state} pose={resolveEcoBotVisorPose(snapshot)} />
            </button>

            <textarea
              ref={inputRef}
              className="ecobot-floating-input"
              data-testid="ecobot-chat-input"
              dir="auto"
              rows={1}
              value={draft}
              onChange={(event) => handleDraftChange(event.target.value)}
              onKeyDown={onKeyDownInput}
              onFocus={() => onComposerFocusChange?.(true)}
              onBlur={() => onComposerFocusChange?.(false)}
              placeholder={e.ebAskPlaceholder}
              aria-label={e.ebMessageLabel}
            />

            <div className="ecobot-floating-controls">
              <GroupedModelPicker
                activeProviderId={snapshot.config.provider}
                {...(snapshot.config.activeConnectionId !== undefined
                  ? { activeConnectionId: snapshot.config.activeConnectionId }
                  : {})}
                activeModel={snapshot.config.model}
                disabled={false}
                onOpenSettings={onOpenSettings}
              />

              {mode === 'composer' ? (
                <button
                  type="button"
                  className="ecobot-icon-btn"
                  title={e.ebMinimizeChat}
                  aria-label={e.ebMinimizeChat}
                  data-testid="ecobot-minimize-btn"
                  onClick={() => onModeChange('peeking')}
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M4 6.2L8 10.2L12 6.2"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              ) : null}

              {isRunning ? (
                <button
                  type="button"
                  className="ecobot-circle-btn is-stop"
                  data-testid="ecobot-stop-btn"
                  aria-label={e.ebStop}
                  title={e.ebStop}
                  onClick={onStop}
                >
                  <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                    <rect x="2" y="2" width="8" height="8" rx="1.8" fill="currentColor" />
                  </svg>
                </button>
              ) : (
                <button
                  type="button"
                  className="ecobot-circle-btn is-send"
                  data-testid="ecobot-send-btn"
                  aria-label={p.ebSendMsg}
                  title={p.ebSendMsg}
                  disabled={draft.trim().length === 0}
                  onClick={submitDraft}
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M8 12.6V3.4M8 3.4L4.2 7.2M8 3.4L11.8 7.2"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
