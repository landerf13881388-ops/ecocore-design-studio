import type {
  CodegenFileLanguage,
  GeneratedCodeFile,
  GeneratedProjectBundle,
} from './types';
import {
  compileTailwindCssForHtml,
  escapeCssSelectorClass,
  tailwindClassToDecl,
} from './tailwindLite';

export type CodeOverrideMap = Readonly<Record<string, string>>;

export interface MergedCodeFile extends GeneratedCodeFile {
  readonly modified: boolean;
  readonly added: boolean;
}

export interface MergedProjectBundle {
  readonly files: readonly MergedCodeFile[];
  readonly previewHtml: string;
  readonly modifiedCount: number;
}

export function inferLanguageFromPath(path: string): CodegenFileLanguage {
  const lower = path.toLowerCase();
  if (lower.endsWith('.tsx') || lower.endsWith('.ts') || lower.endsWith('.jsx')) return 'tsx';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lower.endsWith('.css')) return 'css';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'js';
  if (lower.endsWith('.json')) return 'json';
  return 'markdown';
}

export function countLines(text: string): number {
  if (text.length === 0) return 1;
  return text.split('\n').length;
}

/**
 * Performs a clean surgical search/replace on a code file for EcoBot `patch_code_file`.
 */
export function patchCodeContent(
  source: string,
  search: string,
  replace: string,
): { readonly ok: true; readonly content: string } | { readonly ok: false; readonly error: string } {
  if (!search) {
    return { ok: false, error: 'Search snippet cannot be empty.' };
  }
  const idx = source.indexOf(search);
  if (idx < 0) {
    return {
      ok: false,
      error: 'Target snippet was not found in the file. Call get_code_files to inspect exact file contents first.',
    };
  }
  const next = source.slice(0, idx) + replace + source.slice(idx + search.length);
  return { ok: true, content: next };
}

function extractComponentReturnJsx(appTsx: string): string {
  // Prefer the top-level component `return (` indented by 2 spaces, fallback to last `return (`
  const topLevelIdx = appTsx.lastIndexOf('\n  return (');
  const match = topLevelIdx >= 0 ? topLevelIdx + 10 : -1;
  let openParenIdx = match;
  if (openParenIdx < 0) {
    const fallback = /return\s*\(/g;
    let lastMatch: RegExpExecArray | null = null;
    let m: RegExpExecArray | null;
    while ((m = fallback.exec(appTsx)) !== null) {
      lastMatch = m;
    }
    if (!lastMatch) return appTsx;
    openParenIdx = lastMatch.index + lastMatch[0].length - 1;
  }

  let depth = 0;
  let quote: '"' | "'" | '`' | null = null;
  let escaped = false;
  for (let i = openParenIdx; i < appTsx.length; i += 1) {
    const ch = appTsx[i]!;
    if (quote !== null) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return appTsx.slice(openParenIdx + 1, i).trim();
      }
    }
  }
  return appTsx.slice(openParenIdx + 1).trim();
}

function buildEditedReactPreviewHtml(
  appTsx: string,
  extraCss: string,
  projectName: string,
  basePreviewHtml?: string,
): string {
  // Extract JSX inside component `return ( ... );` without breaking on nested `)` inside handlers
  let markup = extractComponentReturnJsx(appTsx);

  // Convert `{activeScreen === "..." && ( ... )}` conditional blocks into toggleable screen wrappers
  let keptFirstScreen = false;
  markup = markup.replace(
    /\{activeScreen\s*===\s*["']([^"']+)["']\s*&&\s*\(([\s\S]*?)\)\s*\}/g,
    (_m, screenId: string, inner: string) => {
      const isFirst = !keptFirstScreen;
      keptFirstScreen = true;
      return `<section class="ec-screen${isFirst ? ' is-active' : ''}" data-screen-id="${screenId}"${isFirst ? '' : ' hidden'}>${inner}</section>`;
    },
  );
  // Strip `{activeOverlay === "..." && ( ... )}` blocks in static edited preview
  markup = markup.replace(/\{activeOverlay\s*===\s*["'][^"']+["']\s*&&\s*\([\s\S]*?\)\s*\}/g, '');

  // Convert conditional JSX blocks `{error && <p ...>{error}</p>}` or `{status && (...)}` into initially-hidden DOM nodes so Sync to Design creates real target layers for EcoFlow
  markup = markup.replace(
    /\{([a-zA-Z_$][a-zA-Z0-9_$]*)\s*&&\s*\(?\s*<([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>([\s\S]*?)<\/\2>\s*\)?\}/g,
    (_m, varName: string, tag: string, attrs: string, inner: string) => {
      const cleanedInner = /\{[^}]+\}/.test(inner.trim()) ? '' : inner;
      const hasId = /\bid=/.test(attrs);
      return `<${tag} data-initially-hidden="true"${hasId ? '' : ` id="${varName}"`}${attrs}>${cleanedInner}</${tag}>`;
    },
  );
  // Unwrap `{textOverrides["nodeId"] ?? "fallback"}` expressions to their initial fallback text
  markup = markup.replace(
    /\{textOverrides\[["'][^"']+["']\]\s*\?\?\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\}/g,
    (_m, dq: string | undefined, sq: string | undefined) => {
      const raw = dq ?? sq ?? '';
      return raw.replace(/\\"/g, '"').replace(/\\'/g, "'").replace(/\\\\/g, '\\');
    },
  );
  // Replace bare `{stateVar}` text interpolations inside paragraphs/headings with clean empty/sample text
  markup = markup.replace(/>(\s*)\{([a-zA-Z_$][a-zA-Z0-9_$]*)\}(\s*)</g, (_m, l: string, _v: string, r: string) => `>${l}${r}<`);

  // Extract explicit background from index.css or first root bg-[#...] so full-bleed matches
  const indexBgMatch = /background:\s*([^;]+);/i.exec(extraCss);
  const twBgMatch = /\bbg-\[(#[0-9a-fA-F]{3,8}|rgba?\([^)]+\))\]/.exec(markup);
  const previewPageBg = indexBgMatch?.[1]?.trim() || twBgMatch?.[1] || '#0b0d14';

  // Strip simple JSX comments and translate className + JSX brace attributes + self-closing HTML void/div tags safely
  markup = markup
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\bclassName=/g, 'class=')
    .replace(/\bdata-motion-([a-z0-9-]+)=\{motionStates\[[^\]]+\]\}/gi, 'data-motion-owner-$1="true"')
    .replace(/\bonClick=\{\([^)]*\)\s*=>\s*\{([\s\S]*?)\}\}/g, (_all, body: string) => {
      const toggleKeys: string[] = [];
      const onceKeys: string[] = [];
      const toggleRe = /toggleMotionClip\(["']([^"']+)["']\)/g;
      const onceRe = /triggerMotionClip\(["']([^"']+)["']\)/g;
      const navMatch = /setActiveScreen\(["']([^"']+)["']\)/.exec(body);
      const textMatch = /setTextOverrides\([\s\S]*?["']([^"']+)["']\s*:\s*["']([^"']*)["']/.exec(body);
      let m: RegExpExecArray | null;
      while ((m = toggleRe.exec(body)) !== null) {
        if (m[1] && !toggleKeys.includes(m[1])) toggleKeys.push(m[1]);
      }
      while ((m = onceRe.exec(body)) !== null) {
        if (m[1] && !onceKeys.includes(m[1])) onceKeys.push(m[1]);
      }
      const out: string[] = [];
      if (navMatch?.[1]) out.push(`data-react-nav="${navMatch[1]}"`);
      if (textMatch?.[1]) out.push(`data-react-text-target="${textMatch[1]}" data-react-text-value="${textMatch[2] ?? ''}"`);
      if (toggleKeys.length > 0) out.push(`data-react-toggle="${toggleKeys.join(',')}"`);
      if (onceKeys.length > 0) out.push(`data-react-once="${onceKeys.join(',')}"`);
      return out.join(' ');
    })
    .replace(/\bonMouseEnter=\{\(\)\s*=>\s*\{([\s\S]*?)\}\}/g, (_all, body: string) => {
      const hoverKeys: string[] = [];
      const re = /setMotionClipState\(["']([^"']+)["'],\s*["']forward["']\)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(body)) !== null) {
        if (m[1] && !hoverKeys.includes(m[1])) hoverKeys.push(m[1]);
      }
      return hoverKeys.length > 0 ? `data-react-hover="${hoverKeys.join(',')}"` : '';
    })
    .replace(/\bonMouseLeave=\{\(\)\s*=>\s*\{[\s\S]*?\}\}/g, '')
    .replace(/\bonPointerDown=\{\(\)\s*=>\s*\{([\s\S]*?)\}\}/g, (_all, body: string) => {
      const pressKeys: string[] = [];
      const re = /setMotionClipState\(["']([^"']+)["'],\s*["']forward["']\)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(body)) !== null) {
        if (m[1] && !pressKeys.includes(m[1])) pressKeys.push(m[1]);
      }
      return pressKeys.length > 0 ? `data-react-press="${pressKeys.join(',')}"` : '';
    })
    .replace(/\bonPointerUp=\{\(\)\s*=>\s*\{[\s\S]*?\}\}/g, '')
    .replace(/\bonPointerLeave=\{\(\)\s*=>\s*\{[\s\S]*?\}\}/g, '')
    .replace(/\bstyle=\{\{([\s\S]*?)\}\}/g, (_all, body: string) => {
      const pairs: string[] = [];
      let cur = '';
      let parenDepth = 0;
      let quote: '"' | "'" | null = null;
      for (let i = 0; i < body.length; i += 1) {
        const ch = body[i]!;
        if (quote !== null) {
          cur += ch;
          if (ch === '\\' && i + 1 < body.length) {
            cur += body[i + 1]!;
            i += 1;
          } else if (ch === quote) {
            quote = null;
          }
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
          cur += ch;
          continue;
        }
        if (ch === '(') {
          parenDepth += 1;
          cur += ch;
          continue;
        }
        if (ch === ')') {
          parenDepth = Math.max(0, parenDepth - 1);
          cur += ch;
          continue;
        }
        if (ch === ',' && parenDepth === 0) {
          if (cur.trim()) pairs.push(cur.trim());
          cur = '';
          continue;
        }
        cur += ch;
      }
      if (cur.trim()) pairs.push(cur.trim());
      const cssProps = pairs
        .map((pair) => {
          const colonIdx = pair.indexOf(':');
          if (colonIdx < 0) return '';
          const rawKey = pair.slice(0, colonIdx).trim().replace(/^["']|["']$/g, '');
          const rawVal = pair.slice(colonIdx + 1).trim().replace(/^["']|["']$/g, '');
          const kebab = rawKey.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
          return `${kebab}: ${rawVal};`;
        })
        .filter(Boolean)
        .join(' ');
      return `style="${cssProps}"`;
    })
    // Convert `prop={"literal"}` -> `prop="literal"` and strip dynamic handler/state attributes `prop={...}` cleanly
    .replace(/\s+[a-zA-Z_$][a-zA-Z0-9_$-]*=\{("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\}/g, (all, lit: string) => {
      const eq = all.indexOf('=');
      return `${all.slice(0, eq)}=${lit}`;
    })
    .replace(/\s+[a-zA-Z_$][a-zA-Z0-9_$-]*=\{(?:[^{}]|\{[^{}]*\})*\}/g, '')
    .replace(/<(div|span|button|section|header|footer|nav|main|form|p|h1|h2|h3|h4|a|textarea|label)([^>]*?)\s*\/>/g, '<$1$2></$1>');

  // Collect all utility classes used in class="..."
  const classTokens = new Set<string>();
  const classRe = /\bclass="([^"]+)"/g;
  let cm: RegExpExecArray | null;
  while ((cm = classRe.exec(markup)) !== null) {
    for (const tok of cm[1]!.split(/\s+/)) {
      if (tok) classTokens.add(tok);
    }
  }

  const generatedUtilityCss: string[] = [];
  for (const cls of classTokens) {
    const decl = tailwindClassToDecl(cls);
    if (decl) {
      generatedUtilityCss.push(`.${escapeCssSelectorClass(cls)} { ${decl} }`);
    }
  }

  const miniRuntime = `
(() => {
  const splitKeys = (raw) => (raw || "").split(",").map((k) => k.trim()).filter(Boolean);
  document.addEventListener("click", (e) => {
    const start = e.target instanceof Element ? e.target : null;
    if (!start) return;
    const navEl = start.closest("[data-react-nav]");
    if (navEl) {
      const screenId = navEl.getAttribute("data-react-nav");
      if (screenId) {
        document.querySelectorAll("[data-screen-id]").forEach((el) => {
          const match = el.getAttribute("data-screen-id") === screenId;
          el.hidden = !match;
          el.classList.toggle("is-active", match);
        });
      }
    }
    const textEl = start.closest("[data-react-text-target]");
    if (textEl) {
      const tid = textEl.getAttribute("data-react-text-target");
      const val = textEl.getAttribute("data-react-text-value") ?? "";
      if (tid) {
        const dest = document.querySelector(\`[data-node-id="\${tid}"]\`);
        if (dest) dest.textContent = val;
      }
    }
    const ecToggled = Array.isArray(e.__ecToggledClips) ? e.__ecToggledClips : (e.__ecToggledClips = []);
    const seenOnce = new Set();
    let onceEl = start.closest("[data-react-once]");
    while (onceEl) {
      for (const key of splitKeys(onceEl.getAttribute("data-react-once"))) {
        if (seenOnce.has(key)) continue;
        seenOnce.add(key);
        const owner = document.querySelector(\`[data-motion-owner-\${key}]\`) || onceEl;
        const attr = \`data-motion-\${key}\`;
        owner.removeAttribute(attr);
        void owner.offsetWidth;
        owner.setAttribute(attr, "forward");
        if (!ecToggled.includes(key)) ecToggled.push(key);
      }
      onceEl = onceEl.parentElement ? onceEl.parentElement.closest("[data-react-once]") : null;
    }
    const seenToggle = new Set();
    let el = start.closest("[data-react-toggle]");
    while (el) {
      for (const key of splitKeys(el.getAttribute("data-react-toggle"))) {
        if (seenToggle.has(key)) continue;
        seenToggle.add(key);
        const owner = document.querySelector(\`[data-motion-owner-\${key}]\`) || el;
        const attr = \`data-motion-\${key}\`;
        const next = owner.getAttribute(attr) === "forward" ? "reverse" : "forward";
        owner.setAttribute(attr, next);
        document.querySelectorAll("[data-react-toggle]").forEach((cand) => {
          if (splitKeys(cand.getAttribute("data-react-toggle")).includes(key)) {
            cand.setAttribute("aria-pressed", String(next === "forward"));
          }
        });
        if (!ecToggled.includes(key)) ecToggled.push(key);
      }
      el = el.parentElement ? el.parentElement.closest("[data-react-toggle]") : null;
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const focused = document.activeElement instanceof Element ? document.activeElement : null;
    if (focused && focused.getAttribute("role") === "button" && focused.tagName !== "BUTTON" && (focused.hasAttribute("data-react-toggle") || focused.hasAttribute("data-react-once"))) {
      e.preventDefault();
      focused.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    }
  });
  document.querySelectorAll("[data-react-hover]").forEach((el) => {
    const keys = splitKeys(el.getAttribute("data-react-hover"));
    if (keys.length === 0) return;
    el.addEventListener("pointerenter", () => {
      for (const key of keys) {
        const owner = document.querySelector(\`[data-motion-owner-\${key}]\`) || el;
        owner.setAttribute(\`data-motion-\${key}\`, "forward");
      }
    });
    el.addEventListener("pointerleave", () => {
      for (const key of keys) {
        const owner = document.querySelector(\`[data-motion-owner-\${key}]\`) || el;
        if (owner.getAttribute(\`data-motion-\${key}\`) === "forward") {
          owner.setAttribute(\`data-motion-\${key}\`, "reverse");
        }
      }
    });
  });
  document.querySelectorAll("[data-react-press]").forEach((el) => {
    const keys = splitKeys(el.getAttribute("data-react-press"));
    if (keys.length === 0) return;
    el.addEventListener("pointerdown", () => {
      for (const key of keys) {
        const owner = document.querySelector(\`[data-motion-owner-\${key}]\`) || el;
        owner.setAttribute(\`data-motion-\${key}\`, "forward");
      }
    });
    ["pointerup", "pointerleave", "pointercancel"].forEach((ev) => {
      el.addEventListener(ev, () => {
        for (const key of keys) {
          const owner = document.querySelector(\`[data-motion-owner-\${key}]\`) || el;
          if (owner.getAttribute(\`data-motion-\${key}\`) === "forward") {
            owner.setAttribute(\`data-motion-\${key}\`, "reverse");
          }
        }
      });
    });
  });
})();`;

  // Preserve EcoFlow/vanilla runtime script from the base previewHtml when present.
  // Run miniRuntime FIRST so toggled clips are pushed onto e.__ecToggledClips before EcoFlow runs,
  // preventing a double-toggle between EcoMotion and EcoFlow in edited React previews.
  const baseScriptMatch = basePreviewHtml
    ? /<script\b[^>]*>([\s\S]*?)<\/script>/i.exec(basePreviewHtml)
    : null;
  const hasEcoFlowScript = Boolean(baseScriptMatch?.[1]?.includes('EF_NODES'));
  const combinedScript = hasEcoFlowScript
    ? `${miniRuntime.replace(
        '    const ecToggled =',
        '    if (start.closest("[data-motion-click]")) return;\n    const ecToggled =',
      )}\n${baseScriptMatch![1]}`
    : miniRuntime;

  return [
    '<!doctype html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="UTF-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `    <title>${projectName.replace(/</g, '&lt;')}</title>`,
    '    <style>',
    '*, *::before, *::after { box-sizing: border-box; }',
    'html { scrollbar-width: thin; scrollbar-color: rgba(148,163,184,0.28) transparent; }',
    '::-webkit-scrollbar { width: 6px; height: 6px; }',
    '::-webkit-scrollbar-track { background: transparent; }',
    '::-webkit-scrollbar-thumb { background: rgba(148,163,184,0.28); border-radius: 999px; }',
    `html, body { margin: 0; padding: 0; min-height: 100%; background: ${previewPageBg}; font-family: system-ui, -apple-system, sans-serif; }`,
    '.ec-screen[hidden] { display: none !important; }',
    extraCss,
    generatedUtilityCss.join('\n'),
    '    </style>',
    '  </head>',
    '  <body>',
    markup,
    `    <script>${combinedScript}</script>`,
    '  </body>',
    '</html>',
  ].join('\n');
}

function buildEditedHtmlPreview(files: readonly MergedCodeFile[], fallbackPreview: string): string {
  const htmlFile = files.find((f) => f.path === 'index.html');
  if (!htmlFile) return fallbackPreview;
  const cssContent = files
    .filter((f) => f.language === 'css')
    .map((f) => f.content)
    .join('\n\n');
  const jsContent = files
    .filter((f) => f.language === 'js')
    .map((f) => f.content)
    .join('\n\n');

  let out = htmlFile.content;
  const hasHtmlShell = /<html[\s>]/i.test(out) || /<body[\s>]/i.test(out);
  if (!hasHtmlShell) {
    // Wrap raw HTML fragment so CSS & JS always apply cleanly
    return [
      '<!doctype html>',
      '<html lang="en">',
      '  <head>',
      '    <meta charset="UTF-8" />',
      '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
      '    <style>',
      '*, *::before, *::after { box-sizing: border-box; }',
      'html, body { margin: 0; padding: 0; font-family: system-ui, -apple-system, sans-serif; }',
      cssContent,
      '    </style>',
      '  </head>',
      '  <body>',
      out,
      jsContent.trim().length > 0 ? `    <script>\n${jsContent}\n    </script>` : '',
      '  </body>',
      '</html>',
    ]
      .filter(Boolean)
      .join('\n');
  }

  // Replace any local stylesheet link (e.g. ./styles.css, styles.css, /style.css) with inlined CSS
  const localCssLinkRe = /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["'](?!https?:|\/\/|data:)[^"']+\.css["'][^>]*\/?>|<link\b[^>]*href=["'](?!https?:|\/\/|data:)[^"']+\.css["'][^>]*rel=["']stylesheet["'][^>]*\/?>/gi;
  let injectedCss = false;
  if (localCssLinkRe.test(out)) {
    out = out.replace(localCssLinkRe, () => {
      if (injectedCss) return '';
      injectedCss = true;
      return cssContent.trim().length > 0 ? `<style>\n${cssContent}\n</style>` : '';
    });
  }
  if (!injectedCss && cssContent.trim().length > 0) {
    if (/<\/head>/i.test(out)) {
      out = out.replace(/<\/head>/i, `<style>\n${cssContent}\n</style>\n</head>`);
    } else if (/<body[\s>]/i.test(out)) {
      out = out.replace(/<body([\s>])/i, `<style>\n${cssContent}\n</style>\n<body$1`);
    } else {
      out = `<style>\n${cssContent}\n</style>\n${out}`;
    }
  }

  // Replace any local script tag (e.g. ./script.js, script.js, app.js) with inlined JS
  const localScriptRe = /<script\b[^>]*src=["'](?!https?:|\/\/|data:)[^"']+\.js["'][^>]*>\s*<\/script>/gi;
  let injectedJs = false;
  if (localScriptRe.test(out)) {
    out = out.replace(localScriptRe, () => {
      if (injectedJs) return '';
      injectedJs = true;
      return jsContent.trim().length > 0 ? `<script>\n${jsContent}\n</script>` : '';
    });
  }
  if (!injectedJs && jsContent.trim().length > 0) {
    if (/<\/body>/i.test(out)) {
      out = out.replace(/<\/body>/i, `<script>\n${jsContent}\n</script>\n</body>`);
    } else {
      out = `${out}\n<script>\n${jsContent}\n</script>`;
    }
  }

  // Compile Tailwind utilities offline so Tailwind CDN HTML previews & Sync to Design both work reliably
  const twCss = compileTailwindCssForHtml(out);
  if (twCss) {
    const twTag = `<style data-tw-lite="1">\n${twCss}\n</style>`;
    if (/<head[\s>]/i.test(out)) {
      out = out.replace(/<head([^>]*)>/i, `<head$1>\n${twTag}`);
    } else if (/<\/head>/i.test(out)) {
      out = out.replace(/<\/head>/i, `${twTag}\n</head>`);
    } else {
      out = `${twTag}\n${out}`;
    }
  }
  return out;
}

/**
 * Merges user or EcoBot code overrides on top of a generated bundle and updates `previewHtml` live.
 */
export function mergeCodeBundleWithOverrides(
  bundle: GeneratedProjectBundle,
  overrides: CodeOverrideMap,
): MergedProjectBundle {
  const basePaths = new Set<string>();
  let modifiedCount = 0;

  const mergedFiles: MergedCodeFile[] = bundle.files.map((file) => {
    basePaths.add(file.path);
    const override = overrides[file.path];
    if (override !== undefined && override !== file.content) {
      modifiedCount += 1;
      return {
        ...file,
        content: override,
        lineCount: countLines(override),
        modified: true,
        added: false,
      };
    }
    return {
      ...file,
      modified: false,
      added: false,
    };
  });

  for (const [path, content] of Object.entries(overrides)) {
    if (basePaths.has(path)) continue;
    modifiedCount += 1;
    mergedFiles.push({
      path,
      language: inferLanguageFromPath(path),
      content,
      lineCount: countLines(content),
      modified: true,
      added: true,
    });
  }

  if (modifiedCount === 0) {
    return {
      files: mergedFiles,
      previewHtml: bundle.previewHtml,
      modifiedCount: 0,
    };
  }

  if (bundle.format === 'html-css-js') {
    return {
      files: mergedFiles,
      previewHtml: buildEditedHtmlPreview(mergedFiles, bundle.previewHtml),
      modifiedCount,
    };
  }

  // React + Tailwind live override compilation
  const appFile = mergedFiles.find((f) => f.path === 'src/App.tsx');
  const cssExtra = mergedFiles
    .filter((f) => f.language === 'css' && f.path !== 'src/index.css')
    .map((f) => f.content)
    .join('\n\n');

  if (appFile && appFile.modified) {
    return {
      files: mergedFiles,
      previewHtml: buildEditedReactPreviewHtml(
        appFile.content,
        cssExtra,
        bundle.projectName,
        bundle.previewHtml,
      ),
      modifiedCount,
    };
  }

  // Only CSS files (tokens.css / animations.css / index.css) modified in React mode:
  // inject updated CSS right before </head> of bundle.previewHtml
  const extraOverridesCss = mergedFiles
    .filter((f) => f.language === 'css' && f.modified)
    .map((f) => f.content)
    .join('\n\n');
  const updatedPreview =
    extraOverridesCss.trim().length > 0 && bundle.previewHtml.includes('</head>')
      ? bundle.previewHtml.replace('</head>', `<style>\n${extraOverridesCss}\n</style>\n</head>`)
      : bundle.previewHtml;

  return {
    files: mergedFiles,
    previewHtml: updatedPreview,
    modifiedCount,
  };
}
