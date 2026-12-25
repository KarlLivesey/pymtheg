// SPDX-License-Identifier: MIT
/** A page of the plan's list (plan-list.ts): all records and the built ones
 * from the record browser's own page, what comes next from the build order,
 * and what needs attention from the open-work checks, one row for a record
 * however much is wrong with it. */
import type { DatabaseSync as Database } from "node:sqlite";
import type {
  PlanList,
  PlanListRow,
  PlanListView,
  RowTrouble,
} from "../shared/plan-list.js";
import {
  planBuildOrder,
  planVersionStates,
  shownRecordState,
} from "../architecture/plan-next.js";
import type { CodeLinkOptions } from "../architecture/code-links-types.js";
import {
  hasPlanVersionTables,
  openVersion,
} from "../architecture/plan-versions-table.js";
import { shownStatus } from "../architecture/plan-search-rows.js";
import {
  storeActiveRevisionId,
  type ArchitectureStore,
} from "../architecture/store.js";
import type { ArchitectureView } from "../architecture/view.js";
import type { WorkIssue, WorkItem } from "../architecture/work.js";
import { keptCodeAttention } from "./code-attention.js";
import { StudioError } from "./errors.js";
import { architectureWorkIssues } from "./service-architecture-queries.js";
import { architectureRecordsPage } from "./service-architecture-records.js";
import { revisionView } from "./service-revision-index.js";
import type { StudioService } from "./service.js";

export interface PlanListAsk {
  view: PlanListView;
  revision?: string | undefined;
  query?: string | undefined;
  kind?: string | undefined;
  owner?: string | undefined;
  state?: string | undefined;
  group?: string | undefined;
  conflicts?: boolean;
  /** Attention: the records that do not say when they are done instead. */
  withoutCheck?: boolean;
  offset: number;
  limit: number;
}

/** The statuses that say a record is done, as it is shown. */
export const doneStatuses = [
  "built",
  "implemented",
  "accepted",
  "reviewed",
  "answered",
];

/** What is wrong in a few words, the worst first. */
const briefs: [kind: WorkIssue["kind"], brief: string][] = [
  ["linked-code", "its code changed"],
  ["plan-drift", "code and plan differ"],
  ["broken-link", "a link leads nowhere"],
  ["changed-target", "a linked record changed"],
  ["moved-target", "a linked record moved"],
  ["retitled-target", "a linked record was renamed"],
  ["diverged-target", "two copies differ"],
  ["stale-evidence", "evidence is out of date"],
  ["missing-evidence", "no evidence"],
  ["unknown-evidence", "evidence cannot be found"],
  ["unscoped-evidence", "evidence names no version"],
  ["unknown-link-review", "a link was never reviewed"],
  ["unresolved-type", "a type is not known"],
  ["open-decision", "to be decided"],
  ["open-question", "not answered"],
  ["missing-criteria", "does not say when it is done"],
];
const rankOf = new Map(briefs.map(([kind], i) => [kind, i]));
const briefOf = (issue: WorkIssue) =>
  issue.brief ?? briefs[rankOf.get(issue.kind)!]![1];

/** Every record's state as it is shown (`shownRecordState`), by its ID in
 * the plan. An earlier revision shows what it recorded. */
export async function shownStates(
  { store, view }: { store: ArchitectureStore; view: ArchitectureView },
  codeStatuses: () => Promise<Record<string, string>>,
  options: CodeLinkOptions,
): Promise<Record<string, string>> {
  const code = await codeStatuses();
  if (storeActiveRevisionId(store) !== view.id) return code;
  const versions = await planVersionStates(options);
  const shown = Object.create(null) as Record<string, string>;
  for (const states of [versions.finished, code, versions.open])
    for (const id of Object.keys(states))
      shown[id] = shownRecordState(id, versions, code)!;
  return shown;
}

/** The code and the plan have come apart. */
const drifts = new Set<WorkIssue["kind"]>(["linked-code", "plan-drift"]);
const troubleOf = (issue: WorkIssue): RowTrouble => ({
  brief: briefOf(issue),
  more: 0,
  ...(drifts.has(issue.kind) ? { drift: true } : {}),
});

export async function planList(
  service: StudioService,
  ask: PlanListAsk,
  /** Code items' status as their code links give it. */
  statuses: () => Promise<Record<string, string>>,
  options: CodeLinkOptions & { signal: AbortSignal },
): Promise<PlanList | null> {
  const read = await revisionView(service.architecture, ask.revision);
  if (!read) return null;
  if (ask.view === "next") return nextList(service, ask, options);
  // One state for a record wherever it is listed: what its code says today,
  // but in the open version as that judges it.
  const shown = await shownStates(read, statuses, options);
  if (ask.view === "attention")
    return attentionList(service, ask, shown, options.signal);
  const { store } = read;
  const members = ask.group ? groupMembers(store.db, ask.group) : undefined;
  const page = await architectureRecordsPage(
    service.architecture,
    ask.revision,
    shown,
    {
      ...ask,
      sections: false,
      ...(ask.view === "built" ? { states: doneStatuses } : {}),
      ...(members ? { members } : {}),
    },
  );
  if (!page) return null;
  const wrong = await codeTroubles(service, store, page.revision, ask);
  return {
    revision: page.revision,
    view: ask.view,
    total: page.total,
    offset: page.offset,
    nextOffset: page.nextOffset,
    owners: page.owners.toSorted(([a], [b]) => a.localeCompare(b)),
    statuses: page.statuses,
    groups: groupsOf(store.db),
    items: withGroups(
      store.db,
      page.items.map(
        ({
          id,
          name,
          key,
          kind,
          status,
          owner,
          document,
          summary,
          ...row
        }) => ({
          id,
          name: name || key,
          kind,
          status,
          owner,
          group: "",
          document,
          ...(wrong.has(id) ? { trouble: wrong.get(id)! } : {}),
          ...(row.conflictOf ? { conflictOf: row.conflictOf } : {}),
          ...(!id.startsWith("plan:") && kind !== "heading" && key !== name
            ? { key }
            : {}),
          ...(row.exact ? { exact: row.exact } : {}),
          ...gistOf(summary),
        }),
      ),
    ),
  };
}

/** The beginning of what a record says. */
const gistOf = (summary: string | undefined) =>
  summary ? { gist: summary.slice(0, 300) } : {};

/** What today's code says is wrong, for rows of the current plan. */
async function codeTroubles(
  service: StudioService,
  store: ArchitectureStore,
  revision: string,
  ask: PlanListAsk,
) {
  const current = !ask.revision || ask.revision === revision;
  const found = new Map<string, RowTrouble>();
  if (!current) return found;
  // A check that fails says so in Attention; the rows do without it.
  const issues = await keptCodeAttention(service.root, store).catch(() => []);
  for (const issue of issues) add(found, issue);
  return found;
}
function add(found: Map<string, RowTrouble>, issue: WorkIssue) {
  const known = found.get(issue.id);
  if (known) known.more++;
  else found.set(issue.id, troubleOf(issue));
}

function groupsOf(db: Database): [string, number][] {
  const version = openVersion(db);
  if (!version) return [];
  return db
    .prepare(
      "SELECT grp, COUNT(*) AS n FROM plan_version_entries WHERE version = ? AND grp <> '' GROUP BY grp ORDER BY MIN(position)",
    )
    .all(version.id)
    .map((row) => [String(row.grp), Number(row.n)]);
}
function groupMembers(db: Database, group: string): string[] {
  const version = openVersion(db);
  if (!version) return [];
  return db
    .prepare(
      "SELECT item FROM plan_version_entries WHERE version = ? AND grp = ? ORDER BY position",
    )
    .all(version.id, group)
    .map((row) => "plan:" + String(row.item));
}
function withGroups(db: Database, rows: PlanListRow[]): PlanListRow[] {
  const version = hasPlanVersionTables(db) && openVersion(db);
  if (!version) return rows;
  const groups = new Map(
    db
      .prepare(
        "SELECT item, grp FROM plan_version_entries WHERE version = ? AND item IN (SELECT value FROM json_each(?))",
      )
      .all(
        version.id,
        JSON.stringify(rows.map((row) => row.id.replace(/^plan:/, ""))),
      )
      .map((row) => ["plan:" + String(row.item), String(row.grp)]),
  );
  return rows.map((row) => ({ ...row, group: groups.get(row.id) ?? "" }));
}

/** The words of a filter, and whether a record has them all. */
function textFilter(query = "") {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return (record: { id: string; name: string; summary?: string }) => {
    if (!words.length) return true;
    const text =
      `${record.id} ${record.name} ${record.summary ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  };
}

/** The open version's work in the order it can be built. */
async function nextList(
  service: StudioService,
  ask: PlanListAsk,
  options: CodeLinkOptions,
): Promise<PlanList> {
  const read = (await revisionView(service.architecture))!;
  const text = textFilter(ask.query);
  const members = ask.group && new Set(groupMembers(read.store.db, ask.group));
  const filtered = ask.query || ask.kind || ask.owner || ask.group;
  const page = await planBuildOrder({
    ...options,
    offset: ask.offset,
    limit: ask.limit,
    ...(filtered
      ? {
          keep: ({ id, title, kind, owner, detail }) =>
            (!ask.kind || kind === ask.kind) &&
            (!ask.owner || owner === ask.owner) &&
            (!members || members.has("plan:" + id)) &&
            text({ id, name: title, summary: detail }),
        }
      : {}),
  });
  return {
    revision: page.revision,
    view: "next",
    total: page.total,
    offset: page.offset,
    nextOffset: page.nextOffset,
    owners: [],
    statuses: [],
    groups: groupsOf(read.store.db),
    ready: page.ready,
    items: page.items.map((item) => ({
      id: "plan:" + item.item,
      name: item.title || item.item,
      kind: item.kind,
      status: item.state,
      owner: item.owner,
      group: item.group,
      document: "",
      ...gistOf(read.view.entity("plan:" + item.item)?.summary),
      ...(item.waitsFor.length
        ? {
            trouble: {
              brief: `waits for ${item.waitsFor[0]!.item}`,
              more: item.waitsFor.length - 1,
              waits: true as const,
            },
          }
        : {}),
    })),
  };
}

/** The records something is wrong with, kept while what it is made from is
 * the same: a page or a letter in the filter does not check again. */
interface Attention {
  key: string;
  rows: { id: string; rank: number; trouble: RowTrouble }[];
  withoutCheck: number;
}
const kept = new WeakMap<StudioService, Attention>();
/** More rows than this are found again for each page. */
const keptRows = 20_000;

async function attentionList(
  service: StudioService,
  ask: PlanListAsk,
  statuses: Record<string, string>,
  signal: AbortSignal,
): Promise<PlanList> {
  const { view, store } = (await revisionView(
    service.architecture,
    ask.revision,
  ))!;
  const { key, issues } = await architectureWorkIssues(
    service.architecture,
    service.sources,
    view.id,
    signal,
  );
  let found = kept.get(service);
  if (ask.withoutCheck) found = onlyWithoutCheck(key, issues);
  else if (found?.key !== key) {
    found = attention(key, issues);
    if (found.rows.length <= keptRows) kept.set(service, found);
    else kept.delete(service);
  }
  const members = ask.group && new Set(groupMembers(store.db, ask.group));
  const text = textFilter(ask.query);
  const filtered = ask.query || ask.kind || ask.owner || ask.state;
  const matches = ({ id }: { id: string }) => {
    if (members && !members.has(id)) return false;
    if (!filtered) return true;
    const record = view.entity(id);
    return (
      !!record &&
      (!ask.kind || record.kind === ask.kind) &&
      (!ask.owner || record.owner === ask.owner) &&
      (!ask.state || shownStatus(record, statuses) === ask.state) &&
      text(record)
    );
  };
  const rows = found.rows.filter(matches);
  const end = ask.offset + ask.limit;
  return {
    revision: view.id,
    view: "attention",
    total: rows.length,
    offset: ask.offset,
    nextOffset: end < rows.length ? end : null,
    owners: [],
    statuses: [],
    groups: groupsOf(store.db),
    withoutCheck: found.withoutCheck,
    items: withGroups(
      store.db,
      rows
        .slice(ask.offset, end)
        .map(({ id, trouble }) => rowOf(view, id, trouble, statuses)),
    ),
  };
}

function rowOf(
  view: ArchitectureView,
  id: string,
  trouble: RowTrouble,
  statuses: Record<string, string>,
): PlanListRow {
  const record = view.entity(id);
  return {
    id,
    name: record?.name || record?.key || id.replace(/^plan:/, ""),
    kind: record?.kind ?? "",
    status: record ? shownStatus(record, statuses) : "",
    owner: record?.owner ?? "",
    group: "",
    document: record?.document ?? "",
    trouble,
    ...gistOf(record?.summary),
    ...(record?.conflictOf ? { conflictOf: record.conflictOf } : {}),
  };
}

const check = "missing-criteria";
/** The issues of `items`, without walking a document that has only records
 * without a check: those are counted. */
function attention(key: string, items: Iterable<WorkItem>): Attention {
  const rows = new Map<string, Attention["rows"][number]>();
  let withoutCheck = 0;
  const take = (issue: WorkIssue) => {
    if (issue.kind === check) return;
    const rank =
      rankOf.get(issue.kind)! +
      (issue.origin === "imported" ? briefs.length : 0);
    const row = rows.get(issue.id);
    if (!row)
      rows.set(issue.id, {
        id: issue.id,
        rank,
        trouble: troubleOf(issue),
      });
    else {
      row.trouble.more++;
      if (rank < row.rank) {
        row.rank = rank;
        row.trouble = { ...troubleOf(issue), more: row.trouble.more };
      }
    }
  };
  for (const item of items) {
    if (!("block" in item)) {
      if (item.kind === check) withoutCheck++;
      take(item);
      continue;
    }
    for (const { kind, count } of item.kinds)
      if (kind === check) withoutCheck += count;
    if (item.kinds.some(({ kind }) => kind !== check))
      for (const issue of item.issues()) take(issue);
  }
  return {
    key,
    withoutCheck,
    // Among equals as the plan has them.
    rows: [...rows.values()].sort((a, b) => a.rank - b.rank),
  };
}
function onlyWithoutCheck(key: string, items: Iterable<WorkItem>): Attention {
  const rows: Attention["rows"] = [];
  for (const item of items)
    for (const issue of "block" in item ? item.issues() : [item])
      if (issue.kind === check)
        rows.push({
          id: issue.id,
          rank: 0,
          trouble: { brief: briefOf(issue), more: 0 },
        });
  return { key, rows, withoutCheck: rows.length };
}

/** Everything the checks say about one record, in full. */
export async function recordIssues(
  service: StudioService,
  revision: string | undefined,
  id: string,
  signal: AbortSignal,
): Promise<WorkIssue[]> {
  const read = await revisionView(service.architecture, revision);
  if (!read?.view.entity(id)) throw new StudioError(404, "Record not found");
  const { issues } = await architectureWorkIssues(
    service.architecture,
    service.sources,
    read.view.id,
    signal,
  );
  const found: WorkIssue[] = [];
  for (const item of issues)
    for (const issue of "block" in item ? item.issues() : [item])
      if (issue.id === id) found.push(issue);
  return found.sort((a, b) => rankOf.get(a.kind)! - rankOf.get(b.kind)!);
}
