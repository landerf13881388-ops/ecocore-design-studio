import type { NodeId } from '../scene/ids';

export type CodegenFormat = 'react-tailwind' | 'html-css-js';

export type CodegenFileLanguage = 'tsx' | 'html' | 'css' | 'js' | 'json' | 'markdown';

export interface CodegenOptions {
  /** Target output stack. */
  readonly format: CodegenFormat;
  /** Optional specific artboard or frame to generate; omitted generates the primary/all artboards. */
  readonly targetNodeId?: NodeId | null;
  /** Project display name used in package.json, page <title>, and ZIP filename. */
  readonly projectName?: string;
  /** Whether to include CSS custom properties generated from document Variables/Tokens. */
  readonly includeTokens?: boolean;
  /** Whether to include EcoMotion @keyframes animations. */
  readonly includeAnimations?: boolean;
  /** Optional resolver mapping assetId -> data URL for embedded images in preview/export. */
  readonly resolveAssetUrl?: (assetId: string) => string | undefined;
}

export interface GeneratedCodeFile {
  readonly path: string;
  readonly language: CodegenFileLanguage;
  readonly content: string;
  readonly lineCount: number;
}

export interface GeneratedCodeStats {
  readonly artboardCount: number;
  readonly nodeCount: number;
  readonly tokenCount: number;
  readonly animationCount: number;
  readonly interactionCount: number;
  readonly fileCount: number;
  readonly totalLines: number;
}

export interface GeneratedProjectBundle {
  readonly format: CodegenFormat;
  readonly projectName: string;
  readonly slug: string;
  readonly files: readonly GeneratedCodeFile[];
  /** Self-contained runnable HTML document rendered directly in the Live Preview iframe. */
  readonly previewHtml: string;
  readonly stats: GeneratedCodeStats;
}
