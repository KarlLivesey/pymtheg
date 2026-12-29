// SPDX-License-Identifier: MIT
// CodeMirror holds a text by its lines and forgets how each one ended. That is
// kept here beside it, so that what comes out of the editor, after typing or
// after an Undo, has every line end that nobody has changed.
import {
  type EditorState,
  StateEffect,
  StateField,
  type Text,
  type Transaction,
} from "@codemirror/state";

/** One for all lines, or that of each line but the last. */
type Ends = string | readonly string[];
interface Held {
  ends: Ends;
  /** How it was with earlier texts: what an Undo leads back to. */
  past: readonly { doc: Text; ends: Ends }[];
}
const mostPast = 100;

const endsOf = (text: string): Ends => {
  const all = text.match(/\r\n?|\n/g) ?? [],
    first = all[0] ?? "\n";
  return all.every((one) => one === first) ? first : all;
};
const setEnds = StateEffect.define<Ends>();

/** A new line ends as the one before it, or as the one after it. */
function changed(ends: readonly string[], tr: Transaction): Ends {
  const { doc } = tr.startState,
    next = [...ends],
    edits: [number, number, number][] = [];
  tr.changes.iterChanges((from, to, _from, _to, inserted) => {
    const first = doc.lineAt(from).number - 1;
    edits.push([first, doc.lineAt(to).number - 1 - first, inserted.lines - 1]);
  });
  for (const [first, removed, added] of edits.reverse()) {
    const beside = ends[first - 1] ?? ends[first] ?? "\n";
    next.splice(first, removed, ...Array.from({ length: added }, () => beside));
  }
  return next;
}

const lineEnds = StateField.define<Held>({
  create: () => ({ ends: "\n", past: [] }),
  update(held, tr) {
    const { ends, past } = held,
      set = tr.effects.find((effect) => effect.is(setEnds))?.value;
    if (!tr.docChanged && set === undefined) return held;
    const before = { doc: tr.startState.doc, ends };
    const isBack = tr.isUserEvent("undo") || tr.isUserEvent("redo"),
      known = isBack
        ? past.findLast(({ doc }) => doc.eq(tr.newDoc))?.ends
        : undefined;
    const now =
      set ?? known ?? (typeof ends === "string" ? ends : changed(ends, tr));
    return now === ends
      ? held
      : { ends: now, past: [...past, before].slice(-mostPast) };
  },
});

/** For a new state that holds this text. */
export const withLineEnds = (text: string) =>
  lineEnds.init(() => ({ ends: endsOf(text), past: [] }));
/** Beside the change that puts this text into the editor. */
export const lineEndsOf = (text: string) => setEnds.of(endsOf(text));
/** The text letter for letter. */
export function exactText(state: EditorState): string {
  const { doc } = state,
    { ends } = state.field(lineEnds);
  if (typeof ends === "string") return doc.sliceString(0, doc.length, ends);
  let text = "",
    i = 0;
  for (const line of doc.iterLines()) text += line + (ends[i++] ?? "");
  return text;
}
