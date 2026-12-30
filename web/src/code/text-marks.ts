// SPDX-License-Identifier: MIT
// What stands beside the lines of a code file, for the component that draws its
// text: at the line where something is declared, the record it was built for and
// who uses it. The words begin where the line ends and never make the text
// wider; where there is no room for them the mark stands alone, and on a phone
// they have a line of their own above it.
import { placesOf } from "./file-names";
import {
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Range,
  type StateEffectType,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";

export interface LineMark {
  line: number;
  /** The declaration it is of, and its name where the line has several. */
  id: string;
  name?: string;
  /** The mark of its record, by the name `slate` knows it by. */
  slate?: string;
  title?: string;
  /** How many other records there are. */
  more?: string;
  /** Who uses it. */
  used: string;
}
export interface Shown {
  marks: readonly LineMark[];
  /** What is declared: its name is stronger, where it stands. */
  names: readonly { name: string; line: number; endLine: number }[];
  /** The words stand above their line. */
  isAbove: boolean;
  /** Draws a mark. */
  slate: (name: string) => Node | null;
}
/** The line one has come to, and what is declared in it. */
export interface Here {
  line: number;
  name?: string;
}
export interface Lines {
  from: number;
  to: number;
}

const setShown = StateEffect.define<Shown>(),
  setChosen = StateEffect.define<{ chosen: Lines | null; at: Here | null }>(),
  setFault = StateEffect.define<number | null>();

class Beside extends WidgetType {
  constructor(
    readonly mark: LineMark,
    readonly isAbove: boolean,
    readonly slate: Shown["slate"],
  ) {
    super();
  }
  override eq(other: Beside) {
    const { mark, isAbove } = this;
    return (
      other.isAbove === isAbove &&
      other.mark.slate === mark.slate &&
      other.mark.id === mark.id &&
      other.mark.name === mark.name &&
      other.mark.title === mark.title &&
      other.mark.more === mark.more &&
      other.mark.used === mark.used
    );
  }
  override get estimatedHeight() {
    return this.isAbove ? 26 : -1;
  }
  override ignoreEvent() {
    return false;
  }
  override toDOM() {
    const { id, name, slate, title, more, used } = this.mark;
    const all = document.createElement(this.isAbove ? "div" : "span");
    all.className = "text-mark";
    all.dataset.of = id;
    const sign = slate && this.slate(slate);
    if (sign) all.append(sign);
    for (const [kind, words] of [
      ["name", name && `${name}:`],
      ["title", title],
      ["more", more],
      ["used", used],
    ] as const) {
      if (!words) continue;
      // Between two words for who hears them.
      all.append(" ");
      const one = all.appendChild(document.createElement("span"));
      one.className = `text-mark-${kind}`;
      one.textContent = words;
    }
    all.title = [[title, more].filter(Boolean).join(" "), used]
      .filter(Boolean)
      .join(", ");
    return all;
  }
}

/** The line, near where a declaration begins, that has its name, and where. */
function whereNamed(
  doc: Text,
  { name, line, endLine }: Shown["names"][number],
): { line: number; from: number } | null {
  const last = Math.min(endLine, line + 8, doc.lines);
  for (let at = line; at <= last; at++) {
    const { text, from } = doc.line(at),
      [found] = placesOf(text, name);
    if (found !== undefined) return { line: at, from: from + found };
  }
  return null;
}

const strong = Decoration.mark({ class: "text-name" });
function decorated(
  { doc }: EditorState,
  { marks, names, isAbove, slate }: Shown,
): DecorationSet {
  const all: Range<Decoration>[] = [],
    heads = new Map<number, number>();
  for (const one of names) {
    const at = one.line <= doc.lines && whereNamed(doc, one);
    if (!at) continue;
    if (at.line !== one.line && !heads.has(one.line))
      heads.set(one.line, at.line);
    all.push(strong.range(at.from, at.from + one.name.length));
  }
  for (const mark of marks) {
    const line = heads.get(mark.line) ?? mark.line;
    if (line > doc.lines) continue;
    const { from, to } = doc.line(line),
      widget = new Beside(mark, isAbove, slate);
    all.push(
      isAbove
        ? Decoration.widget({ widget, block: true, side: -1 }).range(from)
        : Decoration.widget({ widget, side: 1 }).range(to),
    );
  }
  return Decoration.set(all, true);
}
/** Marks of one text are not of the next. */
const kept = <T>(
  effect: StateEffectType<T>,
  draw: (state: EditorState, value: T) => DecorationSet,
) =>
  StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, tr) {
      if (tr.docChanged) value = Decoration.none;
      for (const one of tr.effects)
        if (one.is(effect)) value = draw(tr.state, one.value);
      return value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
const lineOf = (state: EditorState, line: number, name: string) =>
  line >= 1 && line <= state.doc.lines
    ? [Decoration.line({ class: name }).range(state.doc.line(line).from)]
    : [];

const here = Decoration.mark({ class: "text-here" });
function hereOf(state: EditorState, { line, name }: Here) {
  const all: Range<Decoration>[] = lineOf(state, line, "text-at");
  const at =
    name && all.length
      ? whereNamed(state.doc, { name, line, endLine: line })
      : null;
  if (name && at) all.push(here.range(at.from, at.from + name.length));
  return all;
}

/** The words end at the edge of the window, or are left out. */
const least = 120;
const fits = ViewPlugin.define((view) => {
  const measure = {
    key: "text-marks",
    read: () => {
      const edge = view.scrollDOM.getBoundingClientRect().right;
      return [
        ...view.contentDOM.querySelectorAll<HTMLElement>(".text-mark"),
      ].map((mark) => {
        const line = mark.previousSibling,
          range = document.createRange();
        // From the end of the words, wherever the mark was moved to.
        if (line) range.selectNode(line);
        else range.selectNodeContents(mark);
        const start =
          mark.tagName === "DIV"
            ? mark.getBoundingClientRect().left
            : range.getBoundingClientRect().right + 32;
        return { mark, room: Math.floor(edge - start - 12) };
      });
    },
    write: (found: { mark: HTMLElement; room: number }[]) => {
      for (const { mark, room } of found) {
        mark.style.maxWidth = `${Math.max(room, 16)}px`;
        mark.classList.toggle("alone", room < least);
        // A line that goes on beyond the edge has it at the edge.
        mark.style.translate = room < 16 ? `${room - 16}px` : "";
      }
    },
  };
  const again = () => view.requestMeasure(measure);
  view.scrollDOM.addEventListener("scroll", again, { passive: true });
  again();
  return {
    update: again,
    destroy: () => view.scrollDOM.removeEventListener("scroll", again),
  };
});

export const textMarks: Extension = [
  kept(setShown, decorated),
  kept(setChosen, (state, { chosen, at }) =>
    Decoration.set(
      [
        ...(chosen
          ? Array.from(
              {
                length: Math.min(chosen.to, state.doc.lines) - chosen.from + 1,
              },
              (_, i) => lineOf(state, chosen.from + i, "text-chosen"),
            ).flat()
          : []),
        ...(at === null ? [] : hereOf(state, at)),
      ],
      true,
    ),
  ),
  kept(setFault, (state, line) =>
    line === null
      ? Decoration.none
      : // One at the end of the text is in its last line.
        Decoration.set(
          lineOf(state, Math.min(line, state.doc.lines), "text-fault"),
        ),
  ),
  fits,
];
export const showMarks = (view: EditorView, shown: Shown) =>
  view.dispatch({ effects: setShown.of(shown) });
/** The lines of what is chosen, and the one that one has come to. */
export const showChosen = (
  view: EditorView,
  chosen: Lines | null,
  at: Here | null,
) => view.dispatch({ effects: setChosen.of({ chosen, at }) });
export const showFault = (view: EditorView, line: number | null) =>
  view.dispatch({ effects: setFault.of(line) });
