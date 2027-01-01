// SPDX-License-Identifier: MIT
import type { EditorOffsets } from "../../src/studio/editor-offsets";
import type { CompletionSite } from "../../src/studio/completion-position";
import {
  gotoLine,
  openSearchPanel,
  search,
  searchKeymap,
} from "@codemirror/search";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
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
  redoDepth,
  undo,
  undoDepth,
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
import type { Finding } from "../../src/shared/finding";
import { hangingLines } from "./hanging-lines";
import {
  faultFrom,
  faultMarks,
  foundAt,
  hideMessage,
  openMessages,
  showMessage,
  type Fault,
  type OpenMessage,
} from "./fault-marks";
import {
  saidField,
  saidLines,
  saidMarks,
  showSaid,
  type SaidLine,
  type SaidLines,
  type SaidOn,
} from "./said-marks";
import { exactText, lineEndsOf, withLineEnds } from "./line-ends";
import { placed } from "./useScrollMemory";
import { lookingPointer } from "./looking-pointer";
import { useFaults, type Found } from "./useFaults";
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

/** What was done in a document that one comes back to, as the editor had it:
 * as JSON its history would lose the line ends. */
interface SavedEditor {
  state: EditorState;
  isCaretKept: boolean;
}
const historyCache = new Map<string, SavedEditor>();
/** For a new state: what the old one had. Only these two are held on to; with
 * the state itself each visit to a file would keep all those before it. */
function asItWas(state: EditorState) {
  const past = state.field(historyField),
    said = state.field(saidField);
  return [historyField.init(() => past), saidField.init(() => said)];
}
export type EditorActions = {
  find: () => void;
  goToLine: () => void;
  finding: (backwards: boolean) => void;
  undo: () => void;
  redo: () => void;
  saidLines: () => SaidLines;
  /** Puts the caret there: one comes back to it. */
  toLine: (line: number) => void;
};

/** Where the page scrolls (a phone), the editor scrolls itself and then the
 * page, and knows nothing of what stands over the page's lower edge: the page
 * answers for that, by the room its own stylesheet keeps there. */
function clearOfPageEdge(view: EditorView, { head }: { head: number }) {
  requestAnimationFrame(() => {
    const page = document.scrollingElement;
    const caret = view.dom.isConnected && view.coordsAtPos(head);
    if (!page || !caret) return;
    const kept = parseFloat(getComputedStyle(page).scrollPaddingBottom) || 0;
    // The row is higher than its letters.
    const bottom = caret.bottom + view.defaultLineHeight / 2;
    const covered = bottom - (innerHeight - kept);
    if (kept && covered > 0) page.scrollTop += covered;
  });
  // The editor's own scrolling goes on.
  return false;
}
export interface EditHistory {
  canUndo: boolean;
  canRedo: boolean;
}
export interface CaretPlace {
  line: number;
  column: number;
  /** Something was found in a line that is as it was checked. */
  hasMark: boolean;
}
export function Editor(props: {
  documentId: string;
  initialCursor?: number;
  insertion?: { serial: number; template: string; documentId: string } | null;
  onInsertionHandled?: (serial: number) => void;
  value: string;
  offsets: EditorOffsets;
  readonly: boolean;
  range: { start: number; end: number; finding?: unknown } | null;
  focusRange: boolean;
  checkedText: string | undefined;
  completions: (site: CompletionSite | undefined) => Completion[];
  onChange: (text: string, lines: number) => void;
  onCheck: () => void;
  onSave: () => void;
  onNavigate: (offset: number, references: boolean) => void;
  /** The lines that something was said about, null while that is not read, and
   * who goes to it. */
  said: SaidOn | null;
  onSaid: (said: readonly SaidLine[]) => void;
  /** With the start of the caret's line. */
  onFinding:
    | ((offset: number, backwards: boolean, line: number) => void)
    | undefined;
  /** What the latest check found in this text; undefined while none is of it. */
  found: Found | undefined;
  goTo: { finding: Finding } | null;
  onGoTo: (finding: Finding) => void;
  faultMessage: (message: OpenMessage, close: () => void) => ReactNode;
  onCursor: (offset: number, place: CaretPlace) => void;
  onHistory: (history: EditHistory) => void;
  hover: (offset: number) => string | null;
  onActions?: (actions: EditorActions | null) => void;
}) {
  const [messages] = useState(openMessages);
  const parent = useRef<HTMLDivElement>(null),
    view = useRef<EditorView | null>(null),
    latest = useRef(props),
    editable = useRef(new Compartment()),
    isCaretKept = useRef(false),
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
    const doc = Text.of(value.split(/\r\n?|\n/));
    // The list is of another text once one has edited it; the marks know where
    // they are.
    function goToMark(editor: EditorView, fault: Fault) {
      editor.dispatch({ selection: { anchor: fault.from } });
      editor.focus();
      showMessage(editor, messages, fault);
    }
    function finding(editor: EditorView, backwards: boolean) {
      const move = latest.current.onFinding;
      const { from } = editor.state.selection.main;
      if (!move) {
        const fault = faultFrom(editor.state, from, backwards);
        if (fault) goToMark(editor, fault);
        return !!fault;
      }
      move(from, backwards, editor.state.doc.lineAt(from).from);
      return true;
    }
    const tellHistory = (state: EditorState) =>
      latest.current.onHistory({
        canUndo: undoDepth(state) > 0,
        canRedo: redoDepth(state) > 0,
      });
    const pointer = lookingPointer();
    const config = {
      doc,
      selection: {
        anchor: Math.min(latest.current.initialCursor ?? 0, doc.length),
      },
      extensions: [
        withLineEnds(value),
        faultMarks((fault, editor) => {
          if (latest.current.found) latest.current.onGoTo(fault.finding);
          else goToMark(editor, fault);
        }, messages),
        saidMarks((said) => latest.current.onSaid(said)),
        EditorView.lineWrapping,
        hangingLines,
        EditorView.scrollHandler.of(clearOfPageEdge),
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
            { tag: tags.comment, color: "var(--ink-2)" },
            { tag: tags.keyword, color: "var(--violet)" },
            { tag: tags.typeName, color: "var(--action)" },
            { tag: tags.number, color: "var(--info)" },
            { tag: tags.string, color: "var(--ochre)" },
          ]),
        ),
        selectionField,
        pointer.handlers,
        hoverTooltip((view, pos) => {
          if (!pointer.isLooking()) return null;
          const text = latest.current.hover(pos),
            found = foundAt(view.state, pos);
          if (!text && !found) return null;
          return {
            pos,
            above: true,
            create() {
              const dom = document.createElement("div");
              dom.className = "symbol-tooltip";
              dom.textContent = [
                found,
                text && text + " · F12 definition · Shift F12 references",
              ]
                .filter(Boolean)
                .join("\n");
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
        // The row one comes to is whole, down to its lower edge.
        EditorView.scrollMargins.of(() => ({ bottom: 4 })),
        EditorView.updateListener.of((update) => {
          if (update.docChanged)
            completionPositions.record(
              positions.current,
              update.startState.doc,
              update.state.doc,
              update.changes,
            );
          // Who moves it, types or finds something has it in sight.
          if (
            update.transactions.some(
              (step) => step.scrollIntoView || step.isUserEvent("select"),
            )
          )
            isCaretKept.current = true;
          if (update.docChanged) tellHistory(update.state);
          if (update.selectionSet || update.docChanged) {
            const { from } = update.state.selection.main;
            const line = update.state.doc.lineAt(from);
            latest.current.onCursor(from, {
              line: line.number,
              column: from - line.from + 1,
              hasMark: !!faultFrom(update.state, from, false),
            });
          }
          if (update.docChanged && !applying.current) {
            const doc = update.state.doc;
            const value = exactText(update.state);
            lastEdit.current = { doc, value };
            latest.current.onChange(value, doc.lines);
          }
        }),
        EditorView.theme({
          "&": { height: "100%", fontSize: "var(--text-body)" },
          ".cm-content": {
            caretColor: "var(--ink)",
            fontFamily: "var(--mono)",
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
            borderColor: "var(--line)",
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
            outline: "1px solid var(--action)",
          },
          ".cm-searchMatch.cm-searchMatch-selected": {
            background: "var(--lichen-bg)",
            outlineColor: "var(--lichen)",
          },
          ".cm-gutters": {
            backgroundColor: "var(--surface-2)",
            borderRight: "1px solid var(--line)",
            color: "var(--ink-2)",
          },
          ".cm-activeLine": { backgroundColor: "var(--surface-2)" },
          ".source-finding": {
            backgroundColor: "var(--lichen-bg)",
            borderBottom: "2px solid var(--lichen)",
          },
          // An inset ring, so keyboard users see where focus is.
          "&.cm-focused": {
            outline: "2px solid var(--action)",
            outlineOffset: "-2px",
          },
        }),
      ],
    };
    const saved = historyCache.get(documentId);
    const old = saved?.state.doc.eq(doc) ? saved.state : undefined;
    const state = EditorState.create(
      old
        ? {
            doc,
            selection: old.selection,
            extensions: [asItWas(old), config.extensions],
          }
        : config,
    );
    const editor = new EditorView({ parent: parent.current, state });
    editor.scrollDOM.tabIndex = 0;
    editor.scrollDOM.setAttribute("role", "region");
    editor.scrollDOM.setAttribute(
      "aria-label",
      "Specification source scroll area",
    );
    view.current = editor;
    // The keyboard of a phone takes room from below, and a narrower window
    // breaks other lines: a caret that was in sight stays there. Only a person
    // puts it out of sight, by scrolling: not a layout, which scrolls too and
    // comes in steps.
    const scroller = editor.scrollDOM;
    let isScrolled = false,
      size = "",
      // Who comes back sees the line they went from, unless they had scrolled
      // away from it.
      isBack = !!saved?.isCaretKept;
    const sizeNow = () => `${scroller.clientWidth} ${scroller.clientHeight}`;
    const isSeen = () => {
      const caret = editor.coordsAtPos(editor.state.selection.main.head),
        view = scroller.getBoundingClientRect();
      return !!caret && caret.bottom <= view.bottom && caret.top >= view.top;
    };
    const keepInSight = () => {
      if (!(isBack || (isCaretKept.current && editor.hasFocus)) || isSeen())
        return;
      if (isBack) window.dispatchEvent(new Event(placed));
      editor.dispatch({
        effects: EditorView.scrollIntoView(editor.state.selection.main.head, {
          y: isBack ? "center" : "nearest",
        }),
      });
    };
    for (const how of ["wheel", "touchmove", "pointerdown", "keydown"])
      scroller.addEventListener(
        how,
        () => {
          isScrolled = true;
          isBack = false;
        },
        { passive: true },
      );
    scroller.addEventListener("scroll", () => {
      if (isScrolled && size === sizeNow()) isCaretKept.current = isSeen();
    });
    const room = new ResizeObserver(() => {
      isScrolled = false;
      size = sizeNow();
      if (!scroller.clientHeight) return;
      keepInSight();
      // Once more when the lines are broken anew.
      requestAnimationFrame(keepInSight);
    });
    room.observe(scroller);
    // A file one comes back to has what was done in it before.
    tellHistory(editor.state);
    latest.current.onActions?.({
      find: () => {
        openSearchPanel(editor);
      },
      finding: (backwards) => finding(editor, backwards),
      goToLine: () => {
        gotoLine(editor);
      },
      saidLines: () => saidLines(editor),
      toLine: (line) =>
        editor.dispatch({
          selection: { anchor: editor.state.doc.line(line).from },
          scrollIntoView: true,
        }),
      undo: () => {
        undo(editor);
      },
      redo: () => {
        redo(editor);
      },
    });
    return () => {
      room.disconnect();
      latest.current.onActions?.(null);
      historyCache.delete(documentId);
      historyCache.set(documentId, {
        state: editor.state,
        isCaretKept: isCaretKept.current || isBack,
      });
      while (historyCache.size > 20)
        historyCache.delete(historyCache.keys().next().value!);
      editor.destroy();
      view.current = null;
    };
  }, [messages]);
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    // React usually returns the text we just sent. Reuse it only while
    // the editor still holds that immutable document.
    const edit = lastEdit.current;
    lastEdit.current = null;
    const value =
      edit?.doc === editor.state.doc ? edit.value : exactText(editor.state);
    if (value !== props.value) {
      // All of the text is replaced: no place in it is known any more.
      if (messages.get()) hideMessage(editor, messages);
      applying.current = true;
      const text = editor.state.toText(props.value);
      try {
        editor.dispatch({
          changes: { from: 0, to: editor.state.doc.length, insert: text },
          effects: lineEndsOf(props.value),
          // The caret stays where it was, as far as there is text.
          selection: {
            anchor: Math.min(editor.state.selection.main.head, text.length),
          },
          // A change made outside the editor (a block edit, say) is its own
          // undo step: two quick ones are never undone together.
          annotations: isolateHistory.of("full"),
        });
      } finally {
        applying.current = false;
      }
    }
  }, [props.value, messages]);
  useEffect(() => {
    if (view.current && props.said) showSaid(view.current, props.said);
  }, [props.said]);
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
    const length = editor.state.doc.length;
    const position = (offset: number) =>
      Math.min(
        length,
        props.value.length === length ? offset : props.offsets.editor(offset),
      );
    const range = props.range
      ? { from: position(props.range.start), to: position(props.range.end) }
      : null;
    // A finding has its line and its mark: only the caret goes to it.
    const isFinding = !!props.range?.finding;
    editor.dispatch({
      effects: [
        selected.of(range),
        ...(range
          ? [EditorView.scrollIntoView(range.from, { y: "center" })]
          : []),
      ],
      ...(range && {
        selection: {
          anchor: range.from,
          head: isFinding ? range.from : range.to,
        },
      }),
    });
  }, [props.range, props.value, props.offsets]);
  const message = useFaults(
    view,
    messages,
    props.found,
    (offset) => {
      const length = view.current?.state.doc.length ?? 0;
      return Math.min(
        length,
        props.value.length === length ? offset : props.offsets.editor(offset),
      );
    },
    props.goTo,
    props.faultMessage,
  );
  useEffect(() => {
    // Only a new jump should move focus, not a later change of report.
    if (props.range && latest.current.focusRange) view.current?.focus();
  }, [props.range]);
  return (
    <>
      <div
        className="editor"
        ref={parent}
        aria-label={props.readonly ? "Run source snapshot" : "Source editor"}
      />
      {message}
    </>
  );
}
