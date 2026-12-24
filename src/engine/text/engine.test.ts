import { describe, expect, it } from 'vitest';
import {
  applyTextTransform,
  applyToPoint,
  buildCanvasFontSpec,
  buildExportSvg,
  captureObbLeafSnapshots,
  computeAnchoredTextPosition,
  computeObbScale,
  computeResize,
  computeSelectionObb,
  computeTextEdgeResizePosition,
  computeTextEditorTransform,
  createFrame,
  createRect,
  createText,
  decorationStrokeMetrics,
  defaultFontMetrics,
  detectTextDirection,
  DocumentStore,
  isComplexCursiveScript,
  layoutText,
  lineHorizontalPlacement,
  loadDocument,
  measureGraphemeRun,
  renderDocument,
  resolveTextDirection,
  saveDocument,
  segmentGraphemes,
  snapResize,
  solveObbMultiResize,
  solveTextSingleTransform,
  worldMatrix,
  type Camera,
  type NodeMap,
} from '../index';
import { measureTextRun } from './wrap';

const mono = (widthPerGlyph = 10) => (text: string) => segmentGraphemes(text).length * widthPerGlyph;

describe('v62.0 Text Engine — Graphemes, BiDi/RTL, Cursive Shaping & Case', () => {
  it('segments complex emoji ZWJ sequences, flags, and combining marks without tearing them apart', () => {
    expect(segmentGraphemes('A👨‍👩‍👧‍👦B')).toEqual(['A', '👨‍👩‍👧‍👦', 'B']);
    expect(segmentGraphemes('🇮🇷✨')).toEqual(['🇮🇷', '✨']);
    expect(segmentGraphemes('e\u0301x')).toEqual(['e\u0301', 'x']);
  });

  it('detects BiDi direction via UAX #9 first-strong character and respects explicit overrides', () => {
    expect(detectTextDirection('Hello world')).toBe('ltr');
    expect(detectTextDirection('سلام دنیای طراحی')).toBe('rtl');
    expect(detectTextDirection('2026 — سلام!')).toBe('rtl');
    expect(detectTextDirection('123456')).toBe('ltr');
    expect(resolveTextDirection('سلام', 'ltr')).toBe('ltr');
    expect(resolveTextDirection('Hello', 'rtl')).toBe('rtl');
    expect(resolveTextDirection('سلام', 'auto')).toBe('rtl');
  });

  it('preserves Arabic/Persian cursive shaping in measureTextRun even when letterSpacing is non-zero', () => {
    expect(isComplexCursiveScript('سلام')).toBe(true);
    expect(isComplexCursiveScript('Hello')).toBe(false);
    const calls: string[] = [];
    const spyMeasure = (value: string): number => {
      calls.push(value);
      return value.length * 8;
    };
    const persianWidth = measureTextRun('سلام', spyMeasure, 4);
    expect(calls).toEqual(['سلام']); // Single intact shaped call, never split into ['س', 'ل', 'ا', 'م']
    expect(persianWidth).toBe(32);

    calls.length = 0;
    const latinWidth = measureGraphemeRun('Hi!', spyMeasure, 2);
    expect(calls).toEqual(['H', 'i', '!']);
    expect(latinWidth).toBe(3 * 8 + 2 * 2);
  });

  it('applies uppercase, lowercase, and title-case transforms consistently', () => {
    expect(applyTextTransform('hello world', 'none')).toBe('hello world');
    expect(applyTextTransform('hello world', 'uppercase')).toBe('HELLO WORLD');
    expect(applyTextTransform('HeLLo WoRLd', 'lowercase')).toBe('hello world');
    expect(applyTextTransform('hello-world (design studio)', 'capitalize')).toBe(
      'Hello-World (Design Studio)',
    );
  });

  it('builds valid Canvas2D font specs with italic style', () => {
    expect(
      buildCanvasFontSpec({
        fontStyle: 'normal',
        fontWeight: 600,
        fontSize: 24,
        fontFamily: 'Inter, sans-serif',
      }),
    ).toBe('600 24px Inter, sans-serif');
    expect(
      buildCanvasFontSpec({
        fontStyle: 'italic',
        fontWeight: 700,
        fontSize: 32,
        fontFamily: 'Georgia, serif',
      }),
    ).toBe('italic 700 32px Georgia, serif');
  });
});

describe('v62.0 Unified layoutText — Paragraph Spacing, Vertical Align, Overflow & BiDi', () => {
  it('applies paragraphSpacing only between explicit paragraphs and not wrapped lines', () => {
    const laid = layoutText({
      text: 'aaaa bbbb\ncccc',
      fontSize: 20,
      lineHeight: 1.5,
      autoSize: 'auto-height',
      boxSize: { width: 50, height: 100 },
      measure: mono(10),
      paragraphSpacing: 16,
    });
    // Paragraph 0 wraps into ['aaaa', 'bbbb'] (y = 0, 30); Paragraph 1 starts at 60 + 16 = 76.
    expect(laid.lines.map((l) => l.text)).toEqual(['aaaa', 'bbbb', 'cccc']);
    expect(laid.lines.map((l) => l.y)).toEqual([0, 30, 76]);
    expect(laid.contentHeight).toBe(106);
    expect(laid.fittedSize).toEqual({ width: 50, height: 106 });
  });

  it('aligns lines vertically inside fixed boxes (top, middle, bottom) and detects overflow', () => {
    const base = {
      text: 'Line 1\nLine 2',
      fontSize: 20,
      lineHeight: 1.2, // 24px per line -> 48px content height
      autoSize: 'fixed' as const,
      boxSize: { width: 200, height: 108 },
      measure: mono(10),
    };
    const top = layoutText({ ...base, verticalAlign: 'top' });
    const mid = layoutText({ ...base, verticalAlign: 'middle' });
    const bot = layoutText({ ...base, verticalAlign: 'bottom' });
    expect(top.verticalOffset).toBe(0);
    expect(top.lines.map((l) => l.y)).toEqual([0, 24]);
    expect(mid.verticalOffset).toBeCloseTo(30, 6);
    expect(mid.lines.map((l) => l.y)).toEqual([30, 54]);
    expect(bot.verticalOffset).toBeCloseTo(60, 6);
    expect(bot.lines.map((l) => l.y)).toEqual([60, 84]);
    expect(bot.overflows).toBe(false);

    const clipped = layoutText({ ...base, boxSize: { width: 200, height: 40 }, paragraphSpacing: 10 });
    expect(clipped.overflows).toBe(true);
  });

  it('resolves mixed per-paragraph BiDi directions in auto mode', () => {
    const laid = layoutText({
      text: 'Hello Studio\nسلام استودیو',
      fontSize: 16,
      lineHeight: 1.4,
      autoSize: 'auto-width',
      boxSize: { width: 100, height: 40 },
      measure: mono(10),
      textDirection: 'auto',
    });
    expect(laid.resolvedDirection).toBe('ltr');
    expect(laid.lines[0]?.direction).toBe('ltr');
    expect(laid.lines[1]?.direction).toBe('rtl');
  });

  it('computes line horizontal placement and decoration metrics cleanly', () => {
    expect(lineHorizontalPlacement('left', 200, 80)).toEqual({ anchorX: 0, leftX: 0 });
    expect(lineHorizontalPlacement('center', 200, 80)).toEqual({ anchorX: 100, leftX: 60 });
    expect(lineHorizontalPlacement('right', 200, 80)).toEqual({ anchorX: 200, leftX: 120 });
    expect(decorationStrokeMetrics('none', 20, 26)).toBeNull();
    expect(decorationStrokeMetrics('underline', 20, 26)?.y).toBeCloseTo(26 + 20 * 0.13, 6);
    expect(decorationStrokeMetrics('line-through', 20, 26, 14)?.y).toBeCloseTo(26 - 14 * 0.42, 6);
  });
});

describe('v62.0 Text Transform & Bounding Box Invariants', () => {
  const localCornerToParent = (
    pos: { x: number; y: number },
    size: { width: number; height: number },
    angle: number,
    fx: number,
    fy: number,
  ) => {
    const cx = pos.x + size.width / 2;
    const cy = pos.y + size.height / 2;
    const ox = (fx - 0.5) * size.width;
    const oy = (fy - 0.5) * size.height;
    return {
      x: cx + Math.cos(angle) * ox - Math.sin(angle) * oy,
      y: cy + Math.sin(angle) * ox + Math.cos(angle) * oy,
    };
  };

  it('keeps center-aligned and right-aligned auto-width text pinned at 0° and 35° rotation', () => {
    const angle = (35 * Math.PI) / 180;
    const originCenter = {
      position: { x: 100, y: 200 },
      size: { width: 80, height: 28 },
      rotation: angle,
      textAlign: 'center' as const,
      autoSize: 'auto-width' as const,
    };
    const nextSize = { width: 220, height: 28 };
    const nextPosCenter = computeAnchoredTextPosition(originCenter, nextSize);
    const beforeMid = localCornerToParent(originCenter.position, originCenter.size, angle, 0.5, 0);
    const afterMid = localCornerToParent(nextPosCenter, nextSize, angle, 0.5, 0);
    expect(afterMid.x).toBeCloseTo(beforeMid.x, 6);
    expect(afterMid.y).toBeCloseTo(beforeMid.y, 6);

    const originRight = { ...originCenter, textAlign: 'right' as const };
    const nextPosRight = computeAnchoredTextPosition(originRight, nextSize);
    const beforeRight = localCornerToParent(originRight.position, originRight.size, angle, 1, 0);
    const afterRight = localCornerToParent(nextPosRight, nextSize, angle, 1, 0);
    expect(afterRight.x).toBeCloseTo(beforeRight.x, 6);
    expect(afterRight.y).toBeCloseTo(beforeRight.y, 6);
  });

  it('keeps the TOP edge rock-solid during auto-height side-edge (e/w) resize at 0° and 35° (no upward jump)', () => {
    for (const deg of [0, 35, -40]) {
      const angle = (deg * Math.PI) / 180;
      const origin = {
        position: { x: 150, y: 120 },
        size: { width: 300, height: 32 },
        rotation: angle,
      };
      // Narrowing width from 300 -> 140 wraps text to 3 lines (height 32 -> 96)
      const nextSize = { width: 140, height: 96 };

      const posE = computeTextEdgeResizePosition(origin, 'e', nextSize, false);
      const beforeTL = localCornerToParent(origin.position, origin.size, angle, 0, 0);
      const afterTL = localCornerToParent(posE, nextSize, angle, 0, 0);
      expect(afterTL.x).toBeCloseTo(beforeTL.x, 6);
      expect(afterTL.y).toBeCloseTo(beforeTL.y, 6);

      const posW = computeTextEdgeResizePosition(origin, 'w', nextSize, false);
      const beforeTR = localCornerToParent(origin.position, origin.size, angle, 1, 0);
      const afterTR = localCornerToParent(posW, nextSize, angle, 1, 0);
      expect(afterTR.x).toBeCloseTo(beforeTR.x, 6);
      expect(afterTR.y).toBeCloseTo(beforeTR.y, 6);

      const posAlt = computeTextEdgeResizePosition(origin, 'e', nextSize, true);
      const beforeTC = localCornerToParent(origin.position, origin.size, angle, 0.5, 0);
      const afterTC = localCornerToParent(posAlt, nextSize, angle, 0.5, 0);
      expect(afterTC.x).toBeCloseTo(beforeTC.x, 6);
      expect(afterTC.y).toBeCloseTo(beforeTC.y, 6);
    }
  });

  it('computes exact rotated CSS transform for inline TextEditor including nested rotated parents', () => {
    const parent = createFrame({
      id: 'f1',
      parent: 'root',
      position: { x: 100, y: 50 },
      size: { width: 400, height: 300 },
      rotation: Math.PI / 6, // 30°
      children: ['t1'],
    });
    const text = createText({
      id: 't1',
      parent: 'f1',
      position: { x: 40, y: 60 },
      size: { width: 160, height: 80 },
      rotation: Math.PI / 12, // +15° -> total 45°
    });
    const nodes: NodeMap = {
      root: createFrame({ id: 'root', children: ['f1'] }),
      f1: parent,
      t1: text,
    };
    const camera: Camera = { x: 10, y: 20, zoom: 1.5 };
    const xform = computeTextEditorTransform(nodes, 't1', camera, 4, 12);
    expect(xform).not.toBeNull();
    expect(xform!.rotationDeg).toBeCloseTo(45, 3);
    expect(xform!.width).toBeCloseTo(160 * 1.5, 4);
    expect(xform!.height).toBeCloseTo((80 + 4) * 1.5, 4);
    expect(xform!.cssTransform).toContain('rotate(45.0000deg)');
    expect(xform!.cssTransform).toContain('translate(0px, 12.000px)'); // (12 - 4) * 1.5 = 12px
    const expectedWorldOrigin = applyToPoint(worldMatrix(nodes, 't1'), { x: 0, y: 0 });
    expect(xform!.worldOrigin.x).toBeCloseTo(expectedWorldOrigin.x, 6);
    expect(xform!.worldOrigin.y).toBeCloseTo(expectedWorldOrigin.y, 6);
  });

  it('scales paragraphSpacing alongside fontSize and letterSpacing during OBB multi-resize', () => {
    const store = new DocumentStore();
    const t = store.add(
      createText({
        id: 'txt',
        position: { x: 100, y: 100 },
        size: { width: 200, height: 80 },
        fontSize: 20,
        letterSpacing: 2,
        paragraphSpacing: 12,
      }),
      store.rootId,
    );
    const leaves = [t.id];
    const obb0 = computeSelectionObb(store.nodes, leaves, 0)!;
    const snapshots = captureObbLeafSnapshots(store.nodes, leaves);
    const scale = computeObbScale(
      obb0,
      'se',
      { x: obb0.center.x + obb0.width * 1.5, y: obb0.center.y + obb0.height * 1.5 },
      { preserveAspect: true, fromCenter: false },
    );
    const solved = solveObbMultiResize(store.nodes, leaves, snapshots, scale);
    const res = solved.get(t.id)!;
    expect(res.fontSize).toBeCloseTo(40, 3);
    expect(res.letterSpacing).toBeCloseTo(4, 3);
    expect(res.paragraphSpacing).toBeCloseTo(24, 3);
  });
});

describe('v62.0 Painter, SVG Export & Persistence Integration', () => {
  it('paints italic, uppercase, underline, paragraphSpacing, and intact Persian cursive runs', () => {
    const store = new DocumentStore();
    store.add(
      createText({
        id: 't-en',
        position: { x: 10, y: 10 },
        size: { width: 300, height: 120 },
        text: 'hello\nworld',
        fontSize: 20,
        lineHeight: 1.5,
        fontStyle: 'italic',
        textTransform: 'uppercase',
        textDecoration: 'underline',
        paragraphSpacing: 14,
      }),
      store.rootId,
    );
    store.add(
      createText({
        id: 't-fa',
        position: { x: 10, y: 160 },
        size: { width: 300, height: 40 },
        text: 'سلام دنیا',
        fontSize: 20,
        letterSpacing: 3, // Even with tracking, Persian must NOT split into individual letters!
        textDirection: 'auto',
      }),
      store.rootId,
    );

    const fillTexts: Array<{ text: string; x: number; y: number; font: string; dir: string }> = [];
    const fillRects: Array<{ x: number; y: number; w: number; h: number }> = [];
    let currentFont = '';
    let currentDir = 'ltr';
    const ctx = {
      save: () => {},
      restore: () => {
        currentDir = 'ltr';
      },
      setTransform: () => {},
      transform: () => {},
      clearRect: () => {},
      fillRect: (x: number, y: number, w: number, h: number) => fillRects.push({ x, y, w, h }),
      beginPath: () => {},
      rect: () => {},
      clip: () => {},
      measureText: (v: string) => ({ width: v.length * 10 }),
      fillText: (text: string, x: number, y: number) =>
        fillTexts.push({ text, x, y, font: currentFont, dir: currentDir }),
      strokeText: () => {},
      set font(v: string) {
        currentFont = v;
      },
      get font() {
        return currentFont;
      },
      set direction(v: string) {
        currentDir = v;
      },
      get direction() {
        return currentDir;
      },
      textBaseline: 'top',
      textAlign: 'left',
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineJoin: 'round',
      globalAlpha: 1,
      shadowColor: 'transparent',
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      filter: 'none',
    } as unknown as CanvasRenderingContext2D;

    renderDocument(ctx, store.nodes, store.rootId, {
      camera: { x: 0, y: 0, zoom: 1 },
      viewport: { width: 800, height: 600 },
      pixelRatio: 1,
      background: '#000000',
    });

    expect(fillTexts.map((f) => f.text)).toEqual(['HELLO', 'WORLD', 'سلام دنیا']);
    expect(fillTexts[0]?.font).toContain('italic ');
    // fontSize=20, lineHeight=1.5 -> lineStep=30, ascent=17.6, descent=4.4, halfLeading=4
    // line 0 baselineY = 4 + 17.6 = 21.6; line 1 baselineY = 21.6 + 30 + 14 (paragraphSpacing) = 65.6
    expect(fillTexts[0]?.y).toBeCloseTo(21.6, 4);
    expect(fillTexts[1]?.y).toBeCloseTo(65.6, 4);
    expect(fillTexts[2]?.dir).toBe('rtl');
    // Underline painted for HELLO and WORLD (2 fillRects beyond background clears if any)
    expect(fillRects.length).toBeGreaterThanOrEqual(2);
  });

  it('exports v62.0 typography attributes to SVG and round-trips through JSON persistence', async () => {
    const store = new DocumentStore();
    store.add(
      createText({
        id: 't-svg',
        position: { x: 20, y: 20 },
        size: { width: 240, height: 100 },
        text: 'hello\nسلام',
        fontSize: 18,
        lineHeight: 1.5,
        fontStyle: 'italic',
        textDecoration: 'underline',
        textTransform: 'uppercase',
        paragraphSpacing: 12,
        verticalAlign: 'middle',
        textDirection: 'rtl',
        autoSize: 'fixed',
      }),
      store.rootId,
    );

    const svg = await buildExportSvg({
      nodes: store.nodes,
      rootId: store.rootId,
      bounds: { x: 0, y: 0, width: 300, height: 200 },
      scale: 1,
      artboards: [],
      includeRoots: ['t-svg'],
      measureText: (v: string) => v.length * 10,
    });
    expect(svg).toContain('font-style="italic"');
    expect(svg).toContain('text-decoration="underline"');
    expect(svg).toContain('direction="rtl"');
    expect(svg).toContain('>HELLO</tspan>');
    expect(svg).toContain('>سلام</tspan>');

    // Persistence round-trip
    const json = saveDocument(store.document);
    const restored = loadDocument(json);
    const node = restored.nodes['t-svg'];
    expect(node?.type).toBe('text');
    if (node?.type === 'text') {
      expect(node.fontStyle).toBe('italic');
      expect(node.textDecoration).toBe('underline');
      expect(node.textTransform).toBe('uppercase');
      expect(node.paragraphSpacing).toBe(12);
      expect(node.verticalAlign).toBe('middle');
      expect(node.textDirection).toBe('rtl');
    }
  });
});

describe('v63.0 True Font Metrics, Vertical Trim & Unified Post-Snap Text Transform (Model A)', () => {
  it('defaults createText to Figma Auto lineHeight (1.2) and computes symmetric half-leading', () => {
    const t = createText({ text: 'Hello Gemini', fontSize: 64 });
    expect(t.lineHeight).toBe(1.2);
    const metrics = defaultFontMetrics(64);
    const laid = layoutText({
      text: 'Hello Gemini',
      fontSize: 64,
      lineHeight: 1.2,
      autoSize: 'auto-width',
      boxSize: { width: 400, height: 80 },
      measure: mono(32),
      fontMetrics: metrics,
    });
    const lineStep = 64 * 1.2; // 76.8
    const expectedHalfLeading = (lineStep - (metrics.ascent + metrics.descent)) / 2;
    expect(laid.halfLeading).toBeCloseTo(expectedHalfLeading, 6);
    expect(laid.topTrim).toBe(0);
    expect(laid.bottomTrim).toBe(0);
    expect(laid.contentHeight).toBeCloseTo(lineStep, 6);
    expect(laid.lines[0]?.baselineY).toBeCloseTo(expectedHalfLeading + metrics.ascent, 6);
    // Symmetric leading: top margin above ascent === bottom margin below descent.
    const topSpace = (laid.lines[0]?.baselineY ?? 0) - metrics.ascent;
    const bottomSpace = laid.contentHeight - ((laid.lines[0]?.baselineY ?? 0) + metrics.descent);
    expect(topSpace).toBeCloseTo(bottomSpace, 6);
  });

  it('Vertical trim Cap trims Latin text tightly to capHeight..baseline for exact optical centering', () => {
    const metrics = {
      ascent: 58,
      descent: 15,
      capHeight: 46,
    };
    const laid = layoutText({
      text: 'Login',
      fontSize: 64,
      lineHeight: 1.2,
      autoSize: 'auto-width',
      boxSize: { width: 200, height: 80 },
      measure: mono(30),
      fontMetrics: metrics,
      verticalTrim: 'cap',
    });
    // In Cap trim mode, single-line Latin box height === capHeight with zero dead bottom gap!
    expect(laid.contentHeight).toBeCloseTo(46, 6);
    expect(laid.fittedSize.height).toBeCloseTo(46, 6);
    // Capital top sits at y = 0, alphabetic baseline sits at y = capHeight -> optical center === height / 2!
    expect(laid.lines[0]?.baselineY).toBeCloseTo(46, 6);
    expect(laid.lines[0]!.baselineY - metrics.capHeight).toBeCloseTo(0, 6);
    expect(laid.topTrim).toBeGreaterThan(0);
    expect(laid.bottomTrim).toBeGreaterThan(0);
  });

  it('Vertical trim Cap stays RTL-safe for Persian/Arabic cursive glyphs (trims outer half-leading only)', () => {
    const metrics = {
      ascent: 28,
      descent: 8,
      capHeight: 22,
    };
    const laid = layoutText({
      text: 'سلام دنیای طراحی',
      fontSize: 32,
      lineHeight: 1.4,
      autoSize: 'auto-width',
      boxSize: { width: 300, height: 60 },
      measure: mono(14),
      fontMetrics: metrics,
      verticalTrim: 'cap',
    });
    // Persian retains full ascent + descent so tall cursive ascenders and descenders never clip.
    expect(laid.contentHeight).toBeCloseTo(metrics.ascent + metrics.descent, 6);
    expect(laid.lines[0]?.baselineY).toBeCloseTo(metrics.ascent, 6);
  });

  it('Select (V) mode reshapes text frames cleanly without ever mutating fontSize', () => {
    const origin = {
      position: { x: 100, y: 100 },
      size: { width: 200, height: 24 },
      rotation: 0,
      fontSize: 20,
      letterSpacing: 1,
      paragraphSpacing: 0,
      strokeWidth: 0,
      autoSize: 'auto-width' as const,
    };
    // 1. East handle on auto-width -> switches to auto-height, wraps, keeps fontSize === 20!
    const edgeOut = solveTextSingleTransform({
      mode: 'select',
      handle: 'e',
      origin,
      snappedPosition: { x: 100, y: 100 },
      snappedSize: { width: 80, height: 24 },
      fromCenter: false,
      text: 'hello world design studio',
      lineHeight: 1.2,
      measure: mono(10),
    });
    expect(edgeOut.autoSize).toBe('auto-height');
    expect(edgeOut.fontSize).toBe(20);
    expect(edgeOut.letterSpacing).toBe(1);
    expect(edgeOut.size.width).toBe(80);
    expect(edgeOut.size.height).toBeGreaterThan(24);
    expect(edgeOut.position.y).toBeCloseTo(100, 6); // Top edge stays pinned

    // 2. Corner handle (se) -> switches to fixed, exact snapped box, keeps fontSize === 20!
    const cornerOut = solveTextSingleTransform({
      mode: 'select',
      handle: 'se',
      origin,
      snappedPosition: { x: 100, y: 100 },
      snappedSize: { width: 320, height: 140 },
      fromCenter: false,
      text: 'hello world design studio',
      lineHeight: 1.2,
      measure: mono(10),
    });
    expect(cornerOut.autoSize).toBe('fixed');
    expect(cornerOut.fontSize).toBe(20);
    expect(cornerOut.letterSpacing).toBe(1);
    expect(cornerOut.size).toEqual({ width: 320, height: 140 });
    expect(cornerOut.scaleRatio).toBe(1);
  });

  it('Scale (K) + Smart Guides lock produces ZERO font sliding inside the sticky snap zone', () => {
    // Reproduces Screenshots 3 & 4: "Start" text scaled via SE handle while its bottom edge
    // snaps onto a sibling button's bottom edge at y = 200. Moving cursor inside the sticky
    // snap zone must freeze BOTH the bounding box AND fontSize/letterSpacing identically.
    const store = new DocumentStore();
    const startText = createText({
      id: 'start-text',
      position: { x: 100, y: 100 },
      size: { width: 120, height: 60 },
      text: 'Start',
      fontSize: 40,
      letterSpacing: 2,
      paragraphSpacing: 8,
      autoSize: 'auto-width',
    });
    store.add(startText, store.rootId);
    const siblingTarget = store.add(
      createRect({
        id: 'sibling-btn',
        position: { x: 400, y: 100 },
        size: { width: 120, height: 100 }, // bottom edge is y = 200
      }),
      store.rootId,
    );

    const origin = {
      position: { ...startText.position },
      size: { ...startText.size },
      rotation: 0,
      fontSize: startText.fontSize,
      letterSpacing: startText.letterSpacing,
    };

    const solvedFontSizes: number[] = [];
    const solvedLetterSpacings: number[] = [];
    const solvedHeights: number[] = [];

    // Cursor moves across 5 positions inside the ±5px Smart Guide snap zone around y = 200
    // (ideal 2:1 aspect cursor X = 100 + (y - 100) * 2)
    for (const cursorY of [197.5, 199, 200, 201, 202.5]) {
      const cursorX = 100 + (cursorY - 100) * 2;
      const proposed = computeResize(origin, 'se', { x: cursorX, y: cursorY }, {
        preserveAspect: true,
        fromCenter: false,
        scaleMode: true,
      });
      const snapped = snapResize(store.nodes, startText.id, origin, 'se', proposed, {
        zoom: 1,
        candidateIds: [siblingTarget.id],
        artboardIds: [],
        preserveAspect: true,
        fromCenter: false,
        snapEnabled: true,
      });
      const solved = solveTextSingleTransform({
        mode: 'scale',
        handle: 'se',
        origin: {
          ...origin,
          paragraphSpacing: 8,
          strokeWidth: 0,
          autoSize: startText.autoSize,
        },
        snappedPosition: snapped.result.position,
        snappedSize: snapped.result.size,
        fromCenter: false,
        text: startText.text,
        lineHeight: startText.lineHeight,
        measure: mono(20),
      });
      solvedHeights.push(solved.size.height);
      solvedFontSizes.push(solved.fontSize);
      solvedLetterSpacings.push(solved.letterSpacing);
      // Direct snapResize result must ALSO agree 100% with post-snap fontSize!
      expect(snapped.result.fontSize).toBeCloseTo(solved.fontSize, 6);
      expect(snapped.result.letterSpacing).toBeCloseTo(solved.letterSpacing, 6);
    }

    // Every single cursor position inside the snap zone snaps to height = 100 (y = 200)
    // and yields the EXACT same fontSize (40 * 100/60 = 66.6667) with 0.000px drift!
    const expectedScale = 100 / 60;
    for (let i = 0; i < solvedFontSizes.length; i++) {
      expect(solvedHeights[i]).toBeCloseTo(100, 6);
      expect(solvedFontSizes[i]).toBeCloseTo(40 * expectedScale, 6);
      expect(solvedLetterSpacings[i]).toBeCloseTo(2 * expectedScale, 6);
      expect(Math.abs(solvedFontSizes[i]! - solvedFontSizes[0]!)).toBeLessThan(1e-9);
    }
  });

  it('persists verticalTrim: cap cleanly through JSON save/load round-trip', () => {
    const store = new DocumentStore();
    store.add(
      createText({
        id: 't-cap',
        position: { x: 40, y: 40 },
        size: { width: 160, height: 48 },
        text: 'Login',
        fontSize: 64,
        verticalTrim: 'cap',
      }),
      store.rootId,
    );
    const restored = loadDocument(saveDocument(store.document));
    const node = restored.nodes['t-cap'];
    expect(node?.type).toBe('text');
    if (node?.type === 'text') {
      expect(node.verticalTrim).toBe('cap');
      expect(node.lineHeight).toBe(1.2);
    }
  });
});

