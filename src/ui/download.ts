/**
 * v52.12: shared chat-safe file download helper. Extracted verbatim from
 * PerfBenchDialog (the path proven to work in both the Tauri WebView and the
 * browser) so the diagnostics exporter and the bench dialog share one
 * implementation instead of drifting.
 */
export function downloadBlobFile(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function downloadTextFile(filename: string, text: string, mime: string): void {
  downloadBlobFile(filename, new Blob([text], { type: mime }));
}

/** Compact local-time stamp used in diagnostic/bench file names: yyyymmdd-HHMMSS. */
export function timestampSlug(now = new Date()): string {
  const pad2 = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(
    now.getHours(),
  )}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
}
