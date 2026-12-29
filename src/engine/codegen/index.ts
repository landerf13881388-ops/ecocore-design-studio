export { generateCodeProject } from './generator';
export { buildProjectZip, buildProjectZipBlob, extractDataUrlsToZipEntries } from './zip';
export type { ZipEntryInput } from './zip';
export {
  countLines,
  inferLanguageFromPath,
  mergeCodeBundleWithOverrides,
  patchCodeContent,
} from './overrides';
export type {
  CodeOverrideMap,
  MergedCodeFile,
  MergedProjectBundle,
} from './overrides';
export {
  applyCapturedTreeToDocument,
  parseBoxShadowCss,
  parseCssColorToHex,
  parseLinearGradientCss,
  parsePreviewHtmlFallback,
} from './syncToDesign';
export type {
  CapturedElementNode,
  SyncToDesignOptions,
  SyncToDesignResult,
} from './syncToDesign';
export { extractCapturedTreeFromPreviewHtml } from './domExtract';
export type {
  CodegenFileLanguage,
  CodegenFormat,
  CodegenOptions,
  GeneratedCodeFile,
  GeneratedCodeStats,
  GeneratedProjectBundle,
} from './types';
