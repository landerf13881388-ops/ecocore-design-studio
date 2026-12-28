import { Channel, invoke } from '@tauri-apps/api/core';
import { nativeHttpRequest } from './native-http';
import { isTauriRuntime } from './native-project-file';

export interface AvailableAppUpdate {
  readonly version: string;
  readonly tagName: string;
  readonly releaseUrl: string;
  readonly installerUrl: string;
  readonly installerFileName: string;
  readonly publishedAt: string | null;
  readonly releaseNotes: string | null;
}

export interface ReleaseSummary {
  readonly version: string;
  readonly tagName: string;
  readonly releaseUrl: string;
  readonly publishedAt: string | null;
  readonly releaseNotes: string | null;
}

export type ReleaseNotesBlock =
  | { readonly kind: 'heading'; readonly text: string }
  | { readonly kind: 'list'; readonly items: readonly string[] }
  | { readonly kind: 'paragraph'; readonly text: string };

export type UpdateDownloadEvent =
  | { readonly kind: 'progress'; readonly downloaded: number; readonly total: number | null }
  | { readonly kind: 'launching' };

export type UpdateInstallPhase = 'idle' | 'downloading' | 'launching' | 'error';

export interface UpdateInstallState {
  readonly phase: UpdateInstallPhase;
  readonly update: AvailableAppUpdate | null;
  readonly progressPct: number | null;
  readonly errorMsg: string | null;
}

interface GitHubReleaseAsset {
  readonly name?: unknown;
  readonly browser_download_url?: unknown;
}

interface GitHubReleaseEntry {
  readonly tag_name?: unknown;
  readonly draft?: unknown;
  readonly prerelease?: unknown;
  readonly html_url?: unknown;
  readonly published_at?: unknown;
  readonly body?: unknown;
  readonly assets?: unknown;
}

interface ParsedVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly pre: readonly string[];
}

function parseVersion(raw: string): ParsedVersion | null {
  const cleaned = raw.trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(cleaned);
  if (match === null) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return null;
  }
  const pre = match[4] ? match[4].split('.').filter((part) => part.length > 0) : [];
  return { major, minor, patch, pre };
}

/**
 * Compares two semver-like version tags (`v0.2.0`, `0.1.0-beta.2`, etc.).
 * Returns >0 when `a` is newer than `b`, <0 when older, 0 when equal.
 */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (left === null || right === null) return 0;

  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  if (left.patch !== right.patch) return left.patch - right.patch;

  if (left.pre.length === 0 && right.pre.length === 0) return 0;
  if (left.pre.length === 0) return 1;
  if (right.pre.length === 0) return -1;

  const count = Math.max(left.pre.length, right.pre.length);
  for (let i = 0; i < count; i += 1) {
    const l = left.pre[i];
    const r = right.pre[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const lNum = /^\d+$/.test(l);
    const rNum = /^\d+$/.test(r);
    if (lNum && rNum) {
      const diff = Number(l) - Number(r);
      if (diff !== 0) return diff;
    } else if (lNum !== rNum) {
      return lNum ? -1 : 1;
    } else {
      const cmp = l.localeCompare(r);
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

function pickWindowsInstallerAsset(
  assets: unknown,
): { readonly url: string; readonly fileName: string } | null {
  if (!Array.isArray(assets)) return null;
  const candidates: Array<{ url: string; fileName: string; score: number }> = [];
  for (const item of assets as readonly GitHubReleaseAsset[]) {
    if (typeof item?.name !== 'string' || typeof item?.browser_download_url !== 'string') continue;
    const lowerName = item.name.toLowerCase();
    if (!lowerName.endsWith('.exe')) continue;
    if (!item.browser_download_url.startsWith('https://')) continue;
    let score = 1;
    if (lowerName.includes('setup') || lowerName.includes('nsis')) score += 2;
    if (lowerName.includes('x64')) score += 1;
    candidates.push({ url: item.browser_download_url, fileName: item.name, score });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  const top = candidates[0];
  if (top === undefined) return null;
  return { url: top.url, fileName: top.fileName };
}

const MAX_RELEASE_NOTES_CHARS = 4_000;

export function normalizeReleaseNotes(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (normalized.length === 0) return null;
  if (normalized.length <= MAX_RELEASE_NOTES_CHARS) return normalized;
  return `${normalized.slice(0, MAX_RELEASE_NOTES_CHARS - 1).trimEnd()}…`;
}

export function parseReleaseNotesBlocks(notes: string): readonly ReleaseNotesBlock[] {
  const blocks: ReleaseNotesBlock[] = [];
  const lines = notes.replace(/\r\n?/g, '\n').split('\n');
  let listItems: string[] = [];

  const flushList = () => {
    if (listItems.length > 0) {
      blocks.push({ kind: 'list', items: listItems });
      listItems = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0) {
      flushList();
      continue;
    }
    const headingMatch = /^#{1,4}\s+(.+)$/.exec(line);
    if (headingMatch?.[1]) {
      flushList();
      blocks.push({ kind: 'heading', text: headingMatch[1].trim() });
      continue;
    }
    const bulletMatch = /^[-*•]\s+(.+)$/.exec(line);
    if (bulletMatch?.[1]) {
      listItems.push(bulletMatch[1].trim());
      continue;
    }
    flushList();
    blocks.push({ kind: 'paragraph', text: line });
  }
  flushList();
  return blocks;
}

export function formatReleaseDate(iso: string | null): string | null {
  if (iso === null || iso.trim().length === 0) return null;
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/**
 * Picks the highest newer non-draft GitHub release (including prereleases so
 * beta updates surface automatically) that ships a Windows `.exe` installer.
 */
export function selectAvailableUpdate(
  payload: unknown,
  currentVersion: string,
): AvailableAppUpdate | null {
  const entries: readonly GitHubReleaseEntry[] = Array.isArray(payload)
    ? payload
    : payload !== null && typeof payload === 'object'
      ? [payload as GitHubReleaseEntry]
      : [];

  let best: AvailableAppUpdate | null = null;
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue;
    if (entry.draft === true) continue;
    if (typeof entry.tag_name !== 'string') continue;
    const tag = entry.tag_name.trim();
    if (parseVersion(tag) === null) continue;
    if (compareVersions(tag, currentVersion) <= 0) continue;
    const asset = pickWindowsInstallerAsset(entry.assets);
    if (asset === null) continue;
    const releaseUrl =
      typeof entry.html_url === 'string' && entry.html_url.startsWith('https://')
        ? entry.html_url
        : asset.url;
    const normalizedVersion = tag.replace(/^v/i, '');
    if (best === null || compareVersions(tag, best.tagName) > 0) {
      best = {
        version: normalizedVersion,
        tagName: tag,
        releaseUrl,
        installerUrl: asset.url,
        installerFileName: asset.fileName,
        publishedAt: typeof entry.published_at === 'string' ? entry.published_at : null,
        releaseNotes: normalizeReleaseNotes(entry.body),
      };
    }
  }
  return best;
}

/**
 * Finds the release matching `currentVersion` (or the latest non-draft release
 * if none matches exactly) so Settings -> About can display What's new even
 * when the app is already up to date.
 */
export function selectCurrentReleaseSummary(
  payload: unknown,
  currentVersion: string,
): ReleaseSummary | null {
  const entries: readonly GitHubReleaseEntry[] = Array.isArray(payload)
    ? payload
    : payload !== null && typeof payload === 'object'
      ? [payload as GitHubReleaseEntry]
      : [];

  let exactMatch: ReleaseSummary | null = null;
  let newest: ReleaseSummary | null = null;

  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue;
    if (entry.draft === true) continue;
    if (typeof entry.tag_name !== 'string') continue;
    const tag = entry.tag_name.trim();
    if (parseVersion(tag) === null) continue;
    const summary: ReleaseSummary = {
      version: tag.replace(/^v/i, ''),
      tagName: tag,
      releaseUrl:
        typeof entry.html_url === 'string' && entry.html_url.startsWith('https://')
          ? entry.html_url
          : `https://github.com/${DEFAULT_UPDATE_REPOSITORY}/releases`,
      publishedAt: typeof entry.published_at === 'string' ? entry.published_at : null,
      releaseNotes: normalizeReleaseNotes(entry.body),
    };
    if (compareVersions(tag, currentVersion) === 0) {
      exactMatch = summary;
      break;
    }
    if (newest === null || compareVersions(tag, newest.tagName) > 0) {
      newest = summary;
    }
  }
  return exactMatch ?? newest;
}

export const DEFAULT_UPDATE_REPOSITORY = 'landerf13881388-ops/ecocore-design-studio';
export const UPDATE_AVAILABLE_EVENT = 'ecocore:update-available';

let lastAvailableUpdate: AvailableAppUpdate | null = null;
let lastReleaseSummary: ReleaseSummary | null = null;

export function getLastAvailableUpdate(): AvailableAppUpdate | null {
  return lastAvailableUpdate;
}

export function getLastReleaseSummary(): ReleaseSummary | null {
  return lastReleaseSummary;
}

export function broadcastAvailableUpdate(update: AvailableAppUpdate | null): void {
  lastAvailableUpdate = update;
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<AvailableAppUpdate | null>(UPDATE_AVAILABLE_EVENT, { detail: update }),
  );
}

export function readCurrentAppVersion(): string {
  const envVersion = import.meta.env?.VITE_APP_VERSION;
  if (typeof envVersion === 'string' && envVersion.trim().length > 0) {
    return envVersion.trim().replace(/^v/i, '');
  }
  if (typeof __ECOCORE_APP_VERSION__ === 'string' && __ECOCORE_APP_VERSION__.trim().length > 0) {
    return __ECOCORE_APP_VERSION__.trim().replace(/^v/i, '');
  }
  return '0.1.0';
}

export function readUpdateRepository(): string {
  const repo = import.meta.env?.VITE_GITHUB_REPO;
  if (typeof repo === 'string') {
    const trimmed = repo.trim();
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) {
      return trimmed;
    }
  }
  return DEFAULT_UPDATE_REPOSITORY;
}

export async function checkForAppUpdate(options?: {
  readonly repository?: string | null;
  readonly currentVersion?: string;
}): Promise<AvailableAppUpdate | null> {
  if (!isTauriRuntime()) return null;
  const repository = options?.repository ?? readUpdateRepository();
  if (repository === null || repository.trim().length === 0) {
    throw new Error('Update repository is not configured.');
  }
  const currentVersion = options?.currentVersion ?? readCurrentAppVersion();
  const url = `https://api.github.com/repos/${repository}/releases?per_page=8`;

  const response = await nativeHttpRequest({
    url,
    method: 'GET',
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'EcoCore-Design-Studio',
    },
    timeoutMs: 15_000,
  });
  if (!response.ok) {
    throw new Error(`GitHub API returned HTTP ${response.status} for ${repository}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(response.body);
  } catch {
    throw new Error('GitHub returned an invalid releases response.');
  }
  const found = selectAvailableUpdate(data, currentVersion);
  lastAvailableUpdate = found;
  lastReleaseSummary = selectCurrentReleaseSummary(data, currentVersion);
  return found;
}

export async function downloadAndInstallUpdate(
  update: AvailableAppUpdate,
  onEvent: (event: UpdateDownloadEvent) => void,
): Promise<void> {
  const channel = new Channel<UpdateDownloadEvent>(onEvent);
  await invoke('native_download_and_launch_installer', {
    url: update.installerUrl,
    fileName: update.installerFileName,
    onEvent: channel,
  });
}

export async function launchDownloadedInstaller(update: AvailableAppUpdate): Promise<boolean> {
  return await invoke<boolean>('native_launch_downloaded_installer', {
    fileName: update.installerFileName,
  });
}

export async function openExternalUpdateUrl(url: string): Promise<void> {
  if (!url.startsWith('https://')) return;
  if (isTauriRuntime()) {
    await invoke('native_open_url', { url });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export async function cleanupStaleUpdateFiles(): Promise<number> {
  if (!isTauriRuntime()) return 0;
  try {
    return await invoke<number>('native_cleanup_update_temp');
  } catch {
    return 0;
  }
}

function formatUpdateError(error: unknown): string {
  if (typeof error === 'string' && error.trim().length > 0) return error.trim();
  if (error instanceof Error && error.message.trim().length > 0) return error.message.trim();
  return 'Update download failed.';
}

export interface UpdateInstallCoordinator {
  readonly getState: () => UpdateInstallState;
  readonly subscribe: (listener: (state: UpdateInstallState) => void) => () => void;
  readonly startInstall: (update: AvailableAppUpdate) => Promise<void>;
  readonly relaunchInstall: (update: AvailableAppUpdate) => Promise<void>;
  readonly resetError: () => void;
}

const IDLE_INSTALL_STATE: UpdateInstallState = {
  phase: 'idle',
  update: null,
  progressPct: null,
  errorMsg: null,
};

/**
 * Single-flight coordinator ensuring only one installer download/launch can
 * run at a time across every UI surface (Settings, UpdateBadge, What's New).
 */
export function createUpdateInstallCoordinator(
  runDownload: (
    update: AvailableAppUpdate,
    onEvent: (event: UpdateDownloadEvent) => void,
  ) => Promise<void>,
  runRelaunch: (update: AvailableAppUpdate) => Promise<boolean> = launchDownloadedInstaller,
): UpdateInstallCoordinator {
  let state: UpdateInstallState = IDLE_INSTALL_STATE;
  let activePromise: Promise<void> | null = null;
  const listeners = new Set<(next: UpdateInstallState) => void>();

  const setState = (next: UpdateInstallState): void => {
    state = next;
    for (const listener of listeners) {
      listener(state);
    }
  };

  const startInstall = (update: AvailableAppUpdate): Promise<void> => {
    if (activePromise !== null) return activePromise;
    if (state.phase === 'launching' && state.update?.tagName === update.tagName) {
      return Promise.resolve();
    }
    broadcastAvailableUpdate(update);
    setState({
      phase: 'downloading',
      update,
      progressPct: 0,
      errorMsg: null,
    });

    const task = (async () => {
      try {
        await runDownload(update, (event) => {
          if (event.kind === 'progress') {
            const progressPct =
              event.total !== null && event.total > 0
                ? Math.min(100, Math.round((event.downloaded / event.total) * 100))
                : null;
            setState({
              phase: 'downloading',
              update,
              progressPct,
              errorMsg: null,
            });
          } else if (event.kind === 'launching') {
            setState({
              phase: 'launching',
              update,
              progressPct: 100,
              errorMsg: null,
            });
          }
        });
        setState({
          phase: 'launching',
          update,
          progressPct: 100,
          errorMsg: null,
        });
      } catch (error) {
        setState({
          phase: 'error',
          update,
          progressPct: null,
          errorMsg: formatUpdateError(error),
        });
      } finally {
        activePromise = null;
      }
    })();

    activePromise = task;
    return task;
  };

  const relaunchInstall = (update: AvailableAppUpdate): Promise<void> => {
    if (activePromise !== null) return activePromise;
    const task = (async () => {
      let relaunched = false;
      try {
        relaunched = await runRelaunch(update);
      } catch (error) {
        setState({
          phase: 'error',
          update,
          progressPct: null,
          errorMsg: formatUpdateError(error),
        });
        return;
      }
      if (relaunched) {
        setState({
          phase: 'launching',
          update,
          progressPct: 100,
          errorMsg: null,
        });
      } else {
        // Cached installer is gone; reset phase so startInstall downloads cleanly.
        activePromise = null;
        setState(IDLE_INSTALL_STATE);
        await startInstall(update);
      }
    })().finally(() => {
      activePromise = null;
    });

    activePromise = task;
    return task;
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    startInstall,
    relaunchInstall,
    resetError: () => {
      if (state.phase === 'error') {
        setState(IDLE_INSTALL_STATE);
      }
    },
  };
}

const sharedInstallCoordinator = createUpdateInstallCoordinator(
  downloadAndInstallUpdate,
  launchDownloadedInstaller,
);

export function getUpdateInstallState(): UpdateInstallState {
  return sharedInstallCoordinator.getState();
}

export function subscribeUpdateInstallState(
  listener: (state: UpdateInstallState) => void,
): () => void {
  return sharedInstallCoordinator.subscribe(listener);
}

export function startSharedUpdateInstall(update: AvailableAppUpdate): Promise<void> {
  return sharedInstallCoordinator.startInstall(update);
}

export function relaunchSharedUpdateInstall(update: AvailableAppUpdate): Promise<void> {
  return sharedInstallCoordinator.relaunchInstall(update);
}

export function resetSharedUpdateInstallError(): void {
  sharedInstallCoordinator.resetError();
}
