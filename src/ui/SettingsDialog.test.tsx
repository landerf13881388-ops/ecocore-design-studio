// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsDialog } from './SettingsDialog';
import { readCurrentAppVersion } from '../shell/app-updater';
import {
  clearAllEcoBotApiKeys,
  clearEcoBotConfigCacheForTests,
  readEcoBotApiKey,
} from './ecobot-settings';

afterEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  clearAllEcoBotApiKeys();
  clearEcoBotConfigCacheForTests();
  document.documentElement.removeAttribute('data-theme');
  document.body.innerHTML = '';
});

function mount(open = true, onClose = () => {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<SettingsDialog open={open} onClose={onClose} />);
  });
  return { container, root };
}

function unmount(root: ReturnType<typeof createRoot>, container: HTMLElement) {
  act(() => {
    root.unmount();
  });
  container.remove();
}

describe('SettingsDialog', () => {
  it('renders nothing when closed', () => {
    const { container, root } = mount(false);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    unmount(root, container);
  });

  it('opens on the General section placed first in the left rail', () => {
    const { container, root } = mount();
    const tabs = [...container.querySelectorAll('[role="tab"]')];
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'General',
      'Theme',
      'Editor',
      'Motion',
      'EcoBot',
      'Shortcuts',
      'About',
    ]);
    expect(container.querySelector('[data-testid="settings-tab-general"]')?.getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(container.querySelector('[data-testid="settings-tab-theme"]')?.getAttribute('aria-selected')).toBe(
      'false',
    );
    unmount(root, container);
  });

  it('hosts provider-agnostic EcoBot settings OFF by default, supports any model ID, and removes Response Language', async () => {
    const { container, root } = mount();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="settings-tab-ecobot"]')?.click();
    });
    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="ecobot-enabled-switch"]');
    expect(toggle?.getAttribute('aria-checked')).toBe('false');
    expect(container.querySelector('[data-testid="ecobot-lang-fa"]')).toBeNull();
    expect(container.textContent).not.toContain('Response Language');

    await act(async () => {
      toggle?.click();
    });
    expect(toggle?.getAttribute('aria-checked')).toBe('true');

    const providerDropdown = container.querySelector<HTMLButtonElement>('[data-testid="ecobot-provider-dropdown"]');
    expect(providerDropdown).not.toBeNull();
    await act(async () => {
      providerDropdown?.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="ecobot-provider-option-openai"]')?.click();
    });

    const modelInput = container.querySelector<HTMLInputElement>('[data-testid="ecobot-model-input"]');
    expect(modelInput?.value).toBe('gpt-4.1');

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="ecobot-autonomy-read-only"]')?.click();
      container.querySelector<HTMLButtonElement>('[data-testid="ecobot-model-o4-mini"]')?.click();
    });

    const saved = window.localStorage.getItem('studio.ecobot.config.v1');
    expect(saved).toContain('"enabled":true');
    expect(saved).toContain('"provider":"openai"');
    expect(saved).toContain('"model":"o4-mini"');
    expect(saved).toContain('"autonomy":"read-only"');
    unmount(root, container);
  });

  it('stays on the active section when parent re-renders with a new onClose callback', async () => {
    const { container, root } = mount(true, () => {});
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="settings-tab-ecobot"]')?.click();
    });
    expect(
      container.querySelector('[data-testid="settings-tab-ecobot"]')?.getAttribute('aria-selected'),
    ).toBe('true');

    // Simulate EditorShell re-rendering with an inline onClose={() => setSettingsOpen(false)}
    await act(async () => {
      root.render(<SettingsDialog open={true} initialSection="theme" onClose={() => {}} />);
    });
    expect(
      container.querySelector('[data-testid="settings-tab-ecobot"]')?.getAttribute('aria-selected'),
    ).toBe('true');
    expect(container.querySelector('[data-testid="ecobot-enabled-switch"]')).not.toBeNull();

    unmount(root, container);
  });

  it('supports adding multiple providers, persists API keys across reloads, and reveals Base URL for Custom provider', async () => {
    const { container, root } = mount();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="settings-tab-ecobot"]')?.click();
    });

    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value',
    )?.set;

    // Click "+ Add provider" to connect OpenRouter alongside the default Google Gemini connection
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="ecobot-add-provider-btn"]')?.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="ecobot-provider-dropdown"]')?.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="ecobot-provider-option-openrouter"]')?.click();
    });

    const keyInput = container.querySelector<HTMLInputElement>('[data-testid="ecobot-api-key-input"]');
    expect(keyInput).not.toBeNull();
    expect(keyInput?.type).toBe('password');
    expect(container.querySelector('[data-testid="ecobot-base-url-input"]')).toBeNull();

    await act(async () => {
      if (keyInput && nativeInputValueSetter) {
        nativeInputValueSetter.call(keyInput, 'sk-or-test-session-key-123');
        keyInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });

    // Show/Hide toggle works
    const toggleBtn = container.querySelector<HTMLButtonElement>('[data-testid="ecobot-api-key-toggle"]');
    await act(async () => {
      toggleBtn?.click();
    });
    expect(keyInput?.type).toBe('text');

    // Save & Connect adds a second provider connection while keeping Gemini intact
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="ecobot-save-provider-btn"]')?.click();
    });
    const providerItems = container.querySelectorAll('[role="listitem"]');
    expect(providerItems.length).toBe(2);

    expect(readEcoBotApiKey('openrouter')).toBe('sk-or-test-session-key-123');
    // Key persists in localStorage across reload cache resets
    const allLocalStorage = JSON.stringify(window.localStorage);
    expect(allLocalStorage).toContain('sk-or-test-session-key-123');
    clearEcoBotConfigCacheForTests();
    expect(readEcoBotApiKey('openrouter')).toBe('sk-or-test-session-key-123');

    // Clear button clears the persisted key
    const clearBtn = container.querySelector<HTMLButtonElement>('[data-testid="ecobot-api-key-clear"]');
    expect(clearBtn).not.toBeNull();
    await act(async () => {
      clearBtn?.click();
    });
    expect(readEcoBotApiKey('openrouter')).toBe('');
    expect(window.localStorage.getItem('studio.ecobot.api-keys.v1')).toBeNull();

    // Switching active connection to Custom reveals Base URL (HTTPS) and persists it
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="ecobot-provider-dropdown"]')?.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="ecobot-provider-option-custom"]')?.click();
    });
    const baseUrlInput = container.querySelector<HTMLInputElement>('[data-testid="ecobot-base-url-input"]');
    expect(baseUrlInput).not.toBeNull();
    await act(async () => {
      if (baseUrlInput && nativeInputValueSetter) {
        nativeInputValueSetter.call(baseUrlInput, 'https://api.together.xyz/v1');
        baseUrlInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    const saved = window.localStorage.getItem('studio.ecobot.config.v1');
    expect(saved).toContain('"customBaseUrl":"https://api.together.xyz/v1"');

    // Entering an API key directly on an existing connection persists immediately and survives model edits
    const directKeyInput = container.querySelector<HTMLInputElement>('[data-testid="ecobot-api-key-input"]');
    await act(async () => {
      if (directKeyInput && nativeInputValueSetter) {
        nativeInputValueSetter.call(directKeyInput, 'direct-custom-persist-999');
        directKeyInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="ecobot-api-key-toggle"]')?.click();
    });
    expect(directKeyInput?.type).toBe('text');
    expect(container.textContent).toContain('Key saved');

    const modelField = container.querySelector<HTMLInputElement>('[data-testid="ecobot-model-input"]');
    await act(async () => {
      if (modelField && nativeInputValueSetter) {
        nativeInputValueSetter.call(modelField, 'meta-llama/Llama-3.3-70B');
        modelField.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    expect(directKeyInput?.type).toBe('text');
    clearEcoBotConfigCacheForTests();
    expect(readEcoBotApiKey('custom')).toBe('direct-custom-persist-999');

    unmount(root, container);
  });

  it('persists Present Render Quality in the Motion section', async () => {
    const { container, root } = mount();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="settings-tab-motion"]')?.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="present-quality-performance"]')?.click();
    });
    expect(
      container.querySelector('[data-testid="present-quality-performance"]')?.getAttribute('aria-checked'),
    ).toBe('true');
    const saved = window.localStorage.getItem('studio.preferences.v1');
    expect(saved).toContain('"presentRenderQuality":"performance"');
    unmount(root, container);
  });

  it('hosts the Canvas group INSIDE the Theme page (not a standalone tab)', async () => {
    const { container, root } = mount();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="settings-tab-theme"]')?.click();
    });
    const panel = container.querySelector('[data-testid="settings-panel"]');
    const text = panel?.textContent ?? '';
    // Both groups render on the Theme page, in this order.
    const appearance = text.indexOf('Appearance');
    const canvas = text.indexOf('Canvas');
    expect(appearance).toBeGreaterThan(-1);
    expect(canvas).toBeGreaterThan(appearance);
    // …and the removed standalone tabs no longer exist in the rail.
    expect(container.querySelector('[data-testid="settings-tab-canvas"]')).toBeNull();
    unmount(root, container);
  });

  it('renders all four theme cards and marks the active one', async () => {
    window.localStorage.setItem('ecocore.app-theme', 'dark-soft');
    const { container, root } = mount();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="settings-tab-theme"]')?.click();
    });
    for (const id of ['dark-bw', 'dark-neutral', 'dark-soft', 'light']) {
      const card = container.querySelector<HTMLButtonElement>(`[data-testid="theme-${id}"]`);
      expect(card, id).not.toBeNull();
    }
    expect(container.querySelector('[data-testid="theme-dark-soft"]')?.getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(container.querySelector('[data-testid="theme-light"]')?.getAttribute('aria-checked')).toBe(
      'false',
    );
    unmount(root, container);
  });

  it('applies and persists a theme immediately on click', async () => {
    const { container, root } = mount();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="settings-tab-theme"]')?.click();
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="theme-dark-neutral"]')?.click();
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark-neutral');
    expect(window.localStorage.getItem('ecocore.app-theme')).toBe('dark-neutral');
    expect(
      container.querySelector('[data-testid="theme-dark-neutral"]')?.getAttribute('aria-checked'),
    ).toBe(
      'true',
    );

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="theme-light"]')?.click();
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(window.localStorage.getItem('ecocore.app-theme')).toBe('light');

    unmount(root, container);
  });

  it('no longer offers Liquid Glass anywhere (removed entirely in v28)', async () => {
    const { container, root } = mount();

    const panel = container.querySelector('[data-testid="settings-panel"]');
    expect(panel?.textContent).not.toContain('Liquid Glass');
    expect(container.querySelector('[data-testid="glass-switch"]')).toBeNull();
    // The removal is total: no glass attribute is ever set on <html>.
    expect(document.documentElement.hasAttribute('data-glass')).toBe(false);

    // A stale stored preference from v26/v27 must have no effect either.
    window.localStorage.setItem('ecocore.liquid-glass', 'on');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="settings-tab-about"]')?.click();
    });
    expect(document.documentElement.hasAttribute('data-glass')).toBe(false);

    unmount(root, container);
  });

  it('lists the canvas backgrounds and switches them live through the broadcast', async () => {
    const { container, root } = mount();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="settings-tab-theme"]')?.click();
    });

    // Canvas cards are the third sub-group of the Theme page — visible directly.
    for (const id of ['violet-night', 'modern-black', 'absolute-black', 'white']) {
      expect(
        container.querySelector(`[data-testid="canvas-${id}"]`),
        id,
      ).not.toBeNull();
    }
    expect(
      container.querySelector('[data-testid="canvas-violet-night"]')?.getAttribute('aria-checked'),
    ).toBe('true');

    let received: unknown = null;
    const onEvent = (event: Event) => {
      received = (event as CustomEvent).detail;
    };
    window.addEventListener('ecocore:workspace-background', onEvent);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="canvas-white"]')?.click();
    });
    expect(window.localStorage.getItem('ecocore.workspace-background')).toBe('white');
    expect(received).toBe('white');
    expect(
      container.querySelector('[data-testid="canvas-white"]')?.getAttribute('aria-checked'),
    ).toBe('true');

    window.removeEventListener('ecocore:workspace-background', onEvent);
    unmount(root, container);
  });

  it('shows product identity in the About section and the nav footer', async () => {
    const expectedVersion = `Version ${readCurrentAppVersion()}`;
    const { container, root } = mount();
    expect(container.textContent).toContain(expectedVersion);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="settings-tab-about"]')?.click();
    });
    expect(container.textContent).toContain('EcoCore Design Studio');
    expect(container.textContent).toContain(expectedVersion);

    unmount(root, container);
  });

  it('closes on Escape and reports through onClose', async () => {
    const onClose = vi.fn();
    const { container, root } = mount(true, onClose);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledOnce();

    unmount(root, container);
  });
});
