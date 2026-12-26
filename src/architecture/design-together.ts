// SPDX-License-Identifier: MIT
/** The design changed in two places since the store and the folder were last
 * the same: a save of this store that the files do not hold yet, and files
 * changed outside. File by file, what only one of them changed is taken as it
 * is; what both changed to something different is a person's to choose, and
 * nothing is changed until then.
 *
 * The result is saved into the store, and the folder written from it as after
 * any save (design-composed.ts).
 */
import {
  composedDocuments,
  saveComposed,
  type NotKept,
} from "./design-composed.js";
import {
  changedNextText,
  digestsOfState,
  fullNext,
  type NextText,
} from "./design-next.js";
import {
  folderDigest,
  mapDigests,
  type FolderState,
  type Manifest,
} from "./design-folder.js";
import {
  heldPlan,
  meta,
  tracked,
  trackedForm,
  written,
  writtenRevision,
} from "./design-marks.js";
import {
  dropEntries,
  changedName,
  inWords,
  isContent,
  orderFile,
  settleCircles,
  settleDeleted,
  settleLinks,
  settleVersions,
  type Choose,
  type OneSide,
  type Side,
  isInHistory,
  isVersion,
  recordFile,
  recordsIn,
} from "./design-belongs.js";
import { isList, mergeList } from "./design-lists.js";
import {
  DesignApart,
  DesignChangedTwice,
  everything,
} from "./design-question.js";
import {
  parseDesignText,
  planFileProblems,
  type DesignText,
} from "./design-text.js";
import { ArchitectureConflict } from "./import-merge.js";
import { jsonProblem } from "./plan-text.js";
import { prepareSave } from "./prepared-save.js";
import {
  readStoreDocument,
  storeActiveRevisionId,
  storeHasDocument,
  type ArchitectureStore,
} from "./store.js";

/** The folder's files with what either changed, each file both changed as
 * chosen. Throws `DesignChangedTwice` for those without a choice. */
function compose(
  base: ReadonlyMap<string, string>,
  mine: NextText,
  theirs: ReadonlyMap<string, string>,
  text: DesignText,
  choose: Choose,
  /** A document as both last had it, where it is known. */
  textBefore: (path: string) => string | undefined,
) {
  const both: DesignText = new Map(text),
    twice: string[] = [],
    open: string[] = [];
  const sides: Record<Side, OneSide> = {
    saved: mine,
    files: { digests: theirs, textOf: (path) => text.get(path)! },
  };
  const sideOf = (path: string) => {
    twice.push(path);
    return choose(path);
  };
  // A code link is chosen by its record.
  const recordOf = (link: string) => {
    const from = sides.saved.digests.has(link) ? sides.saved : sides.files,
      [record] = link.startsWith("links/") ? recordsIn(link, from) : [];
    return record === undefined ? link : recordFile(record);
  };
  const paths = new Set([
    ...base.keys(),
    ...mine.digests.keys(),
    ...theirs.keys(),
  ]);
  const settled = new Set<string>();
  const versions = settleVersions(base, sides, paths, both, settled, sideOf);
  const { deleted, isKept } = settleDeleted(
    base,
    sides,
    paths,
    both,
    settled,
    sideOf,
  );
  const links = settleLinks(base, sides, both, settled, sideOf);
  const changedLists: string[] = [];
  for (const path of paths) {
    const was = base.get(path),
      ours = mine.digests.get(path),
      other = theirs.get(path);
    if (path === orderFile || ours === was || ours === other) continue;
    if (settled.has(path)) continue;
    if (other !== was && ours && other && isList(path)) {
      changedLists.push(path);
      continue;
    }
    if (other !== was) {
      const asked = recordOf(path),
        side = sideOf(asked);
      if (!side) (asked === path ? open : links).push(asked);
      if (side !== "saved") continue;
    }
    if (ours === undefined) both.delete(path);
    else both.set(path, mine.textOf(path));
  }
  const names = (order: string | undefined) =>
      (order ?? "").split("\n").filter(Boolean),
    folderOrder = names(text.get(orderFile));
  // An order the store did not change is made only where a record goes back to
  // its place in it: it is the one both had.
  const isStoreOrder = mine.digests.get(orderFile) !== base.get(orderFile);
  const storeOrder =
    (isStoreOrder || isKept) && mine.digests.has(orderFile)
      ? names(mine.textOf(orderFile))
      : [];
  const present = new Set(
    [...both.keys()].flatMap(
      (path) => /^plan\/records\/(.+)\.json$/.exec(path)?.[1] ?? [],
    ),
  );
  let [lead, follow] = [folderOrder, storeOrder];
  if (isStoreOrder) {
    const isFolderOrder = theirs.get(orderFile) !== base.get(orderFile);
    const side =
      isFolderOrder && !sameSequence(storeOrder, folderOrder)
        ? sideOf(orderFile)
        : isFolderOrder
          ? "files"
          : "saved";
    if (!side) open.push(orderFile);
    if (side === "saved") [lead, follow] = [storeOrder, folderOrder];
  }
  const circles = settleCircles(base, sides, paths, both, sideOf);
  if (
    open.length ||
    links.length ||
    deleted.length ||
    versions ||
    circles.length
  )
    throw new DesignChangedTwice({
      paths: open.sort(),
      links,
      deleted,
      versions,
      circles,
    });
  const needed = dropEntries(base, both);
  if (needed) throw new ArchitectureConflict(`${needed} Nothing was changed.`);
  for (const list of changedLists)
    both.set(
      list,
      mergeList(
        list,
        {
          was: textBefore(list),
          saved: mine.textOf(list),
          files: text.get(list)!,
        },
        (document) => {
          const path = "documents/" + document,
            now = both.get(path);
          if (now === undefined) return null;
          if (mine.digests.get(path) === theirs.get(path)) return undefined;
          return now === text.get(path) ? "files" : "saved";
        },
      ),
    );
  const order = ordered(lead, follow, present);
  if (order.join("\n") !== folderOrder.join("\n"))
    both.set(orderFile, order.map((name) => name + "\n").join(""));
  return { both, twice: [...new Set(twice)] };
}

/** What is not kept and in no revision: versions, their entries and code links,
 * of the side that is not kept. */
const notKept = (
  base: ReadonlyMap<string, string>,
  sides: Readonly<Record<Side, OneSide>>,
  both: DesignText,
): NotKept[] =>
  (["saved", "files"] as const).flatMap((side) =>
    [...sides[side].digests].flatMap(([path, digest]) => {
      if (digest === base.get(path)) return [];
      // A recorded change names what was changed, and has no text of it.
      if (isInHistory(path) || path.startsWith("history/")) return [];
      const text = sides[side].textOf(path),
        kept = both.get(path);
      if (text === kept) return [];
      const said = inWords(path, text);
      // Of a version only its title and note are anyone's words.
      if (isVersion(path) && kept !== undefined && inWords(path, kept) === said)
        return [];
      return [{ side, path, said, text }];
    }),
  );

/** The records and documents a side changed that `both` does not have so. */
const dropped = (
  base: ReadonlyMap<string, string>,
  { digests, textOf }: OneSide,
  both: DesignText,
) => {
  const paths = [...new Set([...base.keys(), ...digests.keys()])].filter(
    (path) =>
      isContent(path) &&
      digests.get(path) !== base.get(path) &&
      (digests.has(path) ? textOf(path) : undefined) !== both.get(path),
  );
  return paths.map(changedName);
};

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

/** A person's choice, and what they are told once it holds. */
export interface Choice {
  choose: Choose;
  /** The whole design of one side is meant where the two do not go together,
   * without what the other changed. */
  whole?: boolean | undefined;
  /** What waited for the choice, by its files, and what is not kept and in no
   * revision of the history. Called before anything is changed: it may
   * refuse. */
  report: (paths: readonly string[], lost: readonly NotKept[]) => void;
}

/**
 * Puts what the store changed and what the folder changed together, under the
 * design lock: composed and checked in memory, then saved into the store. The
 * folder is written after that as after any save, and a stop at any moment is
 * gone on from there (design-composed.ts). False, with nothing changed, when
 * what the two were last the same as is not known. Refuses, changing nothing,
 * what `choose` says nothing of, and a design that would not load or that no
 * save would take.
 *
 * Where the text Pymtheg saved is kept, the folder's own is saved first: it is
 * then a step in the history, as the saved one is where the folder's is kept.
 */
export async function putTogether(
  store: ArchitectureStore,
  manifest: Manifest,
  seen: readonly string[],
  state: FolderState,
  text: DesignText,
  { choose, whole: isWhole, report }: Choice,
): Promise<boolean> {
  const base = new Map(
    [...manifest].map(([path, file]) => [path, file.digest]),
  );
  if (folderDigest(base) !== meta(store, written)) return false;
  refuseBroken(base, state, text);
  let whole: NextText | undefined;
  const changes = changedNextText(
      store,
      mapDigests(base),
      meta(store, heldPlan),
      meta(store, tracked) === trackedForm ? seen : null,
    ),
    mine: NextText = {
      ...changes,
      // One the store did not change is not made there: seldom asked for.
      textOf: (path) =>
        changes.textOf(path) ?? (whole ??= fullNext(store)).textOf(path),
    },
    composed = (side: Choose) =>
      compose(base, mine, digestsOfState(state), text, side, (path) =>
        documentHeld(store, path),
      );
  const sides: Record<Side, OneSide> = {
    saved: mine,
    files: { digests: digestsOfState(state), textOf: (p) => text.get(p)! },
  };
  let { both, twice } = composed(choose);
  const problem = composedProblem(store, both);
  if (problem) {
    // A side that does not hold alone is no choice: the files are mended first.
    const broken = loadProblem(text);
    if (broken) throw mendFirst(broken);
    // Each part fits its side only: the whole of one goes on, once that is
    // what the person means.
    const all: Record<Side, DesignText> = {
      saved: new Map([...mine.digests.keys()].map((p) => [p, mine.textOf(p)])),
      files: text,
    };
    const without = {
      saved: dropped(base, sides.files, all.saved),
      files: dropped(base, sides.saved, all.files),
    };
    const side = choose(everything);
    if (!side || (!isWhole && without[side].length))
      throw new DesignApart(problem, without);
    both = all[side];
    twice = [everything];
    const still = composedProblem(store, both);
    if (still)
      throw new ArchitectureConflict(
        `${side === "files" ? "The design files" : "What Pymtheg saved"} cannot be loaded: ${still} Nothing was changed.`,
      );
  }
  // One that cannot be loaded would be gone for good.
  const first = twice.some((path) => choose(path) === "saved")
    ? composed(() => "files").both
    : null;
  const unloadable = first && loadProblem(first);
  if (unloadable)
    throw new ArchitectureConflict(
      `The text in .pymtheg/design/ cannot be loaded, so it would be lost if the saved one took its place: ${unloadable} Nothing was changed. Fix it in the folder, then run the command again.`,
    );
  const lost = notKept(base, sides, both);
  report(twice, lost);
  await saveComposed(store, manifest, state, both, first, lost);
  return true;
}

const mendFirst = (problem: string) =>
  new ArchitectureConflict(
    `The design files cannot be loaded: ${problem} Mend it in the files, then run the command again. What Pymtheg saved beside it is kept. Nothing was changed.`,
  );
/** Refuses a changed file that is no JSON, by its name: nothing can be chosen
 * before it is mended. */
function refuseBroken(
  base: ReadonlyMap<string, string>,
  state: FolderState,
  text: DesignText,
) {
  for (const [path, { digest }] of state) {
    if (digest === base.get(path) || !/^(?!documents\/).*\.json$/.test(path))
      continue;
    try {
      JSON.parse(text.get(path)!);
    } catch (error) {
      throw mendFirst(
        `${path} is not valid JSON${jsonProblem(text.get(path)!, error)}.`,
      );
    }
  }
}

/** A document of the design when store and folder were last the same. */
function documentHeld(store: ArchitectureStore, path: string) {
  const revision = meta(store, writtenRevision),
    document = path.slice("documents/".length);
  return revision !== undefined && storeHasDocument(store, document, revision)
    ? readStoreDocument(store, revision, document).text
    : undefined;
}

/** Why a design cannot be loaded, if it cannot: also what holds only for all
 * of it. */
function loadProblem(text: DesignText): string | undefined {
  const inFiles = planFileProblems(text)[0];
  if (inFiles) return inFiles;
  try {
    const { planVersions, codeLinks } = parseDesignText(text).design;
    const open = planVersions.filter(({ status }) => status === "open");
    if (open.length > 1)
      return `More than one version is open: ${open.map(({ id }) => id).join(", ")}.`;
    const links = codeLinks.filter(({ removed }) => !removed);
    if (new Set(links.map(({ key }) => key)).size < links.length)
      return "A record has two code links with the same symbol.";
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

/** Why the composed design would not load, or no save would take it. */
function composedProblem(
  store: ArchitectureStore,
  text: DesignText,
): string | undefined {
  const unloadable = loadProblem(text);
  if (unloadable) return unloadable;
  const { nameProblem, regression } = prepareSave(
    store,
    storeActiveRevisionId(store) ?? null,
    composedDocuments(store, text),
  );
  return nameProblem ?? regression ?? undefined;
}
