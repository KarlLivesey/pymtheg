// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { versionCatalogQuerySchema } from "./protocol.js";
import { versionCategory } from "./version-sources.js";
export class VersionCatalogChanged extends Error {}
export interface VersionMetadata {
  id: string;
  label: string;
  created: string;
  source: string;
}
/** Inspect metadata once, as a stream: no source documents or observed
 * graphs are loaded, and only the requested pages are kept (counts, the
 * catalogue hash and the selected row are built as the revisions pass).
 * `labelCount` gives how many revisions carry a label; without it the
 * labels are counted in the pass. */
export function versionCatalog(
  revisions: Iterable<VersionMetadata>,
  activeRevision: string | null,
  raw: unknown = {},
  labelCount?: (label: string) => number,
) {
  const query = versionCatalogQuerySchema.parse(raw);
  const needle = query.query.toLowerCase();
  const end = query.offset + query.limit;
  const page: ReturnType<typeof row>[] = [];
  const codePage: ReturnType<typeof row>[] = [];
  let total = 0,
    codeTotal = 0,
    examined = 0;
  const counts = { design: 0, code: 0, links: 0 };
  let selected: ReturnType<typeof row> | null = null;
  // The same hash as the joined list of fingerprints, built incrementally.
  const fingerprint = createHash("sha256").update(activeRevision ?? "");
  const labels = labelCount ? null : new Map<string, number>();
  function row(revision: VersionMetadata) {
    return {
      id: revision.id,
      label: revision.label,
      created: revision.created,
      source: revision.source,
      category: versionCategory(revision.source),
      current: revision.id === activeRevision,
    };
  }
  for (const revision of revisions) {
    examined++;
    labels?.set(revision.label, (labels.get(revision.label) ?? 0) + 1);
    fingerprint.update(
      "\n" +
        JSON.stringify([
          revision.id,
          revision.label,
          revision.created,
          revision.source,
        ]),
    );
    const item = row(revision);
    if (item.id === query.selectedId) selected = item;
    if (
      ![item.id, item.label, item.source].some((value) =>
        value.toLowerCase().includes(needle),
      )
    )
      continue;
    counts[item.category]++;
    if (item.category === "code") {
      if (codeTotal >= query.offset && codeTotal < end) codePage.push(item);
      codeTotal++;
    }
    if (query.category === "all" || query.category === item.category) {
      if (total >= query.offset && total < end) page.push(item);
      total++;
    }
  }
  const catalogHash = fingerprint.digest("hex");
  if (query.catalogHash && query.catalogHash !== catalogHash)
    throw new VersionCatalogChanged(
      "The version catalogue changed. Refresh it before continuing through pages.",
    );
  const describe = (item: ReturnType<typeof row>) => ({
    ...item,
    labelCount: labelCount
      ? labelCount(item.label)
      : (labels!.get(item.label) ?? 1),
  });
  const items = page.map(describe);
  return {
    activeRevision,
    catalogHash,
    category: query.category,
    query: query.query,
    counts,
    total,
    repositoryTotal: examined,
    observationTotal: codeTotal,
    offset: query.offset,
    nextOffset:
      query.offset + items.length < total ? query.offset + items.length : null,
    items,
    selected: selected ? describe(selected) : null,
    examined,
    plans: items,
    observations:
      query.category === "all" || query.category === "code"
        ? codePage.map(describe)
        : [],
  };
}
