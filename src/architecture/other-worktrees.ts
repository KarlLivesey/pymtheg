// SPDX-License-Identifier: MIT
/** What other worktrees of this machine have of the work that is outstanding
 * here: what is built there, by their own plan and code as they are now, and
 * what waits for a question that was asked there. The one place that tells:
 * `plan next`, over MCP too, and `pymtheg report` take it from here.
 *
 * Nothing is written there. So a store that is behind its design files stays
 * so, and what cannot be told for sure is `linked` and never `built`. Only what
 * is linked there is looked at: their plans are opened for those few records,
 * and not again until something in them changes. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { contentHash } from "../graph/identity.js";
import * as graphStore from "../graph/store.js";
import { isFileError } from "../shared/file-errors.js";
import { branchOf } from "../shared/git-branch.js";
import {
  commonDirectory,
  gitDirectoryOf,
  otherCheckouts,
  workTreeRoot,
  type OtherCheckout,
} from "../shared/git-folders.js";
import { designFolder } from "../storage/layout.js";
import { openDatabase, storagePath } from "../storage/local.js";
import { projectText } from "./line-by-words.js";
import { bare } from "./plan-records-read.js";
import type { PlanVersionEntry } from "./plan-versions.js";
import {
  dependents,
  questionsElsewhere,
  reading,
  type Reading,
} from "./questions-read.js";
import { heldNow } from "./report-held.js";
import type { PlanItem } from "./schema.js";

export interface Elsewhere {
  worktree: string;
  branch?: string;
  /** `linked`: whether it is built there is not known, and why. */
  state: "built" | "linked";
  why?:
    | "not-read"
    | "changed-since"
    | "design-is-newer"
    /** Its record there says something else: that is other work, perhaps. */
    | "other-words";
  /** When its store last changed. */
  at: string;
  /** That is long ago: it holds nothing up any more. */
  isOld?: true;
}
export interface OthersHave {
  /** By record, each worktree that has something of it. */
  linked: ReadonlyMap<string, Elsewhere[]>;
  /** By record, the open questions it cannot be built before, as they are
   * named here (`Q1@work`), each with what its record says there: with other
   * words here it is another one. */
  asked: ReadonlyMap<string, { called: string; words: string }[]>;
  /** Worktrees with a store that cannot be read. */
  unread: string[];
}
/** What is planned here of a record: what is built there is the same work only
 * if it says the same, and if its code is other than what it had when it was
 * planned here. */
export interface PlannedHere {
  words: string;
  baseline?: PlanVersionEntry["baseline"];
}
export const wordsOf = ({
  title,
  detail,
  acceptance,
}: Pick<PlanItem, "title" | "detail" | "acceptance">) =>
  JSON.stringify([title, detail, acceptance]);
/** Whether it is built in a worktree that somebody still works in. */
export const isBuiltThere = ({ state, isOld }: Elsewhere) =>
  state === "built" && !isOld;

const oldAfterDays = 14;
/** Whether a worktree has a store, or may have: one that is closed to us is not
 * known to have none. */
function mayHaveStore(root: string): boolean {
  try {
    statSync(storagePath(root, "planning"));
    return true;
  } catch (error) {
    return !(isFileError(error) && ["ENOENT", "ENOTDIR"].includes(error.code));
  }
}
/** The other worktrees that have a store. Most have none, and there can be
 * thousands: Git's list is gone through for those alone before any of them is
 * looked at in earnest. */
export function othersWithPlan(root: string): OtherCheckout[] {
  const tree = workTreeRoot(root),
    own = tree && gitDirectoryOf(tree);
  if (!own) return [];
  const common = commonDirectory(own),
    worktrees = join(common, "worktrees");
  let entries: string[];
  try {
    entries = readdirSync(worktrees);
  } catch {
    return [];
  }
  const inside = relative(tree, root),
    hasStore = (path: string) => mayHaveStore(join(path, inside));
  const listed = (entry: string) => {
    try {
      const path = dirname(
        readFileSync(join(worktrees, entry, "gitdir"), "utf8").trim(),
      );
      return isAbsolute(path) ? path : resolve(worktrees, entry, path);
    } catch {
      return undefined;
    }
  };
  const isLinked = resolve(common) !== resolve(own);
  const some =
    (isLinked && basename(common) === ".git" && hasStore(dirname(common))) ||
    entries.some((entry) => {
      if (resolve(worktrees, entry) === resolve(own)) return false;
      const path = listed(entry);
      return path !== undefined && hasStore(path);
    });
  return some
    ? otherCheckouts(root).others.filter((one) => mayHaveStore(one.root))
    : [];
}

interface Linked {
  record: string;
  path: string;
}
/** What is linked there, without its plan being opened. */
interface Links {
  /** Links that its store and its design files both have. */
  sure: Linked[];
  /** Records of links that only its files have: not loaded there yet. */
  onlyInFiles: string[];
}
function linksOf(root: string): Links {
  const db = openDatabase(storagePath(root, "planning"), { readOnly: true }),
    stored = new Map<string, Linked | undefined>();
  try {
    if (
      db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'code_links'").get()
    )
      for (const row of db
        .prepare(
          "SELECT id, removed, json_extract(body, '$.record') AS record, json_extract(body, '$.symbol.path') AS path FROM code_links",
        )
        .iterate())
        stored.set(
          String(row.id),
          row.removed
            ? undefined
            : { record: bare(String(row.record)), path: String(row.path) },
        );
  } finally {
    db.close();
  }
  const folder = join(root, designFolder, "links");
  let files: string[] = [];
  try {
    files = readdirSync(folder).filter((file) => file.endsWith(".json"));
  } catch (error) {
    if (!isFileError(error)) throw error;
  }
  const inFiles = new Set(files.map((file) => file.slice(0, -5)));
  return {
    // Without its file it is of another branch, or was not saved.
    sure: [...stored].flatMap(([id, link]) =>
      link && inFiles.has(id) ? [link] : [],
    ),
    onlyInFiles: [...inFiles].flatMap((id) => {
      if (stored.has(id)) return [];
      try {
        const link = JSON.parse(
          readFileSync(join(folder, `${id}.json`), "utf8"),
        ) as { removed?: unknown; body?: { record?: unknown } };
        const record = link.body?.record;
        return !link.removed && typeof record === "string"
          ? [bare(record)]
          : [];
      } catch {
        return [];
      }
    }),
  };
}

/** How its store and its index stand: another whenever something is saved or
 * indexed there. */
function stateOf(root: string) {
  let last = 0;
  const marks = (["planning", "graph"] as const).flatMap((item) =>
    ["", "-wal"].map((end) => {
      const info = statSync(storagePath(root, item) + end, {
        throwIfNoEntry: false,
      });
      if (info && item === "planning") last = Math.max(last, info.mtimeMs);
      return info ? `${info.ino}:${info.size}:${info.mtimeMs}` : "none";
    }),
  );
  return { mark: marks.join(), last: new Date(last).toISOString() };
}
type Judged = Pick<Elsewhere, "state" | "why"> | undefined;
/** What was found there, until its store or its index is another; the files are
 * looked at each time. */
interface Found {
  mark: string;
  /** By record and what is planned of it here. */
  judged: Map<string, Judged>;
  /** By question: the records that its plan has waiting for it, each with its
   * words. */
  held: Map<string, [record: string, words: string][]>;
}
const kept = new Map<string, Found>();
const mostKept = 64;
function foundIn(root: string, mark: string): Found {
  const before = kept.get(root),
    found =
      before?.mark === mark
        ? before
        : { mark, judged: new Map<string, Judged>(), held: new Map() };
  kept.delete(root);
  kept.set(root, found);
  if (kept.size > mostKept) kept.delete(kept.keys().next().value!);
  return found;
}

/** How a plan stands to a record as it is planned here, by its code as it was
 * indexed. */
function judge(
  there: Reading,
  id: string,
  { words, baseline }: PlannedHere,
): Judged {
  const record = there.plan.records.record(id);
  if (!record) return undefined;
  const { state } = heldNow(there, id);
  if (state === "not-known" || state === "not-checked")
    return { state: "linked", why: "not-read" };
  const isNew = there.code
    ?.linksOf(id)
    .some((link) => baseline?.[link.id] !== link.fingerprint);
  if ((state !== "built" && state !== "code-changed") || !isNew)
    return undefined;
  return wordsOf(record) === words
    ? { state: "built" }
    : { state: "linked", why: "other-words" };
}
/** The records that wait for a question by its plan. */
const heldBy = (
  { plan }: Reading,
  question: string,
): [record: string, words: string][] =>
  dependents(plan, question).flatMap((id): [string, string][] => {
    const record = plan.records.record(id);
    return record ? [[id, wordsOf(record)]] : [];
  });
const keyOf = (id: string, planned: PlannedHere) =>
  `${id}\0${planned.words}\0${JSON.stringify(planned.baseline ?? null)}`;

/** The files there that are other than they were when they were indexed. */
function changedFiles(root: string, paths: readonly string[]): Set<string> {
  const graph = graphStore.openSqliteGraphStore(
    storagePath(root, "graph"),
    undefined,
    { readOnly: true },
  );
  try {
    const hashes = new Map(
      graphStore.lightFilesAt(graph, paths).map((one) => [one.path, one.hash]),
    );
    return new Set(
      paths.filter((path) => {
        const text = projectText(root, path);
        return text === undefined || contentHash(text) !== hashes.get(path);
      }),
    );
  } finally {
    graphStore.close(graph);
  }
}

/** An open question of another worktree that something waits for there. */
interface Asked {
  /** As it is named here: `Q1@work`. */
  called: string;
  id: string;
}
/** What one worktree has of the records that are outstanding here. Its plan is
 * opened once, and only for what is not known of it. */
async function haveThere(
  { name, root }: OtherCheckout,
  { sure, onlyInFiles }: Links,
  questions: readonly Asked[],
  outstanding: ReadonlyMap<string, PlannedHere>,
  now: Date,
): Promise<{
  linked: [string, Elsewhere][];
  asked: [string, { called: string; words: string }][];
}> {
  const links = sure.filter(({ record }) => outstanding.has(record)),
    unloaded = onlyInFiles.filter((id) => outstanding.has(id));
  if (!links.length && !unloaded.length && !questions.length)
    return { linked: [], asked: [] };
  const { mark, last } = stateOf(root),
    { judged, held } = foundIn(root, mark);
  const key = (id: string) => keyOf(id, outstanding.get(id)!),
    ids = [...new Set(links.map(({ record }) => record))],
    unjudged = ids.filter((id) => !judged.has(key(id))),
    unheld = questions.filter(({ id }) => !held.has(id));
  if (unjudged.length || unheld.length)
    await reading(
      { root, noSync: true, storedGraph: true, designLoaded: true },
      (there) => {
        for (const id of unjudged)
          judged.set(key(id), judge(there, id, outstanding.get(id)!));
        for (const { id } of unheld) held.set(id, heldBy(there, id));
      },
    );
  const built = links.filter(
      ({ record }) => judged.get(key(record))?.state === "built",
    ),
    changed = built.length
      ? changedFiles(root, [...new Set(built.map(({ path }) => path))])
      : new Set<string>();
  const found = new Map<string, NonNullable<Judged>>();
  for (const id of unloaded)
    found.set(id, { state: "linked", why: "design-is-newer" });
  for (const id of ids) {
    const one = judged.get(key(id));
    if (one) found.set(id, one);
  }
  // As it was indexed is not as it is.
  for (const { record, path } of built)
    if (changed.has(path))
      found.set(record, { state: "linked", why: "changed-since" });
  const branch = branchOf(root),
    isOld = now.getTime() - Date.parse(last) > oldAfterDays * 86_400_000;
  return {
    linked: [...found].map(([id, one]) => [
      id,
      {
        worktree: name,
        ...(branch === undefined ? {} : { branch }),
        ...one,
        at: last,
        ...(isOld ? { isOld: true as const } : {}),
      },
    ]),
    asked: questions.flatMap(({ called, id }) =>
      held
        .get(id)!
        .map(([record, words]): [string, { called: string; words: string }] => [
          record,
          { called, words },
        ]),
    ),
  };
}

/** Which questions of other worktrees wait and hold something up there. */
export const askedElsewhere = (
  now: Reading,
): ReadonlyMap<string, readonly Asked[]> => {
  const found = new Map<string, Asked[]>();
  for (const { stands, owner, record } of questionsElsewhere(now))
    if (stands === "waits" && owner?.copy.holdsUp) {
      const { root } = owner.from,
        one = { called: record.id, id: owner.copy.question };
      found.set(root, [...(found.get(root) ?? []), one]);
    }
  return found;
};

export async function othersHave(
  others: readonly OtherCheckout[],
  /** Reads this plan once: the records to build among all that are not known to
   * be done, and what is asked elsewhere. */
  here: (linked: readonly string[]) => Promise<{
    outstanding: ReadonlyMap<string, PlannedHere>;
    asked: ReturnType<typeof askedElsewhere>;
  }>,
  { now, signal }: { now: Date; signal?: AbortSignal | undefined },
): Promise<OthersHave> {
  const linked = new Map<string, Elsewhere[]>(),
    asked = new Map<string, { called: string; words: string }[]>(),
    unread = new Set<string>();
  /** One that is closed to us, damaged, or of a release that keeps it
   * otherwise is told, and stops nothing. */
  const ifRead = async <T>(name: string, read: () => T | Promise<T>) => {
    signal?.throwIfAborted();
    try {
      return await read();
    } catch {
      unread.add(name);
      return undefined;
    }
  };
  const there: [OtherCheckout, Links][] = [];
  for (const other of others) {
    const links = await ifRead(other.name, () => linksOf(other.root));
    if (links) there.push([other, links]);
  }
  const own = await here([
    ...new Set(
      there.flatMap(([, { sure, onlyInFiles }]) => [
        ...sure.map(({ record }) => record),
        ...onlyInFiles,
      ]),
    ),
  ]);
  for (const [other, links] of there) {
    const questions = own.asked.get(other.root) ?? [];
    const found = await ifRead(other.name, () =>
      haveThere(other, links, questions, own.outstanding, now),
    );
    for (const [id, one] of found?.linked ?? [])
      linked.set(id, [...(linked.get(id) ?? []), one]);
    for (const [id, one] of found?.asked ?? [])
      asked.set(id, [...(asked.get(id) ?? []), one]);
  }
  return { linked, asked, unread: [...unread] };
}
