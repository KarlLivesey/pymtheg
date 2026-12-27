// SPDX-License-Identifier: MIT
/** What other worktrees of this machine have of the work that is outstanding
 * here: what is built there, and what waits for a question that was asked
 * there. The one place that tells: `plan next`, over MCP too, and `pymtheg
 * report` take it from here.
 *
 * How a record stands there, and where its code is, says the plan there; it is
 * not worked out here again. Added is only what that plan cannot know as it was
 * last loaded and indexed: whether its design files and its code are still as
 * they were then. Nothing is written there and nothing is waited for: what
 * cannot be told for sure is `linked` and never `built`. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { DatabaseSync as Database } from "node:sqlite";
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
import { fileDigest } from "./design-folder.js";
import { fileName, recordFile } from "./design-text.js";
import { projectText } from "./line-by-words.js";
import type { PlanCode } from "./plan-code.js";
import { bare } from "./plan-records-read.js";
import {
  dependents,
  questionsElsewhere,
  reading,
  type Reading,
} from "./questions-read.js";
import { recordsHeld } from "./report-held.js";
import { withOwnScope, keepRequestSnapshot } from "./request-scope.js";
import type { PlanItem } from "./schema.js";
import { closeArchitectureStore, openArchitectureStore } from "./store.js";
import { walFormat } from "./store-open.js";
import { chunks } from "./view.js";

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
/** What a worktree has of a record, before it is held against the plan here. */
interface There extends Elsewhere {
  /** What the record says there. */
  words: string;
  /** The code that it is built by, with that of the records it rests on; none
   * where the plan there does not know of it yet. */
  code?: readonly Coded[];
}
type Coded = [record: string, link: string, fingerprint: string];
export interface OthersHave {
  /** By record. */
  linked: ReadonlyMap<string, There[]>;
  /** By record, the open questions it cannot be built before, as they are
   * named here (`Q1@work`), each with what its record says there. */
  asked: ReadonlyMap<string, { called: string; words: string }[]>;
  /** Worktrees with a store that cannot be read. */
  unread: string[];
}
/** What is read here to look at the others with. */
export interface OwnPlan {
  /** The records to build here. */
  outstanding: { has: (id: string) => boolean; size: number };
  asked: ReturnType<typeof askedElsewhere>;
}
const wordsOf = ({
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
    // Most have nothing of ours.
    if (!statSync(join(root, ".pymtheg"), { throwIfNoEntry: false }))
      return false;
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

/** How long a store there may be busy. */
const waitMs = 100;
/** Opens a worktree's plan as it was last loaded, as any read-only store is
 * opened: a closed one in write-ahead mode is read from a copy, since reading
 * it in place makes files beside it. One that is locked, or would have to be
 * repaired first, is refused after a moment. */
const openedThere = <T>(root: string, use: (there: Reading) => T): Promise<T> =>
  withOwnScope(async () => {
    const plan = storagePath(root, "planning"),
      graph = storagePath(root, "graph");
    // A writer has a journal while it writes; one that was killed leaves it,
    // and only a write takes it away.
    const deadline = performance.now() + waitMs;
    while (
      (statSync(plan + "-journal", { throwIfNoEntry: false })?.size ?? 0) > 0
    ) {
      if (performance.now() >= deadline) throw Error("It is being written.");
      await sleep(10);
    }
    if (existsSync(graph)) {
      if ((await walFormat(graph, waitMs)) && !existsSync(graph + "-shm"))
        throw Error("Its code index was not closed.");
      const db = openDatabase(graph, { readOnly: true, timeout: waitMs });
      try {
        db.prepare("SELECT COUNT(*) FROM sqlite_master").get();
      } finally {
        db.close();
      }
    }
    const store = await openArchitectureStore(root, {
      readOnly: true,
      readLockWaitMs: waitMs,
    });
    try {
      keepRequestSnapshot(root, store);
      return await reading({ root, designLoaded: true }, use);
    } finally {
      closeArchitectureStore(store);
    }
  }, undefined);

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

/** Files as they were when the plan or the index there read them: the digest
 * of each, or that there was none. */
type AsRead = readonly [path: string, digest: string | undefined][];
/** What the plan there says of a record. */
interface Judged extends Pick<There, "state" | "why" | "words"> {
  code: readonly Coded[];
  sources: AsRead;
  design: AsRead;
}
interface Waiting {
  record: string;
  words: string;
  design: AsRead;
}
/** What was read of a worktree, until its store or its index is another. */
interface Found {
  mark: string;
  /** The records that code is linked to, or that rest on one, each with those
   * that it rests on. */
  resting: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  /** Links whose files the plan there has not loaded, by their record. */
  known: ReadonlySet<string>;
  judged: Map<string, Judged | undefined>;
  /** By question: what waits for it by its plan. */
  held: Map<string, Waiting[]>;
}
const kept = new Map<string, Found>();
const mostKept = 64;
function foundIn(root: string, mark: string): Found {
  const before = kept.get(root),
    found: Found =
      before?.mark === mark
        ? before
        : {
            mark,
            resting: undefined,
            known: new Set(),
            judged: new Map(),
            held: new Map(),
          };
  kept.delete(root);
  kept.set(root, found);
  if (kept.size > mostKept) kept.delete(kept.keys().next().value!);
  return found;
}

const hasTable = (db: Database, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(name);
/** The records that code is linked to, and up from them those that are built
 * by what satisfies them or by their parts. */
function restingIn({
  store,
  plan: { records },
}: Reading): Map<string, Set<string>> {
  const resting = new Map<string, Set<string>>();
  if (!store || !hasTable(store.db, "code_links")) return resting;
  let next = store.db
    .prepare(
      "SELECT DISTINCT json_extract(body, '$.record') AS record FROM code_links WHERE removed = 0",
    )
    .all()
    .map(({ record }) => bare(String(record)));
  for (const id of next) resting.set(id, new Set());
  while (next.length) {
    const above: string[] = [];
    for (const chunk of chunks(next))
      for (const connections of records.connectionsNear(chunk).values())
        for (const { from, to, kind } of connections) {
          if (kind !== "satisfies" && kind !== "part-of") continue;
          const id = bare(to);
          let on = resting.get(id);
          if (!on) {
            resting.set(id, (on = new Set()));
            above.push(id);
          }
          on.add(bare(from));
        }
    next = above;
  }
  return resting;
}
/** A record and all that it rests on. */
function restsOn(id: string, resting: NonNullable<Found["resting"]>): string[] {
  const all = new Set([id]);
  for (const one of all) for (const on of resting.get(one) ?? []) all.add(on);
  return [...all];
}
const linkFile = (id: string) => `links/${fileName(id)}.json`;
/** These files of the design as they were loaded. */
function loadedFiles(db: Database, paths: Iterable<string>): AsRead {
  if (!hasTable(db, "design_text_files"))
    return [...paths].map((path) => [path, undefined]);
  const one = db.prepare("SELECT digest FROM design_text_files WHERE path = ?");
  return [...paths].map((path) => {
    const digest = one.get(path)?.digest;
    return [path, digest === undefined ? undefined : String(digest)];
  });
}
/** What the plan there says of these records. */
function judge(
  there: Reading,
  ids: readonly string[],
  resting: NonNullable<Found["resting"]>,
): Map<string, Judged | undefined> {
  const { store, code, plan } = there,
    judged = new Map<string, Judged | undefined>(
      ids.map((id) => [id, undefined]),
    );
  if (!store || !code) return judged;
  const records = ids.flatMap((id) => plan.records.record(id) ?? []);
  for (const [record, { state }] of recordsHeld(there, records)) {
    const isKnown = state !== "not-known" && state !== "not-checked";
    if (isKnown && state !== "built" && state !== "code-changed") continue;
    const all = restsOn(record.id, resting),
      links = all.flatMap((id) =>
        code.linksOf(id).map((link) => ({ id, link })),
      ),
      paths = [...new Set(links.map(({ link }) => link.path))],
      hashes = new Map(
        code.graph
          ? graphStore
              .lightFilesAt(code.graph, paths)
              .map((one) => [one.path, one.hash])
          : [],
      );
    judged.set(record.id, {
      ...(isKnown ? { state: "built" } : { state: "linked", why: "not-read" }),
      words: wordsOf(record),
      code: links.map(({ id, link }) => [id, link.id, link.fingerprint]),
      sources: paths.map((path) => [path, hashes.get(path)]),
      design: loadedFiles(store.db, [
        ...all.map((id) => recordFile({ id })),
        ...links.map(({ link }) => linkFile(link.id)),
      ]),
    });
  }
  return judged;
}
/** The records that wait for a question by its plan. */
function heldBy({ store, plan }: Reading, question: string): Waiting[] {
  return dependents(plan, question).flatMap((id) => {
    const record = plan.records.record(id);
    return record && store
      ? [
          {
            record: id,
            words: wordsOf(record),
            design: loadedFiles(
              store.db,
              [id, question].map((one) => recordFile({ id: one })),
            ),
          },
        ]
      : [];
  });
}

/** The records of links that a branch brought there and its plan has not
 * loaded. */
function notLoaded(root: string, known: ReadonlySet<string>): string[] {
  const folder = join(root, designFolder, "links");
  let files: string[];
  try {
    files = readdirSync(folder);
  } catch (error) {
    if (isFileError(error)) return [];
    throw error;
  }
  return files.flatMap((file) => {
    if (!file.endsWith(".json") || known.has("links/" + file)) return [];
    try {
      const link = JSON.parse(readFileSync(join(folder, file), "utf8")) as {
        removed?: unknown;
        body?: { record?: unknown };
      };
      const record = link.body?.record;
      return !link.removed && typeof record === "string" ? [bare(record)] : [];
    } catch {
      return [];
    }
  });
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
  questions: readonly Asked[],
  outstanding: OwnPlan["outstanding"],
  now: Date,
): Promise<{
  linked: [string, There][];
  asked: [string, { called: string; words: string }][];
}> {
  const { mark, last } = stateOf(root),
    found = foundIn(root, mark),
    { judged, held } = found;
  const unjudged = () =>
      [...(found.resting?.keys() ?? [])].filter(
        (id) => outstanding.has(id) && !judged.has(id),
      ),
    unheld = questions.filter(({ id }) => !held.has(id));
  if (!found.resting || unheld.length || unjudged().length)
    await openedThere(root, (there) => {
      const resting = (found.resting ??= restingIn(there)),
        { store } = there;
      if (store && hasTable(store.db, "code_links"))
        found.known = new Set(
          store.db
            .prepare("SELECT id FROM code_links")
            .all()
            .map(({ id }) => linkFile(String(id))),
        );
      for (const [id, one] of judge(there, unjudged(), resting))
        judged.set(id, one);
      for (const { id } of unheld) held.set(id, heldBy(there, id));
    });
  /** What the plan there was read from is not what is there now. */
  const digests = new Map<string, string | undefined>();
  const isAsRead = (
    of: AsRead,
    folder: string,
    digest: (text: string) => string,
  ) =>
    of.every(([path, before]) => {
      const file = join(folder, path);
      if (!digests.has(file)) {
        const text = projectText(root, file);
        digests.set(file, text === undefined ? undefined : digest(text));
      }
      return digests.get(file) === before;
    });
  const isLoaded = (of: AsRead) => isAsRead(of, designFolder, fileDigest);
  const branch = branchOf(root),
    at = {
      worktree: name,
      ...(branch === undefined ? {} : { branch }),
      at: last,
      ...(now.getTime() - Date.parse(last) > oldAfterDays * 86_400_000
        ? { isOld: true as const }
        : {}),
    };
  const linked = new Map<string, There>();
  const newer = { state: "linked", why: "design-is-newer" } as const;
  for (const id of notLoaded(root, found.known))
    if (outstanding.has(id)) linked.set(id, { ...at, ...newer, words: "" });
  for (const [id, one] of judged) {
    if (!one || !outstanding.has(id)) continue;
    const { state, why, words, code, sources, design } = one;
    linked.set(id, {
      ...at,
      ...(!isLoaded(design)
        ? newer
        : state === "built" && !isAsRead(sources, "", contentHash)
          ? { state: "linked", why: "changed-since" }
          : { state, ...(why ? { why } : {}) }),
      words,
      code,
    });
  }
  return {
    linked: [...linked],
    asked: questions.flatMap(({ called, id }) =>
      held
        .get(id)!
        .filter(({ design }) => isLoaded(design))
        .map(
          ({ record, words }): [string, { called: string; words: string }] => [
            record,
            { called, words },
          ],
        ),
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
  { outstanding, asked: questions }: OwnPlan,
  { now, signal }: { now: Date; signal?: AbortSignal | undefined },
): Promise<OthersHave> {
  const linked = new Map<string, There[]>(),
    asked = new Map<string, { called: string; words: string }[]>(),
    unread: string[] = [];
  if (outstanding.size)
    for (const other of others) {
      signal?.throwIfAborted();
      // One that is closed to us, locked, damaged, or of a release that keeps
      // it otherwise is told, and stops nothing.
      try {
        const found = await haveThere(
          other,
          questions.get(other.root) ?? [],
          outstanding,
          now,
        );
        for (const [id, one] of found.linked)
          linked.set(id, [...(linked.get(id) ?? []), one]);
        for (const [id, one] of found.asked)
          asked.set(id, [...(asked.get(id) ?? []), one]);
      } catch {
        unread.push(other.name);
      }
    }
  return { linked, asked, unread };
}

export interface HeldElsewhere {
  elsewhere: ReadonlyMap<string, Elsewhere[]>;
  /** The questions asked there that a record waits for. */
  asks: ReadonlyMap<string, string[]>;
  unread: string[];
}
/** What of it is of the records here. Built there is only what has code there
 * that is not here: else it is what was planned anew. And one that says
 * something else is another record. */
export function heldElsewhere(
  { linked, asked, unread }: OthersHave,
  {
    code,
    record,
  }: { code: PlanCode; record: (id: string) => PlanItem | undefined },
): HeldElsewhere {
  const elsewhere = new Map<string, Elsewhere[]>(),
    asks = new Map<string, string[]>();
  const isHere = ([id, link, fingerprint]: Coded) =>
    code
      .linksOf(id)
      .some((one) => one.id === link && one.fingerprint === fingerprint);
  for (const [id, all] of linked) {
    const own = record(id);
    if (!own) continue;
    const some = all.flatMap(({ words, code: coded, ...one }): Elsewhere[] =>
      coded?.every(isHere)
        ? []
        : one.state === "built" && words !== wordsOf(own)
          ? [{ ...one, state: "linked", why: "other-words" }]
          : [one],
    );
    if (some.length) elsewhere.set(id, some);
  }
  for (const [id, questions] of asked) {
    const own = record(id),
      same = questions.filter((one) => own && one.words === wordsOf(own));
    if (same.length)
      asks.set(
        id,
        same.map(({ called }) => called),
      );
  }
  return { elsewhere, asks, unread };
}
