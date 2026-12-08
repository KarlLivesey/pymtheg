// SPDX-License-Identifier: MIT
/** Record pickers in Studio: one page of the records a revision shows that
 * match a search, so a picker never lists a whole plan. The revision's index
 * is kept per Studio (`service-revision-index.ts`). */
import { nativePlanDocuments } from "../architecture/plan-pages.js";
import { sourceRegistryPath } from "../architecture/import-merge.js";
import { readStoreDocument } from "../architecture/store.js";
import { versionEntries } from "../architecture/plan-versions-table.js";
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

async function recordsOf(access: ArchitectureAccess, revision?: string) {
  const read = await revisionView(access, revision);
  if (!read)
    return {
      store: null,
      records: [] as Iterable<Listed>,
      native: new Set<string>(),
    };
  // The native plan's documents at this revision (plan-pages.ts).
  const paths = read.view.documents.map((d) => d.path);
  const native = new Set(
    nativePlanDocuments(paths, () =>
      read.store && paths.includes(sourceRegistryPath)
        ? readStoreDocument(read.store, read.view.id, sourceRegistryPath).text
        : undefined,
    ),
  );
  return { store: read.store, records: listed(read.view), native };
}

/** The records a picker may offer, read one at a time from the view, a
 * planning record without its hashes (`listing`). */
function* listed(view: ArchitectureView): Generator<Listed> {
  for (const e of view.listing())
    if (e.kind !== "owner" && !e.id.startsWith("source:"))
      yield {
        id: e.id,
        name: e.name,
        kind: e.kind,
        status: e.status,
        owner: e.owner,
        document: e.document,
        text: `${e.id} ${e.name} ${e.summary}`.toLowerCase(),
        conflict: !!e.conflictOf,
      };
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
  const { store, records, native } = await recordsOf(access, q.revision);
  const leftOut = new Set(q.exclude ?? []);
  if (store && q.notInVersion)
    for (const entry of versionEntries(store.db, q.notInVersion))
      leftOut.add("plan:" + entry.item);
  const words = q.query.toLowerCase().split(/\s+/).filter(Boolean);
  const items: PickerRecord[] = [];
  let total = 0;
  for (const r of records) {
    if (q.scope !== "targets" && !r.id.startsWith("plan:")) continue;
    if (q.scope === "plan" && !native.has(r.document)) continue;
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
