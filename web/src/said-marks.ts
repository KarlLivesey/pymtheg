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
  const lines = linesOfWords(
    doc.iterLines(),
    said.map(({ words }) => words),
  );
  const ranges = said.flatMap((one): Range<Said>[] => {
    const at = lines.get(one.words)!;
    return at.length === 1 && !isCut(one.words)
      ? [new Said(one).range(doc.line(at[0]!).from)]
      : [];
  });
  return RangeSet.of(ranges, true);
}
const field = StateField.define<RangeSet<Said>>({
  create: (): RangeSet<Said> => RangeSet.empty,
  update(value, tr) {
    let next = tr.docChanged ? value.map(tr.changes) : value;
    for (const effect of tr.effects)
      if (effect.is(setSaid)) next = found(tr.state, effect.value);
    return next;
  },
});
function onLine(state: EditorState, from: number) {
  const here: SaidLine[] = [];
  state
    .field(field)
    .between(from, state.doc.lineAt(from).to, (_, __, { of }) => {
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
        update.startState.field(field) !== update.state.field(field),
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
  state.field(field).between(0, state.doc.length, (at, _, { of }) => {
    lines.set(keyOf(of), state.doc.lineAt(at).number);
  });
  return lines;
}
