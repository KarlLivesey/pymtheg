// SPDX-License-Identifier: MIT
/** What of a design folder cannot be loaded, and why: merge conflicts, a plan
 * whose order and record files disagree, text that is no design. Promises to
 * change nothing. Needs the folder's texts alone: no store, no lock. */
import {
  type FolderState,
  blankState,
  noManifest,
  scanDesignFolder,
} from "./design-folder.js";
import {
  type DesignText,
  parseDesignText,
  planFileProblems,
} from "./design-text.js";
import { ArchitectureConflict } from "./import-merge.js";

/** The texts of a folder state read with its text. */
export function texts(state: FolderState): DesignText {
  const text: DesignText = new Map();
  for (const [path, file] of state) text.set(path, file.text!);
  return text;
}

/** Whether a design file's text holds Git merge conflict markers. */
export const conflictMarked = (text: string) =>
  /^<{7}( |$)/m.test(text) && /^>{7}( |$)/m.test(text);

/** Refuses, changing nothing, a folder whose plan order and record files
 * disagree: loading it would drop a record, and writing over it delete one. */
export function refuseInconsistentPlan(text: DesignText) {
  const problems = planFileProblems(text);
  if (problems.length)
    throw new ArchitectureConflict(
      `The plan in .pymtheg/design/ is inconsistent: ${problems.slice(0, 20).join("; ")}${problems.length > 20 ? `; and ${problems.length - 20} more` : ""}. Nothing was changed; fix the folder and run the command again.`,
    );
}

/** Files holding Git's conflict markers: a line starting `<<<<<<< ` and a
 * line starting `>>>>>>> ` (`=======` alone is also a Markdown underline). */
function conflictedFiles(text: DesignText) {
  return [...text]
    .filter(([, content]) => conflictMarked(content))
    .map(([path]) => path)
    .sort();
}

/** Refuses, changing nothing, a folder with merge conflicts or an
 * inconsistent plan. */
export function refuseUnloadable(text: DesignText) {
  refuseConflicted(text);
  refuseInconsistentPlan(text);
}

export function refuseConflicted(text: DesignText) {
  const conflicted = conflictedFiles(text);
  if (conflicted.length)
    throw new ArchitectureConflict(
      `Git merge conflicts in .pymtheg/design/: ${conflicted.slice(0, 20).join(", ")}${conflicted.length > 20 ? ` and ${conflicted.length - 20} more` : ""}. Resolve them and take out Git's marks.${conflicted.some((path) => path.startsWith("plan/records/")) ? " If these are two different new records, give one of them another ID: taking one side drops the other." : ""} Nothing was changed.`,
    );
}

/** Checks the design folder as a command's load does, writing nothing.
 * Returns its file count, 0 when there is no design in it; throws what
 * loading would refuse. */
export function checkDesignText(root: string): number {
  const state = scanDesignFolder(root, noManifest(), true);
  if (!state || blankState(state)) return 0;
  const text = texts(state);
  refuseUnloadable(text);
  parseDesignText(text);
  return text.size;
}
