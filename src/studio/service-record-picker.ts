// SPDX-License-Identifier: MIT
/** Record pickers in Studio: one page of the records a revision shows that
 * match a search, so a picker never lists a whole plan. The revision's index
 * is kept per Studio (`service-revision-index.ts`). */
import { nativePlanDocuments } from "../architecture/plan-pages.js";
import { isFunctionKind } from "../architecture/function-design.js";
import { sourceRegistryPath } from "../architecture/import-merge.js";
import {
  readStoreDocument,
  storeActiveRevisionId,
  type ArchitectureStore,
} from "../architecture/store.js";
import {
  exactBody,
  jsonReadable,
  readFresh,
} from "../architecture/plan-rows.js";
import { planListing } from "../architecture/plan-entity.js";
import { jsonDocument } from "../architecture/plan-text.js";
import { planKinds, type PlanItem } from "../architecture/schema.js";
import { outsideVersion } from "../architecture/plan-versions-table.js";
import { StudioError } from "./errors.js";
import type { ArchitectureAccess } from "../architecture/access.js";
import { revisionView } from "./service-revision-index.js";
import type { ArchitectureView } from "../architecture/view.js";

export interface PickerRecord {
  id: string;
  name: string;
  kind: string;
  status: string;
  owner: string;
  document: string;
  exact?: true;
}
/** Which records a picker offers: the native plan's records, the ones a
 * version plans (`plan`); every planning record with its own identity, the
 * ones a record can be part of (`planning`), just its functions and methods
 * (`functions`); or any record a link can name
 * (`targets`: not owners or retained source). */
export type PickerScope = "plan" | "planning" | "functions" | "targets";
export interface PickerQuery {
  revision?: string;
  query: string;
  scope: PickerScope;
  /** Design search puts an exact planning ID before the other matches. */
  exactFirst?: boolean;
  /** Leave out the records planned in this version. */
  notInVersion?: string;
  /** Leave out these record IDs (`plan:R1`). */
  exclude?: readonly string[];
  offset: number;
  limit: number;
}

function nativeDocuments(view: ArchitectureView, registry: () => string) {
  const paths = view.documents.map((d) => d.path);
  return new Set(
    nativePlanDocuments(paths, () =>
      paths.includes(sourceRegistryPath) ? registry() : undefined,
    ),
  );
}

function picked({
  id,
  name,
  kind,
  status,
  owner,
  document,
}: PickerRecord): PickerRecord {
  return { id, name, kind, status, owner, document };
}

/** The documents of the project's own plan: a version takes only their
 * records. */
export const planDocuments = (
  store: ArchitectureStore,
  view: ArchitectureView,
) =>
  nativeDocuments(
    view,
    () => readStoreDocument(store, view.id, sourceRegistryPath).text,
  );

// A revision's IDs never change. Remember only whether they repeat,
// without keeping the view alive after Studio moves to another revision.
const repeatedIds = new WeakMap<ArchitectureView, boolean>();
/** Whether an ID is in the rows more than once, asked while they are those of
 * `view`. */
export function repeatsRecordIds(
  db: ArchitectureStore["db"],
  view: ArchitectureView,
): boolean {
  let repeated = repeatedIds.get(view);
  if (repeated === undefined) {
    repeated = !!db
      .prepare(
        "SELECT 1 FROM plan_records GROUP BY id HAVING COUNT(*) > 1 LIMIT 1",
      )
      .get();
    repeatedIds.set(view, repeated);
  }
  return repeated;
}

/** Count and page with the same filter. search_pre contains the lower-cased
 * title twice, then the description. A word cannot cross the spaces between
 * them. SQLite lower handles ASCII. For other IDs use the store's JavaScript
 * lower on the full ID, since case conversion can depend on the prefix. */
function planningPage(
  store: ArchitectureStore,
  view: ArchitectureView,
  q: PickerQuery,
  words: readonly string[],
  first: PickerRecord | undefined,
) {
  if (!jsonReadable(q.query) || q.exclude?.some((id) => !jsonReadable(id)))
    return;
  const db = store.db;
  return readFresh(db, (fresh) => {
    if (!fresh || storeActiveRevisionId(store) !== view.id) return;
    // Leave renamed identities to the view.
    if (repeatsRecordIds(db, view)) return;
    const conditions: string[] = [];
    const args: string[] = [];
    if (first) {
      conditions.push("id <> ?");
      args.push(first.id.slice(5));
    }
    if (q.scope === "functions") {
      conditions.push("kind IN (SELECT value FROM json_each(?))");
      args.push(JSON.stringify(planKinds.filter(isFunctionKind)));
    }
    if (q.exclude?.length) {
      conditions.push("'plan:' || id NOT IN (SELECT value FROM json_each(?))");
      args.push(JSON.stringify(q.exclude));
    }
    const folded = `CASE WHEN length(id) = octet_length(id)
      THEN lower('plan:' || id) ELSE pym_lower('plan:' || id) END`;
    for (const word of words) {
      conditions.push(`(instr(search_pre, ?) OR instr(${folded}, ?))`);
      args.push(word, word);
    }
    const where = conditions.join(" AND ") || "1";
    const count = db.prepare(
      `SELECT COUNT(*) FILTER (WHERE ${where}) AS matches,
              COUNT(*) != COUNT(search_pre) AS unread
       FROM plan_records WHERE document = ?`,
    );
    const page = db.prepare(
      `SELECT position, ${exactBody("plan_records")} AS body
       FROM plan_records WHERE document = ? AND ${where}
       ORDER BY position LIMIT ? OFFSET ?`,
    );
    const items = first && !q.offset ? [first] : [];
    let total = first ? 1 : 0;
    for (const { path } of view.documents) {
      if (!jsonDocument(path)) continue;
      const tally = count.get(...args, path)!;
      if (tally.unread) return;
      const matches = Number(tally.matches);
      const skip = Math.max(0, q.offset - total);
      total += matches;
      if (matches <= skip || items.length === q.limit) continue;
      const limit = q.limit - items.length;
      for (const row of page.iterate(path, ...args, limit, skip)) {
        const item = JSON.parse(String(row.body)) as PlanItem;
        items.push(picked(planListing(item, path, Number(row.position))));
      }
    }
    return { items, total };
  });
}

/** One page of matching records, in the revision's order, and how many match. */
export async function recordPickerPage(
  access: ArchitectureAccess,
  q: PickerQuery,
): Promise<{
  items: PickerRecord[];
  total: number;
  nextOffset: number | null;
}> {
  if (
    !Number.isSafeInteger(q.offset) ||
    q.offset < 0 ||
    !Number.isSafeInteger(q.limit) ||
    q.limit < 1 ||
    q.limit > 100
  )
    throw new StudioError(
      400,
      "A record page needs a nonnegative offset and a limit from 1 to 100",
    );
  if (q.query.length > 256)
    throw new StudioError(400, "A record search is at most 256 characters");
  const read = await revisionView(access, q.revision);
  if (!read) return { items: [], total: 0, nextOffset: null };
  const { view, store } = read;
  const native = q.scope === "plan" ? planDocuments(store, view) : undefined;
  const leftOut = new Set(q.exclude ?? []);
  // Each word is a substring condition. A longer word already requires
  // every word it contains, and repetitions need only one check per row.
  const terms = [
    ...new Set(q.query.toLowerCase().split(/\s+/).filter(Boolean)),
  ];
  const words = terms.filter(
    (word) => !terms.some((other) => other !== word && other.includes(word)),
  );
  function matches(
    id: string,
    kind: string,
    fields: { name: string; summary: string },
  ) {
    if (q.scope === "functions" && !isFunctionKind(kind)) return false;
    if (leftOut.has(id)) return false;
    if (!words.length) return true;
    const key = id.toLowerCase();
    const text = `${fields.name} ${fields.summary}`.toLowerCase();
    return words.every((word) => key.includes(word) || text.includes(word));
  }
  // As in the record browser, only an ID with its own identity can
  // come first. Count it once, before applying the requested offset.
  let first: PickerRecord | undefined;
  if (q.exactFirst && q.scope === "planning" && !q.notInVersion && q.query) {
    const id = "plan:" + q.query.replace(/^plan:/, "");
    const record = view.entity(id);
    if (record?.id === id && !record.conflictOf && !leftOut.has(id))
      first = { ...picked(record), exact: true };
  }
  const unique = q.scope === "planning" || q.scope === "functions";
  if (view.nativeRows && !q.notInVersion && unique) {
    const page = planningPage(store, view, q, words, first);
    if (page) return result(page.items, page.total);
  }
  function* candidates() {
    for (const r of view.listing()) {
      if (r.kind === "owner" || r.id.startsWith("source:")) continue;
      const planned = r.id.startsWith("plan:");
      if (q.scope !== "targets" && !planned) continue;
      if (native && !native.has(r.document)) continue;
      if (unique && r.conflictOf) continue;
      if (r.id !== first?.id && matches(r.id, r.kind, r)) yield r;
    }
  }
  const records = q.notInVersion
    ? outsideVersion(store.db, q.notInVersion, candidates())
    : candidates();
  const items = first && !q.offset ? [first] : [];
  let total = first ? 1 : 0;
  for (const r of records) {
    if (total >= q.offset && items.length < q.limit) items.push(picked(r));
    total++;
  }
  return result(items, total);

  function result(items: PickerRecord[], total: number) {
    const next = q.offset + items.length;
    return { items, total, nextOffset: next < total ? next : null };
  }
}
