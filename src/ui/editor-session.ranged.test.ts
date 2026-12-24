// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDocumentWithArtboard, DocumentStore } from '../engine';
import { AssetStore } from '../engine/assets/asset-store';
import { createImage } from '../engine/scene/factory';
import { crc32, type ContainerByteReader } from '../engine/document/container';
import { blobToBytes, loadEditorSessionRanged } from './editor-session';
import { createOpenTrace, type OpenTrace } from './open-trace';

function memoryReader(bytes: Uint8Array): ContainerByteReader {
  return {
    size: bytes.length,
    async read(offset, length, expectedCrc) {
      const window = bytes.subarray(offset, Math.min(bytes.length, offset + length));
      // v51.8: verify the hydration pump's checksum hint at the read site,
      // mirroring the native provider's blocking-task verification.
      if (expectedCrc !== undefined && window.length > 0 && crc32(window) !== expectedCrc) {
        throw new Error(`payload checksum mismatch: expected ${expectedCrc.toString(16)}`);
      }
      return window;
    },
  };
}

async function containerBytes(name: string, artboardName: string): Promise<Uint8Array> {
  const source = createDocumentWithArtboard({
    documentName: name,
    artboardName,
    width: 800,
    height: 600,
  });
  const store = new DocumentStore({ document: source.document });
  return blobToBytes(await store.serializeContainer());
}

function traceReports(): Array<Record<string, unknown>> {
  return vi
    .mocked(console.info)
    .mock.calls.filter((call) => call[0] === '[Studio][OpenTrace]')
    .map((call) => call[1] as Record<string, unknown>);
}

function newTraced(): OpenTrace {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  return createOpenTrace();
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ranged editor session loading (v51.6)', () => {
  it('mounts a container session through byte windows and reports parse + read stages', async () => {
    const bytes = await containerBytes('Ranged project', 'Ranged artboard');
    const trace = newTraced();
    const loaded = await loadEditorSessionRanged(
      memoryReader(bytes),
      'Ranged.studio',
      { mode: 'browser', handle: null },
      trace,
    );

    expect(loaded.session.store.documentStorageKind).toBe('studio-container');
    expect(loaded.hydrationFailures).toBe(0);
    expect(loaded.session.artboards).toHaveLength(1);
    trace.finish('Ranged.studio');
    const reports = traceReports();
    expect(reports).toHaveLength(1);
    const stages = reports[0]?.stagesMs as Record<string, number>;
    expect(typeof stages.read).toBe('number');
    expect(typeof stages.parse).toBe('number');
    expect(typeof reports[0]?.totalMs).toBe('number');
  });

  it('routes legacy JSON payloads through the hydrate path', async () => {
    const source = createDocumentWithArtboard({
      documentName: 'Legacy ranged',
      artboardName: 'Legacy artboard',
      width: 400,
      height: 300,
    });
    const store = new DocumentStore({ document: source.document });
    const legacyBytes = new TextEncoder().encode(JSON.stringify(store.document));
    const trace = newTraced();
    const loaded = await loadEditorSessionRanged(
      memoryReader(legacyBytes),
      'Legacy.studio',
      { mode: 'browser', handle: null },
      trace,
    );

    expect(loaded.session.store.documentStorageKind).toBe('legacy-json');
    trace.finish('Legacy.studio');
    const stages = traceReports()[0]?.stagesMs as Record<string, number>;
    expect(typeof stages.read).toBe('number');
    expect(typeof stages.hydrate).toBe('number');
    expect(stages.parse).toBeUndefined();
  });

  it('propagates container errors instead of creating a broken session', async () => {
    const bytes = await containerBytes('Broken ranged', 'Broken artboard');
    await expect(
      loadEditorSessionRanged(memoryReader(bytes.subarray(0, bytes.length - 8)), 'Broken.studio', {
        mode: 'browser',
        handle: null,
      }),
    ).rejects.toThrow(/Invalid Studio container/);
  });

  it('v51.7: the pump binds the silent sibling and reports ONE aggregate hydrate line', async () => {
    // A container holding one real image asset — the pump has work to do.
    const assets = new AssetStore();
    const source = new DocumentStore({
      assetStore: assets,
      document: createDocumentWithArtboard({
        documentName: 'Pump project',
        artboardName: 'Pump artboard',
        width: 320,
        height: 240,
      }).document,
    });
    const payload = new Uint8Array(4096);
    for (let index = 0; index < payload.length; index += 1) payload[index] = index % 251;
    // registerBytes, not register(): jsdom Blobs lack arrayBuffer() and the
    // Response fallback garbles them — the byte path is deterministic here.
    const metadata = assets.registerBytes(payload, {
      mime: 'image/png',
      width: 16,
      height: 16,
    });
    source.add(
      createImage({
        id: 'pump-line-image',
        src: '',
        assetId: metadata.assetId,
        assetMetadata: metadata,
        size: { width: 16, height: 16 },
      }),
      source.rootId,
    );
    // jsdom's Blob lacks arrayBuffer() — blobToBytes is the FileReader path.
    const bytes = await blobToBytes(await source.serializeContainer());

    // The open reader must NEVER serve the pump; the silent sibling must.
    let openReads = 0;
    let silentReads = 0;
    const openReader: ContainerByteReader = {
      size: bytes.length,
      read: async (offset, length, expectedCrc) => {
        openReads += 1;
        const window = bytes.subarray(offset, Math.min(bytes.length, offset + length));
        if (expectedCrc !== undefined && window.length > 0 && crc32(window) !== expectedCrc) {
          throw new Error(`payload checksum mismatch: expected ${expectedCrc.toString(16)}`);
        }
        return window;
      },
    };
    const silentReader: ContainerByteReader = {
      size: bytes.length,
      read: async (offset, length, expectedCrc) => {
        silentReads += 1;
        const window = bytes.subarray(offset, Math.min(bytes.length, offset + length));
        if (expectedCrc !== undefined && window.length > 0 && crc32(window) !== expectedCrc) {
          throw new Error(`payload checksum mismatch: expected ${expectedCrc.toString(16)}`);
        }
        return window;
      },
    };

    const trace = newTraced();
    const loaded = await loadEditorSessionRanged(
      openReader,
      'Pump.studio',
      { mode: 'browser', handle: null },
      trace,
      silentReader,
    );
    const openReadsAfterParse = openReads;
    // Drain the fire-and-forget pump through the store's own gate, then let
    // the pump's .then(report) microtask cascade actually emit its line.
    await loaded.session.store.assetStore.whenAllSourcesReady();
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    trace.finish('Pump.studio');

    // The pump never touched the open (traced) reader.
    expect(openReads).toBe(openReadsAfterParse);
    expect(silentReads).toBeGreaterThanOrEqual(2); // 30B header + data window

    // Exactly ONE aggregate hydrate line next to the summary — never
    // per-asset native-range style lines.
    const reports = traceReports();
    const hydrate = reports.find((report) => report.stage === 'hydrate');
    expect(hydrate).toBeDefined();
    expect(hydrate?.id).toBe(trace.id);
    expect(hydrate?.assets).toBe(1);
    expect(hydrate?.hydrated).toBe(1);
    expect(hydrate?.failed).toBe(0);
    expect(hydrate?.bytes).toBe(payload.length);
    expect(typeof hydrate?.durationMs).toBe('number');
    const summaries = reports.filter((report) => report.file === 'Pump.studio');
    expect(summaries).toHaveLength(1);
  });

  it('v51.7: an empty pump (no deferred assets) stays completely silent', async () => {
    const bytes = await containerBytes('Quiet project', 'Quiet artboard');
    const trace = newTraced();
    const loaded = await loadEditorSessionRanged(
      memoryReader(bytes),
      'Quiet.studio',
      { mode: 'browser', handle: null },
      trace,
    );
    await loaded.session.store.assetStore.whenAllSourcesReady();
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    trace.finish('Quiet.studio');

    // No assets → no hydrate line; the summary alone tells the story.
    const reports = traceReports();
    expect(reports).toHaveLength(1);
    expect(reports[0]?.file).toBe('Quiet.studio');
  });
});
