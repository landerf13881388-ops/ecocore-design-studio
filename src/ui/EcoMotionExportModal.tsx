import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DocumentStore, MotionClip, NodeId, Rect } from '../engine';
import {
  clipDurationMs,
  createCamera,
  encodeGif89a,
  evaluateMotionClipAtTime,
  exportMotionToCssKeyframes,
  exportMotionToFramerMotion,
  exportMotionToGsapTimeline,
  exportMotionToLottieJson,
  renderDocument,
  worldBounds,
} from '../engine';
import { downloadTextFile } from './download';
import { useDocumentForPanel } from './useDocument';

export interface EcoMotionExportModalProps {
  readonly open: boolean;
  readonly store: DocumentStore;
  readonly targetNodeId: NodeId;
  readonly clip: MotionClip;
  readonly onClose: () => void;
}

type ExportFormat = 'css' | 'motion' | 'gsap' | 'lottie' | 'webm' | 'gif';

/**
 * Pure viewport & world-space camera computation for WebM / GIF rendering.
 * `camera.x` and `camera.y` are the world-space top-left coordinates mapped
 * to screen `(0, 0)` (`worldToScreen = (point - camera) * zoom`).
 */
export function computeEcoMotionExportFrame(
  bounds: Rect,
  format: ExportFormat,
): { readonly width: number; readonly height: number; readonly camera: ReturnType<typeof createCamera> } {
  const pad = 16;
  const rawW = Math.max(64, Math.ceil(bounds.width + pad * 2));
  const rawH = Math.max(64, Math.ceil(bounds.height + pad * 2));
  const maxDim = format === 'gif' ? 480 : 1280;
  const scale = Math.min(1, maxDim / Math.max(rawW, rawH));
  const width = Math.max(32, Math.round(rawW * scale));
  const height = Math.max(32, Math.round(rawH * scale));
  const camera = createCamera({
    x: bounds.x - pad,
    y: bounds.y - pad,
    zoom: scale,
  });
  return { width, height, camera };
}

function slugifyFileName(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'ecomotion-animation';
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * EcoMotion standard export modal:
 * - CSS @keyframes (live preview, copy, download .css)
 * - Lottie JSON v5.7 (live preview, copy, download .json)
 * - WebM Video (real Canvas2D MediaRecorder render)
 * - Animated GIF89a (pure-TS zero-dependency encoder)
 */
export function EcoMotionExportModal({
  open,
  store,
  targetNodeId,
  clip,
  onClose,
}: EcoMotionExportModalProps) {
  const doc = useDocumentForPanel(store);
  const [format, setFormat] = useState<ExportFormat>('css');
  const [fps, setFps] = useState<number>(30);
  const [copied, setCopied] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [renderProgress, setRenderProgress] = useState(0);
  const [renderError, setRenderError] = useState<string | null>(null);

  const targetNode = doc.nodes[targetNodeId];
  const durationMs = useMemo(() => Math.max(100, clipDurationMs(clip, 'forward')), [clip]);

  const cssOutput = useMemo(
    () => exportMotionToCssKeyframes(doc.nodes, targetNodeId, clip),
    [doc.nodes, targetNodeId, clip],
  );

  const motionReactOutput = useMemo(
    () => exportMotionToFramerMotion(doc.nodes, targetNodeId, clip),
    [doc.nodes, targetNodeId, clip],
  );

  const gsapOutput = useMemo(
    () => exportMotionToGsapTimeline(doc.nodes, targetNodeId, clip),
    [doc.nodes, targetNodeId, clip],
  );

  const lottieOutput = useMemo(
    () =>
      JSON.stringify(
        exportMotionToLottieJson(doc.nodes, targetNodeId, clip, { fps }),
        null,
        2,
      ),
    [doc.nodes, targetNodeId, clip, fps],
  );

  const isCodeFormat =
    format === 'css' || format === 'motion' || format === 'gsap' || format === 'lottie';

  const activeCodeOutput =
    format === 'css'
      ? cssOutput
      : format === 'motion'
        ? motionReactOutput
        : format === 'gsap'
          ? gsapOutput
          : lottieOutput;

  const fileStem = useMemo(
    () => slugifyFileName(`${targetNode?.name ?? 'scene'}-${clip.name}`),
    [targetNode?.name, clip.name],
  );

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(activeCodeOutput);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }, [activeCodeOutput]);

  const handleDownloadCode = useCallback(() => {
    if (format === 'css') {
      downloadTextFile(`${fileStem}.css`, cssOutput, 'text/css;charset=utf-8');
    } else if (format === 'motion') {
      downloadTextFile(`${fileStem}.motion.tsx`, motionReactOutput, 'text/typescript;charset=utf-8');
    } else if (format === 'gsap') {
      downloadTextFile(`${fileStem}.gsap.ts`, gsapOutput, 'text/typescript;charset=utf-8');
    } else if (format === 'lottie') {
      downloadTextFile(`${fileStem}.json`, lottieOutput, 'application/json;charset=utf-8');
    }
  }, [format, fileStem, cssOutput, motionReactOutput, gsapOutput, lottieOutput]);

  const computeRenderFrame = useCallback(() => {
    const bounds = worldBounds(doc.nodes, targetNodeId) ?? {
      x: 0,
      y: 0,
      width: 320,
      height: 240,
    };
    return computeEcoMotionExportFrame(bounds, format);
  }, [doc.nodes, targetNodeId, format]);

  const handleRenderVideoOrGif = useCallback(async () => {
    setRenderError(null);
    setRendering(true);
    setRenderProgress(0);
    try {
      const { width, height, camera } = computeRenderFrame();
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: format === 'gif' });
      if (ctx === null) {
        throw new Error('2D canvas context unavailable.');
      }

      const effectiveFps = format === 'gif' ? Math.min(20, Math.max(8, fps)) : Math.min(60, Math.max(15, fps));
      const frameCount = Math.max(2, Math.round((durationMs / 1000) * effectiveFps));
      const isArtboardTarget = targetNode?.type === 'frame' && targetNode.isArtboard === true;

      const paintFrameAt = (timeMs: number) => {
        const evaluatedNodes = evaluateMotionClipAtTime(
          doc.nodes,
          targetNodeId,
          clip,
          'forward',
          timeMs,
          { respectSolo: false },
        );
        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = '#0d0e14';
        ctx.fillRect(0, 0, width, height);
        renderDocument(ctx, evaluatedNodes, doc.rootId, {
          camera,
          viewport: { width, height },
          pixelRatio: 1,
          background: '#0d0e14',
          showGrid: false,
          cull: false,
          artboards: isArtboardTarget ? [targetNodeId] : [],
          includeRoots: [targetNodeId],
          variables: doc.variables,
          resolveImageSource: (assetId: string) => store.assetStore.getObjectUrl(assetId),
        });
      };

      if (format === 'gif') {
        const frames: Uint8ClampedArray[] = [];
        for (let i = 0; i < frameCount; i++) {
          const tMs = frameCount <= 1 ? 0 : (i / (frameCount - 1)) * durationMs;
          paintFrameAt(tMs);
          frames.push(ctx.getImageData(0, 0, width, height).data);
          setRenderProgress(Math.round(((i + 1) / frameCount) * 85));
          if (i % 4 === 3) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          }
        }
        const delayCs = Math.max(2, Math.round(100 / effectiveFps));
        const gifBytes = encodeGif89a(frames, width, height, delayCs);
        const arrayBuf = gifBytes.buffer.slice(
          gifBytes.byteOffset,
          gifBytes.byteOffset + gifBytes.byteLength,
        ) as ArrayBuffer;
        setRenderProgress(100);
        triggerBlobDownload(new Blob([arrayBuf], { type: 'image/gif' }), `${fileStem}.gif`);
      } else {
        if (typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
          throw new Error('WebM MediaRecorder is not supported in this browser.');
        }
        const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
          ? 'video/webm;codecs=vp9'
          : 'video/webm';
        const stream = canvas.captureStream(effectiveFps);
        const recorder = new MediaRecorder(stream, { mimeType });
        const chunks: Blob[] = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunks.push(ev.data);
        };
        const finished = new Promise<Blob>((resolve, reject) => {
          recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
          recorder.onerror = () => reject(new Error('Video recording failed.'));
        });
        recorder.start();
        const frameDelayMs = 1000 / effectiveFps;
        for (let i = 0; i < frameCount; i++) {
          const tMs = frameCount <= 1 ? 0 : (i / (frameCount - 1)) * durationMs;
          paintFrameAt(tMs);
          setRenderProgress(Math.round(((i + 1) / frameCount) * 100));
          await new Promise<void>((resolve) => window.setTimeout(resolve, frameDelayMs));
        }
        recorder.stop();
        const blob = await finished;
        triggerBlobDownload(blob, `${fileStem}.webm`);
      }
    } catch (err) {
      setRenderError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setRendering(false);
    }
  }, [computeRenderFrame, format, fps, durationMs, doc, targetNode, targetNodeId, clip, fileStem, store]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || rendering) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, rendering, onClose]);

  if (!open) return null;

  return (
    <div
      className="ecomotion-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Export EcoMotion Animation"
      data-testid="ecomotion-export-modal"
      onClick={() => {
        if (!rendering) onClose();
      }}
    >
      <div className="ecomotion-modal" onClick={(event) => event.stopPropagation()}>
        <div className="ecomotion-modal-head">
          <div className="ecomotion-modal-title-group">
            <h2 className="ecomotion-modal-title">Export EcoMotion</h2>
            <span className="ecomotion-modal-sub">
              {targetNode?.name ?? 'Timeline'} · {clip.name} · {Math.round(durationMs)}ms
            </span>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close export modal"
            disabled={rendering}
            onClick={() => {
              if (!rendering) onClose();
            }}
          >
            ×
          </button>
        </div>

        <div className="ecomotion-modal-tabs" role="tablist" aria-label="Export format">
          {(
            [
              ['css', 'CSS @keyframes'],
              ['motion', 'Motion (React)'],
              ['gsap', 'GSAP'],
              ['lottie', 'Lottie JSON'],
              ['webm', 'WebM'],
              ['gif', 'GIF'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={format === id}
              data-testid={`em-export-tab-${id}`}
              className={`ecomotion-modal-tab${format === id ? ' is-active' : ''}`}
              onClick={() => {
                setFormat(id);
                setRenderError(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="ecomotion-modal-body">
          {isCodeFormat ? (
            <>
              <div className="ecomotion-export-toolbar">
                <span className="ecomotion-export-hint">
                  {format === 'css'
                    ? 'Production CSS keyframes with Cubic-Bezier curves & In/Out visibility'
                    : format === 'motion'
                      ? 'Ready-to-paste React component using motion/react with springs & delays'
                      : format === 'gsap'
                        ? 'GSAP 3 master timeline with exact offsets, easing, and autoAlpha In/Out'
                        : 'Lottie v5.7.4 vector & layer animation payload'}
                </span>
                {format === 'lottie' ? (
                  <label className="ecomotion-fps-field">
                    <span>FPS</span>
                    <select
                      className="select"
                      aria-label="Lottie frame rate"
                      value={fps}
                      onChange={(event) => setFps(Number(event.target.value))}
                    >
                      <option value={24}>24</option>
                      <option value={30}>30</option>
                      <option value={60}>60</option>
                    </select>
                  </label>
                ) : null}
              </div>
              <pre className="ecomotion-export-code" data-testid="ecomotion-export-code">
                {activeCodeOutput}
              </pre>
            </>
          ) : (
            <div className="ecomotion-export-media">
              <p className="ecomotion-export-hint">
                {format === 'webm'
                  ? 'Renders each frame directly from the EcoCore 2D engine into a browser-native WebM video.'
                  : 'Encodes a self-contained looping GIF89a directly in the browser with zero external encoders.'}
              </p>
              <div className="ecomotion-export-media-grid">
                <label className="ecomotion-fps-field">
                  <span>Frame rate</span>
                  <select
                    className="select"
                    aria-label="Export frame rate"
                    value={fps}
                    onChange={(event) => setFps(Number(event.target.value))}
                  >
                    <option value={15}>15 fps</option>
                    <option value={20}>20 fps</option>
                    <option value={30}>30 fps</option>
                    {format === 'webm' ? <option value={60}>60 fps</option> : null}
                  </select>
                </label>
                <span className="ecomotion-export-stat">Duration: {Math.round(durationMs)}ms</span>
              </div>
              {rendering ? (
                <div className="ecomotion-export-progress">
                  <div
                    className="ecomotion-export-progress-fill"
                    style={{ width: `${renderProgress}%` }}
                  />
                  <span>Rendering {renderProgress}%</span>
                </div>
              ) : null}
              {renderError !== null ? (
                <p className="ecomotion-export-error" role="alert">
                  {renderError}
                </p>
              ) : null}
            </div>
          )}
        </div>

        <div className="ecomotion-modal-foot">
          <button
            type="button"
            className="ecomotion-btn-ghost"
            disabled={rendering}
            onClick={() => {
              if (!rendering) onClose();
            }}
          >
            Close
          </button>
          {isCodeFormat ? (
            <div className="ecomotion-modal-foot-actions">
              <button type="button" className="ecomotion-btn-secondary" onClick={handleCopy}>
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button type="button" className="ecomotion-btn-primary" onClick={handleDownloadCode}>
                Download{' '}
                {format === 'css'
                  ? '.css'
                  : format === 'motion'
                    ? '.tsx'
                    : format === 'gsap'
                      ? '.ts'
                      : '.json'}
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="ecomotion-btn-primary"
              disabled={rendering}
              onClick={handleRenderVideoOrGif}
            >
              {rendering
                ? `Rendering ${renderProgress}%…`
                : format === 'webm'
                  ? 'Render & Download .webm'
                  : 'Render & Download .gif'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
