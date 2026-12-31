// SPDX-License-Identifier: MIT
// What was just done and can be taken back, for all of Studio: a short list,
// the last one first to go. Whoever does something tells it here
// (`tellDone`); the one line that shows it is UndoLine.
import { NoAnswer, NotKnown, NotSent, whyNot } from "../api";
import { countSaving, isAnySaving, onSaving } from "./saving";

export interface Done {
  /** What was done, in words: "Dropped R6". */
  text: string;
  /** Puts back all there was. It fails with the reason when it is refused. */
  undo?: (() => Promise<void>) | undefined;
  /** Where what was done can be seen. */
  look?: (() => void) | undefined;
  /** Whether the place where it was done is on the screen: only there the
   * keyboard takes it back. */
  here: () => boolean;
  /** Puts the focus where it belongs once the line is gone. */
  focus?: (() => void) | undefined;
}
export interface Told extends Done {
  id: number;
  /** Why it is still there although someone took it back. */
  trouble?: string;
  /** When the line lets go of it, on the clock of `performance.now()`. */
  until: number;
}

const shownFor = 10_000;
const most = 20;
let told: readonly Told[] = [];
/** Those that can be shown now: while a change is on its way, none that can be
 * taken back, as it may be about the same. */
let shown: readonly Told[] = [];
let ids = 0;
/** Since when the line is held: nobody is hurried while they read or aim. */
let held: number | null = null;
const listeners = new Set<() => void>();
function set(next: readonly Told[]) {
  told = next;
  shown = isAnySaving()
    ? told.filter(({ undo }) => !undo)
    : told.filter((t) => !isOver(t));
  for (const listener of listeners) listener();
}

export const doneThings = () => shown;
onSaving(() => set(told));
/** Whether its time has passed. */
export const isOver = (done: Told) =>
  held === null && done.until <= performance.now();
export function onDoneThings(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Gives the ID it can be forgotten by. */
export function tellDone(done: Done) {
  const now = performance.now();
  set([
    ...told.filter((t) => t.until > now || held !== null).slice(1 - most),
    { ...done, id: ++ids, until: (held ?? now) + shownFor },
  ]);
  return ids;
}
export function forgetDone(id: number) {
  set(told.filter((t) => t.id !== id));
}
/** Lets go of what has had its time. */
export function forgetOld() {
  if (told.some(isOver)) set(told.filter((t) => !isOver(t)));
}
export function holdDone(hold: boolean) {
  const now = performance.now();
  if (hold) held ??= now;
  else if (held !== null) {
    const waited = now - held;
    held = null;
    set(told.map((t) => ({ ...t, until: t.until + waited })));
  }
}
/** Takes back the last thing done. The one before it shows again. */
export async function takeBack(done: Told) {
  forgetDone(done.id);
  try {
    if (done.undo) await countSaving(done.undo());
  } catch (error) {
    // Nobody can say what came of it: it can be tried again, with its time
    // renewed.
    if (error instanceof NoAnswer) {
      const until = (held ?? performance.now()) + shownFor;
      const trouble =
        error instanceof NotSent
          ? whyNot("Not taken back", error)
          : "It is not known whether that was taken back: Studio did not answer.";
      set([...told, { ...done, trouble, until }]);
      return;
    }
    tellDone({
      text:
        error instanceof NotKnown
          ? `${done.text}. Taken back? ${error.message}`
          : `Not taken back: ${error instanceof Error ? error.message : String(error)}`,
      here: done.here,
      focus: done.focus,
    });
  }
}
