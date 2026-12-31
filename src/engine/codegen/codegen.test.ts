import test from 'node:test';
import assert from 'node:assert/strict';
import { DocumentStore } from '../document/store';
import { createDocument } from '../document/document';
import { createId, type NodeId } from '../scene/ids';
import {
  withPathMirrors,
  type EllipseNode,
  type FrameNode,
  type GroupNode,
  type ImageNode,
  type LineNode,
  type PathNode,
  type RectNode,
  type SceneNode,
  type TextNode,
} from '../scene/node';
import { generateCodeProject } from './generator';
import { compileTailwindCssForHtml, tailwindClassToDecl } from './tailwindLite';
import { buildProjectZip, extractDataUrlsToZipEntries } from './zip';
import { mergeCodeBundleWithOverrides, patchCodeContent } from './overrides';
import {
  applyCapturedTreeToDocument,
  parseBoxShadowCss,
  parseCssColorToHex,
  parseLinearGradientCss,
  parsePreviewHtmlFallback,
} from './syncToDesign';
import { getMotionClips } from '../prototype/motion';
import { exportMotionClipCssDetailed, exportMotionToGsapTimeline } from '../prototype/motionExport';
import {
  composeSceneWithEcoFlow,
  createEcoFlowRuntimeState,
  dispatchEcoFlowLayerEventFromHits,
  dispatchEcoFlowTextInputEvent,
} from '../prototype/ecoflow';
import { auditEcoFlowGraph, evaluateSafeArithmeticExpression } from '../prototype/ecoflowLayout';

function makeBaseDoc() {
  const doc = createDocument();
  const store = new DocumentStore({ document: doc });
  return store;
}

test('Phase 4 Codegen: React + Tailwind emits Flexbox, 2D Grid col-span/row-span, percent widths, max-width, and CSS Variables', () => {
  const store = makeBaseDoc();
  const brandVarId = store.createVariable({
    name: 'Brand Primary',
    type: 'color',
    value: '#7c3aed',
  }).id;
  const radiusVarId = store.createVariable({
    name: 'Card Radius',
    type: 'number',
    value: 16,
  }).id;

  const artboardId = createId('frame');
  const gridId = createId('frame');
  const card1Id = createId('frame');
  const card2Id = createId('frame');
  const titleId = createId('text');

  store.add(
    {
      id: artboardId,
      type: 'frame',
      name: 'LandingPage',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 1440, height: 1800 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#0b0d14', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
      layoutMode: 'vertical',
      padding: [48, 48, 48, 48],
      itemSpacing: 32,
      overflowScroll: 'vertical',
    } as FrameNode,
    store.document.rootId,
  );

  store.add(
    {
      id: gridId,
      type: 'frame',
      name: 'BentoGrid',
      parent: artboardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 1200, height: 600 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      isArtboard: false,
      clipsContent: false,
      layoutMode: 'grid',
      gridColumns: 3,
      itemSpacing: 24,
      counterAxisSpacing: 16,
      layoutSizingHorizontal: 'fill',
      maxWidth: 1200,
    } as FrameNode,
    artboardId,
  );

  store.add(
    {
      id: card1Id,
      type: 'frame',
      name: 'FeaturedCard',
      parent: gridId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 760, height: 300 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#7c3aed', opacity: 1 }],
      strokes: [],
      cornerRadius: 16,
      isArtboard: false,
      clipsContent: true,
      layoutMode: 'vertical',
      padding: [24, 24, 24, 24],
      gridColumnSpan: 2,
      gridRowSpan: 2,
      variableBindings: {
        'fill.color': brandVarId,
        cornerRadius: radiusVarId,
      },
    } as FrameNode,
    gridId,
  );

  store.add(
    {
      id: card2Id,
      type: 'frame',
      name: 'SidebarCard',
      parent: gridId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 320, height: 300 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#141824', opacity: 1 }],
      strokes: [{ color: '#272c3d', width: 1, align: 'inside' }],
      cornerRadius: 16,
      isArtboard: false,
      clipsContent: true,
      layoutSizingHorizontal: 'percent',
      layoutWidthPercent: 50,
      scrollBehavior: 'sticky',
      stickyOffset: 24,
    } as FrameNode,
    gridId,
  );

  store.add(
    {
      id: titleId,
      type: 'text',
      name: 'HeroHeading',
      parent: card1Id,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 48 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      text: 'خوش آمدید به استودیو',
      autoSize: 'auto-height',
      fontFamily: 'Vazirmatn',
      fontSize: 38,
      fontWeight: 700,
      lineHeight: 1.3,
      letterSpacing: 0,
      textAlign: 'right',
      color: '#ffffff',
    } as TextNode,
    card1Id,
  );

  const bundle = generateCodeProject(store.document, {
    format: 'react-tailwind',
    projectName: 'EcoCore Landing',
  });

  assert.equal(bundle.format, 'react-tailwind');
  assert.equal(bundle.stats.artboardCount, 1);
  assert.equal(bundle.stats.tokenCount, 2);
  assert.ok(bundle.files.some((f) => f.path === 'src/App.tsx'));
  assert.ok(bundle.files.some((f) => f.path === 'src/styles/tokens.css'));
  assert.ok(bundle.files.some((f) => f.path === 'package.json'));

  const appTsx = bundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  const tokensCss = bundle.files.find((f) => f.path === 'src/styles/tokens.css')!.content;

  assert.match(tokensCss, /--brand-primary:\s*#7c3aed;/);
  assert.match(tokensCss, /--card-radius:\s*16px;/);
  assert.match(appTsx, /grid grid-cols-3/);
  assert.match(appTsx, /col-span-2/);
  assert.match(appTsx, /row-span-2/);
  assert.match(appTsx, /max-w-\[1200px\]/);
  assert.match(appTsx, /w-\[50%\]/);
  assert.match(appTsx, /sticky top-\[24px\]/);
  assert.match(appTsx, /overflow-y-auto/);
  assert.match(appTsx, /bg-\[var\(--brand-primary\)\]/);
  assert.match(appTsx, /rounded-\[var\(--card-radius\)\]/);
  assert.match(appTsx, /dir="rtl"/);
  assert.match(appTsx, /<h1\b/);
  assert.ok(bundle.previewHtml.includes('<!doctype html>'));
  assert.ok(bundle.previewHtml.includes('grid-template-columns: repeat(3, minmax(0, 1fr))'));
});

test('Phase 4 Codegen: HTML + CSS + JS handles multi-screen navigation, overlays, EcoMotion @keyframes, SVG paths, and valid ZIP archive', () => {
  const store = makeBaseDoc();
  const screenAId = createId('frame');
  const screenBId = createId('frame');
  const modalId = createId('frame');
  const navBtnId = createId('frame');
  const modalBtnId = createId('frame');
  const iconPathId = createId('path');

  store.add(
    {
      id: screenAId,
      type: 'frame',
      name: 'HomeScreen',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 390, height: 844 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#0f172a', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
      layoutMode: 'vertical',
      padding: [24, 24, 24, 24],
      itemSpacing: 16,
    } as FrameNode,
    store.document.rootId,
  );

  store.add(
    {
      id: screenBId,
      type: 'frame',
      name: 'DashboardScreen',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 500, y: 0 },
      size: { width: 390, height: 844 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#111827', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    store.document.rootId,
  );

  store.add(
    {
      id: modalId,
      type: 'frame',
      name: 'ConfirmModal',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 1000, y: 0 },
      size: { width: 320, height: 220 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#1e293b', opacity: 1 }],
      strokes: [],
      cornerRadius: 20,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    store.document.rootId,
  );

  store.add(
    {
      id: navBtnId,
      type: 'frame',
      name: 'GoDashboardBtn',
      parent: screenAId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 200, height: 48 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#6366f1', opacity: 1 }],
      strokes: [],
      cornerRadius: 12,
      isArtboard: false,
      clipsContent: false,
      interactions: [
        {
          id: 'inter-nav-1',
          trigger: 'click',
          action: 'navigate',
          targetId: screenBId,
          transition: { type: 'dissolve', durationMs: 220, easing: 'ease-out' },
        },
      ],
      motion: {
        trigger: 'auto',
        mode: 'once',
        keyframes: [],
        activeClipId: 'clip-fade',
        clips: [
          {
            id: 'clip-fade',
            name: 'FadeIn',
            trigger: 'auto',
            mode: 'once',
            keyframes: [],
            channelTracks: [
              {
                id: 'tr-op',
                nodeId: navBtnId,
                channel: 'opacity',
                keyframes: [
                  { id: 'kf-1', timeMs: 0, value: 0, easing: 'ease-out' },
                  { id: 'kf-2', timeMs: 400, value: 1, easing: 'ease-out' },
                ],
              },
            ],
          },
        ],
      },
    } as FrameNode,
    screenAId,
  );

  store.add(
    {
      id: modalBtnId,
      type: 'frame',
      name: 'OpenModalBtn',
      parent: screenAId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 200, height: 48 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#334155', opacity: 1 }],
      strokes: [],
      cornerRadius: 12,
      isArtboard: false,
      clipsContent: false,
      interactions: [
        {
          id: 'inter-ov-1',
          trigger: 'click',
          action: 'open-overlay',
          targetId: modalId,
          transition: { type: 'dissolve', durationMs: 180, easing: 'ease-out' },
        },
      ],
    } as FrameNode,
    screenAId,
  );

  store.add(
    withPathMirrors({
      id: iconPathId,
      type: 'path',
      name: 'TriangleMark',
      parent: screenAId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 32, height: 32 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#38bdf8', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      contours: [
        {
          closed: true,
          points: [
            { x: 16, y: 2 },
            { x: 30, y: 28 },
            { x: 2, y: 28 },
          ],
        },
      ],
    }) as PathNode,
    screenAId,
  );

  const htmlBundle = generateCodeProject(store.document, {
    format: 'html-css-js',
    projectName: 'Interactive App',
  });

  assert.equal(htmlBundle.stats.animationCount, 1);
  assert.ok(htmlBundle.stats.interactionCount >= 2);
  const indexHtml = htmlBundle.files.find((f) => f.path === 'index.html')!.content;
  const stylesCss = htmlBundle.files.find((f) => f.path === 'styles.css')!.content;
  const scriptJs = htmlBundle.files.find((f) => f.path === 'script.js')!.content;

  assert.match(indexHtml, /data-action-navigate=/);
  assert.match(indexHtml, /data-action-overlay=/);
  assert.match(indexHtml, /data-overlay-id=/);
  assert.match(indexHtml, /<svg\b[^>]*viewBox="0 0 32 32"/);
  assert.match(indexHtml, /M 16 2 L 30 28 L 2 28 Z/);
  assert.match(indexHtml, /ecomotion-fadein-godashboardbtn/);
  assert.match(stylesCss, /@keyframes\s+ecomotion-/);
  assert.doesNotMatch(stylesCss, /\.ec-confirmmodal\s*\{[^}]*left:\s*1000px/);
  assert.match(scriptJs, /function showScreen/);
  assert.match(scriptJs, /function openOverlay/);

  // Verify ZIP binary archive structure (PK\x03\x04 local header + PK\x01\x02 central + PK\x05\x06 EOCD)
  const zipBytes = buildProjectZip(
    htmlBundle.files.map((f) => ({ path: f.path, content: f.content })),
  );
  assert.ok(zipBytes.byteLength > 100);
  assert.equal(zipBytes[0], 0x50);
  assert.equal(zipBytes[1], 0x4b);
  assert.equal(zipBytes[2], 0x03);
  assert.equal(zipBytes[3], 0x04);
  const eocdOffset = zipBytes.byteLength - 22;
  assert.equal(zipBytes[eocdOffset], 0x50);
  assert.equal(zipBytes[eocdOffset + 1], 0x4b);
  assert.equal(zipBytes[eocdOffset + 2], 0x05);
  assert.equal(zipBytes[eocdOffset + 3], 0x06);
  const totalEntries = zipBytes[eocdOffset + 10]! | (zipBytes[eocdOffset + 11]! << 8);
  assert.equal(totalEntries, htmlBundle.files.length);
});

test('Phase 4 Codegen: Single targetNodeId export & empty document safety', () => {
  const emptyStore = makeBaseDoc();
  const emptyBundle = generateCodeProject(emptyStore.document, {
    format: 'react-tailwind',
  });
  assert.equal(emptyBundle.stats.artboardCount, 0);
  assert.ok(emptyBundle.files.length >= 4);
  assert.ok(emptyBundle.previewHtml.includes('<!doctype html>'));

  const artboardId = createId('frame');
  const btnId = createId('frame');
  emptyStore.add(
    {
      id: artboardId,
      type: 'frame',
      name: 'Main',
      parent: emptyStore.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 1280, height: 800 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#09090b', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    emptyStore.document.rootId,
  );
  emptyStore.add(
    {
      id: btnId,
      type: 'frame',
      name: 'PrimaryCTA',
      parent: artboardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 40, y: 40 },
      size: { width: 180, height: 48 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#2563eb', opacity: 1 }],
      strokes: [],
      cornerRadius: 10,
      isArtboard: false,
      clipsContent: false,
    } as FrameNode,
    artboardId,
  );

  const singleBundle = generateCodeProject(emptyStore.document, {
    format: 'react-tailwind',
    targetNodeId: btnId,
  });
  assert.equal(singleBundle.stats.nodeCount, 1);
  const appCode = singleBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  assert.match(appCode, /bg-\[#2563eb\]/);
  assert.match(appCode, /rounded-\[10px\]/);
});

test('Bidirectional EcoMotion export emits Forward + Reverse tracks for toggle owner & child layers in HTML and React', () => {
  const store = makeBaseDoc();
  const artboardId = createId('frame');
  const toggleBtnId = createId('frame');
  const knobId = createId('frame');
  const hoverCardId = createId('frame');

  store.add(
    {
      id: artboardId,
      type: 'frame',
      name: 'MotionScreen',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 480, height: 360 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#0f172a', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    store.document.rootId,
  );

  store.add(
    {
      id: toggleBtnId,
      type: 'frame',
      name: 'SwitchTrack',
      parent: artboardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 40, y: 40 },
      size: { width: 72, height: 36 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#334155', opacity: 1 }],
      strokes: [],
      cornerRadius: 999,
      isArtboard: false,
      clipsContent: false,
      motion: {
        trigger: 'click',
        mode: 'toggle',
        keyframes: [],
        activeClipId: 'clip-switch',
        clips: [
          {
            id: 'clip-switch',
            name: 'SwitchToggle',
            trigger: 'click',
            mode: 'toggle',
            keyframes: [],
            channelTracks: [
              {
                id: 'tr-bg-fwd',
                nodeId: toggleBtnId,
                channel: 'fill',
                keyframes: [
                  { id: 'kf-bg-1', timeMs: 0, value: '#334155', easing: 'ease-out' },
                  { id: 'kf-bg-2', timeMs: 260, value: '#7c3aed', easing: 'ease-out' },
                ],
              },
              {
                id: 'tr-knob-fwd',
                nodeId: knobId,
                channel: 'x',
                keyframes: [
                  { id: 'kf-x-1', timeMs: 0, value: 4, easing: 'ease-out' },
                  { id: 'kf-x-2', timeMs: 260, value: 40, easing: 'ease-out' },
                ],
              },
            ],
            reverseChannelTracks: [
              {
                id: 'tr-bg-rev',
                nodeId: toggleBtnId,
                channel: 'fill',
                keyframes: [
                  { id: 'kf-rbg-1', timeMs: 0, value: '#7c3aed', easing: 'ease-in-out' },
                  { id: 'kf-rbg-2', timeMs: 220, value: '#334155', easing: 'ease-in-out' },
                ],
              },
              {
                id: 'tr-knob-rev',
                nodeId: knobId,
                channel: 'x',
                keyframes: [
                  { id: 'kf-rx-1', timeMs: 0, value: 40, easing: 'ease-in-out' },
                  { id: 'kf-rx-2', timeMs: 220, value: 4, easing: 'ease-in-out' },
                ],
              },
            ],
          },
        ],
      },
    } as FrameNode,
    artboardId,
  );

  store.add(
    {
      id: knobId,
      type: 'frame',
      name: 'SwitchKnob',
      parent: toggleBtnId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 4, y: 4 },
      size: { width: 28, height: 28 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#ffffff', opacity: 1 }],
      strokes: [],
      cornerRadius: 999,
      isArtboard: false,
      clipsContent: false,
    } as FrameNode,
    toggleBtnId,
  );

  store.add(
    {
      id: hoverCardId,
      type: 'frame',
      name: 'HoverLiftCard',
      parent: artboardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 40, y: 120 },
      size: { width: 200, height: 90 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#1e293b', opacity: 1 }],
      strokes: [],
      cornerRadius: 16,
      isArtboard: false,
      clipsContent: false,
      motion: {
        trigger: 'hover',
        mode: 'once',
        keyframes: [],
        activeClipId: 'clip-hover',
        clips: [
          {
            id: 'clip-hover',
            name: 'LiftOnHover',
            trigger: 'hover',
            mode: 'once',
            keyframes: [],
            channelTracks: [
              {
                id: 'tr-hy',
                nodeId: hoverCardId,
                channel: 'y',
                keyframes: [
                  { id: 'kf-hy-1', timeMs: 0, value: 120, easing: 'ease-out' },
                  { id: 'kf-hy-2', timeMs: 200, value: 112, easing: 'ease-out' },
                ],
              },
            ],
          },
        ],
      },
    } as FrameNode,
    artboardId,
  );

  // 1. HTML + CSS + JS bundle
  const htmlBundle = generateCodeProject(store.document, {
    format: 'html-css-js',
    projectName: 'Motion Demo',
  });
  const html = htmlBundle.files.find((f) => f.path === 'index.html')!.content;
  const css = htmlBundle.files.find((f) => f.path === 'styles.css')!.content;
  const js = htmlBundle.files.find((f) => f.path === 'script.js')!.content;

  // Forward AND Reverse @keyframes emitted for both SwitchTrack and SwitchKnob
  assert.match(css, /@keyframes\s+ecomotion-switchtoggle-switchknob\s*\{/);
  assert.match(css, /@keyframes\s+ecomotion-switchtoggle-switchknob-reverse\s*\{/);
  assert.match(css, /@keyframes\s+ecomotion-switchtoggle-switchtrack\s*\{/);
  assert.match(css, /@keyframes\s+ecomotion-switchtoggle-switchtrack-reverse\s*\{/);
  // Background color animated in forward and reverse tracks
  assert.match(css, /background-color:\s*#7c3aed;/);
  // Auto-mirrored reverse for hover card
  assert.match(css, /@keyframes\s+ecomotion-liftonhover-hoverliftcard\s*\{/);
  assert.match(css, /@keyframes\s+ecomotion-liftonhover-hoverliftcard-reverse\s*\{/);
  // State selectors bind both owner and descendant layer
  assert.match(css, /\[data-motion-[a-z0-9-]+="forward"\]/);
  assert.match(css, /\[data-motion-[a-z0-9-]+="reverse"\]/);
  // Knob translate is anchored to baseX=4 -> dx=+36px
  assert.match(css, /translate\(36px,\s*0px\)/);
  // HTML emits semantic button + bidirectional click/hover bindings
  assert.match(html, /data-motion-click="[^"]+\|toggle"/);
  assert.match(html, /data-motion-hover="/);
  assert.match(js, /data-motion-click/);
  assert.match(js, /data-motion-hover/);

  // 2. React + Tailwind bundle
  const reactBundle = generateCodeProject(store.document, {
    format: 'react-tailwind',
    projectName: 'Motion Demo',
  });
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  const animCss = reactBundle.files.find((f) => f.path === 'src/styles/animations.css')!.content;
  assert.match(appTsx, /motionStates/);
  assert.match(appTsx, /toggleMotionClip\(/);
  assert.match(appTsx, /setMotionClipState\(/);
  assert.match(appTsx, /onMouseEnter=/);
  assert.match(appTsx, /onMouseLeave=/);
  assert.match(appTsx, /data-motion-[a-z0-9-]+=\{motionStates\[/);
  assert.match(animCss, /-reverse\s*\{/);
});

test('Live code overrides & patchCodeContent sync edits into HTML and React+Tailwind live preview', () => {
  const store = makeBaseDoc();
  const artboardId = createId('frame');
  store.add(
    {
      id: artboardId,
      type: 'frame',
      name: 'CardScreen',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#0f172a', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    store.document.rootId,
  );

  // HTML override
  const htmlBundle = generateCodeProject(store.document, {
    format: 'html-css-js',
    projectName: 'Live Edit Demo',
  });
  const baseHtml = htmlBundle.files.find((f) => f.path === 'index.html')!.content;
  const patched = patchCodeContent(baseHtml, '<main class="ec-app">', '<main class="ec-app"><h1>Custom Live Title</h1>');
  assert.equal(patched.ok, true);
  if (!patched.ok) throw new Error('Expected patch to succeed');

  const mergedHtml = mergeCodeBundleWithOverrides(htmlBundle, {
    'index.html': patched.content,
    'styles.css': 'body { background: #1e1b4b; }',
  });
  assert.equal(mergedHtml.modifiedCount, 2);
  assert.ok(mergedHtml.previewHtml.includes('<h1>Custom Live Title</h1>'));
  assert.ok(mergedHtml.previewHtml.includes('background: #1e1b4b;'));

  // React + Tailwind override compiles JSX + utility classes offline
  const reactBundle = generateCodeProject(store.document, {
    format: 'react-tailwind',
    projectName: 'Live React Demo',
  });
  const customAppTsx = [
    'export function LiveReactDemo() {',
    '  return (',
    '    <main className="min-h-screen flex items-center justify-center bg-[#18181b] p-[24px]">',
    '      <button type="button" className="rounded-[12px] bg-[#7c3aed] px-[20px] py-[10px] text-white">Launch Now</button>',
    '    </main>',
    '  );',
    '}',
    'export default LiveReactDemo;',
  ].join('\n');

  const mergedReact = mergeCodeBundleWithOverrides(reactBundle, {
    'src/App.tsx': customAppTsx,
  });
  assert.equal(mergedReact.modifiedCount, 1);
  assert.ok(mergedReact.previewHtml.includes('Launch Now'));
  assert.ok(mergedReact.previewHtml.includes('background-color: #7c3aed;'));
  assert.ok(mergedReact.previewHtml.includes('border-radius: 12px;'));
  assert.ok(!mergedReact.previewHtml.includes('className='));
});

test('EcoCode full-bleed artboard background, freeform exact dimensions, and smart populated initial screen', () => {
  const store = makeBaseDoc();
  const emptyArtboardId = createId('frame');
  const populatedArtboardId = createId('frame');
  const toggleId = createId('frame');

  // Artboard 1: empty
  store.add(
    {
      id: emptyArtboardId,
      type: 'frame',
      name: 'EmptyArtboard',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 1440, height: 900 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#ffffff', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    store.document.rootId,
  );

  // Artboard 2: populated dark freeform canvas (#000000)
  store.add(
    {
      id: populatedArtboardId,
      type: 'frame',
      name: 'ToggleStage',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 1600, y: 0 },
      size: { width: 1440, height: 900 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#000000', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    store.document.rootId,
  );

  store.add(
    {
      id: toggleId,
      type: 'frame',
      name: 'TogglePill',
      parent: populatedArtboardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 620, y: 400 },
      size: { width: 200, height: 100 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#e2e8f0', opacity: 1 }],
      strokes: [],
      cornerRadius: 50,
      isArtboard: false,
      clipsContent: false,
    } as FrameNode,
    populatedArtboardId,
  );

  const htmlBundle = generateCodeProject(store.document, {
    format: 'html-css-js',
    projectName: 'Full Bleed Toggle',
  });
  const indexHtml = htmlBundle.files.find((f) => f.path === 'index.html')!.content;
  const stylesCss = htmlBundle.files.find((f) => f.path === 'styles.css')!.content;

  // Smart initial screen selects populated Artboard 2 over empty Artboard 1
  assert.match(indexHtml, new RegExp(`class="ec-screen is-active" data-screen-id="${populatedArtboardId}"`));
  // Full-bleed html/body background matches populated artboard fill (#000000), not hardcoded #0b0d14
  assert.match(stylesCss, /html, body \{[\s\S]*?background:\s*#000000;/);
  // Freeform artboard preserves exact canvas dimensions (width: 1440px; height: 900px) + thin scrollbars
  assert.match(stylesCss, /\.ec-togglestage\s*\{[\s\S]*?width:\s*1440px;[\s\S]*?height:\s*900px;/);
  assert.match(stylesCss, /scrollbar-width:\s*thin;/);

  // React + Tailwind also applies full-bleed background in src/index.css & exact freeform dimensions
  const reactBundle = generateCodeProject(store.document, {
    format: 'react-tailwind',
    projectName: 'Full Bleed Toggle',
  });
  const indexCss = reactBundle.files.find((f) => f.path === 'src/index.css')!.content;
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  assert.match(indexCss, /background:\s*#000000;/);
  assert.match(appTsx, /w-\[1440px\] h-\[900px\]/);
});

test('Code-to-Design Sync: updates matched layers in-place preserving EcoMotion, creates new elements, supports 1-step Undo and new-artboard import', () => {
  // 1. Verify CSS value parsers
  assert.deepEqual(parseCssColorToHex('rgba(124, 58, 237, 0.5)'), { hex: '#7C3AED', alpha: 0.5 });
  assert.deepEqual(parseCssColorToHex('#0f0'), { hex: '#00FF00', alpha: 1 });
  assert.equal(parseCssColorToHex('transparent'), null);

  const grad = parseLinearGradientCss('linear-gradient(135deg, #7c3aed 0%, #3b82f6 100%)');
  assert.ok(grad);
  assert.equal(grad.stops.length, 2);
  assert.equal(grad.stops[0]!.color, '#7C3AED');
  assert.equal(grad.stops[1]!.color, '#3B82F6');

  const shadow = parseBoxShadowCss('0px 12px 32px rgba(0, 0, 0, 0.4)');
  assert.ok(shadow);
  assert.equal(shadow.y, 12);
  assert.equal(shadow.blur, 32);

  // 2. Build a base Design document with an existing artboard, animated button, and heading
  const store = makeBaseDoc();
  const artboardId = createId('frame');
  const titleId = createId('text');
  const cardId = createId('frame');

  store.add(
    {
      id: artboardId,
      type: 'frame',
      name: 'HeroBoard',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 1200, height: 800 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#0F172A', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    store.document.rootId,
  );

  store.add(
    {
      id: cardId,
      type: 'frame',
      name: 'FeatureCard',
      parent: artboardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 80, y: 100 },
      size: { width: 320, height: 180 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#1E293B', opacity: 1 }],
      strokes: [],
      cornerRadius: 12,
      isArtboard: false,
      clipsContent: false,
      motion: {
        trigger: 'hover',
        mode: 'once',
        keyframes: [],
        clips: [
          {
            id: 'clip-keep',
            name: 'HoverLift',
            trigger: 'hover',
            mode: 'once',
            keyframes: [],
            channelTracks: [],
          },
        ],
      },
    } as FrameNode,
    artboardId,
  );

  store.add(
    {
      id: titleId,
      type: 'text',
      name: 'HeroTitle',
      parent: artboardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 80, y: 40 },
      size: { width: 300, height: 40 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      text: 'Original Title',
      autoSize: 'auto-height',
      fontFamily: 'Inter, system-ui, sans-serif',
      fontSize: 28,
      fontWeight: 700,
      lineHeight: 1.2,
      letterSpacing: 0,
      textAlign: 'left',
      color: '#FFFFFF',
    } as TextNode,
    artboardId,
  );

  // Generate React + Tailwind and verify data-node-id is preserved on React nodes
  const reactBundle = generateCodeProject(store.document, {
    format: 'react-tailwind',
    projectName: 'Sync Demo',
  });
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  assert.ok(appTsx.includes(`data-node-id="${cardId}"`));
  assert.ok(appTsx.includes(`data-node-id="${titleId}"`));

  // Simulate user editing HTML code: update card color, update title text, AND add a brand-new CTA button!
  const editedPreviewHtml = `<!doctype html><html><head><style>
    .board { width: 1200px; height: 800px; background: #09090B; }
    .card { left: 96px; top: 120px; width: 360px; height: 200px; background: #7C3AED; border-radius: 20px; }
    .title { left: 96px; top: 48px; width: 420px; height: 44px; font-size: 32px; color: #F8FAFC; }
    .new-cta { left: 96px; top: 360px; width: 180px; height: 48px; background: #10B981; border-radius: 10px; color: #FFFFFF; }
  </style></head><body><main class="ec-app"><section class="ec-screen is-active">
    <div class="board" data-node-id="${artboardId}">
      <div class="card" data-node-id="${cardId}"></div>
      <h1 class="title" data-node-id="${titleId}">Updated From EcoCode</h1>
      <button class="new-cta" aria-label="Launch Button">Launch Now</button>
    </div>
  </section></main></body></html>`;

  const captured = parsePreviewHtmlFallback(editedPreviewHtml, { width: 1200, height: 800 });
  assert.ok(captured);

  const result = applyCapturedTreeToDocument(store, captured, {
    mode: 'sync',
    targetArtboardId: artboardId,
  });

  assert.equal(result.artboardId, artboardId);
  assert.ok(result.updatedCount >= 3, 'Artboard, card, and title should update in-place');
  assert.ok(result.createdCount >= 2, 'New CTA frame + its label text should be created');

  // Verify existing card updated color & radius while PRESERVING its exact ID and EcoMotion clip!
  const syncedCard = store.document.nodes[cardId] as FrameNode;
  assert.equal(syncedCard.fills[0]?.type, 'solid');
  assert.equal(syncedCard.fills[0]?.type === 'solid' ? syncedCard.fills[0].color : '', '#7C3AED');
  assert.equal(syncedCard.cornerRadius, 20);
  assert.equal(syncedCard.motion?.clips?.[0]?.id, 'clip-keep', 'EcoMotion clip must survive Code -> Design sync');

  // Verify existing title updated text in-place
  const syncedTitle = store.document.nodes[titleId] as TextNode;
  assert.equal(syncedTitle.text, 'Updated From EcoCode');
  assert.equal(syncedTitle.fontSize, 32);

  // Verify new CTA button exists as real native Frame + child Text inside artboard
  const boardAfter = store.document.nodes[artboardId] as FrameNode;
  const ctaFrame = boardAfter.children
    .map((id) => store.document.nodes[id])
    .find((n) => n?.name === 'Launch Button') as FrameNode | undefined;
  assert.ok(ctaFrame, 'New button from code should appear as a real Frame layer on the artboard');
  assert.equal(ctaFrame.fills[0]?.type === 'solid' ? ctaFrame.fills[0].color : '', '#10B981');
  const ctaText = ctaFrame.children.map((id) => store.document.nodes[id]).find((n) => n?.type === 'text') as TextNode | undefined;
  assert.equal(ctaText?.text, 'Launch Now');

  // Verify single-step Undo reverts the entire Code -> Design sync atomically!
  assert.equal(store.undo(), true);
  assert.equal((store.document.nodes[titleId] as TextNode).text, 'Original Title');
  assert.equal((store.document.nodes[artboardId] as FrameNode).children.length, 2);

  // Verify 'new-artboard' import creates a second artboard cleanly to the right
  const importRes = applyCapturedTreeToDocument(store, captured, {
    mode: 'new-artboard',
    artboardName: 'Imported From Code',
  });
  assert.notEqual(importRes.artboardId, artboardId);
  const importedBoard = store.document.nodes[importRes.artboardId] as FrameNode;
  assert.equal(importedBoard.isArtboard, true);
  assert.equal(importedBoard.name, 'Imported From Code');
  assert.ok(importedBoard.position.x >= 1320);
});

test('Standalone HTML Calculator & CSS Grid Code-to-Design: inlines styles.css (no ./), wraps fragments, and preserves 4-col grid + colSpan', () => {
  const store = makeBaseDoc();
  const baseBundle = generateCodeProject(store.document, { format: 'html-css-js' });

  // 1. Standalone HTML with <link rel="stylesheet" href="styles.css"> (no ./)
  const calcHtml = `<!doctype html>
<html>
<head><link rel="stylesheet" href="styles.css" /></head>
<body>
  <div class="calculator" aria-label="Calculator">
    <div class="display" aria-label="Display">1,234</div>
    <div class="buttons" aria-label="Keypad">
      <button>7</button><button>8</button><button>9</button><button>+</button>
      <button class="zero">0</button><button>.</button><button>=</button>
    </div>
  </div>
</body>
</html>`;
  const calcCss = `.calculator { width: 340px; background: #18181b; border-radius: 24px; padding: 20px; }`;
  const merged = mergeCodeBundleWithOverrides(baseBundle, {
    'index.html': calcHtml,
    'styles.css': calcCss,
  });
  assert.ok(merged.previewHtml.includes('.calculator { width: 340px;'), 'styles.css should inline even without ./ prefix');
  assert.ok(!merged.previewHtml.includes('href="styles.css"'), 'local link tag should be replaced cleanly');

  // 2. Raw HTML fragment without <html>/<body> shell still gets styles.css injected
  const mergedFrag = mergeCodeBundleWithOverrides(baseBundle, {
    'index.html': '<div class="calculator"><div class="display">42</div></div>',
    'styles.css': calcCss,
  });
  assert.ok(mergedFrag.previewHtml.includes('<!doctype html>'));
  assert.ok(mergedFrag.previewHtml.includes('.calculator { width: 340px;'));
  assert.ok(mergedFrag.previewHtml.includes('<div class="display">42</div>'));

  // 3. CSS Grid properties (gridColumns: 4, counterAxisSpacing, gridColumnSpan: 2, padding) sync to native FrameNode
  const res = applyCapturedTreeToDocument(
    store,
    {
      tag: 'div',
      name: 'Calculator',
      x: 0,
      y: 0,
      width: 340,
      height: 520,
      backgroundColor: '#18181B',
      cornerRadius: 24,
      layoutMode: 'vertical',
      layoutGap: 16,
      layoutPadding: [20, 20, 20, 20],
      children: [
        {
          tag: 'div',
          name: 'Display',
          x: 20,
          y: 20,
          width: 300,
          height: 88,
          backgroundColor: '#09090B',
          cornerRadius: 14,
          children: [
            {
              tag: 'span',
              isText: true,
              text: '1,234',
              x: 200,
              y: 24,
              width: 84,
              height: 40,
              fontSize: 34,
              fontWeight: 700,
              textAlign: 'right',
              textColor: '#FFFFFF',
              children: [],
            },
          ],
        },
        {
          tag: 'div',
          name: 'Keypad',
          x: 20,
          y: 124,
          width: 300,
          height: 360,
          layoutMode: 'grid',
          gridColumns: 4,
          layoutGap: 10,
          layoutRowGap: 12,
          layoutPadding: [4, 4, 4, 4],
          children: [
            {
              tag: 'button',
              name: 'Button 0',
              x: 0,
              y: 0,
              width: 145,
              height: 64,
              backgroundColor: '#27272A',
              cornerRadius: 14,
              gridColumnSpan: 2,
              layoutMode: 'horizontal',
              layoutPrimaryAlign: 'center',
              layoutCounterAlign: 'center',
              children: [
                {
                  tag: 'span',
                  isText: true,
                  text: '0',
                  x: 64,
                  y: 20,
                  width: 16,
                  height: 24,
                  fontSize: 20,
                  fontWeight: 600,
                  textAlign: 'center',
                  textColor: '#FFFFFF',
                  children: [],
                },
              ],
            },
          ],
        },
      ],
    },
    { mode: 'new-artboard', artboardName: 'Calculator' },
  );

  const calcBoard = store.document.nodes[res.artboardId] as FrameNode;
  assert.equal(calcBoard.isArtboard, true);
  assert.equal(calcBoard.layoutMode, 'vertical');
  assert.equal(calcBoard.itemSpacing, 16);
  assert.deepEqual(calcBoard.padding, [20, 20, 20, 20]);
  const keypad = calcBoard.children
    .map((id) => store.document.nodes[id])
    .find((n) => n?.name === 'Keypad') as FrameNode | undefined;
  assert.ok(keypad);
  assert.equal(keypad.layoutMode, 'grid');
  assert.equal(keypad.gridColumns, 4);
  assert.equal(keypad.itemSpacing, 10);
  assert.equal(keypad.counterAxisSpacing, 12);
  const zeroBtn = keypad.children
    .map((id) => store.document.nodes[id])
    .find((n) => n?.name === 'Button 0') as FrameNode | undefined;
  assert.ok(zeroBtn);
  assert.equal(zeroBtn.gridColumnSpan, 2);
  assert.equal(zeroBtn.primaryAxisAlignItems, 'center');
  assert.equal(zeroBtn.counterAxisAlignItems, 'center');
});

test('Tailwind CDN Glassmorphism HTML compiles offline to full CSS rules and preserves backgroundBlur in Design', () => {
  const store = makeBaseDoc();
  const baseBundle = generateCodeProject(store.document, { format: 'html-css-js' });
  const twCalcHtml = `<!doctype html>
<html lang="fa" dir="rtl">
<head>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="min-h-screen bg-gradient-to-br from-slate-900 via-purple-900 to-slate-900 flex items-center justify-center">
  <div class="w-full max-w-sm bg-white/10 backdrop-blur-xl border border-white/20 rounded-3xl p-6 shadow-2xl">
    <div class="grid grid-cols-4 gap-3">
      <button class="h-16 rounded-2xl bg-white/10 text-white text-xl font-semibold">۷</button>
      <button class="col-span-2 h-16 rounded-2xl bg-purple-600 text-white font-bold">۰</button>
    </div>
  </div>
</body>
</html>`;

  const merged = mergeCodeBundleWithOverrides(baseBundle, { 'index.html': twCalcHtml });
  assert.ok(merged.previewHtml.includes('data-tw-lite="1"'), 'Tailwind utility stylesheet should be compiled into previewHtml');
  assert.ok(merged.previewHtml.includes('grid-template-columns: repeat(4, minmax(0, 1fr))'), 'grid-cols-4 must compile');
  assert.ok(merged.previewHtml.includes('grid-column: span 2 / span 2'), 'col-span-2 must compile');
  assert.ok(merged.previewHtml.includes('backdrop-filter: blur(24px)'), 'backdrop-blur-xl must compile');
  assert.ok(merged.previewHtml.includes('rgba(255, 255, 255, 0.1)'), 'bg-white/10 must compile');
  assert.ok(merged.previewHtml.includes('max-width: 384px'), 'max-w-sm must compile');

  // Verify backdropBlur syncs cleanly to Studio NodeEffects.backgroundBlur & empty artboard renames in-place
  const emptyBoard = createId('frame');
  store.add(
    {
      id: emptyBoard,
      type: 'frame',
      name: 'Desktop',
      parent: store.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 1440, height: 900 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    store.rootId,
  );

  const res = applyCapturedTreeToDocument(
    store,
    {
      tag: 'body',
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
      backgroundColor: '#0F172A',
      children: [
        {
          tag: 'div',
          name: 'Glass Card',
          x: 528,
          y: 180,
          width: 384,
          height: 540,
          backgroundColor: '#FFFFFF',
          backgroundOpacity: 0.1,
          backdropBlur: 24,
          cornerRadius: 24,
          children: [],
        },
      ],
    },
    { mode: 'sync', artboardName: 'Modern Calculator' },
  );

  assert.equal(res.artboardId, emptyBoard, 'Should reuse existing empty artboard in-place');
  const updatedBoard = store.document.nodes[emptyBoard] as FrameNode;
  assert.equal(updatedBoard.name, 'Modern Calculator', 'Empty artboard should adopt artboardName');
  const glassCard = store.document.nodes[updatedBoard.children[0]!] as FrameNode;
  assert.equal(glassCard.effects?.backgroundBlur?.visible, true);
  assert.equal(glassCard.effects?.backgroundBlur?.radius, 24);
});

test('Sequential Sync-to-Design resets stale horizontal Auto Layout when switching to a display:block layout', () => {
  const store = makeBaseDoc();
  // Sync #1: Artboard receives horizontal centered Auto Layout (e.g. from body { display: flex; justify-content: center; align-items: center; })
  const first = applyCapturedTreeToDocument(
    store,
    {
      tag: 'body',
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
      backgroundColor: '#0F172A',
      layoutMode: 'horizontal',
      layoutPrimaryAlign: 'center',
      layoutCounterAlign: 'center',
      layoutPadding: [32, 32, 32, 32],
      children: [
        {
          tag: 'div',
          name: 'Card',
          x: 540,
          y: 200,
          width: 360,
          height: 500,
          backgroundColor: '#1E293B',
          children: [],
        },
      ],
    },
    { mode: 'new-artboard', artboardName: 'Calculator' },
  );

  const boardAfterFirst = store.document.nodes[first.artboardId] as FrameNode;
  assert.equal(boardAfterFirst.layoutMode, 'horizontal');

  // Sync #2: Same artboard now receives a display:block calculator (layoutMode undefined) with Header, Display, Buttons stacked vertically
  applyCapturedTreeToDocument(
    store,
    {
      tag: 'div',
      x: 0,
      y: 0,
      width: 360,
      height: 560,
      backgroundColor: '#141419',
      cornerRadius: 24,
      children: [
        { tag: 'div', name: 'Header', x: 20, y: 20, width: 320, height: 32, backgroundColor: '#18181B', children: [] },
        { tag: 'div', name: 'Display', x: 20, y: 68, width: 320, height: 100, backgroundColor: '#09090B', children: [] },
        { tag: 'div', name: 'Buttons', x: 20, y: 184, width: 320, height: 356, backgroundColor: '#18181B', children: [] },
      ],
    },
    { mode: 'sync', targetArtboardId: first.artboardId },
  );

  const boardAfterSecond = store.document.nodes[first.artboardId] as FrameNode;
  assert.equal(boardAfterSecond.layoutMode, 'none', 'Stale horizontal Auto Layout must reset to none');
  assert.equal(boardAfterSecond.size.width, 360);
  const children = boardAfterSecond.children.map((id) => store.document.nodes[id] as FrameNode);
  const header = children.find((n) => n.name === 'Header')!;
  const display = children.find((n) => n.name === 'Display')!;
  const buttons = children.find((n) => n.name === 'Buttons')!;
  assert.equal(header.position.x, 20);
  assert.equal(header.position.y, 20);
  assert.equal(display.position.x, 20);
  assert.equal(display.position.y, 68);
  assert.equal(buttons.position.x, 20);
  assert.equal(buttons.position.y, 184);
});

test('Full-Stack Reverse Sync (Calculator): converts HTML/CSS/JS calculator into Design layers + EcoMotion hover/press clips + live calculating EcoFlow graph', () => {
  // Verify Persian digits and postfix % arithmetic evaluator upgrades
  assert.equal(evaluateSafeArithmeticExpression('۱۲ + ۸'), 20);
  assert.equal(evaluateSafeArithmeticExpression('200 * 10%'), 20);
  assert.equal(evaluateSafeArithmeticExpression('۵۰٪'.replace('٪', '%')), 0.5);

  const store = makeBaseDoc();
  const calcHtml = `<!doctype html>
<html>
<head>
  <style>
    @keyframes pulseGlow {
      0% { opacity: 0.7; }
      50% { opacity: 1; }
      100% { opacity: 0.7; }
    }
    .calc-shell { width: 360px; height: 580px; background: #141522; border-radius: 28px; }
    .calc-badge { width: 48px; height: 24px; background: #262040; border-radius: 12px; animation: pulseGlow 2s infinite; }
    .calc-display { width: 320px; height: 100px; background: #1c1e2e; border-radius: 16px; }
    .calc-value { font-size: 40px; color: #ffffff; }
    .calc-buttons { display: grid; gap: 10px; width: 320px; height: 340px; }
    .btn { width: 70px; height: 58px; background: #212437; border-radius: 14px; color: #f8fafc; transition: all 180ms ease-out; }
    .btn:hover { background: #313654; transform: translateY(-2px); box-shadow: 0 8px 18px rgba(0,0,0,0.35); }
    .btn:active { transform: scale(0.94); filter: brightness(0.9); }
    .btn-eq { width: 70px; height: 58px; background: #7c3aed; border-radius: 14px; color: #ffffff; }
    .btn-eq:hover { background: #8b5cf6; }
  </style>
</head>
<body>
  <div class="calc-shell">
    <div class="calc-badge">RAD</div>
    <div class="calc-display">
      <div id="calc-value" class="calc-value">0</div>
    </div>
    <div class="calc-buttons">
      <button class="btn">AC</button>
      <button class="btn">⌫</button>
      <button class="btn">%</button>
      <button class="btn">±</button>
      <button class="btn">7</button>
      <button class="btn">8</button>
      <button class="btn">9</button>
      <button class="btn">÷</button>
      <button class="btn">4</button>
      <button class="btn">5</button>
      <button class="btn">6</button>
      <button class="btn">×</button>
      <button class="btn">1</button>
      <button class="btn">2</button>
      <button class="btn">3</button>
      <button class="btn">−</button>
      <button class="btn">0</button>
      <button class="btn">.</button>
      <button class="btn">+</button>
      <button class="btn btn-eq">=</button>
    </div>
  </div>
</body>
</html>`;

  const captured = parsePreviewHtmlFallback(calcHtml, { width: 360, height: 580 });
  assert.ok(captured);

  const res = applyCapturedTreeToDocument(store, captured, {
    mode: 'new-artboard',
    artboardName: 'Sleek Calculator',
    previewHtml: calcHtml,
  });

  // 1. EcoMotion clips synthesized from :hover, :active, and @keyframes directly on artboard composition
  assert.ok(res.motionClipsCount >= 38, `Expected hover+press clips on all 20 buttons + pulse badge, got ${res.motionClipsCount}`);
  const artboardNode = store.document.nodes[res.artboardId] as FrameNode;
  assert.ok(artboardNode?.motion, 'Artboard composition must own synthesized EcoMotion clips');
  const artboardClips = getMotionClips(artboardNode.motion!);
  assert.ok(artboardClips.length >= 38, `Expected >= 38 artboard EcoMotion clips, got ${artboardClips.length}`);

  const allNodes = Object.values(store.document.nodes);
  const findButtonFrameByLabel = (label: string): FrameNode => {
    const found = allNodes.find((n): n is FrameNode => {
      if (n.type !== 'frame') return false;
      return n.children.some((cid) => {
        const c = store.document.nodes[cid];
        return c?.type === 'text' && c.text.trim() === label;
      });
    });
    assert.ok(found, `Expected calculator button frame with label "${label}"`);
    return found;
  };

  const btn7 = findButtonFrameByLabel('7');
  const hoverClip = artboardClips.find((c) => c.trigger === 'hover' && c.hitTargetNodeId === btn7.id);
  const pressClip = artboardClips.find((c) => c.trigger === 'press' && c.hitTargetNodeId === btn7.id);
  assert.ok(hoverClip && (hoverClip.channelTracks?.length ?? 0) >= 2, 'Hover clip should animate fill + y/shadow on artboard composition');
  assert.ok(pressClip && (pressClip.channelTracks?.length ?? 0) >= 2, 'Press clip should animate centered scale (width/height/x/y)');
  const fillTrack = hoverClip!.channelTracks!.find((t) => t.channel === 'fill');
  assert.equal(fillTrack?.keyframes[1]?.value, '#313654');

  // Verify @keyframes pulseGlow became an auto looping EcoMotion clip on artboard targeting badge
  const badge = findButtonFrameByLabel('RAD');
  const autoClip = artboardClips.find((c) => c.trigger === 'auto' && c.hitTargetNodeId === badge.id);
  assert.ok(autoClip && autoClip.mode === 'loop', 'pulseGlow should convert to auto loop clip on artboard composition');

  // 2. EcoFlow graph synthesized cleanly with zero unwired nodes and zero overlaps
  assert.equal(res.flowPattern, 'calculator');
  assert.ok(res.flowNodesCount >= 40, `Expected full calculator EcoFlow graph, got ${res.flowNodesCount} nodes`);
  const audit = auditEcoFlowGraph(store.ecoFlow);
  assert.equal(audit.unwiredCount, 0, `All EcoFlow nodes must be wired: ${audit.issues.join('; ')}`);
  assert.equal(audit.overlappingPairCount, 0, 'Auto-grouped EcoFlow layout must have zero overlapping nodes');

  // 3. Execute live calculator math through the native EcoFlow runtime & verify display readout is stabilized!
  const displayNode = allNodes.find(
    (n): n is TextNode => n.type === 'text' && n.text.trim() === '0' && n.fontSize >= 36,
  );
  assert.ok(displayNode, 'Display text node must exist');
  assert.equal(displayNode.autoSize, 'fixed', 'Display text node must use fixed width box so multi-digit values never overflow');
  assert.equal(displayNode.textAlign, 'right', 'Calculator display must stay right-aligned');

  let runtime = createEcoFlowRuntimeState(store.document);
  let t = 1000;
  const pressCalcKey = (label: string) => {
    const btn = findButtonFrameByLabel(label);
    t += 100;
    const dispatched = dispatchEcoFlowLayerEventFromHits(store.document, runtime, 'click', [btn.id], t);
    assert.equal(dispatched.handled, true, `Button "${label}" click must be handled by EcoFlow`);
    runtime = dispatched.state;
    const composed = composeSceneWithEcoFlow(store.document.nodes, runtime, t);
    return (composed[displayNode.id] as TextNode).text;
  };

  assert.equal(pressCalcKey('7'), '7');
  assert.equal(pressCalcKey('+'), '7+');
  assert.equal(pressCalcKey('5'), '7+5');
  assert.equal(pressCalcKey('='), '12');
  assert.equal(pressCalcKey('×'), '12*');
  assert.equal(pressCalcKey('2'), '12*2');
  assert.equal(pressCalcKey('='), '24');
  assert.equal(pressCalcKey('%'), '0.24');
  assert.equal(pressCalcKey('±'), '-0.24');
  assert.equal(pressCalcKey('AC'), '0');

  // 4. 1-Step Undo cleanly reverts Design layers + EcoMotion + EcoFlow together
  assert.equal(store.undo(), true);
  assert.equal(store.document.nodes[res.artboardId], undefined);
  assert.equal(store.ecoFlow.nodes.length, 0);
});

test('Full-Stack Reverse Sync (Counter & JS DOM Events): converts counter buttons and addEventListener handlers into executable EcoFlow nodes', () => {
  // Part A: Stateful Counter (+ / - / Reset)
  const storeCounter = makeBaseDoc();
  const counterHtml = `<!doctype html><html><head><style>
    .wrap { width: 320px; height: 220px; background: #0f172a; }
    .val { font-size: 36px; color: #ffffff; }
    .btn { width: 80px; height: 40px; background: #334155; color: #fff; }
  </style></head><body><div class="wrap">
    <div id="count" class="val">10</div>
    <button id="inc" class="btn">+</button>
    <button id="dec" class="btn">−</button>
    <button id="rst" class="btn">Reset</button>
  </div></body></html>`;

  const capCounter = parsePreviewHtmlFallback(counterHtml, { width: 320, height: 220 });
  assert.ok(capCounter);
  const resCounter = applyCapturedTreeToDocument(storeCounter, capCounter, {
    mode: 'new-artboard',
    previewHtml: counterHtml,
  });
  assert.equal(resCounter.flowPattern, 'counter');
  assert.equal(auditEcoFlowGraph(storeCounter.ecoFlow).unwiredCount, 0);

  const counterNodes = Object.values(storeCounter.document.nodes);
  const countText = counterNodes.find((n): n is TextNode => n.type === 'text' && n.text === '10')!;
  const findCounterBtn = (lbl: string) =>
    counterNodes.find(
      (n): n is FrameNode =>
        n.type === 'frame' &&
        n.children.some((cid) => {
          const c = storeCounter.document.nodes[cid];
          return c?.type === 'text' && c.text === lbl;
        }),
    )!;

  let rtC = createEcoFlowRuntimeState(storeCounter.document);
  rtC = dispatchEcoFlowLayerEventFromHits(storeCounter.document, rtC, 'click', [findCounterBtn('+').id], 100).state;
  assert.equal((composeSceneWithEcoFlow(storeCounter.document.nodes, rtC, 100)[countText.id] as TextNode).text, '11');
  rtC = dispatchEcoFlowLayerEventFromHits(storeCounter.document, rtC, 'click', [findCounterBtn('−').id], 200).state;
  assert.equal((composeSceneWithEcoFlow(storeCounter.document.nodes, rtC, 200)[countText.id] as TextNode).text, '10');

  // Part B: General JS addEventListener (textContent update + classList.toggle('hidden'))
  const storeEv = makeBaseDoc();
  const evHtml = `<!doctype html><html><head><style>
    .shell { width: 400px; height: 300px; background: #111827; }
    .status { font-size: 20px; color: #fff; }
    .panel { width: 200px; height: 80px; background: #1e293b; }
    .cta { width: 140px; height: 44px; background: #7c3aed; color: #fff; }
  </style></head><body><div class="shell">
    <p id="status" class="status">Idle</p>
    <div id="drawer" class="panel"></div>
    <button id="toggleBtn" class="cta hover:bg-violet-500 active:scale-95">Toggle</button>
  </div></body></html>`;
  const evScript = `
    const btn = document.getElementById('toggleBtn');
    const status = document.getElementById('status');
    const drawer = document.getElementById('drawer');
    btn.addEventListener('click', () => {
      status.textContent = 'Activated';
      drawer.classList.toggle('hidden');
    });
  `;
  const capEv = parsePreviewHtmlFallback(evHtml, { width: 400, height: 300 });
  assert.ok(capEv);
  const resEv = applyCapturedTreeToDocument(storeEv, capEv, {
    mode: 'new-artboard',
    previewHtml: evHtml,
    scriptSource: evScript,
  });
  assert.equal(resEv.flowPattern, 'events');
  assert.ok(resEv.motionClipsCount >= 2, 'Tailwind hover:bg-violet-500 + active:scale-95 must produce 2 EcoMotion clips');

  const evNodes = Object.values(storeEv.document.nodes);
  const statusNode = evNodes.find((n): n is TextNode => n.type === 'text' && n.text === 'Idle')!;
  const drawerNode = evNodes.find(
    (n): n is FrameNode => n.type === 'frame' && !n.isArtboard && n.size.width === 200,
  )!;
  const toggleBtn = evNodes.find(
    (n): n is FrameNode =>
      n.type === 'frame' &&
      n.children.some((cid) => (storeEv.document.nodes[cid] as TextNode | undefined)?.text === 'Toggle'),
  )!;

  let rtE = createEcoFlowRuntimeState(storeEv.document);
  rtE = dispatchEcoFlowLayerEventFromHits(storeEv.document, rtE, 'click', [toggleBtn.id], 300).state;
  const composedE = composeSceneWithEcoFlow(storeEv.document.nodes, rtE, 300);
  assert.equal((composedE[statusNode.id] as TextNode).text, 'Activated');
  assert.equal(composedE[drawerNode.id]!.visible, false);
});

test('Item 5 Layout Fidelity: Design Calculator exports exact Flexbox/Grid rows, border-box stroke padding, verticalAlign, shrink-0, and tailwindLite widths', () => {
  const store = makeBaseDoc();
  const calcBoardId = createId('frame');
  const displayId = createId('frame');
  const displayTextId = createId('text');
  const keypadId = createId('frame');
  const wrapBadgesId = createId('frame');
  const outerCardWithBtnId = createId('frame');

  store.add(
    {
      id: calcBoardId,
      type: 'frame',
      name: 'CalculatorScreen',
      parent: store.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 360, height: 580 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#0f172a', opacity: 1 }],
      strokes: [{ color: '#334155', width: 2, align: 'inside' }],
      cornerRadius: 24,
      isArtboard: true,
      clipsContent: true,
      layoutMode: 'vertical',
      padding: [20, 20, 20, 20],
      itemSpacing: 16,
    } as FrameNode,
    store.rootId,
  );

  // Wrap badge row (tests align-content: flex-start / content-start & non-nested <button> guard)
  store.add(
    {
      id: wrapBadgesId,
      type: 'frame',
      name: 'Btn Header Group',
      parent: calcBoardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 320, height: 32 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      isArtboard: false,
      clipsContent: false,
      layoutMode: 'wrap',
      itemSpacing: 8,
      counterAxisSpacing: 8,
      layoutSizingHorizontal: 'fill',
      layoutSizingVertical: 'hug',
    } as FrameNode,
    calcBoardId,
  );

  store.add(
    {
      id: outerCardWithBtnId,
      type: 'frame',
      name: 'Btn Inner Pill',
      parent: wrapBadgesId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 64, height: 28 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#1e293b', opacity: 1 }],
      strokes: [],
      cornerRadius: 999,
      isArtboard: false,
      clipsContent: false,
    } as FrameNode,
    wrapBadgesId,
  );

  // Display frame (fixed height in vertical flex -> shrink-0) + vertically centered text
  store.add(
    {
      id: displayId,
      type: 'frame',
      name: 'DisplayBox',
      parent: calcBoardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 320, height: 96 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#020617', opacity: 1 }],
      strokes: [{ color: '#1e293b', width: 1, align: 'inside' }],
      cornerRadius: 16,
      isArtboard: false,
      clipsContent: true,
      layoutMode: 'vertical',
      padding: [12, 16, 12, 16],
      layoutSizingHorizontal: 'fill',
      layoutSizingVertical: 'fixed',
    } as FrameNode,
    calcBoardId,
  );

  store.add(
    {
      id: displayTextId,
      type: 'text',
      name: 'DisplayValue',
      parent: displayId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 288, height: 70 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      text: '0',
      autoSize: 'fixed',
      fontFamily: 'Inter',
      fontSize: 36,
      fontWeight: 700,
      lineHeight: 1.2,
      letterSpacing: 0,
      textAlign: 'right',
      verticalAlign: 'middle',
      color: '#ffffff',
      layoutSizingHorizontal: 'fill',
      layoutSizingVertical: 'fill',
    } as TextNode,
    displayId,
  );

  // 4-column, 5-row grid keypad with fill height and stroked buttons + col-span-2 + row-span-2
  store.add(
    {
      id: keypadId,
      type: 'frame',
      name: 'KeypadGrid',
      parent: calcBoardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 320, height: 360 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      isArtboard: false,
      clipsContent: false,
      layoutMode: 'grid',
      gridColumns: 4,
      gridRows: 5,
      itemSpacing: 10,
      counterAxisSpacing: 10,
      layoutSizingHorizontal: 'fill',
      layoutSizingVertical: 'fill',
    } as FrameNode,
    calcBoardId,
  );

  const addKeypadBtn = (name: string, opts?: { colSpan?: number; rowSpan?: number }) => {
    const id = createId('frame');
    store.add(
      {
        id,
        type: 'frame',
        name,
        parent: keypadId,
        children: [],
        visible: true,
        locked: false,
        position: { x: 0, y: 0 },
        size: { width: 72, height: 64 },
        rotation: 0,
        opacity: 1,
        fills: [{ type: 'solid', color: '#1e293b', opacity: 1 }],
        strokes: [{ color: '#475569', width: 1, align: 'inside' }],
        cornerRadius: 14,
        isArtboard: false,
        clipsContent: false,
        layoutMode: 'horizontal',
        primaryAxisAlignItems: 'center',
        counterAxisAlignItems: 'center',
        layoutSizingHorizontal: 'fill',
        layoutSizingVertical: 'fill',
        ...(opts?.colSpan ? { gridColumnSpan: opts.colSpan } : {}),
        ...(opts?.rowSpan ? { gridRowSpan: opts.rowSpan } : {}),
      } as FrameNode,
      keypadId,
    );
    return id;
  };

  for (let i = 0; i < 15; i += 1) addKeypadBtn(`BtnKey${i}`);
  addKeypadBtn('BtnTallPlus', { rowSpan: 2 });
  addKeypadBtn('BtnWideZero', { colSpan: 2 });
  addKeypadBtn('BtnDot');

  const htmlBundle = generateCodeProject(store.document, {
    format: 'html-css-js',
    projectName: 'Calc Fidelity',
  });
  const indexHtml = htmlBundle.files.find((f) => f.path === 'index.html')!.content;
  const stylesCss = htmlBundle.files.find((f) => f.path === 'styles.css')!.content;

  // Root artboard with fill-height grid child must emit definite height + margin: auto + flex-shrink: 0
  assert.match(stylesCss, /\.ec-calculatorscreen\s*\{[^}]*height:\s*580px;/);
  assert.match(stylesCss, /\.ec-calculatorscreen\s*\{[^}]*padding:\s*18px;/);
  assert.match(stylesCss, /\.ec-calculatorscreen\s*\{[^}]*flex-shrink:\s*0;/);
  // Display frame in vertical flex must not shrink/squash
  assert.match(stylesCss, /\.ec-displaybox\s*\{[^}]*flex-shrink:\s*0;/);
  // Wrap row emits align-content: flex-start
  assert.match(stylesCss, /\.ec-btn-header-group\s*\{[^}]*align-content:\s*flex-start;/);
  // Nested button guard: Btn Header Group contains Btn Inner Pill (<button>), so outer is <div> not <button>
  assert.match(indexHtml, /<div id="ec-btn-header-group"/);
  assert.match(indexHtml, /<button id="ec-btn-inner-pill"/);
  // Display TextNode verticalAlign: middle -> flex column center
  assert.match(stylesCss, /\.ec-displayvalue\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*center;/);
  // Grid keypad emits both columns and equal rows + spans
  assert.match(stylesCss, /\.ec-keypadgrid\s*\{[^}]*grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\);/);
  assert.match(stylesCss, /\.ec-keypadgrid\s*\{[^}]*grid-template-rows:\s*repeat\(5, minmax\(0, 1fr\)\);/);
  assert.match(stylesCss, /\.ec-btntallplus\s*\{[^}]*grid-row:\s*span 2 \/ span 2;/);
  assert.match(stylesCss, /\.ec-btnwidezero\s*\{[^}]*grid-column:\s*span 2 \/ span 2;/);

  // React + Tailwind parity & border-[1px] compile check via tailwindLite
  const reactBundle = generateCodeProject(store.document, {
    format: 'react-tailwind',
    projectName: 'Calc Fidelity',
  });
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  assert.match(appTsx, /grid grid-cols-4 grid-rows-5/);
  assert.match(appTsx, /col-span-2/);
  assert.match(appTsx, /row-span-2/);
  assert.match(appTsx, /h-\[580px\]/);
  assert.match(appTsx, /p-\[18px\]/);
  assert.match(appTsx, /content-start/);
  // Stroked filled button must NOT emit border-0 or bg-transparent
  const dotButtonLine = appTsx.split('\n').find((l) => l.includes('ec-btndot') || l.includes('BtnTallPlus') || l.includes('border-[#475569]'));
  assert.ok(dotButtonLine);
  assert.ok(!dotButtonLine.includes('border-0'), 'Stroked button must preserve border in React');
  assert.ok(!dotButtonLine.includes('bg-transparent'), 'Filled button must preserve background in React');

  assert.equal(tailwindClassToDecl('border-[1px]'), 'border-width: 1px; border-style: solid;');
  assert.equal(tailwindClassToDecl('border-[#475569]'), 'border-color: #475569; border-style: solid;');
  assert.equal(tailwindClassToDecl('grid-rows-5'), 'grid-template-rows: repeat(5, minmax(0, 1fr));');
  assert.equal(tailwindClassToDecl('content-start'), 'align-content: flex-start;');
});

test('Item 5 EcoFlow Codegen: compiles EcoFlow Calculator + Visibility/Style + Key graph into executable zero-eval JS and React+Tailwind', async () => {
  const vm = await import('node:vm');
  const store = makeBaseDoc();

  // Reverse-sync a complete working calculator to get an authentic EcoFlow calculator graph + Design layers
  const calcHtml = `<!doctype html>
  <html><head><style>
    .shell { width: 340px; height: 540px; background: #141522; border-radius: 24px; }
    .disp { width: 300px; height: 88px; background: #1c1e2e; }
    .val { font-size: 40px; color: #ffffff; }
    .pad { width: 300px; height: 360px; display: grid; gap: 8px; }
    .b { width: 68px; height: 56px; background: #212437; color: #ffffff; }
  </style></head><body><div class="shell">
    <div class="disp"><div id="val" class="val">0</div></div>
    <div class="pad">
      <button class="b">AC</button><button class="b">⌫</button><button class="b">%</button><button class="b">±</button>
      <button class="b">7</button><button class="b">8</button><button class="b">9</button><button class="b">÷</button>
      <button class="b">4</button><button class="b">5</button><button class="b">6</button><button class="b">×</button>
      <button class="b">1</button><button class="b">2</button><button class="b">3</button><button class="b">−</button>
      <button class="b">0</button><button class="b">.</button><button class="b">+</button><button class="b">=</button>
    </div>
  </div></body></html>`;

  const captured = parsePreviewHtmlFallback(calcHtml, { width: 340, height: 540 });
  assert.ok(captured);
  applyCapturedTreeToDocument(store, captured, {
    mode: 'new-artboard',
    artboardName: 'LiveCalc',
    previewHtml: calcHtml,
  });

  // Also wire a visibility/style/key EcoFlow chain to verify additional node types compile cleanly
  const allNodes = Object.values(store.document.nodes);
  const displayNode = allNodes.find((n): n is TextNode => n.type === 'text' && n.text.trim() === '0' && n.fontSize >= 36)!;
  const displayBox = store.document.nodes[displayNode.parent!] as FrameNode;
  const keyTriggerId = createId('ef');
  const styleNodeId = createId('ef');
  const visNodeId = createId('ef');
  store.setEcoFlowGraph({
    ...store.ecoFlow,
    nodes: [
      ...store.ecoFlow.nodes,
      {
        id: keyTriggerId,
        kind: 'layer-event',
        x: 100,
        y: 900,
        config: { event: 'key', key: 'h' },
      },
      {
        id: visNodeId,
        kind: 'set-visibility',
        x: 340,
        y: 900,
        config: { targetNodeId: displayBox.id, mode: 'toggle' },
      },
      {
        id: styleNodeId,
        kind: 'set-style',
        x: 580,
        y: 900,
        config: { targetNodeId: displayBox.id, applyFill: true, fillColor: '#312e81', durationMs: 0 },
      },
    ],
    edges: [
      ...store.ecoFlow.edges,
      { id: createId('ef'), fromNodeId: keyTriggerId, fromPort: 'trigger', toNodeId: visNodeId, toPort: 'trigger' },
      { id: createId('ef'), fromNodeId: visNodeId, fromPort: 'done', toNodeId: styleNodeId, toPort: 'trigger' },
    ],
  });

  // 1. Check React + Tailwind output
  const reactBundle = generateCodeProject(store.document, {
    format: 'react-tailwind',
    projectName: 'Calc App',
  });
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  assert.doesNotMatch(appTsx, /\beval\s*\(|new Function\s*\(/, 'Generated React code must never use eval or new Function');
  assert.match(appTsx, /import \{ useEffect, useRef, useState, type CSSProperties \} from 'react';/);
  assert.match(appTsx, /function efSafeEvalExpr/);
  assert.match(appTsx, /const dispatchEcoFlow =/);
  assert.match(appTsx, /efVisibilityOverrides/);
  assert.match(appTsx, /efStyleOverrides/);
  assert.match(appTsx, /dispatchEcoFlow\("click"/);

  // 2. Check HTML + CSS + JS output & execute generated script.js in isolated VM!
  const htmlBundle = generateCodeProject(store.document, {
    format: 'html-css-js',
    projectName: 'Calc App',
  });
  const scriptJs = htmlBundle.files.find((f) => f.path === 'script.js')!.content;
  assert.doesNotMatch(scriptJs, /\beval\s*\(|new Function\s*\(/, 'Generated JS runtime must never use eval or new Function');
  assert.doesNotMatch(htmlBundle.previewHtml, /\beval\s*\(|new Function\s*\(/);

  // Minimal DOM harness for VM execution of generated script.js
  interface FakeEl {
    tagName: string;
    attrs: Record<string, string>;
    style: Record<string, string>;
    hidden: boolean;
    textContent: string;
    parentElement: FakeEl | null;
    listeners: Record<string, Array<(ev: unknown) => void>>;
    classList: { contains: (c: string) => boolean; toggle: (c: string, force?: boolean) => void };
    getAttribute: (k: string) => string | null;
    setAttribute: (k: string, v: string) => void;
    removeAttribute: (k: string) => void;
    closest: (sel: string) => FakeEl | null;
    addEventListener: (ev: string, cb: (ev: unknown) => void) => void;
  }

  const classesMap = new WeakMap<FakeEl, Set<string>>();
  const makeEl = (tagName: string, attrs: Record<string, string>, parent: FakeEl | null): FakeEl => {
    const clsSet = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
    const el: FakeEl = {
      tagName,
      attrs: { ...attrs },
      style: {},
      hidden: false,
      textContent: '',
      parentElement: parent,
      listeners: {},
      classList: {
        contains: (c) => classesMap.get(el)!.has(c),
        toggle: (c, force) => {
          const s = classesMap.get(el)!;
          if (force === true) s.add(c);
          else if (force === false) s.delete(c);
          else if (s.has(c)) s.delete(c);
          else s.add(c);
        },
      },
      getAttribute: (k) => (k in el.attrs ? el.attrs[k]! : null),
      setAttribute: (k, v) => { el.attrs[k] = String(v); },
      removeAttribute: (k) => { delete el.attrs[k]; },
      closest: (sel) => {
        const attrMatch = /^\[([^\]=]+)\]$/.exec(sel);
        let cur: FakeEl | null = el;
        while (cur) {
          if (attrMatch && attrMatch[1]! in cur.attrs) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      addEventListener: (ev, cb) => {
        if (!el.listeners[ev]) el.listeners[ev] = [];
        el.listeners[ev]!.push(cb);
      },
    };
    classesMap.set(el, clsSet);
    return el;
  };

  const elsByNodeId = new Map<string, FakeEl>();
  const screenEl = makeEl('SECTION', { 'data-screen-id': store.rootId, class: 'ec-screen is-active' }, null);
  const walkBuild = (nid: string, parentEl: FakeEl | null) => {
    const node = store.document.nodes[nid];
    if (!node) return;
    const el = makeEl(node.type === 'text' ? 'SPAN' : 'BUTTON', { 'data-node-id': node.id }, parentEl);
    if (node.type === 'text') el.textContent = node.text;
    elsByNodeId.set(node.id, el);
    for (const cid of node.children) walkBuild(cid, el);
  };
  for (const cid of store.document.nodes[store.rootId]!.children) {
    walkBuild(cid, screenEl);
  }

  const docListeners: Record<string, Array<(ev: unknown) => void>> = {};
  class FakeElement {}
  Object.setPrototypeOf(screenEl, FakeElement.prototype);
  for (const el of elsByNodeId.values()) Object.setPrototypeOf(el, FakeElement.prototype);

  const fakeDoc = {
    activeElement: null,
    querySelectorAll: (sel: string) => (sel === '[data-screen-id]' ? [screenEl] : []),
    querySelector: (sel: string) => {
      const nidMatch = /^\[data-node-id="([^"]+)"\]$/.exec(sel);
      if (nidMatch) return elsByNodeId.get(nidMatch[1]!) ?? null;
      if (sel === '[data-screen-id].is-active') return screenEl;
      if (sel.startsWith('[data-screen-id="')) return screenEl;
      return null;
    },
    addEventListener: (ev: string, cb: (e: unknown) => void) => {
      if (!docListeners[ev]) docListeners[ev] = [];
      docListeners[ev]!.push(cb);
    },
  };
  const fakeWindow = {
    scrollTo: () => undefined,
    setTimeout: () => 1,
    clearTimeout: () => undefined,
    setInterval: () => 1,
    clearInterval: () => undefined,
  };

  vm.runInNewContext(scriptJs, {
    document: fakeDoc,
    window: fakeWindow,
    Element: FakeElement,
  });

  const findBtnEl = (label: string): FakeEl => {
    const btnFrame = allNodes.find(
      (n): n is FrameNode =>
        n.type === 'frame' &&
        n.children.some((cid) => {
          const c = store.document.nodes[cid];
          return c?.type === 'text' && c.text.trim() === label;
        }),
    )!;
    return elsByNodeId.get(btnFrame.id)!;
  };
  const clickBtn = (label: string) => {
    const target = findBtnEl(label);
    for (const cb of docListeners.click ?? []) cb({ target });
    return elsByNodeId.get(displayNode.id)!.textContent;
  };

  assert.equal(clickBtn('7'), '7');
  assert.equal(clickBtn('+'), '7+');
  assert.equal(clickBtn('5'), '7+5');
  assert.equal(clickBtn('='), '12');
  assert.equal(clickBtn('×'), '12*');
  assert.equal(clickBtn('2'), '12*2');
  assert.equal(clickBtn('='), '24');
  assert.equal(clickBtn('%'), '0.24');
  assert.equal(clickBtn('±'), '-0.24');
  assert.equal(clickBtn('⌫'), '-0.2');
  assert.equal(clickBtn('AC'), '0');

  // Verify keyboard key event updates visibility + background style via compiled EcoFlow
  for (const cb of docListeners.keydown ?? []) cb({ key: 'h' });
  const domDisplayBox = elsByNodeId.get(displayBox.id)!;
  assert.equal(domDisplayBox.hidden, true);
  assert.equal(domDisplayBox.style.backgroundColor, '#312e81');
});

test('EcoMotion interactive click buttons with pop-in/fade-in/fade-out and trimmed layerBars never vanish in HTML or React codegen', async () => {
  const vm = await import('node:vm');
  const store = makeBaseDoc();
  const abId = createId('frame');
  store.add(
    {
      id: abId,
      type: 'frame',
      name: 'CalcBoard',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 360, height: 520 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#0f172a', opacity: 1 }],
      strokes: [],
      cornerRadius: 20,
      isArtboard: true,
      clipsContent: true,
      layoutMode: 'vertical',
      padding: [20, 20, 20, 20],
      itemSpacing: 12,
    } as FrameNode,
    store.document.rootId,
  );

  const makeButton = (idSuffix: string, name: string, label: string, x: number, y: number): FrameNode => {
    const btnId = createId('frame');
    store.add(
      {
        id: btnId,
        type: 'frame',
        name,
        parent: abId,
        children: [],
        visible: true,
        locked: false,
        position: { x, y },
        size: { width: 96, height: 48 },
        rotation: 0,
        opacity: 1,
        fills: [{ type: 'solid', color: '#3b82f6', opacity: 1 }],
        strokes: [],
        cornerRadius: 12,
        isArtboard: false,
        clipsContent: false,
        layoutMode: 'horizontal',
        primaryAxisAlignItems: 'center',
        counterAxisAlignItems: 'center',
      } as FrameNode,
      abId,
    );
    store.add(
      {
        id: createId('text'),
        type: 'text',
        name: `${name}Label-${idSuffix}`,
        parent: btnId,
        children: [],
        visible: true,
        locked: false,
        position: { x: 0, y: 0 },
        size: { width: 40, height: 20 },
        rotation: 0,
        opacity: 1,
        fills: [],
        strokes: [],
        text: label,
        color: '#ffffff',
        fontFamily: 'Inter',
        fontSize: 16,
        fontWeight: 600,
        fontStyle: 'normal',
        lineHeight: 1.2,
        letterSpacing: 0,
        textAlign: 'center',
        verticalAlign: 'middle',
        autoSize: 'auto-width',
        cornerRadius: 0,
      } as TextNode,
      btnId,
    );
    return store.document.nodes[btnId] as FrameNode;
  };

  // 1) Toggle click button with pop-in AND trimmed layerBar (outMs < durationMs)
  const popBtn = makeButton('1', 'BtnPopToggle', '1', 20, 40);
  store.createChannelMotionTimeline(popBtn.id);
  const popClip = store.addMotionClip(popBtn.id, {
    name: 'BtnPopToggleClip',
    trigger: 'click',
    mode: 'toggle',
    durationMs: 1000,
    channelOnly: true,
  });
  store.upsertMotionPresetBlock(
    popBtn.id,
    { id: 'mpb-pop-toggle', nodeId: popBtn.id, presetId: 'pop-in', startMs: 0, endMs: 400, easing: 'ease-out' },
    popClip.id,
    'forward',
  );
  store.setMotionLayerBar(popBtn.id, popBtn.id, { inMs: 0, outMs: 400 }, popClip.id);

  // 2) Once click button with bounce & trimmed layerBar (must export as |once and triggerMotionClip)
  const onceBtn = makeButton('2', 'BtnBounceOnce', '2', 130, 40);
  store.createChannelMotionTimeline(onceBtn.id);
  const onceClip = store.addMotionClip(onceBtn.id, {
    name: 'BtnBounceOnceClip',
    trigger: 'click',
    mode: 'once',
    durationMs: 900,
    channelOnly: true,
  });
  store.upsertMotionPresetBlock(
    onceBtn.id,
    { id: 'mpb-bounce-once', nodeId: onceBtn.id, presetId: 'bounce', startMs: 0, endMs: 450, easing: 'spring' },
    onceClip.id,
    'forward',
  );
  store.setMotionLayerBar(onceBtn.id, onceBtn.id, { inMs: 50, outMs: 450 }, onceClip.id);

  // 3) Separate Modal triggered by an external button (`hitTargetNodeId`) MUST still allow fade-in 0 <-> 1
  const openModalBtn = makeButton('3', 'BtnOpenModal', 'Info', 240, 40);
  const modalBox = makeButton('m', 'ModalToast', 'Saved!', 20, 120);
  store.createChannelMotionTimeline(abId);
  const modalClip = store.addMotionClip(abId, {
    name: 'ModalRevealClip',
    trigger: 'click',
    mode: 'toggle',
    durationMs: 500,
    channelOnly: true,
  });
  store.updateMotionSettings(abId, { hitTargetNodeId: openModalBtn.id }, modalClip.id);
  store.upsertMotionPresetBlock(
    abId,
    { id: 'mpb-modal-fade', nodeId: modalBox.id, presetId: 'fade-in', startMs: 0, endMs: 500, easing: 'ease-out' },
    modalClip.id,
    'forward',
  );

  // 4) Auto timeline clip with trimmed bar MUST keep `visibility: hidden`
  const autoBadge = makeButton('a', 'AutoBadge', 'AUTO', 20, 200);
  const autoClip = store.addMotionClip(abId, {
    name: 'AutoBadgeIntro',
    trigger: 'auto',
    mode: 'once',
    durationMs: 1000,
    channelOnly: true,
  });
  store.upsertMotionPresetBlock(
    abId,
    { id: 'mpb-auto-fade', nodeId: autoBadge.id, presetId: 'fade-in', startMs: 100, endMs: 500, easing: 'ease-out' },
    autoClip.id,
    'forward',
  );
  store.setMotionLayerBar(abId, autoBadge.id, { inMs: 100, outMs: 500 }, autoClip.id);

  // --- Verify HTML + CSS + JS bundle ---
  const htmlBundle = generateCodeProject(store.document, {
    format: 'html-css-js',
    projectName: 'CalcMotion',
  });
  const html = htmlBundle.files.find((f) => f.path === 'index.html')!.content;
  const css = htmlBundle.files.find((f) => f.path === 'styles.css')!.content;
  const js = htmlBundle.files.find((f) => f.path === 'script.js')!.content;

  // Interactive clips must NEVER emit `visibility: hidden;`
  const popKeyframes = /@keyframes ecomotion-btnpoptoggleclip-btnpoptoggle\s*\{[\s\S]*?\}\n\}/m.exec(css)?.[0] ?? '';
  const onceKeyframes = /@keyframes ecomotion-btnbounceonceclip-btnbounceonce\s*\{[\s\S]*?\}\n\}/m.exec(css)?.[0] ?? '';
  assert.ok(popKeyframes.length > 0 && !popKeyframes.includes('visibility: hidden'), 'Interactive toggle button must not use visibility: hidden');
  assert.ok(onceKeyframes.length > 0 && !onceKeyframes.includes('visibility: hidden'), 'Interactive once button must not use visibility: hidden');

  // Auto-mirrored reverse of pop-in on self-triggered click button must NOT end with `opacity: 0;`
  const popRevKeyframes = /@keyframes ecomotion-btnpoptoggleclip-btnpoptoggle-reverse\s*\{[\s\S]*?\n\}/m.exec(css)?.[0] ?? '';
  assert.ok(popRevKeyframes.length > 0, 'Toggle button still emits reverse keyframes');
  assert.ok(!/100%\s*\{[^}]*opacity:\s*0\s*;/.test(popRevKeyframes), 'Self-trigger toggle button reverse must NOT finish at opacity: 0');

  // External target (`ModalToast` triggered by `BtnOpenModal`) STILL fades out to opacity: 0 in reverse
  const modalRevKeyframes = /@keyframes ecomotion-modalrevealclip-modaltoast-reverse\s*\{[\s\S]*?\n\}/m.exec(css)?.[0] ?? '';
  assert.match(modalRevKeyframes, /100%\s*\{[^}]*opacity:\s*0\s*;/);

  // Auto clip still honors trim range with visibility: hidden
  const autoKeyframes = /@keyframes ecomotion-autobadgeintro-autobadge\s*\{[\s\S]*?\n\}/m.exec(css)?.[0] ?? '';
  assert.match(autoKeyframes, /visibility:\s*hidden;/);

  // HTML click bindings preserve `|once` for mode:'once' and `|toggle` for mode:'toggle'
  assert.match(html, new RegExp(`data-motion-click="[^"]*btnbounceonceclip\\|${onceBtn.id}\\|once"`));
  assert.match(html, new RegExp(`data-motion-click="[^"]*btnpoptoggleclip\\|${popBtn.id}\\|toggle"`));

  // Simulate repeated clicks in HTML script.js
  const attrsMap = new Map<string, Map<string, string>>([
    [popBtn.id, new Map([['data-node-id', popBtn.id], ['data-motion-click', `btnpoptoggleclip|${popBtn.id}|toggle`]])],
    [onceBtn.id, new Map([['data-node-id', onceBtn.id], ['data-motion-click', `btnbounceonceclip|${onceBtn.id}|once`]])],
  ]);
  class FakeEl {
    readonly id: string;
    hidden = false;
    offsetWidth = 96;
    parentElement: FakeEl | null = null;
    readonly classList = { contains: () => false, toggle: () => undefined };
    constructor(id: string) { this.id = id; }
    getAttribute(k: string) { return attrsMap.get(this.id)?.get(k) ?? null; }
    setAttribute(k: string, v: string) { attrsMap.get(this.id)!.set(k, v); }
    removeAttribute(k: string) { attrsMap.get(this.id)!.delete(k); }
    closest(sel: string) {
      if (sel === '[data-motion-click]' && attrsMap.get(this.id)?.has('data-motion-click')) return this;
      if (sel === '[data-node-id]') return this;
      return null;
    }
  }
  const fakePop = new FakeEl(popBtn.id);
  const fakeOnce = new FakeEl(onceBtn.id);
  const docClicks: Array<(ev: unknown) => void> = [];
  vm.runInNewContext(js, {
    Element: FakeEl,
    window: { scrollTo: () => undefined },
    document: {
      querySelectorAll: () => [],
      querySelector: (sel: string) => {
        if (sel === `[data-node-id="${popBtn.id}"]`) return fakePop;
        if (sel === `[data-node-id="${onceBtn.id}"]`) return fakeOnce;
        return null;
      },
      addEventListener: (ev: string, cb: (e: unknown) => void) => {
        if (ev === 'click') docClicks.push(cb);
      },
    },
  });

  // Once button stays "forward" on Click 1 & Click 2 (replays forward, never reverses!)
  for (const cb of docClicks) cb({ target: fakeOnce });
  assert.equal(fakeOnce.getAttribute('data-motion-btnbounceonceclip'), 'forward');
  for (const cb of docClicks) cb({ target: fakeOnce });
  assert.equal(fakeOnce.getAttribute('data-motion-btnbounceonceclip'), 'forward');

  // Toggle button flips forward <-> reverse cleanly
  for (const cb of docClicks) cb({ target: fakePop });
  assert.equal(fakePop.getAttribute('data-motion-btnpoptoggleclip'), 'forward');
  for (const cb of docClicks) cb({ target: fakePop });
  assert.equal(fakePop.getAttribute('data-motion-btnpoptoggleclip'), 'reverse');

  // --- Verify React + Tailwind bundle + edited React preview ---
  const reactBundle = generateCodeProject(store.document, {
    format: 'react-tailwind',
    projectName: 'CalcMotion',
  });
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  assert.match(appTsx, /triggerMotionClip\("btnbounceonceclip"\)/);
  assert.match(appTsx, /toggleMotionClip\("btnpoptoggleclip"\)/);

  const edited = mergeCodeBundleWithOverrides(
    reactBundle,
    { 'src/App.tsx': appTsx.replace('CalcMotion', 'CalcMotionEdited') },
  );
  assert.match(edited.previewHtml, /data-react-once="btnbounceonceclip"/);
  assert.match(edited.previewHtml, /data-react-toggle="btnpoptoggleclip"/);
});

test('EcoCode Exports Full Runtime for text-input, string-ops, http-fetch, json-parse, and list-ops in React & Vanilla JS', async () => {
  const store = makeBaseDoc();
  const abId = createId('frame');
  const inputId = createId('frame');
  const btnId = createId('frame');
  const outId = createId('text');

  store.add(
    {
      id: abId,
      type: 'frame',
      name: 'AppScreen',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 640 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#0F172A', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    store.document.rootId,
  );
  store.add(
    {
      id: inputId,
      type: 'frame',
      name: 'MessageField',
      parent: abId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 24, y: 40 },
      size: { width: 320, height: 48 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#1E293B', opacity: 1 }],
      strokes: [],
      cornerRadius: 12,
      isArtboard: false,
      clipsContent: false,
    } as FrameNode,
    abId,
  );
  store.add(
    {
      id: btnId,
      type: 'frame',
      name: 'SubmitBtn',
      parent: abId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 24, y: 104 },
      size: { width: 320, height: 44 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#7C3AED', opacity: 1 }],
      strokes: [],
      cornerRadius: 10,
      isArtboard: false,
      clipsContent: false,
    } as FrameNode,
    abId,
  );
  store.add(
    {
      id: outId,
      type: 'text',
      name: 'ResultLog',
      parent: abId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 24, y: 180 },
      size: { width: 320, height: 200 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      text: '',
      autoSize: 'auto-height',
      fontFamily: 'Inter',
      fontSize: 16,
      fontWeight: 500,
      lineHeight: 1.4,
      letterSpacing: 0,
      textAlign: 'left',
      color: '#F8FAFC',
    } as TextNode,
    abId,
  );

  const nIn = store.addEcoFlowNode('text-input', 40, 40, { targetNodeId: inputId, placeholder: 'Type message...' });
  const nClick = store.addEcoFlowNode('layer-event', 40, 180, { targetNodeId: btnId, event: 'click' });
  const nCheck = store.addEcoFlowNode('string-ops', 260, 80, { op: 'not-empty' });
  const nFetch = store.addEcoFlowNode('http-fetch', 480, 80, { method: 'POST', url: '/api/echo', bodyTemplate: '{"msg":"{bodyJson}"}' });
  const nParse = store.addEcoFlowNode('json-parse', 700, 80, { path: 'reply', fallback: 'ok' });
  const nList = store.addEcoFlowNode('list-ops', 920, 80, { op: 'push', listKey: 'echoList', itemTemplate: '• {item}' });
  const nSetText = store.addEcoFlowNode('set-text', 1140, 80, { targetNodeId: outId, text: '{value}' });

  store.connectEcoFlow(nClick.id, 'trigger', nCheck.id, 'run');
  store.connectEcoFlow(nIn.id, 'text', nCheck.id, 'a');
  store.connectEcoFlow(nCheck.id, 'ifTrue', nFetch.id, 'send');
  store.connectEcoFlow(nIn.id, 'text', nFetch.id, 'body');
  store.connectEcoFlow(nFetch.id, 'onSuccess', nParse.id, 'run');
  store.connectEcoFlow(nFetch.id, 'response', nParse.id, 'json');
  store.connectEcoFlow(nParse.id, 'done', nList.id, 'push');
  store.connectEcoFlow(nParse.id, 'value', nList.id, 'item');
  store.connectEcoFlow(nList.id, 'onChange', nSetText.id, 'run');
  store.connectEcoFlow(nList.id, 'joined', nSetText.id, 'value');

  // 1. React + Tailwind export
  const reactBundle = generateCodeProject(store.document, { format: 'react-tailwind', projectName: 'AppEngine' });
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  assert.match(appTsx, /textInputs/);
  assert.match(appTsx, /efEvalString/);
  assert.match(appTsx, /efExtractJsonPath/);
  assert.match(appTsx, /fetchStates/);
  assert.match(appTsx, /lists/);
  assert.match(appTsx, /fetch\(/);
  assert.match(appTsx, /Type message\.\.\./);

  // 2. HTML + CSS + JS export (and verify valid JS via vm.Script!)
  const htmlBundle = generateCodeProject(store.document, { format: 'html-css-js', projectName: 'AppEngine' });
  const scriptJs = htmlBundle.files.find((f) => f.path === 'script.js')!.content;
  const vm = await import('node:vm');
  assert.doesNotThrow(() => new vm.Script(scriptJs), 'Generated script.js must parse with zero syntax errors');
  assert.match(scriptJs, /efEvalString/);
  assert.match(scriptJs, /efExtractJsonPath/);
  assert.match(scriptJs, /case "string-ops":/);
  assert.match(scriptJs, /case "http-fetch":/);
  assert.match(scriptJs, /case "json-parse":/);
  assert.match(scriptJs, /case "list-ops":/);
  assert.match(scriptJs, /efInputEls/);
});

test('Code-to-Design Login (HTML+CSS+JS, Auth Fetch+JSON, React TSX) and Chat/List synthesize executable EcoFlow graphs', () => {
  // 1. HTML + CSS + JS Login Page -> Design + EcoFlow runtime verification
  const store = makeBaseDoc();
  const loginHtml = `<!doctype html><html><head><style>
    .login-card { width: 380px; height: 420px; background: #0f172a; border-radius: 20px; padding: 24px; }
    .heading { font-size: 24px; color: #f8fafc; font-weight: 700; }
    .subtitle { font-size: 14px; color: #94a3b8; }
    .field { width: 332px; height: 44px; background: #1e293b; border-radius: 10px; color: #f8fafc; }
    .error-msg { font-size: 13px; color: #f87171; }
    .submit-btn { width: 332px; height: 46px; background: #7c3aed; border-radius: 12px; color: #ffffff; }
  </style></head><body>
    <div id="loginCard" class="login-card">
      <h1 class="heading">Sign In</h1>
      <p id="statusMsg" class="subtitle">Please sign in to continue</p>
      <input id="emailInput" class="field" type="email" placeholder="Email address" />
      <input id="passwordInput" class="field" type="password" placeholder="Password" />
      <p id="errorMsg" class="error-msg hidden"></p>
      <button id="loginBtn" class="submit-btn" type="submit">Sign In</button>
    </div>
  </body></html>`;

  const loginScript = `
    const email = document.getElementById('emailInput');
    const password = document.getElementById('passwordInput');
    const errorMsg = document.getElementById('errorMsg');
    const statusMsg = document.getElementById('statusMsg');
    document.getElementById('loginBtn').addEventListener('click', () => {
      if (!email.value.includes('@')) {
        errorMsg.textContent = 'Please enter a valid email';
        errorMsg.classList.remove('hidden');
        return;
      }
      if (password.value.length < 6) {
        errorMsg.textContent = 'Password must be at least 6 characters';
        errorMsg.classList.remove('hidden');
        return;
      }
      errorMsg.classList.add('hidden');
      statusMsg.textContent = 'Welcome back to EcoCore!';
    });
  `;

  const capLogin = parsePreviewHtmlFallback(loginHtml, { width: 380, height: 420 });
  assert.ok(capLogin);
  const resLogin = applyCapturedTreeToDocument(store, capLogin, {
    mode: 'new-artboard',
    artboardName: 'LoginScreen',
    previewHtml: loginHtml,
    scriptSource: loginScript,
  });

  assert.equal(resLogin.flowPattern, 'login');
  assert.ok(resLogin.flowNodesCount >= 8);
  const loginAudit = auditEcoFlowGraph(store.ecoFlow);
  assert.equal(loginAudit.unwiredCount, 0, `Login EcoFlow must have zero unwired nodes: ${loginAudit.issues.join('; ')}`);
  assert.equal(loginAudit.overlappingPairCount, 0);

  const textInputNodes = store.ecoFlow.nodes.filter((n) => n.kind === 'text-input');
  assert.equal(textInputNodes.length, 2, 'Email and Password inputs must each get a text-input EcoFlow node');
  const emailFlowNode = textInputNodes.find((n) => n.config.inputType === 'email')!;
  const passFlowNode = textInputNodes.find((n) => n.config.inputType === 'password')!;
  assert.ok(emailFlowNode && passFlowNode);

  const loginNodes = Object.values(store.document.nodes);
  const errorTextNode = loginNodes.find((n): n is TextNode => n.type === 'text' && n.name.toLowerCase().includes('errormsg') || (n.type === 'text' && !n.visible))!;
  const statusTextNode = loginNodes.find((n): n is TextNode => n.type === 'text' && n.text === 'Please sign in to continue')!;
  const submitBtnFrame = loginNodes.find(
    (n): n is FrameNode =>
      n.type === 'frame' &&
      !n.isArtboard &&
      n.children.some((cid) => (store.document.nodes[cid] as TextNode | undefined)?.text === 'Sign In'),
  )!;
  assert.ok(errorTextNode && statusTextNode && submitBtnFrame);
  assert.equal(errorTextNode.visible, false, 'Initially hidden error banner starts invisible');

  // Execute live runtime: bad email -> error shown; short pass -> pass error; valid -> error hidden + welcome text!
  let rt = createEcoFlowRuntimeState(store.document);
  rt = dispatchEcoFlowTextInputEvent(store.document, rt, emailFlowNode.id, 'change', 'invalid-user', 100).state;
  rt = dispatchEcoFlowTextInputEvent(store.document, rt, passFlowNode.id, 'change', '123456', 110).state;
  rt = dispatchEcoFlowLayerEventFromHits(store.document, rt, 'click', [submitBtnFrame.id], 120).state;
  let composed = composeSceneWithEcoFlow(store.document.nodes, rt, 120);
  assert.equal(composed[errorTextNode.id]!.visible, true);
  assert.equal((composed[errorTextNode.id] as TextNode).text, 'Please enter a valid email');

  rt = dispatchEcoFlowTextInputEvent(store.document, rt, emailFlowNode.id, 'change', 'ada@ecocore.dev', 200).state;
  rt = dispatchEcoFlowTextInputEvent(store.document, rt, passFlowNode.id, 'change', '123', 210).state;
  rt = dispatchEcoFlowLayerEventFromHits(store.document, rt, 'click', [submitBtnFrame.id], 220).state;
  composed = composeSceneWithEcoFlow(store.document.nodes, rt, 220);
  assert.equal(composed[errorTextNode.id]!.visible, true);
  assert.equal((composed[errorTextNode.id] as TextNode).text, 'Password must be at least 6 characters');

  rt = dispatchEcoFlowTextInputEvent(store.document, rt, passFlowNode.id, 'change', 'secret99', 300).state;
  rt = dispatchEcoFlowLayerEventFromHits(store.document, rt, 'click', [submitBtnFrame.id], 310).state;
  composed = composeSceneWithEcoFlow(store.document.nodes, rt, 310);
  assert.equal(composed[errorTextNode.id]!.visible, false);
  assert.equal((composed[statusTextNode.id] as TextNode).text, 'Welcome back to EcoCore!');

  // 2. Auth Fetch API + JSON Parse synthesis
  const storeFetch = makeBaseDoc();
  const fetchScript = `
    async function doLogin(email, password) {
      if (!email.includes('@')) return setError('Valid email required');
      if (password.length < 6) return setError('Min 6 characters');
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password })
      });
      const data = await res.json();
      statusMsg.textContent = data.user.name;
    }
  `;
  const capFetch = parsePreviewHtmlFallback(loginHtml, { width: 380, height: 420 })!;
  const resFetch = applyCapturedTreeToDocument(storeFetch, capFetch, {
    mode: 'new-artboard',
    artboardName: 'AuthFetch',
    previewHtml: loginHtml,
    scriptSource: fetchScript,
  });
  assert.equal(resFetch.flowPattern, 'login');
  assert.ok(storeFetch.ecoFlow.nodes.some((n) => n.kind === 'http-fetch' && n.config.url === '/api/auth/login' && n.config.method === 'POST'));
  assert.ok(storeFetch.ecoFlow.nodes.some((n) => n.kind === 'json-parse' && n.config.path === 'user.name'));
  assert.equal(auditEcoFlowGraph(storeFetch.ecoFlow).unwiredCount, 0);

  // 3. React TSX Login Component -> Code-to-Design + EcoFlow synthesis
  const storeReact = makeBaseDoc();
  const baseReactBundle = generateCodeProject(storeReact.document, { format: 'react-tailwind' });
  const loginAppTsx = `import { useState } from 'react';
export function App() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Sign in to workspace');
  const handleLogin = () => {
    if (!email.includes('@')) {
      setError('Invalid email format');
      return;
    }
    if (password.length < 8) {
      setError('Password must be 8+ chars');
      return;
    }
    setError('');
    setStatus('Signed in successfully');
  };
  return (
    <div className="w-[380px] h-[440px] bg-[#0F172A] p-[24px]">
      <p id="statusText" className="text-[#CBD5E1]">{status}</p>
      <input type="email" placeholder="Work email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <input type="password" placeholder="Secret password" value={password} onChange={(e) => setPassword(e.target.value)} />
      {error && <p id="errorBanner" className="text-[#F87171]">{error}</p>}
      <button type="submit" onClick={handleLogin}>Continue</button>
    </div>
  );
}
export default App;`;
  const mergedReactLogin = mergeCodeBundleWithOverrides(baseReactBundle, { 'src/App.tsx': loginAppTsx });
  const capReact = parsePreviewHtmlFallback(mergedReactLogin.previewHtml, { width: 380, height: 440 });
  assert.ok(capReact);
  const resReact = applyCapturedTreeToDocument(storeReact, capReact, {
    mode: 'new-artboard',
    artboardName: 'ReactLogin',
    previewHtml: mergedReactLogin.previewHtml,
    scriptSource: loginAppTsx,
  });
  assert.equal(resReact.flowPattern, 'login');
  assert.equal(storeReact.ecoFlow.nodes.filter((n) => n.kind === 'text-input').length, 2);
  assert.ok(
    storeReact.ecoFlow.nodes.some((n) => n.kind === 'string-ops' && n.config.op === 'min-length' && n.config.minLength === 8),
    'React password.length < 8 rule must synthesize min-length 8',
  );
  assert.equal(auditEcoFlowGraph(storeReact.ecoFlow).unwiredCount, 0);

  // 4. QA Chat / List UI -> Code-to-Design synthesizes list-ops push + live transcript
  const storeChat = makeBaseDoc();
  const chatHtml = `<!doctype html><html><head><style>
    .chat-box { width: 380px; height: 460px; background: #0f172a; }
    .transcript { font-size: 14px; color: #e2e8f0; }
    .msg-input { width: 260px; height: 42px; background: #1e293b; color: #fff; }
    .send-btn { width: 80px; height: 42px; background: #7c3aed; color: #fff; }
  </style></head><body><div class="chat-box">
    <div id="transcript" class="transcript">Ask anything...</div>
    <input id="promptInput" class="msg-input" type="text" placeholder="Ask a question..." />
    <button id="sendBtn" class="send-btn" type="button">Send</button>
  </div></body></html>`;
  const chatScript = `
    const messages = [];
    sendBtn.addEventListener('click', () => {
      messages.push(promptInput.value);
      transcript.textContent = messages.join('\\n');
    });
  `;
  const capChat = parsePreviewHtmlFallback(chatHtml, { width: 380, height: 460 })!;
  const resChat = applyCapturedTreeToDocument(storeChat, capChat, {
    mode: 'new-artboard',
    artboardName: 'QAChat',
    previewHtml: chatHtml,
    scriptSource: chatScript,
  });
  assert.equal(resChat.flowPattern, 'chat');
  assert.ok(storeChat.ecoFlow.nodes.some((n) => n.kind === 'list-ops'));
  assert.equal(auditEcoFlowGraph(storeChat.ecoFlow).unwiredCount, 0);

  const chatInputNode = storeChat.ecoFlow.nodes.find((n) => n.kind === 'text-input')!;
  const transcriptNode = Object.values(storeChat.document.nodes).find(
    (n): n is TextNode => n.type === 'text' && n.text === 'Ask anything...',
  )!;
  let rtChat = createEcoFlowRuntimeState(storeChat.document);
  rtChat = dispatchEcoFlowTextInputEvent(storeChat.document, rtChat, chatInputNode.id, 'change', 'Hello EcoBot!', 100).state;
  rtChat = dispatchEcoFlowTextInputEvent(storeChat.document, rtChat, chatInputNode.id, 'submit', 'Hello EcoBot!', 110).state;
  assert.match((composeSceneWithEcoFlow(storeChat.document.nodes, rtChat, 110)[transcriptNode.id] as TextNode).text, /Hello EcoBot!/);
});

test('Codegen v75: suppresses static input placeholder text in HTML+React exports, rebinds inputs on multi-screen nav, centers compact button text, and honors set-text template fallback', () => {
  const store = makeBaseDoc();
  const screen1Id = createId('frame');
  const screen2Id = createId('frame');
  const emailBoxId = createId('frame');
  const emailPhId = createId('text');
  const sendBtnId = createId('frame');
  const sendLblId = createId('text');
  const statusTxtId = createId('text');

  store.add(
    {
      id: screen1Id,
      type: 'frame',
      name: 'ScreenOne',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 600 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#0f172a', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
      layoutMode: 'vertical',
      itemSpacing: 16,
      padding: [24, 24, 24, 24],
    } as FrameNode,
    store.document.rootId,
  );
  store.add(
    {
      id: screen2Id,
      type: 'frame',
      name: 'ScreenTwo',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 500, y: 0 },
      size: { width: 400, height: 600 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#0f172a', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    store.document.rootId,
  );

  store.add(
    {
      id: emailBoxId,
      type: 'frame',
      name: 'EmailBox',
      parent: screen1Id,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 320, height: 48 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#1e293b', opacity: 1 }],
      strokes: [],
      cornerRadius: 12,
      isArtboard: false,
      clipsContent: false,
      layoutMode: 'horizontal',
      padding: [8, 12, 8, 12],
      counterAxisAlignItems: 'center',
    } as FrameNode,
    screen1Id,
  );
  store.add(
    {
      id: emailPhId,
      type: 'text',
      name: 'EmailPlaceholder',
      parent: emailBoxId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 180, height: 22 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      text: 'you@company.com',
      autoSize: 'auto-height',
      fontFamily: 'Inter',
      fontSize: 14,
      fontWeight: 400,
      lineHeight: 1.4,
      letterSpacing: 0,
      textAlign: 'left',
      color: '#94a3b8',
    } as TextNode,
    emailBoxId,
  );

  store.add(
    {
      id: sendBtnId,
      type: 'frame',
      name: 'SendBtn',
      parent: screen1Id,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 84, height: 44 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#6366f1', opacity: 1 }],
      strokes: [],
      cornerRadius: 12,
      isArtboard: false,
      clipsContent: false,
      layoutMode: 'horizontal',
      primaryAxisAlignItems: 'center',
      counterAxisAlignItems: 'center',
    } as FrameNode,
    screen1Id,
  );
  store.add(
    {
      id: sendLblId,
      type: 'text',
      name: 'SendLabel',
      parent: sendBtnId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 52, height: 20 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      text: 'Send',
      autoSize: 'auto-height',
      fontFamily: 'Inter',
      fontSize: 14,
      fontWeight: 600,
      lineHeight: 1.4,
      letterSpacing: 0,
      textAlign: 'left',
      color: '#ffffff',
    } as TextNode,
    sendBtnId,
  );

  store.add(
    {
      id: statusTxtId,
      type: 'text',
      name: 'StatusText',
      parent: screen1Id,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 200, height: 22 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      text: 'Idle',
      autoSize: 'auto-height',
      fontFamily: 'Inter',
      fontSize: 14,
      fontWeight: 500,
      lineHeight: 1.4,
      letterSpacing: 0,
      textAlign: 'left',
      color: '#f8fafc',
    } as TextNode,
    screen1Id,
  );

  const inNode = store.addEcoFlowNode('text-input', 40, 40, {
    targetNodeId: emailBoxId,
    placeholder: 'you@company.com',
  });
  const clickNode = store.addEcoFlowNode('layer-event', 40, 180, {
    targetNodeId: sendBtnId,
    event: 'click',
  });
  const setNode = store.addEcoFlowNode('set-text', 280, 180, {
    targetNodeId: statusTxtId,
    text: undefined as unknown as string,
    template: 'Sent!',
  });
  store.connectEcoFlow(clickNode.id, 'trigger', setNode.id, 'run');
  void inNode;

  const reactBundle = generateCodeProject(store.document, { format: 'react-tailwind', projectName: 'FixCheck' });
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  assert.match(appTsx, /data-ef-input-placeholder="true"/);
  assert.match(appTsx, /invisible opacity-0 pointer-events-none/);
  assert.match(appTsx, /\bw-fit\b[^>]*>Send</);
  assert.match(appTsx, /efBindInputs\(\);\s*\},\s*\[activeScreen\]\)/);
  assert.match(appTsx, /typeof cfg\.template === "string"/);

  const htmlBundle = generateCodeProject(store.document, { format: 'html-css-js', projectName: 'FixCheck' });
  const html = htmlBundle.files.find((f) => f.path === 'index.html')!.content;
  const css = htmlBundle.files.find((f) => f.path === 'styles.css')!.content;
  const js = htmlBundle.files.find((f) => f.path === 'script.js')!.content;
  assert.match(html, /data-ef-input-placeholder="true"/);
  assert.match(css, /\.ec-emailplaceholder\s*\{[^}]*visibility:\s*hidden;[^}]*opacity:\s*0;/);
  assert.match(css, /\.ec-sendlabel\s*\{[^}]*width:\s*fit-content;/);
  assert.match(js, /typeof cfg\.template === "string"/);
});

test('codegen preserves linear/radial gradient fidelity, circular ellipses, cornerRadii fallback, outside strokes, SVG path gradients, and React inline gradient previews', () => {
  const store = makeBaseDoc();
  const rootId = store.document.rootId;
  const boardId = createId('frame');
  store.add(
    {
      id: boardId,
      type: 'frame',
      name: 'ToggleBoard',
      parent: rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 320, height: 180 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#000000', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    rootId,
  );

  // Horizontal left->right gradient (0deg math => 90deg CSS) + all-zero cornerRadii fallback
  store.add(
    {
      id: createId('rect'),
      type: 'rect',
      name: 'PillTrack',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 40, y: 40 },
      size: { width: 200, height: 80 },
      rotation: 0,
      opacity: 1,
      fills: [
        {
          type: 'gradient',
          opacity: 1,
          gradient: { type: 'linear', start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } },
          stops: [
            { position: 0, color: '#59C2D1', alpha: 1 },
            { position: 1, color: '#4F7CF4', alpha: 1 },
          ],
        },
      ],
      strokes: [{ color: '#1E3A8A', width: 2, align: 'outside' }],
      cornerRadius: 40,
      cornerRadii: [0, 0, 0, 0],
      effects: {
        dropShadow: { visible: true, x: 0, y: 4, blur: 12, color: '#000000', opacity: 0.4 },
      },
    } as RectNode,
    boardId,
  );

  // Vertical top->bottom gradient (90deg math => 180deg CSS)
  store.add(
    {
      id: createId('rect'),
      type: 'rect',
      name: 'VertBar',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 10, y: 10 },
      size: { width: 20, height: 100 },
      rotation: 0,
      opacity: 1,
      fills: [
        {
          type: 'gradient',
          opacity: 1,
          gradient: { type: 'linear', start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } },
          stops: [
            { position: 0, color: '#ffffff', alpha: 1 },
            { position: 1, color: '#000000', alpha: 1 },
          ],
        },
      ],
      strokes: [],
      cornerRadius: 0,
    } as RectNode,
    boardId,
  );

  // Circular knob with radial gradient
  store.add(
    {
      id: createId('ellipse'),
      type: 'ellipse',
      name: 'KnobCircle',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 168, y: 48 },
      size: { width: 64, height: 64 },
      rotation: 0,
      opacity: 1,
      fills: [
        {
          type: 'gradient',
          opacity: 1,
          gradient: { type: 'radial', center: { x: 0.5, y: 0.5 }, radius: 0.5 },
          stops: [
            { position: 0, color: '#8BF5FF', alpha: 1 },
            { position: 1, color: '#5882FA', alpha: 1 },
          ],
        },
      ],
      strokes: [],
      cornerRadius: 0,
    } as EllipseNode,
    boardId,
  );

  // Oval ellipse
  store.add(
    {
      id: createId('ellipse'),
      type: 'ellipse',
      name: 'OvalShape',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 10, y: 130 },
      size: { width: 80, height: 32 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#38BDF8', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
    } as EllipseNode,
    boardId,
  );

  // Vector path with gradient fill + dropShadow
  store.add(
    withPathMirrors({
      id: createId('path'),
      type: 'path',
      name: 'VecBadge',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 250, y: 20 },
      size: { width: 40, height: 40 },
      rotation: 0,
      opacity: 1,
      fills: [
        {
          type: 'gradient',
          opacity: 1,
          gradient: { type: 'linear', start: { x: 0, y: 0 }, end: { x: 1, y: 1 } },
          stops: [
            { position: 0, color: '#22D3EE', alpha: 1 },
            { position: 1, color: '#6366F1', alpha: 1 },
          ],
        },
      ],
      strokes: [],
      cornerRadius: 0,
      contours: [
        {
          closed: true,
          points: [
            { x: 20, y: 0 },
            { x: 40, y: 20 },
            { x: 20, y: 40 },
            { x: 0, y: 20 },
          ],
        },
      ],
      points: [],
      closed: true,
      effects: {
        dropShadow: { visible: true, x: 0, y: 2, blur: 6, color: '#22D3EE', opacity: 0.5 },
      },
    } as PathNode),
    boardId,
  );
  void (boardId as NodeId);

  const htmlBundle = generateCodeProject(store.document, {
    format: 'html-css-js',
    projectName: 'ToggleCheck',
  });
  const css = htmlBundle.files.find((f) => f.path === 'styles.css')!.content;
  const html = htmlBundle.files.find((f) => f.path === 'index.html')!.content;

  // Horizontal gradient => 90deg, Vertical => 180deg
  assert.match(css, /\.ec-pilltrack\s*\{[^}]*linear-gradient\(90deg,/);
  assert.match(css, /\.ec-vertbar\s*\{[^}]*linear-gradient\(180deg,/);
  // All-zero cornerRadii falls back to positive cornerRadius
  assert.match(css, /\.ec-pilltrack\s*\{[^}]*border-radius:\s*40px;/);
  // Outside stroke emitted as box-shadow spread ring combined with dropShadow
  assert.match(css, /\.ec-pilltrack\s*\{[^}]*box-shadow:\s*0 0 0 2px #1E3A8A,\s*0 4px 12px rgba\(0, 0, 0, 0\.4\);/);
  // Radial gradient emits explicit diagonal radius (0.5 * hypot(64,64) = 45.25px)
  assert.match(css, /\.ec-knobcircle\s*\{[^}]*radial-gradient\(circle 45\.25px at 50% 50%,/);
  // Ellipses use border-radius: 50%
  assert.match(css, /\.ec-knobcircle\s*\{[^}]*border-radius:\s*50%;/);
  assert.match(css, /\.ec-ovalshape\s*\{[^}]*border-radius:\s*50%;/);
  // Vector path uses SVG <defs><linearGradient> + filter: drop-shadow (never invalid fill or square box-shadow)
  assert.match(html, /<defs><linearGradient id="ec-vecbadge-grad" gradientUnits="userSpaceOnUse"/);
  assert.match(html, /<path [^>]*fill="url\(#ec-vecbadge-grad\)"/);
  assert.match(css, /\.ec-vecbadge\s*\{[^}]*filter:\s*drop-shadow\(0 2px 6px rgba\(34, 211, 238, 0\.5\)\);/);
  assert.doesNotMatch(css, /\.ec-vecbadge\s*\{[^}]*box-shadow:/);

  const reactBundle = generateCodeProject(store.document, {
    format: 'react-tailwind',
    projectName: 'ToggleCheck',
  });
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  assert.match(appTsx, /linear-gradient\(90deg,/);
  assert.match(appTsx, /rounded-\[40px\]/);
  assert.match(appTsx, /rounded-full/);
  assert.match(appTsx, /rounded-\[50%\]/);
  assert.match(appTsx, /<defs><linearGradient id="ec-vecbadge-grad"/);

  // Edited React preview must preserve commas inside linear-gradient(...) and rgba(...)
  const edited = mergeCodeBundleWithOverrides(reactBundle, {
    'src/App.tsx': `${appTsx}\n// edited`,
  });
  assert.match(
    edited.previewHtml,
    /background:\s*linear-gradient\(90deg,\s*rgba\(89, 194, 209, 1\) 0%,\s*rgba\(79, 124, 244, 1\) 100%\);/,
  );
});

test('ellipse nodes never lose circular border-radius in EcoMotion or EcoFlow, solid fill transitions clear gradients, and tailwindLite compiles blur/drop-shadow', () => {
  // tailwindLite layer blur & arbitrary drop-shadow utilities
  assert.equal(tailwindClassToDecl('blur-[12px]'), 'filter: blur(12px);');
  assert.equal(tailwindClassToDecl('blur-md'), 'filter: blur(12px);');
  assert.equal(
    tailwindClassToDecl('drop-shadow-[0_2px_6px_rgba(34,211,238,0.5)]'),
    'filter: drop-shadow(0 2px 6px rgba(34,211,238,0.5));',
  );

  // EcoMotion CSS keyframes: never emit border-radius: 0px on ellipse, and clear background-image on solid fill
  const store = makeBaseDoc();
  const rootId = store.document.rootId;
  const boardId = createId('frame');
  store.add(
    {
      id: boardId,
      type: 'frame',
      name: 'ToggleBoard',
      parent: rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 320, height: 180 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#000000', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    rootId,
  );
  const knobId = createId('ellipse');
  store.add(
    {
      id: knobId,
      type: 'ellipse',
      name: 'ToggleKnob',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 20, y: 10 },
      size: { width: 64, height: 64 },
      rotation: 0,
      opacity: 1,
      fills: [
        {
          type: 'gradient',
          opacity: 1,
          gradient: { type: 'radial', center: { x: 0.5, y: 0.5 }, radius: 0.5 },
          stops: [
            { position: 0, color: '#8BF2FF', alpha: 1 },
            { position: 1, color: '#6E9CFF', alpha: 1 },
          ],
        },
      ],
      strokes: [],
      cornerRadius: 0,
    } as EllipseNode,
    boardId,
  );
  const exported = exportMotionClipCssDetailed(
    store.document.nodes,
    knobId,
    {
      id: 'clip-toggle',
      name: 'Toggle',
      trigger: 'click',
      mode: 'toggle',
      durationMs: 300,
      keyframes: [],
      channelTracks: [
        {
          id: 'tr-rad',
          nodeId: knobId,
          channel: 'cornerRadius',
          keyframes: [
            { id: 'k1', timeMs: 0, value: 0, easing: 'ease-out' },
            { id: 'k2', timeMs: 300, value: 0, easing: 'ease-out' },
          ],
        },
        {
          id: 'tr-fill',
          nodeId: knobId,
          channel: 'fill',
          keyframes: [
            { id: 'f1', timeMs: 0, value: '#8BF2FF', easing: 'ease-out' },
            { id: 'f2', timeMs: 300, value: '#E845F4', easing: 'ease-out' },
          ],
        },
      ],
    },
    { stateDrivenInteractive: true },
  );
  assert.ok(exported !== null);
  assert.doesNotMatch(exported.css, /border-radius:\s*0px/);
  assert.match(exported.css, /background-image:\s*none;/);
  assert.match(exported.css, /background-color:\s*#E845F4;/);

  // EcoFlow set-style runtime guards both vanilla JS and React outputs
  store.setEcoFlowGraph({
    ...store.ecoFlow,
    nodes: [
      {
        id: 'ef-ev',
        kind: 'layer-event',
        x: 0,
        y: 0,
        config: { targetNodeId: knobId, event: 'click' },
      },
      {
        id: 'ef-style',
        kind: 'set-style',
        x: 240,
        y: 0,
        config: {
          targetNodeId: knobId,
          applyFill: true,
          fillColor: '#E845F4',
          applyCornerRadius: true,
          cornerRadius: 0,
        },
      },
    ],
    edges: [
      {
        id: 'ef-edge-1',
        fromNodeId: 'ef-ev',
        fromPort: 'trigger',
        toNodeId: 'ef-style',
        toPort: 'trigger',
      },
    ],
  });
  const efHtmlBundle = generateCodeProject(store.document, {
    format: 'html-css-js',
    projectName: 'ToggleFlow',
  });
  const scriptJs = efHtmlBundle.files.find((f) => f.path === 'script.js')!.content;
  assert.match(scriptJs, /meta\.type !== "ellipse"/);
  assert.match(scriptJs, /dest\.style\.backgroundImage = "none"/);

  const efReactBundle = generateCodeProject(store.document, {
    format: 'react-tailwind',
    projectName: 'ToggleFlow',
  });
  const appTsx = efReactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  assert.match(appTsx, /meta\.type !== "ellipse"/);
  assert.match(appTsx, /nextSt\.backgroundImage = "none"/);
});

test('PathNode pill toggle knob clips backdrop-filter, animates SVG <path> fill, and guards EcoFlow/button attrs in HTML & React', () => {
  const store = makeBaseDoc();
  const rootId = store.document.rootId;
  const boardId = createId('frame');
  store.add(
    {
      id: boardId,
      type: 'frame',
      name: 'Desktop',
      parent: rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 1440, height: 1024 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#000000', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    rootId,
  );

  // Build exact 4-point cubic circle contour (70x70) — also test fallback detection without shapeKind
  const k = 35 * 0.5522847498;
  const ellipseContour = [
    {
      closed: true,
      points: [
        { x: 0, y: 35, handleIn: { x: 0, y: 35 + k }, handleOut: { x: 0, y: 35 - k } },
        { x: 35, y: 0, handleIn: { x: 35 - k, y: 0 }, handleOut: { x: 35 + k, y: 0 } },
        { x: 70, y: 35, handleIn: { x: 70, y: 35 - k }, handleOut: { x: 70, y: 35 + k } },
        { x: 35, y: 70, handleIn: { x: 35 + k, y: 70 }, handleOut: { x: 35 - k, y: 70 } },
      ],
    },
  ];
  const knobId = createId('path');
  store.add(
    withPathMirrors({
      id: knobId,
      type: 'path',
      name: 'Ellipse',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 983.78, y: 505 },
      size: { width: 70, height: 70 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#D9D9D9', opacity: 0.3 }],
      strokes: [],
      cornerRadius: 0,
      contours: ellipseContour,
      effects: {
        dropShadow: { visible: true, x: 0, y: 4, blur: 8, color: '#000000', opacity: 0.25 },
        layerBlur: { visible: true, radius: 5 },
        backgroundBlur: { visible: true, radius: 18, brightness: 166, saturation: 134, opacity: 100 },
      },
      motion: {
        trigger: 'click',
        mode: 'toggle',
        keyframes: [],
        clips: [
          {
            id: 'clip-knob-click',
            name: 'Click motion',
            trigger: 'click',
            mode: 'toggle',
            durationMs: 300,
            keyframes: [],
            channelTracks: [
              {
                id: 'tr-x',
                nodeId: knobId,
                channel: 'x',
                keyframes: [
                  { id: 'x1', timeMs: 0, value: 984.46, easing: 'ease-out' },
                  { id: 'x2', timeMs: 130, value: 908.74, easing: 'ease-in-out' },
                  { id: 'x3', timeMs: 300, value: 866.64, easing: 'ease-out' },
                ],
              },
              {
                id: 'tr-w',
                nodeId: knobId,
                channel: 'width',
                keyframes: [
                  { id: 'w1', timeMs: 0, value: 70, easing: 'ease-out' },
                  { id: 'w2', timeMs: 130, value: 108.55, easing: 'ease-in-out' },
                  { id: 'w3', timeMs: 300, value: 70, easing: 'ease-out' },
                ],
              },
              {
                id: 'tr-fill',
                nodeId: knobId,
                channel: 'fill',
                keyframes: [
                  { id: 'f1', timeMs: 0, value: '#D9D9D9', easing: 'ease-out' },
                  { id: 'f2', timeMs: 130, value: '#272727', easing: 'ease-in-out' },
                  { id: 'f3', timeMs: 300, value: '#000000', easing: 'ease-out' },
                ],
              },
            ],
            reverseChannelTracks: [
              {
                id: 'rtr-fill',
                nodeId: knobId,
                channel: 'fill',
                keyframes: [
                  { id: 'rf1', timeMs: 0, value: '#002024', easing: 'ease-out' },
                  { id: 'rf2', timeMs: 150, value: '#D008E4', easing: 'ease-in-out' },
                  { id: 'rf3', timeMs: 300, value: '#ee05ff', easing: 'ease-out' },
                ],
              },
            ],
          },
        ],
      },
    }),
    boardId,
  );

  // Also add an arbitrary non-ellipse triangle PathNode with backgroundBlur
  const triId = createId('path');
  store.add(
    withPathMirrors({
      id: triId,
      type: 'path',
      name: 'GlassTriangle',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 100, y: 100 },
      size: { width: 80, height: 80 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 0.25 }],
      strokes: [],
      cornerRadius: 0,
      contours: [
        {
          closed: true,
          points: [
            { x: 40, y: 0 },
            { x: 80, y: 80 },
            { x: 0, y: 80 },
          ],
        },
      ],
      effects: {
        backgroundBlur: { visible: true, radius: 12, brightness: 120, saturation: 110, opacity: 100 },
      },
    }),
    boardId,
  );

  // HTML + CSS + JS
  const htmlBundle = generateCodeProject(store.document, {
    format: 'html-css-js',
    projectName: 'PillToggle',
  });
  const indexHtml = htmlBundle.files.find((f) => f.path === 'index.html')!.content;
  const stylesCss = htmlBundle.files.find((f) => f.path === 'styles.css')!.content;

  // 1) Ellipse path clips backdrop-filter with border-radius: 50% and uses preserveAspectRatio="none"
  assert.match(stylesCss, /\.ec-ellipse\s*\{[^}]*border-radius:\s*50%;/);
  assert.match(stylesCss, /\.ec-ellipse\s*\{[^}]*backdrop-filter:\s*blur\(18px\) brightness\(166%\) saturate\(134%\);/);
  assert.match(indexHtml, /<svg[^>]*id="ec-ellipse"[^>]*preserveAspectRatio="none"/);
  // 2) No invalid type="button" on <svg>
  assert.doesNotMatch(indexHtml, /<svg[^>]*type="button"/);
  assert.match(indexHtml, /<svg[^>]*id="ec-ellipse"[^>]*role="button"/);
  // 3) Arbitrary triangle path clips backdrop-filter via SVG <clipPath>
  assert.match(stylesCss, /\.ec-glasstriangle\s*\{[^}]*clip-path:\s*url\(#ec-glasstriangle-clip\);/);
  assert.match(indexHtml, /<clipPath id="ec-glasstriangle-clip"><path d="M 40 0 L 80 80 L 0 80 Z" \/><\/clipPath>/);
  // 4) EcoMotion keyframes never emit background-color/background-image on <svg>, and animate fill on > path
  const htmlMotionCss = stylesCss.slice(stylesCss.indexOf('@keyframes ecomotion-click-motion-ellipse'));
  assert.doesNotMatch(htmlMotionCss, /background-color:\s*(#D9D9D9|#272727|#000000|#002024|#D008E4|#ee05ff)/i);
  assert.doesNotMatch(htmlMotionCss, /background-image:\s*none;/);
  assert.match(stylesCss, /@keyframes ecomotion-click-motion-ellipse-path-fill[\s\S]*?fill:\s*rgba\(39,\s*39,\s*39,\s*0\.3\);/);
  assert.match(stylesCss, /@keyframes ecomotion-click-motion-ellipse-path-fill[\s\S]*?fill:\s*rgba\(0,\s*0,\s*0,\s*0\.3\);/);
  assert.match(stylesCss, /@keyframes ecomotion-click-motion-ellipse-reverse-path-fill[\s\S]*?fill:\s*rgba\(238,\s*5,\s*255,\s*0\.3\);/);
  assert.match(stylesCss, /\.ecomotion-click-motion-ellipse\[data-motion-click-motion="forward"\] > path/);
  assert.match(stylesCss, /\.ecomotion-click-motion-ellipse\[data-motion-click-motion="reverse"\] > path/);

  // React + Tailwind
  const reactBundle = generateCodeProject(store.document, {
    format: 'react-tailwind',
    projectName: 'PillToggle',
  });
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  const reactCss = reactBundle.files.find((f) => f.path === 'src/styles/animations.css')!.content;

  assert.match(appTsx, /<svg[\s\S]*?data-node-id="[^"]*"[\s\S]*?className="[^"]*rounded-\[50%\][^"]*"[\s\S]*?preserveAspectRatio="none"/);
  assert.doesNotMatch(appTsx, /<svg[\s\S]*?type="button"/);
  assert.match(appTsx, /<svg[\s\S]*?role="button" tabIndex=\{0\}/);
  assert.match(appTsx, /clipPath:\s*"url\(#ec-glasstriangle-clip\)"/);
  assert.match(appTsx, /<clipPath id="ec-glasstriangle-clip">/);
  const reactMotionCss = reactCss.slice(reactCss.indexOf('@keyframes ecomotion-click-motion-ellipse'));
  assert.doesNotMatch(reactMotionCss, /background-color:\s*(#D9D9D9|#272727|#000000|#002024|#D008E4|#ee05ff)/i);
  assert.doesNotMatch(reactMotionCss, /background-image:\s*none;/);
  assert.match(reactCss, /@keyframes ecomotion-click-motion-ellipse-reverse-path-fill[\s\S]*?fill:\s*rgba\(238,\s*5,\s*255,\s*0\.3\);/);

  // EcoFlow set-style targeting path node
  store.setEcoFlowGraph({
    ...store.ecoFlow,
    nodes: [
      { id: 'ef-ev-p', kind: 'layer-event', x: 0, y: 0, config: { targetNodeId: knobId, event: 'click' } },
      {
        id: 'ef-st-p',
        kind: 'set-style',
        x: 240,
        y: 0,
        config: { targetNodeId: knobId, applyFill: true, fillColor: '#ee05ff', applyCornerRadius: true, cornerRadius: 0 },
      },
    ],
    edges: [{ id: 'e1', fromNodeId: 'ef-ev-p', fromPort: 'trigger', toNodeId: 'ef-st-p', toPort: 'trigger' }],
  });
  const efHtml = generateCodeProject(store.document, { format: 'html-css-js', projectName: 'PillToggleFlow' });
  const scriptJs = efHtml.files.find((f) => f.path === 'script.js')!.content;
  assert.match(scriptJs, /meta\.type === "path"[\s\S]*?querySelector\("path"\)[\s\S]*?p\.style\.fill = col/);
  assert.match(scriptJs, /meta\.type !== "ellipse" && meta\.type !== "path"/);

  const efReact = generateCodeProject(store.document, { format: 'react-tailwind', projectName: 'PillToggleFlow' });
  const efAppTsx = efReact.files.find((f) => f.path === 'src/App.tsx')!.content;
  assert.match(efAppTsx, /meta\?\.type === "path"\) nextSt\.fill = col;/);
  assert.match(efAppTsx, /meta\.type !== "ellipse" && meta\.type !== "path"/);
  assert.match(efAppTsx, /efStyleOverrides\[[^\]]+\]\?\.fill/);
});

test('multi-clip & ancestor click toggles fire together, match clipId on Persian names, and preserve fill opacity', () => {
  const store = makeBaseDoc();
  const rootId = store.document.rootId;
  const boardId = createId('frame');
  const bgClipId = 'clip-bg-red-blue';
  const knobClipId = 'clip-knob-fa';
  const knobId = createId('path');
  const tintRectId = createId('rect');

  const k = 35 * 0.5522847498;
  store.add(
    {
      id: boardId,
      type: 'frame',
      name: 'Desktop',
      parent: rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#FF0000', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    motion: {
      trigger: 'click',
      mode: 'toggle',
      keyframes: [],
      clips: [
        {
          id: bgClipId,
          name: 'رنگ پس‌زمینه',
          trigger: 'click',
          mode: 'toggle',
          durationMs: 300,
          keyframes: [],
          channelTracks: [
            {
              id: 'tr-bg-fill',
              nodeId: boardId,
              channel: 'fill',
              keyframes: [
                { id: 'bf1', timeMs: 0, value: '#FF0000', easing: 'ease-out' },
                { id: 'bf2', timeMs: 300, value: '#0000FF', easing: 'ease-out' },
              ],
            },
          ],
        },
        {
          id: knobClipId,
          name: 'حرکت دکمه',
          trigger: 'click',
          mode: 'toggle',
          durationMs: 300,
          hitTargetNodeId: knobId,
          keyframes: [],
          channelTracks: [
            {
              id: 'tr-k-x',
              nodeId: knobId,
              channel: 'x',
              keyframes: [
                { id: 'kx1', timeMs: 0, value: 120, easing: 'ease-out' },
                { id: 'kx2', timeMs: 300, value: 200, easing: 'ease-out' },
              ],
            },
            {
              id: 'tr-k-fill',
              nodeId: knobId,
              channel: 'fill',
              keyframes: [
                { id: 'kf1', timeMs: 0, value: '#D9D9D9', easing: 'ease-out' },
                { id: 'kf2', timeMs: 300, value: '#000000', easing: 'ease-out' },
              ],
            },
          ],
        },
      ],
    },
    } as FrameNode,
    rootId,
  );

  store.add(
    withPathMirrors({
      id: knobId,
      type: 'path',
      name: 'Knob',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 120, y: 115 },
      size: { width: 70, height: 70 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#D9D9D9', opacity: 0.3 }],
      strokes: [],
      cornerRadius: 0,
      contours: [
        {
          closed: true,
          points: [
            { x: 0, y: 35, handleIn: { x: 0, y: 35 + k }, handleOut: { x: 0, y: 35 - k } },
            { x: 35, y: 0, handleIn: { x: 35 - k, y: 0 }, handleOut: { x: 35 + k, y: 0 } },
            { x: 70, y: 35, handleIn: { x: 70, y: 35 - k }, handleOut: { x: 70, y: 35 + k } },
            { x: 35, y: 70, handleIn: { x: 35 + k, y: 70 }, handleOut: { x: 35 - k, y: 70 } },
          ],
        },
      ],
      interactions: [
        {
          id: 'int-play-bg',
          trigger: 'click',
          action: 'play-motion',
          targetId: boardId,
          motionClipId: bgClipId,
          transition: { type: 'instant', durationMs: 0, easing: 'linear' },
        },
      ],
    }),
    boardId,
  );

  store.add(
    {
      id: tintRectId,
      type: 'rect',
      name: 'TintTrack',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 100, y: 100 },
      size: { width: 180, height: 80 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#112233', opacity: 0.4 }],
      strokes: [],
      cornerRadius: 40,
      motion: {
        trigger: 'click',
        mode: 'toggle',
        keyframes: [],
        clips: [
          {
            id: 'clip-rect-tint',
            name: 'Tint',
            trigger: 'click',
            mode: 'toggle',
            durationMs: 250,
            keyframes: [],
            channelTracks: [
              {
                id: 'tr-r-fill',
                nodeId: tintRectId,
                channel: 'fill',
                keyframes: [
                  { id: 'rf1', timeMs: 0, value: '#112233', easing: 'ease-out' },
                  { id: 'rf2', timeMs: 250, value: '#FF0000', easing: 'ease-out' },
                ],
              },
            ],
          },
        ],
      },
    } as RectNode,
    boardId,
  );

  // 1) Non-path rect fill opacity preserved in CSS keyframes
  const tintClip = store.document.nodes[tintRectId]!.motion!.clips![0]!;
  const tintCss = exportMotionClipCssDetailed(store.document.nodes, tintRectId, tintClip, {
    stateDrivenInteractive: true,
  })!;
  assert.match(tintCss.css, /background-color:\s*rgba\(255,\s*0,\s*0,\s*0\.4\);/);

  // 2) GSAP export preserves fill opacity on both path and rect
  const knobClip = store.document.nodes[boardId]!.motion!.clips![1]!;
  const gsapKnob = exportMotionToGsapTimeline(store.document.nodes, boardId, knobClip);
  assert.match(gsapKnob, /rgba\(0, 0, 0, 0\.3\)/);
  const gsapTint = exportMotionToGsapTimeline(store.document.nodes, tintRectId, tintClip);
  assert.match(gsapTint, /rgba\(255, 0, 0, 0\.4\)/);

  // 3) Persian clip names produce distinct clipKeys and play-motion resolves by clipId (bgClipId = 'clip')
  const htmlBundle = generateCodeProject(store.document, {
    format: 'html-css-js',
    projectName: 'MultiClipToggle',
  });
  const html = htmlBundle.files.find((f) => f.path === 'index.html')!.content;
  const scriptJs = htmlBundle.files.find((f) => f.path === 'script.js')!.content;
  const stylesCss = htmlBundle.files.find((f) => f.path === 'styles.css')!.content;

  // Background Red->Blue keyframes exist
  assert.match(stylesCss, /background-color:\s*#0000FF;/i);
  // Knob triggers BOTH its own clip and play-motion bg clip (deduplicated)
  assert.match(html, /data-motion-click="clip\|[^"]+\|toggle,clip-2\|[^"]+\|toggle"/);
  // Vanilla JS walks ALL ancestor [data-motion-click] elements
  assert.match(scriptJs, /while \(motionClickEl\)/);
  assert.match(scriptJs, /handledMotionSpecs/);

  // 4) React live preview preserves multi-clip onClick and walks all ancestors
  const reactBundle = generateCodeProject(store.document, {
    format: 'react-tailwind',
    projectName: 'MultiClipToggle',
  });
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  const merged = mergeCodeBundleWithOverrides(reactBundle, { 'src/App.tsx': `${appTsx}\n` });
  assert.match(merged.previewHtml, /data-react-toggle="[^"]*,[^"]*"/);
  assert.match(merged.previewHtml, /while \(el\)/);
  assert.match(merged.previewHtml, /seenToggle/);
});

test('Toggle-driven EcoFlow scene/color/text effects work synchronously in React and edited preview, and data:image URLs extract cleanly to ZIP assets', () => {
  const store = makeBaseDoc();
  const boardA = createId('frame');
  const boardB = createId('frame');
  const toggleBtn = createId('frame');
  const boxLayer = createId('rect');
  const labelLayer = createId('text');

  store.add(
    {
      id: boardA,
      type: 'frame',
      name: 'SceneA',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#111827', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    store.document.rootId,
  );
  store.add(
    {
      id: boardB,
      type: 'frame',
      name: 'SceneB',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 500, y: 0 },
      size: { width: 400, height: 300 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#0f172a', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    store.document.rootId,
  );
  store.add(
    {
      id: toggleBtn,
      type: 'frame',
      name: 'PowerToggle',
      parent: boardA,
      children: [],
      visible: true,
      locked: false,
      position: { x: 20, y: 20 },
      size: { width: 100, height: 48 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#334155', opacity: 1 }],
      strokes: [],
      cornerRadius: 24,
      isArtboard: false,
      clipsContent: false,
      motion: {
        trigger: 'click',
        mode: 'toggle',
        keyframes: [],
        clips: [
          {
            id: 'power-clip',
            name: 'PowerToggle',
            trigger: 'click',
            mode: 'toggle',
            durationMs: 250,
            keyframes: [],
            channelTracks: [
              {
                id: 'tr1',
                nodeId: toggleBtn,
                channel: 'x',
                keyframes: [
                  { id: 'k0', timeMs: 0, value: 20, easing: 'linear' },
                  { id: 'k1', timeMs: 250, value: 60, easing: 'ease-out' },
                ],
              },
            ],
          },
        ],
      },
    } as FrameNode,
    boardA,
  );
  store.add(
    {
      id: boxLayer,
      type: 'rect',
      name: 'StatusBox',
      parent: boardA,
      children: [],
      visible: true,
      locked: false,
      position: { x: 20, y: 90 },
      size: { width: 120, height: 60 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#ef4444', opacity: 1 }],
      strokes: [],
      cornerRadius: 12,
    } as RectNode,
    boardA,
  );
  store.add(
    {
      id: labelLayer,
      type: 'text',
      name: 'StatusLabel',
      parent: boardA,
      children: [],
      visible: true,
      locked: false,
      position: { x: 20, y: 170 },
      size: { width: 160, height: 32 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      text: 'OFF',
      autoSize: 'auto-width',
      fontFamily: 'Inter',
      fontSize: 18,
      fontWeight: 600,
      lineHeight: 1.2,
      letterSpacing: 0,
      textAlign: 'left',
      color: '#ffffff',
    } as TextNode,
    boardA,
  );

  store.setEcoFlowGraph({
    nodes: [
      { id: 'card1' as NodeId, kind: 'ecomotion-card', x: 0, y: 0, config: { sourceNodeId: toggleBtn, clipId: 'power-clip' } },
      { id: 'colOn' as NodeId, kind: 'set-style', x: 200, y: 0, config: { targetNodeId: boxLayer, applyFill: true, fillColor: '#22c55e' } },
      { id: 'txtOn' as NodeId, kind: 'set-text', x: 200, y: 100, config: { targetNodeId: labelLayer, text: 'ON' } },
      { id: 'txtOff' as NodeId, kind: 'set-text', x: 200, y: 200, config: { targetNodeId: labelLayer, text: 'OFF' } },
      { id: 'navB' as NodeId, kind: 'navigate', x: 400, y: 0, config: { targetArtboardId: boardB, mode: 'navigate' } },
    ],
    edges: [
      { id: 'e1' as NodeId, fromNodeId: 'card1' as NodeId, fromPort: 'onOn', toNodeId: 'colOn' as NodeId, toPort: 'run' },
      { id: 'e2' as NodeId, fromNodeId: 'card1' as NodeId, fromPort: 'onOn', toNodeId: 'txtOn' as NodeId, toPort: 'run' },
      { id: 'e3' as NodeId, fromNodeId: 'card1' as NodeId, fromPort: 'onOff', toNodeId: 'txtOff' as NodeId, toPort: 'run' },
      { id: 'e4' as NodeId, fromNodeId: 'colOn' as NodeId, fromPort: 'done', toNodeId: 'navB' as NodeId, toPort: 'run' },
    ],
    groups: [],
  });

  const reactBundle = generateCodeProject(store.document, {
    format: 'react-tailwind',
    projectName: 'SyncToggleTest',
  });
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;

  // Synchronous efRtRef update must appear BEFORE setMotionStates inside toggleMotionClip
  const toggleIdx = appTsx.indexOf('const toggleMotionClip =');
  assert.ok(toggleIdx >= 0);
  const toggleSnippet = appTsx.slice(toggleIdx, toggleIdx + 320);
  const refWriteIdx = toggleSnippet.indexOf('efRtRef.current.motionStates[clipKey] = next;');
  const setStateIdx = toggleSnippet.indexOf('setMotionStates(');
  assert.ok(refWriteIdx >= 0 && setStateIdx >= 0 && refWriteIdx < setStateIdx, 'efRtRef must update synchronously before setMotionStates');
  assert.match(appTsx, /efMatchesLayer\(hitId, cfg\.targetNodeId\)/);

  // Edited React live preview preserves multi-screen data-screen-id + EcoFlow script without double toggle
  const mergedReact = mergeCodeBundleWithOverrides(reactBundle, { 'src/App.tsx': `${appTsx}\n` });
  assert.match(mergedReact.previewHtml, new RegExp(`data-screen-id="${boardA}"`));
  assert.match(mergedReact.previewHtml, new RegExp(`data-screen-id="${boardB}"`));
  assert.match(mergedReact.previewHtml, /EF_NODES/);
  assert.match(mergedReact.previewHtml, /if \(start\.closest\("\[data-motion-click\]"\)\) return;/);
  assert.match(mergedReact.previewHtml, /__ecToggledClips/);
  assert.ok(
    mergedReact.previewHtml.indexOf('data-react-toggle') < mergedReact.previewHtml.indexOf('const EF_NODES'),
    'miniRuntime must execute before EcoFlow script so toggled clips sync via __ecToggledClips',
  );
  assert.doesNotMatch(mergedReact.previewHtml, /\{textOverrides\[/);
  assert.match(mergedReact.previewHtml, />OFF</);

  // Data URL extraction converts inline data:image/png into deduplicated ZIP assets
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const extractedReact = extractDataUrlsToZipEntries(
    [{ path: 'src/App.tsx', content: `<img src="${tinyPng}" /><img src="${tinyPng}" />` }],
    'react-tailwind',
  );
  assert.equal(extractedReact.length, 2, 'Duplicate inline images should deduplicate to one asset');
  assert.equal(extractedReact[0]!.content, '<img src="./assets/asset-1.png" /><img src="./assets/asset-1.png" />');
  assert.equal(extractedReact[1]!.path, 'public/assets/asset-1.png');
  assert.ok(extractedReact[1]!.content instanceof Uint8Array && extractedReact[1]!.content.byteLength > 0);
});

test('EcoMotion stroke/strokeWidth keyframes (inside, outside box-shadow, SVG path, GSAP) and click-motion deduplication', () => {
  const store = makeBaseDoc();
  const boardId = 'artboard_stroke' as NodeId;
  const outsideId = 'rect_outside' as NodeId;
  const btnId = 'btn_toggle' as NodeId;

  store.add(
    {
      id: boardId,
      type: 'frame',
      name: 'Desktop',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#000000', opacity: 1 }],
      strokes: [{ color: '#EF4444', width: 3, align: 'inside' }],
      cornerRadius: 20,
      isArtboard: true,
      clipsContent: true,
      motion: {
        trigger: 'click',
        mode: 'toggle',
        keyframes: [],
        clips: [
          {
            id: 'clip-stroke',
            name: 'Click Motion',
            trigger: 'click',
            mode: 'toggle',
            durationMs: 300,
            keyframes: [],
            channelTracks: [
              {
                id: 'tr-b-stroke',
                nodeId: boardId,
                channel: 'stroke',
                keyframes: [
                  { id: 'bs0', timeMs: 0, value: '#EF4444', easing: 'ease-out' },
                  { id: 'bs1', timeMs: 300, value: '#3B82F6', easing: 'ease-out' },
                ],
              },
              {
                id: 'tr-out-stroke',
                nodeId: outsideId,
                channel: 'stroke',
                keyframes: [
                  { id: 'os0', timeMs: 0, value: '#EF4444', easing: 'ease-out' },
                  { id: 'os1', timeMs: 300, value: '#22C55E', easing: 'ease-out' },
                ],
              },
              {
                id: 'tr-btn-x',
                nodeId: btnId,
                channel: 'x',
                keyframes: [
                  { id: 'bx0', timeMs: 0, value: 100, easing: 'ease-out' },
                  { id: 'bx1', timeMs: 300, value: 160, easing: 'ease-out' },
                ],
              },
              {
                id: 'tr-btn-stroke',
                nodeId: btnId,
                channel: 'stroke',
                keyframes: [
                  { id: 'ps0', timeMs: 0, value: '#EF4444', easing: 'ease-out' },
                  { id: 'ps1', timeMs: 300, value: '#3B82F6', easing: 'ease-out' },
                ],
              },
            ],
          },
        ],
      },
    } as FrameNode,
    store.document.rootId,
  );

  store.add(
    {
      id: outsideId,
      type: 'rect',
      name: 'OutsideRing',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 40, y: 40 },
      size: { width: 120, height: 60 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#111827', opacity: 1 }],
      strokes: [{ color: '#EF4444', width: 2, align: 'outside' }],
      cornerRadius: 12,
    } as RectNode,
    boardId,
  );

  const k = 25 * 0.5522847498;
  store.add(
    {
      id: btnId,
      type: 'path',
      name: 'ToggleKnob',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 100, y: 120 },
      size: { width: 50, height: 50 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#D9D9D9', opacity: 0.3 }],
      strokes: [{ color: '#EF4444', width: 2, align: 'center' }],
      cornerRadius: 0,
      closed: true,
      points: [],
      contours: [
        {
          closed: true,
          points: [
            { x: 0, y: 25, handleIn: { x: 0, y: 25 + k }, handleOut: { x: 0, y: 25 - k } },
            { x: 25, y: 0, handleIn: { x: 25 - k, y: 0 }, handleOut: { x: 25 + k, y: 0 } },
            { x: 50, y: 25, handleIn: { x: 50, y: 25 - k }, handleOut: { x: 50, y: 25 + k } },
            { x: 25, y: 50, handleIn: { x: 25 + k, y: 50 }, handleOut: { x: 25 - k, y: 50 } },
          ],
        },
      ],
      interactions: [
        {
          id: 'i-dup',
          trigger: 'click',
          action: 'play-motion',
          targetId: boardId,
          motionClipId: 'clip-stroke',
          transition: { type: 'instant', durationMs: 0, easing: 'linear' },
        },
      ],
    } as unknown as PathNode,
    boardId,
  );

  const htmlBundle = generateCodeProject(store.document, { format: 'html-css-js', projectName: 'StrokeMotion' });
  const html = htmlBundle.files.find((f) => f.path === 'index.html')!.content;
  const css = htmlBundle.files.find((f) => f.path === 'styles.css')!.content;

  // 1) Inside stroke keyframes on artboard
  assert.match(css, /@keyframes ecomotion-click-motion-desktop[\s\S]*?border-color:\s*#EF4444;/i);
  assert.match(css, /@keyframes ecomotion-click-motion-desktop[\s\S]*?border-color:\s*#3B82F6;/i);
  // 2) Outside stroke keyframes use box-shadow ring
  assert.match(css, /@keyframes ecomotion-click-motion-outsidering[\s\S]*?box-shadow:\s*0 0 0 2px #22C55E;/i);
  // 3) SVG path stroke keyframes animate > path
  assert.match(css, /@keyframes ecomotion-click-motion-toggleknob-path-fill[\s\S]*?stroke:\s*#3B82F6;/i);
  // 4) Duplicate motion clip trigger deduplicated on the button
  assert.match(html, /data-motion-click="click-motion\|artboard_stroke\|toggle"/);
  assert.doesNotMatch(html, /click-motion\|artboard_stroke\|toggle,click-motion\|artboard_stroke\|toggle/);

  // 5) React uses claimMotionEvent to prevent bubbled double-toggle and imports useRef
  const reactBundle = generateCodeProject(store.document, { format: 'react-tailwind', projectName: 'StrokeMotion' });
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  assert.match(appTsx, /import \{[^}]*useRef[^}]*\} from 'react';/);
  assert.match(appTsx, /claimMotionEvent\(e, "click-motion"\)/);

  // 6) GSAP export includes borderColor and path stroke
  const clip = store.document.nodes[boardId]!.motion!.clips![0]!;
  const gsapCode = exportMotionToGsapTimeline(store.document.nodes, boardId, clip);
  assert.match(gsapCode, /"borderColor":"#3B82F6"/i);
  assert.match(gsapCode, /"boxShadow":"0 0 0 2px #22C55E"/i);
  assert.match(gsapCode, /"stroke":"#3B82F6"/i);
});

test('Design-to-Code Fidelity Overhaul: fonts, text-shadow/stroke/paragraphSpacing/cap-trim, open SVG paths, lines, center strokes, negative itemSpacing, glass opacity, overflow clip, groups, and fixed containment', () => {
  const store = makeBaseDoc();
  const rootId = store.document.rootId;
  const boardId = 'artboard_fidelity' as NodeId;
  const stackId = 'node_avatar_stack' as NodeId;
  const absBadgeId = 'node_stack_badge' as NodeId;
  const av1Id = 'node_av1' as NodeId;
  const av2Id = 'node_av2' as NodeId;
  const textHeroId = 'node_text_hero' as NodeId;
  const textMultiId = 'node_text_multi' as NodeId;
  const textRgbaId = 'node_text_rgba' as NodeId;
  const openPathId = 'node_open_path' as NodeId;
  const lineProjId = 'node_line_proj' as NodeId;
  const lineHairId = 'node_line_hair' as NodeId;
  const lineNoneId = 'node_line_none' as NodeId;
  const centerCardId = 'node_center_card' as NodeId;
  const glassCardId = 'node_glass_card' as NodeId;
  const glassZeroId = 'node_glass_zero' as NodeId;
  const groupId = 'node_group_wrap' as NodeId;
  const fixedBarId = 'node_fixed_bar' as NodeId;
  const faBtnId = 'node_fa_btn' as NodeId;
  const faBtnTextId = 'node_fa_btn_text' as NodeId;
  const varId = store.createVariable({
    name: 'Text Accent',
    type: 'color',
    value: '#38BDF8',
  }).id;

  store.add(
    {
      id: boardId,
      type: 'frame',
      name: 'FidelityBoard',
      parent: rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 420, height: 900 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#0B1120', opacity: 1 }],
      strokes: [],
      cornerRadius: 24,
      isArtboard: true,
      clipsContent: true,
      layoutMode: 'none',
    } as FrameNode,
    rootId,
  );

  // 1) Overlapping horizontal avatar stack (negative itemSpacing) + absolute badge inside
  store.add(
    {
      id: stackId,
      type: 'frame',
      name: 'AvatarStack',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 24, y: 24 },
      size: { width: 120, height: 40 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      layoutMode: 'horizontal',
      itemSpacing: -10,
      padding: [0, 0, 0, 0],
      isArtboard: false,
      clipsContent: false,
    } as FrameNode,
    boardId,
  );
  store.add(
    {
      id: av1Id,
      type: 'ellipse',
      name: 'Avatar1',
      parent: stackId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 40, height: 40 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#6366F1', opacity: 1 }],
      strokes: [{ color: '#0B1120', width: 4, align: 'center' }],
      cornerRadius: 0,
    } as EllipseNode,
    stackId,
  );
  store.add(
    {
      id: av2Id,
      type: 'ellipse',
      name: 'Avatar2',
      parent: stackId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 30, y: 0 },
      size: { width: 40, height: 40 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#EC4899', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
    } as EllipseNode,
    stackId,
  );
  store.add(
    {
      id: absBadgeId,
      type: 'rect',
      name: 'StackBadge',
      parent: stackId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 100, y: 0 },
      size: { width: 12, height: 12 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#22C55E', opacity: 1 }],
      strokes: [],
      cornerRadius: 6,
      layoutPositioning: 'absolute',
    } as RectNode,
    stackId,
  );

  // 2) Hero text with Google Font stack, italic, dropShadow (must be text-shadow), stroke, verticalTrim: 'cap'
  store.add(
    {
      id: textHeroId,
      type: 'text',
      name: 'HeroHeading',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 24, y: 80 },
      size: { width: 320, height: 60 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [{ color: '#0F172A', width: 2, align: 'center' }],
      cornerRadius: 0,
      text: 'EcoCore Studio',
      autoSize: 'auto-width',
      fontFamily: 'Vazirmatn, system-ui, sans-serif',
      fontSize: 36,
      fontWeight: 700,
      fontStyle: 'italic',
      lineHeight: 1.2,
      letterSpacing: -0.5,
      textAlign: 'left',
      verticalTrim: 'cap',
      color: '#FFFFFF',
      effects: {
        dropShadow: { visible: true, color: '#000000', opacity: 0.45, x: 0, y: 4, blur: 10 },
      },
    } as TextNode,
    boardId,
  );

  // 3) Multi-paragraph text with paragraphSpacing + Inter font
  store.add(
    {
      id: textMultiId,
      type: 'text',
      name: 'MultiPara',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 24, y: 150 },
      size: { width: 320, height: 100 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      text: 'First paragraph\n\nSecond paragraph',
      autoSize: 'auto-height',
      fontFamily: 'Inter',
      fontSize: 16,
      fontWeight: 500,
      lineHeight: 1.5,
      letterSpacing: 0,
      paragraphSpacing: 14,
      textAlign: 'left',
      color: '#E2E8F0',
    } as TextNode,
    boardId,
  );

  // 4) Text with rgba() color (must not break Tailwind className with spaces) & var() stroke/text binding
  store.add(
    {
      id: textRgbaId,
      type: 'text',
      name: 'RgbaText',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 24, y: 260 },
      size: { width: 220, height: 24 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      text: 'Subtle copy',
      autoSize: 'auto-width',
      fontFamily: 'Inter',
      fontSize: 14,
      fontWeight: 400,
      lineHeight: 1.4,
      letterSpacing: 0,
      textAlign: 'left',
      color: 'rgba(255, 255, 255, 0.72)',
    } as TextNode,
    boardId,
  );

  // 5) Open path with stale fill (must render fill="none", overflow="visible", round caps/joins)
  store.add(
    {
      id: openPathId,
      type: 'path',
      name: 'OpenCurve',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 24, y: 300 },
      size: { width: 80, height: 40 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#EF4444', opacity: 1 }],
      strokes: [{ color: '#38BDF8', width: 3, align: 'center' }],
      cornerRadius: 0,
      closed: false,
      points: [],
      contours: [
        {
          closed: false,
          points: [
            { x: 0, y: 30 },
            { x: 40, y: 10 },
            { x: 80, y: 30 },
          ],
        },
      ],
    } as unknown as PathNode,
    boardId,
  );

  // 6) Lines: projecting cap in taller bounding box, hairline 0.5px, and strokeless invisible line
  store.add(
    {
      id: lineProjId,
      type: 'line',
      name: 'ProjLine',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 24, y: 360 },
      size: { width: 100, height: 12 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [{ color: '#F59E0B', width: 4, align: 'center' }],
      cornerRadius: 0,
      capStyle: 'projecting',
    } as LineNode,
    boardId,
  );
  store.add(
    {
      id: lineHairId,
      type: 'line',
      name: 'HairLine',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 24, y: 390 },
      size: { width: 100, height: 1 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [{ color: 'rgba(148, 163, 184, 0.5)', width: 0.5, align: 'center' }],
      cornerRadius: 0,
    } as LineNode,
    boardId,
  );
  store.add(
    {
      id: lineNoneId,
      type: 'line',
      name: 'GhostLine',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 24, y: 410 },
      size: { width: 100, height: 2 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
    } as LineNode,
    boardId,
  );

  // 7) Center-stroked card with drop shadow + glass cards (partial opacity vs 0%)
  store.add(
    {
      id: centerCardId,
      type: 'rect',
      name: 'CenterCard',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 24, y: 430 },
      size: { width: 140, height: 60 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#1E293B', opacity: 1 }],
      strokes: [{ color: '#38BDF8', width: 4, align: 'center' }],
      cornerRadius: 12,
      effects: {
        dropShadow: { visible: true, color: '#000000', opacity: 0.3, x: 0, y: 6, blur: 16 },
      },
      variableBindings: { 'stroke.color': varId },
    } as RectNode,
    boardId,
  );
  store.add(
    {
      id: glassCardId,
      type: 'frame',
      name: 'GlassPane',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 180, y: 430 },
      size: { width: 140, height: 60 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 0.12 }],
      strokes: [],
      cornerRadius: 16,
      effects: {
        backgroundBlur: { visible: true, radius: 12, brightness: 110, saturation: 120, opacity: 45 },
      },
      isArtboard: false,
      clipsContent: false,
    } as FrameNode,
    boardId,
  );
  store.add(
    {
      id: glassZeroId,
      type: 'frame',
      name: 'GlassZero',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 180, y: 510 },
      size: { width: 140, height: 40 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 0.1 }],
      strokes: [],
      cornerRadius: 10,
      effects: {
        backgroundBlur: { visible: true, radius: 12, opacity: 0 },
      },
      isArtboard: false,
      clipsContent: false,
    } as FrameNode,
    boardId,
  );

  // 8) Group with accidental fill/stroke/shadow (canvas ignores all of those on groups)
  store.add(
    {
      id: groupId,
      type: 'group',
      name: 'EmptyGroup',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 24, y: 510 },
      size: { width: 100, height: 40 },
      rotation: 0,
      opacity: 0.8,
      fills: [{ type: 'solid', color: '#FF0000', opacity: 1 }],
      strokes: [{ color: '#00FF00', width: 2, align: 'inside' }],
      cornerRadius: 0,
      effects: {
        dropShadow: { visible: true, color: '#000000', opacity: 0.5, x: 0, y: 4, blur: 8 },
      },
    } as GroupNode,
    boardId,
  );

  // 9) Persian button label compact sizing & fixed bottom bar
  store.add(
    {
      id: faBtnId,
      type: 'frame',
      name: 'دکمه تایید',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 24, y: 580 },
      size: { width: 140, height: 44 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#2563EB', opacity: 1 }],
      strokes: [],
      cornerRadius: 12,
      layoutMode: 'horizontal',
      primaryAxisAlignItems: 'center',
      counterAxisAlignItems: 'center',
      isArtboard: false,
      clipsContent: false,
    } as FrameNode,
    boardId,
  );
  store.add(
    {
      id: faBtnTextId,
      type: 'text',
      name: 'Label',
      parent: faBtnId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 120, height: 24 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      text: 'تایید و ادامه',
      autoSize: 'fixed',
      fontFamily: 'Vazirmatn',
      fontSize: 14,
      fontWeight: 600,
      lineHeight: 1.4,
      letterSpacing: 0,
      textAlign: 'center',
      color: '#FFFFFF',
    } as TextNode,
    faBtnId,
  );
  store.add(
    {
      id: fixedBarId,
      type: 'frame',
      name: 'BottomBar',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 830 },
      size: { width: 420, height: 70 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#0F172A', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      scrollBehavior: 'fixed',
      isArtboard: false,
      clipsContent: false,
    } as FrameNode,
    boardId,
  );

  const htmlBundle = generateCodeProject(store.document, { format: 'html-css-js', projectName: 'Fidelity' });
  const html = htmlBundle.files.find((f) => f.path === 'index.html')!.content;
  const css = htmlBundle.files.find((f) => f.path === 'styles.css')!.content;

  // Google Fonts loaded for both Inter and Vazirmatn (with italic weight for Vazirmatn)
  assert.match(html, /fonts\.googleapis\.com\/css2\?.*Inter:wght@400;500/);
  assert.match(html, /fonts\.googleapis\.com\/css2\?.*Vazirmatn:ital,wght@/);
  assert.match(htmlBundle.previewHtml, /fonts\.googleapis\.com\/css2\?/);

  // img/svg display: block reset
  assert.match(css, /img,\s*svg\s*\{\s*display:\s*block;\s*\}/);

  // Root artboard clipsContent uses overflow: clip + contain: layout for fixed descendant
  assert.match(css, /\.ec-fidelityboard\s*\{[^}]*overflow:\s*clip;/);
  assert.match(css, /\.ec-fidelityboard\s*\{[^}]*contain:\s*layout;/);

  // Negative itemSpacing emits valid negative margin selector (never gap: -10px) and excludes abs badge
  assert.doesNotMatch(css, /gap:\s*-10px/);
  assert.match(css, /\.ec-avatarstack\s*>\s*:not\(\[data-ec-abs="true"\]\):not\(:first-child\)\s*\{\s*margin-left:\s*-10px;\s*\}/);
  assert.match(html, /id="ec-stackbadge"[^>]*data-ec-abs="true"/);

  // Hero text: clean font-family stack (not double-quoted list), text-shadow (not box-shadow), text stroke, cap trim
  assert.match(css, /\.ec-heroheading\s*\{[^}]*font-family:\s*'Vazirmatn',\s*system-ui,\s*-apple-system,\s*sans-serif;/);
  assert.match(css, /\.ec-heroheading\s*\{[^}]*text-shadow:\s*0 4px 10px rgba\(0, 0, 0, 0\.45\);/);
  assert.doesNotMatch(css, /\.ec-heroheading\s*\{[^}]*box-shadow:/);
  assert.match(css, /\.ec-heroheading\s*\{[^}]*-webkit-text-stroke:\s*2px #0F172A;/);
  assert.match(css, /\.ec-heroheading\s*\{[^}]*paint-order:\s*stroke fill;/);
  assert.match(css, /\.ec-heroheading\s*\{[^}]*text-box:\s*trim-both cap alphabetic;/);

  // Multi-paragraph text uses flex column + gap + separate spans
  assert.match(css, /\.ec-multipara\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*14px;/);
  assert.match(html, /<span>First paragraph<\/span><span>&nbsp;<\/span><span>Second paragraph<\/span>/);

  // Open path: fill="none", overflow="visible", round caps/joins
  assert.match(html, /id="ec-opencurve"[^>]*overflow="visible"/);
  assert.match(html, /<path d="M 0 30 L 40 10 L 80 30" fill="none" stroke="#38BDF8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" \/>/);

  // Lines: projecting cap extends ±strokeW/2, vertically centered in box, hairline 0.5px preserved, strokeless transparent
  assert.match(css, /\.ec-projline\s*\{[^}]*top:\s*364px;[^}]*height:\s*4px;[^}]*box-sizing:\s*content-box;[^}]*padding-left:\s*2px;[^}]*padding-right:\s*2px;[^}]*margin-left:\s*-2px;/);
  assert.match(css, /\.ec-hairline\s*\{[^}]*height:\s*0\.5px;/);
  assert.match(css, /\.ec-ghostline\s*\{[^}]*background-color:\s*transparent;/);

  // Center stroke splits half inside (border) + half outside (box-shadow) and composes with dropShadow
  assert.match(css, /\.ec-centercard\s*\{[^}]*border:\s*2px solid var\(--text-accent\);/);
  assert.match(css, /\.ec-centercard\s*\{[^}]*box-shadow:\s*0 0 0 2px var\(--text-accent\),\s*0 6px 16px rgba\(0, 0, 0, 0\.3\);/);

  // Background blur partial opacity uses ::before pseudo-element; 0% omits backdrop-filter
  assert.match(css, /\.ec-glasspane\s*\{[^}]*isolation:\s*isolate;/);
  assert.match(css, /\.ec-glasspane::before\s*\{[^}]*backdrop-filter:\s*blur\(12px\) brightness\(110%\) saturate\(120%\);[^}]*opacity:\s*0\.45;/);
  assert.doesNotMatch(css, /\.ec-glasszero\s*\{[^}]*backdrop-filter:/);

  // Group omits fill/stroke/box-shadow
  assert.doesNotMatch(css, /\.ec-emptygroup\s*\{[^}]*background-color:/);
  assert.doesNotMatch(css, /\.ec-emptygroup\s*\{[^}]*border:/);
  assert.doesNotMatch(css, /\.ec-emptygroup\s*\{[^}]*box-shadow:/);

  // Persian button label compacts to fit-content
  assert.match(css, /\.ec-label\s*\{[^}]*width:\s*fit-content;/);

  // React + Tailwind parity checks
  const reactBundle = generateCodeProject(store.document, { format: 'react-tailwind', projectName: 'Fidelity' });
  const reactHtml = reactBundle.files.find((f) => f.path === 'index.html')!.content;
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;

  assert.match(reactHtml, /fonts\.googleapis\.com\/css2\?/);
  assert.match(appTsx, /overflow-clip/);
  assert.match(appTsx, /-space-x-\[10px\]/);
  assert.doesNotMatch(appTsx, /gap-\[-10px\]/);
  assert.match(appTsx, /text-\[rgba\(255,255,255,0\.72\)\]/);
  assert.match(appTsx, /overflow="visible"/);
  assert.match(appTsx, /strokeLinecap="round" strokeLinejoin="round"/);
  assert.match(appTsx, /textShadow:\s*"0 4px 10px rgba\(0, 0, 0, 0\.45\)"/);
  assert.match(appTsx, /WebkitTextStroke:\s*"2px #0F172A"/);
  assert.match(appTsx, /textBox:\s*"trim-both cap alphabetic"/);
  assert.match(appTsx, /contain:\s*"layout"/);
  // Line must not have duplicate h-[...] utilities
  const projLineJsx = appTsx.split('\n').find((l) => l.includes(`data-node-id="${lineProjId}"`)) ?? '';
  assert.equal((projLineJsx.match(/\bh-\[[^\]]+\]/g) ?? []).length, 1);
  // tailwindLite compiles overflow-clip and negative -space-x-[10px]
  assert.equal(tailwindClassToDecl('overflow-clip'), 'overflow: clip;');
  const compiledSpace = compileTailwindCssForHtml('<div class="flex -space-x-[10px] overflow-clip"><span>a</span><span>b</span></div>');
  assert.match(compiledSpace, /margin-left:\s*-10px;/);
  assert.match(compiledSpace, /overflow:\s*clip;/);
});

test('Complex Stress-Test Fixes: wrap negative spacing keeps wrapped rows aligned, glass SVG preserves stroke, React splits partial backgroundBlur opacity, image placeholder centers text, and set-text preserves paragraph spans', () => {
  const store = makeBaseDoc();
  const boardId = 'sb_board';
  store.add(
    {
      id: boardId,
      type: 'frame',
      name: 'Stress Board',
      parent: store.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#0F172A', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      isArtboard: true,
      clipsContent: false,
    } as FrameNode,
    store.document.rootId,
  );

  // 1. flex-wrap with negative itemSpacing (-8) + padding (16)
  store.add(
    {
      id: 'sb_wrap',
      type: 'frame',
      name: 'WrapTags',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 20, y: 20 },
      size: { width: 220, height: 120 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 0,
      layoutMode: 'wrap',
      itemSpacing: -8,
      counterAxisSpacing: 12,
      padding: [16, 16, 16, 16],
      isArtboard: false,
      clipsContent: false,
    } as FrameNode,
    boardId,
  );
  store.add(
    {
      id: 'sb_wrap_abs',
      type: 'rect',
      name: 'WrapAbsBadge',
      parent: 'sb_wrap',
      children: [],
      visible: true,
      locked: false,
      position: { x: 4, y: 4 },
      size: { width: 10, height: 10 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#22C55E', opacity: 1 }],
      strokes: [],
      cornerRadius: 5,
      layoutPositioning: 'absolute',
    } as unknown as RectNode,
    'sb_wrap',
  );

  // 2. Arbitrary PathNode with backgroundBlur + stroke
  store.add(
    {
      id: 'sb_hex',
      type: 'path',
      name: 'HexGlass',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 300, y: 20 },
      size: { width: 120, height: 100 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#FFFFFF', opacity: 0.14 }],
      strokes: [{ color: '#A78BFA', width: 4, align: 'center' }],
      cornerRadius: 0,
      contours: [
        {
          closed: true,
          points: [
            { x: 60, y: 0 },
            { x: 120, y: 30 },
            { x: 120, y: 70 },
            { x: 60, y: 100 },
            { x: 0, y: 70 },
            { x: 0, y: 30 },
          ],
        },
      ],
      effects: {
        backgroundBlur: { visible: true, radius: 14, opacity: 70, brightness: 110, saturation: 130 },
      },
    } as unknown as PathNode,
    boardId,
  );

  // 3. Frame with partial backgroundBlur opacity
  store.add(
    {
      id: 'sb_glass',
      type: 'frame',
      name: 'GlassBox',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 460, y: 20 },
      size: { width: 160, height: 100 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#1E293B', opacity: 0.6 }],
      strokes: [],
      cornerRadius: 16,
      effects: {
        backgroundBlur: { visible: true, radius: 16, opacity: 65 },
      },
      isArtboard: false,
      clipsContent: false,
    } as FrameNode,
    boardId,
  );

  // 4. Missing ImageNode placeholder
  store.add(
    {
      id: 'sb_img',
      type: 'image',
      name: 'Avatar Missing',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 20, y: 180 },
      size: { width: 64, height: 64 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [],
      cornerRadius: 32,
      fit: 'cover',
    } as unknown as ImageNode,
    boardId,
  );

  // 5. Absolute LineNode taller than strokeWidth
  store.add(
    {
      id: 'sb_line',
      type: 'line',
      name: 'HairLine',
      parent: boardId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 120, y: 200 },
      size: { width: 200, height: 10 },
      rotation: 0,
      opacity: 1,
      fills: [],
      strokes: [{ color: '#38BDF8', width: 2, align: 'center' }],
      cornerRadius: 0,
      capStyle: 'butt',
    } as LineNode,
    boardId,
  );

  const htmlBundle = generateCodeProject(store.document, { format: 'html-css-js', projectName: 'Stress' });
  const html = htmlBundle.files.find((f) => f.path === 'index.html')!.content;
  const css = htmlBundle.files.find((f) => f.path === 'styles.css')!.content;
  const js = htmlBundle.files.find((f) => f.path === 'script.js')!.content;

  // Wrap negative spacing: leading padding increased (16 + 8 = 24px) & margin-left applies to all non-abs children
  assert.match(css, /\.ec-wraptags\s*\{[^}]*padding:\s*16px 16px 16px 24px;/);
  assert.match(css, /\.ec-wraptags\s*>\s*:not\(\[data-ec-abs="true"\]\)\s*\{\s*margin-left:\s*-8px;\s*\}/);
  assert.doesNotMatch(css, /\.ec-wraptags\s*>\s*:not\(\[data-ec-abs="true"\]\):not\(:first-child\)/);

  // HexGlass: blur clipped inside backdrop div, SVG itself stays unclipped so stroke isn't sliced in half
  assert.doesNotMatch(css, /\.ec-hexglass\s*\{[^}]*clip-path:/);
  assert.match(css, /\.ec-hexglass\s*\{[^}]*isolation:\s*isolate;/);
  assert.match(html, /id="ec-hexglass"[^>]*>[\s\S]*?<div aria-hidden="true"[^>]*backdrop-filter:blur\(14px\)[^>]*opacity:0\.7;clip-path:url\(#ec-hexglass-clip\)[^>]*><\/div>[\s\S]*?<svg[^>]*overflow="visible"/);

  // Missing image placeholder centers and clips text
  assert.match(html, /id="ec-avatar-missing"[^>]*text-align:center;padding:4px;overflow:hidden;/);

  // set-text runtime preserves paragraph <span> children when dest.children.length > 0
  assert.match(js, /dest\.children\.length > 0/);
  assert.match(js, /dest\.replaceChildren\(/);

  // React + Tailwind parity
  const reactBundle = generateCodeProject(store.document, { format: 'react-tailwind', projectName: 'Stress' });
  const appTsx = reactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;

  assert.match(appTsx, /pl-\[24px\]/);
  assert.match(appTsx, /\[&>\*:not\(\[data-ec-abs='true'\]\)\]:-ml-\[8px\]/);
  assert.doesNotMatch(appTsx, /data-node-id="sb_wrap"[^>]*-space-x-/);
  assert.match(appTsx, /data-node-id="sb_wrap_abs" data-ec-abs="true"/);

  // React HexGlass wraps clipped blur backdrop div + unclipped svg
  assert.match(appTsx, /<div data-node-id="sb_hex"[^>]*isolate[^>]*>[\s\S]*?<div aria-hidden="true"[^>]*backdropFilter: "blur\(14px\)[\s\S]*?opacity: 0\.7, clipPath: "url\(#ec-hexglass-clip\)"[^>]*\/>[\s\S]*?<svg className="relative w-full h-full"/);

  // React GlassBox uses isolated child blur overlay instead of leaking backdropFilter at 100%
  const glassLine = appTsx.split('\n').find((l) => l.includes('data-node-id="sb_glass"')) ?? '';
  assert.match(glassLine, /\bisolate\b/);
  assert.doesNotMatch(glassLine, /backdropFilter:/);
  assert.match(appTsx, /opacity: 0\.65/);

  // React missing image placeholder has centered/wrapped classes
  assert.match(appTsx, /data-node-id="sb_img"[^>]*text-center p-1 overflow-hidden break-words leading-tight/);

  // React LineNode has NO duplicate top-[...] class alongside centered style.top
  const hairLine = appTsx.split('\n').find((l) => l.includes('data-node-id="sb_line"')) ?? '';
  assert.doesNotMatch(hairLine, /\btop-\[/);
  assert.match(hairLine, /top:\s*"204px"/);

  // 6. Scrollable root artboard with direct fixed child uses non-scrolling contain:layout shell
  const scrollStore = makeBaseDoc();
  scrollStore.add(
    {
      id: 'sm_board',
      type: 'frame',
      name: 'Mobile Scroll',
      parent: scrollStore.document.rootId,
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 390, height: 844 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#09090B', opacity: 1 }],
      strokes: [],
      cornerRadius: 24,
      layoutMode: 'vertical',
      overflowScroll: 'vertical',
      isArtboard: true,
      clipsContent: true,
    } as FrameNode,
    scrollStore.document.rootId,
  );
  scrollStore.add(
    {
      id: 'sm_bnav',
      type: 'frame',
      name: 'Bottom Bar',
      parent: 'sm_board',
      children: [],
      visible: true,
      locked: false,
      position: { x: 0, y: 772 },
      size: { width: 390, height: 72 },
      rotation: 0,
      opacity: 1,
      fills: [{ type: 'solid', color: '#18181B', opacity: 1 }],
      strokes: [],
      cornerRadius: 0,
      scrollBehavior: 'fixed',
      isArtboard: false,
      clipsContent: false,
    } as FrameNode,
    'sm_board',
  );
  const smHtmlBundle = generateCodeProject(scrollStore.document, { format: 'html-css-js', projectName: 'Mob' });
  const smHtml = smHtmlBundle.files.find((f) => f.path === 'index.html')!.content;
  const smCss = smHtmlBundle.files.find((f) => f.path === 'styles.css')!.content;
  assert.match(smCss, /\.ec-mobile-scroll-shell\s*\{[^}]*contain:\s*layout;[^}]*height:\s*844px;/);
  assert.match(smHtml, /<div class="ec-mobile-scroll-shell">\s*<div id="ec-mobile-scroll"[^>]*><\/div>\s*<div id="ec-bottom-bar"/);

  const smReactBundle = generateCodeProject(scrollStore.document, { format: 'react-tailwind', projectName: 'Mob' });
  const smTsx = smReactBundle.files.find((f) => f.path === 'src/App.tsx')!.content;
  assert.match(smTsx, /contain: "layout"/);
  assert.match(smTsx, /<div data-node-id="sm_board"[\s\S]*?\/>\s*<div data-node-id="sm_bnav"/);
  assert.doesNotMatch(smTsx, /style=\{\{\s*\}\}/);
});





