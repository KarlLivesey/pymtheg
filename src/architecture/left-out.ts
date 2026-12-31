// SPDX-License-Identifier: MIT
/** What Git's ignore rules leave out of what is meant to go along with the
 * project. No Git is started. */
import { decideEntry, loadSourceFilter } from "../graph/source-filter.js";
import { inDesign } from "./question-talk-files.js";

/** The outermost part of a new file's path that the rules leave out;
 * undefined where Git would take the file. */
export function leftOutAt(root: string, path: string): string | undefined {
  const filter = loadSourceFilter(root),
    parts = path.split("/");
  return parts
    .map((_, index) => parts.slice(0, index + 1).join("/"))
    .find((part) => decideEntry(filter, part, part !== path, false).ignored);
}
/** The same of what is said next in this project. */
export const talkLeftOut = (root: string) =>
  leftOutAt(root, `${inDesign}/new/start.json`);
