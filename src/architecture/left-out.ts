// SPDX-License-Identifier: MIT
/** What Git's ignore rules leave out of what is meant to go along with the
 * project. No Git is started. */
import { relative, sep } from "node:path";
import { decideEntry, loadSourceFilter } from "../graph/source-filter.js";
import { workTreeRoot } from "../shared/git-folders.js";
import type { LeftOut } from "../shared/left-out.js";
import { designFolder } from "../storage/layout.js";

/** Asks from the work tree's root down: a rule can name a folder that the
 * project itself lies in. */
function rulesOf(root: string) {
  const top = workTreeRoot(root) ?? root,
    filter = loadSourceFilter(top),
    above = relative(top, root).split(sep).join("/"),
    prefix = above && `${above}/`;
  /** The outermost part of a path that they leave out, as the project names
   * it, or as the work tree does where it lies above the project. */
  const leftOut = (path: string, isFolder = false) => {
    const parts = `${prefix}${path}`.split("/"),
      found = parts
        .map((_, index) => parts.slice(0, index + 1).join("/"))
        .find(
          (part, index) =>
            decideEntry(
              filter,
              part,
              isFolder || index < parts.length - 1,
              false,
            ).ignored,
        );
    return found?.startsWith(prefix) ? found.slice(prefix.length) : found;
  };
  return {
    leftOut,
    /** Git has some of it already, and takes what changes in that. */
    isKnown: (folder: string) => filter.trackedFolders.has(prefix + folder),
  };
}

/** The outermost part of a new file's path that the rules leave out;
 * undefined where Git would take the file. */
export const leftOutAt = (root: string, path: string): string | undefined =>
  rulesOf(root).leftOut(path);

const id = "00000000-0000-4000-8000-000000000000";
/** A file of each sort that a design is written in (design-text.ts). A
 * question or an answer is written in several of them. */
const sorts = [
  "documents/document.md",
  "plan/document.json",
  "plan/order",
  "plan/records/Q1.json",
  "plan/records/Q1-answer.json",
  "plan/records/R1.json",
  "versions/1/version.json",
  "versions/1/entries/Q1.json",
  `links/${id}.json`,
  `history/${id}.json`,
  `talk/${id}/20260101T000000000Z-000000000000.json`,
  `talk/${id}/start.json`,
];
/** What they leave out of this project's design. */
export function designLeftOut(root: string): LeftOut | undefined {
  const { leftOut, isKnown } = rulesOf(root),
    whole = leftOut(designFolder, true);
  if (whole !== undefined)
    return isKnown(designFolder) ? { parts: [whole] } : { all: whole };
  const parts = new Set(
    sorts.flatMap((path) => leftOut(`${designFolder}/${path}`) ?? []),
  );
  return parts.size ? { parts: [...parts] } : undefined;
}
