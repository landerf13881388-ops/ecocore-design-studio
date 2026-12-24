import { describe, expect, it } from 'vitest';
import {
  buildChapterScript,
  chooseNextChapter,
  computeEcoBotGazeOffset,
  drawNextPlayfulScene,
  ECOBOT_PLAYFUL_AFTER_MS,
  ECOBOT_SLEEPY_AFTER_MS,
  pickSceneDurationMs,
  planNextIdleStep,
  PLAYFUL_SCENES,
  resolveEcoBotIdlePhase,
  type IdleBagState,
} from './ecobot-idle-mood';

describe('ecobot-idle-mood chaptered routine engine', () => {
  it('resolves presence, playful, and sleepy phases based on bot and app idle durations', () => {
    expect(resolveEcoBotIdlePhase(0, 0)).toBe('presence');
    expect(resolveEcoBotIdlePhase(ECOBOT_PLAYFUL_AFTER_MS - 1, 5_000)).toBe('presence');
    expect(resolveEcoBotIdlePhase(ECOBOT_PLAYFUL_AFTER_MS, 5_000)).toBe('playful');
    expect(resolveEcoBotIdlePhase(ECOBOT_SLEEPY_AFTER_MS + 60_000, 10_000)).toBe('playful');
    expect(resolveEcoBotIdlePhase(ECOBOT_SLEEPY_AFTER_MS, ECOBOT_SLEEPY_AFTER_MS)).toBe('sleepy');
  });

  it('gives every animation its full duration without cutting off near the sleepy threshold', () => {
    const nearSleepy = planNextIdleStep(
      {
        botIdleMs: ECOBOT_SLEEPY_AFTER_MS - 2_000,
        appIdleMs: ECOBOT_SLEEPY_AFTER_MS - 2_000,
        recentActivityScore: 0,
        currentScene: 'calm',
        bag: { queue: [], last: null, lastChapter: 'companion', chapterQueue: ['tetris'] },
        chainCount: 0,
        sleepyCount: 0,
      },
      () => 0.5,
    );
    expect(nearSleepy.scene).toBe('tetris');
    // Must NEVER be truncated down to 4_000ms!
    expect(nearSleepy.durationMs).toBeGreaterThanOrEqual(30_000);
  });

  it('snaps loader duration to exact multiples of its 2.8s sweep cycle', () => {
    const speed = 1.0;
    const d = pickSceneDurationMs('loader', () => 0.2, { speed, dir: 1 });
    expect(d % Math.round(2800 * speed)).toBe(0);
    expect(d).toBeGreaterThanOrEqual(11_200);
  });

  it('builds coherent routine chapters and avoids repeating the same chapter back-to-back', () => {
    let seed = 42;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };

    let lastChapter: 'companion' | 'chill' | 'play' | 'winddown' | null = null;
    for (let i = 0; i < 30; i++) {
      const ch = chooseNextChapter(lastChapter, 0.2, rand);
      if (lastChapter !== null) expect(ch).not.toBe(lastChapter);
      lastChapter = ch;
    }

    const winddown = buildChapterScript('winddown', null, () => 0.2);
    expect(winddown[0]).toBe('bored');
    expect(winddown[winddown.length - 1]).toBe('sleep');
    expect(winddown).toContain('drowsy');

    const play = buildChapterScript('play', 'tetris', () => 0.1);
    expect(play[0]).toBe('pong');

    const chill = buildChapterScript('chill', null, () => 0.1);
    expect(chill[0]).toBe('music');
  });

  it('follows full chapter scripts and rests calmly between chapters', () => {
    const step1 = planNextIdleStep(
      {
        botIdleMs: ECOBOT_PLAYFUL_AFTER_MS + 10_000,
        appIdleMs: 10_000,
        recentActivityScore: 0.1,
        currentScene: 'calm',
        bag: { queue: [], last: null, lastChapter: null, chapterQueue: [] },
        chainCount: 0,
        sleepyCount: 0,
      },
      () => 0.85,
    );
    expect(PLAYFUL_SCENES.includes(step1.scene) || step1.scene === 'peek').toBe(true);

    // Explicitly step through a queued chapter -> rest
    const gameStep = planNextIdleStep(
      {
        botIdleMs: ECOBOT_PLAYFUL_AFTER_MS + 10_000,
        appIdleMs: 10_000,
        recentActivityScore: 0.1,
        currentScene: 'calm',
        bag: { queue: [], last: null, lastChapter: 'play', chapterQueue: ['tetris', 'wink'] },
        chainCount: 0,
        sleepyCount: 0,
      },
      () => 0.5,
    );
    expect(gameStep.scene).toBe('tetris');
    expect(gameStep.durationMs).toBeGreaterThanOrEqual(30_000);

    const outroStep = planNextIdleStep(
      {
        botIdleMs: ECOBOT_PLAYFUL_AFTER_MS + 45_000,
        appIdleMs: 45_000,
        recentActivityScore: 0.1,
        currentScene: gameStep.scene,
        bag: gameStep.nextBag,
        chainCount: gameStep.nextChainCount,
        sleepyCount: 0,
        needsRest: gameStep.nextNeedsRest,
      },
      () => 0.5,
    );
    expect(outroStep.scene).toBe('wink');
    expect(outroStep.nextNeedsRest).toBe(true);

    const restStep = planNextIdleStep(
      {
        botIdleMs: ECOBOT_PLAYFUL_AFTER_MS + 48_000,
        appIdleMs: 48_000,
        recentActivityScore: 0.1,
        currentScene: outroStep.scene,
        bag: outroStep.nextBag,
        chainCount: outroStep.nextChainCount,
        sleepyCount: 0,
        needsRest: outroStep.nextNeedsRest,
      },
      () => 0.5,
    );
    expect(restStep.scene).toBe('calm');
    expect(restStep.durationMs).toBeGreaterThanOrEqual(24_000);
  });

  it('keeps wind-down strictly ordered (bored -> optional pout -> drowsy -> steady sleep)', () => {
    let ctx = {
      botIdleMs: ECOBOT_SLEEPY_AFTER_MS + 10_000,
      appIdleMs: ECOBOT_SLEEPY_AFTER_MS + 10_000,
      recentActivityScore: 0,
      currentScene: 'calm' as const,
      bag: { queue: [], last: null, lastChapter: null, chapterQueue: [] } as IdleBagState,
      chainCount: 0,
      sleepyCount: 0,
      needsRest: false,
    };
    const trace: string[] = [];
    for (let i = 0; i < 6; i++) {
      const next = planNextIdleStep(ctx, () => 0.3);
      trace.push(next.scene);
      ctx = {
        ...ctx,
        currentScene: next.scene as typeof ctx.currentScene,
        bag: next.nextBag,
        sleepyCount: next.nextSleepyCount,
      };
    }
    expect(trace[0]).toBe('bored');
    expect(trace).toContain('drowsy');
    expect(trace[trace.length - 1]).toBe('sleep');
  });

  it('never jumps directly from any sleepy scene into a playful game when activity resumes', () => {
    const sleepyScenes = ['bored', 'drowsy', 'sleep', 'pout'] as const;
    for (const s of sleepyScenes) {
      const next = planNextIdleStep(
        {
          botIdleMs: ECOBOT_SLEEPY_AFTER_MS + 30_000,
          appIdleMs: 500,
          recentActivityScore: 0.2,
          currentScene: s,
          bag: { queue: [], last: null, lastChapter: 'winddown', chapterQueue: ['sleep'] },
          chainCount: 0,
          sleepyCount: 4,
        },
        () => 0.5,
      );
      expect(PLAYFUL_SCENES).not.toContain(next.scene);
      expect(next.scene).toBe(s === 'sleep' ? 'drowsy' : 'calm');
      expect(next.nextBag.chapterQueue).toEqual([]);
    }
  });

  it('supports backwards-compatible weighted draws including music', () => {
    const draw = drawNextPlayfulScene({ queue: [], last: null }, () => 0.5, 0);
    expect(PLAYFUL_SCENES).toContain(draw.scene);
    expect(PLAYFUL_SCENES).toContain('music');
  });

  it('clamps pointer gaze offsets within tiny subtle monitor bounds', () => {
    expect(computeEcoBotGazeOffset(500, 500, 500, 500, 1440, 900)).toEqual({ x: 0, y: 0 });
    expect(computeEcoBotGazeOffset(5000, -5000, 500, 500, 1440, 900)).toEqual({ x: 2.8, y: -1.5 });
    expect(computeEcoBotGazeOffset(-5000, 5000, 500, 500, 1440, 900)).toEqual({ x: -2.8, y: 1.5 });
  });
});
