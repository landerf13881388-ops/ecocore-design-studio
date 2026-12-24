// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_WORKSPACE_BACKGROUND,
  WORKSPACE_BACKGROUNDS,
  WORKSPACE_BACKGROUND_ORDER,
  isWorkspaceBackgroundId,
  loadWorkspaceBackground,
  storeWorkspaceBackground,
} from './workspace-theme';

afterEach(() => {
  window.localStorage.clear();
});

describe('workspace background themes', () => {
  it('exposes a spec with color and artboard outline for every id', () => {
    for (const id of WORKSPACE_BACKGROUND_ORDER) {
      const spec = WORKSPACE_BACKGROUNDS[id];
      expect(spec.id).toBe(id);
      expect(spec.label.length).toBeGreaterThan(0);
      expect(spec.color).toMatch(/^#/);
      expect(spec.artboardOutline).toContain('rgba(');
    }
  });

  it('defaults to the Violet Night brand canvas (v29, the mockup look)', () => {
    expect(DEFAULT_WORKSPACE_BACKGROUND).toBe('violet-night');
    expect(loadWorkspaceBackground()).toBe('violet-night');
  });

  it('round-trips a stored choice through localStorage', () => {
    storeWorkspaceBackground('white');
    expect(loadWorkspaceBackground()).toBe('white');
    storeWorkspaceBackground('modern-black');
    expect(loadWorkspaceBackground()).toBe('modern-black');
  });

  it('falls back to the default on unknown or corrupt values', () => {
    window.localStorage.setItem('ecocore.workspace-background', 'sepia');
    expect(loadWorkspaceBackground()).toBe('violet-night');
    expect(isWorkspaceBackgroundId('white')).toBe(true);
    expect(isWorkspaceBackgroundId('sepia')).toBe(false);
    expect(isWorkspaceBackgroundId(null)).toBe(false);
  });

  it('survives a throwing localStorage without crashing', () => {
    const original = window.localStorage.getItem;
    const originalSet = window.localStorage.setItem;
    window.localStorage.getItem = () => {
      throw new Error('storage blocked');
    };
    window.localStorage.setItem = () => {
      throw new Error('storage blocked');
    };
    try {
      expect(loadWorkspaceBackground()).toBe('violet-night');
      expect(() => storeWorkspaceBackground('white')).not.toThrow();
    } finally {
      window.localStorage.getItem = original;
      window.localStorage.setItem = originalSet;
    }
  });
});
