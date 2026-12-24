import { describe, expect, it } from 'vitest';
import { createFrame, createRect, type MotionClip, type NodeMap } from '../engine';
import { resolveInitialEcoMotionPlayheadMs } from './ecomotion-initial-playhead';

function makeNodes(overrides?: { rootOpacity?: number; childOpacity?: number }): NodeMap {
  const root = createFrame({ id: 'root', name: 'Root', parent: null, children: ['calc'] });
  const calc = createFrame({
    id: 'calc',
    name: 'Calculator',
    parent: 'root',
    children: ['display', 'btn'],
    opacity: overrides?.rootOpacity ?? 1,
  });
  const display = createRect({
    id: 'display',
    name: 'Display',
    parent: 'calc',
    opacity: overrides?.childOpacity ?? 1,
  });
  const btn = createRect({
    id: 'btn',
    name: 'Btn',
    parent: 'calc',
    opacity: overrides?.childOpacity ?? 1,
  });
  return { root, calc, display, btn };
}

function makeEntranceClip(durationMs = 450): MotionClip {
  return {
    id: 'clip-popin',
    name: 'calcPopIn · Calculator',
    trigger: 'auto',
    mode: 'once',
    durationMs,
    keyframes: [],
    channelTracks: [
      {
        id: 'tr-op',
        nodeId: 'calc',
        channel: 'opacity',
        keyframes: [
          { id: 'kf-0', timeMs: 0, value: 0, easing: 'ease-out' },
          { id: 'kf-1', timeMs: durationMs, value: 1, easing: 'ease-out' },
        ],
      },
    ],
  };
}

describe('resolveInitialEcoMotionPlayheadMs', () => {
  it('lands at clip duration for root opacity 0 -> 1 entrance clips', () => {
    const nodes = makeNodes();
    expect(resolveInitialEcoMotionPlayheadMs(nodes, 'calc', makeEntranceClip(450), 'forward')).toBe(450);
  });

  it('lands at clip duration when all visible direct children fade in from 0', () => {
    const nodes = makeNodes();
    const clip: MotionClip = {
      id: 'clip-children',
      name: 'Stagger In',
      trigger: 'auto',
      mode: 'once',
      durationMs: 360,
      keyframes: [],
      channelTracks: [
        {
          id: 'tr-display',
          nodeId: 'display',
          channel: 'opacity',
          keyframes: [
            { id: 'k0', timeMs: 0, value: 0, easing: 'ease-out' },
            { id: 'k1', timeMs: 360, value: 1, easing: 'ease-out' },
          ],
        },
        {
          id: 'tr-btn',
          nodeId: 'btn',
          channel: 'opacity',
          keyframes: [
            { id: 'k2', timeMs: 0, value: 0, easing: 'ease-out' },
            { id: 'k3', timeMs: 360, value: 1, easing: 'ease-out' },
          ],
        },
      ],
    };
    expect(resolveInitialEcoMotionPlayheadMs(nodes, 'calc', clip, 'forward')).toBe(360);
  });

  it('falls back to midpoint for 0 -> 1 -> 0 pulse clips', () => {
    const nodes = makeNodes();
    const clip: MotionClip = {
      id: 'clip-pulse',
      name: 'Flash',
      trigger: 'auto',
      mode: 'loop',
      durationMs: 400,
      keyframes: [],
      channelTracks: [
        {
          id: 'tr-op',
          nodeId: 'calc',
          channel: 'opacity',
          keyframes: [
            { id: 'k0', timeMs: 0, value: 0, easing: 'ease-out' },
            { id: 'k1', timeMs: 200, value: 1, easing: 'ease-out' },
            { id: 'k2', timeMs: 400, value: 0, easing: 'ease-out' },
          ],
        },
      ],
    };
    expect(resolveInitialEcoMotionPlayheadMs(nodes, 'calc', clip, 'forward')).toBe(200);
  });

  it('stays at 0ms for normal visible hover/transform clips', () => {
    const nodes = makeNodes();
    const clip: MotionClip = {
      id: 'clip-hover',
      name: 'Hover · Clear',
      trigger: 'hover',
      mode: 'toggle',
      durationMs: 120,
      keyframes: [],
      channelTracks: [
        {
          id: 'tr-y',
          nodeId: 'btn',
          channel: 'y',
          keyframes: [
            { id: 'k0', timeMs: 0, value: 0, easing: 'ease-out' },
            { id: 'k1', timeMs: 120, value: -4, easing: 'ease-out' },
          ],
        },
      ],
    };
    expect(resolveInitialEcoMotionPlayheadMs(nodes, 'calc', clip, 'forward')).toBe(0);
  });

  it('stays at 0ms for exit clips that start visible and fade to 0', () => {
    const nodes = makeNodes();
    const clip: MotionClip = {
      id: 'clip-exit',
      name: 'Fade Out',
      trigger: 'click',
      mode: 'once',
      durationMs: 300,
      keyframes: [],
      channelTracks: [
        {
          id: 'tr-op',
          nodeId: 'calc',
          channel: 'opacity',
          keyframes: [
            { id: 'k0', timeMs: 0, value: 1, easing: 'ease-out' },
            { id: 'k1', timeMs: 300, value: 0, easing: 'ease-out' },
          ],
        },
      ],
    };
    expect(resolveInitialEcoMotionPlayheadMs(nodes, 'calc', clip, 'forward')).toBe(0);
  });

  it('returns 0ms when root is already hidden in Design or clip is undefined', () => {
    const hiddenNodes = makeNodes({ rootOpacity: 0 });
    expect(resolveInitialEcoMotionPlayheadMs(hiddenNodes, 'calc', makeEntranceClip(), 'forward')).toBe(0);
    expect(resolveInitialEcoMotionPlayheadMs(makeNodes(), 'calc', undefined, 'forward')).toBe(0);
    expect(resolveInitialEcoMotionPlayheadMs(makeNodes(), null, makeEntranceClip(), 'forward')).toBe(0);
  });
});
