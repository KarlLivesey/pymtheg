// SPDX-License-Identifier: MIT
// What a check found, at its line: the words are underlined, a sign stands in
// the margin, and one message at a time opens under its line. A mark goes with
// its text while one types, and turns grey once its line is another.
import {
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Range,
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
import type { Report } from "../../src/reporting/report";
import type { Finding } from "../../src/shared/identity";

/** A finding where the editor has its text. */
export interface Fault {
  finding: Finding;
  /** The one it is from: a message outlives it while one types. */
  report: Report;
  from: number;
  to: number;
}
export const isError = ({ finding }: Fault) => finding.severity === "error";
/** As a screen reader says it: the shape and the colour say it to the eye. */
const said = ({ finding }: Fault) =>
  `${finding.severity === "error" ? "Fault" : "Worth a look"}: ${finding.message}`;

const setFaults = StateEffect.define<readonly Fault[]>();
const openMessage = StateEffect.define<{ fault: Fault; host: HTMLElement }>();
const closeMessage = StateEffect.define<null>();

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
interface Marks {
  marks: DecorationSet;
  message: DecorationSet;
  open: Fault | null;
}
const none: Marks = {
  marks: Decoration.none,
  message: Decoration.none,
  open: null,
};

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

const field = StateField.define<Marks>({
  create: () => none,
  update(value, tr) {
    let { marks, message, open } = value;
    if (tr.docChanged) {
      marks = marks.map(tr.changes);
      message = message.map(tr.changes);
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
        marks = Decoration.set(
          effect.value.flatMap((fault) => {
            const { from, to } = within(tr.state, fault);
            return to > from ? [mark(fault).range(from, to)] : [];
          }),
          true,
        );
      if (effect.is(closeMessage)) [message, open] = [Decoration.none, null];
      if (effect.is(openMessage)) {
        const { fault, host } = effect.value;
        const { to } = tr.state.doc.lineAt(
          Math.min(fault.from, tr.state.doc.length),
        );
        open = fault;
        message = Decoration.set([
          Decoration.widget({
            widget: new Message(host),
            block: true,
            side: 1,
          }).range(to),
        ]);
      }
    }
    return marks === value.marks &&
      message === value.message &&
      open === value.open
      ? value
      : { marks, message, open };
  },
  provide: (self) => [
    EditorView.decorations.from(self, ({ marks }) => marks),
    EditorView.decorations.from(self, ({ message }) => message),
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
  old: new Sign("old"),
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
  /** A later check did not find it any more. */
  isMended: boolean;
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
  return [
    field,
    lineNumbers({ domEventHandlers }),
    gutter({
      class: "fault-signs",
      lineMarker(view, line) {
        const [first] = onLine(view.state, line.from);
        return first ? signs[first.isOld ? "old" : kindOf(first.fault)] : null;
      },
      lineMarkerChange: (update) =>
        update.startState.field(field).marks !==
        update.state.field(field).marks,
      initialSpacer: () => signs.look,
      domEventHandlers,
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

export const showFaults = (view: EditorView, faults: readonly Fault[]) =>
  view.dispatch({ effects: setFaults.of(faults) });
export function hideMessage(view: EditorView, messages: OpenMessages) {
  view.dispatch({ effects: closeMessage.of(null) });
  messages.set(null);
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
  messages.set({ finding, report, host, isMended: false });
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
