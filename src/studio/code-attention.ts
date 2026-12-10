// SPDX-License-Identifier: MIT
/** Needs attention for the code side (each issue opens its record) of the design: requirement links whose
 * code or record changed since review, and planned connections the code
 * contradicts. Read from the last code index; Studio never indexes here. */
import { checkCodeLinks } from "../architecture/code-links.js";
import { planDrift } from "../architecture/plan-drift.js";
import { driftTitles } from "./drift-titles.js";
import { codeLinkMark } from "../architecture/code-link-changes.js";
import { openGraph } from "../architecture/code-links-graph.js";
import {
  keptAnswerAsync,
  storeStateKey,
} from "../architecture/plan-status-memo.js";
import type { ArchitectureStore } from "../architecture/store.js";
import * as graphStore from "../graph/store.js";
import { registeredSource } from "../graph/live-inventory.js";
import { statSync } from "node:fs";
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

/** Test seams: how many times the code checks were made (not kept), and a
 * hook run before drift is read (a test makes it fail once). */
export const codeAttentionHooks: { made: number; beforeDrift?: () => void } = {
  made: 0,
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
  return keptAnswerAsync(
    root,
    "code attention",
    async () => {
      const source = registeredSource(root);
      if (!source?.settled || !(await source.settled())) return null;
      const state = storeStateKey(root, store);
      const graph = publishedGraph(root);
      return state && graph
        ? [state, graph, codeLinkMark(store.db), source.notices()].join(
            "\u0000",
          )
        : null;
    },
    // With no active code link there is no linked code to check and no
    // record with code for drift to compare: an empty, complete answer,
    // read from the store alone (no graph opened or loaded).
    () =>
      hasActiveCodeLink(store)
        ? codeChecks(root, designLoaded)
        : Promise.resolve({ issues: [], complete: true }),
    // An answer a part of which failed is given, never kept.
    (checks) => checks.complete && checks.issues.length <= keptIssueLimit,
  ).then((checks) => checks.issues);
}
/** The code index's published state, read small: the store file's
 * identity and the sequence each publication advances (and any graph write
 * removes), so a hit reads no inventory; null when it has none to key by. */
function publishedGraph(root: string): string | null {
  const graph = openGraph(root);
  if (!graph) return "no index";
  try {
    const sequence = graphStore.readCommandSnapshot(graph, () =>
      graphStore.completionSequence(graph),
    );
    if (sequence === null) return null;
    const file = statSync(storagePath(root, "graph"), { bigint: true });
    return `${file.dev}:${file.ino}:${sequence}`;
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

/** The code checks' issues, and whether every part was read: drift that
 * failed (other than for a project with no plan) leaves it incomplete. */
async function codeChecks(
  root: string,
  designLoaded: boolean,
): Promise<{ issues: WorkIssue[]; complete: boolean }> {
  codeAttentionHooks.made++;
  const issues: WorkIssue[] = [];
  const links = await checkCodeLinks({ root, noSync: true, designLoaded });
  for (const r of links.links) {
    const reasons = [
      ...(stateWords[r.state] ? [stateWords[r.state]!] : []),
      ...(r.recordChanged ? ["the record changed"] : []),
    ];
    if (!reasons.length) continue;
    issues.push({
      id: r.link.record,
      kind: "linked-code",
      message: `Link to ${r.link.symbol.name} in ${r.link.symbol.path}: ${reasons.join(" and ")} since it was reviewed. Review it, then accept or remove the link.`,
      origin: "authored",
      target: r.link.symbol.path,
    });
  }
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
  // Records by title (by ID when the record has none), as the graph names them.
  const titles = drift
    ? await driftTitles(
        root,
        [...drift.missing, ...drift.unplanned],
        designLoaded,
      )
    : {};
  const named = (id: string) => titles[id] ?? id.replace(/^plan:/, "");
  for (const d of drift?.missing ?? [])
    issues.push({
      id: d.from,
      kind: "plan-drift",
      message: `The plan says ${named(d.from)} ${d.kind} ${named(d.to)}, but the code does not show it.`,
      origin: "authored",
      target: d.to,
    });
  for (const d of drift?.unplanned ?? [])
    issues.push({
      id: d.from,
      kind: "plan-drift",
      message: `The code connects ${named(d.from)} to ${named(d.to)}${d.kinds.length ? ` (${d.kinds.join(", ")})` : ""}, which the plan does not.`,
      origin: "authored",
      target: d.to,
    });
  // Drift is read one page at a time (a hang backstop): when the page holds
  // fewer than there are, each listed gap says how many there are in all.
  const listed = (drift?.missing.length ?? 0) + (drift?.unplanned.length ?? 0);
  const total = drift ? drift.missingTotal + drift.unplannedTotal : 0;
  if (total > listed)
    for (const issue of issues)
      if (issue.kind === "plan-drift") issue.kindTotal = total;
  return { issues, complete };
}

/** Whether the store holds any active code link: one row looked up. */
const hasActiveCodeLink = (store: ArchitectureStore) =>
  !!store.db
    .prepare("SELECT 1 FROM code_links WHERE removed = 0 LIMIT 1")
    .get();
