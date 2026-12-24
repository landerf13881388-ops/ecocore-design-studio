/**
 * v51.5: terminal echo for the frontend trace reports.
 *
 * The SaveTrace/OpenTrace reports print with console.info, which only the
 * WebView DevTools console shows. The Rust-side traces, however, print with
 * eprintln! and land in the terminal the app was launched from — so the user
 * (reasonably) watched the terminal and never saw the JS-side lines.
 *
 * The UI installs one sink at startup (App.tsx) that forwards a single-line
 * rendering of every trace report to a Rust `native_log` command, putting the
 * JS-side traces in the SAME terminal as the Rust ones. The engine itself
 * stays runtime-agnostic: it only knows the injected sink, never Tauri.
 */
export type TraceEcho = (line: string) => void;

let echo: TraceEcho | null = null;

/** Installs (or with `null` removes) the terminal echo sink. */
export function setTraceEcho(sink: TraceEcho | null): void {
  echo = sink;
}

/**
 * Prints the report the DevTools way (console.info with the inspectable
 * object) AND, when a sink is installed, forwards one single-line rendering
 * to it. An echo failure must never break the traced path.
 */
export function emitTraceLine(label: string, report: unknown): void {
  console.info(label, report);
  if (echo === null) return;
  try {
    echo(`${label} ${JSON.stringify(report)}`);
  } catch {
    // Echo is diagnostics, never control flow.
  }
}
