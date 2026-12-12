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
import { exactBody, readFresh } from "../architecture/plan-rows.js";
import { planListing } from "../architecture/plan-entity.js";
import { jsonDocument } from "../architecture/plan-text.js";
import type { PlanItem } from "../architecture/schema.js";
import { outsideVersion } from "../architecture/plan-versions-table.js";
import { StudioError } from "./errors.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import { revisionView } from "./service-revision-index.js";
import type { ArchitectureView } from "../architecture/view.js";

export interface PickerRecord {
  id: string;
  name: string;
  kind: string;
  status: string;
  owner: string;
  document: string;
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

/** Scan just the fields needed to count matches, decoding only the page.
 * search_pre holds the lower-cased title twice (name and key), then the
 * description. A search word has no spaces, so the repeated title cannot
 * add matches. Keep ID case folding in JavaScript, including Unicode IDs. */
function planningPage(
  store: ArchitectureStore,
  view: ArchitectureView,
  q: PickerQuery,
  matches: (id: string, kind: string, text: string) => boolean,
) {
  const db = store.db;
  return readFresh(db, (fresh) => {
    if (!fresh || storeActiveRevisionId(store) !== view.id) return;
    // Leave renamed identities and text SQLite cannot represent to the view.
    if (
      db
        .prepare(
          "SELECT 1 FROM plan_records GROUP BY id HAVING COUNT(*) > 1 LIMIT 1",
        )
        .get()
    )
      return;
    const search = q.query
      ? "search_pre"
      : "CASE WHEN search_pre IS NOT NULL THEN '' END";
    const rows = db.prepare(
      `SELECT position, id, kind, ${search}
       FROM plan_records WHERE document = ? ORDER BY position`,
    );
    rows.setReturnArrays(true);
    const record = db.prepare(
      `SELECT ${exactBody("plan_records")} AS body FROM plan_records WHERE document = ? AND position = ?`,
    );
    const items: PickerRecord[] = [];
    let total = 0;
    for (const { path } of view.documents) {
      if (!jsonDocument(path)) continue;
      for (const [position, bare, kind, text] of rows.iterate(path) as Iterable<
        [number, string, string, string | null]
      >) {
        if (text === null) return;
        if (!matches("plan:" + bare, kind, text)) continue;
        if (total >= q.offset && items.length < q.limit) {
          const item = JSON.parse(
            String(record.get(path, position)!.body),
          ) as PlanItem;
          items.push(picked(planListing(item, path, position)));
        }
        total++;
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
  const native =
    q.scope === "plan"
      ? nativeDocuments(
          view,
          () => readStoreDocument(store, view.id, sourceRegistryPath).text,
        )
      : undefined;
  const leftOut = new Set(q.exclude ?? []);
  const words = q.query.toLowerCase().split(/\s+/).filter(Boolean);
  function matches(
    id: string,
    kind: string,
    fields: string | { name: string; summary: string },
  ) {
    if (q.scope === "functions" && !isFunctionKind(kind)) return false;
    if (leftOut.has(id)) return false;
    if (!words.length) return true;
    const key = id.toLowerCase();
    const text =
      typeof fields === "string"
        ? fields
        : `${fields.name} ${fields.summary}`.toLowerCase();
    return words.every((word) => key.includes(word) || text.includes(word));
  }
  const unique = q.scope === "planning" || q.scope === "functions";
  if (view.nativeRows && !q.notInVersion && unique) {
    const page = planningPage(store, view, q, matches);
    if (page) return result(page.items, page.total);
  }
  function* candidates() {
    for (const r of view.listing()) {
      if (r.kind === "owner" || r.id.startsWith("source:")) continue;
      const planned = r.id.startsWith("plan:");
      if (q.scope !== "targets" && !planned) continue;
      if (native && !native.has(r.document)) continue;
      if (unique && r.conflictOf) continue;
      if (matches(r.id, r.kind, r)) yield r;
    }
  }
  const records = q.notInVersion
    ? outsideVersion(store.db, q.notInVersion, candidates())
    : candidates();
  const items: PickerRecord[] = [];
  let total = 0;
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
