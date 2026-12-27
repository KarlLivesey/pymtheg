// SPDX-License-Identifier: MIT
/** What other worktrees of this machine seem to have of the work that is to
 * build here: what is built there, and which questions were asked there about
 * it. It is a remark beside a record and holds nothing up: two branches can
 * differ in ways that no look at files tells apart, and whoever builds looks
 * there first. The one place that tells: `plan next`, over MCP too, and
 * `pymtheg report` take it from here.
 *
 * How a record stands there says the plan there, as it was last loaded and
 * indexed. Nothing is written there and nothing is waited for; where it cannot
 * be told, nothing is said. */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync as Database } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { checkoutsWith } from "../shared/checkouts-with.js";
import { isFileError } from "../shared/file-errors.js";
import { settledKey, statKey } from "../shared/file-stat.js";
import { branchOf } from "../shared/git-branch.js";
import type { OtherCheckout } from "../shared/git-folders.js";
import type { Elsewhere } from "../shared/elsewhere.js";
import { designFolder } from "../storage/layout.js";
import { openDatabase, storagePath } from "../storage/local.js";
import { fileDigest } from "./design-folder.js";
import { fileName, recordFile } from "./design-text.js";
import { projectText } from "./line-by-words.js";
import type { PlanCode } from "./plan-code.js";
import { bare } from "./plan-records-read.js";
import type { ItemLink } from "./plan-versions.js";
import { openVersion } from "./plan-versions-table.js";
import {
  dependents,
  questionsElsewhere,
  reading,
  type Reading,
} from "./questions-read.js";
import { recordsHeld } from "./report-held.js";
import { onThisMachine } from "./question-talk-files.js";
import { withOwnScope, keepRequestSnapshot } from "./request-scope.js";
import type { PlanItem } from "./schema.js";
import { closeArchitectureStore, openArchitectureStore } from "./store.js";
import { walFormat } from "./store-open.js";
import { chunks } from "./view.js";

/** A record that the plan of a worktree calls built. */
interface There extends Elsewhere {
  words: string;
  /** The code it is built by, with that of the records it rests on. */
  code: readonly Coded[];
}
interface AskedThere {
  called: string;
  /** What the record says there. */
  words: string;
}
type Coded = Pick<ItemLink, "identity" | "fingerprint"> & { record: string };
export interface OthersHave {
  /** By record. */
  built: ReadonlyMap<string, There[]>;
  /** By record, the open questions that wait and were asked there about it, as
   * they are named here: `Q1@work`. */
  asked: ReadonlyMap<string, AskedThere[]>;
  /** Worktrees with a store that cannot be read. */
  unread: string[];
  /** The design files that were read for it, each as it was then. */
  rests: [path: string, key: string][];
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
/** The other worktrees that have a store. */
export const othersWithPlan = (root: string): Promise<OtherCheckout[]> =>
  checkoutsWith(root, mayHaveStore);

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

/** A file as it is, by its stat; empty where that cannot vouch for it, as
 * where it may not be looked at. */
function keyOf(path: string): string {
  try {
    const file = statSync(path, { bigint: true, throwIfNoEntry: false });
    return file ? settledKey(statKey(file), file.mtimeNs) : "none";
  } catch {
    return "";
  }
}
/** Whether the design files it rests on are as they were read. */
export const restsAsBefore = (rests: OthersHave["rests"]): boolean =>
  rests.every(([path, key]) => key !== "" && keyOf(path) === key);
const changedAt = (path: string) =>
  statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;
/** Another whenever `othersHave` could say something else, but for the files it
 * rests on (`restsAsBefore`). It is told by the times of files, and no store is
 * opened for it. */
export function elsewhereMark(
  root: string,
  others: readonly OtherCheckout[],
): string {
  const one = (of: string) => {
    try {
      const talk = join(of, onThisMachine),
        folder = join(of, designFolder);
      return [
        stateOf(of).mark,
        branchOf(of),
        ["plan/records", "links", "versions"].map((name) =>
          changedAt(join(folder, name)),
        ),
        existsSync(talk) &&
          readdirSync(talk).map((name) => [name, changedAt(join(talk, name))]),
      ];
    } catch {
      return "closed";
    }
  };
  return JSON.stringify([root, ...others.map((other) => other.root)].map(one));
}

/** What the plan there says of a record. */
interface Judged extends Pick<There, "words" | "code"> {
  /** The files of the design that say so, each with its digest as it was
   * loaded. */
  design: readonly [path: string, digest: string | undefined][];
}
/** What was read of a worktree, until its store or its index is another. */
interface Found {
  mark: string;
  /** The records that code is linked to, or that rest on one, each with those
   * that it rests on. */
  resting: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  /** None for those that are not built there. */
  judged: Map<string, Judged | undefined>;
  /** By question: the records that wait for it, each with its words. */
  held: Map<string, [record: string, words: string][]>;
}
const kept = new Map<string, Found>();
const mostKept = 64;
function foundIn(root: string, mark: string): Found {
  const before = kept.get(root),
    found: Found =
      before?.mark === mark
        ? before
        : { mark, resting: undefined, judged: new Map(), held: new Map() };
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
  const { db } = store,
    open = openVersion(db)?.id;
  const loaded = hasTable(db, "design_text_files")
    ? db.prepare("SELECT digest FROM design_text_files WHERE path = ?")
    : undefined;
  const records = ids.flatMap((id) => plan.records.record(id) ?? []);
  for (const [record, { state }] of recordsHeld(there, records)) {
    if (state !== "built" && state !== "code-changed") continue;
    const all = restsOn(record.id, resting),
      links = all.flatMap((id) =>
        code.linksOf(id).map((link) => ({ record: id, ...link })),
      );
    judged.set(record.id, {
      words: wordsOf(record),
      code: links,
      design: [
        ...all.flatMap((id) => [
          recordFile({ id }),
          ...(open === undefined
            ? []
            : [`versions/${fileName(open)}/entries/${fileName(id)}.json`]),
        ]),
        ...links.map(({ id }) => `links/${fileName(id)}.json`),
      ].map((path) => {
        const digest = loaded?.get(path)?.digest;
        return [path, digest === undefined ? undefined : String(digest)];
      }),
    });
  }
  return judged;
}

const waitingThere = (
  { plan }: Reading,
  question: string,
): [record: string, words: string][] =>
  dependents(plan, question).flatMap((id): [string, string][] => {
    const record = plan.records.record(id);
    return record ? [[id, wordsOf(record)]] : [];
  });

/** An open question of another worktree that something waits for there. */
interface Asked {
  /** As it is named here: `Q1@work`. */
  called: string;
  id: string;
}
/** What one worktree has of the records that are to build here. Its plan is
 * opened once, and only for what is not known of it. */
async function haveThere(
  { name, root }: OtherCheckout,
  questions: readonly Asked[],
  outstanding: OwnPlan["outstanding"],
): Promise<
  Pick<OthersHave, "rests"> & {
    built: [string, There][];
    asked: [string, AskedThere][];
  }
> {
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
      const resting = (found.resting ??= restingIn(there));
      for (const [id, one] of judge(there, unjudged(), resting))
        judged.set(id, one);
      for (const { id } of unheld) held.set(id, waitingThere(there, id));
    });
  // Another branch can be checked out there since: it says so itself, or
  // nothing is said of it.
  const rests: OthersHave["rests"] = [];
  const isLoaded = ({ design }: Judged) =>
    design.every(([path, before]) => {
      const file = join(root, designFolder, path);
      rests.push([file, keyOf(file)]);
      const text = projectText(root, join(designFolder, path));
      return (text === undefined ? undefined : fileDigest(text)) === before;
    });
  const branch = branchOf(root),
    at = {
      worktree: name,
      ...(branch === undefined ? {} : { branch }),
      at: last,
    };
  return {
    built: [...judged].flatMap(([id, one]): [string, There][] =>
      one && outstanding.has(id) && isLoaded(one)
        ? [[id, { ...at, words: one.words, code: one.code }]]
        : [],
    ),
    asked: questions.flatMap(({ called, id }) =>
      held
        .get(id)!
        .map(([record, words]): [string, AskedThere] => [
          record,
          { called, words },
        ]),
    ),
    rests,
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

/** Looks at one worktree after the other, and rests after each: whoever looks
 * can do something else before the next. */
export async function* lookElsewhere(
  others: readonly OtherCheckout[],
  { outstanding, asked: questions }: OwnPlan,
): AsyncGenerator<undefined, OthersHave> {
  const built = new Map<string, There[]>(),
    asked = new Map<string, AskedThere[]>(),
    unread: string[] = [],
    rests: OthersHave["rests"] = [];
  if (outstanding.size)
    for (const other of others) {
      // One that is closed to us, locked, damaged, or of a release that keeps
      // it otherwise is told, and stops nothing.
      try {
        const found = await haveThere(
          other,
          questions.get(other.root) ?? [],
          outstanding,
        );
        for (const [id, one] of found.built)
          built.set(id, [...(built.get(id) ?? []), one]);
        for (const [id, one] of found.asked)
          asked.set(id, [...(asked.get(id) ?? []), one]);
        rests.push(...found.rests);
      } catch {
        unread.push(other.name);
      }
      yield;
    }
  return { built, asked, unread, rests };
}
export async function othersHave(
  others: readonly OtherCheckout[],
  own: OwnPlan,
  signal?: AbortSignal,
): Promise<OthersHave> {
  const look = lookElsewhere(others, own);
  for (;;) {
    signal?.throwIfAborted();
    const { done, value } = await look.next();
    if (done) return value;
  }
}

/** The questions that were asked there about a record of this plan. One of its
 * ID that says something else is another record. */
export const askedAbout = ({ asked }: OthersHave, record: PlanItem): string[] =>
  (asked.get(record.id) ?? []).flatMap(({ called, words }) =>
    words === wordsOf(record) ? [called] : [],
  );
/** Where a record of this plan looks built: the same words are, by code that
 * is not linked to it here as well. */
export const looksBuilt = (
  { built }: OthersHave,
  record: PlanItem,
  { linksOf }: Pick<PlanCode, "linksOf">,
): Elsewhere[] =>
  (built.get(record.id) ?? []).flatMap(({ words, code, ...one }) =>
    words === wordsOf(record) &&
    !code.every(({ record: id, identity, fingerprint }) =>
      linksOf(id).some(
        (own) => own.identity === identity && own.fingerprint === fingerprint,
      ),
    )
      ? [one]
      : [],
  );
