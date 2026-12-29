// SPDX-License-Identifier: MIT
/** Records still to be built that rest on one that the open version dropped.
 * Nothing of this is stored: it holds until one of the two is planned
 * otherwise, the connection is taken off, or the version ends. */
import type { CodeLinkOptions } from "./code-links-types.js";
import { bare } from "./plan-records-read.js";
import { withPlanInPieces } from "./plan-pieces.js";
import { statusJudge } from "./plan-status.js";
import {
  entriesOf,
  hasPlanVersionTables,
  openVersion,
  versionEntry,
} from "./plan-versions-table.js";
import { chunks } from "./view.js";
import type { PlanItem } from "./schema.js";
import type { WorkIssue } from "./work.js";

/** What supports a dropped record, or took its place, loses nothing by it. */
const restsNot: ReadonlySet<string> = new Set(["supports", "supersedes"]);

export async function droppedLinks(
  input: CodeLinkOptions & {
    /** Nothing where another plan is saved by now. */
    revision: string;
    /** Only what this record (`plan:R1`) rests on. */
    record?: string | undefined;
  },
): Promise<WorkIssue[]> {
  return withPlanInPieces(
    { ...input, orEmpty: true },
    ({ db }, plan, code, pause) => {
      const open = hasPlanVersionTables(db) && openVersion(db);
      if (!open || plan.revision !== input.revision) return [];
      const { records } = plan;
      const only = input.record && bare(input.record);
      /** What each record rests on of what was dropped. */
      const rests = new Map<
        string,
        Map<string, { kind: string; why: string }>
      >();
      for (const { item, reason } of db
        .prepare(
          "SELECT item, reason FROM plan_version_entries WHERE version = ? AND state = 'dropped' ORDER BY position",
        )
        .all(open.id)) {
        pause();
        const dropped = String(item);
        for (const { from, kind } of records.connectionsInto(dropped)) {
          const id = bare(from);
          if ((only && id !== only) || restsNot.has(kind)) continue;
          const on = rests.get(id) ?? new Map<string, never>();
          rests.set(id, on);
          if (!on.has(dropped))
            on.set(dropped, { kind, why: String(reason ?? "") });
        }
      }
      // Those still to be built, judged a chunk at a time.
      const judge = statusJudge(records, code, (item) =>
        versionEntry(db, open.id, item),
      );
      for (const ids of chunks([...rests.keys()])) {
        pause();
        const entries = entriesOf(db, open.id, ids);
        const planned = ids.filter(
          (id) => entries.get(id)?.state === "planned",
        );
        judge.read(planned);
        const left = new Set(
          planned.filter((id) =>
            ["planned", "unverified"].includes(judge.progress(id)),
          ),
        );
        for (const id of ids) if (!left.has(id)) rests.delete(id);
      }
      /** Of what was dropped, and of all that it is a part of. */
      const known = new Map<string, PlanItem | undefined>();
      const recordOf = (item: string) => {
        if (!known.has(item)) known.set(item, records.record(item));
        return known.get(item);
      };
      /** That another took its place is told as a change of it. */
      const isTold = (item: string) =>
        (recordOf(item)?.status ?? "superseded") !== "superseded";
      /** Whether it is within another of these that is told: that one says
       * enough. Of some that are within each other the first is told. */
      const isWithin = (item: string, others: ReadonlyMap<string, unknown>) => {
        const above = new Set<string>();
        for (let at = item; ; ) {
          const parent = recordOf(at)?.parent;
          if (!parent || above.has(bare(parent))) break;
          above.add((at = bare(parent)));
        }
        return [...above].some(
          (at) =>
            others.has(at) && isTold(at) && (!above.has(item) || at < item),
        );
      };
      const issues: WorkIssue[] = [];
      for (const [id, on] of rests) {
        pause();
        const origin = records.nativeDocuments.has(records.documentOf(id) ?? "")
          ? "authored"
          : "imported";
        for (const [dropped, { kind, why }] of on) {
          if (!isTold(dropped) || isWithin(dropped, on)) continue;
          const name = `“${recordOf(dropped)!.title.slice(0, 240)}”`,
            isPart = kind === "part-of";
          issues.push({
            id: "plan:" + id,
            kind: "dropped-target",
            origin,
            message: `${name} was dropped from the open version${why && ` (${why})`}, and this ${isPart ? "is a part of it" : "rests on it"}. Plan it again, ${isPart ? "make this a part of something else" : "take the connection off"}, or drop this too.`,
            brief: `${name} was dropped from the version`,
            target: "plan:" + dropped,
          });
        }
      }
      return issues;
    },
  );
}
