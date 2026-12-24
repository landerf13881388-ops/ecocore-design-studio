/** Metadata kept next to an image reference in a history payload. */
export interface HistoryAssetMetadata {
  readonly mime: string;
  /** Explicitly measured in UTF-16 code units, matching String.length. */
  readonly sourceChars: number;
  /** Present when the reference already belongs to the canonical AssetStore. */
  readonly byteLength?: number;
  readonly width?: number;
  readonly height?: number;
}

export interface RegisteredHistoryAsset {
  readonly assetId: string;
  readonly metadata: HistoryAssetMetadata;
}

function sourceMime(source: string): string {
  const match = /^data:([^;,]+)/i.exec(source);
  return match?.[1] ?? 'application/octet-stream';
}

/**
 * Temporary runtime source registry used while history is being migrated to
 * asset references. It deliberately stores one source reference per unique
 * source string; history entries contain only the opaque id and metadata.
 *
 * This is not the P1 AssetStore yet: it has no decode cache or persistence
 * adapter. It is the narrow bridge that makes undo/redo lossless without
 * copying a data URL into every HistoryEntry.
 */
export class HistoryAssetRegistry {
  private nextId = 0;
  private readonly sourceToId = new Map<string, string>();
  private readonly idToSource = new Map<string, string>();
  private readonly metadataById = new Map<string, HistoryAssetMetadata>();

  register(source: string): RegisteredHistoryAsset {
    const existingId = this.sourceToId.get(source);
    if (existingId !== undefined) {
      return {
        assetId: existingId,
        metadata: this.metadataById.get(existingId) as HistoryAssetMetadata,
      };
    }

    const assetId = `history-asset-${++this.nextId}`;
    const metadata: HistoryAssetMetadata = {
      mime: sourceMime(source),
      sourceChars: source.length,
    };
    this.sourceToId.set(source, assetId);
    this.idToSource.set(assetId, source);
    this.metadataById.set(assetId, metadata);
    return { assetId, metadata };
  }

  resolve(assetId: string): string {
    const source = this.idToSource.get(assetId);
    if (source === undefined) {
      throw new Error(`History asset ${assetId} is unavailable`);
    }
    return source;
  }

  remove(assetId: string): void {
    const source = this.idToSource.get(assetId);
    if (source === undefined) return;
    this.idToSource.delete(assetId);
    this.metadataById.delete(assetId);
    this.sourceToId.delete(source);
  }

  prune(usedAssetIds: Iterable<string>): void {
    const used = new Set(usedAssetIds);
    for (const [assetId, source] of this.idToSource) {
      if (used.has(assetId)) continue;
      this.idToSource.delete(assetId);
      this.metadataById.delete(assetId);
      this.sourceToId.delete(source);
    }
  }

  clear(): void {
    this.sourceToId.clear();
    this.idToSource.clear();
    this.metadataById.clear();
  }

  get size(): number {
    return this.idToSource.size;
  }
}
