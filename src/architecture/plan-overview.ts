// SPDX-License-Identifier: MIT
/** The plan at a glance, for Studio's Overview: records by kind and status,
 * and how the design meets the code (code links by state, code items linked
 * or not, and the links most in need of attention). Everything is counted
 * as it is read, a chunk at a time, so no read holds every record. */
import type { CodeLinkOptions, CodeLinkState } from "./code-links-types.js";
import { codeKinds } from "./plan-status.js";
import { withPlan } from "./plan-versions-store.js";
import { chunks } from "./view.js";

export interface PlanOverview {
  revision: string;
  /** Records of each kind and status, in kind then status order. */
  records: { kind: string; status: string; count: number }[];
  /** Active code links by their state now. */
  links: Record<CodeLinkState, number>;
  /** Code items (module, type, function, …): how many, and how many have
   * a code link. */
  codeItems: { total: number; linked: number };
  /** The links most in need of attention (missing first, then changed,
   * moved, ambiguous and unverifiable), up to `worstLimit`. */
  /** Whether the code has been indexed (links can be checked). */
  indexed: boolean;
  worst: {
    item: string;
    title: string;
    state: CodeLinkState;
    identity: string;
    path: string;
  }[];
}

/** Most in need of attention first; `ok` never listed. */
const severity: Record<CodeLinkState, number> = {
  missing: 5,
  changed: 4,
  moved: 3,
  ambiguous: 2,
  unverifiable: 1,
  ok: 0,
};

export async function planOverview(
  input: CodeLinkOptions,
  worstLimit = 5,
): Promise<PlanOverview> {
  return withPlan({ ...input, orEmpty: true }, false, (_store, plan, code) => {
    const records = plan.records.kindStatusCounts();
    const links: Record<CodeLinkState, number> = {
      ok: 0,
      changed: 0,
      moved: 0,
      ambiguous: 0,
      missing: 0,
      unverifiable: 0,
    };
    let linked = 0;
    const worst: (Omit<PlanOverview["worst"][number], "title"> & {
      rank: number;
    })[] = [];
    // Records with links, a chunk at a time with their kinds read together.
    for (const chunk of chunks(code.records())) {
      const near = plan.records.near(chunk.map((r) => r.record.slice(5)));
      for (const { record, links: held } of chunk) {
        const item = record.slice(5);
        if (codeKinds.has(near.progressFacts(item)?.kind ?? "")) linked++;
        for (const link of held) {
          links[link.state]++;
          const rank = severity[link.state];
          if (!rank) continue;
          worst.push({
            item,
            state: link.state,
            identity: link.identity,
            path: link.path,
            rank,
          });
          // Only the worst few are kept: the rest are counted.
          worst.sort((a, b) => b.rank - a.rank);
          worst.length = Math.min(worst.length, worstLimit);
        }
      }
    }
    const total = records
      .filter((r) => codeKinds.has(r.kind))
      .reduce((n, r) => n + r.count, 0);
    return {
      revision: plan.revision,
      records,
      links,
      codeItems: { total, linked },
      indexed: !!code.graph,
      worst: worst.map(({ item, state, identity, path }) => ({
        item,
        title: plan.records.record(item)?.title ?? "",
        state,
        identity,
        path,
      })),
    };
  });
}
