import { describe, expect, it } from 'vitest';
import { HistoryAssetRegistry } from './assets';

describe('HistoryAssetRegistry', () => {
  it('deduplicates an identical source and records compact metadata', () => {
    const registry = new HistoryAssetRegistry();
    const source = 'data:image/jpeg;base64,abc';

    const first = registry.register(source);
    const second = registry.register(source);

    expect(second.assetId).toBe(first.assetId);
    expect(first.metadata).toEqual({ mime: 'image/jpeg', sourceChars: source.length });
    expect(registry.size).toBe(1);
    expect(registry.resolve(first.assetId)).toBe(source);
  });

  it('prunes sources no longer referenced by history entries', () => {
    const registry = new HistoryAssetRegistry();
    const retained = registry.register('data:image/png;base64,retained');
    const evicted = registry.register('data:image/png;base64,evicted');

    registry.prune([retained.assetId]);

    expect(registry.size).toBe(1);
    expect(registry.resolve(retained.assetId)).toContain('retained');
    expect(() => registry.resolve(evicted.assetId)).toThrow(/unavailable/);
  });
});
