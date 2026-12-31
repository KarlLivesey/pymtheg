// SPDX-License-Identifier: MIT
// How a folder of the code stands, in words.
import type {
  FolderEntry,
  FolderPage,
  FolderRecords,
} from "../../../src/shared/code-folder";
import { capital, few } from "../../../src/shared/project-sentence";
import { FOLDER_PAGE_SIZE } from "../../../src/shared/graph-pages";
import { countLooks, type IsYours } from "../plan/slates";
import { counted } from "./tie-words";

const nameOf = (dir: string) => dir.slice(dir.lastIndexOf("/") + 1);

/** What it is called: at the top, as the project is. */
export const calledIn = (dir: string, project: string) =>
  dir ? `${nameOf(dir)}/` : project || "The project";
/** How large it is. */
export const holdsInWords = ({ files, folders }: FolderPage): string =>
  files
    ? `${counted(files, "file")}${folders ? ` in ${counted(folders, "folder")}` : ""}.`
    : "No code that Studio reads.";

/** Below it, where there is more to say. */
export function besideInWords({
  hasPlan,
  early,
  records,
  files,
}: FolderPage): string {
  if (early && files)
    return "The code is being read for the first time. Who uses what, and what the plan has here, is known after that.";
  return hasPlan && files && !records.total
    ? "None of it is in the plan yet."
    : "";
}

/** How many records have come apart from their code. */
export const differing = ({ counts }: FolderRecords) =>
  counts.reduce((sum, { drift, count }) => sum + (drift ? count : 0), 0);
export function differInWords({ records }: FolderPage): string {
  const n = differing(records);
  if (!n) return "";
  return n === records.total
    ? n === 1
      ? "It and its code differ."
      : "All of them differ from their code."
    : `${capital(few(n, "of them differs", "of them differ"))} from ${n === 1 ? "its" : "their"} code.`;
}

/** What there is of each: only where not all of it is there at once, and has an
 * order. */
export function amountInWords({ total, folders }: FolderPage): string | null {
  if (total <= FOLDER_PAGE_SIZE) return null;
  const files = total - folders;
  return `${[
    ...(folders ? [counted(folders, "folder")] : []),
    ...(files ? [counted(files, "file")] : []),
  ].join(" and ")} in it.`;
}

/** As it is called in the folder it is in. */
export const nameIn = (dir: string, { path, type }: FolderEntry) =>
  under(dir, path) + (type === "dir" ? "/" : "");
const under = (dir: string, path: string) =>
  dir && path.startsWith(dir + "/") ? path.slice(dir.length + 1) : path;
/** As one calls a place from there: what stands beside the folder has no need of
 * the way to both. */
const from = (dir: string, path: string) =>
  under(dir.slice(0, Math.max(0, dir.lastIndexOf("/"))), under(dir, path));

export const sizeOf = ({ type, files, symbols }: FolderEntry) =>
  type === "dir" ? counted(files, "file") : counted(symbols, "name");

export function usedInWords(
  dir: string,
  { usedBy, usedByTotal }: FolderEntry,
): string {
  if (!usedBy.length) return "";
  const names = usedBy.map(({ path }) => from(dir, path)),
    more = usedByTotal - names.length;
  return `used by ${names.join(", ")}${more > 0 ? ` and ${more.toLocaleString("en")} more` : ""}`;
}

/** How many of them wait for whoever looks. */
export function waitInWords(
  { counts }: FolderRecords,
  isYours: IsYours,
): string {
  const { waits } = countLooks(counts, isYours);
  if (!waits) return "";
  const answers = new Set(
    counts.flatMap(
      ({ waitsForAnswers }) => waitsForAnswers?.filter(isYours) ?? [],
    ),
  ).size;
  return `${capital(few(waits, "waits", "wait"))} for ${few(answers, "answer", "answers")} from you.`;
}
