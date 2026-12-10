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

/** Test seam: how many times the code checks were made (not kept). */
export const codeAttentionHooks = { made: 0 };

/** `codeAttention`, kept between reads while what it reads is as it was:
 * the planning store (`storeStateKey`, its code links among it, and their
 * mark) and the code index's published state. */
export function keptCodeAttention(
  root: string,
  store: ArchitectureStore,
  designLoaded = false,
): Promise<WorkIssue[]> {
  return keptAnswerAsync(
    root,
    "code attention",
    () => {
      const state = storeStateKey(root, store);
      const graph = publishedGraph(root);
      return state && graph
        ? `${state}\u0000${graph}\u0000${codeLinkMark(store.db)}`
        : null;
    },
    () => codeAttention(root, designLoaded),
  );
}
/** The code index's published state; null when it has none to key by. */
function publishedGraph(root: string): string | null {
  const graph = openGraph(root);
  if (!graph) return "no index";
  try {
    const published = graphStore.readCommandSnapshot(graph, () =>
      graphStore.publishedCompletion(graph),
    );
    return published === null ? null : String(published);
  } finally {
    graphStore.close(graph);
  }
}

export async function codeAttention(
  root: string,
  /** The caller loaded the design folder for this answer (CodeLinkOptions). */
  designLoaded = false,
): Promise<WorkIssue[]> {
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
  // Drift needs plan versions; a project without them has none to report.
  const drift = await planDrift({ root, noSync: true, designLoaded }).catch(
    () => null,
  );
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
  return issues;
}
