export type EcoBotIdleScene =
  | 'calm'
  | 'peek'
  | 'wink'
  | 'spark'
  | 'pong'
  | 'tetris'
  | 'doodle'
  | 'music'
  | 'bounce'
  | 'loader'
  | 'bored'
  | 'drowsy'
  | 'sleep'
  | 'pout';

export type EcoBotIdlePhase = 'presence' | 'playful' | 'sleepy';

/**
 * Logical life-like chapters instead of disconnected random scenes:
 * - `companion`: quiet watching alongside your work (calm, peek, tab doodle, loader)
 * - `chill`: relaxed music & zoning-out break (music -> bounce -> calm)
 * - `play`: focused game session (tetris OR pong -> optional wink/spark -> long calm)
 * - `winddown`: gentle emotional progression into sleep (bored -> optional pout -> drowsy -> sleep)
 */
export type EcoBotRoutineChapter = 'companion' | 'chill' | 'play' | 'winddown';

/** Start occasional routine chapters after 2 minutes without interacting with EcoBot. */
export const ECOBOT_PLAYFUL_AFTER_MS = 120_000;
/** Enter wind-down -> sleep after 6 minutes of full workspace inactivity. */
export const ECOBOT_SLEEPY_AFTER_MS = 360_000;

export const PLAYFUL_SCENES: readonly EcoBotIdleScene[] = [
  'pong',
  'tetris',
  'doodle',
  'music',
  'bounce',
  'loader',
];

export const SLEEPY_SCENES: readonly EcoBotIdleScene[] = [
  'bored',
  'drowsy',
  'sleep',
  'pout',
];

export interface IdleBagState {
  /** Recently completed routine chapters (oldest -> newest) so the flow feels varied yet structured. */
  readonly queue: readonly EcoBotIdleScene[];
  readonly last: EcoBotIdleScene | null;
  readonly lastChapter?: EcoBotRoutineChapter | null;
  /** Remaining ordered scenes inside the current chapter. */
  readonly chapterQueue?: readonly EcoBotIdleScene[];
}

export interface IdleSceneVariant {
  /** Multiplier applied to animation durations (`0.8` = brisk, `1.3` = chill). */
  readonly speed: number;
  /** Direction sign (`1` or `-1`) for bounce/sweep variety. */
  readonly dir: 1 | -1;
}

export interface IdlePlanContext {
  readonly botIdleMs: number;
  readonly appIdleMs: number;
  /** 0 = completely still, 1 = actively working/moving on the canvas right now. */
  readonly recentActivityScore: number;
  readonly currentScene: EcoBotIdleScene;
  readonly bag: IdleBagState;
  readonly chainCount: number;
  readonly sleepyCount: number;
  /** True right after a playful chapter or wake-up so EcoBot rests calmly before starting the next chapter. */
  readonly needsRest?: boolean;
}

export interface IdlePlanResult {
  readonly scene: EcoBotIdleScene;
  readonly durationMs: number;
  readonly variant: IdleSceneVariant;
  readonly nextBag: IdleBagState;
  readonly nextChainCount: number;
  readonly nextSleepyCount: number;
  readonly nextNeedsRest: boolean;
}

function randRange(min: number, max: number, rand: () => number): number {
  return Math.round(min + (max - min) * Math.max(0, Math.min(1, rand())));
}

export function resolveEcoBotIdlePhase(
  botIdleMs: number,
  appIdleMs: number,
): EcoBotIdlePhase {
  if (appIdleMs >= ECOBOT_SLEEPY_AFTER_MS && botIdleMs >= ECOBOT_SLEEPY_AFTER_MS) {
    return 'sleepy';
  }
  if (botIdleMs >= ECOBOT_PLAYFUL_AFTER_MS) {
    return 'playful';
  }
  return 'presence';
}

export function isPlayfulScene(scene: EcoBotIdleScene): boolean {
  return PLAYFUL_SCENES.includes(scene);
}

export function isSleepyScene(scene: EcoBotIdleScene): boolean {
  return SLEEPY_SCENES.includes(scene);
}

/**
 * Computes a gentle wake-up step when workspace activity interrupts a sleepy mood,
 * ensuring EcoBot never snaps straight from sleep into a game.
 */
export function resolveWakeFromSleepyTransition(
  currentScene: EcoBotIdleScene,
  rand: () => number = Math.random,
): { readonly scene: EcoBotIdleScene; readonly durationMs: number; readonly nextNeedsRest: boolean } | null {
  if (!isSleepyScene(currentScene)) return null;
  if (currentScene === 'sleep') {
    return {
      scene: 'drowsy',
      durationMs: randRange(3_200, 4_800, rand),
      nextNeedsRest: true,
    };
  }
  return {
    scene: 'calm',
    durationMs: randRange(60_000, 115_000, rand),
    nextNeedsRest: true,
  };
}

/**
 * Subtle per-run tempo & direction variance so repeated scenes never look copy-pasted.
 */
export function pickSceneVariant(
  _scene: EcoBotIdleScene,
  rand: () => number = Math.random,
): IdleSceneVariant {
  const speed = Math.round((0.82 + rand() * 0.44) * 100) / 100;
  const dir: 1 | -1 = rand() < 0.5 ? 1 : -1;
  return { speed, dir };
}

/**
 * Full, satisfying durations so NO animation ever feels cut off halfway.
 * `loader` snaps to exact multiples of its 2.8s CSS sweep so the bar always finishes cleanly.
 */
export function pickSceneDurationMs(
  scene: EcoBotIdleScene,
  rand: () => number = Math.random,
  variant: IdleSceneVariant = { speed: 1, dir: 1 },
): number {
  switch (scene) {
    case 'tetris':
      return randRange(30_000, 52_000, rand);
    case 'pong':
      return randRange(22_000, 40_000, rand);
    case 'music':
      return randRange(24_000, 44_000, rand);
    case 'doodle':
      return randRange(14_000, 24_000, rand);
    case 'bounce':
      return randRange(12_000, 22_000, rand);
    case 'loader': {
      const cycleMs = Math.round(2800 * variant.speed);
      const cycles = rand() < 0.55 ? 4 : 5;
      return cycleMs * cycles;
    }
    case 'peek':
      return randRange(2_800, 4_600, rand);
    case 'wink':
    case 'spark':
      return randRange(1_800, 2_600, rand);
    case 'bored':
      return randRange(20_000, 36_000, rand);
    case 'pout':
      return randRange(14_000, 24_000, rand);
    case 'drowsy':
      return randRange(15_000, 26_000, rand);
    case 'sleep':
      return randRange(36_000, 75_000, rand);
    case 'calm':
    default: {
      const r = rand();
      if (r < 0.25) return randRange(24_000, 42_000, rand);
      if (r < 0.78) return randRange(44_000, 82_000, rand);
      return randRange(84_000, 125_000, rand);
    }
  }
}

/**
 * Selects the next logical routine chapter (`companion`, `chill`, or `play`),
 * respecting the user's current activity rhythm and avoiding back-to-back repeats.
 */
export function chooseNextChapter(
  lastChapter: EcoBotRoutineChapter | null | undefined,
  recentActivityScore: number,
  rand: () => number = Math.random,
): EcoBotRoutineChapter {
  const weights: Record<'companion' | 'chill' | 'play', number> =
    recentActivityScore > 0.5
      ? { companion: 60, chill: 26, play: 14 }
      : { companion: 34, chill: 32, play: 34 };

  const all: ('companion' | 'chill' | 'play')[] = ['companion', 'chill', 'play'];
  const pool =
    lastChapter === 'companion' || lastChapter === 'chill' || lastChapter === 'play'
      ? all.filter((c) => c !== lastChapter)
      : all;

  let total = 0;
  for (const c of pool) total += weights[c];
  let roll = Math.max(0, Math.min(0.999999, rand())) * total;
  for (const c of pool) {
    roll -= weights[c];
    if (roll <= 0) return c;
  }
  return pool[pool.length - 1]!;
}

/**
 * Builds a short, coherent sequence of scenes for a chapter — feels intentional
 * like a little companion's mood rather than random unrelated picks.
 */
export function buildChapterScript(
  chapter: EcoBotRoutineChapter,
  lastPlayful: EcoBotIdleScene | null,
  rand: () => number = Math.random,
): readonly EcoBotIdleScene[] {
  switch (chapter) {
    case 'companion': {
      // Looking over your work -> quiet sketch/doodle or sync loader
      const main: EcoBotIdleScene = rand() < 0.68 ? 'doodle' : 'loader';
      return rand() < 0.55 ? ['peek', main] : [main];
    }
    case 'chill': {
      // Headphones vibing session -> optionally zone out to bouncing diamond
      return rand() < 0.35 ? ['music', 'bounce'] : ['music'];
    }
    case 'play': {
      // Pick the game least recently played -> commit to it -> happy closing wink/spark
      const game: EcoBotIdleScene =
        lastPlayful === 'tetris'
          ? 'pong'
          : lastPlayful === 'pong'
            ? 'tetris'
            : rand() < 0.52
              ? 'tetris'
              : 'pong';
      const outro: EcoBotIdleScene = rand() < 0.55 ? 'wink' : 'spark';
      return rand() < 0.42 ? [game, outro] : [game];
    }
    case 'winddown': {
      // Clear emotional progression into deep sleep
      return rand() < 0.42
        ? ['bored', 'pout', 'drowsy', 'sleep']
        : ['bored', 'drowsy', 'sleep'];
    }
  }
}

/**
 * Backwards-compatible weighted playful picker respecting a 2-scene cooldown.
 */
export function drawNextPlayfulScene(
  bag: IdleBagState,
  rand: () => number = Math.random,
  recentActivityScore = 0,
): { readonly scene: EcoBotIdleScene; readonly nextBag: IdleBagState } {
  const chapter = chooseNextChapter(bag.lastChapter, recentActivityScore, rand);
  const script = buildChapterScript(chapter, bag.last, rand);
  const playful = script.find((s) => isPlayfulScene(s)) ?? 'doodle';
  const nextHistory = [...bag.queue.slice(-2), playful];
  return {
    scene: playful,
    nextBag: { queue: nextHistory, last: playful, lastChapter: chapter, chapterQueue: [] },
  };
}

/**
 * Chaptered, unhurried idle routine planner.
 * Never truncates active scenes to hit a phase boundary — every animation finishes
 * its full natural duration before moving smoothly to the next step.
 */
export function planNextIdleStep(
  ctx: IdlePlanContext,
  rand: () => number = Math.random,
): IdlePlanResult {
  const phase = resolveEcoBotIdlePhase(ctx.botIdleMs, ctx.appIdleMs);

  // Hard guard: never jump directly from any sleepy mood into a game or quirk.
  if (phase !== 'sleepy' && isSleepyScene(ctx.currentScene)) {
    const wake = resolveWakeFromSleepyTransition(ctx.currentScene, rand)!;
    return {
      scene: wake.scene,
      durationMs: wake.durationMs,
      variant: pickSceneVariant(wake.scene, rand),
      nextBag: { ...ctx.bag, chapterQueue: [] },
      nextChainCount: 0,
      nextSleepyCount: 0,
      nextNeedsRest: wake.nextNeedsRest,
    };
  }

  // Presence phase (0–2 min): calm watching with occasional brief peek & rare wink/spark
  if (phase === 'presence') {
    const busy = ctx.recentActivityScore > 0.45;
    let scene: EcoBotIdleScene = 'calm';
    if (ctx.currentScene === 'calm') {
      const r = rand();
      if (r < (busy ? 0.3 : 0.18)) scene = 'peek';
      else if (r < (busy ? 0.34 : 0.21)) scene = 'wink';
      else if (r < (busy ? 0.36 : 0.23)) scene = 'spark';
    }
    const variant = pickSceneVariant(scene, rand);
    // Keep full natural duration for peek/wink/spark; only bound calm wait by phase boundary
    const maxPresenceWait = Math.max(8_000, ECOBOT_PLAYFUL_AFTER_MS - ctx.botIdleMs);
    const durationMs =
      scene === 'calm'
        ? Math.min(randRange(busy ? 20_000 : 28_000, busy ? 48_000 : 68_000, rand), maxPresenceWait)
        : pickSceneDurationMs(scene, rand, variant);
    return {
      scene,
      durationMs,
      variant,
      nextBag: { ...ctx.bag, chapterQueue: [] },
      nextChainCount: 0,
      nextSleepyCount: 0,
      nextNeedsRest: false,
    };
  }

  // Sleepy phase (6m+ full workspace inactivity): logical wind-down arc -> deep steady sleep
  if (phase === 'sleepy') {
    if (ctx.currentScene === 'sleep') {
      // Stay peacefully asleep (occasional very rare drowsy stir, never back to bored/pout randomly)
      const stir = rand() < 0.12 ? 'drowsy' : 'sleep';
      const variant = pickSceneVariant(stir, rand);
      return {
        scene: stir,
        durationMs: pickSceneDurationMs(stir, rand, variant),
        variant,
        nextBag: { ...ctx.bag, lastChapter: 'winddown', chapterQueue: stir === 'drowsy' ? ['sleep'] : [] },
        nextChainCount: 0,
        nextSleepyCount: ctx.sleepyCount + 1,
        nextNeedsRest: false,
      };
    }

    const pendingSleep = ctx.bag.chapterQueue ?? [];
    if (ctx.bag.lastChapter === 'winddown' && pendingSleep.length > 0) {
      const [nextScene, ...rest] = pendingSleep;
      const variant = pickSceneVariant(nextScene!, rand);
      return {
        scene: nextScene!,
        durationMs: pickSceneDurationMs(nextScene!, rand, variant),
        variant,
        nextBag: { ...ctx.bag, lastChapter: 'winddown', chapterQueue: rest },
        nextChainCount: 0,
        nextSleepyCount: ctx.sleepyCount + 1,
        nextNeedsRest: false,
      };
    }

    // Start a fresh wind-down script (bored -> optional pout -> drowsy -> sleep)
    const script = buildChapterScript('winddown', ctx.bag.last, rand);
    const [first, ...rest] = script;
    const variant = pickSceneVariant(first!, rand);
    return {
      scene: first!,
      durationMs: pickSceneDurationMs(first!, rand, variant),
      variant,
      nextBag: { ...ctx.bag, lastChapter: 'winddown', chapterQueue: rest },
      nextChainCount: 0,
      nextSleepyCount: ctx.sleepyCount + 1,
      nextNeedsRest: false,
    };
  }

  // Playful phase: follow coherent chapter scripts with generous calm rests between chapters.
  const queued = ctx.bag.chapterQueue ?? [];
  if (queued.length > 0) {
    const [nextScene, ...rest] = queued;
    const variant = pickSceneVariant(nextScene!, rand);
    const nextHistory = isPlayfulScene(nextScene!)
      ? [...ctx.bag.queue.slice(-2), nextScene!]
      : ctx.bag.queue;
    return {
      scene: nextScene!,
      durationMs: pickSceneDurationMs(nextScene!, rand, variant),
      variant,
      nextBag: {
        queue: nextHistory,
        last: isPlayfulScene(nextScene!) ? nextScene! : ctx.bag.last,
        lastChapter: ctx.bag.lastChapter ?? null,
        chapterQueue: rest,
      },
      nextChainCount: ctx.chainCount + 1,
      nextSleepyCount: 0,
      nextNeedsRest: rest.length === 0,
    };
  }

  // End of a chapter or post-wake rest -> always enjoy a long, peaceful calm stretch first!
  if (ctx.needsRest || isPlayfulScene(ctx.currentScene)) {
    const variant = pickSceneVariant('calm', rand);
    return {
      scene: 'calm',
      durationMs:
        ctx.currentScene === 'drowsy'
          ? randRange(60_000, 115_000, rand)
          : pickSceneDurationMs('calm', rand, variant),
      variant,
      nextBag: { ...ctx.bag, chapterQueue: [] },
      nextChainCount: 0,
      nextSleepyCount: 0,
      nextNeedsRest: false,
    };
  }

  // Occasionally keep resting quietly before beginning the next chapter
  if (ctx.currentScene === 'calm' && rand() < (ctx.recentActivityScore > 0.55 ? 0.5 : 0.3)) {
    const variant = pickSceneVariant('calm', rand);
    return {
      scene: 'calm',
      durationMs: randRange(24_000, 52_000, rand),
      variant,
      nextBag: { ...ctx.bag, chapterQueue: [] },
      nextChainCount: 0,
      nextSleepyCount: 0,
      nextNeedsRest: false,
    };
  }

  // Begin the next logical routine chapter (`companion`, `chill`, or `play`)!
  const chapter = chooseNextChapter(ctx.bag.lastChapter, ctx.recentActivityScore, rand);
  const script = buildChapterScript(chapter, ctx.bag.last, rand);
  const [first, ...rest] = script;
  const variant = pickSceneVariant(first!, rand);
  const nextHistory = isPlayfulScene(first!)
    ? [...ctx.bag.queue.slice(-2), first!]
    : ctx.bag.queue;

  return {
    scene: first!,
    durationMs: pickSceneDurationMs(first!, rand, variant),
    variant,
    nextBag: {
      queue: nextHistory,
      last: isPlayfulScene(first!) ? first! : ctx.bag.last,
      lastChapter: chapter,
      chapterQueue: rest,
    },
    nextChainCount: 0,
    nextSleepyCount: 0,
    nextNeedsRest: rest.length === 0,
  };
}

/**
 * Maps a viewport pointer coordinate relative to the visor center into a
 * gentle clamped SVG gaze offset (`translate(x, y)` in viewBox pixels).
 */
export function computeEcoBotGazeOffset(
  pointerX: number,
  pointerY: number,
  originX: number,
  originY: number,
  viewportWidth: number,
  viewportHeight: number,
): { readonly x: number; readonly y: number } {
  const halfW = Math.max(120, viewportWidth * 0.45);
  const halfH = Math.max(120, viewportHeight * 0.45);
  const nx = Math.max(-1, Math.min(1, (pointerX - originX) / halfW));
  const ny = Math.max(-1, Math.min(1, (pointerY - originY) / halfH));
  return {
    x: Math.round(nx * 2.8 * 100) / 100,
    y: Math.round(ny * 1.5 * 100) / 100,
  };
}
