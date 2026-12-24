import { describe, expect, it } from 'vitest';
import { normalizeEcoBotApiBase, resolveEcoBotApiUrl } from './apiBase';

describe('ecobot apiBase desktop resolver', () => {
  it('accepts https and loopback http origins while rejecting insecure remote http', () => {
    expect(normalizeEcoBotApiBase('https://api.ecocore.app/')).toBe('https://api.ecocore.app');
    expect(normalizeEcoBotApiBase('https://api.ecocore.app/proxy/')).toBe('https://api.ecocore.app/proxy');
    expect(normalizeEcoBotApiBase('http://localhost:3000/')).toBe('http://localhost:3000');
    expect(normalizeEcoBotApiBase('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
    expect(normalizeEcoBotApiBase('http://example.com')).toBe('');
    expect(normalizeEcoBotApiBase('not-a-url')).toBe('');
    expect(normalizeEcoBotApiBase('')).toBe('');
  });

  it('resolves relative routes cleanly for web same-origin and Tauri desktop proxy URLs', () => {
    expect(resolveEcoBotApiUrl('/api/ecobot/turn', '')).toBe('/api/ecobot/turn');
    expect(resolveEcoBotApiUrl('api/ecobot/models', 'https://api.ecocore.app/')).toBe(
      'https://api.ecocore.app/api/ecobot/models',
    );
    expect(resolveEcoBotApiUrl('/api/ecobot/health', 'http://localhost:3000')).toBe(
      'http://localhost:3000/api/ecobot/health',
    );
    expect(resolveEcoBotApiUrl('https://custom.host/v1/turn', 'https://api.ecocore.app')).toBe(
      'https://custom.host/v1/turn',
    );
  });
});
