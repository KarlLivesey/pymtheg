// SPDX-License-Identifier: MIT
// How a folder of the code stands, in words.
import type { FolderEntry, FolderPage } from "../../../src/shared/code-folder";
import { capital, few } from "../../../src/shared/project-sentence";
import { FOLDER_PAGE_SIZE } from "../../../src/shared/graph-pages";
import { counted } from "./tie-words";

const nameOf = (dir: string) => dir.slice(dir.lastIndexOf("/") + 1);

/** The first thing one reads. */
export function folderInWords({
  dir,
  files,
  folders,
  records,
}: FolderPage): string {
  const name = nameOf(dir) || "The project";
  if (records.total)
    return `${name} is built for ${counted(records.total, "record")} of the plan`;
  if (!files) return `${name} has no code that Studio reads`;
  return `${name} has ${counted(files, "file")}${folders ? ` in ${counted(folders, "folder")}` : ""}`;
}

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
export function differInWords({ records }: FolderPage): string {
  const n = records.counts.reduce(
    (sum, { drift, count }) => sum + (drift ? count : 0),
    0,
  );
  if (!n) return "";
  return n === records.total
    ? n === 1
      ? "It and its code differ."
      : "All of them differ from their code."
    : `${capital(few(n, "of them differs", "of them differ"))} from ${n === 1 ? "its" : "their"} code.`;
}

/** What there is of each, where the title says it not: only where not all of
 * it is there at once, and has an order. */
export function amountInWords({
  total,
  folders,
  records,
}: FolderPage): string | null {
  if (total <= FOLDER_PAGE_SIZE) return null;
  const files = total - folders;
  return records.total
    ? `${[
        ...(folders ? [counted(folders, "folder")] : []),
        ...(files ? [counted(files, "file")] : []),
      ].join(" and ")}.`
    : "";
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
