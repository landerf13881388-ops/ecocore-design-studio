import type { Matrix } from '../math/matrix';
import type { Rect } from '../math/rect';
import type { NodeMap } from '../scene/scene';
import type { NodeId } from '../scene/ids';
import type { CornerRadii } from '../scene/node';
import { pathSegments } from '../scene/path';
import { lineCapToSvg } from '../scene/paint';
import type { VariableMap } from '../document/variables';
import type { Camera, ViewportSize } from '../viewport/camera';
import { buildDrawList } from '../render/drawlist';
import type { ImageCommand, PathCommand, RectCommand, ResolvedEffects, ResolvedFill } from '../render/drawlist';
import type { GradientStop } from '../scene/node';
import { sortedGradientStops, stopCss } from '../scene/paint';
import { strokePlan } from '../render/painter';
import type { ImageFit } from '../input/image';
import { buildCanvasFontSpec, layoutText } from '../text/engine';

/**
 * Serialises a document region into a standalone vector SVG.
 *
 * The command list produced by `buildDrawList` is the single source of truth:
 * the raster exporter paints it through Canvas2D and this exporter prints the
 * same commands as SVG elements, so both outputs stay geometry-identical.
 * Strokes mirror the painter's alignment plan (inside/outside grow one way
 * via clip/mask), text mirrors the painter's wrapping and baseline, and
 * bitmap images embed through `preserveAspectRatio`, which matches the
 * engine's fill/contain/cover plans natively.
 */

export interface SvgExportParams {
  readonly nodes: NodeMap;
  readonly rootId: NodeId;
  readonly bounds: Rect;
  readonly scale: number;
  readonly artboards: readonly NodeId[];
  readonly includeRoots?: readonly NodeId[] | undefined;
  readonly variables?: VariableMap | undefined;
  readonly resolveImageSource?: ((assetId: string) => string | null) | undefined;
  /**
   * Turns a resolved image source (object/blob/data URL) into a
   * self-contained data URL for the file. Returning `null`, throwing, or
   * omitting the callback falls back to the painter's placeholder pattern.
   */
  readonly toDataUrl?: ((src: string) => Promise<string | null>) | undefined;
  /** Optional text measurement for wrap parity with the canvas painter. */
  readonly measureText?: ((text: string, font: string) => number) | undefined;
  readonly title?: string;
}

interface FillStyle {
  readonly color: string;
  readonly opacity: number;
}

interface StrokeStyle {
  readonly color: string;
  readonly width: number;
}

function n(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 1000) / 1000;
  return String(rounded);
}

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function matrixAttr(matrix: Matrix): string {
  return `matrix(${n(matrix.a)} ${n(matrix.b)} ${n(matrix.c)} ${n(matrix.d)} ${n(matrix.e)} ${n(matrix.f)})`;
}

function fillAttrs(fill: FillStyle | null): string {
  if (fill === null || fill.opacity <= 0) return ' fill="none"';
  if (fill.opacity >= 1) return ` fill="${esc(fill.color)}"`;
  return ` fill="${esc(fill.color)}" fill-opacity="${n(fill.opacity)}"`;
}

/**
 * Emits the `<linearGradient>`/`<radialGradient>` def for a gradient fill and
 * returns its `fill="url(#id)"` attribute. Coordinates use
 * `gradientUnits="userSpaceOnUse"` in the shape's own local units (fractions
 * × box size), the exact numbers the canvas painter feeds
 * `createLinearGradient`/`createRadialGradient` — the element then carries the
 * node's transform, so the vector output matches the canvas pixel-for-pixel.
 */
function gradientFillAttrs(
  fill: ResolvedFill & { readonly type: 'gradient' },
  width: number,
  height: number,
  defs: string[],
  nextId: (prefix: string) => string,
): string {
  const id = nextId('grad');
  const stops = sortedGradientStops(fill.stops);
  const stopTags = stops
    .map((stop: GradientStop) => {
      const css = stopCss(stop);
      // stopCss yields `rgba(r, g, b, a)`; SVG wants colour and opacity split.
      const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(css);
      const color = match
        ? `rgb(${match[1]}, ${match[2]}, ${match[3]})`
        : esc(stop.color);
      const alpha = match && match[4] !== undefined ? Number(match[4]) : 1;
      return `<stop offset="${n(Math.max(0, Math.min(1, stop.position)))}" stop-color="${color}" stop-opacity="${n(alpha)}"/>`;
    })
    .join('');
  if (fill.gradient.type === 'linear') {
    const { start, end } = fill.gradient;
    defs.push(
      `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n(start.x * width)}" y1="${n(start.y * height)}" x2="${n(end.x * width)}" y2="${n(end.y * height)}">${stopTags}</linearGradient>`,
    );
  } else {
    const { center, radius } = fill.gradient;
    defs.push(
      `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${n(center.x * width)}" cy="${n(center.y * height)}" r="${n(radius * Math.hypot(width, height))}">${stopTags}</radialGradient>`,
    );
  }
  if (fill.opacity <= 0) return ' fill="none"';
  if (fill.opacity >= 1) return ` fill="url(#${id})"`;
  return ` fill="url(#${id})" fill-opacity="${n(fill.opacity)}"`;
}

function strokeAttrs(stroke: StrokeStyle): string {
  return ` stroke="${esc(stroke.color)}" stroke-width="${n(stroke.width)}"`;
}

function pathData(contours: PathCommand['contours']): string {
  const chunks: string[] = [];
  for (const contour of contours) {
    const segments = pathSegments(contour.points, contour.closed);
    const first = segments[0];
    if (first === undefined) continue;
    chunks.push(`M ${n(first.from.x)} ${n(first.from.y)}`);
    for (const segment of segments) {
      if (segment.control1 === undefined || segment.control2 === undefined) {
        chunks.push(`L ${n(segment.to.x)} ${n(segment.to.y)}`);
      } else {
        chunks.push(
          `C ${n(segment.control1.x)} ${n(segment.control1.y)} ${n(segment.control2.x)} ${n(segment.control2.y)} ${n(segment.to.x)} ${n(segment.to.y)}`,
        );
      }
    }
    if (contour.closed) chunks.push('Z');
  }
  return chunks.join(' ');
}

type ShapeBuilder = {
  readonly geometry: string;
  readonly width: number;
  readonly height: number;
};

/**
 * Rect geometry with per-corner radii. A uniform box stays a compact
 * `<rect rx>`; mixed corners become a path because `<rect>` only supports one
 * rx/ry pair. Zero radii degrade to sharp line corners.
 */
function rectGeometry(width: number, height: number, corners: CornerRadii): string {
  const [tl, tr, br, bl] = corners;
  if (tl === tr && tr === br && br === bl) {
    return `<rect x="0" y="0" width="${n(width)}" height="${n(height)}" rx="${n(tl)}"/>`;
  }
  const line = (x: number, y: number): string => `L ${n(x)} ${n(y)}`;
  const arc = (r: number, x: number, y: number): string | null =>
    r > 0 ? `A ${n(r)} ${n(r)} 0 0 1 ${n(x)} ${n(y)}` : null;
  const parts: string[] = [`M ${n(tl)} 0`, line(width - tr, 0)];
  const trArc = arc(tr, width, tr);
  if (trArc !== null) parts.push(trArc);
  parts.push(line(width, height - br));
  const brArc = arc(br, width - br, height);
  if (brArc !== null) parts.push(brArc);
  parts.push(line(bl, height));
  const blArc = arc(bl, 0, height - bl);
  if (blArc !== null) parts.push(blArc);
  parts.push(line(0, tl));
  const tlArc = arc(tl, tl, 0);
  if (tlArc !== null) parts.push(tlArc);
  parts.push('Z');
  return `<path d="${parts.join(' ')}"/>`;
}

function rectShape(command: RectCommand): ShapeBuilder {
  return {
    geometry: rectGeometry(command.width, command.height, command.corners),
    width: command.width,
    height: command.height,
  };
}

function ellipseShape(width: number, height: number): ShapeBuilder {
  return {
    geometry: `<ellipse cx="${n(width / 2)}" cy="${n(height / 2)}" rx="${n(width / 2)}" ry="${n(height / 2)}"/>`,
    width,
    height,
  };
}

/**
 * Fill + aligned stroke for closed shapes, mirroring the painter:
 * `inside` clips a double-width centred stroke to the shape, `outside`
 * masks it to the box-minus-shape region, `center` strokes plainly.
 */
function shapeWithStroke(
  shape: ShapeBuilder,
  fill: ResolvedFill | null,
  stroke: (StrokeStyle & { readonly align: 'center' | 'inside' | 'outside' }) | null,
  defs: string[],
  nextId: (prefix: string) => string,
): string {
  const attrs =
    fill === null
      ? ' fill="none"'
      : fill.type === 'gradient'
        ? gradientFillAttrs(fill, shape.width, shape.height, defs, nextId)
        : fillAttrs({ color: fill.color, opacity: fill.opacity });
  let inner = shape.geometry.replace('/>', `${attrs}/>`);
  if (stroke !== null && stroke.width > 0) {
    const plan = strokePlan(stroke.align, stroke.width);
    const strokeTag = `${strokeAttrs({ ...stroke, width: plan.lineWidth })} fill="none"`;
    if (plan.clip === 'inside') {
      const clipId = nextId('stroke-clip');
      defs.push(`<clipPath id="${clipId}">${shape.geometry}</clipPath>`);
      inner += `<g clip-path="url(#${clipId})"${strokeTag}>${shape.geometry.replace('/>', ' fill="none"/>')}</g>`;
    } else if (plan.clip === 'outside') {
      const maskId = nextId('stroke-mask');
      const outer = stroke.width + 2;
      defs.push(
        `<mask id="${maskId}" maskUnits="userSpaceOnUse" x="${n(-outer)}" y="${n(-outer)}" width="${n(shape.width + outer * 2)}" height="${n(shape.height + outer * 2)}">` +
          `<rect x="${n(-outer)}" y="${n(-outer)}" width="${n(shape.width + outer * 2)}" height="${n(shape.height + outer * 2)}" fill="white"/>` +
          `${shape.geometry.replace('/>', ' fill="black"/>')}</mask>`,
      );
      inner += `<g mask="url(#${maskId})"${strokeTag}>${shape.geometry.replace('/>', ' fill="none"/>')}</g>`;
    } else {
      inner += `<${shape.geometry.slice(1, -2)}${strokeTag}/>`;
    }
  }
  return inner;
}

function preserveAspectRatioFor(fit: ImageFit): string {
  if (fit === 'fill') return 'preserveAspectRatio="none"';
  return fit === 'contain' ? 'preserveAspectRatio="xMidYMid meet"' : 'preserveAspectRatio="xMidYMid slice"';
}

/**
 * Emits an SVG filter for a command's effects and returns the attribute that
 * applies it (`''` when the command carries none). Blur radii map to
 * Gaussian standard deviations at half the CSS/canvas radius, matching how
 * browsers rasterise `blur(r)` and `shadowBlur = r`, so the vector export
 * looks like the canvas.
 */
function effectsFilterAttr(
  effects: ResolvedEffects | undefined,
  defs: string[],
  nextId: (prefix: string) => string,
): string {
  if (effects === undefined) return '';
  const shadow = effects.shadow;
  const blur = effects.blur > 0 ? effects.blur / 2 : 0;
  if (shadow === null && blur <= 0) return '';
  const id = nextId('fx');
  // A generous filter region keeps large offsets/blurs from being clipped.
  const region = 'x="-150%" y="-150%" width="400%" height="400%"';
  const blurPart = blur > 0 ? `<feGaussianBlur stdDeviation="${n(blur)}"/>` : '';
  const shadowPart =
    shadow === null
      ? ''
      : `<feDropShadow dx="${n(shadow.x)}" dy="${n(shadow.y)}" stdDeviation="${n(shadow.blur / 2)}" flood-color="${esc(shadow.color)}" flood-opacity="1"/>`;
  defs.push(`<filter id="${id}" ${region}>${blurPart}${shadowPart}</filter>`);
  return ` filter="url(#${id})"`;
}

export async function buildExportSvg(params: SvgExportParams): Promise<string> {
  const { nodes, rootId, bounds, scale } = params;
  const camera: Camera = { x: bounds.x, y: bounds.y, zoom: scale };
  const viewport: ViewportSize = { width: bounds.width, height: bounds.height };
  const commands = buildDrawList(nodes, rootId, {
    camera,
    viewport,
    cull: false,
    artboards: params.artboards,
    // Board scopes visit only artboards (each clipped to its bounds); a
    // selection mask needs the full walk with the mask applied instead.
    exportArtboards: params.includeRoots === undefined,
    includeRoots: params.includeRoots,
    variables: params.variables,
    resolveImageSource: params.resolveImageSource,
  });

  const defs: string[] = [];
  const body: string[] = [];
  let idCounter = 0;
  const nextId = (prefix: string): string => `${prefix}-${(idCounter += 1)}`;

  for (const command of commands) {
    // v39.2 frosted glass. SVG has no `backdrop-filter`, so the region under
    // a glass shape is rebuilt from the markup emitted so far (the backdrop,
    // in paint order): the sharp backdrop is masked to exclude the glass
    // shape, then a snapshot of the same backdrop is re-emitted blurred and
    // clipped to the shape (filter runs before clip, so the blur lands only
    // inside). Stacking is physical: a later glass node's snapshot already
    // contains the earlier one's rendered glass, and its hole mask hides that
    // area before its own blurred copy fills it. v39.3 adds the brightness
    // (linear feComponentTransfer after the blur, matching the canvas filter
    // chain) and pane-opacity (group opacity on the blurred copy) controls.
    // v39.4 adds saturation (feColorMatrix, between blur and brightness).
    const glass =
      command.kind === 'unclip' ? null : (command.effects?.backgroundBlur ?? null);
    const glassMatrix = command.kind === 'unclip' ? null : command.matrix;
    const glassShape =
      command.kind === 'rect' || command.kind === 'image'
        ? rectGeometry(command.width, command.height, command.corners)
        : command.kind === 'ellipse'
          ? ellipseShape(command.width, command.height).geometry
          : command.kind === 'path'
            ? `<path d="${esc(pathData(command.contours))}"/>`
            : null;
    if (glass !== null && glass.radius > 0 && glassShape !== null && glassMatrix !== null && body.length > 0) {
      const backdrop = body.join('');
      const matrix = matrixAttr(glassMatrix);
      const holeId = nextId('bb-hole');
      const clipId = nextId('bb-clip');
      const blurId = nextId('bb-blur');
      // Mask/clip coordinates live in the referencing group's user space —
      // the export root space the command matrices are expressed in. The
      // region hugs the export bounds (3× cover, no giant raster).
      const rx = -bounds.width;
      const ry = -bounds.height;
      const rw = bounds.width * 3;
      const rh = bounds.height * 3;
      defs.push(
        `<mask id="${holeId}" maskUnits="userSpaceOnUse" x="${n(rx)}" y="${n(ry)}" width="${n(rw)}" height="${n(rh)}">` +
          `<rect x="${n(rx)}" y="${n(ry)}" width="${n(rw)}" height="${n(rh)}" fill="#fff"/>` +
          `${glassShape.replace('/>', ` transform="${matrix}" fill="#000"/>`)}</mask>`,
      );
      defs.push(
        `<clipPath id="${clipId}">${glassShape.replace('/>', ` transform="${matrix}"/>`)}</clipPath>`,
      );
      const saturationPart =
        glass.saturation === 100
          ? ''
          : `<feColorMatrix type="saturate" values="${n(glass.saturation / 100)}"/>`;
      const brightnessPart =
        glass.brightness === 100
          ? ''
          : `<feComponentTransfer><feFuncR type="linear" slope="${n(glass.brightness / 100)}"/><feFuncG type="linear" slope="${n(glass.brightness / 100)}"/><feFuncB type="linear" slope="${n(glass.brightness / 100)}"/></feComponentTransfer>`;
      defs.push(
        `<filter id="${blurId}" x="-150%" y="-150%" width="400%" height="400%">` +
          `<feGaussianBlur stdDeviation="${n(glass.radius / 2)}"/>${saturationPart}${brightnessPart}</filter>`,
      );
      // Group opacity applies AFTER the filter, so a sub-100% pane fades the
      // blurred copy over the sharp backdrop exactly like the canvas pass.
      const paneOpacity = glass.opacity >= 100 ? '' : ` opacity="${n(glass.opacity / 100)}"`;
      body.unshift(`<g mask="url(#${holeId})">`);
      body.push('</g>');
      body.push(`<g clip-path="url(#${clipId})" filter="url(#${blurId})"${paneOpacity}>${backdrop}</g>`);
    }
    const transform =
      command.kind === 'unclip' ? '' : ` transform="${matrixAttr(command.matrix)}"`;
    const opacity =
      command.kind === 'unclip' || command.opacity >= 1 ? '' : ` opacity="${n(command.opacity)}"`;
    const filterAttr =
      command.kind === 'unclip'
        ? ''
        : effectsFilterAttr(command.effects, defs, nextId);
    switch (command.kind) {
      case 'clip': {
        const clipId = nextId('clip');
        defs.push(
          `<clipPath id="${clipId}">${rectGeometry(command.width, command.height, command.corners).replace('/>', ` transform="${matrixAttr(command.matrix)}"/>`)}</clipPath>`,
        );
        body.push(`<g clip-path="url(#${clipId})">`);
        break;
      }
      case 'unclip': {
        body.push('</g>');
        break;
      }
      case 'rect': {
        const shape = rectShape(command);
        body.push(
          `<g${transform}${opacity}${filterAttr}>${shapeWithStroke(shape, command.fill, command.stroke, defs, nextId)}</g>`,
        );
        break;
      }
      case 'ellipse': {
        const shape = ellipseShape(command.width, command.height);
        body.push(
          `<g${transform}${opacity}${filterAttr}>${shapeWithStroke(shape, command.fill, command.stroke, defs, nextId)}</g>`,
        );
        break;
      }
      case 'line': {
        // The cap style is always emitted: `butt` is the SVG default, but an
        // explicit attribute keeps exported markup faithful to the document.
        body.push(
          `<g${transform}${opacity}${filterAttr}><line x1="${n(command.start.x)}" y1="${n(command.start.y)}" x2="${n(command.end.x)}" y2="${n(command.end.y)}" stroke="${esc(command.color)}" stroke-width="${n(command.strokeWidth)}" stroke-linecap="${lineCapToSvg(command.capStyle)}"/></g>`,
        );
        break;
      }
      case 'path': {
        const d = pathData(command.contours);
        const fill = command.contours.some((contour) => contour.closed) ? command.fill : null;
        const fillAttrsValue =
          fill === null
            ? ' fill="none"'
            : fill.type === 'gradient'
              ? gradientFillAttrs(fill, command.width, command.height, defs, nextId)
              : fillAttrs({ color: fill.color, opacity: fill.opacity });
        const fillPart = fill !== null && fill.opacity > 0 ? `<path d="${esc(d)}"${fillAttrsValue}/>` : '';
        const strokePart =
          command.stroke !== null && command.stroke.width > 0
            ? `<path d="${esc(d)}"${strokeAttrs(command.stroke)} fill="none" stroke-linejoin="round" stroke-linecap="round"/>`
            : '';
        body.push(`<g${transform}${opacity}${filterAttr}>${fillPart}${strokePart}</g>`);
        break;
      }
      case 'text': {
        const font = buildCanvasFontSpec({
          fontStyle: command.fontStyle,
          fontWeight: command.fontWeight,
          fontSize: command.fontSize,
          fontFamily: command.fontFamily,
        });
        const measure = params.measureText;
        const laid = layoutText({
          text: command.text,
          fontSize: command.fontSize,
          lineHeight: command.lineHeight,
          autoSize: command.autoSize,
          boxSize: { width: command.width, height: command.height },
          measure: measure === undefined ? null : (value) => measure(value, font),
          letterSpacing: command.letterSpacing,
          paragraphSpacing: command.paragraphSpacing,
          textTransform: command.textTransform,
          verticalAlign: command.verticalAlign,
          verticalTrim: command.verticalTrim,
          textDirection: command.textDirection,
        });
        const isRtl =
          laid.resolvedDirection === 'rtl' || command.textDirection === 'rtl';
        const anchorX =
          command.textAlign === 'center'
            ? command.width / 2
            : command.textAlign === 'right'
              ? command.width
              : 0;
        // In SVG, `text-anchor` is logical (`start`/`end`) and flips when
        // `direction="rtl"` is active (`start` = right edge, `end` = left edge).
        const anchor =
          command.textAlign === 'center'
            ? 'text-anchor="middle"'
            : command.textAlign === 'right'
              ? isRtl
                ? 'text-anchor="start"'
                : 'text-anchor="end"'
              : isRtl
                ? 'text-anchor="end"'
                : 'text-anchor="start"';
        const strokePart =
          command.stroke !== null && command.stroke.width > 0
            ? ` stroke="${esc(command.stroke.color)}" stroke-width="${n(command.stroke.width)}" paint-order="stroke" stroke-linejoin="round"`
            : '';
        const fontStylePart =
          command.fontStyle === 'italic' ? ' font-style="italic"' : '';
        const decorationPart =
          command.textDecoration !== undefined && command.textDecoration !== 'none'
            ? ` text-decoration="${esc(command.textDecoration)}"`
            : '';
        const dirPart = isRtl
          ? ' direction="rtl" unicode-bidi="plaintext"'
          : command.textDirection === 'ltr'
            ? ' direction="ltr"'
            : '';
        const tspans = laid.lines
          .map(
            (line) =>
              `<tspan x="${n(anchorX)}" y="${n(line.baselineY)}">${esc(line.text)}</tspan>`,
          )
          .join('');
        const text =
          `<text font-family="${esc(command.fontFamily)}" font-size="${n(command.fontSize)}" font-weight="${command.fontWeight}"${fontStylePart} letter-spacing="${n(command.letterSpacing)}" fill="${esc(command.color)}"${strokePart}${decorationPart}${dirPart} dominant-baseline="alphabetic" ${anchor} x="${n(anchorX)}">${tspans}</text>`;
        if (command.autoSize === 'fixed') {
          const clipId = nextId('text-clip');
          defs.push(
            `<clipPath id="${clipId}"><rect x="0" y="0" width="${n(command.width)}" height="${n(command.height)}"/></clipPath>`,
          );
          body.push(`<g${transform}${opacity}${filterAttr} clip-path="url(#${clipId})">${text}</g>`);
        } else {
          body.push(`<g${transform}${opacity}${filterAttr}>${text}</g>`);
        }
        break;
      }
      case 'image': {
        body.push(await imageFragment(command, transform, opacity, filterAttr, defs, nextId, params));
        break;
      }
    }
  }

  const width = Math.max(1, Math.round(bounds.width * scale));
  const height = Math.max(1, Math.round(bounds.height * scale));
  const title = params.title === undefined ? '' : `<title>${esc(params.title)}</title>`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    title +
    (defs.length > 0 ? `<defs>${defs.join('')}</defs>` : '') +
    `<g transform="scale(${n(scale)}) translate(${n(-bounds.x)} ${n(-bounds.y)})">` +
    body.join('') +
    `</g></svg>`
  );
}

async function imageFragment(
  command: ImageCommand,
  transform: string,
  opacity: string,
  filterAttr: string,
  defs: string[],
  nextId: (prefix: string) => string,
  params: SvgExportParams,
): Promise<string> {
  const clipId = nextId('img-clip');
  defs.push(
    `<clipPath id="${clipId}">${rectGeometry(command.width, command.height, command.corners)}</clipPath>`,
  );
  let dataUrl: string | null = null;
  if (command.src.length > 0) {
    if (command.src.startsWith('data:')) {
      dataUrl = command.src;
    } else if (params.toDataUrl !== undefined) {
      try {
        dataUrl = await params.toDataUrl(command.src);
      } catch {
        dataUrl = null;
      }
    }
  }
  const inner =
    dataUrl !== null
      ? `<image x="0" y="0" width="${n(command.width)}" height="${n(command.height)}" ${preserveAspectRatioFor(command.fit)} href="${esc(dataUrl)}"/>`
      : `<rect x="0" y="0" width="${n(command.width)}" height="${n(command.height)}" fill="#27303d"/>`;
  const strokePart =
    command.stroke !== null && command.stroke.width > 0
      ? `<g${transform}${opacity}>${rectGeometry(command.width, command.height, command.corners).replace('/>', `${strokeAttrs(command.stroke)} fill="none"/>`)}</g>`
      : '';
  return `<g${transform}${opacity}${filterAttr}><g clip-path="url(#${clipId})">${inner}</g></g>${strokePart}`;
}
