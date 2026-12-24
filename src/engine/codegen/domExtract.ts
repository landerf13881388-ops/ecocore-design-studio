import type {
  LayoutCounterAlign,
  LayoutMode,
  LayoutPadding,
  LayoutPrimaryAlign,
  TextNode,
} from '../scene/node';

type TextAlign = TextNode['textAlign'];
import {
  parseBoxShadowCss,
  parseCssColorToHex,
  parseLinearGradientCss,
  parsePreviewHtmlFallback,
  type CapturedElementNode,
} from './syncToDesign';
import { compileTailwindCssForHtml } from './tailwindLite';
import {
  extractMotionSpecsForElement,
  parseCssMotionCatalog,
  type CssMotionCatalog,
} from './extractMotionFromCode';

const SKIP_TAGS = new Set(['script', 'style', 'link', 'meta', 'noscript', 'template', 'head']);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parsePxNumber(raw: string | null | undefined, fallback = 0): number {
  if (!raw) return fallback;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

function mapJustifyContent(val: string): LayoutPrimaryAlign | undefined {
  switch (val) {
    case 'center':
      return 'center';
    case 'flex-end':
    case 'end':
      return 'end';
    case 'space-between':
      return 'space-between';
    case 'space-around':
      return 'space-around';
    case 'space-evenly':
      return 'space-evenly';
    case 'flex-start':
    case 'start':
    case 'normal':
      return 'start';
    default:
      return undefined;
  }
}

function mapAlignItems(val: string): LayoutCounterAlign | undefined {
  switch (val) {
    case 'center':
      return 'center';
    case 'flex-end':
    case 'end':
      return 'end';
    case 'stretch':
      return 'stretch';
    case 'flex-start':
    case 'start':
      return 'start';
    default:
      return undefined;
  }
}

function mapTextAlign(val: string): TextAlign {
  if (val === 'center') return 'center';
  if (val === 'right' || val === 'end') return 'right';
  return 'left';
}

function parseGridTrackCount(raw: string | null | undefined): number | undefined {
  if (!raw || raw === 'none' || raw === 'auto') return undefined;
  const parts = raw
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.length > 0 && tok !== 'none' && !tok.startsWith('['));
  if (parts.length < 1) return undefined;
  return Math.max(1, Math.min(12, parts.length));
}

function parseGridTrackWidths(raw: string | null | undefined): number[] {
  if (!raw || raw === 'none' || raw === 'auto') return [];
  return raw
    .trim()
    .split(/\s+/)
    .map((tok) => parseFloat(tok))
    .filter((n) => Number.isFinite(n) && n > 0);
}

function parseGridSpan(startRaw: string, endRaw: string): number | undefined {
  const spanMatch = /span\s+(\d+)/i.exec(endRaw) ?? /span\s+(\d+)/i.exec(startRaw);
  if (spanMatch) {
    const n = parseInt(spanMatch[1]!, 10);
    if (Number.isFinite(n) && n > 1) return Math.min(12, n);
  }
  const s = parseInt(startRaw, 10);
  const e = parseInt(endRaw, 10);
  if (Number.isFinite(s) && Number.isFinite(e) && e > s && e - s > 1) {
    return Math.min(12, e - s);
  }
  return undefined;
}

function inferElementName(el: Element): string | undefined {
  const aria = el.getAttribute('aria-label')?.trim();
  if (aria) return aria;
  const id = el.getAttribute('id')?.trim();
  if (id && !id.startsWith('ec-')) return id;
  if (id && id.startsWith('ec-')) {
    return id
      .slice(3)
      .split('-')
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
  }
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea') {
    const placeholder = el.getAttribute('placeholder')?.trim();
    const inputName = el.getAttribute('name')?.trim();
    const inputType = el.getAttribute('type')?.trim();
    if (placeholder && placeholder.length <= 28) return placeholder;
    if (inputName) return inputName;
    if (inputType && inputType !== 'text') return `${inputType.charAt(0).toUpperCase()}${inputType.slice(1)} Input`;
    return tag === 'textarea' ? 'Textarea' : 'Input';
  }
  if (tag === 'button') {
    const txt = (el.textContent ?? '').trim().replace(/\s+/g, ' ');
    if (txt.length > 0 && txt.length <= 24) return `Button ${txt}`;
  }
  const classAttr = el.getAttribute('class')?.trim();
  if (classAttr) {
    const firstSemantic = classAttr
      .split(/\s+/)
      .find((c) => c.length > 1 && !c.startsWith('ec-') && !/^(flex|grid|block|inline|relative|absolute|w-|h-|p-|px-|py-|m-|bg-|text-|rounded|border|shadow|gap-|items-|justify-)/.test(c));
    if (firstSemantic) {
      return firstSemantic
        .replace(/[-_]+/g, ' ')
        .split(' ')
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
    }
  }
  return undefined;
}

function isDynamicStatusOrPanelElement(el: Element): boolean {
  if (el.classList.contains('ec-screen')) return false;
  const domId = (el.getAttribute('id') ?? '').trim();
  const cls = el.getAttribute('class') ?? '';
  const dataInitHidden = el.getAttribute('data-initially-hidden') === 'true';
  if (dataInitHidden) return true;
  if (el.hasAttribute('data-node-id')) return true;
  const meta = `${domId} ${cls}`.toLowerCase();
  if (domId && /(error|err|alert|status|msg|message|feedback|result|success|welcome|dashboard|panel|banner|reply|output|hint|warning|toast|logged|profile|chat|transcript|list)/.test(meta)) {
    return true;
  }
  if (/(^|\s)(error|err|alert|status|feedback|banner|toast|dashboard|success)(\s|$)/.test(cls.toLowerCase())) {
    return true;
  }
  return false;
}

function isElementVisible(el: Element, cs: CSSStyleDeclaration, rect: DOMRect): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('data-initially-hidden') === 'true') return false;
  if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  if (parseFloat(cs.opacity || '1') <= 0.001) return false;
  if (rect.width < 0.5 && rect.height < 0.5) return false;
  return true;
}

function parseBackdropBlurPx(raw: string | null | undefined): number | undefined {
  if (!raw || raw === 'none') return undefined;
  const m = /blur\(\s*([\d.]+)px\s*\)/i.exec(raw);
  if (!m) return undefined;
  const val = parseFloat(m[1]!);
  return Number.isFinite(val) && val > 0 ? Math.min(100, round2(val)) : undefined;
}

function findRootArtboardElement(doc: Document, win: Window): Element {
  const body = doc.body;
  const activeScreen = body.querySelector('.ec-screen.is-active');
  if (activeScreen && activeScreen.firstElementChild) {
    return activeScreen.firstElementChild;
  }
  const main = body.querySelector('main');
  if (main) {
    const visibleChildren = Array.from(main.children).filter(
      (c) => !SKIP_TAGS.has(c.tagName.toLowerCase()) && !c.hasAttribute('hidden'),
    );
    if (visibleChildren.length === 1 && visibleChildren[0]) {
      const only = visibleChildren[0];
      if (only.classList.contains('ec-screen') && only.firstElementChild) {
        return only.firstElementChild;
      }
      return only;
    }
    return main;
  }
  const topVisible = Array.from(body.children).filter(
    (c) => !SKIP_TAGS.has(c.tagName.toLowerCase()) && !c.hasAttribute('hidden'),
  );
  if (topVisible.length === 1 && topVisible[0]) {
    const only = topVisible[0];
    const bodyCs = win.getComputedStyle(body);
    const onlyCs = win.getComputedStyle(only);
    const bodyHasRichBg = Boolean(
      parseLinearGradientCss(bodyCs.backgroundImage) || parseCssColorToHex(bodyCs.backgroundColor),
    );
    const onlyBg = parseCssColorToHex(onlyCs.backgroundColor);
    const onlyHasGradient = Boolean(parseLinearGradientCss(onlyCs.backgroundImage));
    const onlyIsGlass =
      Boolean(parseBackdropBlurPx(onlyCs.backdropFilter)) ||
      (!onlyHasGradient && (!onlyBg || onlyBg.alpha < 0.85));
    // Keep body as artboard when a translucent glass card sits on a rich gradient/dark body backdrop
    if (bodyHasRichBg && onlyIsGlass) {
      return body;
    }
    return only;
  }
  return body;
}

interface ParentGridContext {
  readonly colWidth: number;
  readonly colGap: number;
  readonly rowHeight: number;
  readonly rowGap: number;
}

function extractDomDataAttrs(el: Element): Record<string, string> {
  const out: Record<string, string> = {};
  for (const attr of Array.from(el.attributes)) {
    if (attr.name.startsWith('data-') && attr.name !== 'data-node-id') {
      out[attr.name.slice(5)] = attr.value;
    }
  }
  return out;
}

function parseCssSecondsToMs(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const first = raw.split(',')[0]?.trim().toLowerCase() ?? '';
  if (first.endsWith('ms')) {
    const n = parseFloat(first);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
  }
  if (first.endsWith('s')) {
    const n = parseFloat(first) * 1000;
    return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
  }
  return undefined;
}

function captureDomSubtree(
  el: Element,
  win: Window,
  parentRect: DOMRect | null,
  isRoot: boolean,
  depth: number,
  bodyFallbackBg: string | undefined,
  motionCatalog: CssMotionCatalog,
  parentGrid?: ParentGridContext,
): CapturedElementNode | null {
  if (depth > 20) return null;
  const tag = el.tagName.toLowerCase();
  if (SKIP_TAGS.has(tag)) return null;

  const cs = win.getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  const visible = isElementVisible(el, cs, rect);
  const dynamicOrHidden = !isRoot && !visible && isDynamicStatusOrPanelElement(el);
  if (!isRoot && !visible && !dynamicOrHidden) return null;

  const fontSizeEstimate = Math.max(8, round2(parsePxNumber(cs.fontSize, 16)));
  const parentCsForDyn = !isRoot && el.parentElement ? win.getComputedStyle(el.parentElement) : null;
  const parentPadL = parentCsForDyn ? round2(parsePxNumber(parentCsForDyn.paddingLeft, 16)) : 16;
  const parentPadR = parentCsForDyn ? round2(parsePxNumber(parentCsForDyn.paddingRight, 16)) : 16;
  const parentPadT = parentCsForDyn ? round2(parsePxNumber(parentCsForDyn.paddingTop, 16)) : 16;
  const fallbackDynW = parentRect ? Math.max(80, round2(parentRect.width - parentPadL - parentPadR)) : 260;
  const fallbackDynH = Math.max(20, round2(fontSizeEstimate * 1.4));
  const rawRectCollapsed = rect.width < 0.5 && rect.height < 0.5;
  let x = isRoot || !parentRect ? 0 : round2(rect.left - parentRect.left);
  let y = isRoot || !parentRect ? 0 : round2(rect.top - parentRect.top);
  if (!isRoot && parentRect && rawRectCollapsed) {
    let prev = el.previousElementSibling;
    let placed = false;
    while (prev) {
      const pr = prev.getBoundingClientRect();
      if (pr.width > 0.5 || pr.height > 0.5) {
        x = Math.max(0, round2(pr.left - parentRect.left));
        y = Math.max(
          0,
          Math.min(Math.max(0, round2(parentRect.height - fallbackDynH)), round2(pr.bottom - parentRect.top + 8)),
        );
        placed = true;
        break;
      }
      prev = prev.previousElementSibling;
    }
    if (!placed) {
      x = parentPadL;
      y = parentPadT;
    }
  }
  const width = Math.max(1, round2(rect.width || (isRoot ? win.innerWidth : dynamicOrHidden ? fallbackDynW : 1)));
  const height = Math.max(1, round2(rect.height || (isRoot ? win.innerHeight : dynamicOrHidden ? fallbackDynH : 1)));
  const isExplicitlyHidden =
    !isRoot &&
    (el.hasAttribute('hidden') ||
      el.getAttribute('data-initially-hidden') === 'true' ||
      cs.display === 'none' ||
      cs.visibility === 'hidden' ||
      parseFloat(cs.opacity || '1') <= 0.001);

  const gradient = parseLinearGradientCss(cs.backgroundImage);
  const bgParsed = !gradient
    ? parseCssColorToHex(cs.backgroundColor) ?? (isRoot ? parseCssColorToHex(bodyFallbackBg) : null)
    : null;

  const borderTopWidth = parsePxNumber(cs.borderTopWidth, 0);
  const borderLeftWidth = parsePxNumber(cs.borderLeftWidth, 0);
  const borderWidth = Math.max(borderTopWidth, borderLeftWidth);
  const borderParsed =
    borderWidth > 0 && cs.borderTopStyle !== 'none'
      ? parseCssColorToHex(cs.borderTopColor)
      : null;

  const cornerRadius = parsePxNumber(cs.borderTopLeftRadius, 0);
  const opacity = Number.isFinite(parseFloat(cs.opacity)) ? parseFloat(cs.opacity) : 1;
  const shadow = parseBoxShadowCss(cs.boxShadow) ?? undefined;
  const backdropBlur = parseBackdropBlurPx(cs.backdropFilter);
  const clipsContent = cs.overflow === 'hidden' || cs.overflowX === 'hidden' || cs.overflowY === 'hidden';

  const fontSize = Math.max(8, round2(parsePxNumber(cs.fontSize, 16)));
  const rawWeight = parseInt(cs.fontWeight, 10);
  const fontWeight = Number.isFinite(rawWeight) ? rawWeight : cs.fontWeight === 'bold' ? 700 : 400;
  const rawLineHeight = parsePxNumber(cs.lineHeight, 0);
  const lineHeight = rawLineHeight > 0 ? round2(rawLineHeight / fontSize) : 1.3;
  const letterSpacing = round2(parsePxNumber(cs.letterSpacing, 0));
  const textColorParsed = parseCssColorToHex(cs.color);
  const textAlign = mapTextAlign(cs.textAlign);
  const fontFamily = cs.fontFamily || 'Plus Jakarta Sans, system-ui, sans-serif';

  const childElements = Array.from(el.children).filter(
    (c) => !SKIP_TAGS.has(c.tagName.toLowerCase()),
  );

  // Collect direct non-empty text child nodes
  const directTextNodes = Array.from(el.childNodes).filter(
    (n): n is Text => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0,
  );
  const directText = directTextNodes.map((n) => (n.textContent ?? '').trim()).join(' ');
  const hasVisualBox = Boolean(bgParsed || gradient || (borderParsed && borderWidth > 0) || shadow);

  const nodeId = el.getAttribute('data-node-id')?.trim() || undefined;
  const name = inferElementName(el);
  const domId = el.getAttribute('id')?.trim() || undefined;
  const classList = Array.from(el.classList);
  const dataAttrs = extractDomDataAttrs(el);
  const onclickAttr = el.getAttribute('onclick')?.trim() || undefined;
  const motionSpecs = extractMotionSpecsForElement(
    (sel) => {
      try {
        return el.matches(sel);
      } catch {
        return false;
      }
    },
    {
      classList,
      computedTransitionDurationMs: parseCssSecondsToMs(cs.transitionDuration),
      computedTransitionTiming: cs.transitionTimingFunction || undefined,
      computedAnimationName: cs.animationName || undefined,
      computedAnimationDurationMs: parseCssSecondsToMs(cs.animationDuration),
      computedAnimationIterationCount: cs.animationIterationCount || undefined,
      computedAnimationDirection: cs.animationDirection || undefined,
    },
    motionCatalog,
  );

  // Case 1: Pure leaf text element (e.g. <h1>, <p>, <span> without fill/border/shadow, or dynamic status placeholder)
  const isLeafTextTag = tag === 'p' || tag === 'span' || tag === 'small' || tag === 'label' || /^h[1-6]$/.test(tag) || tag === 'div';
  if (
    !isRoot &&
    childElements.length === 0 &&
    !hasVisualBox &&
    tag !== 'input' &&
    tag !== 'textarea' &&
    (directText.length > 0 || (dynamicOrHidden && isLeafTextTag))
  ) {
    return {
      tag,
      ...(nodeId ? { nodeId } : {}),
      ...(name ? { name } : {}),
      isText: true,
      text: directText,
      x,
      y,
      width,
      height,
      opacity,
      fontFamily,
      fontSize,
      fontWeight,
      lineHeight,
      letterSpacing,
      textAlign,
      ...(textColorParsed ? { textColor: textColorParsed.hex } : {}),
      ...(domId ? { domId } : {}),
      ...(classList.length > 0 ? { classList } : {}),
      ...(Object.keys(dataAttrs).length > 0 ? { dataAttrs } : {}),
      ...(onclickAttr ? { onclickAttr } : {}),
      ...(isExplicitlyHidden ? { initiallyHidden: true } : {}),
      ...(motionSpecs.length > 0 ? { motionSpecs } : {}),
      children: [],
    };
  }

  // Compute layout properties before recursing so children know if their parent is a CSS Grid
  let layoutMode: LayoutMode | undefined;
  let layoutGap: number | undefined;
  let layoutRowGap: number | undefined;
  let layoutPadding: LayoutPadding | undefined;
  let layoutPrimaryAlign: LayoutPrimaryAlign | undefined;
  let layoutCounterAlign: LayoutCounterAlign | undefined;
  let layoutReverse: boolean | undefined;
  let gridColumns: number | undefined;
  let ownGridCtx: ParentGridContext | undefined;

  const pt = round2(parsePxNumber(cs.paddingTop, 0));
  const pr = round2(parsePxNumber(cs.paddingRight, 0));
  const pb = round2(parsePxNumber(cs.paddingBottom, 0));
  const pl = round2(parsePxNumber(cs.paddingLeft, 0));
  const hasPadding = pt > 0 || pr > 0 || pb > 0 || pl > 0;

  if (cs.display === 'flex' || cs.display === 'inline-flex') {
    if (cs.flexWrap === 'wrap') layoutMode = 'wrap';
    else if (cs.flexDirection.startsWith('column')) layoutMode = 'vertical';
    else layoutMode = 'horizontal';

    if (cs.flexDirection.endsWith('-reverse')) {
      layoutReverse = true;
    } else if (layoutMode === 'horizontal' && cs.direction === 'rtl') {
      layoutReverse = true;
    }

    const gapVal = parsePxNumber(
      layoutMode === 'vertical'
        ? cs.rowGap !== 'normal'
          ? cs.rowGap
          : cs.columnGap
        : cs.columnGap !== 'normal'
          ? cs.columnGap
          : cs.rowGap,
      0,
    );
    if (gapVal > 0) layoutGap = round2(gapVal);
    if (hasPadding) layoutPadding = [pt, pr, pb, pl];
    layoutPrimaryAlign = mapJustifyContent(cs.justifyContent);
    layoutCounterAlign = mapAlignItems(cs.alignItems);
  } else if (cs.display === 'grid' || cs.display === 'inline-grid') {
    layoutMode = 'grid';
    gridColumns = parseGridTrackCount(cs.gridTemplateColumns);
    const colGapVal = parsePxNumber(cs.columnGap !== 'normal' ? cs.columnGap : cs.rowGap, 0);
    const rowGapVal = parsePxNumber(cs.rowGap !== 'normal' ? cs.rowGap : cs.columnGap, 0);
    if (colGapVal > 0) layoutGap = round2(colGapVal);
    if (rowGapVal > 0) layoutRowGap = round2(rowGapVal);
    if (hasPadding) layoutPadding = [pt, pr, pb, pl];

    const colWidths = parseGridTrackWidths(cs.gridTemplateColumns);
    const rowHeights = parseGridTrackWidths(cs.gridTemplateRows);
    if (colWidths.length > 0) {
      const avgColW = colWidths.reduce((a, b) => a + b, 0) / colWidths.length;
      const avgRowH =
        rowHeights.length > 0
          ? rowHeights.reduce((a, b) => a + b, 0) / rowHeights.length
          : 0;
      ownGridCtx = {
        colWidth: avgColW,
        colGap: colGapVal,
        rowHeight: avgRowH,
        rowGap: rowGapVal,
      };
    }
  }

  // Case 2: Container / Button / Card / Input
  const capturedChildren: CapturedElementNode[] = [];

  for (const childEl of childElements) {
    const childCap = captureDomSubtree(
      childEl,
      win,
      rect,
      false,
      depth + 1,
      undefined,
      motionCatalog,
      ownGridCtx,
    );
    if (childCap) capturedChildren.push(childCap);
  }

  // Direct text inside a styled container (e.g. <button>Sign In</button> or <input placeholder="..." />)
  const inputPlaceholder =
    tag === 'input' || tag === 'textarea'
      ? (el.getAttribute('value')?.trim() || el.getAttribute('placeholder')?.trim() || '')
      : '';
  const embeddedText = directText || inputPlaceholder;

  if (embeddedText.length > 0 && childElements.length === 0) {
    let textX = parsePxNumber(cs.paddingLeft, 8);
    let textY = parsePxNumber(cs.paddingTop, Math.max(4, (height - fontSize * 1.2) / 2));
    let textW = Math.max(16, width - textX - parsePxNumber(cs.paddingRight, 8));
    let textH = Math.max(16, Math.round(fontSize * lineHeight));

    if (directTextNodes.length > 0 && el.ownerDocument) {
      try {
        const range = el.ownerDocument.createRange();
        range.selectNodeContents(directTextNodes[0]!);
        const textRect = range.getBoundingClientRect();
        if (textRect.width > 0.5 && textRect.height > 0.5) {
          textX = round2(textRect.left - rect.left);
          textY = round2(textRect.top - rect.top);
          textW = Math.max(12, round2(textRect.width + 4));
          textH = Math.max(12, round2(textRect.height + 2));
        }
      } catch {
        // Fallback to padded dimensions
      }
    }

    // Native <button> centers its label even when CSS does not set display: flex
    if (tag === 'button' && !layoutMode) {
      layoutMode = 'horizontal';
      layoutPrimaryAlign = 'center';
      layoutCounterAlign = 'center';
    }

    capturedChildren.push({
      tag: 'span',
      isText: true,
      text: embeddedText,
      x: textX,
      y: textY,
      width: textW,
      height: textH,
      fontFamily,
      fontSize,
      fontWeight,
      lineHeight,
      letterSpacing,
      textAlign: tag === 'button' ? 'center' : textAlign,
      textColor: textColorParsed?.hex ?? '#FFFFFF',
      opacity: tag === 'input' && !el.getAttribute('value') ? 0.55 : 1,
      children: [],
    });
  }

  // Detect grid column/row spanning when inside a CSS Grid parent (e.g. wide "0" button)
  let gridColumnSpan = parseGridSpan(cs.gridColumnStart, cs.gridColumnEnd);
  let gridRowSpan = parseGridSpan(cs.gridRowStart, cs.gridRowEnd);
  if (!isRoot && parentGrid) {
    if (!gridColumnSpan && parentGrid.colWidth > 4) {
      const approxCols = Math.round(
        (width + parentGrid.colGap) / (parentGrid.colWidth + parentGrid.colGap),
      );
      if (approxCols >= 2 && approxCols <= 12) gridColumnSpan = approxCols;
    }
    if (!gridRowSpan && parentGrid.rowHeight > 4) {
      const approxRows = Math.round(
        (height + parentGrid.rowGap) / (parentGrid.rowHeight + parentGrid.rowGap),
      );
      if (approxRows >= 2 && approxRows <= 12) gridRowSpan = approxRows;
    }
  }

  const isAbsolute = !isRoot && (cs.position === 'absolute' || cs.position === 'fixed');
  const rawInputType =
    tag === 'input'
      ? (el.getAttribute('type')?.trim().toLowerCase() || 'text')
      : tag === 'textarea'
        ? 'textarea'
        : undefined;
  const rawPlaceholder =
    tag === 'input' || tag === 'textarea'
      ? (el.getAttribute('placeholder')?.trim() || undefined)
      : undefined;
  const rawInputName =
    tag === 'input' || tag === 'textarea'
      ? (el.getAttribute('name')?.trim() || undefined)
      : undefined;
  const rawDefaultValue =
    tag === 'input' || tag === 'textarea'
      ? (el.getAttribute('value')?.trim() || undefined)
      : undefined;

  return {
    tag,
    ...(nodeId ? { nodeId } : {}),
    ...(name ? { name } : {}),
    x,
    y,
    width,
    height,
    ...(bgParsed ? { backgroundColor: bgParsed.hex, backgroundOpacity: bgParsed.alpha } : {}),
    ...(gradient ? { backgroundGradient: gradient } : {}),
    ...(borderParsed && borderWidth > 0 ? { borderColor: borderParsed.hex, borderWidth } : {}),
    cornerRadius,
    opacity,
    clipsContent,
    ...(shadow ? { shadow } : {}),
    ...(backdropBlur ? { backdropBlur } : {}),
    ...(layoutMode ? { layoutMode } : {}),
    ...(layoutGap !== undefined ? { layoutGap } : {}),
    ...(layoutRowGap !== undefined ? { layoutRowGap } : {}),
    ...(layoutReverse ? { layoutReverse: true } : {}),
    ...(isAbsolute ? { isAbsolute: true } : {}),
    ...(gridColumns !== undefined ? { gridColumns } : {}),
    ...(gridColumnSpan !== undefined ? { gridColumnSpan } : {}),
    ...(gridRowSpan !== undefined ? { gridRowSpan } : {}),
    ...(layoutPadding ? { layoutPadding } : {}),
    ...(layoutPrimaryAlign ? { layoutPrimaryAlign } : {}),
    ...(layoutCounterAlign ? { layoutCounterAlign } : {}),
    ...(domId ? { domId } : {}),
    ...(classList.length > 0 ? { classList } : {}),
    ...(Object.keys(dataAttrs).length > 0 ? { dataAttrs } : {}),
    ...(onclickAttr ? { onclickAttr } : {}),
    ...(rawInputType ? { inputType: rawInputType } : {}),
    ...(rawPlaceholder ? { placeholder: rawPlaceholder } : {}),
    ...(rawInputName ? { inputName: rawInputName } : {}),
    ...(rawDefaultValue ? { defaultValue: rawDefaultValue } : {}),
    ...(isExplicitlyHidden ? { initiallyHidden: true } : {}),
    ...(motionSpecs.length > 0 ? { motionSpecs } : {}),
    children: capturedChildren,
  };
}

/**
 * Renders `previewHtml` inside a script-disabled offscreen same-origin iframe (`sandbox="allow-same-origin"`)
 * so Chromium computes pixel-accurate layout boxes, resolved CSS/Tailwind styles, gradients, shadows,
 * borders, and typography — then extracts a `CapturedElementNode` tree ready for `applyCapturedTreeToDocument`.
 *
 * Falls back cleanly to `parsePreviewHtmlFallback` in headless Node environments.
 */
export async function extractCapturedTreeFromPreviewHtml(
  previewHtml: string,
  viewport: { readonly width: number; readonly height: number } = { width: 1440, height: 900 },
): Promise<CapturedElementNode | null> {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return parsePreviewHtmlFallback(previewHtml, viewport);
  }

  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-same-origin');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.left = '-10000px';
  iframe.style.top = '0px';
  iframe.style.width = `${Math.max(320, Math.round(viewport.width))}px`;
  iframe.style.height = `${Math.max(240, Math.round(viewport.height))}px`;
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';
  iframe.style.border = 'none';

  document.body.appendChild(iframe);

  try {
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      iframe.addEventListener('load', done, { once: true });
      // Strip <script> tags before loading into sandbox="allow-same-origin" iframe
      // so static CSS/layout renders identically with zero blocked-script console errors.
      // If the HTML used Tailwind CDN or utility classes without an inlined <style data-tw-lite>,
      // compile Tailwind utilities directly into CSS so full styles resolve without scripts.
      let sanitizedHtml = previewHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
      if (!sanitizedHtml.includes('data-tw-lite=')) {
        const twCss = compileTailwindCssForHtml(sanitizedHtml);
        if (twCss) {
          const twTag = `<style data-tw-lite="1">\n${twCss}\n</style>`;
          if (/<head[\s>]/i.test(sanitizedHtml)) {
            sanitizedHtml = sanitizedHtml.replace(/<head([^>]*)>/i, `<head$1>\n${twTag}`);
          } else {
            sanitizedHtml = `${twTag}\n${sanitizedHtml}`;
          }
        }
      }
      iframe.srcdoc = sanitizedHtml;
      window.setTimeout(done, 1200);
    });

    // Wait one animation frame for layout settle
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));

    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc || !win || !doc.body) {
      return parsePreviewHtmlFallback(previewHtml, viewport);
    }

    const bodyStyle = win.getComputedStyle(doc.body);
    const htmlStyle = doc.documentElement ? win.getComputedStyle(doc.documentElement) : null;
    const bodyBg =
      parseCssColorToHex(bodyStyle.backgroundColor)
        ? bodyStyle.backgroundColor
        : htmlStyle?.backgroundColor;

    const styleText = Array.from(doc.querySelectorAll('style'))
      .map((s) => s.textContent ?? '')
      .join('\n');
    const motionCatalog = parseCssMotionCatalog(styleText || previewHtml);

    const rootEl = findRootArtboardElement(doc, win);
    const captured = captureDomSubtree(rootEl, win, null, true, 0, bodyBg, motionCatalog);
    return captured ?? parsePreviewHtmlFallback(previewHtml, viewport);
  } catch {
    return parsePreviewHtmlFallback(previewHtml, viewport);
  } finally {
    iframe.remove();
  }
}
