import { useEffect, useRef, useState } from 'react';
import { testDirectCloudConnection } from '../engine/agent/directCloud';
import {
  isDirectLocalProvider,
  testLocalLlmConnection,
} from '../engine/agent/localLlm';
import { shouldUseDirectDesktopEcoBot } from '../engine/agent/nativeHttp';
import type { EcoBotAutonomyMode, EcoBotProviderId } from '../engine/agent/types';
import {
  addEcoBotConnection,
  checkEcoBotServerHealth,
  clearEcoBotConnectionApiKey,
  ECOBOT_PROVIDERS,
  fetchEcoBotConnectionModels,
  getEcoBotProviderPreset,
  readEcoBotConnectionApiKey,
  removeEcoBotConnection,
  resetEcoBotConfig,
  setActiveEcoBotConnection,
  subscribeEcoBotKeys,
  testEcoBotConnection,
  updateEcoBotConnection,
  useEcoBotConfig,
  useEcoBotConnections,
  writeEcoBotConnectionApiKey,
  type EcoBotConnectionTestResult,
  type EcoBotProviderConnection,
  type EcoBotServerHealth,
} from './ecobot-settings';

function ChevronDownGlyph({ open }: { readonly open: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
      style={{
        transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
        transition: 'transform 140ms ease',
      }}
    >
      <path
        d="M2.6 4.4L6 7.8L9.4 4.4"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

interface ProviderDropdownProps {
  readonly value: EcoBotProviderId;
  readonly onChange: (next: EcoBotProviderId) => void;
  readonly serverHealth: EcoBotServerHealth | null;
}

/** Custom-styled Studio dropdown (replaces native OS/browser <select>). */
function StudioProviderDropdown({ value, onChange, serverHealth }: ProviderDropdownProps) {
  const [open, setOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const activePreset = getEcoBotProviderPreset(value);

  useEffect(() => {
    if (!open) return;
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
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const handleToggle = () => {
    if (!open && rootRef.current !== null) {
      const rect = rootRef.current.getBoundingClientRect();
      const scrollHost = rootRef.current.closest('[role="dialog"]');
      const limitBottom =
        scrollHost !== null ? scrollHost.getBoundingClientRect().bottom : window.innerHeight;
      setOpenUpward(limitBottom - rect.bottom < 250);
    }
    setOpen((prev) => !prev);
  };

  return (
    <div className="studio-dropdown" ref={rootRef}>
      <button
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label="EcoBot AI provider"
        data-testid="ecobot-provider-dropdown"
        className={`studio-dropdown-trigger${open ? ' is-open' : ''}`}
        onClick={handleToggle}
      >
        <span className="studio-dropdown-value">{activePreset.label}</span>
        <ChevronDownGlyph open={open} />
      </button>
      {open ? (
        <div
          className={`studio-dropdown-menu${openUpward ? ' is-upward' : ''}`}
          role="listbox"
          aria-label="Available AI providers"
          data-testid="ecobot-provider-listbox"
        >
          {ECOBOT_PROVIDERS.map((preset) => {
            const selected = preset.id === value;
            const serverReady = serverHealth?.providers?.[preset.id]?.configured === true;
            return (
              <button
                key={preset.id}
                type="button"
                role="option"
                aria-selected={selected}
                data-testid={`ecobot-provider-option-${preset.id}`}
                className={`studio-dropdown-option${selected ? ' is-selected' : ''}`}
                onClick={() => {
                  onChange(preset.id);
                  setOpen(false);
                }}
              >
                <div className="studio-dropdown-option-main">
                  <span className="studio-dropdown-option-label">{preset.label}</span>
                  <span className="studio-dropdown-option-hint">{preset.hint}</span>
                </div>
                {serverReady ? (
                  <span className="studio-dropdown-option-meta">Default ready</span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function EcoBotSettingsSection() {
  const [ecoBotConfig, updateEcoBot] = useEcoBotConfig();
  const connections = useEcoBotConnections();
  const [, setKeyVersion] = useState(0);
  const [serverHealth, setServerHealth] = useState<EcoBotServerHealth | null>(null);

  const activeConnection: EcoBotProviderConnection =
    connections.find((c) => c.id === ecoBotConfig.activeConnectionId) ??
    connections.find((c) => c.provider === ecoBotConfig.provider) ??
    connections[0]!;

  // Editing an existing connection OR adding a new one
  const [selectedConnId, setSelectedConnId] = useState<string>(activeConnection.id);
  const [addingNew, setAddingNew] = useState(false);

  // Draft fields for the Add Provider form
  const [newProvider, setNewProvider] = useState<EcoBotProviderId>('openrouter');
  const [newLabel, setNewLabel] = useState('');
  const [newApiKey, setNewApiKey] = useState('');
  const [newBaseUrl, setNewBaseUrl] = useState('');
  const [newModel, setNewModel] = useState(() => getEcoBotProviderPreset('openrouter').defaultModel);

  const editingConn: EcoBotProviderConnection =
    connections.find((c) => c.id === selectedConnId) ?? activeConnection;

  const [labelDraft, setLabelDraft] = useState(editingConn.label);
  const [modelDraft, setModelDraft] = useState(editingConn.model);
  const [apiKeyDraft, setApiKeyDraft] = useState(() =>
    readEcoBotConnectionApiKey(editingConn.id, editingConn.provider),
  );
  const [baseUrlDraft, setBaseUrlDraft] = useState(editingConn.customBaseUrl ?? '');
  const [showApiKey, setShowApiKey] = useState(false);
  const [testLoading, setTestLoading] = useState(false);
  const [testResult, setTestResult] = useState<EcoBotConnectionTestResult | null>(null);

  useEffect(() => {
    return subscribeEcoBotKeys(() => setKeyVersion((v) => v + 1));
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void checkEcoBotServerHealth(controller.signal).then((res) => {
      if (!controller.signal.aborted) setServerHealth(res);
    });
    return () => controller.abort();
  }, []);

  // Sync draft form only when switching selected connection or changing its platform
  useEffect(() => {
    setLabelDraft(editingConn.label);
    setModelDraft(editingConn.model);
    setApiKeyDraft(readEcoBotConnectionApiKey(editingConn.id, editingConn.provider));
    setBaseUrlDraft(editingConn.customBaseUrl ?? '');
    setShowApiKey(false);
    setTestResult(null);
  }, [editingConn.id, editingConn.provider]);

  // Keep external model/label/URL updates in sync without wiping showApiKey or test feedback
  useEffect(() => {
    setModelDraft((prev) => (prev.trim() === editingConn.model ? prev : editingConn.model));
    setLabelDraft((prev) => (prev.trim() === editingConn.label ? prev : editingConn.label));
    const nextUrl = editingConn.customBaseUrl ?? '';
    setBaseUrlDraft((prev) => (prev.trim() === nextUrl ? prev : nextUrl));
  }, [editingConn.model, editingConn.label, editingConn.customBaseUrl]);

  const currentFormProvider = addingNew ? newProvider : editingConn.provider;
  const currentFormBaseUrl = addingNew ? newBaseUrl : baseUrlDraft;
  const activeProviderPreset = getEcoBotProviderPreset(currentFormProvider);
  const showBaseUrlField =
    currentFormProvider === 'custom' ||
    currentFormProvider === 'lmstudio' ||
    currentFormProvider === 'ollama';
  const isCurrentFormLocal = isDirectLocalProvider(currentFormProvider, currentFormBaseUrl);
  const serverDefaultConfigured =
    !addingNew &&
    editingConn.provider === 'gemini' &&
    serverHealth?.providers?.gemini?.configured === true;

  const handleStartAddProvider = () => {
    const used = new Set(connections.map((c) => c.provider));
    const candidate =
      ECOBOT_PROVIDERS.find((p) => !used.has(p.id)) ?? getEcoBotProviderPreset('openrouter');
    setNewProvider(candidate.id);
    setNewLabel('');
    setNewApiKey('');
    setNewBaseUrl(candidate.defaultBaseUrl ?? '');
    setNewModel(candidate.defaultModel);
    setShowApiKey(false);
    setTestResult(null);
    setAddingNew(true);
  };

  const handleSaveNewProvider = () => {
    const preset = getEcoBotProviderPreset(newProvider);
    const supportsUrl =
      newProvider === 'custom' || newProvider === 'lmstudio' || newProvider === 'ollama';
    const effectiveBaseUrl = newBaseUrl.trim() || preset.defaultBaseUrl || '';
    const created = addEcoBotConnection({
      provider: newProvider,
      label: newLabel.trim().length > 0 ? newLabel.trim() : preset.label,
      model: newModel.trim().length > 0 ? newModel.trim() : preset.defaultModel,
      ...(supportsUrl && effectiveBaseUrl.length > 0 ? { customBaseUrl: effectiveBaseUrl } : {}),
      ...(newApiKey.trim().length > 0 ? { apiKey: newApiKey.trim() } : {}),
      activate: true,
    });
    setAddingNew(false);
    setSelectedConnId(created.id);
    setTestResult(null);
  };

  const handleTestActiveForm = async () => {
    setTestLoading(true);
    if (addingNew) {
      const preset = getEcoBotProviderPreset(newProvider);
      const effectiveModel = newModel.trim() || preset.defaultModel;
      const effectiveBaseUrl = newBaseUrl.trim() || preset.defaultBaseUrl;
      if (isDirectLocalProvider(newProvider, effectiveBaseUrl)) {
        const localRes = await testLocalLlmConnection(
          newProvider,
          effectiveBaseUrl,
          effectiveModel,
          newApiKey.trim(),
        );
        if (localRes.ok && localRes.firstModel && (newModel.trim() === '' || newModel.trim() === 'local-model')) {
          setNewModel(localRes.firstModel);
        }
        setTestResult({ ok: localRes.ok, message: localRes.message });
        setTestLoading(false);
        return;
      }
      try {
        if (shouldUseDirectDesktopEcoBot()) {
          const directRes = await testDirectCloudConnection({
            provider: newProvider,
            model: effectiveModel,
            apiKey: newApiKey.trim(),
            ...(newProvider === 'custom' && newBaseUrl.trim().length > 0
              ? { customBaseUrl: newBaseUrl.trim() }
              : {}),
          });
          setTestResult(directRes);
          return;
        }
        const res = await fetch('/api/ecobot/test', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...(newApiKey.trim().length > 0 ? { 'X-EcoBot-Api-Key': newApiKey.trim() } : {}),
          },
          body: JSON.stringify({
            provider: newProvider,
            model: effectiveModel,
            ...(newProvider === 'custom' && newBaseUrl.trim().length > 0
              ? { customBaseUrl: newBaseUrl.trim() }
              : {}),
          }),
        });
        const payload = (await res.json()) as { ok?: boolean; message?: string };
        setTestResult({
          ok: payload.ok === true,
          message: payload.message ?? (payload.ok ? 'Connected' : 'Check configuration'),
        });
      } catch (err) {
        setTestResult({
          ok: false,
          message: err instanceof Error ? err.message : 'Unable to reach EcoBot server proxy.',
        });
      } finally {
        setTestLoading(false);
      }
      return;
    }

    const effectiveBaseUrl = baseUrlDraft.trim() || activeProviderPreset.defaultBaseUrl;
    const res = await testEcoBotConnection({
      provider: editingConn.provider,
      model: modelDraft.trim() || editingConn.model,
      activeConnectionId: editingConn.id,
      ...(showBaseUrlField && effectiveBaseUrl ? { customBaseUrl: effectiveBaseUrl } : {}),
    });
    setTestResult(res);
    setTestLoading(false);
    if (res.ok) {
      const fetched = await fetchEcoBotConnectionModels(
        {
          ...editingConn,
          ...(showBaseUrlField && effectiveBaseUrl ? { customBaseUrl: effectiveBaseUrl } : {}),
        },
        true,
      );
      if (
        fetched.ok &&
        fetched.models.length > 0 &&
        (editingConn.model === 'local-model' || modelDraft.trim() === 'local-model')
      ) {
        const firstId = fetched.models[0]!.id;
        setModelDraft(firstId);
        updateEcoBotConnection(editingConn.id, { model: firstId });
      }
    }
  };

  return (
    <div className="ecobot-settings-stack">
      {/* Group 1: Agent Mode Activation */}
      <section className="settings-group" aria-labelledby="settings-ecobot-title">
        <h3 className="settings-group-title" id="settings-ecobot-title">
          EcoBot Agent Mode
        </h3>
        <p className="settings-group-hint">
          Connect one or more AI providers to drive Design, EcoMotion, EcoFlow, and Present. Off by
          default.
        </p>

        <div className="settings-control-list">
          <div className="settings-row">
            <div className="settings-row-copy">
              <span className="settings-row-label">Enable Agent Mode</span>
              <span className="settings-row-desc">
                Shows the docked EcoBot panel and enables autonomous workspace tools.
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={ecoBotConfig.enabled}
              aria-label="Enable EcoBot Agent Mode"
              data-testid="ecobot-enabled-switch"
              className={`settings-toggle${ecoBotConfig.enabled ? ' is-on' : ''}`}
              onClick={() => updateEcoBot({ enabled: !ecoBotConfig.enabled })}
            >
              <span className="settings-toggle-knob" />
            </button>
          </div>
        </div>
      </section>

      {/* Group 2: Connected Providers & API Keys */}
      <section className="settings-group" aria-labelledby="settings-ecobot-providers-title">
        <div className="ecobot-section-head">
          <div>
            <h3 className="settings-group-title" id="settings-ecobot-providers-title">
              Providers &amp; API Keys
            </h3>
            <p className="settings-group-hint">
              Add multiple platforms and switch models freely inside the chat panel. Keys stay
              saved locally in this browser across reloads.
            </p>
          </div>
          <button
            type="button"
            className="ecobot-add-provider-btn"
            data-testid="ecobot-add-provider-btn"
            onClick={handleStartAddProvider}
          >
            + Add provider
          </button>
        </div>

        <div className="ecobot-provider-list" role="list" aria-label="Connected AI providers">
          {connections.map((conn) => {
            const preset = getEcoBotProviderPreset(conn.provider);
            const isActive = conn.id === activeConnection.id;
            const isSelected = !addingNew && conn.id === editingConn.id;
            const isLocalConn = isDirectLocalProvider(conn.provider, conn.customBaseUrl);
            const hasSavedKey = readEcoBotConnectionApiKey(conn.id, conn.provider).length > 0;
            const hasServerKey =
              conn.provider === 'gemini' && serverHealth?.providers?.gemini?.configured === true;
            const statusSummary = isLocalConn
              ? 'Local · No key needed'
              : hasSavedKey
                ? 'Key saved'
                : hasServerKey
                  ? 'Server default ready'
                  : 'Needs API key';

            return (
              <div
                key={conn.id}
                role="listitem"
                data-testid={`ecobot-conn-${conn.id}`}
                className={`ecobot-provider-item${isSelected ? ' is-selected' : ''}${isActive ? ' is-active' : ''}`}
              >
                <button
                  type="button"
                  className="ecobot-provider-item-main"
                  onClick={() => {
                    setAddingNew(false);
                    setSelectedConnId(conn.id);
                  }}
                >
                  <span className="ecobot-provider-item-title">{conn.label}</span>
                  <span className="ecobot-provider-item-meta">
                    <span>{preset.shortLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span className="ecobot-mono">{conn.model}</span>
                    <span aria-hidden="true">·</span>
                    <span>{statusSummary}</span>
                  </span>
                </button>
                <div className="ecobot-provider-item-actions">
                  {isActive ? (
                    <span className="ecobot-provider-active-text">Active</span>
                  ) : (
                    <button
                      type="button"
                      className="settings-secret-btn"
                      data-testid={`ecobot-activate-${conn.id}`}
                      onClick={() => {
                        setActiveEcoBotConnection(conn.id);
                        setAddingNew(false);
                        setSelectedConnId(conn.id);
                      }}
                    >
                      Use
                    </button>
                  )}
                  {connections.length > 1 ? (
                    <button
                      type="button"
                      className="settings-secret-btn is-danger"
                      aria-label={`Remove ${conn.label}`}
                      data-testid={`ecobot-remove-${conn.id}`}
                      onClick={() => {
                        removeEcoBotConnection(conn.id);
                        setAddingNew(false);
                      }}
                    >
                      Remove
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        {/* Unified Provider Editor Panel (Single Elevation, Clean Form Grid) */}
        <div className="ecobot-provider-editor" data-testid="ecobot-provider-editor">
          <div className="ecobot-editor-header">
            <span className="ecobot-editor-title">
              {addingNew ? 'New Provider Connection' : `Configure ${editingConn.label}`}
            </span>
            {addingNew ? (
              <button
                type="button"
                className="settings-secret-btn"
                onClick={() => {
                  setAddingNew(false);
                  setTestResult(null);
                }}
              >
                Cancel
              </button>
            ) : null}
          </div>

          <div className="ecobot-form-grid">
            <div className="ecobot-form-field">
              <label className="ecobot-field-label">Platform</label>
              <StudioProviderDropdown
                value={addingNew ? newProvider : editingConn.provider}
                serverHealth={serverHealth}
                onChange={(nextProvider) => {
                  const nextPreset = getEcoBotProviderPreset(nextProvider);
                  setTestResult(null);
                  if (addingNew) {
                    setNewProvider(nextProvider);
                    setNewModel(nextPreset.defaultModel);
                    setNewBaseUrl(nextPreset.defaultBaseUrl ?? '');
                  } else {
                    updateEcoBotConnection(editingConn.id, {
                      provider: nextProvider,
                      model: nextPreset.defaultModel,
                      ...(nextPreset.defaultBaseUrl !== undefined
                        ? { customBaseUrl: nextPreset.defaultBaseUrl }
                        : {}),
                    });
                  }
                }}
              />
            </div>

            <div className="ecobot-form-field">
              <label className="ecobot-field-label" htmlFor="ecobot-conn-label">
                Connection Name
              </label>
              <input
                id="ecobot-conn-label"
                type="text"
                className="settings-text-input ecobot-full-input"
                data-testid="ecobot-conn-label-input"
                value={addingNew ? newLabel : labelDraft}
                placeholder={activeProviderPreset.label}
                onChange={(event) => {
                  const val = event.target.value;
                  if (addingNew) {
                    setNewLabel(val);
                  } else {
                    setLabelDraft(val);
                    if (val.trim().length > 0) {
                      updateEcoBotConnection(editingConn.id, { label: val });
                    }
                  }
                }}
              />
            </div>

            <div className="ecobot-form-field ecobot-form-span-2">
              <label className="ecobot-field-label" htmlFor="ecobot-api-key">
                API Key
              </label>
              <div className="settings-secret-wrap ecobot-secret-full">
                <input
                  id="ecobot-api-key"
                  type={showApiKey ? 'text' : 'password'}
                  className="settings-text-input settings-secret-input ecobot-full-input"
                  aria-label="EcoBot API key"
                  data-testid="ecobot-api-key-input"
                  autoComplete="off"
                  spellCheck={false}
                  value={addingNew ? newApiKey : apiKeyDraft}
                  placeholder={activeProviderPreset.keyPlaceholder}
                  onChange={(event) => {
                    const val = event.target.value;
                    setTestResult(null);
                    if (addingNew) {
                      setNewApiKey(val);
                    } else {
                      setApiKeyDraft(val);
                      writeEcoBotConnectionApiKey(editingConn.id, val, editingConn.provider);
                    }
                  }}
                />
                <button
                  type="button"
                  className="settings-secret-btn"
                  data-testid="ecobot-api-key-toggle"
                  onClick={() => setShowApiKey((prev) => !prev)}
                >
                  {showApiKey ? 'Hide' : 'Show'}
                </button>
                {(addingNew ? newApiKey : apiKeyDraft).length > 0 ? (
                  <button
                    type="button"
                    className="settings-secret-btn"
                    data-testid="ecobot-api-key-clear"
                    onClick={() => {
                      setTestResult(null);
                      if (addingNew) {
                        setNewApiKey('');
                      } else {
                        setApiKeyDraft('');
                        clearEcoBotConnectionApiKey(editingConn.id, editingConn.provider);
                      }
                    }}
                  >
                    Clear
                  </button>
                ) : null}
              </div>
              <span className="ecobot-field-hint">
                {isCurrentFormLocal
                  ? 'Optional — local servers like LM Studio and Ollama do not need an API key.'
                  : addingNew
                    ? 'Click Save & Connect below to store this provider and API key in this browser.'
                    : apiKeyDraft.trim().length > 0
                      ? 'Key saved locally in this browser — persists automatically across reloads.'
                      : serverDefaultConfigured
                        ? 'Optional — leave empty to use the server default Gemini key, or enter your own.'
                        : 'Saved automatically in this browser so you stay connected across reloads.'}
              </span>
            </div>

            {showBaseUrlField ? (
              <div className="ecobot-form-field ecobot-form-span-2">
                <label className="ecobot-field-label" htmlFor="ecobot-base-url">
                  {isCurrentFormLocal ? 'Local Server URL' : 'Base URL'}
                </label>
                <input
                  id="ecobot-base-url"
                  type="url"
                  className="settings-text-input ecobot-full-input ecobot-mono"
                  aria-label="Custom provider Base URL"
                  data-testid="ecobot-base-url-input"
                  value={
                    addingNew
                      ? newBaseUrl
                      : baseUrlDraft || activeProviderPreset.defaultBaseUrl || ''
                  }
                  placeholder={activeProviderPreset.defaultBaseUrl ?? 'https://api.together.xyz/v1 or http://localhost:1234/v1'}
                  onChange={(event) => {
                    const val = event.target.value;
                    setTestResult(null);
                    if (addingNew) {
                      setNewBaseUrl(val);
                    } else {
                      setBaseUrlDraft(val);
                      updateEcoBotConnection(editingConn.id, { customBaseUrl: val });
                    }
                  }}
                />
                <span className="ecobot-field-hint">
                  {currentFormProvider === 'lmstudio'
                    ? 'Default: http://localhost:1234/v1 — connects directly from your browser (enable CORS in LM Studio).'
                    : currentFormProvider === 'ollama'
                      ? 'Default: http://localhost:11434/v1 — connects directly from your browser (set OLLAMA_ORIGINS=*).'
                      : 'Enter a public HTTPS gateway or a local OpenAI-compatible URL (e.g. http://localhost:8080/v1).'}
                </span>
              </div>
            ) : null}

            <div className="ecobot-form-field ecobot-form-span-2">
              <label className="ecobot-field-label" htmlFor="ecobot-model-id">
                Default Model ID
              </label>
              <input
                id="ecobot-model-id"
                type="text"
                className="settings-text-input ecobot-full-input ecobot-mono"
                aria-label="EcoBot model ID"
                data-testid="ecobot-model-input"
                value={addingNew ? newModel : modelDraft}
                placeholder={activeProviderPreset.defaultModel}
                onChange={(event) => {
                  const val = event.target.value;
                  if (addingNew) {
                    setNewModel(val);
                  } else {
                    setModelDraft(val);
                    if (val.trim().length > 0) {
                      updateEcoBotConnection(editingConn.id, { model: val.trim() });
                    }
                  }
                }}
              />
              {activeProviderPreset.suggestedModels.length > 0 ? (
                <div className="settings-model-presets" role="group" aria-label="Suggested models">
                  {activeProviderPreset.suggestedModels.slice(0, 5).map((preset) => {
                    const currentVal = addingNew ? newModel : modelDraft;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        title={preset.id}
                        data-testid={`ecobot-model-${preset.id}`}
                        className={`settings-model-chip${currentVal === preset.id ? ' is-active' : ''}`}
                        onClick={() => {
                          if (addingNew) {
                            setNewModel(preset.id);
                          } else {
                            setModelDraft(preset.id);
                            updateEcoBotConnection(editingConn.id, { model: preset.id });
                          }
                        }}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>

          <div className="ecobot-editor-footer">
            <span
              className={`ecobot-test-feedback${
                testResult !== null ? (testResult.ok ? ' is-ok' : ' is-err') : ''
              }`}
              data-testid="ecobot-health-status"
            >
              {testLoading
                ? 'Testing connection…'
                : testResult !== null
                  ? testResult.message
                  : activeProviderPreset.hint}
            </span>
            <div className="ecobot-editor-footer-actions">
              <button
                type="button"
                className="btn-ghost"
                data-testid="ecobot-test-connection"
                disabled={testLoading}
                onClick={() => void handleTestActiveForm()}
              >
                {testLoading ? 'Testing…' : 'Test connection'}
              </button>
              {addingNew ? (
                <button
                  type="button"
                  className="ecobot-primary-btn"
                  data-testid="ecobot-save-provider-btn"
                  onClick={handleSaveNewProvider}
                >
                  Save &amp; Connect
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </section>

      {/* Group 3: Safety & Behavior */}
      <section className="settings-group" aria-labelledby="settings-ecobot-behavior-title">
        <h3 className="settings-group-title" id="settings-ecobot-behavior-title">
          Safety &amp; Behavior
        </h3>
        <p className="settings-group-hint">
          Control destructive action confirmations, step limits, and visual self-review.
        </p>

        <div className="settings-control-list">
          <div className="settings-row">
            <div className="settings-row-copy">
              <span className="settings-row-label">Safety &amp; Autonomy</span>
              <span className="settings-row-desc">
                Ask before large deletions, keep strictly read-only, or allow full edits.
              </span>
            </div>
            <div className="settings-seg" role="radiogroup" aria-label="EcoBot autonomy mode">
              {(
                [
                  ['confirm-destructive', 'Confirm'],
                  ['read-only', 'Read-only'],
                  ['full', 'Full'],
                ] as readonly [EcoBotAutonomyMode, string][]
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={ecoBotConfig.autonomy === value}
                  data-testid={`ecobot-autonomy-${value}`}
                  className={`settings-seg-btn${ecoBotConfig.autonomy === value ? ' is-active' : ''}`}
                  onClick={() => updateEcoBot({ autonomy: value })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-copy">
              <span className="settings-row-label">Step Limit per Turn</span>
              <span className="settings-row-desc">
                Maximum consecutive tool steps EcoBot can run before pausing.
              </span>
            </div>
            <div className="settings-seg" role="radiogroup" aria-label="EcoBot step limit">
              {([24, 48, 80, 120] as const).map((limit) => (
                <button
                  key={limit}
                  type="button"
                  role="radio"
                  aria-checked={ecoBotConfig.maxSteps === limit}
                  data-testid={`ecobot-steps-${limit}`}
                  className={`settings-seg-btn${ecoBotConfig.maxSteps === limit ? ' is-active' : ''}`}
                  onClick={() => updateEcoBot({ maxSteps: limit })}
                >
                  {limit}
                </button>
              ))}
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-copy">
              <span className="settings-row-label">Auto Visual Review</span>
              <span className="settings-row-desc">
                Allow EcoBot to capture artboard snapshots to verify layout spacing and contrast.
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={ecoBotConfig.autoVisualReview ?? true}
              aria-label="Auto Visual Review"
              data-testid="ecobot-visual-review-switch"
              className={`settings-toggle${(ecoBotConfig.autoVisualReview ?? true) ? ' is-on' : ''}`}
              onClick={() =>
                updateEcoBot({ autoVisualReview: !(ecoBotConfig.autoVisualReview ?? true) })
              }
            >
              <span className="settings-toggle-knob" />
            </button>
          </div>
        </div>

        <div className="ecobot-reset-row">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              resetEcoBotConfig();
              setAddingNew(false);
              setTestResult(null);
            }}
          >
            Reset EcoBot settings
          </button>
        </div>
      </section>
    </div>
  );
}
