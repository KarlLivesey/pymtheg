// SPDX-License-Identifier: MIT
/** What the plan, the code and the talk say of a thing that a report names:
 * each is held against them on its own, whatever the line says of it. */
import { feedbackNamed } from "./feedback-read.js";
import { projectText } from "./line-by-words.js";
import { bare } from "./plan-records-read.js";
import { statusKinds } from "./plan-status.js";
import { PlanVersionError } from "./plan-versions.js";
import { feedbackName } from "./question-talk-files.js";
import { findQuestion, resting, type Reading } from "./questions-read.js";

export type HeldState =
  | "built"
  /** Built, and its code is another than when it was linked. */
  | "code-changed"
  | "not-built"
  /** It was built, and its code is gone, or cannot be checked. */
  | "code-gone"
  /** The code was never read. */
  | "not-known"
  /** A record that needs no code: its status says it. */
  | "status"
  | "answered"
  | "not-answered"
  | "resolved"
  /** An agent says so, and nobody has agreed. */
  | "claimed"
  | "open"
  /** A file. */
  | "there"
  /** Neither a record of this plan nor a file here. */
  | "absent";
export interface Held {
  state: HeldState;
  /** Of a record. */
  title?: string;
  status?: string;
  /** Who answered, resolved or claims it. */
  by?: string;
}

const settled = new Set(["accepted", "implemented", "reviewed"]);
/** Whether something can be called done that stands so. What is not known does
 * not speak against it. */
export const isDone = ({ state, status = "" }: Held): boolean =>
  state === "status"
    ? settled.has(status)
    : !["not-built", "code-gone", "not-answered", "open", "absent"].includes(
        state,
      );

const orNotThere = <T>(find: () => T): T | undefined => {
  try {
    return find();
  } catch (error) {
    if (error instanceof PlanVersionError) return undefined;
    throw error;
  }
};
function questionHeld(now: Reading, id: string): Held | undefined {
  const one = orNotThere(() => findQuestion(now, id));
  if (!one) return undefined;
  const { stands, answer, record } = one,
    { title } = record;
  if (stands === "answered")
    return {
      state: "answered",
      title,
      ...(answer?.by ? { by: answer.by.name } : {}),
    };
  return stands === "waits"
    ? { state: "not-answered", title }
    : { state: "status", title, status: "set aside" };
}
function feedbackHeld(now: Reading, id: string): Held | undefined {
  const one = orNotThere(() => feedbackNamed(now.root, id));
  if (!one) return undefined;
  const { title, resolved } = one;
  return resolved
    ? {
        state: resolved.isClaim ? "claimed" : "resolved",
        title,
        by: resolved.by.name,
      }
    : { state: "open", title };
}
function recordHeld(now: Reading, id: string): Held {
  const { title, kind } = now.plan.records.record(id)!,
    { code } = now,
    state = resting(now, [id])[0]?.state ?? "";
  if (state === "built")
    return {
      state: code?.linksOf(id).some((link) => link.state === "changed")
        ? "code-changed"
        : "built",
      title,
    };
  // Without the code, whether there is any for it is not known.
  if (code?.readsCode && !code.graph && code.linksOf(id).length)
    return { state: "not-known", title };
  if (state === "unverified") return { state: "code-gone", title };
  const needsCode =
    statusKinds.has(kind) || state === "planned" || state === "open";
  return needsCode && !["superseded", "dropped", "carried"].includes(state)
    ? { state: "not-built", title }
    : { state: "status", title, status: state };
}

/** What stands behind a name: `R1`, `Q2`, `F-7K3M`, `src/a.ts`, `src/a.ts:40`. */
export function heldNow(now: Reading, given: string): Held {
  const id = bare(given),
    record = now.plan.records.record(id);
  if (record && record.kind !== "question") return recordHeld(now, id);
  const talk = feedbackName.test(id) && !record ? feedbackHeld : questionHeld;
  const found = talk(now, id);
  if (found) return found;
  const path = given.replace(/^\.\//, "").replace(/:\d{1,9}$/, "");
  return !/^\/|\\|\0/.test(path) && projectText(now.root, path) !== undefined
    ? { state: "there" }
    : { state: "absent" };
}
