// SPDX-License-Identifier: MIT
// CodeMirror holds a text by its lines and forgets how each one ended. That is
// kept here beside it, and goes through its history: what comes out of the
// editor, after typing or an Undo, has every line end that nobody has changed.
import { invertedEffects } from "@codemirror/commands";
import {
  type EditorState,
  StateEffect,
  StateField,
  type Transaction,
} from "@codemirror/state";

/** One for all lines, or that of each line but the last. */
type Ends = string | readonly string[];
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
  if (edits.every(([, removed, added]) => !removed && !added)) return ends;
  for (const [first, removed, added] of edits.reverse()) {
    const beside = ends[first - 1] ?? ends[first] ?? "\n";
    next.splice(first, removed, ...Array.from({ length: added }, () => beside));
  }
  return next;
}

const lineEnds = StateField.define<Ends>({
  create: () => "\n",
  update(ends, tr) {
    // Of edits that one Undo takes back, the first one has the last word.
    const set = tr.effects.findLast((effect) => effect.is(setEnds))?.value;
    if (set !== undefined) return set;
    return !tr.docChanged || typeof ends === "string"
      ? ends
      : changed(ends, tr);
  },
});

/** For a new state that holds this text. */
export const withLineEnds = (text: string) => [
  lineEnds.init(() => endsOf(text)),
  invertedEffects.of(({ startState, state }) => {
    const ends = startState.field(lineEnds);
    return ends === state.field(lineEnds) ? [] : [setEnds.of(ends)];
  }),
];
/** Beside the change that puts this text into the editor. */
export const lineEndsOf = (text: string) => setEnds.of(endsOf(text));
/** The text letter for letter. */
export function exactText(state: EditorState): string {
  const { doc } = state,
    ends = state.field(lineEnds);
  if (typeof ends === "string") return doc.sliceString(0, doc.length, ends);
  let text = "",
    i = 0;
  for (const line of doc.iterLines()) text += line + (ends[i++] ?? "");
  return text;
}
