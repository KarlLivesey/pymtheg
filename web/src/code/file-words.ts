// SPDX-License-Identifier: MIT
// How a file of the code stands, in words.
import type {
  FileText,
  NameInFile,
  NamesOfFile,
} from "../../../src/shared/code-file";
import type { Uses } from "../../../src/graph/uses";
import { withArticle } from "../../../src/shared/project-sentence";
import { basename } from "../app-helpers";
import { counted } from "./tie-words";

/** The first thing one reads, and the end of it that can be left out. */
export function fileInWords(
  { path, text }: FileText,
  names: NamesOfFile | undefined,
): [words: string, rest: string] {
  const name = basename(path);
  return names?.records.total
    ? [
        `${name} is built for ${counted(names.records.total, "record")}`,
        " of the plan",
      ]
    : [`${name} has ${counted(linesOf(text ?? ""), "line")}`, ""];
}
export const linesOf = (text: string) =>
  text.split("\n").length - (text.endsWith("\n") ? 1 : 0);

/** Below it: who relies on it. */
export function usersInWords({
  early,
  usedBy,
  usedByTotal,
  tests,
}: NamesOfFile): string {
  if (early)
    return "The code is being read for the first time. Who uses it is known after that.";
  const more = usedByTotal - usedBy.length,
    inTests = tests ? counted(tests, "test file") : "";
  if (!usedByTotal)
    return inTests
      ? `Only ${inTests} ${tests === 1 ? "uses" : "use"} it.`
      : "No other file is known to use it.";
  const names = usedBy.map(basename),
    all = [
      ...names,
      ...(more ? [`${more.toLocaleString("en")} more`] : []),
      ...(inTests ? [inTests] : []),
    ];
  return `Used by ${all.slice(0, -1).join(", ")}${all.length > 1 ? " and " : ""}${all.at(-1)}.`;
}

/** Who uses a declaration, beside its line. That something inside another is
 * used there says nothing. */
export function usedInWords({ users, isUsedHere, holder }: NameInFile): string {
  if (users?.first)
    return `used in ${basename(users.first)}${users.files > 1 ? ` and ${(users.files - 1).toLocaleString("en")} more` : ""}`;
  if (users?.tests) return `used in ${counted(users.tests, "test file")}`;
  return isUsedHere && !holder ? "used in this file" : "";
}

/** What leads from the few uses that are shown to the list of all, in words;
 * null where there is no more to see. The list has those in tests by themselves,
 * where there are others. */
export function moreUses(
  { uses, users, tests }: Uses,
  isIn: boolean,
): string | null {
  const total = isIn ? users || tests : users;
  if (total > uses.length) return `Show all ${total.toLocaleString("en")}`;
  const isAllSeen = isIn && uses.every(({ count }) => count === 1);
  return isAllSeen ? null : "Show the lines of code";
}

/** What a declaration is and what a record of it is planned as, where that does
 * not go together. */
export function misfitInWords(
  title: string,
  planned: string,
  kind: string,
): string {
  return `“${title}” is planned as ${withArticle(planned)}, and this is ${withArticle(kind)}. Is it the one you mean?`;
}

/** `Method, lines 16 to 22`. */
export function whatInWords({ kind, line, endLine }: NameInFile): string {
  const lines =
    endLine > line
      ? `lines ${line.toLocaleString("en")} to ${endLine.toLocaleString("en")}`
      : `line ${line.toLocaleString("en")}`;
  return `${kind.slice(0, 1).toUpperCase()}${kind.slice(1)}, ${lines}`;
}
