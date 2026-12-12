// SPDX-License-Identifier: MIT
/** Record pickers in Studio: one page of the records a revision shows that
 * match a search, so a picker never lists a whole plan. The revision's index
 * is kept per Studio (`service-revision-index.ts`). */
import { nativePlanDocuments } from "../architecture/plan-pages.js";
import { isFunctionKind } from "../architecture/function-design.js";
import { sourceRegistryPath } from "../architecture/import-merge.js";
import { readStoreDocument } from "../architecture/store.js";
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
  function* candidates() {
    for (const r of view.listing()) {
      if (r.kind === "owner" || r.id.startsWith("source:")) continue;
      const planned = r.id.startsWith("plan:");
      if (q.scope !== "targets" && !planned) continue;
      if (native && !native.has(r.document)) continue;
      if ((q.scope === "planning" || q.scope === "functions") && r.conflictOf)
        continue;
      if (q.scope === "functions" && !isFunctionKind(r.kind)) continue;
      if (leftOut.has(r.id)) continue;
      if (words.length) {
        const text = `${r.id} ${r.name} ${r.summary}`.toLowerCase();
        if (!words.every((w) => text.includes(w))) continue;
      }
      yield r;
    }
  }
  const records = q.notInVersion
    ? outsideVersion(store.db, q.notInVersion, candidates())
    : candidates();
  const items: PickerRecord[] = [];
  let total = 0;
  for (const r of records) {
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
