// SPDX-License-Identifier: MIT
// What one is looking at, for a question about it: a record of the plan, or a
// file with the line one is in.
import type { Ask } from "../../../src/architecture/question";
import type { WhyPage } from "../../../src/studio/questions-protocol";
import { readAddress } from "../address";
import { recordId, shownRecordId } from "../display";

export type AskedAbout = NonNullable<Ask["about"]>[number];

export function aboutHere(
  /** The design in the editor, from the project's root. */
  design: string,
  /** As it is saved; null while it is not: its lines are others there. */
  text: string | null,
  cursor: number,
): AskedAbout | null {
  const here = readAddress(location.hash);
  if (here?.view === "plan" && here.record?.startsWith("plan:"))
    return { of: "record", id: recordId(here.record) };
  if (here?.view === "code" && here.file)
    return { of: "file", path: here.file };
  if (here?.view !== "designs" || !design) return null;
  // At its start one is in no line yet.
  if (!cursor || text === null) return { of: "file", path: design };
  const line = text.slice(0, cursor).split("\n").length;
  const words = text.split("\n", line).at(-1)!.trim().slice(0, 500);
  return {
    of: "file",
    path: design,
    line,
    ...(words ? { text: words } : {}),
  };
}

/** The declaration that is chosen in Code, by the graph's ID; else "". */
export function symbolHere(): string {
  const here = readAddress(location.hash);
  const chosen = (here?.view === "code" && here.selected) || "";
  return chosen.startsWith("symbol:") ? chosen : "";
}

/** What a question from an answer to "why" is about; null for words. */
export function aboutOf({ is, about, place }: WhyPage): AskedAbout | null {
  if (is === "record") return { of: "record", id: recordId(about) };
  if (!place) return null;
  const { path, asks } = place;
  return {
    of: "file",
    path,
    ...(asks ? { line: asks.line, text: asks.text } : {}),
  };
}

export const aboutWords = (about: AskedAbout) =>
  about.of === "record"
    ? shownRecordId(about.id)
    : about.path + (about.line ? `, line ${about.line}` : "");
