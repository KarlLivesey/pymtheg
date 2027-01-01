// SPDX-License-Identifier: MIT
// What a check found, at its line: the words are underlined and a sign stands
// in the margin. Under its line each fault is told in a few words, and the one
// that is gone to opens there whole. A mark goes with its text while one types,
// and turns grey once its line is another.
import {
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Range,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  GutterMarker,
  WidgetType,
  gutter,
  keymap,
  lineNumbers,
  type BlockInfo,
  type DecorationSet,
} from "@codemirror/view";
import { invertedEffects } from "@codemirror/commands";
import type { Report } from "../../src/reporting/report";
import type { Finding } from "../../src/shared/finding";

/** A finding where the editor has its text. */
export interface Fault {
  finding: Finding;
  /** The one it is from: a message outlives it while one types. */
  report: Report;
  /** What it is, in a few words. */
  title: string;
  from: number;
  to: number;
}
const titleOf = ({ title }: Fault) => title;
export const isError = ({ finding }: Fault) => finding.severity === "error";
/** As a screen reader says it: the shape and the colour say it to the eye. */
const said = ({ finding }: Fault) =>
  `${finding.severity === "error" ? "Fault" : "Worth a look"}: ${finding.message}`;

const setFaults = StateEffect.define<readonly Fault[]>();
const openMessage = StateEffect.define<{ fault: Fault; host: HTMLElement }>();
const closeMessage = StateEffect.define<null>();
/** The open message is of this fault, which a later check found. */
const keepMessage = StateEffect.define<Fault>();
/** Undo and redo put the message where it stood, with the text. */
const returnMessage = StateEffect.define<
  Pick<Open, "from" | "to" | "host" | "isGone">
>({
  map: (value, changes) => ({
    ...value,
    from: changes.mapPos(value.from),
    to: changes.mapPos(value.to),
  }),
});

/** The message is React's (FaultMessage.tsx), drawn into `host`. */
class Message extends WidgetType {
  constructor(readonly host: HTMLElement) {
    super();
  }
  override eq(other: Message) {
    return other.host === this.host;
  }
  toDOM() {
    return this.host;
  }
  override ignoreEvent() {
    return true;
  }
}
/** The fault of the open message, with the place its words have now: the
 * message stands under that line, wherever it goes. */
interface Open extends Fault {
  host: HTMLElement;
  /** Its line is another since the check. */
  isOld: boolean;
  /** All its words were deleted. */
  isGone: boolean;
}
interface Marks {
  marks: DecorationSet;
  open: Open | null;
}
const none: Marks = { marks: Decoration.none, open: null };

const kindOf = (fault: Fault) => (isError(fault) ? "fault" : "look");
const mark = (fault: Fault, isOld = false) =>
  Decoration.mark({
    fault,
    isOld,
    class: `fault-mark ${isOld ? "old" : kindOf(fault)}`,
    ...(isOld ? {} : { attributes: { "aria-description": said(fault) } }),
  });
const faultOf = (value: Decoration) => (value.spec as { fault: Fault }).fault;
const isOld = (value: Decoration) => (value.spec as { isOld: boolean }).isOld;

/** The words of a finding on its first line; one letter where it names a
 * place between two. */
function within({ doc }: EditorState, { from, to }: Fault) {
  const line = doc.lineAt(Math.min(from, doc.length));
  const end = Math.min(Math.max(to, from + 1), line.to);
  const start = Math.min(from, line.to);
  return end > start
    ? { from: start, to: end }
    : { from: Math.max(line.from, start - 1), to: start };
}

/** What replaces its words, or is put where all of them were deleted, stands
 * in their place. */
function carried(open: Open, tr: Transaction): Open {
  const hadWords = open.isGone || open.from < open.to;
  let from = tr.changes.mapPos(open.from, open.isGone ? -1 : 1),
    to = tr.changes.mapPos(open.to, open.isGone || !hadWords ? 1 : -1),
    { isOld } = open;
  tr.changes.iterChanges((oldFrom, oldTo, start, end) => {
    if (oldFrom >= open.to || oldTo <= open.from) return;
    from = Math.min(from, start);
    to = Math.max(to, end);
  });
  const line = tr.state.doc.lineAt(from);
  tr.changes.iterChangedRanges((_, __, start, end) => {
    if (start <= line.to && end >= line.from) isOld = true;
  });
  to = Math.max(from, Math.min(to, line.to));
  const isGone = hadWords && from === to;
  return { ...open, from, to, isOld: isOld || isGone, isGone };
}
/** What a line has, in a few words: a press opens it. One for a line, however
 * many it has; the first says what, and how many there are besides. */
class Brief extends WidgetType {
  constructor(
    readonly words: string,
    readonly more: number,
    readonly isOld: boolean,
    readonly at: number,
    readonly onOpen: (at: number, view: EditorView) => void,
  ) {
    super();
  }
  override eq(other: Brief) {
    return (
      other.words === this.words &&
      other.more === this.more &&
      other.isOld === this.isOld &&
      other.at === this.at
    );
  }
  toDOM(view: EditorView) {
    const room = document.createElement("div"),
      brief = document.createElement("button");
    room.className = "fault-room";
    brief.type = "button";
    brief.className = `fault-brief ${this.isOld ? "old" : "fault"}`;
    brief.textContent = this.more
      ? `${this.words}, and ${this.more} more`
      : this.words;
    brief.title = "What it is about";
    brief.setAttribute(
      "aria-label",
      `Fault in line ${view.state.doc.lineAt(this.at).number}: ${brief.textContent}`,
    );
    brief.addEventListener("click", () => this.onOpen(this.at, view));
    room.append(brief);
    return room;
  }
  override get estimatedHeight() {
    return 26;
  }
  override ignoreEvent() {
    return true;
  }
}
/** Lines apart from one another by less than this have only their signs: words
 * under each would pull the text apart. */
const apart = 3;
/** Under each line with a fault, but for that of the open message. */
function briefs(
  state: EditorState,
  onOpen: (at: number, view: EditorView) => void,
) {
  const { marks, open } = state.field(field),
    lines = new Map<
      number,
      { from: number; to: number; all: Fault[]; isOld: boolean }
    >();
  marks.between(0, state.doc.length, (from, _to, one) => {
    const fault = faultOf(one);
    if (!isError(fault)) return;
    const line = state.doc.lineAt(from),
      known = lines.get(line.number);
    if (known) known.all.push(fault);
    else
      lines.set(line.number, {
        ...{ from, to: line.to, all: [fault], isOld: isOld(one) },
      });
  });
  const numbers = [...lines.keys()].sort((a, b) => a - b),
    openAt = open && state.doc.lineAt(open.from).number;
  return Decoration.set(
    numbers.flatMap((number, i) => {
      const isCrowded =
        number - (numbers[i - 1] ?? -apart) < apart ||
        (numbers[i + 1] ?? Infinity) - number < apart;
      if (number === openAt || isCrowded) return [];
      const { from, to, all, isOld } = lines.get(number)!;
      return [
        Decoration.widget({
          widget: new Brief(
            titleOf(all[0]!),
            all.length - 1,
            isOld,
            from,
            onOpen,
          ),
          block: true,
          side: 1,
        }).range(to),
      ];
    }),
  );
}
const messageUnder = ({ doc }: EditorState, { from, host }: Open) =>
  Decoration.set([
    Decoration.widget({
      widget: new Message(host),
      block: true,
      side: 1,
    }).range(doc.lineAt(from).to),
  ]);

/** One mark for each, but for what is worth a look where something is to put
 * right: two lines under the same words say nothing. */
function marksOf(state: EditorState, faults: readonly Fault[]) {
  const all = faults
      .map((fault) => ({ fault, ...within(state, fault) }))
      .filter(({ from, to }) => to > from),
    wrong = all.filter(({ fault }) => isError(fault));
  return all
    .filter(
      (one) =>
        isError(one.fault) ||
        !wrong.some(({ from, to }) => one.from < to && one.to > from),
    )
    .map(({ fault, from, to }) => mark(fault).range(from, to));
}
const field = StateField.define<Marks>({
  create: () => none,
  update(value, tr) {
    let { marks, open } = value;
    if (tr.docChanged) {
      marks = marks.map(tr.changes);
      open &&= carried(open, tr);
      tr.changes.iterChangedRanges((_, __, from, to) => {
        const first = tr.state.doc.lineAt(from).from,
          last = tr.state.doc.lineAt(to).to;
        const changed: Range<Decoration>[] = [];
        marks.between(first, last, (at, end, one) => {
          if (!isOld(one))
            changed.push(mark(faultOf(one), true).range(at, end));
        });
        if (changed.length)
          marks = marks.update({
            filterFrom: first,
            filterTo: last,
            filter: (_at, _end, one) => isOld(one),
            add: changed,
            sort: true,
          });
      });
    }
    for (const effect of tr.effects) {
      if (effect.is(setFaults))
        marks = Decoration.set(marksOf(tr.state, effect.value), true);
      if (effect.is(closeMessage)) open = null;
      if (effect.is(openMessage)) {
        const { fault, host } = effect.value;
        open = {
          ...fault,
          ...within(tr.state, fault),
          host,
          isOld: false,
          isGone: false,
        };
      }
      if (effect.is(returnMessage) && open?.host === effect.value.host)
        open = { ...open, ...effect.value };
      if (effect.is(keepMessage) && open)
        open = {
          ...open,
          ...effect.value,
          ...within(tr.state, effect.value),
          isOld: false,
          isGone: false,
        };
    }
    return marks === value.marks && open === value.open
      ? value
      : { marks, open };
  },
  provide: (self) => [
    EditorView.decorations.from(self, ({ marks }) => marks),
    EditorView.decorations.compute([self], (state) => {
      const { open } = state.field(self);
      return open ? messageUnder(state, open) : Decoration.none;
    }),
  ],
});

class Sign extends GutterMarker {
  constructor(readonly kind: string) {
    super();
  }
  override eq(other: Sign) {
    return other.kind === this.kind;
  }
  override toDOM() {
    const sign = document.createElement("span");
    sign.className = `fault-sign ${this.kind}`;
    return sign;
  }
}
const signs = {
  fault: new Sign("fault"),
  look: new Sign("look"),
};
const oldSigns = {
  fault: new Sign("fault old"),
  look: new Sign("look old"),
};
/** The findings of the line at `from`, where its text is now, faults first. */
function onLine(state: EditorState, from: number) {
  const found: { fault: Fault; isOld: boolean }[] = [];
  state
    .field(field)
    .marks.between(from, state.doc.lineAt(from).to, (at, to, one) => {
      found.push({
        fault: { ...faultOf(one), from: at, to },
        isOld: isOld(one),
      });
    });
  return found.sort((a, b) => +isError(b.fault) - +isError(a.fault));
}

/** The next one from a place whose line is as it was checked, or the one
 * before; after the last comes the first. */
export function faultFrom(state: EditorState, at: number, backwards: boolean) {
  const all: Fault[] = [];
  const { marks } = state.field(field);
  marks.between(0, state.doc.length, (from, to, one) => {
    if (!isOld(one)) all.push({ ...faultOf(one), from, to });
  });
  // What is to put right first, then what is worth a look.
  const faults = all.filter(isError),
    known = [...faults, ...all.filter((one) => !isError(one))],
    now = known.findIndex(({ from }) => from === at);
  if (now >= 0) return known.at((now + (backwards ? -1 : 1)) % known.length);
  const first = faults.length ? faults : known;
  return backwards
    ? (first.findLast(({ from }) => from < at) ?? first.at(-1))
    : (first.find(({ from }) => from > at) ?? first[0]);
}

/** What was found at a place, in words, for a tooltip. */
export function foundAt(state: EditorState, position: number) {
  const words: string[] = [];
  state.field(field).marks.between(position, position, (_, __, one) => {
    if (!isOld(one)) words.push(faultOf(one).finding.message);
  });
  return words.join("\n");
}

/** The message that is open, for React to draw. */
export interface OpenMessage {
  finding: Finding;
  report: Report;
  host: HTMLElement;
  /** As its mark: `old` once its line is edited, `mended` when its words are
   * gone or a later check did not find it there. */
  state: "now" | "old" | "mended";
}
export function openMessages() {
  let now: OpenMessage | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => now,
    set: (next: OpenMessage | null) => {
      now = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
export type OpenMessages = ReturnType<typeof openMessages>;

/** With the line numbers, as a sign and its number are pressed alike:
 * `onGo` gets the fault, the next one of the line each time. */
export function faultMarks(
  onGo: (fault: Fault, view: EditorView) => void,
  messages: OpenMessages,
): Extension {
  const domEventHandlers = {
    mousedown(view: EditorView, line: BlockInfo, event: Event) {
      const found = onLine(view.state, line.from).filter((one) => !one.isOld);
      if (!found.length) return false;
      event.preventDefault();
      const { open } = view.state.field(field);
      const at = found.findIndex(
        ({ fault }) => fault.finding === open?.finding,
      );
      onGo(found[(at + 1) % found.length]!.fault, view);
      return true;
    },
  };
  const goTo = (at: number, view: EditorView) => {
    const [first] = onLine(view.state, view.state.doc.lineAt(at).from);
    if (first) onGo(first.fault, view);
  };
  return [
    field,
    EditorView.decorations.compute([field], (state) => briefs(state, goTo)),
    lineNumbers({ domEventHandlers }),
    gutter({
      class: "fault-signs",
      lineMarker(view, line) {
        const [first] = onLine(view.state, line.from);
        return first
          ? (first.isOld ? oldSigns : signs)[kindOf(first.fault)]
          : null;
      },
      lineMarkerChange: (update) =>
        update.startState.field(field).marks !==
        update.state.field(field).marks,
      initialSpacer: () => signs.look,
      domEventHandlers,
    }),
    // The message says what the state knows: it is drawn outside of it.
    invertedEffects.of(({ docChanged, startState }) => {
      const { open } = startState.field(field);
      if (!docChanged || !open) return [];
      const { from, to, host, isGone } = open;
      return [returnMessage.of({ from, to, host, isGone })];
    }),
    EditorView.updateListener.of(({ docChanged, startState, state }) => {
      const now = messages.get(),
        { open } = state.field(field);
      if (!docChanged || !now || !open?.isOld) return;
      const next = open.isGone ? "mended" : "old";
      // What a check found mended stays so; words put back are to be checked.
      const isMended =
        now.state === "mended" && !startState.field(field).open?.isGone;
      if (now.state !== next && !isMended)
        messages.set({ ...now, state: next });
    }),
    keymap.of([
      {
        key: "Escape",
        run: (view) => {
          if (!messages.get()) return false;
          hideMessage(view, messages);
          return true;
        },
      },
    ]),
  ];
}

/** Notes the height at which the caret's line is seen, for a change above it:
 * what is given back puts it there again. Undefined where it is not seen, or
 * nobody is at it. */
export function steadyLine(view: EditorView) {
  const { head } = view.state.selection.main,
    before = view.hasFocus ? view.coordsAtPos(head) : null,
    box = view.scrollDOM.getBoundingClientRect();
  if (!before || before.bottom < box.top || before.top > box.bottom) return;
  return () => {
    const after = view.coordsAtPos(view.state.selection.main.head);
    if (after) view.scrollDOM.scrollTop += after.top - before.top;
  };
}
export const showFaults = (view: EditorView, faults: readonly Fault[]) =>
  view.dispatch({ effects: setFaults.of(faults) });
export function hideMessage(view: EditorView, messages: OpenMessages) {
  view.dispatch({ effects: closeMessage.of(null) });
  messages.set(null);
}
/** After a check: the open message is of the fault this check found by the same
 * rule at the same place, whatever other lines have; else it is mended. */
export function keepOrMend(
  view: EditorView,
  messages: OpenMessages,
  faults: readonly Fault[],
) {
  const now = messages.get(),
    { open } = view.state.field(field);
  if (!now || !open) return;
  const there = faults.filter((fault) => {
    if (open.isGone || fault.finding.code !== now.finding.code) return false;
    const { from, to } = within(view.state, fault);
    // An empty line has no words that could overlap.
    return from === to || open.from === open.to
      ? from <= open.to && to >= open.from
      : from < open.to && to > open.from;
  });
  const again =
    there.find(({ finding }) => finding.message === now.finding.message) ??
    there[0];
  if (!again) return messages.set({ ...now, state: "mended" });
  const { finding, report } = again;
  view.dispatch({ effects: keepMessage.of(again) });
  messages.set({ ...now, finding, report, state: "now" });
}
/** Opens the message of a fault under its line, and brings it into view. */
export function showMessage(
  view: EditorView,
  messages: OpenMessages,
  fault: Fault,
) {
  const host = document.createElement("div");
  host.className = "fault-room";
  const { finding, report } = fault;
  messages.set({ finding, report, host, state: "now" });
  view.dispatch({
    effects: [
      openMessage.of({ fault, host }),
      EditorView.scrollIntoView(Math.min(fault.from, view.state.doc.length), {
        y: "nearest",
        yMargin: 60,
      }),
    ],
  });
}
