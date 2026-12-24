// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseCssColor, parsePathData, parseSvgToScene, svgContentBounds } from './svg';

describe('svg color parsing', () => {
  it('reads hex, rgb and named colors', () => {
    expect(parseCssColor('#f00')?.hex).toBe('#ff0000');
    expect(parseCssColor('#4A90D9')?.hex).toBe('#4a90d9');
    expect(parseCssColor('#ff880066')?.alpha).toBeCloseTo(0.4, 1);
    expect(parseCssColor('rgb(255, 0, 10)')?.hex).toBe('#ff000a');
    expect(parseCssColor('rgba(0, 128, 255, 0.5)')?.hex).toBe('#0080ff');
    expect(parseCssColor('tomato')?.hex).toBe('#ff6347');
    expect(parseCssColor('none')).toBeNull();
    expect(parseCssColor('transparent')).toBeNull();
    expect(parseCssColor('rgb(1,2)')).toBeNull();
    expect(parseCssColor('rgb(1, 2, )')).toBeNull();
    expect(parseCssColor('rgba(1, 2, 3, abc)')).toBeNull();
  });
});

describe('path data parsing', () => {
  it('converts lines, cubics and closure into contours with handles', () => {
    const contours = parsePathData('M 0 0 L 10 0 C 15 0 20 5 20 10 Z');
    expect(contours).toHaveLength(1);
    const points = contours[0]!.points;
    expect(contours[0]!.closed).toBe(true);
    expect(points).toHaveLength(3);
    expect(points[1]!.handleOut).toEqual({ x: 15, y: 0 });
    expect(points[2]!.handleIn).toEqual({ x: 20, y: 5 });
  });

  it('handles relative commands, H/V shorthands and S reflections', () => {
    const contours = parsePathData('m 10 10 h 20 v 20 s -10 10 -20 0 z');
    const points = contours[0]!.points;
    expect(points.map((point) => [point.x, point.y])).toEqual([
      [10, 10],
      [30, 10],
      [30, 30],
      [10, 30],
    ]);
    // S reflects the previous control (30,30) through (30,30) → equals cursor.
    expect(points[3]!.handleIn).toBeDefined();
    expect(points[2]!.handleOut).toEqual({ x: 30, y: 30 });
  });

  it('approximates arcs with cubic segments', () => {
    const contours = parsePathData('M 0 0 A 10 10 0 0 1 20 0');
    const points = contours[0]!.points;
    expect(points.length).toBeGreaterThanOrEqual(3);
    const last = points[points.length - 1]!;
    expect(last.x).toBeCloseTo(20, 3);
    expect(last.y).toBeCloseTo(0, 3);
    // Every intermediate point stays on the circle of radius 10 around (10,0).
    for (const point of points) {
      const radius = Math.hypot(point.x - 10, point.y - 0);
      expect(radius).toBeLessThanOrEqual(10 + 0.01);
      expect(radius).toBeGreaterThanOrEqual(10 - 0.01);
    }
  });
});

describe('svg scene import', () => {
  it('imports basic shapes with fills, strokes and positions', () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">
        <rect x="10" y="20" width="80" height="40" fill="#ff0000" rx="6"/>
        <circle cx="150" cy="50" r="25" fill="none" stroke="#0055ff" stroke-width="3"/>
      </svg>`;
    const result = parseSvgToScene(svg, 'Shapes');
    // Two top-level shapes arrive wrapped in one selectable group.
    expect(result.roots).toHaveLength(1);
    const wrapper = result.nodes[result.roots[0]!]!;
    expect(wrapper.type).toBe('group');
    expect(wrapper.name).toBe('Shapes');
    expect(wrapper.children).toHaveLength(2);
    const rect = result.nodes[wrapper.children[0]!]!;
    expect(rect.type).toBe('rect');
    expect(rect.position).toEqual({ x: 10, y: 20 });
    expect(rect.size).toEqual({ width: 80, height: 40 });
    expect(rect.cornerRadius).toBe(6);
    expect(rect.fills[0]?.type === 'solid' && rect.fills[0]!.color).toBe('#ff0000');
    const circle = result.nodes[wrapper.children[1]!]!;
    expect(circle.type).toBe('ellipse');
    expect(circle.position).toEqual({ x: 125, y: 25 });
    expect(circle.size).toEqual({ width: 50, height: 50 });
    expect(circle.strokes[0]?.color).toBe('#0055ff');
    expect(circle.fills).toHaveLength(0);
    expect(svgContentBounds(result)).toEqual({ x: 10, y: 20, width: 165, height: 55 });
  });

  it('applies group transforms and wraps multiple roots in a group', () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="300" height="300">
        <g transform="translate(50 50) rotate(90)">
          <rect x="0" y="0" width="40" height="20" fill="green"/>
        </g>
        <rect x="200" y="200" width="30" height="30" fill="blue"/>
      </svg>`;
    const result = parseSvgToScene(svg, 'Grouped');
    expect(result.roots).toHaveLength(1);
    const wrapper = result.nodes[result.roots[0]!]!;
    expect(wrapper.type).toBe('group');
    expect(wrapper.name).toBe('Grouped');
    const rotated = result.nodes[wrapper.children[0]!]!;
    expect(rotated.type).toBe('rect');
    // rotate(90) about the group origin: the rect's centre (60,60) lands at
    // (-60, 60) + (50,50) = (-10, 110)... recomputed exactly below.
    expect(rotated.rotation).toBeCloseTo(Math.PI / 2, 5);
    const center = {
      x: rotated.position.x + rotated.size.width / 2,
      y: rotated.position.y + rotated.size.height / 2,
    };
    expect(center.x).toBeCloseTo(50 - 10, 5);
    expect(center.y).toBeCloseTo(50 + 20, 5);
  });

  it('scales rect corner radii with the placement transform', () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="400" height="400">
        <g transform="scale(2)">
          <rect x="10" y="10" width="100" height="100" rx="20" fill="teal"/>
        </g>
      </svg>`;
    const result = parseSvgToScene(svg, 'Scaled');
    // One drawable root arrives unwrapped: roots[0] is the rect itself.
    const rect = result.nodes[result.roots[0]!]!;
    expect(rect.type).toBe('rect');
    expect(rect.size).toEqual({ width: 200, height: 200 });
    // rx=20 in local units must land at 40 world units, not stay 20.
    expect(rect.cornerRadius).toBe(40);
  });

  it('honours a viewBox whose units differ from the declared width and height', () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 256 256">
        <rect x="8" y="8" width="240" height="240" rx="24" fill="slate"/>
      </svg>`;
    const result = parseSvgToScene(svg, 'Doubled');
    const rect = result.nodes[result.roots[0]!]!;
    expect(rect.type).toBe('rect');
    // viewBox units are half the declared size: content lands at 2x.
    expect(rect.size).toEqual({ width: 480, height: 480 });
    expect(rect.position).toEqual({ x: 16, y: 16 });
    expect(rect.cornerRadius).toBe(48);
    expect(result.width).toBe(512);
    expect(result.height).toBe(512);
  });

  it('imports paths, text and polylines', () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="400" height="200">
        <path d="M 10 10 L 110 10 L 110 110 Z" fill="#123456"/>
        <polyline points="0,150 50,120 100,150" stroke="red" stroke-width="2" fill="none"/>
        <text x="200" y="60" font-size="24" fill="black">Salam</text>
      </svg>`;
    const result = parseSvgToScene(svg);
    expect(result.roots).toHaveLength(1);
    const wrapper = result.nodes[result.roots[0]!]!;
    expect(wrapper.children).toHaveLength(3);
    const triangle = result.nodes[wrapper.children[0]!]!;
    expect(triangle.type).toBe('path');
    expect(triangle.position).toEqual({ x: 10, y: 10 });
    expect(triangle.size).toEqual({ width: 100, height: 100 });
    expect(triangle.fills[0]?.type === 'solid' && triangle.fills[0]!.color).toBe('#123456');
    const polyline = result.nodes[wrapper.children[1]!]!;
    expect(polyline.type).toBe('path');
    expect(polyline.fills).toHaveLength(0);
    expect(polyline.strokes[0]?.color).toBe('#ff0000');
    const text = result.nodes[wrapper.children[2]!]!;
    expect(text.type).toBe('text');
    if (text.type === 'text') {
      expect(text.text).toBe('Salam');
      expect(text.fontSize).toBe(24);
      expect(text.color).toBe('#000000');
    }
  });

  it('rejects malformed documents and empty files', () => {
    expect(() => parseSvgToScene('this is not xml', 'Bad')).toThrow(/not a valid SVG/);
    expect(() => parseSvgToScene('<svg xmlns="http://www.w3.org/2000/svg"><defs/></svg>', 'Empty')).toThrow(
      /No drawable/,
    );
  });
});
