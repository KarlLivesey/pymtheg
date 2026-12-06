// SPDX-License-Identifier: MIT
/** Record pickers in Studio: one page of the records a revision shows that
 * match a search, so a picker never lists a whole plan. A revision never
 * changes, so the records of the last revision asked are kept per Studio and
 * a search reads no store until another revision is asked. */
import { nativePlanPath } from "../architecture/import-merge.js";
import { versionEntries } from "../architecture/plan-versions-table.js";
import {
  readStoreIndexAsync,
  storeActiveRevisionId,
} from "../architecture/store.js";
import { StudioError } from "./errors.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import * as architectureAccess from "./service-architecture-access.js";

export interface PickerRecord {
  id: string;
  name: string;
  kind: string;
  status: string;
  owner: string;
  document: string;
}
interface Listed extends PickerRecord {
  /** Lower-case ID, name and summary, matched against a search. */
  text: string;
  /** A copy whose identity conflicts with another record's. */
  conflict: boolean;
}
/** Which records a picker offers: the native plan's records, the ones a
 * version plans (`plan`); every planning record with its own identity, the
 * ones a record can be part of (`planning`); or any record a link can name
 * (`targets`: not owners or retained source). */
export type PickerScope = "plan" | "planning" | "targets";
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

const listed = new WeakMap<
  ArchitectureAccess,
  { revision: string; records: Listed[] }
>();

async function recordsOf(access: ArchitectureAccess, revision?: string) {
  const store = await architectureAccess.open(access);
  if (!store) return { store, records: [] as Listed[] };
  const id = revision || storeActiveRevisionId(store) || "";
  const kept = listed.get(access);
  if (kept && kept.revision === id) return { store, records: kept.records };
  const index = await readStoreIndexAsync(store, id || undefined);
  if (!index) throw new StudioError(404, "Architecture revision not found");
  const records = index.entities
    .filter((e) => e.kind !== "owner" && !e.id.startsWith("source:"))
    .map((e) => ({
      id: e.id,
      name: e.name,
      kind: e.kind,
      status: e.status,
      owner: e.owner,
      document: e.document,
      text: `${e.id} ${e.name} ${e.summary}`.toLowerCase(),
      conflict: !!e.conflictOf,
    }));
  listed.set(access, { revision: index.id, records });
  return { store, records };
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
  const { store, records } = await recordsOf(access, q.revision);
  const leftOut = new Set(q.exclude ?? []);
  if (store && q.notInVersion)
    for (const entry of versionEntries(store.db, q.notInVersion))
      leftOut.add("plan:" + entry.item);
  const words = q.query.toLowerCase().split(/\s+/).filter(Boolean);
  const items: PickerRecord[] = [];
  let total = 0;
  for (const r of records) {
    if (q.scope !== "targets" && !r.id.startsWith("plan:")) continue;
    if (q.scope === "plan" && r.document !== nativePlanPath) continue;
    if (q.scope === "planning" && r.conflict) continue;
    if (leftOut.has(r.id) || !words.every((w) => r.text.includes(w))) continue;
    if (total >= q.offset && items.length < q.limit)
      items.push({
        id: r.id,
        name: r.name,
        kind: r.kind,
        status: r.status,
        owner: r.owner,
        document: r.document,
      });
    total++;
  }
  const next = q.offset + items.length;
  return { items, total, nextOffset: next < total ? next : null };
}
