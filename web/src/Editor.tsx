// SPDX-License-Identifier: MIT
import type { CompletionSite } from "../../src/studio/completion-position";
import {
  gotoLine,
  openSearchPanel,
  search,
  searchKeymap,
} from "@codemirror/search";
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import {
  EditorState,
  Compartment,
  StateEffect,
  StateField,
  Text,
} from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  Decoration,
  hoverTooltip,
  type DecorationSet,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  historyField,
  undo,
  redo,
  isolateHistory,
} from "@codemirror/commands";
import {
  StreamLanguage,
  syntaxHighlighting,
  HighlightStyle,
  bracketMatching,
} from "@codemirror/language";
import { tags } from "@lezer/highlight";
import {
  autocompletion,
  snippet,
  type Completion,
  closeBrackets,
  closeBracketsKeymap,
} from "@codemirror/autocomplete";
import * as completionPositions from "../../src/studio/completion-position";
const selected = StateEffect.define<{ from: number; to: number } | null>();
const selectionField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const effect of tr.effects)
      if (effect.is(selected)) {
        const range = effect.value;
        value =
          range && range.to > range.from
            ? Decoration.set([
                Decoration.mark({ class: "source-finding" }).range(
                  range.from,
                  range.to,
                ),
              ])
            : Decoration.none;
      }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});
const language = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"/)) return "string";
    if (stream.match(/^\d+\b/)) return "number";
    if (
      stream.match(
        /^(?:flow|rule|op|type|resource|machine|state|event|invariant|when|return|call|let|match|if|else|for|in|retry|on|cancel|take|borrow|mut|own|move|transition|effects|cost|overhead|budget|bound|requires|ensures|settles|stable|atomic|protocol|submit|outcome|assert|creates|unknown|import|initial|terminal|states)\b/,
      )
    )
      return "keyword";
    if (
      stream.match(
        /^(?:Bool|Int|Nat|String|Unit|List|Result|true|false|unit)\b/,
      )
    )
      return "typeName";
    // Consume the whole word so a suffix like "in" in "main" stays unstyled.
    if (!stream.eatWhile(/\w/)) stream.next();
    return null;
  },
});
// Source spans count both characters in CRLF. CodeMirror counts one break.
function editorRange(text: string, length: number, start: number, end: number) {
  let from = start,
    to = end;
  if (text.length !== length) {
    for (
      let i = text.indexOf("\r\n");
      i >= 0 && i < end;
      i = text.indexOf("\r\n", i + 2)
    ) {
      if (i < start) from--;
      to--;
    }
  }
  return { from: Math.min(from, length), to: Math.min(to, length) };
}

// Serialized editor state with its history, keyed by document.
type SavedEditor = { doc: string } & Record<string, unknown>;
const historyCache = new Map<string, SavedEditor>();
export type EditorActions = {
  find: () => void;
  goToLine: () => void;
  finding: (backwards: boolean) => void;
  undo: () => void;
  redo: () => void;
};

export function Editor(props: {
  documentId: string;
  initialCursor?: number;
  insertion?: { serial: number; template: string; documentId: string } | null;
  onInsertionHandled?: (serial: number) => void;
  value: string;
  readonly: boolean;
  range: { start: number; end: number; focus?: boolean } | null;
  checkedText: string | undefined;
  completions: (site: CompletionSite | undefined) => Completion[];
  onChange: (text: string, lines: number) => void;
  onCheck: () => void;
  onSave: () => void;
  onNavigate: (offset: number, references: boolean) => void;
  onFinding: ((offset: number, backwards: boolean) => void) | undefined;
  onCursor: (offset: number) => void;
  hover: (offset: number) => string | null;
  onActions?: (actions: EditorActions | null) => void;
}) {
  const parent = useRef<HTMLDivElement>(null),
    view = useRef<EditorView | null>(null),
    latest = useRef(props),
    editable = useRef(new Compartment()),
    applying = useRef(false),
    lastEdit = useRef<{ doc: Text; value: string } | null>(null),
    positions = useRef(completionPositions.createCompletionPositions());
  // CodeMirror callbacks read the latest props after each commit.
  useLayoutEffect(() => {
    latest.current = props;
  });
  useEffect(() => {
    if (!parent.current) return;
    // The editor is created once; later documents and text arrive as updates.
    const { documentId, value } = latest.current;
    const doc = value.includes("\r\n")
      ? Text.of(value.split(/\r\n?|\n/))
      : value;
    function finding(editor: EditorView, backwards: boolean) {
      const move = latest.current.onFinding;
      if (!move) return false;
      move(editor.state.selection.main.from, backwards);
      return true;
    }
    const config = {
      doc,
      selection: {
        anchor: Math.min(latest.current.initialCursor ?? 0, doc.length),
      },
      extensions: [
        lineNumbers(),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          "aria-label": "Specification source",
          // Read-only snapshots need keyboard focus for search and Escape.
          tabindex: "0",
        }),
        history({ minDepth: 100 }),
        highlightActiveLine(),
        bracketMatching(),
        closeBrackets(),
        search(),
        language,
        syntaxHighlighting(
          HighlightStyle.define([
            { tag: tags.comment, color: "var(--ink-muted)" },
            { tag: tags.keyword, color: "var(--violet)" },
            { tag: tags.typeName, color: "var(--accent)" },
            { tag: tags.number, color: "var(--info)" },
            { tag: tags.string, color: "var(--ochre)" },
          ]),
        ),
        selectionField,
        hoverTooltip((view, pos) => {
          const text = latest.current.hover(pos);
          if (!text) return null;
          return {
            pos,
            above: true,
            create() {
              const dom = document.createElement("div");
              dom.className = "symbol-tooltip";
              dom.textContent =
                text + " · F12 definition · Shift F12 references";
              return { dom };
            },
          };
        }),
        editable.current.of([
          EditorState.readOnly.of(latest.current.readonly),
          EditorView.editable.of(!latest.current.readonly),
        ]),
        keymap.of([
          {
            key: "F8",
            run: (view) => finding(view, false),
            shift: (view) => finding(view, true),
          },
          {
            key: "F12",
            run: (view) => {
              latest.current.onNavigate(view.state.selection.main.from, false);
              return true;
            },
          },
          {
            key: "Shift-F12",
            run: (view) => {
              latest.current.onNavigate(view.state.selection.main.from, true);
              return true;
            },
          },
          {
            key: "Mod-Enter",
            run: () => {
              if (!latest.current.readonly) latest.current.onCheck();
              return true;
            },
          },
          {
            key: "Mod-s",
            run: () => {
              latest.current.onSave();
              return true;
            },
          },
          ...searchKeymap,
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        autocompletion({
          override: [
            (context) => {
              const word = context.matchBefore(/[A-Za-z_][\w.]*/);
              const line = context.state.doc.lineAt(context.pos);
              const before = context.state.doc.sliceString(
                line.from,
                word?.from ?? context.pos,
              );
              if (
                before.trimStart().startsWith("//") ||
                (before.match(/"/g)?.length ?? 0) % 2
              )
                return null;
              const call = before.match(/\bcall\s+$/);
              if (!word && !context.explicit && !call) return null;
              const expression = /\b(return|let|if)\b/.test(before);
              const options = latest.current
                .completions(
                  completionPositions.site(
                    positions.current,
                    latest.current.checkedText,
                    context.state.doc,
                    context.pos,
                  ),
                )
                .filter((option) =>
                  call
                    ? option.type === "method"
                    : !expression || option.type !== "method",
                )
                .map((option) => {
                  if (!call || typeof option.apply !== "function")
                    return option;
                  const apply = option.apply;
                  return {
                    ...option,
                    apply: (
                      view: EditorView,
                      completion: Completion,
                      from: number,
                      to: number,
                    ) => apply(view, completion, from - call[0].length, to),
                  };
                });
              return { from: word?.from ?? context.pos, options };
            },
          ],
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged)
            completionPositions.record(
              positions.current,
              update.startState.doc,
              update.state.doc,
              update.changes,
            );
          if (update.selectionSet)
            latest.current.onCursor(update.state.selection.main.from);
          if (update.docChanged && !applying.current) {
            const doc = update.state.doc;
            const value = doc.toString();
            lastEdit.current = { doc, value };
            latest.current.onChange(value, doc.lines);
          }
        }),
        EditorView.theme({
          "&": { height: "100%", fontSize: "var(--font-code, 15px)" },
          ".cm-content": {
            caretColor: "var(--ink)",
            fontFamily: '"SFMono-Regular",Consolas,"Liberation Mono",monospace',
            padding: "18px 0",
            lineHeight: "1.65",
          },
          // Frozen snapshots need no caret stops in trailing whitespace.
          // Let those spaces hang instead of wrapping them into blank rows.
          ".cm-content.cm-lineWrapping[contenteditable=false]": {
            whiteSpace: "pre-wrap",
          },
          ".cm-scroller": { overflow: "auto" },
          ".cm-tooltip, .cm-panels, .cm-textfield, .cm-button": {
            background: "var(--surface)",
            color: "var(--ink)",
            borderColor: "var(--border)",
          },
          // CodeMirror positions Close over the right edge of each panel.
          ".cm-panel.cm-gotoLine": { paddingRight: "44px" },
          "@media (pointer: coarse)": {
            ".cm-panel.cm-search": { paddingRight: "44px" },
            ".cm-search button": { minWidth: "36px", minHeight: "36px" },
            ".cm-search .cm-textfield": {
              width: "8em",
              minHeight: "36px",
              fontSize: "16px",
            },
            ".cm-search label": {
              display: "inline-flex",
              alignItems: "center",
              minHeight: "36px",
            },
          },
          ".cm-gotoLine button": { minWidth: "36px", minHeight: "36px" },
          ".cm-gotoLine input": {
            width: "7em",
            minHeight: "36px",
            fontSize: "16px",
          },
          ".cm-tooltip-autocomplete ul li[aria-selected]": {
            background: "var(--action)",
            color: "var(--on-action)",
          },
          ".cm-searchMatch, .cm-matchingBracket": {
            background: "var(--selection)",
            outline: "1px solid var(--accent-border)",
          },
          ".cm-searchMatch.cm-searchMatch-selected": {
            background: "var(--warning-bg)",
            outlineColor: "var(--warning)",
          },
          ".cm-gutters": {
            backgroundColor: "var(--surface-subtle)",
            borderRight: "1px solid var(--divider)",
            color: "var(--ink-muted)",
          },
          ".cm-activeLine": { backgroundColor: "var(--surface-subtle)" },
          ".source-finding": {
            backgroundColor: "var(--warning-bg)",
            borderBottom: "2px solid var(--warning)",
          },
          // An inset ring, so keyboard users see where focus is.
          "&.cm-focused": {
            outline: "2px solid var(--accent)",
            outlineOffset: "-2px",
          },
        }),
      ],
    };
    const saved = historyCache.get(documentId);
    const state =
      saved && saved.doc === value
        ? EditorState.fromJSON(saved, config, { history: historyField })
        : EditorState.create(config);
    const editor = new EditorView({ parent: parent.current, state });
    editor.scrollDOM.tabIndex = 0;
    editor.scrollDOM.setAttribute("role", "region");
    editor.scrollDOM.setAttribute(
      "aria-label",
      "Specification source scroll area",
    );
    view.current = editor;
    latest.current.onActions?.({
      find: () => {
        openSearchPanel(editor);
      },
      finding: (backwards) => finding(editor, backwards),
      goToLine: () => {
        gotoLine(editor);
      },
      undo: () => {
        undo(editor);
      },
      redo: () => {
        redo(editor);
      },
    });
    return () => {
      latest.current.onActions?.(null);
      historyCache.delete(documentId);
      historyCache.set(
        documentId,
        editor.state.toJSON({ history: historyField }) as SavedEditor,
      );
      while (historyCache.size > 20)
        historyCache.delete(historyCache.keys().next().value!);
      editor.destroy();
      view.current = null;
    };
  }, []);
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    // React usually returns the text we just sent. Reuse it only while
    // the editor still holds that immutable document.
    const edit = lastEdit.current;
    lastEdit.current = null;
    const value =
      edit?.doc === editor.state.doc ? edit.value : editor.state.doc.toString();
    if (value !== props.value) {
      applying.current = true;
      try {
        editor.dispatch({
          changes: {
            from: 0,
            to: editor.state.doc.length,
            insert: props.value,
          },
          // A change made outside the editor (a block edit, say) is its own
          // undo step: two quick ones are never undone together.
          annotations: isolateHistory.of("full"),
        });
      } finally {
        applying.current = false;
      }
    }
  }, [props.value]);
  useEffect(() => {
    view.current?.dispatch({
      effects: editable.current.reconfigure([
        EditorState.readOnly.of(props.readonly),
        EditorView.editable.of(!props.readonly),
      ]),
    });
  }, [props.readonly]);
  const insertionHandled = useEffectEvent((serial: number) =>
    props.onInsertionHandled?.(serial),
  );
  useEffect(() => {
    const editor = view.current;
    if (editor && props.insertion) {
      if (props.readonly || props.insertion.documentId !== props.documentId) {
        insertionHandled(props.insertion.serial);
        return;
      }
      const { from, to } = editor.state.selection.main;
      snippet(props.insertion.template)(editor, null, from, to);
      editor.focus();
      insertionHandled(props.insertion.serial);
    }
  }, [props.insertion, props.readonly, props.documentId]);
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const range = props.range
      ? editorRange(
          props.value,
          editor.state.doc.length,
          props.range.start,
          props.range.end,
        )
      : null;
    editor.dispatch({
      effects: [
        selected.of(range),
        ...(range
          ? [EditorView.scrollIntoView(range.from, { y: "center" })]
          : []),
      ],
      ...(range ? { selection: { anchor: range.from, head: range.to } } : {}),
    });
  }, [props.range, props.value]);
  useEffect(() => {
    if (props.range?.focus) view.current?.focus();
  }, [props.range]);
  return (
    <div
      className="editor"
      ref={parent}
      aria-label={props.readonly ? "Run source snapshot" : "Source editor"}
    />
  );
}
