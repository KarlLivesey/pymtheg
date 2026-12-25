// SPDX-License-Identifier: MIT
/** The design changed in two places since the store and the folder were last
 * the same: a save of this store that the files do not hold yet, and files
 * changed outside. File by file, what only one of them changed is taken as it
 * is; what both changed to something different is a person's to choose, and
 * nothing is changed until then.
 *
 * What the store changed is written into the folder, which is then loaded as
 * any folder changed outside. Stopped at any moment, the next command finds
 * the files already written equal to the store's and goes on from there. */
import { join } from "node:path";
import { designFolder } from "../storage/layout.js";
import {
  changedNextText,
  digestsOfState,
  type NextText,
} from "./design-next.js";
import {
  folderDigest,
  mapDigests,
  readDesignFile,
  type FolderState,
  type Manifest,
} from "./design-folder.js";
import {
  dirty,
  heldPlan,
  meta,
  setMeta,
  tracked,
  trackedForm,
  writing,
  written,
} from "./design-marks.js";
import {
  parseDesignText,
  planFileProblems,
  writeDesignChanges,
  type DesignText,
} from "./design-text.js";
import { ArchitectureConflict } from "./import-merge.js";
import type { ArchitectureStore } from "./store.js";

const orderFile = "plan/order";

/** Which of the two texts of a file goes on: the one Pymtheg saved, or the
 * one in the folder. */
export type Side = "saved" | "files";
/** The side chosen for a file both changed; undefined while none is. */
export type Choose = (path: string) => Side | undefined;

/** The record a design file is of, by its ID; the file's path for any other. */
export function changedName(path: string): string {
  const record =
    /^(?:plan\/records|versions\/[^/]+\/entries)\/(.+)\.json$/.exec(path)?.[1];
  try {
    return record === undefined ? path : decodeURIComponent(record);
  } catch {
    return path;
  }
}

const howToKeep =
  "Ask the person whose design it is which to keep, then run `pymtheg plan keep saved` (what Pymtheg saved) or `pymtheg plan keep files` (what the files say). To choose for each: `pymtheg plan keep saved ID… files ID…`.";

/** Both changed the same files, each its own way: nothing was changed. */
export class DesignChangedTwice extends ArchitectureConflict {
  /** The records, by ID, and the other files, by path. */
  readonly names: readonly string[];
  constructor(readonly paths: readonly string[]) {
    const names = [...new Set(paths.map(changedName))],
      more = names.length - 5;
    super(
      `Two versions of ${names.slice(0, 5).join(", ")}${more > 0 ? ` and ${more.toLocaleString("en")} more` : ""}: Pymtheg saved one, and a pull, a checkout or an editor changed the files in .pymtheg/design/ before it was written there. Both are still there; nothing is saved until one is kept. ${howToKeep}`,
    );
    this.names = names;
  }
}

/** The folder's files with what either changed, each file both changed as
 * chosen. Throws `DesignChangedTwice` for those without a choice. */
function compose(
  base: ReadonlyMap<string, string>,
  mine: NextText,
  theirs: ReadonlyMap<string, string>,
  text: DesignText,
  choose: Choose,
) {
  const both: DesignText = new Map(text),
    twice: string[] = [],
    open: string[] = [];
  const chosen = (path: string) => {
    twice.push(path);
    const side = choose(path);
    if (!side) open.push(path);
    return side === "saved";
  };
  for (const path of new Set([...base.keys(), ...mine.digests.keys()])) {
    const was = base.get(path),
      ours = mine.digests.get(path),
      other = theirs.get(path);
    if (path === orderFile || ours === was || ours === other) continue;
    if (other !== was && !chosen(path)) continue;
    if (ours === undefined) both.delete(path);
    else both.set(path, mine.textOf(path));
  }
  const names = (order: string | undefined) =>
      (order ?? "").split("\n").filter(Boolean),
    folderOrder = names(text.get(orderFile));
  // An order the store did not change is not made: it is the one both had.
  const storeOrder =
    mine.digests.get(orderFile) === base.get(orderFile)
      ? null
      : names(mine.digests.has(orderFile) ? mine.textOf(orderFile) : undefined);
  const present = new Set(
    [...both.keys()].flatMap(
      (path) => /^plan\/records\/(.+)\.json$/.exec(path)?.[1] ?? [],
    ),
  );
  let [lead, follow] = [folderOrder, storeOrder ?? []];
  if (storeOrder && theirs.get(orderFile) === base.get(orderFile))
    [lead, follow] = [storeOrder, folderOrder];
  else if (
    storeOrder &&
    !sameSequence(storeOrder, folderOrder) &&
    chosen(orderFile)
  )
    [lead, follow] = [storeOrder, folderOrder];
  if (open.length) throw new DesignChangedTwice(open.sort());
  const order = ordered(lead, follow, present);
  if (order.join("\n") !== folderOrder.join("\n"))
    both.set(orderFile, order.map((name) => name + "\n").join(""));
  return { both, twice };
}

/** Whether the names both have stand in the same order in both. */
function sameSequence(a: readonly string[], b: readonly string[]) {
  const inA = new Set(a),
    inB = new Set(b);
  return (
    a.filter((name) => inB.has(name)).join("\n") ===
    b.filter((name) => inA.has(name)).join("\n")
  );
}

/** The names `present`, in `lead`'s order; one only `follow` has comes after
 * the one it follows there, one neither has at the end. */
function ordered(
  lead: readonly string[],
  follow: readonly string[],
  present: ReadonlySet<string>,
): string[] {
  const placed = new Set(lead);
  // The names only `follow` has, after each of `lead`; "" before the first.
  const beside = new Map<string, string[]>();
  let after = "";
  for (const name of follow)
    if (placed.has(name)) after = name;
    else beside.set(after, [...(beside.get(after) ?? []), name]);
  const order = ["", ...lead].flatMap((name) => [
    name,
    ...(beside.get(name) ?? []),
  ]);
  return [...new Set([...order, ...present])].filter((name) =>
    present.has(name),
  );
}

/** Makes the folder hold `next` where it holds `now`, unless one of the files
 * concerned was changed outside again. */
async function writeFolder(root: string, now: DesignText, next: DesignText) {
  const top = join(root, designFolder),
    written = [...next.keys()].filter((p) => next.get(p) !== now.get(p)),
    removed = [...now.keys()].filter((p) => !next.has(p));
  const asRead = (path: string) => {
    try {
      return readDesignFile(join(top, path)) === now.get(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return !now.has(path);
    }
  };
  const again = [...written, ...removed].find((path) => !asRead(path));
  if (again !== undefined)
    throw new ArchitectureConflict(
      `The design file ${again} was changed outside Pymtheg again just now. Nothing was changed; run the command again.`,
    );
  await writeDesignChanges(
    root,
    written,
    removed,
    (path) => next.get(path)!,
    () => written,
    false,
    asRead,
  );
}

/**
 * Writes what the store changed into a folder that was changed too, under the
 * design lock, and has `load` load the folder that then holds both. False,
 * with nothing changed, when what the two were last the same as is not known.
 * Refuses, changing nothing, a file both changed that `choose` says nothing
 * of, and a design that would not load.
 *
 * Where the text Pymtheg saved is kept, the folder's own is loaded first: it
 * is then a step in the history, as the saved one is where the folder's is
 * kept.
 */
export async function putTogether(
  store: ArchitectureStore,
  manifest: Manifest,
  seen: readonly string[],
  state: FolderState,
  text: DesignText,
  choose: Choose,
  load: () => Promise<unknown>,
): Promise<boolean> {
  const base = new Map(
    [...manifest].map(([path, file]) => [path, file.digest]),
  );
  if (folderDigest(base) !== meta(store, written)) return false;
  const mine = changedNextText(
      store,
      mapDigests(base),
      meta(store, heldPlan),
      meta(store, tracked) === trackedForm ? seen : null,
    ),
    composed = (side: Choose) =>
      compose(base, mine, digestsOfState(state), text, side);
  const { both, twice } = composed(choose);
  const problem = planFileProblems(both)[0] ?? unreadable(both);
  if (problem)
    throw new ArchitectureConflict(
      `What Pymtheg saved and what a pull, a checkout or an editor changed in .pymtheg/design/ do not go together: ${problem} Nothing was changed. Fix it in the folder, or keep another of the two texts, then run the command again.`,
    );
  // Where the saved text is kept, the folder's is loaded first. One that
  // cannot be would be gone for good.
  const first = twice.some((path) => choose(path) === "saved")
    ? composed(() => "files").both
    : null;
  const lost = first && (planFileProblems(first)[0] ?? unreadable(first));
  if (lost)
    throw new ArchitectureConflict(
      `The text in .pymtheg/design/ cannot be loaded, so it would be lost if the saved one took its place: ${lost} Nothing was changed. Fix it in the folder, then run the command again.`,
    );
  // From here the folder is newer than the store, whatever stops this.
  await setMeta(store, { [writing]: null, [dirty]: "1" });
  const root = store.projectRoot;
  let now = text;
  if (first) {
    await writeFolder(root, now, first);
    await load();
    now = first;
  }
  await writeFolder(root, now, both);
  await load();
  return true;
}

function unreadable(text: DesignText): string | undefined {
  try {
    parseDesignText(text);
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

/** The choice said in words: `saved` or `files` alone for everything, or each
 * with the records and files it is for ("saved R1 R4 files D2"). */
export function chosenIn(words: readonly string[]): {
  choose: Choose;
  /** The names given, each with its side. */
  named: ReadonlyMap<string, Side>;
} | null {
  const isSide = (word: string | undefined): word is Side =>
    word === "saved" || word === "files";
  const first = words[0];
  if (!isSide(first)) return null;
  if (words.length === 1) {
    return { choose: () => first, named: new Map() };
  }
  const named = new Map<string, Side>();
  let side: Side = first,
    last = "";
  for (const word of words) {
    if (isSide(word)) {
      if (isSide(last)) return null;
      side = word;
    } else {
      if (named.has(word)) return null;
      named.set(word, side);
    }
    last = word;
  }
  if (isSide(last)) return null;
  return {
    choose: (path) => named.get(path) ?? named.get(changedName(path)),
    named,
  };
}
