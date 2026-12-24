import { Fragment, memo, useMemo } from 'react';

export type MarkdownInlineToken =
  | { readonly type: 'text'; readonly value: string }
  | { readonly type: 'code'; readonly value: string }
  | { readonly type: 'bold-italic'; readonly children: readonly MarkdownInlineToken[] }
  | { readonly type: 'bold'; readonly children: readonly MarkdownInlineToken[] }
  | { readonly type: 'italic'; readonly children: readonly MarkdownInlineToken[] }
  | { readonly type: 'strike'; readonly children: readonly MarkdownInlineToken[] }
  | { readonly type: 'link'; readonly label: string; readonly href: string };

export type MarkdownBlock =
  | { readonly type: 'heading'; readonly level: 1 | 2 | 3 | 4; readonly text: string }
  | { readonly type: 'paragraph'; readonly lines: readonly string[] }
  | { readonly type: 'ul'; readonly items: readonly string[] }
  | { readonly type: 'ol'; readonly items: readonly { readonly index: string; readonly text: string }[] }
  | { readonly type: 'blockquote'; readonly lines: readonly string[] }
  | { readonly type: 'code'; readonly lang: string; readonly code: string }
  | { readonly type: 'hr' };

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Pure, XSS-safe inline Markdown tokenizer supporting bold, italic, bold-italic,
 * inline code, strikethrough, and http(s) links — including mixed RTL Persian + LTR quotes.
 */
export function parseMarkdownInline(input: string, depth = 0): MarkdownInlineToken[] {
  if (input.length === 0) return [];
  if (depth > 4) return [{ type: 'text', value: input }];

  const tokens: MarkdownInlineToken[] = [];
  let cursor = 0;

  const pushText = (chunk: string) => {
    if (chunk.length === 0) return;
    const prev = tokens[tokens.length - 1];
    if (prev !== undefined && prev.type === 'text') {
      tokens[tokens.length - 1] = { type: 'text', value: prev.value + chunk };
    } else {
      tokens.push({ type: 'text', value: chunk });
    }
  };

  while (cursor < input.length) {
    const ch = input[cursor];

    // 1. Inline code: `...`
    if (ch === '`') {
      const end = input.indexOf('`', cursor + 1);
      if (end > cursor + 1) {
        tokens.push({ type: 'code', value: input.slice(cursor + 1, end) });
        cursor = end + 1;
        continue;
      }
    }

    // 2. Link: [label](https://...)
    if (ch === '[') {
      const closeBracket = input.indexOf(']', cursor + 1);
      if (closeBracket > cursor + 1 && input[closeBracket + 1] === '(') {
        const closeParen = input.indexOf(')', closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = input.slice(cursor + 1, closeBracket);
          const href = input.slice(closeBracket + 2, closeParen).trim();
          if (isSafeHttpUrl(href)) {
            tokens.push({ type: 'link', label, href });
            cursor = closeParen + 1;
            continue;
          }
        }
      }
    }

    // 3. Bold + Italic: ***...***
    if (input.startsWith('***', cursor)) {
      const end = input.indexOf('***', cursor + 3);
      if (end > cursor + 3) {
        const inner = input.slice(cursor + 3, end);
        if (inner.trim().length > 0) {
          tokens.push({
            type: 'bold-italic',
            children: parseMarkdownInline(inner, depth + 1),
          });
          cursor = end + 3;
          continue;
        }
      }
    }

    // 4. Bold: **...**
    if (input.startsWith('**', cursor)) {
      const end = input.indexOf('**', cursor + 2);
      if (end > cursor + 2) {
        const inner = input.slice(cursor + 2, end);
        if (inner.trim().length > 0) {
          tokens.push({
            type: 'bold',
            children: parseMarkdownInline(inner, depth + 1),
          });
          cursor = end + 2;
          continue;
        }
      }
    }

    // 5. Strikethrough: ~~...~~
    if (input.startsWith('~~', cursor)) {
      const end = input.indexOf('~~', cursor + 2);
      if (end > cursor + 2) {
        const inner = input.slice(cursor + 2, end);
        if (inner.trim().length > 0) {
          tokens.push({
            type: 'strike',
            children: parseMarkdownInline(inner, depth + 1),
          });
          cursor = end + 2;
          continue;
        }
      }
    }

    // 6. Italic: *...* (must not start/end with whitespace, works cleanly with *"Redirecting..."*)
    if (ch === '*' && input[cursor + 1] !== '*' && input[cursor + 1] !== ' ' && input[cursor + 1] !== undefined) {
      let end = -1;
      let search = cursor + 1;
      while (search < input.length) {
        const idx = input.indexOf('*', search);
        if (idx === -1) break;
        if (input[idx - 1] !== ' ' && input[idx + 1] !== '*') {
          end = idx;
          break;
        }
        search = idx + 1;
      }
      if (end > cursor + 1) {
        const inner = input.slice(cursor + 1, end);
        if (inner.trim().length > 0) {
          tokens.push({
            type: 'italic',
            children: parseMarkdownInline(inner, depth + 1),
          });
          cursor = end + 1;
          continue;
        }
      }
    }

    pushText(ch ?? '');
    cursor += 1;
  }

  return tokens;
}

const ORDERED_LIST_RE = /^\s*([0-9]+|[۰-۹]+)[\.\)]\s+(.+)$/;
const UNORDERED_LIST_RE = /^\s*[-*•]\s+(.+)$/;
const HEADING_RE = /^\s*(#{1,4})\s+(.+)$/;
const HR_RE = /^\s*(?:---+|\*\*\*+|___+)\s*$/;
const BLOCKQUOTE_RE = /^\s*>\s?(.*)$/;

/**
 * Pure block-level Markdown parser for EcoBot assistant responses.
 * Produces a flat AST suitable for direct JSX rendering (zero HTML injection).
 */
export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const normalized = raw.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';

    // Skip blank lines
    if (line.trim().length === 0) {
      i += 1;
      continue;
    }

    // Fenced code block ```lang
    const fenceMatch = line.match(/^\s*```([a-zA-Z0-9_-]*)\s*$/);
    if (fenceMatch !== null) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').match(/^\s*```\s*$/)) {
        codeLines.push(lines[i] ?? '');
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing ```
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = line.match(HEADING_RE);
    if (headingMatch !== null) {
      const level = Math.min(4, Math.max(1, (headingMatch[1] ?? '#').length)) as 1 | 2 | 3 | 4;
      blocks.push({ type: 'heading', level, text: (headingMatch[2] ?? '').trim() });
      i += 1;
      continue;
    }

    // Blockquote
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const m = (lines[i] ?? '').match(BLOCKQUOTE_RE);
        if (m === null) break;
        quoteLines.push(m[1] ?? '');
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // Ordered list
    if (ORDERED_LIST_RE.test(line)) {
      const items: { index: string; text: string }[] = [];
      while (i < lines.length) {
        const m = (lines[i] ?? '').match(ORDERED_LIST_RE);
        if (m === null) break;
        items.push({ index: m[1] ?? String(items.length + 1), text: (m[2] ?? '').trim() });
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Unordered list
    if (UNORDERED_LIST_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = (lines[i] ?? '').match(UNORDERED_LIST_RE);
        if (m === null) break;
        items.push((m[1] ?? '').trim());
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Paragraph: collect contiguous lines until a blank line or another block opener
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? '';
      if (
        cur.trim().length === 0 ||
        /^\s*```/.test(cur) ||
        HR_RE.test(cur) ||
        HEADING_RE.test(cur) ||
        BLOCKQUOTE_RE.test(cur) ||
        ORDERED_LIST_RE.test(cur) ||
        UNORDERED_LIST_RE.test(cur)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', lines: paraLines });
    }
  }

  return blocks;
}

/** Strips Markdown formatting markers into clean plain text (for single-line preview bars). */
export function stripMarkdownToPlainText(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
    .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '• ')
    .replace(/\s+/g, ' ')
    .trim();
}

function renderInlineTokens(tokens: readonly MarkdownInlineToken[], keyPrefix: string) {
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (token.type) {
      case 'text':
        return <Fragment key={key}>{token.value}</Fragment>;
      case 'code':
        return (
          <code key={key} className="ecobot-md-code-inline" dir="ltr">
            {token.value}
          </code>
        );
      case 'bold':
        return (
          <strong key={key} className="ecobot-md-strong">
            {renderInlineTokens(token.children, key)}
          </strong>
        );
      case 'italic':
        return (
          <em key={key} className="ecobot-md-em">
            {renderInlineTokens(token.children, key)}
          </em>
        );
      case 'bold-italic':
        return (
          <strong key={key} className="ecobot-md-strong">
            <em className="ecobot-md-em">{renderInlineTokens(token.children, key)}</em>
          </strong>
        );
      case 'strike':
        return (
          <del key={key} className="ecobot-md-del">
            {renderInlineTokens(token.children, key)}
          </del>
        );
      case 'link':
        return (
          <a
            key={key}
            className="ecobot-md-link"
            href={token.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {token.label}
          </a>
        );
    }
  });
}

function renderTokenizedLines(
  lines: readonly (readonly MarkdownInlineToken[])[],
  keyPrefix: string,
) {
  return lines.map((lineTokens, idx) => (
    <Fragment key={`${keyPrefix}-l${idx}`}>
      {idx > 0 ? <br /> : null}
      {renderInlineTokens(lineTokens, `${keyPrefix}-l${idx}`)}
    </Fragment>
  ));
}

type TokenizedMarkdownBlock =
  | {
      readonly type: 'heading';
      readonly level: 1 | 2 | 3 | 4;
      readonly tokens: readonly MarkdownInlineToken[];
    }
  | {
      readonly type: 'paragraph';
      readonly lines: readonly (readonly MarkdownInlineToken[])[];
    }
  | {
      readonly type: 'ul';
      readonly items: readonly (readonly MarkdownInlineToken[])[];
    }
  | {
      readonly type: 'ol';
      readonly items: readonly {
        readonly index: string;
        readonly tokens: readonly MarkdownInlineToken[];
      }[];
    }
  | {
      readonly type: 'blockquote';
      readonly lines: readonly (readonly MarkdownInlineToken[])[];
    }
  | { readonly type: 'code'; readonly lang: string; readonly code: string }
  | { readonly type: 'hr' };

function tokenizeMarkdown(raw: string): TokenizedMarkdownBlock[] {
  return parseMarkdownBlocks(raw).map((block) => {
    switch (block.type) {
      case 'heading':
        return {
          type: 'heading',
          level: block.level,
          tokens: parseMarkdownInline(block.text),
        };
      case 'paragraph':
        return {
          type: 'paragraph',
          lines: block.lines.map((line) => parseMarkdownInline(line)),
        };
      case 'ul':
        return {
          type: 'ul',
          items: block.items.map((item) => parseMarkdownInline(item)),
        };
      case 'ol':
        return {
          type: 'ol',
          items: block.items.map((item) => ({
            index: item.index,
            tokens: parseMarkdownInline(item.text),
          })),
        };
      case 'blockquote':
        return {
          type: 'blockquote',
          lines: block.lines.map((line) => parseMarkdownInline(line)),
        };
      case 'code':
      case 'hr':
        return block;
    }
  });
}

export interface EcoBotMarkdownProps {
  readonly text: string;
}

export const EcoBotMarkdown = memo(function EcoBotMarkdown({ text }: EcoBotMarkdownProps) {
  const blocks = useMemo(() => tokenizeMarkdown(text), [text]);

  if (blocks.length === 0) return null;

  return (
    <div className="ecobot-md" data-testid="ecobot-markdown">
      {blocks.map((block, idx) => {
        const key = `b-${idx}`;
        switch (block.type) {
          case 'heading': {
            const Tag =
              block.level === 1
                ? 'h3'
                : block.level === 2
                  ? 'h4'
                  : block.level === 3
                    ? 'h5'
                    : 'h6';
            return (
              <Tag key={key} className={`ecobot-md-h ecobot-md-h${block.level}`} dir="auto">
                {renderInlineTokens(block.tokens, key)}
              </Tag>
            );
          }
          case 'paragraph':
            return (
              <p key={key} className="ecobot-md-p" dir="auto">
                {renderTokenizedLines(block.lines, key)}
              </p>
            );
          case 'ul':
            return (
              <ul key={key} className="ecobot-md-ul" dir="auto">
                {block.items.map((itemTokens, itemIdx) => (
                  <li key={`${key}-i${itemIdx}`} className="ecobot-md-li" dir="auto">
                    <span className="ecobot-md-bullet" aria-hidden="true" />
                    <span className="ecobot-md-li-body">
                      {renderInlineTokens(itemTokens, `${key}-i${itemIdx}`)}
                    </span>
                  </li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={key} className="ecobot-md-ol" dir="auto">
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-i${itemIdx}`} className="ecobot-md-oli" dir="auto">
                    <span className="ecobot-md-ol-num" aria-hidden="true">
                      {item.index}
                    </span>
                    <span className="ecobot-md-li-body">
                      {renderInlineTokens(item.tokens, `${key}-i${itemIdx}`)}
                    </span>
                  </li>
                ))}
              </ol>
            );
          case 'blockquote':
            return (
              <blockquote key={key} className="ecobot-md-quote" dir="auto">
                {renderTokenizedLines(block.lines, key)}
              </blockquote>
            );
          case 'code':
            return (
              <div key={key} className="ecobot-md-pre-wrap" dir="ltr">
                {block.lang.length > 0 ? (
                  <div className="ecobot-md-pre-lang">{block.lang}</div>
                ) : null}
                <pre className="ecobot-md-pre">
                  <code>{block.code}</code>
                </pre>
              </div>
            );
          case 'hr':
            return <hr key={key} className="ecobot-md-hr" />;
        }
      })}
    </div>
  );
});
