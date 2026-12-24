import {
  createEllipse,
  createFrame,
  createGroup,
  createRect,
  createText,
  DocumentStore,
  type NodeId,
} from '../engine';
import { createAutoLayoutTextMeasure } from '../ui/textMeasure';

export interface DemoScene {
  store: DocumentStore;
  /** Nodes worth framing on first load. */
  artboards: NodeId[];
}

const NAV = '#0F1729';
const MUTED = '#64708A';
const BRAND = '#3B6EF5';
const SURFACE = '#F5F7FB';

function solid(color: string) {
  return [{ type: 'solid' as const, color, opacity: 1 }];
}

/**
 * A small but representative document: two artboards, nested frames, text,
 * rounded shapes, a rotated group and varied opacity — enough to exercise every
 * branch of the draw list on screen.
 */
export function createDemoStore(): DemoScene {
  const store = new DocumentStore({
    freezeSnapshots: import.meta.env.DEV,
    textMeasure: createAutoLayoutTextMeasure(),
  });

  // Artboards never clip: content dragged past the edge paints as a dim ghost
  // (visible and grabbable, never lost) instead of vanishing. Nested frames
  // keep clipping — overflow hidden is a feature there, not a trap.
  const desktop = createFrame({
    id: 'artboard-desktop',
    name: 'Landing / Desktop',
    position: { x: 0, y: 0 },
    size: { width: 1280, height: 832 },
    fills: solid('#FFFFFF'),
    isArtboard: true,
    clipsContent: false,
  });

  const mobile = createFrame({
    id: 'artboard-mobile',
    name: 'Landing / Mobile',
    position: { x: 1420, y: 0 },
    size: { width: 390, height: 780 },
    fills: solid('#FFFFFF'),
    isArtboard: true,
    clipsContent: false,
  });

  store.transact('Build demo scene', () => {
    store.add(desktop, store.rootId);
    store.add(mobile, store.rootId);

    // ---------------------------------------------------------------- desktop

    store.add(
      createRect({
        id: 'nav-bg',
        name: 'Nav background',
        position: { x: 0, y: 0 },
        size: { width: 1280, height: 72 },
        fills: solid('#FFFFFF'),
      }),
      desktop.id,
    );
    store.add(
      createRect({
        id: 'nav-rule',
        name: 'Nav divider',
        position: { x: 0, y: 72 },
        size: { width: 1280, height: 1 },
        fills: solid('#E6EAF2'),
      }),
      desktop.id,
    );
    store.add(
      createRect({
        id: 'logo-mark',
        name: 'Logo mark',
        position: { x: 48, y: 20 },
        size: { width: 32, height: 32 },
        cornerRadius: 10,
        fills: solid(BRAND),
      }),
      desktop.id,
    );
    store.add(
      createText({
        id: 'logo-word',
        name: 'Wordmark',
        position: { x: 92, y: 27 },
        size: { width: 120, height: 22 },
        text: 'Studio',
        fontSize: 18,
        fontWeight: 700,
        color: NAV,
      }),
      desktop.id,
    );
    store.add(
      createText({
        id: 'nav-links',
        name: 'Nav links',
        position: { x: 880, y: 28 },
        size: { width: 320, height: 20 },
        text: 'Product      Docs      Pricing',
        fontSize: 14,
        color: MUTED,
      }),
      desktop.id,
    );

    store.add(
      createText({
        id: 'eyebrow',
        name: 'Eyebrow',
        position: { x: 48, y: 176 },
        size: { width: 400, height: 20 },
        text: 'DESIGN TOOLING',
        fontSize: 13,
        fontWeight: 700,
        color: BRAND,
      }),
      desktop.id,
    );
    store.add(
      createText({
        id: 'headline',
        name: 'Headline',
        position: { x: 44, y: 204 },
        size: { width: 760, height: 76 },
        text: 'Design. Then ship.',
        fontSize: 68,
        fontWeight: 800,
        lineHeight: 1.1,
        color: NAV,
      }),
      desktop.id,
    );
    store.add(
      createText({
        id: 'subhead',
        name: 'Subhead',
        position: { x: 48, y: 296 },
        size: { width: 560, height: 56 },
        text: 'A design tool for building websites and apps,\nwith design-to-code as the end goal.',
        fontSize: 18,
        lineHeight: 1.5,
        color: MUTED,
      }),
      desktop.id,
    );

    store.add(
      createRect({
        id: 'cta-primary',
        name: 'Primary button',
        position: { x: 48, y: 388 },
        size: { width: 196, height: 54 },
        cornerRadius: 14,
        fills: solid(BRAND),
      }),
      desktop.id,
    );
    store.add(
      createText({
        id: 'cta-primary-label',
        name: 'Primary label',
        position: { x: 48, y: 405 },
        size: { width: 196, height: 22 },
        text: 'Start designing',
        fontSize: 15,
        fontWeight: 600,
        textAlign: 'center',
        color: '#FFFFFF',
      }),
      desktop.id,
    );
    store.add(
      createRect({
        id: 'cta-secondary',
        name: 'Secondary button',
        position: { x: 260, y: 388 },
        size: { width: 160, height: 54 },
        cornerRadius: 14,
        fills: solid('#EEF1F8'),
      }),
      desktop.id,
    );
    store.add(
      createText({
        id: 'cta-secondary-label',
        name: 'Secondary label',
        position: { x: 260, y: 405 },
        size: { width: 160, height: 22 },
        text: 'View demo',
        fontSize: 15,
        fontWeight: 600,
        textAlign: 'center',
        color: NAV,
      }),
      desktop.id,
    );

    // Preview card with nested, rotated and translucent content.
    store.add(
      createRect({
        id: 'card',
        name: 'Preview card',
        position: { x: 828, y: 168 },
        size: { width: 404, height: 440 },
        cornerRadius: 26,
        fills: solid(SURFACE),
      }),
      desktop.id,
    );
    store.add(
      createRect({
        id: 'card-bar',
        name: 'Card toolbar',
        position: { x: 860, y: 200 },
        size: { width: 340, height: 36 },
        cornerRadius: 12,
        fills: solid('#FFFFFF'),
      }),
      desktop.id,
    );
    store.add(
      createEllipse({
        id: 'card-dot-1',
        name: 'Dot',
        position: { x: 876, y: 212 },
        size: { width: 12, height: 12 },
        fills: solid('#FF6B6B'),
      }),
      desktop.id,
    );
    store.add(
      createEllipse({
        id: 'card-dot-2',
        name: 'Dot',
        position: { x: 896, y: 212 },
        size: { width: 12, height: 12 },
        fills: solid('#FFC14D'),
      }),
      desktop.id,
    );
    store.add(
      createEllipse({
        id: 'card-dot-3',
        name: 'Dot',
        position: { x: 916, y: 212 },
        size: { width: 12, height: 12 },
        fills: solid('#4ED17A'),
      }),
      desktop.id,
    );

    const cardBody = createGroup({
      id: 'card-body',
      name: 'Card body',
      position: { x: 860, y: 256 },
    });
    store.add(cardBody, desktop.id);
    store.add(
      createRect({
        id: 'card-body-surface',
        name: 'Canvas surface',
        position: { x: 0, y: 0 },
        size: { width: 340, height: 320 },
        cornerRadius: 16,
        fills: solid('#FFFFFF'),
      }),
      cardBody.id,
    );
    store.add(
      createRect({
        id: 'card-block-a',
        name: 'Block',
        position: { x: 24, y: 24 },
        size: { width: 292, height: 84 },
        cornerRadius: 12,
        fills: solid(BRAND),
      }),
      cardBody.id,
    );
    store.add(
      createRect({
        id: 'card-block-b',
        name: 'Block',
        position: { x: 24, y: 124 },
        size: { width: 138, height: 172 },
        cornerRadius: 12,
        fills: solid('#DCE3F2'),
      }),
      cardBody.id,
    );
    store.add(
      createRect({
        id: 'card-block-c',
        name: 'Block (rotated)',
        position: { x: 178, y: 124 },
        size: { width: 138, height: 172 },
        cornerRadius: 12,
        rotation: (18 * Math.PI) / 180,
        fills: solid('#A9BEF5'),
      }),
      cardBody.id,
    );

    store.add(
      createEllipse({
        id: 'glow',
        name: 'Glow',
        position: { x: 640, y: 470 },
        size: { width: 240, height: 240 },
        opacity: 0.35,
        fills: solid('#7DA2FF'),
      }),
      desktop.id,
    );

    // ----------------------------------------------------------------- mobile

    store.add(
      createRect({
        id: 'm-hero',
        name: 'Hero',
        position: { x: 24, y: 96 },
        size: { width: 342, height: 200 },
        cornerRadius: 22,
        fills: solid(SURFACE),
      }),
      mobile.id,
    );
    store.add(
      createText({
        id: 'm-title',
        name: 'Title',
        position: { x: 44, y: 128 },
        size: { width: 300, height: 30 },
        text: 'Design. Then ship.',
        fontSize: 26,
        fontWeight: 800,
        color: NAV,
      }),
      mobile.id,
    );
    store.add(
      createText({
        id: 'm-sub',
        name: 'Subtitle',
        position: { x: 44, y: 172 },
        size: { width: 300, height: 40 },
        text: 'Build websites and apps\nfaster than ever.',
        fontSize: 13,
        lineHeight: 1.5,
        color: MUTED,
      }),
      mobile.id,
    );
    store.add(
      createRect({
        id: 'm-cta',
        name: 'CTA',
        position: { x: 44, y: 236 },
        size: { width: 130, height: 40 },
        cornerRadius: 12,
        fills: solid(BRAND),
      }),
      mobile.id,
    );
    store.add(
      createText({
        id: 'm-cta-label',
        name: 'CTA label',
        position: { x: 44, y: 248 },
        size: { width: 130, height: 18 },
        text: 'Get started',
        fontSize: 13,
        fontWeight: 600,
        textAlign: 'center',
        color: '#FFFFFF',
      }),
      mobile.id,
    );
    store.add(
      createRect({
        id: 'm-block-1',
        name: 'Block',
        position: { x: 24, y: 320 },
        size: { width: 342, height: 96 },
        cornerRadius: 18,
        fills: solid('#E9EEF8'),
      }),
      mobile.id,
    );
    store.add(
      createRect({
        id: 'm-block-2',
        name: 'Block',
        position: { x: 24, y: 428 },
        size: { width: 342, height: 96 },
        cornerRadius: 18,
        fills: solid('#E9EEF8'),
      }),
      mobile.id,
    );
  });

  // The demo is the initial document, not a user action. It must not consume
  // the first Undo and wipe the canvas; only edits made after the document is
  // mounted belong to the user's history.
  store.getHistory().clear();
  store.markSaved();

  return { store, artboards: [desktop.id, mobile.id] };
}
