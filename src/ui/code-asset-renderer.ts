import type { EcoBotRenderCodeAssetRequest } from '../engine/agent/types';

export interface RenderedCodeAsset {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly mime: 'image/png';
}

function clampDim(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(16, Math.min(2048, Math.round(value)));
}

function clampScale(value: number): number {
  if (!Number.isFinite(value)) return 2;
  return Math.max(1, Math.min(2, value));
}

function normalizeSvgMarkup(raw: string, width: number, height: number): string {
  const trimmed = raw.trim();
  if (!/<svg\b/i.test(trimmed)) {
    throw new Error('SVG mode requires markup containing an <svg> element.');
  }
  const hasXmlns = /<svg\b[^>]*\bxmlns\s*=/i.test(trimmed);
  if (hasXmlns) return trimmed;
  return trimmed.replace(
    /<svg\b/i,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"`,
  );
}

function isCanvasBlank(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  const sampleW = Math.min(width, 64);
  const sampleH = Math.min(height, 64);
  const data = ctx.getImageData(0, 0, sampleW, sampleH).data;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i]! > 0) return false;
  }
  // Sample full canvas lazily if top-left 64x64 happened to be transparent
  if (width > sampleW || height > sampleH) {
    const full = ctx.getImageData(0, 0, width, height).data;
    const stride = Math.max(4, Math.floor(full.length / 4096) * 4);
    for (let i = 3; i < full.length; i += stride) {
      if (full[i]! > 0) return false;
    }
  }
  return true;
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob === null || blob.size === 0) {
        reject(new Error('Failed to encode rendered canvas as PNG.'));
        return;
      }
      resolve(blob);
    }, 'image/png');
  });
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1 || !dataUrl.startsWith('data:image/png;base64,')) {
    throw new Error('Sandboxed renderer returned invalid PNG data.');
  }
  const base64 = dataUrl.slice(commaIdx + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: 'image/png' });
}

async function renderSvgToPng(
  code: string,
  width: number,
  height: number,
  scale: number,
  backgroundColor?: string,
): Promise<RenderedCodeAsset> {
  const svg = normalizeSvgMarkup(code, width, height);
  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.decoding = 'async';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Browser could not decode the provided SVG markup.'));
      el.src = url;
    });

    const outW = Math.round(width * scale);
    const outH = Math.round(height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (ctx === null) {
      throw new Error('2D canvas context unavailable.');
    }
    if (backgroundColor) {
      ctx.fillStyle = backgroundColor;
      ctx.fillRect(0, 0, outW, outH);
    }
    ctx.drawImage(img, 0, 0, outW, outH);

    if (!backgroundColor && isCanvasBlank(ctx, outW, outH)) {
      throw new Error('Rendered SVG appears completely blank/transparent.');
    }
    const blob = await canvasToPngBlob(canvas);
    return { blob, width: outW, height: outH, mime: 'image/png' };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function buildSandboxedHtmlDoc(
  userCode: string,
  nonce: string,
  width: number,
  height: number,
  scale: number,
  backgroundColor?: string,
): string {
  const outW = Math.round(width * scale);
  const outH = Math.round(height * scale);
  const safeBg = backgroundColor ? JSON.stringify(backgroundColor) : 'null';
  const safeNonce = JSON.stringify(nonce);

  const captureScript = `<script>
(function() {
  var NONCE = ${safeNonce};
  var OUT_W = ${outW};
  var OUT_H = ${outH};
  var BG = ${safeBg};
  var posted = false;
  function send(payload) {
    if (posted) return;
    posted = true;
    payload.type = 'ecocore-asset-png';
    payload.nonce = NONCE;
    window.parent.postMessage(payload, '*');
  }
  function capture() {
    try {
      var canvases = Array.prototype.slice.call(document.querySelectorAll('canvas'));
      var bestCanvas = null;
      var bestArea = 0;
      for (var i = 0; i < canvases.length; i++) {
        var c = canvases[i];
        var area = (c.width || 0) * (c.height || 0);
        if (area > bestArea) {
          bestArea = area;
          bestCanvas = c;
        }
      }
      if (bestCanvas && bestArea > 0) {
        var out = document.createElement('canvas');
        out.width = OUT_W;
        out.height = OUT_H;
        var octx = out.getContext('2d');
        if (!octx) {
          send({ ok: false, error: 'Canvas context unavailable inside sandbox.' });
          return;
        }
        if (BG) {
          octx.fillStyle = BG;
          octx.fillRect(0, 0, OUT_W, OUT_H);
        }
        octx.drawImage(bestCanvas, 0, 0, OUT_W, OUT_H);
        var checkW = Math.min(OUT_W, 64);
        var checkH = Math.min(OUT_H, 64);
        var px = octx.getImageData(0, 0, checkW, checkH).data;
        var hasInk = Boolean(BG);
        if (!hasInk) {
          for (var p = 3; p < px.length; p += 4) {
            if (px[p] > 0) { hasInk = true; break; }
          }
          if (!hasInk) {
            var full = octx.getImageData(0, 0, OUT_W, OUT_H).data;
            var step = Math.max(4, Math.floor(full.length / 4096) * 4);
            for (var q = 3; q < full.length; q += step) {
              if (full[q] > 0) { hasInk = true; break; }
            }
          }
        }
        if (!hasInk) {
          send({ ok: false, error: 'Rendered canvas appears completely blank/transparent.' });
          return;
        }
        send({
          ok: true,
          dataUrl: out.toDataURL('image/png'),
          width: OUT_W,
          height: OUT_H,
        });
        return;
      }
      var svg = document.querySelector('svg');
      if (svg) {
        if (!svg.getAttribute('xmlns')) {
          svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        }
        var markup = new XMLSerializer().serializeToString(svg);
        send({ ok: true, svgMarkup: markup, width: OUT_W, height: OUT_H });
        return;
      }
      send({ ok: false, error: 'No <canvas> or <svg> element found to rasterize in HTML mode.' });
    } catch (err) {
      send({ ok: false, error: err && err.message ? String(err.message) : String(err) });
    }
  }
  window.addEventListener('error', function(e) {
    send({ ok: false, error: e && e.message ? String(e.message) : 'Script error in sandbox.' });
  });
  window.addEventListener('load', function() {
    requestAnimationFrame(function() {
      requestAnimationFrame(capture);
    });
  });
  setTimeout(capture, 4500);
})();
</script>`;

  const hasHtmlWrapper = /<html\b|<body\b/i.test(userCode);
  if (hasHtmlWrapper) {
    if (/<\/body>/i.test(userCode)) {
      return userCode.replace(/<\/body>/i, `${captureScript}\n</body>`);
    }
    return `${userCode}\n${captureScript}`;
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: ${backgroundColor ?? 'transparent'};
  }
  canvas { display: block; }
</style>
</head>
<body>
${userCode}
${captureScript}
</body>
</html>`;
}

async function renderHtmlToPng(
  code: string,
  width: number,
  height: number,
  scale: number,
  backgroundColor?: string,
): Promise<RenderedCodeAsset> {
  const nonce = `ecasset_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const iframe = document.createElement('iframe');
  // Strict sandbox: allow-scripts ONLY (NO allow-same-origin, zero parent/IPC/storage access).
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.left = '-99999px';
  iframe.style.top = '-99999px';
  iframe.style.width = `${width}px`;
  iframe.style.height = `${height}px`;
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';

  const result = await new Promise<{
    ok: boolean;
    error?: string;
    dataUrl?: string;
    svgMarkup?: string;
    width?: number;
    height?: number;
  }>((resolve) => {
    let settled = false;
    const finish = (payload: {
      ok: boolean;
      error?: string;
      dataUrl?: string;
      svgMarkup?: string;
      width?: number;
      height?: number;
    }): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      iframe.remove();
      resolve(payload);
    };

    const onMessage = (event: MessageEvent): void => {
      if (event.source !== iframe.contentWindow) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || data.type !== 'ecocore-asset-png' || data.nonce !== nonce) return;
      finish({
        ok: Boolean(data.ok),
        ...(typeof data.error === 'string' ? { error: data.error } : {}),
        ...(typeof data.dataUrl === 'string' ? { dataUrl: data.dataUrl } : {}),
        ...(typeof data.svgMarkup === 'string' ? { svgMarkup: data.svgMarkup } : {}),
        ...(typeof data.width === 'number' ? { width: data.width } : {}),
        ...(typeof data.height === 'number' ? { height: data.height } : {}),
      });
    };

    const timer = window.setTimeout(() => {
      finish({ ok: false, error: 'Timed out while rendering HTML/Canvas asset.' });
    }, 10_000);

    window.addEventListener('message', onMessage);
    document.body.appendChild(iframe);
    iframe.srcdoc = buildSandboxedHtmlDoc(code, nonce, width, height, scale, backgroundColor);
  });

  if (!result.ok) {
    throw new Error(result.error ?? 'Sandboxed HTML/Canvas rendering failed.');
  }
  if (result.svgMarkup) {
    return renderSvgToPng(result.svgMarkup, width, height, scale, backgroundColor);
  }
  if (!result.dataUrl) {
    throw new Error('Renderer returned no image data.');
  }
  const blob = await dataUrlToBlob(result.dataUrl);
  return {
    blob,
    width: result.width ?? Math.round(width * scale),
    height: result.height ?? Math.round(height * scale),
    mime: 'image/png',
  };
}

/**
 * Renders procedural SVG or sandboxed HTML/Canvas code into a crisp non-blank PNG Blob.
 * SVG renders natively via Image -> Canvas (scripts never execute).
 * HTML/Canvas renders inside a strict `sandbox="allow-scripts"` iframe (no same-origin).
 */
export async function renderCodeAssetToPng(
  request: EcoBotRenderCodeAssetRequest,
): Promise<RenderedCodeAsset> {
  const width = clampDim(request.width, 800);
  const height = clampDim(request.height, 600);
  const scale = clampScale(request.scale);
  if (request.mode === 'svg') {
    return renderSvgToPng(request.code, width, height, scale, request.backgroundColor);
  }
  return renderHtmlToPng(request.code, width, height, scale, request.backgroundColor);
}
