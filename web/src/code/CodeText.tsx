// SPDX-License-Identifier: MIT
// The text of a code file, to be read: only the lines in sight are drawn, so
// that a long file is there as fast as a short one, and a search goes through
// all of it. A plain press on a line, or a key, says which line is meant; words
// that are marked to be copied are no press.
import { search, searchKeymap } from "@codemirror/search";
import { EditorState, Text } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type Ref,
} from "react";
import { saidMarks, showSaid, type SaidLine } from "../said-marks";
import type { Spot } from "./file-names";
import { showColours, textColours } from "./text-colours";
import {
  showChosen,
  showFault,
  showMarks,
  textMarks,
  type Here,
  type Lines,
  type Shown,
} from "./text-marks";
import "./code-text.css";

export interface CodeTextActions {
  focus: () => void;
  /** Brings a line in sight, in the middle where it was not. */
  show: (line: number) => void;
}

export default function CodeText({
  name,
  path,
  text,
  shown,
  chosen,
  at,
  fault,
  said,
  start,
  actions,
  onPress,
  onTwice,
  onStep,
  onEnter,
  onLeave,
  onSaid,
}: {
  name: string;
  /** Its colours are those of files with such a name. */
  path: string;
  text: string;
  /** What stands beside its lines, once that is known. */
  shown: Shown | null;
  chosen: Lines | null;
  /** The line one has come to: where something is used, or by the keys. */
  at: Here | null;
  fault: number | null;
  /** What was said of its lines. */
  said: readonly SaidLine[];
  /** The line that is in sight at first. */
  start: number | null;
  actions: Ref<CodeTextActions>;
  /** A plain press; `of` is the declaration whose words beside a line had it. */
  onPress: (spot: Spot, of: string | undefined) => void;
  /** The press was the first of two, which mark a word. */
  onTwice: () => void;
  /** To the next declaration, or the one before. */
  onStep: (by: 1 | -1) => void;
  onEnter: () => void;
  onLeave: () => boolean;
  onSaid: (said: readonly SaidLine[]) => void;
}) {
  const parent = useRef<HTMLDivElement>(null),
    view = useRef<EditorView | null>(null);
  const press = useEffectEvent((event: MouseEvent, view: EditorView) => {
    const { button, detail, target } = event;
    if (
      button ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    if (detail === 2) return onTwice();
    if (detail > 2 || !(target instanceof Element)) return;
    // Marked, by the mouse or a finger that was held.
    if (!(getSelection()?.isCollapsed ?? true)) return;
    if (!target.closest(".cm-line, .text-mark, .cm-lineNumbers")) return;
    const { from } = view.lineBlockAtHeight(event.clientY - view.documentTop),
      line = view.state.doc.lineAt(from),
      at = target.closest(".cm-lineNumbers")
        ? null
        : view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
    onPress(
      {
        line: line.number,
        ...(at === null
          ? {}
          : { column: Math.min(Math.max(at - line.from, 0), line.length) }),
      },
      target.closest<HTMLElement>(".text-mark")?.dataset.of,
    );
  });
  const step = useEffectEvent(onStep),
    enter = useEffectEvent(onEnter),
    leave = useEffectEvent(onLeave),
    goToSaid = useEffectEvent(onSaid);
  // Before the text is put into it, below.
  useLayoutEffect(() => {
    const editor = new EditorView({
      parent: parent.current!,
      state: EditorState.create({
        extensions: [
          saidMarks((said) => goToSaid(said)),
          lineNumbers(),
          textMarks,
          textColours,
          search({ top: true }),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          // Its keys need the focus, though nothing is written in it.
          EditorView.contentAttributes.of({ tabindex: "0" }),
          EditorView.domEventHandlers({
            click: (event, view) => void press(event, view),
            // Where the keys are is shown to who uses them.
            mousedown: () =>
              void parent.current?.toggleAttribute("data-pressed", true),
            keydown: () => void parent.current?.removeAttribute("data-pressed"),
          }),
          keymap.of([
            { key: "ArrowDown", run: () => (step(1), true) },
            { key: "ArrowUp", run: () => (step(-1), true) },
            { key: "Enter", run: () => (enter(), true) },
            ...searchKeymap,
            { key: "Escape", run: () => leave() },
          ]),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, []);
  const show = (line: number) => {
    const editor = view.current;
    if (!editor) return;
    const { doc } = editor.state,
      { from } = doc.line(Math.min(Math.max(line, 1), doc.lines));
    const rect = editor.coordsAtPos(from),
      box = editor.scrollDOM.getBoundingClientRect(),
      isInSight =
        rect !== null &&
        rect.top >= Math.max(box.top, 0) &&
        rect.bottom <= Math.min(box.bottom, innerHeight);
    if (!isInSight)
      editor.dispatch({
        effects: EditorView.scrollIntoView(from, { y: "center" }),
      });
  };
  // In this order: marks are of the text that is there.
  const begin = useEffectEvent(() => {
    if (start !== null) show(start);
  });
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const isFirst = !editor.state.doc.length;
    editor.dispatch({
      changes: {
        from: 0,
        to: editor.state.doc.length,
        // The line break at the end begins no line.
        // Its lines end where the server ends them: a bare CR ends none.
        insert: Text.of(text.replace(/\r?\n$/, "").split(/\r?\n/)),
      },
    });
    if (isFirst) begin();
  }, [text]);
  useEffect(() => {
    view.current?.contentDOM.setAttribute("aria-label", name);
  }, [name]);
  useEffect(() => {
    const gone = new AbortController();
    if (view.current) void showColours(view.current, path, gone.signal);
    return () => gone.abort();
  }, [path]);
  useEffect(() => {
    if (shown && view.current) showMarks(view.current, shown);
  }, [shown, text]);
  const from = chosen?.from,
    to = chosen?.to;
  useEffect(() => {
    if (view.current)
      showChosen(
        view.current,
        from === undefined || to === undefined ? null : { from, to },
        at,
      );
  }, [from, to, at, text]);
  useEffect(() => {
    if (view.current) showFault(view.current, fault);
  }, [fault, text]);
  useEffect(() => {
    if (view.current) showSaid(view.current, { lines: said, disk: text });
  }, [said, text]);
  useImperativeHandle(actions, () => ({
    focus: () => view.current?.contentDOM.focus({ preventScroll: true }),
    show,
  }));
  return <div ref={parent} className="code-text" />;
}
