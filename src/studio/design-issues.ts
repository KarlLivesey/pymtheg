// SPDX-License-Identifier: MIT
/** What is wrong with the connections of records and designs, kept by what it
 * rests on: the designs as they were read, and of each record its connections.
 * After a save only the records whose connections are others are looked at.
 * Kept in a temporary table, so none of it grows in memory. */
import type { DatabaseSync as Database } from "node:sqlite";
import type { WorkIssue } from "../architecture/work.js";
import { loadConfig } from "../project/config.js";
import { hash, json } from "../shared/identity.js";
import {
  designsMark,
  sourceAttention,
  type DesignsRead,
  type SourcePlans,
} from "./service-source-attention.js";
import type { SourceCatalogues } from "./service-source-catalogue.js";

export interface KeptDesignIssues {
  db: Database;
  /** What all rows rest on; none where there are no rows to go on from. */
  on?:
    | {
        config: string | null;
        read: DesignsRead;
        /** The files that were captured, by a connection or an import. */
        captured: ReadonlySet<string>;
        /** The files that a connection names. */
        linked: ReadonlySet<string>;
      }
    | undefined;
}
export function keepDesignIssues(db: Database): KeptDesignIssues {
  db.exec(
    "CREATE TEMP TABLE design_issues (id TEXT PRIMARY KEY, digest TEXT NOT NULL, issues TEXT NOT NULL) WITHOUT ROWID",
  );
  return { db };
}

const fileOf = (id: string) => id.slice("source:".length, id.lastIndexOf("#"));
type Plan = SourcePlans[number];
const linkedBy = ({ record }: Plan) =>
  record.links
    .filter(({ target }) => target.startsWith("source:"))
    .map(({ target }) => fileOf(target));
const expectedBy = ({ record }: Plan) =>
  [
    record.sourceExpectations ?? {},
    ...Object.values(record.sourceRoots ?? {}).map((root) => root.expectations),
  ].flatMap((expected) => Object.keys(expected).map(fileOf));
/** What its row is found by: two IDs that differ only in half a character would
 * be one as the text of a row. */
const keyOf = ({ entity }: Plan) => JSON.stringify(entity.id);
/** All that `sourcePlanningIssues` reads of a record. */
const digestOf = ({ record, origin }: Plan) =>
  hash(
    json([
      origin,
      record.links.filter(({ target }) => target.startsWith("source:")),
      record.sourceExpectations ?? null,
      record.sourceRoots ?? null,
    ]),
  );

/** The issues of all these records, as `sourceAttention` finds them, and the
 * designs they were found by. `mark` says how those are now that the last
 * ones were found by. */
export async function designIssues(
  kept: KeptDesignIssues,
  sources: SourceCatalogues,
  plans: SourcePlans,
  mark: string | undefined,
  signal: AbortSignal,
): Promise<{ issues: WorkIssue[]; read: DesignsRead | undefined }> {
  const config = (await loadConfig(sources.root)).hash;
  const digests = new Map(plans.map((plan) => [plan, digestOf(plan)]));
  const linked = new Set(plans.flatMap(linkedBy));
  const again = await savedOnly(
    kept,
    sources,
    plans,
    { digests, linked, config, mark },
    signal,
  );
  if (again) return again;
  kept.on = undefined;
  const { issues, read, captured } = await sourceAttention(
    sources,
    plans,
    signal,
  );
  // What was not read whole is asked again, whatever it says.
  if (!read || !captured) return { issues, read };
  kept.db.exec("DELETE FROM temp.design_issues");
  keep(kept.db, plans, { digests, read, captured }, issues);
  kept.on = { config, read, captured, linked };
  return { issues, read };
}

/** Looks only at the records whose connections were saved since. None where
 * that does not say all: what a record is told can rest on a file that only
 * the design of another one brings in. */
async function savedOnly(
  kept: KeptDesignIssues,
  sources: SourceCatalogues,
  plans: SourcePlans,
  now: {
    digests: ReadonlyMap<Plan, string>;
    linked: ReadonlySet<string>;
    config: string | null;
    mark: string | undefined;
  },
  signal: AbortSignal,
) {
  const { db, on } = kept;
  if (!on || on.config !== now.config || designsMark(on.read) !== now.mark)
    return;
  const row = db.prepare(
    "SELECT digest, issues FROM temp.design_issues WHERE id = ?",
  );
  const isGone = [...on.linked].some((file) => !now.linked.has(file));
  const changed = plans.filter(
    (plan) =>
      row.get(keyOf(plan))?.digest !== now.digests.get(plan) ||
      // A file that is named no more may have brought in what this one rests on.
      (isGone && expectedBy(plan).some((file) => !now.linked.has(file))),
  );
  let { read, captured } = on;
  if (changed.length) {
    const found = await sourceAttention(sources, changed, signal);
    if (!found.read || !found.captured) return;
    const { read: newly, captured: these } = found;
    // Another by now than what the others were found by.
    if (
      Object.entries(newly).some(
        ([file, digest]) => Object.hasOwn(read, file) && read[file] !== digest,
      )
    )
      return;
    // Not brought in by its own design, though another one does or tried to.
    if (
      changed
        .flatMap(expectedBy)
        .some(
          (file) =>
            !these.has(file) && (captured.has(file) || now.linked.has(file)),
        )
    )
      return;
    const more = [...these].filter((file) => !captured.has(file));
    if (more.length) {
      const isNew = new Set(more),
        here = new Set(changed);
      if (
        plans.some(
          (plan) =>
            !here.has(plan) && expectedBy(plan).some((file) => isNew.has(file)),
        )
      )
        return;
      captured = new Set([...captured, ...more]);
    }
    read = { ...read, ...newly };
    keep(
      db,
      changed,
      { digests: now.digests, read, captured: these },
      found.issues,
    );
  }
  // One that comes back is looked at again: the others may have changed.
  db.prepare(
    "DELETE FROM temp.design_issues WHERE id NOT IN (SELECT value FROM json_each(?))",
  ).run(JSON.stringify(plans.map(keyOf)));
  kept.on = { ...on, read, captured, linked: now.linked };
  return {
    issues: plans.flatMap(
      (plan) => JSON.parse(String(row.get(keyOf(plan))!.issues)) as WorkIssue[],
    ),
    read,
  };
}

function keep(
  db: Database,
  plans: SourcePlans,
  by: {
    digests: ReadonlyMap<Plan, string>;
    read: DesignsRead;
    captured: ReadonlySet<string>;
  },
  issues: readonly WorkIssue[],
) {
  const of = new Map<string, WorkIssue[]>();
  for (const issue of issues) {
    const those = of.get(issue.id);
    if (those) those.push(issue);
    else of.set(issue.id, [issue]);
  }
  const put = db.prepare(
    "INSERT OR REPLACE INTO temp.design_issues VALUES (?, ?, ?)",
  );
  for (const plan of plans) {
    // There, and yet it could not be captured: that is tried again each time.
    const isUnsure = linkedBy(plan).some(
      (file) => !by.captured.has(file) && by.read[file] !== null,
    );
    put.run(
      keyOf(plan),
      isUnsure ? "" : by.digests.get(plan)!,
      JSON.stringify(of.get(plan.entity.id) ?? []),
    );
  }
}
