// SPDX-License-Identifier: MIT
/** Paged views of records by connection, planned location, part or linked code. */
import { recordLinks } from "./code-links-store.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import { recordsWithCodeAt, type PlanCode } from "./plan-code.js";
import { progressContext } from "./plan-progress.js";
import { bare } from "./plan-records-read.js";
import { withPlan, type PlanReading } from "./plan-snapshot.js";
import { versionShape } from "./plan-version-shape.js";
import {
  chunks,
  countProgress,
  emptyCounts,
  itemRow,
  pageArgument,
  type PlanVersionItem,
  type ProgressCounts,
} from "./plan-version-status.js";
import type { PlanVersion } from "./plan-versions.js";
import * as table from "./plan-versions-table.js";
import type { PlanItem } from "./schema.js";
import type { ArchitectureStore } from "./store.js";

export interface PlanPageInput extends CodeLinkOptions {
  /** Page (default 0 and 100, at most 1000). */
  offset?: number;
  limit?: number;
}
const pageOf = (input: PlanPageInput) => ({
  offset: pageArgument(input.offset, 0, Number.MAX_SAFE_INTEGER),
  limit: Math.max(1, pageArgument(input.limit, 100, 1000)),
});

/** Connections in plan order with both endpoints in the chosen version
 * and, if given, among the keys of `within`. Visit each once in the same
 * read transaction, with bare record IDs. A visitor can look up the
 * recorded paths of an endpoint in that same snapshot. */
export async function visitVersionConnections(
  input: CodeLinkOptions & { version?: string },
  visit: (
    from: string,
    to: string,
    kind: string,
    pathsOf: (item: string) => string[],
  ) => void,
  within?: ReadonlyMap<string, unknown>,
): Promise<void> {
  await withPlan(input, false, (store, current) => {
    const { version, plan } = versionShape(store, current, input.version);
    if (!version) return;
    const pathsOf = (item: string) =>
      recordLinks(store, "plan:" + item).map((link) => link.symbol.path);
    // Many connections share endpoints. Membership is stable for this
    // read transaction, so keep a bounded batch of answers, including misses.
    const membership = new Map<string, boolean>();
    const inVersion = (id: string) => {
      const known = membership.get(id);
      if (known !== undefined) return known;
      const present = !!table.versionEntry(store.db, version.id, id);
      if (membership.size >= 1000) membership.clear();
      membership.set(id, present);
      return present;
    };
    // Bound the list sent to SQLite. For larger levels stream all rows
    // in the same order and filter them against the existing map.
    const connections =
      within && within.size <= 1000
        ? plan.records.plannedFrom(
            Array.from(within.keys(), (id) => "plan:" + id),
          )
        : plan.records.planned();
    for (const c of connections) {
      const from = bare(c.from),
        to = bare(c.to);
      if (within && (!within.has(from) || !within.has(to))) continue;
      if (inVersion(from) && inVersion(to)) visit(from, to, c.kind, pathsOf);
    }
  });
}

/** One page of the planned connections between items of a version (the
 * open one, else the latest), a record's parent as `part-of`; IDs as `R1`. */
export async function planVersionConnections(
  input: PlanPageInput & { version?: string },
): Promise<{
  total: number;
  items: { from: string; to: string; kind: string }[];
}> {
  const { offset, limit } = pageOf(input);
  let total = 0;
  const items: { from: string; to: string; kind: string }[] = [];
  await visitVersionConnections(input, (from, to, kind) => {
    if (total >= offset && items.length < limit) items.push({ from, to, kind });
    total++;
  });
  return { total, items };
}

/** One path's answer: a page of the records planned there (or under it
 * unless `exact`), as rows with their version state, and counts by state
 * over every match that is in the version. */
function atPathAnswer(
  store: ArchitectureStore,
  plan: PlanReading,
  code: PlanCode,
  versionId: string | undefined,
  path: string,
  exact: boolean,
  offset: number,
  limit: number,
  withCounts = true,
) {
  const page = plan.records.atPath(path, offset, limit, exact);
  const rows = inVersionRows(store, plan, code, versionId, page.items);
  const counts = emptyCounts();
  // A complete page already holds the state of every match. A partial
  // page still needs counts over the whole path, even past the last row.
  if (withCounts && rows.items.length === page.total) {
    for (const item of rows.items)
      if (item.inVersion) countProgress(counts, item.state);
  } else if (rows.version && withCounts) {
    const versionName = rows.version;
    const judge = progressContext(plan.records, code.linksOf, (id) =>
      table.versionEntry(store.db, versionName, id),
    );
    for (const record of plan.records.eachAtPath(path, exact)) {
      if (!table.versionEntry(store.db, versionName, record.id)) continue;
      const state = judge.state(record.id);
      countProgress(counts, state);
    }
  }
  return { ...rows, total: page.total, counts };
}

export type AtPathAnswer = {
  total: number;
  /** By version state, over every match in the version (not only the page). */
  counts: ProgressCounts;
  items: PlannedRow[];
};
/** A record as a status row, with whether the version holds it, how many
 * parts it has, where it is planned to live and what it is part of. */
export type PlannedRow = PlanVersionItem & {
  inVersion: boolean;
  parts: number;
  path?: string;
  /** The record it is part of (`R1`). */
  parent?: string;
};
/** One page of the records planned at a project path, or under a folder
 * (only at the path with `exact`), with counts by version state (zero with
 * `counts: false`, which reads only the page and its total). */
export async function plannedAtPath(
  input: PlanPageInput & {
    path: string;
    version?: string;
    exact?: boolean;
    counts?: boolean;
  },
): Promise<{ version: string | null } & AtPathAnswer> {
  const { offset, limit } = pageOf(input);
  return withPlan(input, false, (store, current, code) =>
    atPathAnswer(
      store,
      versionShape(store, current, input.version).plan,
      code,
      input.version,
      input.path,
      !!input.exact,
      offset,
      limit,
      input.counts ?? true,
    ),
  );
}
/** `plannedAtPath` for several paths in one read: each path's first
 * `limit` rows, total and counts. */
export async function plannedAtPaths(
  input: PlanPageInput & {
    paths: string[];
    version?: string;
    exact?: boolean;
  },
): Promise<{ version: string | null; byPath: Record<string, AtPathAnswer> }> {
  const { limit } = pageOf(input);
  return withPlan(input, false, (store, current, code) => {
    const { plan } = versionShape(store, current, input.version);
    const byPath: Record<string, AtPathAnswer> = {};
    let version: string | null = null;
    for (const path of new Set(input.paths)) {
      const { version: v, ...answer } = atPathAnswer(
        store,
        plan,
        code,
        input.version,
        path,
        !!input.exact,
        0,
        limit,
      );
      version = v;
      byPath[path] = answer;
    }
    return {
      version:
        version ?? table.chooseVersion(store.db, input.version)?.id ?? null,
      byPath,
    };
  });
}

/** Records as status rows with their state in a version (the open one,
 * else the latest): the entry's state when in it, else judged by the same
 * rules with no baseline (`inVersion` false). */
function inVersionRows(
  store: ArchitectureStore,
  plan: PlanReading,
  code: PlanCode,
  versionId: string | undefined,
  records: readonly PlanItem[],
) {
  const version = table.chooseVersion(store.db, versionId);
  const entryOf = (id: string) =>
    version ? table.versionEntry(store.db, version.id, id) : undefined;
  const judge = progressContext(plan.records, code.linksOf, entryOf);
  return {
    version: version?.id ?? null,
    items: records.map((record) => {
      const entry = entryOf(record.id);
      return {
        ...itemRow(
          plan.records,
          entry ?? { item: record.id, group: "" },
          judge.state(record.id),
          code.linksOf(record.id),
          version?.status === "open",
        ),
        inVersion: !!entry,
        parts: plan.records.partsCount(record.id),
        ...(record.location?.path ? { path: record.location.path } : {}),
        ...(record.parent ? { parent: bare(record.parent) } : {}),
      };
    }),
  };
}

/** One page of a record's parts (records whose parent is it). */
export async function plannedParts(
  input: PlanPageInput & { item: string },
): Promise<{ total: number; items: PlanItem[] }> {
  const { offset, limit } = pageOf(input);
  return withPlan(input, false, (_store, plan) =>
    plan.records.parts(input.item, offset, limit),
  );
}

export type CodeAtAnswer = {
  total: number;
  /** Counts by state over every match, not only the page. */
  counts: ProgressCounts;
  items: PlanVersionItem[];
};
/** Version entries with code at this path, in record order. */
function* entriesWithCodeAt(
  store: ArchitectureStore,
  plan: PlanReading,
  code: PlanCode,
  version: PlanVersion | null,
  path: string,
) {
  if (!version) return;
  const judge = progressContext(plan.records, code.linksOf, (id) =>
    table.versionEntry(store.db, version.id, id),
  );
  for (const record of recordsWithCodeAt(store.db, path)) {
    const entry = table.versionEntry(store.db, version.id, bare(record));
    if (entry) yield { entry, state: judge.state(entry.item) };
  }
}

/** Visit every linked item for each path in one snapshot. A record
 * linked in several files appears once per matching path. */
export async function visitItemsWithCodeAtPaths(
  input: CodeLinkOptions & { paths: string[]; version: string },
  visit: (item: PlanVersionItem) => void,
): Promise<void> {
  await withPlan(input, false, (store, current, code) => {
    const { version, plan } = versionShape(store, current, input.version);
    for (const path of new Set(input.paths)) {
      const entries = entriesWithCodeAt(store, plan, code, version, path);
      for (const { entry, state } of entries)
        visit(
          itemRow(
            plan.records,
            entry,
            state,
            code.linksOf(entry.item),
            version?.status === "open",
          ),
        );
    }
  });
}

/** One path's answer for `planItemsWithCodeAt`. */
function codeAtAnswer(
  store: ArchitectureStore,
  plan: PlanReading,
  code: PlanCode,
  version: PlanVersion | null,
  path: string,
  offset: number,
  limit: number,
  unlisted?: (path: string, item: string) => void,
): CodeAtAnswer {
  const counts = emptyCounts();
  let total = 0;
  const items: PlanVersionItem[] = [];
  const entries = entriesWithCodeAt(store, plan, code, version, path);
  for (const { entry, state } of entries) {
    countProgress(counts, state);
    if (total >= offset && items.length < limit)
      items.push(
        itemRow(
          plan.records,
          entry,
          state,
          code.linksOf(entry.item),
          version?.status === "open",
        ),
      );
    else unlisted?.(path, entry.item);
    total++;
  }
  return { total, counts, items };
}

/** One page of a version's items (the open one, else the latest) that have
 * code in a file or under a folder, as status shows them; a moved link
 * counts at the path it recorded until refreshed. */
export async function planItemsWithCodeAt(
  input: PlanPageInput & { path: string; version?: string },
): Promise<{ version: string | null } & CodeAtAnswer> {
  const { offset, limit } = pageOf(input);
  return withPlan(input, false, (store, current, code) => {
    const { version, plan } = versionShape(store, current, input.version);
    return {
      version: version?.id ?? null,
      ...codeAtAnswer(store, plan, code, version, input.path, offset, limit),
    };
  });
}
/** `planItemsWithCodeAt` for several paths in one read: each path's first
 * `limit` rows, total and counts. Optionally visit IDs beyond the page
 * as they are counted, without building their detail rows. */
export async function planItemsWithCodeAtPaths(
  input: PlanPageInput & { paths: string[]; version?: string },
  unlisted?: (path: string, item: string) => void,
): Promise<{ version: string | null; byPath: Record<string, CodeAtAnswer> }> {
  const { limit } = pageOf(input);
  return withPlan(input, false, (store, current, code) => {
    const { version, plan } = versionShape(store, current, input.version);
    const byPath: Record<string, CodeAtAnswer> = {};
    for (const path of new Set(input.paths))
      byPath[path] = codeAtAnswer(
        store,
        plan,
        code,
        version,
        path,
        0,
        limit,
        unlisted,
      );
    return { version: version?.id ?? null, byPath };
  });
}

/** One page of the records, in any version or none, with an active code
 * link recorded in a file and, given `symbol` (a graph declaration id),
 * resolving to that declaration now: code built in a finished version keeps
 * its planned item and notes beside it. */
export async function recordsLinkedAt(
  input: PlanPageInput & { path: string; symbol?: string },
): Promise<{ total: number; items: string[]; titles: Record<string, string> }> {
  const { offset, limit } = pageOf(input);
  return withPlan(input, false, (store, plan, code) => {
    let total = 0;
    const items: string[] = [];
    const titles = new Map<string, string>();
    for (const record of recordsWithCodeAt(store.db, input.path)) {
      const id = bare(record);
      if (id === record) continue;
      if (
        input.symbol !== undefined &&
        !code.linksOf(id).some((link) => link.graphId === input.symbol)
      )
        continue;
      // Only this page needs titles. The document lookup applies the same
      // visibility rules without reading a whole record just to count it.
      if (total >= offset && items.length < limit) {
        const item = plan.records.record(id);
        if (!item) continue;
        items.push(id);
        titles.set(id, item.title);
      } else if (plan.records.documentOf(id) === undefined) continue;
      total++;
    }
    return { total, items, titles: Object.fromEntries(titles) };
  });
}

/** One page of a record's parts, each with its state in a version (the
 * open one, else the latest): its entry's state when it is in the version,
 * else judged by the same rules with no baseline (`inVersion` false). */
export async function plannedPartsInVersion(
  input: PlanPageInput & { item: string; version?: string },
): Promise<{
  version: string | null;
  total: number;
  items: (PlanVersionItem & { inVersion: boolean; parts: number })[];
}> {
  const { offset, limit } = pageOf(input);
  return withPlan(input, false, (store, current, code) => {
    const { plan } = versionShape(store, current, input.version);
    const parts = plan.records.parts(input.item, offset, limit);
    return {
      ...inVersionRows(store, plan, code, input.version, parts.items),
      total: parts.total,
    };
  });
}

/** Unplaced records in plan order, from the chosen version's shape; of `kinds`
 * alone where they are given: no other record is read. */
function* unplacedRecords(
  store: ArchitectureStore,
  plan: PlanReading,
  code: PlanCode,
  version: string,
  kinds?: ReadonlySet<string>,
) {
  const wanted =
    kinds && Array.from(plan.records.ofKinds(kinds), ({ id }) => id);
  for (const item of table.itemsInVersion(store.db, version, wanted)) {
    const record = plan.records.record(item);
    if (
      record &&
      !record.parent &&
      !record.location?.path &&
      !code.linksOf(item).length
    )
      yield record;
  }
}

/** Visit all unplaced rows of some kinds in one read, judging one page at a
 * time. */
export async function visitUnplaced(
  input: CodeLinkOptions & { version: string; kinds: ReadonlySet<string> },
  visit: (row: PlannedRow) => void,
): Promise<void> {
  await withPlan(input, false, (store, current, code) => {
    const { version, plan } = versionShape(store, current, input.version);
    if (!version) return;
    const records = unplacedRecords(store, plan, code, version.id, input.kinds);
    for (const page of chunks(records, 1000)) {
      const rows = inVersionRows(store, plan, code, version.id, page);
      for (const row of rows.items) visit(row);
    }
  });
}

/** One page of a version's items (the open one, else the latest) that have
 * no place yet: no active code link, no `location.path` and no parent (a
 * part goes with its parent). Rows as `plannedAtPath` gives them. */
export async function plannedUnplaced(
  input: PlanPageInput & { version?: string },
): Promise<{
  version: string | null;
  total: number;
  items: (PlanVersionItem & { inVersion: boolean; parts: number })[];
}> {
  const { offset, limit } = pageOf(input);
  return withPlan(input, false, (store, current, code) => {
    const { version, plan } = versionShape(store, current, input.version);
    if (!version) return { version: null, total: 0, items: [] };
    let total = 0;
    const page: PlanItem[] = [];
    for (const record of unplacedRecords(store, plan, code, version.id)) {
      if (total >= offset && page.length < limit) page.push(record);
      total++;
    }
    return {
      ...inVersionRows(store, plan, code, version.id, page),
      total,
    };
  });
}
