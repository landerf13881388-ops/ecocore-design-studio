import { describe, expect, it } from 'vitest';
import { createCamera } from '../viewport/camera';
import { createFrame, createRect, createText } from '../scene/factory';
import type { NodeMap } from '../scene/scene';
import type { SmartGuide } from '../input/snap';
import {
  chipSize,
  collectHighlightIds,
  crispScreen,
  LINE_OUTLINE_MIN_PX,
  lineHighlightOffsets,
  paintAutoLayoutOverlay,
  paintRotationFeedback,
  paintSmartGuides,
  textNeedsOverflowIndicator,
} from './overlay';

/** Records every draw call the guide painter makes, in screen space. */
function mockCanvas() {
  const lines: number[][] = [];
  const arcs: Array<{ x: number; y: number; r: number }> = [];
  const fills: Array<{ x: number; y: number; w: number; h: number }> = [];
  const rectStrokes: Array<{ x: number; y: number; w: number; h: number }> = [];
  const labels: Array<{ text: string; x: number; y: number }> = [];
  const context = {
    save: () => {},
    restore: () => {},
    setLineDash: () => {},
    beginPath: () => {},
    moveTo: (x: number, y: number) => lines.push([x, y]),
    lineTo: (x: number, y: number) => lines.push([x, y]),
    arc: (x: number, y: number, r: number) => arcs.push({ x, y, r }),
    arcTo: () => {},
    closePath: () => {},
    stroke: () => {},
    fill: () => {},
    fillRect: (x: number, y: number, w: number, h: number) => fills.push({ x, y, w, h }),
    strokeRect: (x: number, y: number, w: number, h: number) => rectStrokes.push({ x, y, w, h }),
    fillText: (text: string, x: number, y: number) => labels.push({ text, x, y }),
  } as unknown as CanvasRenderingContext2D;
  return { context, lines, arcs, fills, rectStrokes, labels };
}

describe('paintSmartGuides spacing overlay', () => {
  it('draws the reference gap, pixel-crisp, and its chip label', () => {
    const { context, lines, labels } = mockCanvas();
    const guide: SmartGuide = {
      axis: 'x',
      position: 30,
      spanStart: 40,
      spanEnd: 80,
      sourceId: 'left',
      sourceAnchor: 'end',
      movingAnchor: 'start',
      kind: 'spacing',
      label: '40.0',
      spacing: {
        axis: 'x',
        start: 40,
        end: 80,
        cross: 30,
        left: 'left',
        right: 'right',
      },
    };

    paintSmartGuides(context, [guide], createCamera({ zoom: 1 }));

    // The measurement line lands on the centre of a device pixel (30 -> 30.5).
    expect(lines).toContainEqual([40, 30.5]);
    expect(lines).toContainEqual([80, 30.5]);
    expect(lines).toContainEqual([40, 26.5]);
    expect(lines).toContainEqual([80, 34.5]);
    // The chip sits above the gap's midpoint, clear of the end ticks.
    expect(labels).toEqual([{ text: '40.0', x: 60, y: 17.5 }]);
  });

  it('maps geometry through the camera before painting', () => {
    const { context, lines } = mockCanvas();
    const guide: SmartGuide = {
      axis: 'x',
      position: 30,
      spanStart: 40,
      spanEnd: 80,
      sourceId: 'left',
      sourceAnchor: 'end',
      movingAnchor: 'start',
      kind: 'spacing',
      label: '40.0',
      spacing: { axis: 'x', start: 40, end: 80, cross: 30, left: 'left', right: 'right' },
    };

    // World 40 at pan 5 / zoom 2 is screen 70; world 80 is screen 150.
    paintSmartGuides(context, [guide], createCamera({ x: 5, y: 5, zoom: 2 }));

    expect(lines).toContainEqual([70, 50.5]);
    expect(lines).toContainEqual([150, 50.5]);
  });
});

describe('paintSmartGuides dimension overlay', () => {
  it('draws one compact size chip for a resize dimension guide', () => {
    const { context, lines, labels } = mockCanvas();
    const guide: SmartGuide = {
      axis: 'x',
      position: 100,
      spanStart: 70,
      spanEnd: 280,
      sourceId: 'target',
      sourceAnchor: 'start',
      movingAnchor: 'start',
      kind: 'dimension',
      label: '160.0',
      measurement: { axis: 'x', start: 100, end: 260, cross: 90 },
    };

    paintSmartGuides(context, [guide], createCamera({ zoom: 1 }));

    // Guide line on the half-pixel; measurement ticks around the reference.
    expect(lines).toContainEqual([100.5, 70]);
    expect(lines).toContainEqual([100.5, 280]);
    expect(lines).toContainEqual([100, 90.5]);
    expect(lines).toContainEqual([260, 90.5]);
    expect(labels).toEqual([{ text: '160.0', x: 180, y: 77.5 }]);
  });
});

describe('smart guide helpers', () => {
  it('crispScreen centres a coordinate on a device pixel', () => {
    expect(crispScreen(30)).toBe(30.5);
    expect(crispScreen(30.7)).toBe(30.5);
    expect(crispScreen(31)).toBe(31.5);
    expect(crispScreen(-4.2)).toBe(-4.5);
    expect(crispScreen(Number.NaN)).toBeNaN();
  });

  it('sizes a chip from its label with a minimum width', () => {
    expect(chipSize('40.0')).toEqual({ width: 4 * 6.6 + 12, height: 17 });
    expect(chipSize('7')).toEqual({ width: 26, height: 17 });
  });

  it('collects every snapped source id, ignoring preview guides', () => {
    const guides: readonly SmartGuide[] = [
      {
        axis: 'x', position: 0, spanStart: 0, spanEnd: 0,
        sourceId: 'a', sourceAnchor: 'start', movingAnchor: 'start',
        kind: 'alignment', sourceIds: ['a', 'b'],
      },
      {
        axis: 'y', position: 0, spanStart: 0, spanEnd: 0,
        sourceId: 'c', sourceAnchor: 'start', movingAnchor: 'start',
        kind: 'spacing', spacing: { axis: 'y', start: 0, end: 1, cross: 0, left: 'c', right: 'd' },
      },
      {
        axis: 'x', position: 0, spanStart: 0, spanEnd: 0,
        sourceId: 'e', sourceAnchor: 'start', movingAnchor: 'start',
        kind: 'dimension',
      },
      {
        axis: 'x', position: 0, spanStart: 0, spanEnd: 0,
        sourceId: 'ignored', sourceAnchor: 'start', movingAnchor: 'start',
        preview: true,
      },
    ];

    expect(collectHighlightIds(guides)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

describe('paintSmartGuides source highlight', () => {
  it('lights up the snapped-to object with a red wash and hairline', () => {
    const { context, fills, rectStrokes } = mockCanvas();
    const nodes = {
      src: createRect({ id: 'src', position: { x: 10, y: 20 }, size: { width: 30, height: 40 } }),
    } as unknown as NodeMap;
    const guide: SmartGuide = {
      axis: 'x', position: 40, spanStart: 20, spanEnd: 60,
      sourceId: 'src', sourceAnchor: 'end', movingAnchor: 'start',
    };

    paintSmartGuides(context, [guide], createCamera({ zoom: 1 }), undefined, nodes);

    expect(fills).toEqual([{ x: 10, y: 20, w: 30, h: 40 }]);
    expect(rectStrokes).toEqual([{ x: 10.5, y: 20.5, w: 29, h: 39 }]);
  });

  it('paints red marker dots with a white ring on the matched anchors', () => {
    const { context, arcs } = mockCanvas();
    const guide: SmartGuide = {
      axis: 'x', position: 30, spanStart: 10, spanEnd: 90,
      sourceId: 's', sourceAnchor: 'end', movingAnchor: 'start',
      markers: [{ x: 30, y: 12 }, { x: 30, y: 34 }],
    };

    paintSmartGuides(context, [guide], createCamera({ zoom: 1 }));

    expect(arcs).toEqual([
      { x: 30.5, y: 12, r: 2.6 },
      { x: 30.5, y: 34, r: 2.6 },
    ]);
  });

  it('strokes an Artboard source highlight without filling the entire Artboard with a red wash', () => {
    const { context, fills, rectStrokes } = mockCanvas();
    const nodes = {
      board: createFrame({
        id: 'board',
        position: { x: 0, y: 0 },
        size: { width: 1200, height: 800 },
        isArtboard: true,
      }),
    } as unknown as NodeMap;
    const guide: SmartGuide = {
      axis: 'x',
      position: 600,
      spanStart: 0,
      spanEnd: 800,
      sourceId: 'board',
      sourceAnchor: 'center',
      movingAnchor: 'center',
    };

    paintSmartGuides(context, [guide], createCamera({ zoom: 1 }), undefined, nodes);

    expect(fills).toEqual([]);
    expect(rectStrokes).toEqual([{ x: 0.5, y: 0.5, w: 1199, h: 799 }]);
  });

  it('nudges colliding measurement chips apart so both labels stay readable', () => {
    const { context, labels } = mockCanvas();
    const g1: SmartGuide = {
      axis: 'x',
      position: 50,
      spanStart: 40,
      spanEnd: 80,
      sourceId: 'a',
      sourceAnchor: 'end',
      movingAnchor: 'start',
      kind: 'spacing',
      label: '40.0',
      spacing: { axis: 'x', start: 40, end: 80, cross: 50, left: 'a', right: 'b' },
    };
    const g2: SmartGuide = {
      axis: 'x',
      position: 50,
      spanStart: 42,
      spanEnd: 82,
      sourceId: 'a',
      sourceAnchor: 'end',
      movingAnchor: 'start',
      kind: 'spacing',
      label: '40.0',
      spacing: { axis: 'x', start: 42, end: 82, cross: 50, left: 'a', right: 'b' },
    };

    paintSmartGuides(context, [g1, g2], createCamera({ zoom: 1 }));

    expect(labels).toHaveLength(2);
    expect(labels[0]?.y).not.toBe(labels[1]?.y);
  });

});

describe('paintRotationFeedback', () => {
  it('paints a compact angle badge in screen-space', () => {
    const labels: Array<{ text: string; x: number; y: number }> = [];
    const context = {
      save: () => {},
      restore: () => {},
      transform: () => {},
      setLineDash: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      fillText: (text: string, x: number, y: number) => labels.push({ text, x, y }),
    } as unknown as CanvasRenderingContext2D;

    paintRotationFeedback(
      context,
      { text: '+15°', point: { x: 100, y: 100 } },
      createCamera({ zoom: 2 }),
    );

    expect(labels).toEqual([{ text: '+15°', x: 100, y: 92 }]);
  });
});

describe('fixed text overflow indicator', () => {
  it('detects wrapped content that exceeds a fixed frame', () => {
    const node = createText({
      autoSize: 'fixed',
      text: 'aa bb cc',
      size: { width: 40, height: 24 },
    });
    expect(textNeedsOverflowIndicator(node, (text) => text.length * 10)).toBe(true);
    expect(
      textNeedsOverflowIndicator(
        { ...node, text: 'aa', size: { width: 40, height: 24 } },
        (text) => text.length * 10,
      ),
    ).toBe(false);
  });

  it('does not report overflow for auto-sized text', () => {
    const node = createText({ autoSize: 'auto-height', text: 'aa bb cc', size: { width: 40, height: 24 } });
    expect(textNeedsOverflowIndicator(node, (text) => text.length * 10)).toBe(false);
  });
});

describe('lineHighlightOffsets', () => {
  it('outlines both edges of a band thick enough to see', () => {
    // A 10px band at 100%: an edge hairline top and bottom, ink untouched
    // between them — so selecting a red line never turns it blue.
    expect(lineHighlightOffsets({ height: 10 }, 1)).toEqual([0, 10]);
    expect(lineHighlightOffsets({ height: 40 }, 0.5)).toEqual([0, 40]);
  });

  it('falls back to the centreline for a hairline-thin band', () => {
    // A 2px band: two edges would smear into one line anyway.
    expect(lineHighlightOffsets({ height: 2 }, 1)).toEqual([1]);
    // Thick in world units but tiny on screen (zoomed far out) reads the same.
    expect(lineHighlightOffsets({ height: 20 }, 0.2)).toEqual([10]);
  });

  it('switches exactly at the threshold', () => {
    const height = LINE_OUTLINE_MIN_PX;
    expect(lineHighlightOffsets({ height }, 1)).toEqual([0, height]);
    expect(lineHighlightOffsets({ height: height - 0.01 }, 1)).toEqual([(height - 0.01) / 2]);
    // Zoom changes which side of the threshold a band sits on.
    expect(lineHighlightOffsets({ height: 4 }, 2)).toEqual([0, 4]);
  });
});

describe('paintAutoLayoutOverlay v53.1 screen-space badges', () => {
  function badgeCanvas() {
    const labels: Array<{ text: string; x: number; y: number }> = [];
    const rects: Array<{ x: number; y: number; w: number; h: number }> = [];
    const context = {
      save: () => {},
      restore: () => {},
      transform: () => {},
      setLineDash: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      arcTo: () => {},
      closePath: () => {},
      stroke: () => {},
      fill: () => {},
      rect: (x: number, y: number, w: number, h: number) => rects.push({ x, y, w, h }),
      fillRect: (x: number, y: number, w: number, h: number) => rects.push({ x, y, w, h }),
      strokeRect: () => {},
      fillText: (text: string, x: number, y: number) => labels.push({ text, x, y }),
      measureText: (text: string) => ({ width: text.length * 6.2 }),
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D;
    return { context, labels, rects };
  }

  function layoutNodes(frameWidth = 260) {
    const nodes = {
      row: createFrame({
        id: 'row',
        position: { x: 100, y: 100 },
        size: { width: frameWidth, height: 80 },
        layoutMode: 'horizontal',
        layoutSizingHorizontal: 'fixed',
        layoutSizingVertical: 'fixed',
        padding: [0, 0, 0, 0],
        itemSpacing: 0,
      }),
      a: createRect({ id: 'a', position: { x: 0, y: 0 }, size: { width: 100, height: 40 } }),
      b: createRect({ id: 'b', position: { x: 100, y: 0 }, size: { width: 100, height: 40 } }),
    } as unknown as NodeMap;
    (nodes.row as unknown as { children: string[] }).children = ['a', 'b'];
    return nodes;
  }

  it('draws the direction badge at a constant screen size regardless of zoom (P2)', () => {
    const atZoom = (zoom: number) => badgeCanvas();

    const near = atZoom(1);
    paintAutoLayoutOverlay(near.context, layoutNodes(), ['row'], null, createCamera({ zoom: 1 }));
    expect(near.labels.map((l) => l.text)).toEqual(['Auto Row']);
    // The pill is anchored above the frame's top-left corner in SCREEN
    // pixels: world (100,100) at zoom 1 → screen (100,100).
    expect(near.rects[0]!.x).toBeCloseTo(100.5, 0);
    expect(near.rects[0]!.y).toBeGreaterThan(70);
    expect(near.rects[0]!.y).toBeLessThan(90);
    expect(near.rects[0]!.h).toBe(17);

    const far = atZoom(0.48);
    paintAutoLayoutOverlay(far.context, layoutNodes(), ['row'], null, createCamera({ zoom: 0.48 }));
    expect(far.labels.map((l) => l.text)).toEqual(['Auto Row']);
    // The font size is fixed screen pixels — NOT scaled by the zoom.
    expect(far.context.font).toContain('10px');
    // The pill anchors at the projected corner: world 100 → screen 48, and
    // keeps the same 17px height at 48% zoom.
    expect(far.rects[0]!.x).toBeGreaterThan(44);
    expect(far.rects[0]!.x).toBeLessThan(52);
    expect(far.rects[0]!.h).toBe(17);
  });

  it('paints an amber Overflow badge when the children do not fit (P0-4)', () => {
    const { context, labels } = badgeCanvas();
    // Two 100-wide children in a 150-wide frame → 50px of overflow.
    paintAutoLayoutOverlay(context, layoutNodes(150), ['row'], null, createCamera({ zoom: 1 }));
    expect(labels.map((l) => l.text)).toContain('Overflow');
  });

  it('paints no Overflow badge when the content fits', () => {
    const { context, labels } = badgeCanvas();
    paintAutoLayoutOverlay(context, layoutNodes(260), ['row'], null, createCamera({ zoom: 1 }));
    expect(labels.map((l) => l.text)).toEqual(['Auto Row']);
  });

  it('paints amber dashed feedback for an Ignore Auto Layout drop', () => {
    const dashes: number[][] = [];
    const strokeStyles: string[] = [];
    const context = {
      save: () => {},
      restore: () => {},
      transform: () => {},
      setLineDash: (value: number[]) => dashes.push([...value]),
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      stroke: () => strokeStyles.push(String(context.strokeStyle)),
      fill: () => {},
      strokeRect: () => {},
      strokeStyle: '#000000',
      lineWidth: 1,
    } as unknown as CanvasRenderingContext2D;
    const frame = createFrame({
      id: 'ignore-frame',
      size: { width: 240, height: 100 },
      layoutMode: 'horizontal',
    });
    const nodes = { [frame.id]: frame } as unknown as NodeMap;

    paintAutoLayoutOverlay(
      context,
      nodes,
      [],
      {
        frameId: frame.id,
        start: { x: 20, y: 10 },
        end: { x: 20, y: 90 },
        positioning: 'absolute',
      },
      createCamera({ zoom: 1 }),
    );

    expect(strokeStyles).toContain('#F59E0B');
    expect(dashes).toContainEqual([6, 4]);
  });
});
