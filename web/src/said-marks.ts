// SPDX-License-Identifier: MIT
// What was said about a line of the design, as a flag beside its number. The
// line is found by its words, if one line alone has them. While one types in a
// line the flags go along; whatever else is done, they are looked for again.
import {
  RangeSet,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Line,
  type Range,
  type Transaction,
} from "@codemirror/state";
import { EditorView, GutterMarker, gutter } from "@codemirror/view";
import { isCut, linesOfWords, wordsOf } from "../../src/shared/line-words";
import { feedbackFlag } from "./questions/QuestionSign";

/** A line that something was said about. */
export interface SaidLine {
  question: string;
  words: string;
  /** It waits for whoever looks. */
  isYours: boolean;
}
/** All of them, and which text of the file is on the disk. */
export interface SaidOn {
  lines: readonly SaidLine[];
  disk: string | null | undefined;
}
const setSaid = StateEffect.define<SaidOn>();

class Said extends GutterMarker {
  /** What is written before its line does not take the flag along. */
  override startSide = 1;
  override endSide = 1;
  constructor(readonly of: SaidLine) {
    super();
  }
  override eq(other: Said) {
    return (
      keyOf(other.of) === keyOf(this.of) && other.of.isYours === this.of.isYours
    );
  }
}
class Flag extends GutterMarker {
  constructor(readonly isYours: boolean) {
    super();
  }
  override eq(other: Flag) {
    return other.isYours === this.isYours;
  }
  override toDOM() {
    return feedbackFlag(this.isYours);
  }
}
const flags = [new Flag(false), new Flag(true)] as const;

interface SaidHere {
  said: SaidOn;
  flags: RangeSet<Said>;
}
/** A key in a line: the flags go along with it, and nothing is looked for. */
function isKey({ startState: { doc }, changes }: Transaction) {
  let typed = 0,
    isInLines = true;
  changes.iterChanges((from, to, _, __, text) => {
    typed += text.length;
    isInLines &&= text.lines === 1 && to <= doc.lineAt(from).to;
  });
  return isInLines && typed <= 1;
}
/** The line this one is after an edit; null if all its words went, and a line
 * break beside them. */
function lineAfter(line: Line, { changes, newDoc }: Transaction) {
  const start = line.from + line.text.search(/\S|$/),
    end = Math.max(start, line.from + line.text.trimEnd().length);
  let isThere = true,
    hasStart = true;
  changes.iterChangedRanges((from, to) => {
    if (from <= start && to >= end && (from < line.from || to > line.to))
      isThere = false;
    if (from <= start && to > start) hasStart = false;
  });
  if (!isThere) return null;
  return newDoc.lineAt(
    hasStart ? changes.mapPos(start, 1) : changes.mapPos(end, -1),
  ).number;
}
/** The one rule for what is no key in a line, whatever it is: each is looked
 * for by its words, and one line alone has to have them. Where none has, its
 * line was edited and not saved yet, and keeps the flag while it is there. */
function look(
  state: EditorState,
  said: SaidOn,
  flags: RangeSet<Said>,
  tr?: Transaction,
) {
  const had = new Map<string, { words: string; line: number | null }>();
  const before = (tr?.startState ?? state).doc;
  flags.between(0, before.length, (at, _, { of }) => {
    const line = before.lineAt(at);
    had.set(keyOf(of), {
      words: wordsOf(line.text),
      line: tr?.docChanged ? lineAfter(line, tr) : line.number,
    });
  });
  const having = linesOfWords(state.doc.iterLines(), [
    ...said.lines.map(({ words }) => words),
    ...[...had.values()].map(({ words }) => words),
  ]);
  const alone = (words: string) => {
    const lines = isCut(words) ? [] : having.get(words)!;
    return lines.length === 1 ? lines[0]! : null;
  };
  return RangeSet.of(
    said.lines.flatMap((one): Range<Said>[] => {
      const edited = having.get(one.words)!.length ? null : had.get(keyOf(one));
      const line =
        alone(one.words) ?? (edited && (edited.line ?? alone(edited.words)));
      return line ? [new Said(one).range(state.doc.line(line).from)] : [];
    }),
    true,
  );
}
const none = RangeSet.of<Said>([]);
/** Kept with the text while one is elsewhere: an edited line is known here
 * alone. */
export const saidField = StateField.define<SaidHere>({
  create: () => ({ said: { lines: [], disk: null }, flags: none }),
  update({ said, flags }, tr) {
    if (tr.docChanged && said.lines.length)
      flags = isKey(tr)
        ? flags.map(tr.changes)
        : look(tr.state, said, flags, tr);
    for (const effect of tr.effects)
      if (effect.is(setSaid)) {
        // Saved, an edited line is one with other words.
        const isSaved = effect.value.disk !== said.disk;
        said = effect.value;
        flags = look(tr.state, said, isSaved ? none : flags);
      }
    return { said, flags };
  },
  toJSON({ said, flags }) {
    const at: [number, SaidLine][] = [];
    flags.between(0, Infinity, (from, _, { of }) => void at.push([from, of]));
    return { said, at };
  },
  fromJSON: ({ said, at }: { said: SaidOn; at: [number, SaidLine][] }) => ({
    said,
    flags: RangeSet.of(at.map(([from, of]) => new Said(of).range(from))),
  }),
});
function onLine(state: EditorState, from: number) {
  const here: SaidLine[] = [];
  state
    .field(saidField)
    .flags.between(from, state.doc.lineAt(from).to, (_, __, { of }) => {
      here.push(of);
    });
  return here;
}

/** `onGo` gets what was said about the line whose flag was pressed. */
export function saidMarks(
  onGo: (said: readonly SaidLine[]) => void,
): Extension {
  return [
    saidField,
    gutter({
      class: "said-signs",
      lineMarker(view, line) {
        const here = onLine(view.state, line.from);
        return here.length
          ? flags[+here.some(({ isYours }) => isYours) as 0 | 1]
          : null;
      },
      lineMarkerChange: (update) =>
        update.startState.field(saidField).flags !==
        update.state.field(saidField).flags,
      domEventHandlers: {
        mousedown(view, line, event) {
          const here = onLine(view.state, line.from);
          if (!here.length) return false;
          event.preventDefault();
          view.dispatch({
            selection: { anchor: line.from },
            userEvent: "select.pointer",
          });
          onGo(here);
          return true;
        },
      },
    }),
  ];
}
export const showSaid = (view: EditorView, said: SaidOn) =>
  view.dispatch({ effects: setSaid.of(said) });
export const keyOf = ({ question, words }: Omit<SaidLine, "isYours">) =>
  `${question} ${words}`;
/** The lines of each now, by its key: the one with its flag, or all that have
 * its words. The flags are looked for first, so that both say the same. */
export type SaidLines = ReadonlyMap<string, readonly number[]>;
export function saidLines(view: EditorView): SaidLines {
  showSaid(view, view.state.field(saidField).said);
  const { doc } = view.state,
    { said, flags } = view.state.field(saidField),
    having = linesOfWords(
      doc.iterLines(),
      said.lines.map(({ words }) => words),
    );
  const lines = new Map<string, readonly number[]>(
    said.lines.map((one) => [
      keyOf(one),
      isCut(one.words) ? [] : having.get(one.words)!,
    ]),
  );
  flags.between(0, doc.length, (at, _, { of }) => {
    lines.set(keyOf(of), [doc.lineAt(at).number]);
  });
  return lines;
}
