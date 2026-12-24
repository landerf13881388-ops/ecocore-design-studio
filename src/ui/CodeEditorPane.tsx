import { useEffect, useRef } from 'react';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { javascript } from '@codemirror/lang-javascript';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { tags } from '@lezer/highlight';
import type { CodegenFileLanguage } from '../engine/codegen';

export interface CodeEditorCursorPos {
  readonly line: number;
  readonly col: number;
}

export interface CodeEditorPaneProps {
  /** Unique path of the active file; changing this resets undo history for the new file. */
  readonly filePath: string;
  readonly value: string;
  readonly language: CodegenFileLanguage;
  readonly wordWrap: boolean;
  readonly readOnly?: boolean;
  readonly onChange: (nextValue: string) => void;
  readonly onCursorChange?: (pos: CodeEditorCursorPos) => void;
}

function getLanguageExtension(language: CodegenFileLanguage): Extension {
  switch (language) {
    case 'tsx':
      return javascript({ jsx: true, typescript: true });
    case 'js':
      return javascript({ jsx: false, typescript: false });
    case 'html':
      return html({ matchClosingTags: true, autoCloseTags: true });
    case 'css':
      return css();
    case 'json':
      return json();
    case 'markdown':
      return markdown();
  }
}

const studioSyntaxHighlight = HighlightStyle.define([
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: 'var(--cw-tok-comment)', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.definitionKeyword, tags.moduleKeyword], color: 'var(--cw-tok-keyword)' },
  { tag: [tags.string, tags.special(tags.string), tags.attributeValue], color: 'var(--cw-tok-string)' },
  { tag: [tags.number, tags.integer, tags.float, tags.bool, tags.null, tags.atom], color: 'var(--cw-tok-number)' },
  { tag: [tags.tagName, tags.typeName, tags.className, tags.namespace], color: 'var(--cw-tok-tag)' },
  { tag: [tags.attributeName, tags.propertyName, tags.labelName], color: 'var(--cw-tok-attr)' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--cw-tok-prop)' },
  { tag: [tags.variableName, tags.definition(tags.variableName)], color: 'var(--text)' },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket, tags.angleBracket], color: 'var(--cw-tok-punct)' },
  { tag: [tags.heading, tags.strong], color: 'var(--text)', fontWeight: '600' },
  { tag: [tags.emphasis], fontStyle: 'italic' },
  { tag: [tags.link, tags.url], color: 'var(--cw-tok-prop)', textDecoration: 'underline' },
]);

const studioEditorTheme = EditorView.theme({
  '&': {
    height: '100%',
    width: '100%',
    backgroundColor: 'transparent',
    color: 'var(--text)',
    fontFamily: 'var(--mono)',
    fontSize: '12.5px',
    lineHeight: '1.65',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'var(--mono)',
    padding: '8px 0 24px 0',
  },
  '.cm-content': {
    caretColor: 'var(--brand)',
    padding: '0 16px 0 4px',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--brand)',
    borderLeftWidth: '2px',
  },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    color: 'var(--text-3)',
    borderRight: '1px solid var(--line-soft)',
    paddingLeft: '8px',
    paddingRight: '4px',
    userSelect: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    minWidth: '30px',
    padding: '0 8px 0 4px',
    fontSize: '11px',
    fontVariantNumeric: 'tabular-nums',
  },
  '.cm-foldGutter .cm-gutterElement': {
    padding: '0 4px',
    color: 'var(--text-3)',
    cursor: 'pointer',
  },
  '.cm-foldGutter .cm-gutterElement:hover': {
    color: 'var(--text)',
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--cw-active-line)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
    color: 'var(--text-2)',
  },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--cw-selection) !important',
  },
  '.cm-selectionMatch': {
    backgroundColor: 'var(--tint-soft)',
    borderRadius: '3px',
  },
  '.cm-matchingBracket, .cm-nonmatchingBracket': {
    backgroundColor: 'var(--brand-soft)',
    outline: '1px solid var(--brand)',
    borderRadius: '2px',
  },
  '.cm-panels': {
    backgroundColor: 'var(--surface-2)',
    color: 'var(--text)',
    borderTop: '1px solid var(--line)',
    borderBottom: '1px solid var(--line)',
  },
  '.cm-search': {
    padding: '6px 10px',
    fontFamily: 'var(--font)',
    fontSize: '12px',
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '6px',
  },
  '.cm-textfield': {
    backgroundColor: 'var(--control-bg)',
    color: 'var(--text)',
    border: '1px solid var(--control-line)',
    borderRadius: '6px',
    padding: '3px 8px',
    fontSize: '12px',
    outline: 'none',
  },
  '.cm-textfield:focus': {
    borderColor: 'var(--brand)',
  },
  '.cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--surface-3)',
    color: 'var(--text)',
    border: '1px solid var(--line)',
    borderRadius: '6px',
    padding: '3px 8px',
    fontSize: '11.5px',
    cursor: 'pointer',
  },
  '.cm-button:hover': {
    borderColor: 'var(--line-strong)',
    backgroundColor: 'var(--control-bg-hover)',
  },
});

export function CodeEditorPane({
  filePath,
  value,
  language,
  wordWrap,
  readOnly = false,
  onChange,
  onCursorChange,
}: CodeEditorPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const lastFilePathRef = useRef<string>(filePath);
  const isSyncingExternalRef = useRef<boolean>(false);
  const onChangeRef = useRef(onChange);
  const onCursorChangeRef = useRef(onCursorChange);
  onChangeRef.current = onChange;
  onCursorChangeRef.current = onCursorChange;

  const langCompartmentRef = useRef<Compartment>(new Compartment());
  const wrapCompartmentRef = useRef<Compartment>(new Compartment());
  const readOnlyCompartmentRef = useRef<Compartment>(new Compartment());

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const buildExtensions = (
      lang: CodegenFileLanguage,
      wrap: boolean,
      ro: boolean,
    ): Extension[] => [
      lineNumbers(),
      highlightActiveLineGutter(),
      foldGutter(),
      history(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      bracketMatching(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      syntaxHighlighting(studioSyntaxHighlight, { fallback: true }),
      studioEditorTheme,
      keymap.of([
        ...defaultKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...searchKeymap,
        indentWithTab,
      ]),
      langCompartmentRef.current.of(getLanguageExtension(lang)),
      wrapCompartmentRef.current.of(wrap ? EditorView.lineWrapping : []),
      readOnlyCompartmentRef.current.of(EditorState.readOnly.of(ro)),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !isSyncingExternalRef.current) {
          onChangeRef.current(update.state.doc.toString());
        }
        if (update.selectionSet || update.docChanged) {
          const head = update.state.selection.main.head;
          const lineObj = update.state.doc.lineAt(head);
          onCursorChangeRef.current?.({
            line: lineObj.number,
            col: head - lineObj.from + 1,
          });
        }
      }),
    ];

    const state = EditorState.create({
      doc: value,
      extensions: buildExtensions(language, wordWrap, readOnly),
    });

    const view = new EditorView({
      state,
      parent: host,
    });
    viewRef.current = view;
    lastFilePathRef.current = filePath;
    onCursorChangeRef.current?.({ line: 1, col: 1 });

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Intentionally mount once; subsequent file/value/compartment updates are dispatched cleanly below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reconfigure language compartment when language changes
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: langCompartmentRef.current.reconfigure(getLanguageExtension(language)),
    });
  }, [language]);

  // Reconfigure word-wrap compartment
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
    });
  }, [wordWrap]);

  // Reconfigure readOnly compartment
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompartmentRef.current.reconfigure(EditorState.readOnly.of(readOnly)),
    });
  }, [readOnly]);

  // Sync external document updates (file switch, Design update, EcoBot write/patch, or Reset)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentDoc = view.state.doc.toString();
    const switchedFile = lastFilePathRef.current !== filePath;
    lastFilePathRef.current = filePath;

    if (currentDoc === value) {
      if (switchedFile) {
        isSyncingExternalRef.current = true;
        try {
          view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });
        } finally {
          isSyncingExternalRef.current = false;
        }
      }
      return;
    }

    isSyncingExternalRef.current = true;
    try {
      view.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: value },
        ...(switchedFile ? { selection: { anchor: 0 }, scrollIntoView: true } : {}),
      });
    } finally {
      isSyncingExternalRef.current = false;
    }
  }, [filePath, value]);

  return (
    <div
      ref={hostRef}
      className="cw-cm-host"
      data-testid="code-editor-cm"
      aria-label={`Code editor for ${filePath}`}
    />
  );
}
