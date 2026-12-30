// SPDX-License-Identifier: MIT
/** Needs attention for the code side (each issue opens its record) of the design: requirement links whose
 * code or record changed since review, and planned connections the code
 * contradicts. Read from the last code index; Studio never indexes here. */
import { checkCodeLinks } from "../architecture/code-links.js";
import { listCodeLinks } from "../architecture/code-links-list.js";
import type { ResolvedCodeLink } from "../architecture/code-links-types.js";
import { planDrift, type PlanDrift } from "../architecture/plan-drift.js";
import { driftTitles } from "../architecture/drift-titles.js";
import { codeLinkMark } from "../architecture/code-link-changes.js";
import { openGraph } from "../architecture/stored-graph.js";
import {
  keptAnswerAsync,
  storeStateKey,
} from "../architecture/plan-status-memo.js";
import type { ArchitectureStore } from "../architecture/store.js";
import { fileIdentity } from "../shared/file-identity.js";
import { hasActiveCodeLink } from "../architecture/store-records.js";
import * as graphStore from "../graph/store.js";
import { fileStatKey } from "../graph/store-connection.js";
import { registeredSource } from "../graph/live-inventory.js";
import { storagePath } from "../storage/local.js";
import { PlanVersionError } from "../architecture/plan-versions.js";
import type { z } from "zod";
import type { workIssueSchema } from "../architecture/schema.js";

type WorkIssue = z.infer<typeof workIssueSchema>;
const stateWords: Record<string, string> = {
  changed: "its code changed",
  moved: "its code moved",
  ambiguous: "its code can no longer be told apart",
  missing: "its code is no longer found",
  unverifiable: "its code cannot be checked",
};

/** The same of the code by its name, in a few words. */
const briefWords: Record<string, string> = {
  changed: "changed",
  moved: "moved",
  ambiguous: "is there twice",
  missing: "is gone",
  unverifiable: "cannot be checked",
};

/** Test seams: how many times the code checks were made (not kept), how
 * many times their kept answer's key was taken (it opens the code index),
 * a hook run before drift is read (a test makes it fail once), and ones run
 * before the key opens the code index and after it read its sequence. */
export const codeAttentionHooks: {
  made: number;
  keyed: number;
  /** How many records alone were looked at again. */
  again: number;
  beforeDrift?: () => void;
  beforeGraphOpen?: () => void;
  afterGraphSequence?: () => void;
} = {
  made: 0,
  keyed: 0,
  again: 0,
};

/** Answers of more issues than this are made again on each read rather
 * than kept: memory stays flat however much the checks find. */
export const keptIssueLimit = 5000;

/** `codeAttention`, kept between reads while what it reads is as it was:
 * the planning store (`storeStateKey`, its code links among it, and their
 * mark), the code index's published state, and the source tree, which only
 * a watch that has every change it noticed in the index (`settled`)
 * answers for. With nothing watching the tree, nothing is kept. */
export function keptCodeAttention(
  root: string,
  store: ArchitectureStore,
  designLoaded = false,
): Promise<WorkIssue[]> {
  // With no active code link there is no linked code to check and no record
  // with code for drift to compare: an empty, complete answer, read from the
  // store alone. Nothing to make, so nothing is kept and no key is taken
  // (the key opens the code index).
  if (noCodeLinks(root, store)) return Promise.resolve([]);
  return keptAnswerAsync(
    root,
    "code attention",
    () => codeAttentionKey(root, store),
    () => codeChecks(root, designLoaded),
    // An answer a part of which failed is given, never kept.
    (checks) => checks.complete && checks.issues.length <= keptIssueLimit,
    // Copies: a caller that changes an issue must not change the kept one.
  ).then((checks) => checks.issues.map((issue) => ({ ...issue })));
}
/** What the code checks are made from but for the files as they are now. */
export function codeStateKey(root: string, store: ArchitectureStore) {
  const state = storeStateKey(root, store);
  const mark = codeLinkMark(store.db);
  const graph = publishedGraph(root);
  return state && graph && mark !== null
    ? JSON.stringify([state, graph, mark])
    : null;
}
/** What such a key says of all but the plan itself: the code index, the code
 * links and the files. */
export const besideThePlan = (key: string) =>
  JSON.stringify((JSON.parse(key) as unknown[]).slice(1));
/** What the code checks are made from, as a key; null when nothing can say
 * that it is as it was. */
export async function codeAttentionKey(
  root: string,
  store: ArchitectureStore,
): Promise<string | null> {
  codeAttentionHooks.keyed++;
  const source = registeredSource(root);
  if (!source?.settled || !(await source.settled())) return null;
  // Read from the request's own connection, held from here to the end of
  // the key: another request may have refreshed the reader and closed
  // it meanwhile, and then the store this answer was asked of is gone
  // (a miss, nothing kept).
  if (store.closed) return null;
  const state = storeStateKey(root, store);
  // Without the code links' mark, a link written since would not show.
  const mark = codeLinkMark(store.db);
  const graph = publishedGraph(root);
  return state && graph && mark !== null
    ? JSON.stringify([state, graph, mark, source.notices()])
    : null;
}
/** Of a project whose code was never read. */
export const noIndex = "no index";

/** The code index's published state, read small: the store file's state
 * (`fileStatKey`) before and after the sequence each publication advances
 * (and any graph write removes) is read, so a hit reads no inventory; null
 * when it has none to key by, or the file changed or went meanwhile. */
export function publishedGraph(root: string): string | null {
  const path = storagePath(root, "graph");
  const before = fileStatKey(path);
  codeAttentionHooks.beforeGraphOpen?.();
  let graph;
  try {
    graph = openGraph(root);
  } catch {
    // Replaced or removed while it was opened: no key, as for a change.
    return null;
  }
  if (!graph) return before === undefined ? noIndex : null;
  try {
    const sequence = graphStore.readCommandSnapshot(graph, () =>
      graphStore.completionSequence(graph),
    );
    codeAttentionHooks.afterGraphSequence?.();
    if (sequence === null || before === undefined) return null;
    return fileStatKey(path) === before ? `${before}\u0000${sequence}` : null;
  } finally {
    graphStore.close(graph);
  }
}

export async function codeAttention(
  root: string,
  /** The caller loaded the design folder for this answer (CodeLinkOptions). */
  designLoaded = false,
): Promise<WorkIssue[]> {
  return (await codeChecks(root, designLoaded)).issues;
}

/** Code that is gone, then what the code does unplanned or lacks, then what
 * changed. */
function byWeight(
  issues: WorkIssue[],
  gone: ReadonlySet<WorkIssue>,
  unplanned: ReadonlySet<WorkIssue>,
) {
  const weight = (issue: WorkIssue) =>
    gone.has(issue)
      ? 0
      : unplanned.has(issue)
        ? 1
        : issue.kind === "plan-drift"
          ? 2
          : 3;
  return issues.sort((a, b) => weight(a) - weight(b));
}

/** Where plan and code differ, as far as it is listed, and how often in all:
 * by the records' IDs, to be told by their names as they are then. */
export interface Differences {
  missing: { from: string; to: string; kind: string }[];
  unplanned: { from: string; to: string; kinds: string[] }[];
  total: number;
}
const differences = (drift: PlanDrift): Differences => ({
  missing: drift.missing.map(({ from, to, kind }) => ({ from, to, kind })),
  unplanned: drift.unplanned.map(({ from, to, kinds }) => ({
    from,
    to,
    kinds,
  })),
  total: drift.missingTotal + drift.unplannedTotal,
});

/** The code checks' issues, the worst first, and whether every part was read: drift that
 * failed (other than for a project with no plan) leaves it incomplete. */
export async function codeChecks(
  root: string,
  designLoaded: boolean,
): Promise<{
  issues: WorkIssue[];
  complete: boolean;
  differ: Differences | null;
}> {
  codeAttentionHooks.made++;
  const links = await checkCodeLinks({ root, noSync: true, designLoaded });
  // Drift needs a plan; a project without one has none to report. Any
  // other failure is reported by leaving the answer incomplete.
  let complete = true;
  const drift = await Promise.resolve()
    .then(() => {
      codeAttentionHooks.beforeDrift?.();
      return planDrift({ root, noSync: true, designLoaded });
    })
    .catch((error: unknown) => {
      if (!(error instanceof PlanVersionError && error.code === "no-plan"))
        complete = false;
      return null;
    });
  const differ = drift && differences(drift);
  return {
    issues: await issuesOf(root, links.links, differ, designLoaded),
    complete,
    differ,
  };
}

/** The records whose issues can be others now that `changed` are, though plan
 * and code `differ` as before: those, and any that is told to differ from one
 * of them by its name. */
export function toldAnew(
  differ: Differences | null,
  changed: readonly string[],
): string[] {
  const about = new Set(changed);
  for (const { from, to } of [
    ...(differ?.missing ?? []),
    ...(differ?.unplanned ?? []),
  ])
    if (about.has(to)) about.add(from);
  return [...about];
}
/** What the code checks find of these records alone, each record's as
 * `codeChecks` gives them, where plan and code `differ` as they did. */
export async function codeChecksOf(
  root: string,
  records: readonly string[],
  differ: Differences | null,
): Promise<WorkIssue[]> {
  codeAttentionHooks.again += records.length;
  const { links } = await listCodeLinks({
    root,
    noSync: true,
    designLoaded: true,
    recordIds: records,
  });
  const about = new Set(records);
  const from = <T extends { from: string }>(rows: readonly T[]) =>
    rows.filter((row) => about.has(row.from));
  return issuesOf(
    root,
    links,
    differ && {
      missing: from(differ.missing),
      unplanned: from(differ.unplanned),
      total: differ.total,
    },
    true,
    differ
      ? differ.total > differ.missing.length + differ.unplanned.length
      : false,
  );
}

async function issuesOf(
  root: string,
  links: readonly ResolvedCodeLink[],
  differ: Differences | null,
  designLoaded: boolean,
  /** Drift is read one page at a time (a hang backstop): when the page holds
   * fewer than there are, each listed gap says how many there are in all. */
  more = !!differ &&
    differ.total > differ.missing.length + differ.unplanned.length,
): Promise<WorkIssue[]> {
  const issues: WorkIssue[] = [],
    gone = new Set<WorkIssue>();
  for (const r of links) {
    const reasons = [
      ...(stateWords[r.state] ? [stateWords[r.state]!] : []),
      ...(r.recordChanged ? ["the record changed"] : []),
    ];
    if (!reasons.length) continue;
    const { name } = r.link.symbol,
      word = briefWords[r.state];
    const issue: WorkIssue = {
      id: r.link.record,
      kind: "linked-code",
      brief: word
        ? `its code ${name} ${word}`
        : `changed since ${name} was last looked at`,
      message: `Link to ${r.link.symbol.name} in ${r.link.symbol.path}: ${reasons.join(" and ")} since it was reviewed. Review it, then accept or remove the link.`,
      origin: "authored",
      target: r.link.symbol.path,
    };
    if (r.state === "missing") gone.add(issue);
    issues.push(issue);
  }
  const missing = differ?.missing ?? [],
    unplanned = differ?.unplanned ?? [];
  // Records by title (by ID when the record has none), as the graph names them.
  const titles = await driftTitles(
    root,
    [...missing, ...unplanned],
    designLoaded,
  );
  const named = (id: string) => titles[id] ?? id.replace(/^plan:/, "");
  /** A name can be a whole sentence: in a line it stands in marks. */
  const quoted = (id: string) => `“${named(id)}”`;
  const without = briefsOf(missing, (rows) =>
    rows.length === 1
      ? unseen(rows[0]!.kind, quoted(rows[0]!.to))
      : `${rows.length} planned connections are not in the code`,
  );
  const unnamed = briefsOf(unplanned, (rows) => {
    const kinds = new Set(rows.flatMap((d) => d.kinds));
    const verb = (kinds.size === 1 && verbs[[...kinds][0]!]) || "use";
    return rows.length === 1
      ? `also ${verb}s ${quoted(rows[0]!.to)}`
      : `${verb}s ${rows.length} things that the plan does not name`;
  });
  const counted = more && differ ? { kindTotal: differ.total } : {};
  for (const d of missing)
    issues.push({
      id: d.from,
      kind: "plan-drift",
      brief: without.get(d.from)!,
      message: `The plan says ${named(d.from)} ${d.kind} ${named(d.to)}, but the code does not show it.`,
      origin: "authored",
      target: d.to,
      ...counted,
    });
  const besides = new Set<WorkIssue>();
  for (const d of unplanned) {
    const issue: WorkIssue = {
      id: d.from,
      kind: "plan-drift",
      brief: unnamed.get(d.from)!,
      message: `The code connects ${named(d.from)} to ${named(d.to)}${d.kinds.length ? ` (${d.kinds.join(", ")})` : ""}, which the plan does not.`,
      origin: "authored",
      target: d.to,
      ...counted,
    };
    besides.add(issue);
    issues.push(issue);
  }
  return byWeight(issues, gone, besides);
}

/** How a connection is said of the record it goes from, where it is more than
 * that one uses the other. */
const verbs: Record<string, string> = {
  extends: "extend",
  implements: "implement",
  tests: "test",
};
/** What is not done has to be said as it was planned: code that does not call
 * something can use it all the same. */
const planned: Record<string, string> = {
  ...verbs,
  "depends-on": "use",
  calls: "call",
  imports: "import",
};
/** A planned connection that the code does not show. */
function unseen(kind: string, to: string) {
  if (kind === "part-of") return `should be in ${to}, and is not`;
  if (kind === "uses-type") return `should use ${to} as a type, and does not`;
  const verb = planned[kind];
  return verb
    ? `should ${verb} ${to}, and does not`
    : `should go with ${to}, and does not`;
}
/** What is wrong with each record's rows, in a few words for all of them. */
function briefsOf<T extends { from: string }>(
  rows: readonly T[],
  say: (rows: T[]) => string,
) {
  const by = new Map<string, T[]>();
  for (const row of rows) {
    const known = by.get(row.from);
    if (known) known.push(row);
    else by.set(row.from, [row]);
  }
  return new Map([...by].map(([id, of]) => [id, say(of)]));
}

/** Whether the planning store holds no active code link, as the file its
 * path names now holds it: Studio's long-lived handle reads the file it
 * opened, so the answer stands only while the path still names that file
 * after the read (one replaced since is not what the handle reads). A
 * frozen copy is its own store. */
function noCodeLinks(root: string, store: ArchitectureStore): boolean {
  if (hasActiveCodeLink(store.db)) return false;
  if (store.snapshotSource) return true;
  return (
    !!store.opened &&
    store.opened === fileIdentity(storagePath(root, "planning"))
  );
}
