// SPDX-License-Identifier: MIT
// What was said about a line of the design, as a flag beside its number. The
// line is found by its words, if one line alone has them; from then on the
// flag goes with it while one types, as the signs of faults do.
import {
  RangeSet,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Range,
  type Transaction,
} from "@codemirror/state";
import { EditorView, GutterMarker, gutter } from "@codemirror/view";
import { isCut, linesOfWords } from "../../src/shared/line-words";
import { feedbackFlag } from "./questions/QuestionSign";

/** A line that something was said about. */
export interface SaidLine {
  question: string;
  words: string;
  /** It waits for whoever looks. */
  isYours: boolean;
}
const setSaid = StateEffect.define<readonly SaidLine[]>();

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

function found({ doc }: EditorState, said: readonly SaidLine[]) {
  if (!said.length) return [];
  const lines = linesOfWords(
    doc.iterLines(),
    said.map(({ words }) => words),
  );
  return said.flatMap((one): Range<Said>[] => {
    const at = lines.get(one.words)!;
    return at.length === 1 && !isCut(one.words)
      ? [new Said(one).range(doc.line(at[0]!).from)]
      : [];
  });
}
interface SaidHere {
  said: readonly SaidLine[];
  flags: RangeSet<Said>;
}
/** The flag goes with its line while one edits that. A line that is deleted, or
 * joined with the one beside it, is not that line any more. */
function carried(flags: RangeSet<Said>, { startState, changes }: Transaction) {
  const { doc } = startState,
    gone = new Set<number>();
  changes.iterChanges((from, to) => {
    if (from === to) return;
    flags.between(doc.lineAt(from).from, doc.lineAt(to).to, (at) => {
      const line = doc.lineAt(at);
      if (
        (from <= line.from && to >= line.to) ||
        (from < line.from && to >= line.from) ||
        (from <= line.to && to > line.to)
      )
        gone.add(at);
    });
  });
  return {
    flags: flags.update({ filter: (at) => !gone.has(at) }).map(changes),
    isLost: gone.size > 0,
  };
}
/** Those that have no flag are looked for again. */
function restored(state: EditorState, { said, flags }: SaidHere) {
  const has = new Set<SaidLine>();
  flags.between(0, state.doc.length, (_, __, { of }) => void has.add(of));
  const without = said.filter((one) => !has.has(one));
  return without.length
    ? flags.update({ add: found(state, without), sort: true })
    : flags;
}
const field = StateField.define<SaidHere>({
  create: () => ({ said: [], flags: RangeSet.of<Said>([]) }),
  update(value, tr) {
    let next = value;
    if (tr.docChanged && value.said.length) {
      const { flags, isLost } = carried(value.flags, tr);
      next = { ...value, flags };
      // It can have been moved, or put back.
      if (isLost || tr.isUserEvent("undo") || tr.isUserEvent("redo"))
        next.flags = restored(tr.state, next);
    }
    for (const effect of tr.effects)
      if (effect.is(setSaid)) {
        const said = effect.value;
        next = { said, flags: RangeSet.of(found(tr.state, said), true) };
      }
    return next;
  },
});
function onLine(state: EditorState, from: number) {
  const here: SaidLine[] = [];
  state
    .field(field)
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
    field,
    gutter({
      class: "said-signs",
      lineMarker(view, line) {
        const here = onLine(view.state, line.from);
        return here.length
          ? flags[+here.some(({ isYours }) => isYours) as 0 | 1]
          : null;
      },
      lineMarkerChange: (update) =>
        update.startState.field(field).flags !==
        update.state.field(field).flags,
      domEventHandlers: {
        mousedown(view, line, event) {
          const here = onLine(view.state, line.from);
          if (!here.length) return false;
          event.preventDefault();
          view.dispatch({ selection: { anchor: line.from } });
          onGo(here);
          return true;
        },
      },
    }),
  ];
}
export const showSaid = (view: EditorView, said: readonly SaidLine[]) =>
  view.dispatch({ effects: setSaid.of(said) });
export const keyOf = ({ question, words }: Omit<SaidLine, "isYours">) =>
  `${question} ${words}`;
/** The line of each that has a flag now, by its key. */
export type SaidLines = ReadonlyMap<string, number>;
export function saidLines(state: EditorState): SaidLines {
  const lines = new Map<string, number>();
  state.field(field).flags.between(0, state.doc.length, (at, _, { of }) => {
    lines.set(keyOf(of), state.doc.lineAt(at).number);
  });
  return lines;
}
