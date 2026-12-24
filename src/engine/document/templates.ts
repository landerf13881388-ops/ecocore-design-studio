import { createFrame } from '../scene/factory';
import { createDocument, type DesignDocument } from './document';
import { createId } from '../scene/ids';

export const MAX_ARTBOARD_DIMENSION = 16_000;

export interface DocumentPreset {
  readonly id: 'blank' | 'desktop' | 'ultra-hd' | 'tablet' | 'mobile' | 'mobile-xl' | 'social' | 'banner';
  readonly name: string;
  readonly category: string;
  readonly width: number;
  readonly height: number;
}

/** Presets shown by the New Document chooser. */
export const DOCUMENT_PRESETS: readonly DocumentPreset[] = [
  { id: 'blank', name: 'Blank', category: 'Workspace', width: 1440, height: 900 },
  { id: 'desktop', name: 'Desktop', category: 'Web', width: 1920, height: 1080 },
  { id: 'ultra-hd', name: '4K Display', category: 'Desktop', width: 3840, height: 2160 },
  { id: 'tablet', name: 'Tablet', category: 'Portrait', width: 1024, height: 1366 },
  { id: 'mobile', name: 'Mobile', category: 'Device', width: 1080, height: 1920 },
  { id: 'mobile-xl', name: 'Mobile XL', category: 'Retina', width: 2160, height: 3840 },
  { id: 'social', name: 'Social', category: 'Square', width: 1080, height: 1080 },
  { id: 'banner', name: 'Hero Banner', category: 'Marketing', width: 1200, height: 628 },
];

export function isValidArtboardDimension(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= MAX_ARTBOARD_DIMENSION;
}

export function isValidArtboardSize(width: number, height: number): boolean {
  return isValidArtboardDimension(width) && isValidArtboardDimension(height);
}

export interface NewDocumentSpec {
  readonly documentName: string;
  readonly artboardName: string;
  readonly width: number;
  readonly height: number;
}

export interface NewDocumentResult {
  readonly document: DesignDocument;
  readonly artboardId: string;
}

/**
 * Builds the first user document without going through the demo scene. The
 * returned document is intentionally ordinary document data, so it follows the
 * same store, serialization and migration path as every later document.
 */
export function createDocumentWithArtboard(spec: NewDocumentSpec): NewDocumentResult {
  if (!isValidArtboardSize(spec.width, spec.height)) {
    throw new RangeError(
      `Artboard size must be positive integers no larger than ${MAX_ARTBOARD_DIMENSION}px per side`,
    );
  }
  const base = createDocument(spec.documentName.trim() || 'Untitled');
  const root = base.nodes[base.rootId];
  if (root === undefined) throw new Error('Document root was not created');
  const artboard = createFrame({
    id: createId('artboard'),
    name: spec.artboardName.trim() || 'Artboard',
    position: { x: 0, y: 0 },
    size: { width: spec.width, height: spec.height },
    fills: [{ type: 'solid', color: '#FFFFFF', opacity: 1 }],
    isArtboard: true,
    clipsContent: false,
  });
  return {
    document: {
      ...base,
      nodes: {
        ...base.nodes,
        [root.id]: { ...root, children: [artboard.id] },
        [artboard.id]: { ...artboard, parent: root.id },
      },
    },
    artboardId: artboard.id,
  };
}
